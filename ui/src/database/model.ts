import { isTauriDesktop } from '../lib/tauri';
import type { ReactNode } from 'react';
import type { ThreadDto } from '../lib/api';

export type Kind = 'local' | 'sqlite' | 'access' | 'postgres' | 'mysql' | 'sqlserver' | 'odbc';
export type EnvTag = 'local' | 'dev' | 'staging' | 'prod';
export type SshConfig = {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  keyPath?: string;
};
export type Source = {
  id: string;
  name: string;
  kind: Kind;
  engine: string;
  env?: EnvTag;
  host?: string;
  port?: number;
  database?: string;
  path?: string;
  dsn?: string;
  user?: string;
  password?: string;
  hasPassword?: boolean;
  rememberPassword?: boolean;
  integrated?: boolean;
  tls?: boolean;
  writable?: boolean;
  ssh?: SshConfig;
};
export type Column = {
  name: string;
  type: string;
  pk: boolean;
  nullable?: boolean;
  default?: string | null;
};
export type ForeignKeyLink = { from: string; table: string; to: string | null };
export type DbObject = {
  type: string;
  name: string;
  schema?: string;
  table?: string;
  params?: string;
  returns?: string;
  cols: Column[];
  links: ForeignKeyLink[];
  ddl: string;
};
export type Cell = string | number | null | boolean | { blob?: number; binary?: boolean };
export type Grid = { columns: string[]; rows: Cell[][]; affected: number; truncated: boolean };
export type Output = { results: Grid[]; ms: number; inTransaction?: boolean };
export type FilterRule = {
  id: string;
  logic: 'AND' | 'OR';
  column: string;
  operator: string;
  value: string;
};
export type Draft = {
  id: string;
  name: string;
  sql: string;
  table?: string;
  map?: boolean;
  page?: number;
  where?: string;
  sort?: string;
  filters?: FilterRule[];
  filterMode?: 'builder' | 'raw';
};
export type HistoryItem = {
  id: string;
  name: string;
  sql: string;
  ms: number;
  rows: number;
  ok: boolean;
  error: string;
  createdAt: number;
};
export type ChartKind = 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'scatter' | 'kpi';
export type AggKind = 'none' | 'sum' | 'avg' | 'count' | 'min' | 'max';
export type DashboardCard = {
  id: string;
  title: string;
  sql: string;
  chartKind: ChartKind;
  labelCol: number;
  metricCol: number;
  agg: AggKind;
};
export type StudioChat = {
  threadId?: string;
  threads?: ThreadDto[];
  projects?: { id: string; name: string }[];
  start: (previous: string, name: string) => Promise<string>;
  createNew?: (name: string) => Promise<string>;
  openThread?: (id: string) => void;
  renameThread?: (id: string, title: string) => Promise<void> | void;
  deleteThread?: (id: string) => Promise<void> | void;
  refreshThreads?: () => void;
  openFullChat?: (id: string) => void;
  openPreviewFile?: (path: string, threadIdOverride?: string | null) => void;
  addFileToChat?: (path: string) => void;
  insert: (text: string) => void;
  render: () => ReactNode;
  suggestion: string;
};

export const local: Source = {
  id: 'local',
  name: 'VCORE Local',
  kind: 'local',
  engine: 'SQLite',
  env: 'local',
};
export const isFile = (s: Source) => s.kind === 'local' || s.kind === 'sqlite' || s.kind === 'access';
export const uuid = () => crypto.randomUUID();
export const initialSql = `SELECT t.title, t.type, COUNT(m.id) AS messages,
       t.updated_at
FROM cowork_threads AS t
LEFT JOIN cowork_messages AS m ON m.thread_id = t.id
GROUP BY t.id, t.title, t.type, t.updated_at
ORDER BY t.updated_at DESC
LIMIT 100;`;

export function request<T>(op: string, fields: Record<string, unknown> = {}): Promise<T> {
  if (!isTauriDesktop()) return Promise.reject(new Error('Database Studio requires the main desktop window.'));
  return window.__TAURI_INTERNALS__!.invoke<T>('database_studio', {
    token: localStorage.getItem('vcore.accessToken'),
    args: { op, runId: uuid(), ...fields },
  });
}

