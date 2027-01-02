import { useMemo, useState } from 'react';
import { Code2, Download, Plus, Trash2 } from 'lucide-react';
import { Combobox } from '../components/ui/Combobox';
import { saveBlobDownload } from '../lib/downloads';
import { Action, Choice, Field } from './Controls';
import {
  catalog,
  errorText,
  literal,
  objectKey,
  qualified,
  quote,
  request,
  text,
  type DbObject,
  type Draft,
  type Grid,
  type Source,
} from './model';

/** Structural Schema Diff comparing tables, columns, indexes, and routines + generating migration SQL. */
export function Compare({
  source,
  sources,
  objects,
  openMigration,
}: {
  source: Source;
  sources: Source[];
  objects: DbObject[];
  openMigration: (sql: string, name: string) => void;
}) {
  const [targetId, setTargetId] = useState('');
  const [status, setStatus] = useState('');
  const [entries, setEntries] = useState<{ kind: 'add' | 'drop' | 'alter'; title: string; detail: string }[]>([]);
  const [migrationSql, setMigrationSql] = useState('');

  async function runCompare(id: string) {
    const other = sources.find((s) => s.id === id);
    if (!other) return;
    setTargetId(id);
    setStatus('Reading target catalog...');
    setEntries([]);
    setMigrationSql('');
    try {
      const result = await catalog(other);
      const aMap = new Map(objects.map((o) => [`${o.type}:${objectKey(o)}`, o]));
      const bMap = new Map(result.objects.map((o) => [`${o.type}:${objectKey(o)}`, o]));
      const diffs: { kind: 'add' | 'drop' | 'alter'; title: string; detail: string }[] = [];
      const sqlLines: string[] = [`-- Migration diff: align ${other.name} to match ${source.name}`];

      for (const composite of new Set([...aMap.keys(), ...bMap.keys()])) {
        const a = aMap.get(composite);
        const b = bMap.get(composite);
        if (a && !b) {
          diffs.push({
            kind: 'add',
            title: `+ Only in ${source.name}: ${a.type} ${objectKey(a)}`,
            detail: a.ddl || a.cols.map((c) => `${c.name} ${c.type}`).join(', '),
          });
          if (a.ddl) {
            sqlLines.push(a.ddl.endsWith(';') ? a.ddl : a.ddl + ';');
          } else if (a.type === 'table') {
            const colsDef = a.cols
              .map(
                (c) =>
                  `  ${quote(other, c.name)} ${c.type}${c.nullable === false ? ' NOT NULL' : ''}${c.pk ? ' PRIMARY KEY' : ''}`,
              )
              .join(',\n');
            sqlLines.push(`CREATE TABLE ${qualified(other, a)} (\n${colsDef}\n);`);
          }
          continue;
        }
        if (!a && b) {
          diffs.push({
            kind: 'drop',
            title: `- Only in ${other.name}: ${b.type} ${objectKey(b)}`,
            detail: b.ddl || b.cols.map((c) => `${c.name} ${c.type}`).join(', '),
          });
          if (b.type === 'table' || b.type === 'view') {
            sqlLines.push(`-- Review before dropping:\n-- DROP ${b.type.toUpperCase()} ${qualified(other, b)};`);
          }
          continue;
        }
        if (a && b && a.type === 'table') {
          const aCols = new Map(a.cols.map((c) => [c.name, c]));
          const bCols = new Map(b.cols.map((c) => [c.name, c]));
          const notes: string[] = [];
          for (const colName of new Set([...aCols.keys(), ...bCols.keys()])) {
            const ac = aCols.get(colName);
            const bc = bCols.get(colName);
            if (ac && !bc) {
              notes.push(`+ Column ${ac.name} (${ac.type})`);
              sqlLines.push(
                `ALTER TABLE ${qualified(other, a)} ADD COLUMN ${quote(other, ac.name)} ${ac.type}${ac.nullable === false ? ' NOT NULL' : ''};`,
              );
            } else if (!ac && bc) {
              notes.push(`- Column ${bc.name} (${bc.type})`);
              sqlLines.push(
                `-- Review before dropping:\n-- ALTER TABLE ${qualified(other, a)} DROP COLUMN ${quote(other, bc.name)};`,
              );
            } else if (ac && bc && (ac.type !== bc.type || ac.pk !== bc.pk || ac.nullable !== bc.nullable)) {
              notes.push(`~ Column ${ac.name}: ${bc.type} -> ${ac.type}`);
              sqlLines.push(
                `-- Type/constraint change on ${qualified(other, a)}.${quote(other, ac.name)}: ${bc.type} -> ${ac.type}`,
              );
            }
          }
          if (notes.length) {
            diffs.push({
              kind: 'alter',
              title: `~ Table ${objectKey(a)} (${notes.length} column changes)`,
              detail: notes.join('\n'),
            });
          }
        } else if (a && b && a.ddl !== b.ddl) {
          diffs.push({
            kind: 'alter',
            title: `~ Modified ${a.type}: ${objectKey(a)}`,
            detail: `${a.ddl || '(no DDL)'}\n--- vs ---\n${b.ddl || '(no DDL)'}`,
          });
        }
      }
      setEntries(diffs);
      setMigrationSql(diffs.length ? sqlLines.join('\n\n') : '');
      setStatus(diffs.length ? `${diffs.length} difference(s) detected.` : 'No differences in the reported catalog.');
    } catch (e) {
      setStatus(errorText(e));
    }
  }

  return (
    <>
      <p className="db-muted">
        Compare visible tables, columns, routines, and definitions from <strong>{source.name}</strong> against another
        connection and generate a reviewable migration draft.
      </p>
      {sources.length > 1 ? (
        <Combobox
          value={targetId}
          options={sources.filter((s) => s.id !== source.id).map((s) => ({ label: s.name, sublabel: s.engine, value: s.id }))}
          onChange={(id) => void runCompare(id)}
          placeholder="Compare with connection..."
        />
      ) : (
        <p>Add another connection first.</p>
      )}
      {status && <p role="status">{status}</p>}
      {entries.map((e) => (
        <div key={e.kind + ':' + e.title} className={`db-diff-card db-diff-${e.kind}`}>
          <strong>{e.title}</strong>
          <pre>{e.detail}</pre>
        </div>
      ))}
      {migrationSql && (
        <div className="db-row">
          <span className="grow" />
          <Action
            primary
            icon={Code2}
            label="Open migration SQL draft"
            click={() => openMigration(migrationSql, `Diff ${source.name}`)}
          />
        </div>
      )}
    </>
  );
}

