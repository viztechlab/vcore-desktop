import {
  literal,
  qualified,
  quote,
  routineStub,
  text,
  type Cell,
  type DbObject,
  type FilterRule,
  type Kind,
  type Source,
} from './model';

export type SqlStatement = { text: string; start: number; end: number };

/**
 * Lexer-aware SQL statement splitter.
 * Respects single/double/backtick quotes, line/block comments, PostgreSQL $$ dollar-quotes,
 * SQLite BEGIN ... END compound trigger blocks, and SQL Server GO batch separators.
 */
export function splitStatements(sql: string, kind: Kind): SqlStatement[] {
  const out: SqlStatement[] = [];
  const n = sql.length;
  let i = 0;
  let start = 0;
  let beginDepth = 0;

  const pushSlice = (from: number, to: number) => {
    const raw = sql.slice(from, to);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const lead = raw.indexOf(trimmed);
    out.push({ text: trimmed, start: from + lead, end: from + lead + trimmed.length });
  };

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1] || '';

    // Line comment --
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') i++;
      continue;
    }
    // MySQL # line comment
    if (ch === '#' && kind === 'mysql') {
      i++;
      while (i < n && sql[i] !== '\n') i++;
      continue;
    }
    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n - 1 && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    // Quoted strings / identifiers
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      i++;
      while (i < n) {
        if (sql[i] === '\\' && kind === 'mysql' && q === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === q) {
          if (sql[i + 1] === q) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // PostgreSQL dollar-quoted strings ($tag$ ... $tag$)
    if (ch === '$' && kind === 'postgres') {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const tag = m[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        i = endIdx >= 0 ? endIdx + tag.length : n;
        continue;
      }
    }
    // SQL Server standalone GO separator on its own line
    if (kind === 'sqlserver' && (i === 0 || sql[i - 1] === '\n')) {
      const m = sql.slice(i).match(/^[ \t]*GO[ \t]*(?:\r?\n|$)/i);
      if (m) {
        pushSlice(start, i);
        i += m[0].length;
        start = i;
        beginDepth = 0;
        continue;
      }
    }
    // Track BEGIN ... END for triggers / procedural blocks
    if (/[A-Za-z_]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(sql[i - 1]))) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(sql[j])) j++;
      const word = sql.slice(i, j).toUpperCase();
      if (word === 'BEGIN') beginDepth++;
      else if (word === 'END' && beginDepth > 0) beginDepth--;
      i = j;
      continue;
    }
    if (ch === ';' && beginDepth === 0) {
      pushSlice(start, i + 1);
      i++;
      start = i;
      continue;
    }
    i++;
  }
  pushSlice(start, n);
  return out;
}

/** Returns the statement enclosing `cursor`, falling back to the nearest statement or entire SQL. */
export function statementAtCursor(sql: string, cursor: number, kind: Kind): string {
  const stmts = splitStatements(sql, kind);
  if (!stmts.length) return sql;
  const exact = stmts.find((s) => cursor >= s.start && cursor <= s.end);
  if (exact) return exact.text;
  let before: SqlStatement | undefined;
  for (let i = stmts.length - 1; i >= 0; i--) {
    if (stmts[i].end <= cursor) {
      before = stmts[i];
      break;
    }
  }
  return (before || stmts[0]).text;
}

export type ParamToken = { key: string; label: string; kind: 'named' | 'positional' };