export function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

export function write(key: string, data: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Rust SQLite store holds full state when localStorage quota is exceeded.
  }
}

/** Persistent Rust SQLite state store with graceful fallback to localStorage. */
export async function stateGet<T>(key: string, fallback: T): Promise<T> {
  try {
    const res = await request<{ value: T | null }>('state_get', { key });
    if (res && res.value !== null && res.value !== undefined) return res.value;
  } catch {
    // Fall back to localStorage (e.g. simulated IPC tests).
  }
  return read<T>(key, fallback);
}

export async function statePut(key: string, value: unknown): Promise<void> {
  write(key, value);
  try {
    await request('state_put', { key, value });
  } catch {
    // Fallback already written to localStorage.
  }
}

export async function secretSave(connId: string, secret: string, kind = 'password'): Promise<void> {
  try {
    await request('secret_save', { connId, secret, kind });
  } catch {
    // Ignore in simulated IPC test harnesses.
  }
}

export async function secretDelete(connId: string): Promise<void> {
  try {
    await request('secret_delete', { connId });
  } catch {
    // Ignore in simulated IPC test harnesses.
  }
}

export async function poolClose(connId: string): Promise<void> {
  try {
    await request('pool_close', { connId });
  } catch {
    // Ignore in simulated IPC test harnesses.
  }
}

export async function historyList(connId: string, search = '', limit = 150): Promise<HistoryItem[]> {
  try {
    const res = await request<{ items: HistoryItem[] }>('history_list', { connId, search, limit });
    return res.items || [];
  } catch {
    return [];
  }
}

export async function historyAdd(connId: string, entry: HistoryItem): Promise<void> {
  try {
    await request('history_add', { connId, ...entry });
  } catch {
    // Ignore in simulated IPC test harnesses.
  }
}

export async function historyClear(connId: string): Promise<void> {
  try {
    await request('history_clear', { connId });
  } catch {
    // Ignore in simulated IPC test harnesses.
  }
}

export const objectKey = (o: DbObject) => [o.schema, o.name].filter(Boolean).join('.');

export function quote(s: Source, n: string) {
  if (s.kind === 'sqlserver' || s.kind === 'access') return '[' + n.replaceAll(']', ']]') + ']';
  const q = s.kind === 'mysql' ? '`' : '"';
  return q + n.replaceAll(q, q + q) + q;
}

export const qualified = (s: Source, o: DbObject) =>
  [o.schema, o.name]
    .filter((x): x is string => !!x)
    .map((x) => quote(s, x))
    .join('.');

export function text(v: Cell): string {
  return v === null
    ? 'NULL'
    : typeof v === 'object'
      ? v.blob != null
        ? 'BLOB (' + v.blob + ' bytes)'
        : 'Binary'
      : String(v);
}

export function literal(v: Cell): string {
  if (v === null) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v !== 'string' || v.includes('\0')) throw Error('Binary values cannot be edited in this grid.');
  return "'" + v.replaceAll("'", "''") + "'";
}

/** Cross-dialect NULL-safe equality predicate (works on SQLite, Postgres, MySQL, SQL Server). */
export function eqPredicate(s: Source, col: string, v: Cell): string {
  const q = quote(s, col);
  return v === null ? q + ' IS NULL' : q + ' = ' + literal(v);
}

export const PAGE_SIZES = [100, 500, 1000, 5000, 10000, 25000, 50000] as const;
export const DEFAULT_PAGE_SIZE = 10000;