type BuilderCol = {
  key: string;
  origName?: string;
  name: string;
  type: string;
  pk: boolean;
  nullable: boolean;
  defaultVal: string;
  fkTable: string;
  fkCol: string;
};

/** Visual Create Table AND Alter Existing Table Designer with live DDL generation. */
export function TableBuilder({
  source,
  existing,
  tables,
  open,
}: {
  source: Source;
  existing?: DbObject;
  tables: DbObject[];
  open: (s: string, title: string) => void;
}) {
  const isAlter = !!existing;
  const [name, setName] = useState(existing?.name || '');
  const [cols, setCols] = useState<BuilderCol[]>(() =>
    existing
      ? existing.cols.map((c) => {
          const fk = existing.links.find((l) => l.from === c.name);
          return {
            key: c.name,
            origName: c.name,
            name: c.name,
            type: c.type || 'TEXT',
            pk: c.pk,
            nullable: c.nullable !== false,
            defaultVal: c.default ?? '',
            fkTable: fk?.table || '',
            fkCol: fk?.to || '',
          };
        })
      : [{ key: 'primary', name: 'id', type: 'INTEGER', pk: true, nullable: false, defaultVal: '', fkTable: '', fkCol: '' }],
  );
  const [indexes, setIndexes] = useState<{ key: string; name: string; cols: string; unique: boolean }[]>([]);

  const ddl = useMemo(() => {
    if (!name.trim()) return '-- Enter a table name to preview DDL';
    const tbl = existing ? qualified(source, existing) : quote(source, name.trim());
    if (!isAlter) {
      const lines: string[] = [];
      for (const c of cols) {
        if (!c.name.trim()) continue;
        const parts = [quote(source, c.name.trim()), c.type];
        if (!c.nullable && !c.pk) parts.push('NOT NULL');
        if (c.defaultVal.trim()) parts.push('DEFAULT ' + c.defaultVal.trim());
        lines.push('  ' + parts.join(' '));
      }
      const pks = cols.filter((c) => c.pk && c.name.trim());
      if (pks.length) {
        lines.push('  PRIMARY KEY (' + pks.map((c) => quote(source, c.name.trim())).join(', ') + ')');
      }
      for (const c of cols) {
        if (c.name.trim() && c.fkTable.trim()) {
          lines.push(
            `  FOREIGN KEY (${quote(source, c.name.trim())}) REFERENCES ${quote(source, c.fkTable.trim())}(${quote(source, c.fkCol.trim() || 'id')})`,
          );
        }
      }
      const stmts = [`CREATE TABLE ${tbl} (\n${lines.join(',\n')}\n);`];
      for (const ix of indexes) {
        if (ix.name.trim() && ix.cols.trim()) {
          const ixCols = ix.cols
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => quote(source, s))
            .join(', ');
          stmts.push(
            `CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${quote(source, ix.name.trim())} ON ${tbl} (${ixCols});`,
          );
        }
      }
      return stmts.join('\n\n');
    }

    // Alter existing table: generate ALTER TABLE statements for added, renamed, and dropped columns + new indexes
    const stmts: string[] = [];
    const origNames = new Set(existing.cols.map((c) => c.name));
    const currentOrigNames = new Set(cols.map((c) => c.origName).filter(Boolean));
    for (const orig of origNames) {
      if (!currentOrigNames.has(orig)) {
        stmts.push(`ALTER TABLE ${tbl} DROP COLUMN ${quote(source, orig)};`);
      }
    }
    for (const c of cols) {
      if (!c.name.trim()) continue;
      if (!c.origName) {
        const parts = [quote(source, c.name.trim()), c.type];
        if (!c.nullable) parts.push('NOT NULL');
        if (c.defaultVal.trim()) parts.push('DEFAULT ' + c.defaultVal.trim());
        stmts.push(`ALTER TABLE ${tbl} ADD COLUMN ${parts.join(' ')};`);
      } else if (c.origName !== c.name.trim()) {
        stmts.push(
          `ALTER TABLE ${tbl} RENAME COLUMN ${quote(source, c.origName)} TO ${quote(source, c.name.trim())};`,
        );
      }
    }
    for (const ix of indexes) {
      if (ix.name.trim() && ix.cols.trim()) {
        const ixCols = ix.cols
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => quote(source, s))
          .join(', ');
        stmts.push(
          `CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${quote(source, ix.name.trim())} ON ${tbl} (${ixCols});`,
        );
      }
    }
    return stmts.length ? stmts.join('\n') : '-- No structural changes staged yet.';
  }, [name, cols, indexes, existing, isAlter, source]);

  const tableNames = useMemo(() => ['', ...tables.map((t) => t.name)], [tables]);

  return (
    <>
      <Field label="Table name" value={name} set={setName} />
      <div className="db-builder-list">
        {cols.map((c) => (
          <div className="db-builder-row" key={c.key}>
            <Field
              label="Column"
              value={c.name}
              set={(v) => setCols(cols.map((x) => (x === c ? { ...x, name: v } : x)))}
            />
            <Choice
              value={c.type}
              options={[
                'INTEGER',
                'BIGINT',
                'TEXT',
                'VARCHAR(255)',
                'BOOLEAN',
                'REAL',
                'DECIMAL(18,2)',
                'DATE',
                'TIMESTAMP',
                'JSONB',
                'UUID',
                'BLOB',
              ]}
              set={(type) => setCols(cols.map((x) => (x === c ? { ...x, type } : x)))}
            />
            <Field
              label="Default"
              value={c.defaultVal}
              placeholder="e.g. 0 or ''"
              set={(defaultVal) => setCols(cols.map((x) => (x === c ? { ...x, defaultVal } : x)))}
            />
            <label className="db-check">
              <input
                type="checkbox"
                checked={!c.nullable}
                onChange={(e) => setCols(cols.map((x) => (x === c ? { ...x, nullable: !e.target.checked } : x)))}
              />
              NN
            </label>
            {!isAlter && (
              <label className="db-check">
                <input
                  type="checkbox"
                  checked={c.pk}
                  onChange={(e) => setCols(cols.map((x) => (x === c ? { ...x, pk: e.target.checked } : x)))}
                />
                PK
              </label>
            )}
            <Action icon={Trash2} title="Remove column" click={() => setCols(cols.filter((x) => x !== c))} />
          </div>
        ))}
      </div>
      {!isAlter && tableNames.length > 1 && (
        <div className="db-row">
          <small className="db-muted">Optional foreign key: pick target table on any column in SQL preview or add below.</small>
        </div>
      )}
      <div className="db-row">
        <Action
          icon={Plus}
          label="Add column"
          click={() =>
            setCols([
              ...cols,
              {
                key: crypto.randomUUID(),
                name: '',
                type: 'TEXT',
                pk: false,
                nullable: true,
                defaultVal: '',
                fkTable: '',
                fkCol: '',
              },
            ])
          }
        />
        <Action
          icon={Plus}
          label="Add index"
          click={() =>
            setIndexes([
              ...indexes,
              { key: crypto.randomUUID(), name: `idx_${name || 'tbl'}_${indexes.length + 1}`, cols: '', unique: false },
            ])
          }
        />
      </div>
      {indexes.map((ix) => (
        <div className="db-row" key={ix.key}>
          <Field
            label="Index name"
            value={ix.name}
            set={(v) => setIndexes(indexes.map((x) => (x === ix ? { ...x, name: v } : x)))}
          />
          <Field
            label="Columns (comma separated)"
            value={ix.cols}
            placeholder="col1, col2"
            set={(v) => setIndexes(indexes.map((x) => (x === ix ? { ...x, cols: v } : x)))}
          />
          <label className="db-check">
            <input
              type="checkbox"
              checked={ix.unique}
              onChange={(e) => setIndexes(indexes.map((x) => (x === ix ? { ...x, unique: e.target.checked } : x)))}
            />
            Unique
          </label>
          <Action icon={Trash2} title="Remove index" click={() => setIndexes(indexes.filter((x) => x !== ix))} />
        </div>
      ))}
      <pre>{ddl}</pre>
      <Action
        primary
        label="Open SQL draft"
        disabled={!name.trim() || !cols.length || cols.some((c) => !c.name.trim())}
        click={() => open(ddl, (isAlter ? 'Alter ' : 'Create ') + name.trim())}
      />
    </>
  );
}