/** Extracts unique parameter placeholders outside strings and comments. */
export function extractParameters(sql: string): ParamToken[] {
  const found: ParamToken[] = [];
  const seen = new Set<string>();
  const n = sql.length;
  let i = 0;
  let posCount = 0;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1] || '';
    if (ch === '-' && next === '-') {
      while (i < n && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n - 1 && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      i++;
      while (i < n) {
        if (sql[i] === q && sql[i + 1] === q) {
          i += 2;
          continue;
        }
        if (sql[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Skip Postgres ::cast syntax
    if (ch === ':' && next === ':') {
      i += 2;
      continue;
    }
    if ((ch === ':' || ch === '@') && /[A-Za-z_]/.test(next)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(sql[j])) j++;
      const token = sql.slice(i, j);
      if (!seen.has(token)) {
        seen.add(token);
        found.push({ key: token, label: token, kind: 'named' });
      }
      i = j;
      continue;
    }
    if (ch === '$' && /[1-9]/.test(next)) {
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      const token = sql.slice(i, j);
      if (!seen.has(token)) {
        seen.add(token);
        found.push({ key: token, label: token, kind: 'named' });
      }
      i = j;
      continue;
    }
    if (ch === '?') {
      posCount++;
      const key = '?' + posCount;
      found.push({ key, label: 'Param #' + posCount, kind: 'positional' });
      i++;
      continue;
    }
    i++;
  }
  return found;
}

export type ParamValue = { value: string; type: 'string' | 'number' | 'boolean' | 'null' };

function coerceParam(p: ParamValue): Cell {
  if (p.type === 'null') return null;
  if (p.type === 'boolean') return p.value.toLowerCase() === 'true' || p.value === '1';
  if (p.type === 'number') {
    const n = Number(p.value);
    if (!Number.isFinite(n)) throw Error(`Invalid number value: ${p.value}`);
    return n;
  }
  return p.value;
}

/**
 * Prepares parameterized SQL:
 * - SQLite uses true positional `?` bindings sent via `params` array.
 * - Remote engines safely escape typed literals outside strings/comments.
 */
export function applyParameters(
  sql: string,
  values: Record<string, ParamValue>,
  usePositionalBind: boolean,
): { sql: string; params: Cell[] } {
  let out = '';
  const bound: Cell[] = [];
  const n = sql.length;
  let i = 0;
  let posCount = 0;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1] || '';
    if (ch === '-' && next === '-') {
      const start = i;
      while (i < n && sql[i] !== '\n') i++;
      out += sql.slice(start, i);
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < n - 1 && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      out += sql.slice(start, i);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      const start = i;
      i++;
      while (i < n) {
        if (sql[i] === q && sql[i + 1] === q) {
          i += 2;
          continue;
        }
        if (sql[i] === q) {
          i++;
          break;
        }
        i++;
      }
      out += sql.slice(start, i);
      continue;
    }
    if (ch === ':' && next === ':') {
      out += '::';
      i += 2;
      continue;
    }
    if ((ch === ':' || ch === '@') && /[A-Za-z_]/.test(next)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(sql[j])) j++;
      const key = sql.slice(i, j);
      const val = coerceParam(values[key] ?? { value: '', type: 'string' });
      if (usePositionalBind) {
        bound.push(val);
        out += '?';
      } else {
        out += literal(val);
      }
      i = j;
      continue;
    }
    if (ch === '$' && /[1-9]/.test(next)) {
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      const key = sql.slice(i, j);
      const val = coerceParam(values[key] ?? { value: '', type: 'string' });
      if (usePositionalBind) {
        bound.push(val);
        out += '?';
      } else {
        out += literal(val);
      }
      i = j;
      continue;
    }
    if (ch === '?') {
      posCount++;
      const key = '?' + posCount;
      const val = coerceParam(values[key] ?? { value: '', type: 'string' });
      if (usePositionalBind) {
        bound.push(val);
        out += '?';
      } else {
        out += literal(val);
      }
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return { sql: out, params: bound };
}

export const FILTER_OPERATORS = [
  '=',
  '!=',
  '>',
  '<',
  '>=',
  '<=',
  'LIKE',
  'NOT LIKE',
  'IN',
  'IS NULL',
  'IS NOT NULL',
  'BETWEEN',
] as const;

function numOrLit(v: string) {
  return /^-?\d+(\.\d+)?$/.test(v) ? v : literal(v);
}

function escCsvCell(s: string) {
  return /[",\n\r]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function escMdCell(s: string) {
  return s.replaceAll('|', '\\|').replaceAll('\n', ' ');
}

export function buildWhereClause(source: Source, rules: FilterRule[]): string {
  const active = rules.filter((r) => r.column && (r.operator === 'IS NULL' || r.operator === 'IS NOT NULL' || r.value.trim() !== ''));
  if (!active.length) return '';
  return active
    .map((r, idx) => {
      const col = quote(source, r.column);
      let expr: string;
      if (r.operator === 'IS NULL' || r.operator === 'IS NOT NULL') {
        expr = `${col} ${r.operator}`;
      } else if (r.operator === 'IN') {
        const items = r.value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => (/^-?\d+(\.\d+)?$/.test(s) ? s : literal(s)));
        expr = `${col} IN (${items.join(', ') || "''"})`;
      } else if (r.operator === 'BETWEEN') {
        const parts = r.value.split(',').map((s) => s.trim());
        const a = parts[0] || '';
        const b = parts[1] || a;
        expr = `${col} BETWEEN ${numOrLit(a)} AND ${numOrLit(b)}`;
      } else {
        const raw = r.value;
        const val =
          (r.operator === '=' || r.operator === '!=' || r.operator === '>' || r.operator === '<' || r.operator === '>=' || r.operator === '<=') &&
          /^-?\d+(\.\d+)?$/.test(raw.trim())
            ? raw.trim()
            : literal(raw);
        expr = `${col} ${r.operator} ${val}`;
      }
      return idx === 0 ? expr : `${r.logic} ${expr}`;
    })
    .join(' ');
}

export type CopyFormat = 'tsv' | 'csv' | 'json' | 'markdown' | 'insert' | 'update' | 'in';

export function formatRowsForCopy(
  source: Source,
  obj: DbObject | undefined,
  columns: string[],
  rows: Cell[][],
  format: CopyFormat,
  colIdx = 0,
): string {
  if (format === 'tsv') {
    return [columns, ...rows.map((r) => r.map(text))].map((r) => r.join('\t')).join('\n');
  }
  if (format === 'csv') {
    return [columns, ...rows.map((r) => r.map((v) => (v === null ? '' : text(v))))]
      .map((r) => r.map(escCsvCell).join(','))
      .join('\n');
  }
  if (format === 'json') {
    return JSON.stringify(
      rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))),
      null,
      2,
    );
  }
  if (format === 'markdown') {
    const header = '| ' + columns.map(escMdCell).join(' | ') + ' |';
    const sep = '| ' + columns.map(() => '---').join(' | ') + ' |';
    const body = rows.map((r) => '| ' + r.map((v) => escMdCell(text(v))).join(' | ') + ' |');
    return [header, sep, ...body].join('\n');
  }
  if (format === 'in') {
    const vals = [...new Set(rows.map((r) => literal(r[colIdx])))];
    return `(${vals.join(', ')})`;
  }
  const table = obj ? qualified(source, obj) : quote(source, 'table_name');
  const qCols = columns.map((c) => quote(source, c));
  if (format === 'insert') {
    return rows
      .map((r) => `INSERT INTO ${table} (${qCols.join(', ')}) VALUES (${r.map(literal).join(', ')});`)
      .join('\n');
  }
  // UPDATE statements keyed by PK columns (or first column if no PK)
  const pkIndexes = obj
    ? columns.map((c, i) => (obj.cols.find((col) => col.name === c)?.pk ? i : -1)).filter((i) => i >= 0)
    : [0];
  const keyCols = pkIndexes.length ? pkIndexes : [0];
  return rows
    .map((r) => {
      const sets = columns
        .map((_, i) => (keyCols.includes(i) ? '' : `${qCols[i]} = ${literal(r[i])}`))
        .filter(Boolean);
      const wheres = keyCols.map((i) => (r[i] === null ? `${qCols[i]} IS NULL` : `${qCols[i]} = ${literal(r[i])}`));
      return `UPDATE ${table} SET ${sets.join(', ') || `${qCols[0]} = ${literal(r[0])}`} WHERE ${wheres.join(' AND ')};`;
    })
    .join('\n');
}

