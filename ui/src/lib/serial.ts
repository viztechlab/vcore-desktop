// Preserve input order, stop on failure and keep only one operation in flight.
export async function forEachSerial<T>(items: Iterable<T>, run: (item: T) => Promise<void>): Promise<void> {
  for (const item of items) {
    // oxlint-disable-next-line no-await-in-loop -- Serial execution provides backpressure for uploads and ordered writes.
    await run(item);
  }
}

export function* chunkOffsets(size: number, chunkSize: number) {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) throw new RangeError('Invalid chunk size');
  for (let offset = 0; offset < size; offset += chunkSize) yield offset;
}
