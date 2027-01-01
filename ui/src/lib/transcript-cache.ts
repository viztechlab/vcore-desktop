import type { MessageDto } from './api';

type Page = { order: [string, number][]; rows: MessageDto[]; more: boolean };
type Entry = { rev: number; row: MessageDto; size: number };
type Snapshot = { rows: Map<string, Entry>; size: number };
export class TranscriptCache {
  private cache = new Map<string, Snapshot>();
  private scope = '';
  private queues = new Map<string, Promise<MessageDto[]>>();
  private readonly budget = 16 * 1024 * 1024;
  load(
    scope: string,
    id: string,
    source: (known: number[], limit: number) => Promise<Page>,
    preview?: (rows: MessageDto[]) => void,
  ) {
    if (this.scope !== scope) {
      this.scope = scope;
      this.cache.clear();
      this.queues.clear();
    }
    const run = async () => {
      if (this.scope !== scope) throw new Error('Session changed');
      const old = this.cache.get(id);
      let rows = new Map(old?.rows);
      for (let page = 0; page < 128; page++) {
        // Each request depends on the previous revision set.
        // oxlint-disable-next-line no-await-in-loop
        const data = await source(
          [...rows.values()].map((e) => e.rev),
          page === 0 && preview && !old ? 20 : 500,
        );
        if (this.scope !== scope) throw new Error('Session changed');
        const fresh = new Map(data.rows.map((row) => [row.id, row]));
        const next = data.more ? rows : new Map<string, Entry>();
        let size = 0;
        const ordered: MessageDto[] = [];
        for (const [key, rev] of data.order) {
          const row = fresh.get(key);
          const entry = row ? { row, rev, size: JSON.stringify(row).length * 2 + 160 } : rows.get(key);
          if (entry?.rev === rev) {
            next.set(key, entry);
            size += entry.size;
            ordered.push(entry.row);
          }
        }
        rows = next;
        if (!data.more) {
          if (ordered.length !== data.order.length) throw new Error('Incomplete transcript');
          this.cache.delete(id);
          if (size <= this.budget) {
            this.cache.set(id, { rows, size });
            let total = [...this.cache.values()].reduce((sum, item) => sum + item.size, 0);
            for (const [key, item] of this.cache) {
              if (total <= this.budget && this.cache.size <= 12) break;
              this.cache.delete(key);
              total -= item.size;
            }
          }
          return ordered;
        }
        if (!fresh.size) break;
        if (!page && !old) preview?.(ordered);
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      throw new Error('Message sync did not converge');
    };
    const prior = this.queues.get(id);
    const promise = prior ? prior.then(run, run) : run();
    this.queues.set(id, promise);
    const clear = () => {
      if (this.queues.get(id) === promise) this.queues.delete(id);
    };
    void promise.then(clear, clear);
    return promise;
  }
}