/** Dual-mode Exporter: instant loaded-rows export OR Rust streaming export up to 500,000 rows. */
export function ExportData({
  source,
  grid,
  draft,
}: {
  source: Source;
  grid?: Grid;
  draft: Draft;
}) {
  const [scope, setScope] = useState<'loaded' | 'stream'>('loaded');
  const [format, setFormat] = useState(grid ? 'CSV' : 'SQL');
  const [escapeFormulae, setEscapeFormulae] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, note] = useState('');

  const availableFormats =
    scope === 'stream'
      ? ['CSV', 'JSON', 'JSONL', 'SQL']
      : grid
        ? ['CSV', 'JSON', 'JSONL', 'XLSX', 'SQL']
        : ['SQL'];

  async function download() {
    setBusy(true);
    note('');
    try {
      const baseName = draft.name.replace(/[^\w.-]+/g, '_') + '.' + format.toLowerCase();
      if (scope === 'stream') {
        if (!draft.sql.trim()) throw Error('No SQL query to stream.');
        const picked = await window.__TAURI_INTERNALS__!.invoke<{ cancelled?: boolean; path?: string }>(
          'prepare_download_path',
          { fileName: baseName, ask: true },
        );
        if (!picked || picked.cancelled || !picked.path) {
          setBusy(false);
          return;
        }
        note('Streaming rows directly to disk...');
        const res = await request<{ path: string; rows: number; bytes: number; ms: number }>('export_stream', {
          source,
          sql: draft.sql,
          format: format.toLowerCase(),
          path: picked.path,
          tableName: draft.table || draft.name,
          escapeFormulae,
          confirmed: true,
        });
        note(
          `Streamed ${res.rows.toLocaleString()} rows (${(res.bytes / 1024).toFixed(1)} KiB in ${res.ms} ms) to ${res.path}`,
        );
        return;
      }

      let blob = new Blob([draft.sql], { type: 'text/plain' });
      if (grid && format !== 'SQL') {
        const matrix = [
          grid.columns,
          ...grid.rows.map((row) => row.map((c) => (c !== null && typeof c === 'object' ? text(c) : c))),
        ];
        if (format === 'CSV') {
          const papa = await import('papaparse');
          blob = new Blob([papa.unparse(matrix, { escapeFormulae })], { type: 'text/csv' });
        } else if (format === 'JSON') {
          blob = new Blob([JSON.stringify({ columns: grid.columns, rows: grid.rows }, null, 2)], {
            type: 'application/json',
          });
        } else if (format === 'JSONL') {
          const lines = grid.rows.map((r) =>
            JSON.stringify(Object.fromEntries(grid.columns.map((c, i) => [c, r[i]]))),
          );
          blob = new Blob([lines.join('\n') + '\n'], { type: 'application/x-ndjson' });
        } else if (format === 'XLSX') {
          const x = await import('@e965/xlsx'),
            book = x.utils.book_new();
          x.utils.book_append_sheet(book, x.utils.aoa_to_sheet(matrix), 'Results');
          blob = new Blob([x.write(book, { type: 'array', bookType: 'xlsx' })]);
        }
      }
      const result = await saveBlobDownload(blob, baseName);
      note(result ? 'Saved to ' + result : '');
    } catch (e) {
      note(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="db-row">
        <Action
          label="Loaded / filtered rows"
          active={scope === 'loaded'}
          click={() => setScope('loaded')}
        />
        <Action
          label="Stream full query to file (up to 500k rows)"
          active={scope === 'stream'}
          click={() => {
            setScope('stream');
            if (format === 'XLSX') setFormat('CSV');
          }}
        />
      </div>
      <p className="db-muted">
        {scope === 'stream'
          ? 'Streams directly from the Rust driver to disk, bypassing the 1,000-row / 5 MiB grid limit.'
          : format === 'SQL'
            ? 'Exports the current SQL draft text.'
            : `${grid?.rows.length ?? 0} loaded rows. Binary cells export as metadata labels.`}
      </p>
      <div className="db-row">
        <Choice options={availableFormats} value={availableFormats.includes(format) ? format : availableFormats[0]} set={setFormat} />
        <label className="db-check">
          <input type="checkbox" checked={escapeFormulae} onChange={(e) => setEscapeFormulae(e.target.checked)} />
          Escape CSV spreadsheet formulas
        </label>
        <span className="grow" />
        <Action icon={Download} label={busy ? 'Exporting...' : 'Save as'} primary disabled={busy} click={() => void download()} />
      </div>
      {status && <p role="status">{status}</p>}
    </>
  );
}

/** Smart Import Wizard: sheet picker, column mapping, type inference, NULL handling, and SQL draft generation. */
export function ImportData({
  source,
  tables,
  open,
}: {
  source: Source;
  tables: DbObject[];
  open: (sql: string, name: string) => void;
}) {
  const [tableName, setTableName] = useState('imported');
  const [sheets, setSheets] = useState<string[]>([]);
  const [activeSheet, setActiveSheet] = useState('');
  const [rawWorkbook, setRawWorkbook] = useState<{ buf: ArrayBuffer; title: string } | null>(null);
  const [data, setData] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<{ src: string; dst: string; include: boolean }[]>([]);
  const [inferTypes, setInferTypes] = useState(true);
  const [emptyAsNull, setEmptyAsNull] = useState(true);
  const [error, note] = useState('');

  const targetTableObj = useMemo(
    () => tables.find((t) => t.name.toLowerCase() === tableName.trim().toLowerCase()),
    [tables, tableName],
  );

  function loadMatrix(rows: unknown[][], title: string) {
    if (
      rows.length < 2 ||
      rows.length > 5001 ||
      !Array.isArray(rows[0]) ||
      rows.some((r) => !Array.isArray(r) || r.length !== rows[0].length)
    ) {
      throw Error('Use a header and 1-5,000 rows of equal length.');
    }
    const matrix = rows.map((r) => r.map((c) => String(c ?? '')));
    if (matrix[0].some((c) => !c.trim()) || new Set(matrix[0]).size !== matrix[0].length) {
      throw Error('Provide unique, nonempty column names.');
    }
    setTableName(title);
    setData(matrix);
    setMapping(matrix[0].map((col) => ({ src: col, dst: col, include: true })));
  }

  async function selectSheet(sheetName: string, buf: ArrayBuffer, title: string) {
    const x = await import('@e965/xlsx');
    const book = x.read(buf, { sheetRows: 5002 });
    const rows = x.utils.sheet_to_json<unknown[]>(book.Sheets[sheetName], {
      header: 1,
      defval: '',
      blankrows: false,
    });
    setActiveSheet(sheetName);
    loadMatrix(rows, title);
  }

  async function readFile(file: File) {
    note('');
    setData([]);
    setSheets([]);
    setRawWorkbook(null);
    try {
      if (file.size > 10 * 1024 * 1024) throw Error('Choose a file under 10 MiB.');
      const title = file.name.replace(/\.[^.]+$/, '');
      if (/\.sql$/i.test(file.name)) {
        open(await file.text(), title);
        return;
      }
      if (/\.csv$/i.test(file.name)) {
        const papa = await import('papaparse'),
          parsed = papa.parse<string[]>(await file.text(), { skipEmptyLines: true });
        if (parsed.errors.some((e) => e.type !== 'Delimiter')) throw Error(parsed.errors[0].message);
        loadMatrix(parsed.data, title);
      } else if (/\.jsonl?$/i.test(file.name)) {
        const rawText = (await file.text()).trim();
        let raw: unknown;
        if (/\.jsonl$/i.test(file.name) || (!rawText.startsWith('[') && !rawText.startsWith('{'))) {
          raw = rawText
            .split(/\r?\n/)
            .filter(Boolean)
            .map((l) => JSON.parse(l));
        } else {
          raw = JSON.parse(rawText);
        }
        let rows: unknown[][];
        if (Array.isArray(raw) && raw.length && raw.every((r) => r && typeof r === 'object' && !Array.isArray(r))) {
          const fields = Array.from(new Set(raw.flatMap((r) => Object.keys(r as Record<string, unknown>))));
          rows = [fields, ...raw.map((row) => fields.map((k) => (row as Record<string, unknown>)[k]))];
        } else if (
          raw &&
          typeof raw === 'object' &&
          'columns' in raw &&
          Array.isArray(raw.columns) &&
          'rows' in raw &&
          Array.isArray(raw.rows)
        ) {
          rows = [raw.columns, ...raw.rows];
        } else {
          throw Error('Use a JSON array of objects, JSONL, or an exported result.');
        }
        loadMatrix(rows, title);
      } else {
        const buf = await file.arrayBuffer();
        const x = await import('@e965/xlsx');
        const book = x.read(buf, { sheetRows: 5002 });
        setSheets(book.SheetNames);
        setRawWorkbook({ buf, title });
        await selectSheet(book.SheetNames[0], buf, title);
      }
    } catch (e) {
      note(errorText(e));
    }
  }

  function cellLiteral(raw: string): string {
    if (emptyAsNull && raw === '') return 'NULL';
    if (inferTypes) {
      const t = raw.trim();
      if (/^(true|false)$/i.test(t)) return t.toLowerCase() === 'true' ? '1' : '0';
      if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(t) && t.length <= 15) return t;
    }
    if (raw.includes('\\') && source.kind === 'mysql') {
      throw Error('Backslashes require manual review for MySQL.');
    }
    return literal(raw);
  }

  function generate() {
    try {
      const activeCols = mapping
        .map((m, idx) => ({ ...m, idx }))
        .filter((m) => m.include && m.dst.trim());
      if (!activeCols.length) throw Error('Select at least one column to import.');
      const header = activeCols.map((m) => quote(source, m.dst.trim())).join(', ');
      const rows = data.slice(1);
      const chunks: string[] = [];
      const batchSize = 250;
      for (let i = 0; i < rows.length; i += batchSize) {
        const slice = rows.slice(i, i + batchSize);
        const vals = slice
          .map((r) => '(' + activeCols.map((c) => cellLiteral(r[c.idx])).join(', ') + ')')
          .join(',\n');
        chunks.push(`INSERT INTO ${quote(source, tableName.trim())} (${header}) VALUES\n${vals};`);
      }
      const sql = chunks.join('\n\n');
      if (new TextEncoder().encode(sql).length > 1048576) {
        throw Error('Generated SQL exceeds 1 MiB. Reduce rows or columns.');
      }
      open(sql, 'Import ' + tableName.trim());
    } catch (e) {
      note(errorText(e));
    }
  }

  return (
    <>
      <p className="db-muted">
        Open a <code>.sql</code> script directly or import rows from CSV, JSON, JSONL, or Excel with column mapping
        and type inference.
      </p>
      <input
        type="file"
        accept=".sql,.csv,.xlsx,.json,.jsonl"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void readFile(f);
        }}
      />
      {sheets.length > 1 && rawWorkbook && (
        <div className="db-row">
          <small>Excel sheet</small>
          <Choice
            value={activeSheet}
            options={sheets}
            set={(s) => void selectSheet(s, rawWorkbook.buf, rawWorkbook.title)}
          />
        </div>
      )}
      {error && <p className="db-warning">{error}</p>}
      {!!data.length && (
        <>
          <div className="db-row">
            <Field label="Target table" value={tableName} set={setTableName} />
            {tables.length > 0 && (
              <Combobox
                size="sm"
                placeholder="Pick existing table..."
                value={targetTableObj?.name || ''}
                options={tables.map((t) => ({ value: t.name, label: objectKey(t) }))}
                onChange={setTableName}
                searchable={tables.length > 8}
              />
            )}
          </div>
          <div className="db-row">
            <label className="db-check">
              <input type="checkbox" checked={inferTypes} onChange={(e) => setInferTypes(e.target.checked)} />
              Infer numbers & booleans
            </label>
            <label className="db-check">
              <input type="checkbox" checked={emptyAsNull} onChange={(e) => setEmptyAsNull(e.target.checked)} />
              Empty cells as NULL
            </label>
            <span className="grow" />
            <small>{data.length - 1} rows</small>
          </div>
          <div className="db-import-map">
            {mapping.map((m, idx) => (
              <div key={m.src} className="db-row">
                <label className="db-check">
                  <input
                    type="checkbox"
                    checked={m.include}
                    onChange={(e) =>
                      setMapping(mapping.map((x, i) => (i === idx ? { ...x, include: e.target.checked } : x)))
                    }
                  />
                  <span>{m.src}</span>
                </label>
                <span className="db-muted">-&gt;</span>
                <input
                  className="border db-fb-input"
                  value={m.dst}
                  onChange={(e) => {
                    const next = [...mapping];
                    next[idx] = { ...next[idx], dst: e.target.value };
                    setMapping(next);
                  }}
                />
              </div>
            ))}
          </div>
          <pre>
            {data
              .slice(0, 6)
              .map((r) => r.join(' | '))
              .join('\n')}
          </pre>
          <Action label="Review import SQL" primary disabled={!tableName.trim()} click={generate} />
        </>
      )}
    </>
  );
}