/** Sub-millisecond fuzzy score (higher is better; -1 means no match). */
export function fuzzyScore(query: string, target: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = target.toLowerCase();
  const exactIdx = t.indexOf(q);
  if (exactIdx === 0) return 1000 - t.length;
  if (exactIdx > 0) return 600 - exactIdx * 2 - t.length;
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++;
      streak++;
      score += 10 + streak * 4 + (ti === 0 || /[_.\-\s]/.test(t[ti - 1]) ? 12 : 0);
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score - t.length : -1;
}

/**
 * Infer the single backing table of a SELECT query so custom SQL query tabs
 * (e.g. `SELECT * FROM dbo.users WHERE ...` or `SELECT id, name FROM orders`)
 * can offer inline editing, insert, and delete just like table browse tabs.
 * Returns undefined for joins, unions, group-by, distinct, or subqueries.
 */
export function inferEditableObject(sql: string, objects: DbObject[]): DbObject | undefined {
  if (!sql.trim() || !objects.length) return undefined;
  const cleaned = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''")
    .trim();
  if (!/^(?:select)\b/i.test(cleaned)) return undefined;
  if (/\b(join|union|intersect|except|group\s+by|having|distinct|into)\b/i.test(cleaned)) {
    return undefined;
  }
  const fromMatch = /\bfrom\s+((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[A-Za-z_][\w$]*)(?:\s*\.\s*(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[A-Za-z_][\w$]*))?)(?:\s+(?:as\s+)?[A-Za-z_][\w$]*)?(?:\s*(?:where|order\s+by|limit|offset|fetch|for|;|$))/i.exec(
    cleaned,
  );
  if (!fromMatch) return undefined;
  const rawIdent = fromMatch[1].replace(/\s+/g, '');
  const parts = rawIdent
    .split('.')
    .map((p) => p.replace(/^[["`]|[\]"`]$/g, '').trim())
    .filter(Boolean);
  if (!parts.length || parts.length > 2) return undefined;
  const tables = objects.filter((o) => o.type === 'table');
  if (parts.length === 2) {
    const [schema, name] = parts;
    return tables.find(
      (t) =>
        (t.schema || '').toLowerCase() === schema.toLowerCase() &&
        t.name.toLowerCase() === name.toLowerCase(),
    );
  }
  const target = parts[0].toLowerCase();
  const matches = tables.filter((t) => t.name.toLowerCase() === target);
  if (matches.length === 1) return matches[0];
  return matches.find((t) => !t.schema || /^(dbo|public|main)$/i.test(t.schema));
}

export type ScriptAction =
  | 'select_top'
  | 'select'
  | 'insert'
  | 'update'
  | 'delete'
  | 'create'
  | 'alter'
  | 'drop'
  | 'drop_create'
  | 'execute';

/** Generate SSMS-style SQL scripts for a database object across all supported dialects. */
export function scriptObjectSql(source: Source, obj: DbObject, action: ScriptAction): string {
  const tbl = qualified(source, obj);
  const cols = obj.cols.map((c) => quote(source, c.name));
  const colList = cols.length ? cols.join(',\n  ') : '*';
  const pkCols = obj.cols.filter((c) => c.pk);
  const nonPkCols = obj.cols.filter((c) => !c.pk);

  if (action === 'select_top') {
    if (source.kind === 'access') {
      return `SELECT TOP 1000\n  ${colList}\nFROM ${tbl};`;
    }
    if (source.kind === 'sqlserver' || source.kind === 'odbc') {
      return `SELECT TOP (1000)\n  ${colList}\nFROM ${tbl};`;
    }
    return `SELECT\n  ${colList}\nFROM ${tbl}\nLIMIT 1000;`;
  }
  if (action === 'select') {
    return `SELECT\n  ${colList}\nFROM ${tbl};`;
  }
  if (action === 'insert') {
    const insertCols = nonPkCols.length ? nonPkCols : obj.cols;
    const names = insertCols.map((c) => quote(source, c.name)).join(', ');
    const vals = insertCols.map((c) => `<${c.name}, ${c.type || 'value'}>`).join(', ');
    return `INSERT INTO ${tbl} (${names || 'col1'})\nVALUES (${vals || "'value'"});`;
  }
  if (action === 'update') {
    const setCols = (nonPkCols.length ? nonPkCols : obj.cols)
      .map((c) => `  ${quote(source, c.name)} = <${c.name}, ${c.type || 'value'}>`)
      .join(',\n');
    const whereCols = (pkCols.length ? pkCols : obj.cols.slice(0, 1))
      .map((c) => `${quote(source, c.name)} = <${c.name}>`)
      .join(' AND ');
    return `UPDATE ${tbl}\nSET\n${setCols || '  col1 = <value>'}\nWHERE ${whereCols || '1 = 0'};`;
  }
  if (action === 'delete') {
    const whereCols = (pkCols.length ? pkCols : obj.cols.slice(0, 1))
      .map((c) => `${quote(source, c.name)} = <${c.name}>`)
      .join(' AND ');
    return `DELETE FROM ${tbl}\nWHERE ${whereCols || '1 = 0'};`;
  }
  if (action === 'execute') {
    return routineStub(source, obj);
  }
  const synthesizeCreate = () => {
    if (obj.ddl.trim()) return obj.ddl.trim();
    if (obj.type === 'table') {
      const defs = obj.cols.map((c) => {
        const parts = [`  ${quote(source, c.name)} ${c.type || 'TEXT'}`];
        if (c.pk) parts.push('PRIMARY KEY');
        if (c.nullable === false && !c.pk) parts.push('NOT NULL');
        if (c.default) parts.push(`DEFAULT ${c.default}`);
        return parts.join(' ');
      });
      return `CREATE TABLE ${tbl} (\n${defs.join(',\n')}\n);`;
    }
    return `-- Definition not available for ${obj.type} ${tbl}`;
  };
  const dropKeyword =
    obj.type === 'view'
      ? 'VIEW'
      : obj.type === 'procedure'
        ? 'PROCEDURE'
        : obj.type === 'function'
          ? 'FUNCTION'
          : obj.type === 'index'
            ? 'INDEX'
            : obj.type === 'trigger'
              ? 'TRIGGER'
              : 'TABLE';
  const dropStmt =
    obj.type === 'index' &&
    (source.kind === 'sqlserver' || source.kind === 'mysql' || source.kind === 'access') &&
    obj.table
      ? source.kind === 'sqlserver'
        ? `DROP INDEX IF EXISTS ${quote(source, obj.name)} ON ${obj.schema ? `${quote(source, obj.schema)}.` : ''}${quote(source, obj.table)};`
        : `DROP INDEX ${quote(source, obj.name)} ON ${obj.schema ? `${quote(source, obj.schema)}.` : ''}${quote(source, obj.table)};`
      : source.kind === 'access'
        ? `DROP ${dropKeyword} ${tbl};`
        : `DROP ${dropKeyword} IF EXISTS ${tbl};`;

  if (action === 'create') return synthesizeCreate();
  if (action === 'drop') return dropStmt;
  if (action === 'drop_create') {
    return source.kind === 'sqlserver'
      ? `${dropStmt}\nGO\n\n${synthesizeCreate()}`
      : `${dropStmt}\n\n${synthesizeCreate()}`;
  }
  if (action === 'alter') {
    if (obj.type === 'table') {
      if (source.kind === 'sqlserver') {
        return `ALTER TABLE ${tbl}\n  ADD ${quote(source, 'new_column')} NVARCHAR(255) NULL;`;
      }
      if (source.kind === 'mysql') {
        return `ALTER TABLE ${tbl}\n  ADD COLUMN ${quote(source, 'new_column')} VARCHAR(255) NULL;`;
      }
      if (source.kind === 'access') {
        return `ALTER TABLE ${tbl}\n  ADD COLUMN ${quote(source, 'new_column')} TEXT(255);`;
      }
      return `ALTER TABLE ${tbl}\n  ADD COLUMN ${quote(source, 'new_column')} TEXT;`;
    }
    const ddl = synthesizeCreate();
    if (/^\s*CREATE\s+/i.test(ddl)) {
      if (source.kind === 'sqlserver') {
        return ddl.replace(/^\s*CREATE\s+/i, 'ALTER ');
      }
      if (source.kind === 'postgres' || source.kind === 'mysql') {
        return ddl.replace(/^\s*CREATE\s+(?:OR\s+REPLACE\s+)?/i, 'CREATE OR REPLACE ');
      }
    }
    return ddl;
  }
  return synthesizeCreate();
}

export type NewObjectKind =
  | 'table'
  | 'view'
  | 'procedure'
  | 'function_scalar'
  | 'function_table'
  | 'index'
  | 'trigger';

/** Dialect-accurate CREATE templates for SSMS-style parent folder "New ..." actions. */
export function newObjectTemplate(source: Source, kind: NewObjectKind): { title: string; sql: string } {
  const k = source.kind;
  switch (kind) {
    case 'table':
      if (k === 'sqlserver') {
        return {
          title: 'New Table',
          sql: `CREATE TABLE [dbo].[new_table] (\n  [id] BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,\n  [name] NVARCHAR(200) NOT NULL,\n  [created_at] DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()\n);\nGO`,
        };
      }
      if (k === 'postgres') {
        return {
          title: 'New Table',
          sql: `CREATE TABLE "public"."new_table" (\n  "id" BIGSERIAL PRIMARY KEY,\n  "name" TEXT NOT NULL,\n  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()\n);`,
        };
      }
      if (k === 'mysql') {
        return {
          title: 'New Table',
          sql: "CREATE TABLE `new_table` (\n  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,\n  `name` VARCHAR(200) NOT NULL,\n  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
        };
      }
      if (k === 'access') {
        return {
          title: 'New Table',
          sql: `CREATE TABLE [new_table] (\n  [id] AUTOINCREMENT PRIMARY KEY,\n  [name] TEXT(200) NOT NULL,\n  [created_at] DATETIME\n);`,
        };
      }
      return {
        title: 'New Table',
        sql: `CREATE TABLE "new_table" (\n  "id" INTEGER PRIMARY KEY AUTOINCREMENT,\n  "name" TEXT NOT NULL,\n  "created_at" TEXT NOT NULL DEFAULT (datetime('now'))\n);`,
      };

    case 'view':
      if (k === 'sqlserver') {
        return {
          title: 'New View',
          sql: `CREATE OR ALTER VIEW [dbo].[vw_new_view]\nAS\nSELECT\n  1 AS [id]\n;\nGO`,
        };
      }
      if (k === 'postgres') {
        return {
          title: 'New View',
          sql: `CREATE OR REPLACE VIEW "public"."vw_new_view" AS\nSELECT\n  1 AS "id";`,
        };
      }
      if (k === 'mysql') {
        return {
          title: 'New View',
          sql: "CREATE OR REPLACE VIEW `vw_new_view` AS\nSELECT\n  1 AS `id`;",
        };
      }
      if (k === 'access') {
        return {
          title: 'New View',
          sql: `CREATE VIEW [vw_new_view] AS\nSELECT *\nFROM [table_name];`,
        };
      }
      return {
        title: 'New View',
        sql: `CREATE VIEW IF NOT EXISTS "vw_new_view" AS\nSELECT\n  1 AS "id";`,
      };

    case 'procedure':
      if (k === 'sqlserver') {
        return {
          title: 'New Stored Procedure',
          sql: `CREATE OR ALTER PROCEDURE [dbo].[usp_new_procedure]\n  @param1 INT = NULL\nAS\nBEGIN\n  SET NOCOUNT ON;\n\n  SELECT @param1 AS [param1];\nEND;\nGO`,
        };
      }
      if (k === 'postgres') {
        return {
          title: 'New Stored Procedure',
          sql: `CREATE OR REPLACE PROCEDURE "public"."sp_new_procedure"(p_param1 INTEGER)\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  RAISE NOTICE 'param1 = %', p_param1;\nEND;\n$$;`,
        };
      }
      return {
        title: 'New Stored Procedure',
        sql: "CREATE PROCEDURE `sp_new_procedure`(IN p_param1 INT)\nBEGIN\n  SELECT p_param1 AS `param1`;\nEND;",
      };

    case 'function_scalar':
      if (k === 'sqlserver') {
        return {
          title: 'New Scalar Function',
          sql: `CREATE OR ALTER FUNCTION [dbo].[fn_new_function](@input NVARCHAR(200))\nRETURNS NVARCHAR(200)\nAS\nBEGIN\n  RETURN LTRIM(RTRIM(@input));\nEND;\nGO`,
        };
      }
      if (k === 'postgres') {
        return {
          title: 'New Scalar Function',
          sql: `CREATE OR REPLACE FUNCTION "public"."fn_new_function"(p_input TEXT)\nRETURNS TEXT\nLANGUAGE sql\nIMMUTABLE\nAS $$\n  SELECT TRIM(p_input);\n$$;`,
        };
      }
      return {
        title: 'New Scalar Function',
        sql: "CREATE FUNCTION `fn_new_function`(p_input VARCHAR(200))\nRETURNS VARCHAR(200)\nDETERMINISTIC\nBEGIN\n  RETURN TRIM(p_input);\nEND;",
      };

    case 'function_table':
      if (k === 'sqlserver') {
        return {
          title: 'New Table-Valued Function',
          sql: `CREATE OR ALTER FUNCTION [dbo].[fn_new_table_function](@limit INT)\nRETURNS TABLE\nAS\nRETURN (\n  SELECT TOP (@limit) 1 AS [id]\n);\nGO`,
        };
      }
      return {
        title: 'New Table-Valued Function',
        sql: `CREATE OR REPLACE FUNCTION "public"."fn_new_table_function"(p_limit INTEGER)\nRETURNS TABLE ("id" INTEGER)\nLANGUAGE sql\nAS $$\n  SELECT 1 AS "id" LIMIT p_limit;\n$$;`,
      };

    case 'index':
      if (k === 'sqlserver') {
        return {
          title: 'New Index',
          sql: `CREATE NONCLUSTERED INDEX [IX_table_name_column]\nON [dbo].[table_name] ([column_name]);\nGO`,
        };
      }
      if (k === 'mysql') {
        return {
          title: 'New Index',
          sql: "CREATE INDEX `idx_table_name_column`\nON `table_name` (`column_name`);",
        };
      }
      if (k === 'access') {
        return {
          title: 'New Index',
          sql: `CREATE INDEX [idx_table_name_column]\nON [table_name] ([column_name]);`,
        };
      }
      return {
        title: 'New Index',
        sql: `CREATE INDEX IF NOT EXISTS "idx_table_name_column"\nON "table_name" ("column_name");`,
      };

    case 'trigger':
      if (k === 'sqlserver') {
        return {
          title: 'New Trigger',
          sql: `CREATE OR ALTER TRIGGER [dbo].[trg_table_name_audit]\nON [dbo].[table_name]\nAFTER INSERT, UPDATE\nAS\nBEGIN\n  SET NOCOUNT ON;\n  -- trigger logic here\nEND;\nGO`,
        };
      }
      if (k === 'postgres') {
        return {
          title: 'New Trigger',
          sql: `CREATE OR REPLACE FUNCTION "public"."fn_trg_table_name_audit"()\nRETURNS TRIGGER\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  RETURN NEW;\nEND;\n$$;\n\nCREATE TRIGGER "trg_table_name_audit"\nAFTER INSERT OR UPDATE ON "public"."table_name"\nFOR EACH ROW\nEXECUTE FUNCTION "public"."fn_trg_table_name_audit"();`,
        };
      }
      if (k === 'mysql') {
        return {
          title: 'New Trigger',
          sql: "CREATE TRIGGER `trg_table_name_audit`\nAFTER INSERT ON `table_name`\nFOR EACH ROW\nBEGIN\n  -- trigger logic here\nEND;",
        };
      }
      return {
        title: 'New Trigger',
        sql: `CREATE TRIGGER IF NOT EXISTS "trg_table_name_audit"\nAFTER INSERT ON "table_name"\nBEGIN\n  SELECT 1;\nEND;`,
      };
  }
}