export function readPageSize(): number {
  try {
    const raw = Number(localStorage.getItem('vcore.db.pageSize'));
    if ((PAGE_SIZES as readonly number[]).includes(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_PAGE_SIZE;
}

export function browse(
  s: Source,
  o: DbObject,
  page = 0,
  where = '',
  sort = '',
  pageSize = DEFAULT_PAGE_SIZE,
) {
  const fields = '*';
  const ms = s.kind === 'sqlserver',
    acc = s.kind === 'access',
    odbc = s.kind === 'odbc';
  const order =
    sort ||
    o.cols
      .filter((c) => c.pk)
      .map((c) => quote(s, c.name))
      .join(', ') ||
    (ms ? '(SELECT NULL)' : '');
  if (acc) {
    return (
      'SELECT TOP ' +
      pageSize +
      ' ' +
      fields +
      ' FROM ' +
      qualified(s, o) +
      (where ? ' WHERE ' + where : '') +
      (order ? ' ORDER BY ' + order : '') +
      ';'
    );
  }
  return (
    'SELECT ' +
    fields +
    ' FROM ' +
    qualified(s, o) +
    (where ? ' WHERE ' + where : '') +
    (order ? ' ORDER BY ' + order : '') +
    (odbc
      ? ''
      : ms
        ? ' OFFSET ' + page * pageSize + ' ROWS FETCH NEXT ' + pageSize + ' ROWS ONLY'
        : ' LIMIT ' + pageSize + ' OFFSET ' + page * pageSize) +
    ';'
  );
}

export function routineStub(s: Source, o: DbObject): string {
  const target = qualified(s, o);
  const args = o.params?.trim() ? '/* ' + o.params.trim() + ' */' : '';
  if (o.type === 'procedure') {
    if (s.kind === 'sqlserver') return `EXEC ${target}${args ? ' ' + args : ''};`;
    return `CALL ${target}(${args});`;
  }
  if (s.kind === 'postgres') return `SELECT * FROM ${target}(${args});`;
  return `SELECT ${target}(${args});`;
}

export function parseConnectionUrl(raw: string): Partial<Source> | null {
  const trimmed = raw.trim();
  if (!trimmed.includes('://')) return null;
  try {
    const normalized = trimmed.replace(/^sqlserver:\/\//i, 'mssql://').replace(/^postgresql:\/\//i, 'postgres://');
    const url = new URL(normalized);
    const proto = url.protocol.replace(/:$/, '').toLowerCase();
    let kind: Kind = 'postgres';
    let engine = 'PostgreSQL';
    let defaultPort = 5432;
    if (proto === 'mysql' || proto === 'mariadb') {
      kind = 'mysql';
      engine = proto === 'mariadb' ? 'MariaDB' : 'MySQL';
      defaultPort = 3306;
    } else if (proto === 'mssql') {
      kind = 'sqlserver';
      engine = 'SQL Server';
      defaultPort = 1433;
    } else if (proto === 'access') {
      return {
        kind: 'access',
        engine: 'Microsoft Access',
        path: decodeURIComponent(url.pathname.replace(/^\/([A-Za-z]:)/, '$1')),
      };
    } else if (proto === 'sqlite' || proto === 'file') {
      const p = decodeURIComponent(url.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
      if (/\.(accdb|mdb)$/i.test(p)) {
        return { kind: 'access', engine: 'Microsoft Access', path: p };
      }
      return {
        kind: 'sqlite',
        engine: 'SQLite',
        path: p,
      };
    } else if (proto !== 'postgres') {
      return null;
    }
    const sslmode = url.searchParams.get('sslmode') || url.searchParams.get('encrypt') || '';
    const tls = !['disable', 'false', '0'].includes(sslmode.toLowerCase());
    return {
      kind,
      engine,
      host: url.hostname || 'localhost',
      port: url.port ? Number(url.port) : defaultPort,
      database: decodeURIComponent(url.pathname.replace(/^\//, '')),
      user: decodeURIComponent(url.username || ''),
      password: decodeURIComponent(url.password || ''),
      tls,
      name: url.hostname ? `${engine} (${url.hostname})` : engine,
    };
  } catch {
    return null;
  }
}

export const languages = {
  local: 'sqlite',
  sqlite: 'sqlite',
  access: 'transactsql',
  postgres: 'postgresql',
  mysql: 'mysql',
  sqlserver: 'transactsql',
  odbc: 'sql',
} as const;

export function catalog(source: Source) {
  return request<{ objects: DbObject[]; truncated?: boolean }>('schema', { source });
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
