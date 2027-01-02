import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Cable,
  Check,
  Database,
  Download,
  FolderOpen,
  Link,
  Lock,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { Combobox } from '../components/ui/Combobox';
import { saveBlobDownload } from '../lib/downloads';
import { Action, Dialog, Field } from './Controls';
import { DbEngineIcon } from './DbIcons';
import {
  errorText,
  parseConnectionUrl,
  request,
  uuid,
  type EnvTag,
  type Source,
} from './model';

const drivers = [
  ['SQLite', 'sqlite', 0],
  ['PostgreSQL', 'postgres', 5432],
  ['MySQL', 'mysql', 3306],
  ['SQL Server', 'sqlserver', 1433],
  ['MariaDB', 'mysql', 3306],
  ['CockroachDB', 'postgres', 26257],
  ['TiDB', 'mysql', 4000],
  ['Amazon Redshift', 'postgres', 5439],
  ['YugabyteDB', 'postgres', 5433],
  ['Azure SQL', 'sqlserver', 1433],
  ['Aurora PostgreSQL', 'postgres', 5432],
  ['Aurora MySQL', 'mysql', 3306],
  ['Neon', 'postgres', 5432],
  ['Supabase', 'postgres', 5432],
  ['SingleStore', 'mysql', 3306],
  ['Microsoft Access', 'access', 0],
  ['ODBC', 'odbc', 0],
] as const;

type Dsn = { name: string; driver: string };

const EMPTY_SOURCES: Source[] = [];

export function Connections({
  windows,
  initial,
  savedConnections = EMPTY_SOURCES,
  onImportConnections,
  close,
  connect,
  remove,
}: {
  windows: boolean;
  initial?: Source;
  savedConnections?: Source[];
  onImportConnections?: (list: Source[]) => void;
  close: () => void;
  connect: (s: Source) => void;
  remove: (s: Source) => void;
}) {
  const importConnRef = useRef<HTMLInputElement | null>(null);
  const [form, set] = useState(initial);
  const [search, filter] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [status, report] = useState('');
  const [busy, wait] = useState(false);
  const [dsns, list] = useState<Dsn[]>([]);
  const [confirm, ask] = useState(false);
  const [dbList, setDbList] = useState<string[]>([]);
  const [dbLoading, setDbLoading] = useState(false);
  const [dbOpen, setDbOpen] = useState(false);
  const [dbFiltering, setDbFiltering] = useState(false);
  const [dbIdx, setDbIdx] = useState(0);
  const dbWrapRef = useRef<HTMLDivElement | null>(null);
  const dbFetchedKey = useRef('');

  useEffect(() => {
    if (!dbOpen) return;
    const onDown = (e: MouseEvent) => {
      if (dbWrapRef.current && !dbWrapRef.current.contains(e.target as Node)) {
        setDbOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [dbOpen]);

  const connEndpointKey = form
    ? [
        form.kind,
        form.host || '',
        form.port || '',
        form.user || '',
        form.integrated ? '1' : '0',
        form.tls ? '1' : '0',
        form.ssh?.enabled ? form.ssh.host : '',
      ].join('|')
    : '';

  const filteredDbs = useMemo(() => {
    if (!dbFiltering) return dbList;
    const q = (form?.database || '').trim().toLowerCase();
    if (!q) return dbList;
    return dbList.filter((d) => d.toLowerCase().includes(q));
  }, [dbList, form?.database, dbFiltering]);

  async function fetchDatabases(force = false) {
    if (!form || !['postgres', 'mysql', 'sqlserver'].includes(form.kind)) return;
    if (!form.host || !form.port) return;
    if (!form.integrated && !form.user && !form.hasPassword) return;
    if (!force && dbFetchedKey.current === connEndpointKey && dbList.length > 0) return;
    setDbLoading(true);
    try {
      const res = await request<{ databases?: string[] }>('databases', { source: form });
      const listRes = Array.isArray(res?.databases) ? res.databases : [];
      setDbList(listRes);
      dbFetchedKey.current = connEndpointKey;
      if (listRes.length > 0) setDbOpen(true);
    } catch {
      // Silently keep manual input if server isn't reachable yet
    } finally {
      setDbLoading(false);
    }
  }

  useEffect(() => {
    if (windows)
      void request<{ dsns: Dsn[] }>('drivers')
        .then((r) => list(r.dsns))
        .catch(() => list([]));
  }, [windows]);

  const options = drivers.filter(
    ([name, kind]) =>
      (windows || !['odbc', 'sqlserver', 'access'].includes(kind)) && name.toLowerCase().includes(search.toLowerCase()),
  );

  function update(data: Partial<Source>) {
    if (form) set({ ...form, ...data });
    report('');
  }

  function applyUrl() {
    const parsed = parseConnectionUrl(urlInput);
    if (!parsed) {
      report('Could not parse URL. Example: postgres://user:pass@host:5432/dbname');
      return;
    }
    report('Parsed connection URL. Review fields and test.');
    set({
      id: uuid(),
      name: parsed.name || parsed.engine || 'Connection',
      kind: parsed.kind || 'postgres',
      engine: parsed.engine || 'PostgreSQL',
      host: parsed.host,
      port: parsed.port,
      database: parsed.database,
      path: parsed.path,
      user: parsed.user,
      password: parsed.password,
      tls: parsed.tls ?? true,
      env: 'dev',
      rememberPassword: true,
    });
  }

  async function test(save: boolean) {
    if (!form) return;
    wait(true);
    report('Connecting...');
    try {
      const res = await request<{ databases?: string[] }>('test', { source: form });
      if (Array.isArray(res?.databases) && res.databases.length > 0) {
        setDbList(res.databases);
        dbFetchedKey.current = connEndpointKey;
      }
      report(
        Array.isArray(res?.databases) && res.databases.length > 0
          ? `Connected successfully (${res.databases.length} databases found).`
          : 'Connected successfully.',
      );
      if (save) connect(form);
    } catch (e) {
      report(errorText(e));
    } finally {
      wait(false);
    }
  }

  const fields = (
    key: 'name' | 'path' | 'host' | 'database' | 'user' | 'password' | 'dsn',
    label: string,
    placeholder?: string,
  ) => (
    <Field
      label={label}
      placeholder={placeholder}
      value={form?.[key] || ''}
      set={(v) => update({ [key]: v })}
      password={key === 'password'}
    />
  );

  const valid =
    form?.name.trim() &&
    (form.kind === 'sqlite' || form.kind === 'access'
      ? form.path
      : form.kind === 'odbc'
        ? form.dsn
        : form.host && form.port && form.port <= 65535);

  const ssh = form?.ssh || { enabled: false, host: '', port: 22, user: '', keyPath: '' };

  return (
    <Dialog title={form ? form.engine + ' connection' : 'New connection'} close={close} wide={!form}>
      {!form ? (
        <>
          <div className="db-url-bar">
            <Link size={14} />
            <input
              value={urlInput}
              placeholder="Paste connection URL (postgres://, mysql://, mssql://, sqlite://)..."
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && urlInput.trim()) applyUrl();
              }}
            />
            <Action label="Parse URL" disabled={!urlInput.trim()} click={applyUrl} />
          </div>
          {status && <p role="status" className="db-warning">{status}</p>}
          <label className="db-search">
            <Search size={15} />
            <input
              autoFocus
              value={search}
              placeholder="Search databases..."
              onChange={(e) => filter(e.target.value)}
            />
          </label>
          <div className="db-drivers">
            {options.map(([engine, kind, port]) => (
              <button
                key={engine}
                onClick={() => {
                  report('');
                  set({
                    id: uuid(),
                    name: engine,
                    kind,
                    engine,
                    env: kind === 'sqlite' || kind === 'access' ? 'local' : 'dev',
                    port,
                    host: 'localhost',
                    database: kind === 'postgres' ? 'postgres' : '',
                    tls: true,
                    rememberPassword: false,
                  });
                }}
              >
                <span className="db-driver-icon">
                  <DbEngineIcon engine={engine} kind={kind} size={24} />
                </span>
                <strong>{engine}</strong>
                <small>
                  {kind === 'sqlite'
                    ? 'Local file'
                    : kind === 'access'
                      ? '.accdb / .mdb file'
                      : kind === 'odbc'
                        ? 'Windows DSN'
                        : kind === 'sqlserver'
                          ? '.NET SQL pool'
                          : kind === 'postgres'
                            ? 'PostgreSQL pool'
                            : 'MySQL pool'}
                </small>
              </button>
            ))}
          </div>
          {!options.length && <p>No matching database.</p>}
          <p className="db-muted">
            Connections reuse pooled sessions in Rust. Compatible engines expose tables, views, stored procedures,
            functions, indexes, and foreign keys.
          </p>
          <div className="db-modal-actions">
            <input
              ref={importConnRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file || !onImportConnections) return;
                void file.text().then((txt) => {
                  try {
                    const parsed = JSON.parse(txt);
                    const arr = Array.isArray(parsed)
                      ? parsed
                      : Array.isArray(parsed?.connections)
                        ? parsed.connections
                        : [];
                    if (!arr.length) {
                      report('No connections found in JSON file.');
                      return;
                    }
                    onImportConnections(arr as Source[]);
                  } catch {
                    report('Invalid connections JSON file.');
                  }
                });
              }}
            />
            {onImportConnections && (
              <Action
                icon={Upload}
                label="Import connections"
                click={() => importConnRef.current?.click()}
              />
            )}
            {savedConnections.length > 0 && (
              <Action
                icon={Download}
                label={`Export (${savedConnections.length})`}
                title="Export saved connections as JSON (passwords are excluded)"
                click={() => {
                  const sanitized = savedConnections.map((c) => ({
                    ...c,
                    password: undefined,
                    hasPassword: false,
                  }));
                  void saveBlobDownload(
                    new Blob([JSON.stringify({ version: 1, connections: sanitized }, null, 2)], {
                      type: 'application/json',
                    }),
                    'vcore-database-connections.json',
                  );
                }}
              />
            )}
            <span className="grow" />
            <Action label="Close" click={close} />
          </div>
        </>
      ) : (
        <>
          <div className="db-host">
            {fields('name', 'Connection name')}
            <label className="db-field">
              Environment
              <Combobox
                size="sm"
                value={form.env || 'dev'}
                options={[
                  { value: 'local', label: 'Local' },
                  { value: 'dev', label: 'Dev' },
                  { value: 'staging', label: 'Staging' },
                  { value: 'prod', label: 'Prod' },
                ]}
                onChange={(v) => update({ env: v as EnvTag })}
              />
            </label>
          </div>
          {form.env === 'prod' && (
            <p className="db-warning">Production badge active: queries will display a red warning indicator.</p>
          )}
          {form.kind === 'sqlite' || form.kind === 'access' ? (
            <>
              {fields(
                'path',
                form.kind === 'access' ? 'Microsoft Access file (.accdb / .mdb)' : 'Existing database file',
                form.kind === 'access' ? 'C:\\Data\\company.accdb' : undefined,
              )}
              {windows && (
                <Action
                  icon={FolderOpen}
                  label={form.kind === 'access' ? 'Browse .accdb / .mdb' : 'Browse files'}
                  click={() =>
                    void window
                      .__TAURI_INTERNALS__!.invoke<string | null>('pick_database_file', { kind: form.kind })
                      .then((path) => {
                        if (path) update({ path });
                      })
                      .catch((e) => report(errorText(e)))
                  }
                />
              )}
              {form.kind === 'access' && (
                <>
                  {fields(
                    'password',
                    'Database password (optional)',
                    form.hasPassword ? 'Saved in encrypted vault (leave blank to reuse)' : 'Leave blank if unprotected',
                  )}
                  <label className="db-check">
                    <input
                      type="checkbox"
                      checked={!!form.rememberPassword || !!form.hasPassword}
                      onChange={(e) => update({ rememberPassword: e.target.checked })}
                    />{' '}
                    <Lock size={12} /> Remember password encrypted with profile key
                  </label>
                  <p className="db-muted">
                    Connects DSN-less using Windows 64-bit Microsoft Access ODBC / ACE OLE DB driver.
                  </p>
                </>
              )}
              <label className="db-check">
                <input
                  type="checkbox"
                  checked={!!form.writable}
                  onChange={(e) => update({ writable: e.target.checked })}
                />{' '}
                Allow writes after review
              </label>
            </>
          ) : (
            <>
              {form.kind === 'odbc' ? (
                <>
                  {dsns.length ? (
                    <Combobox
                      searchable
                      value={form.dsn || ''}
                      options={dsns.map((d) => ({ value: d.name, label: d.name, sublabel: d.driver }))}
                      placeholder="Select a 64-bit DSN"
                      onChange={(dsn) => update({ dsn })}
                    />
                  ) : (
                    fields('dsn', '64-bit data source name')
                  )}
                </>
              ) : (
                <>
                  <div className="db-host">
                    {fields('host', 'Host')}
                    <Field label="Port" value={String(form.port || '')} set={(v) => update({ port: Number(v) })} />
                  </div>
                  <div className="db-field db-ac-wrap" ref={dbWrapRef}>
                    <span>Database</span>
                    <div className="db-ac-input">
                      <input
                        value={form.database || ''}
                        placeholder={
                          dbList.length
                            ? `Type to filter ${dbList.length} databases...`
                            : 'Database name (focus or Test to load list)'
                        }
                        onFocus={() => {
                          setDbFiltering(false);
                          if (dbList.length > 0) setDbOpen(true);
                          void fetchDatabases(false);
                        }}
                        onChange={(e) => {
                          update({ database: e.target.value });
                          setDbFiltering(true);
                          setDbIdx(0);
                          if (dbList.length > 0) setDbOpen(true);
                        }}
                        onKeyDown={(e) => {
                          if (!dbOpen || !filteredDbs.length) return;
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setDbIdx((i) => Math.min(filteredDbs.length - 1, i + 1));
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setDbIdx((i) => Math.max(0, i - 1));
                          } else if (e.key === 'Enter') {
                            e.preventDefault();
                            const pick = filteredDbs[dbIdx] ?? filteredDbs[0];
                            if (pick) {
                              update({ database: pick });
                              setDbOpen(false);
                            }
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setDbOpen(false);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="db-ac-btn"
                        title="Load databases from server"
                        disabled={dbLoading || !form.host || !form.port}
                        onClick={() => void fetchDatabases(true)}
                      >
                        <RefreshCw size={12} className={dbLoading ? 'animate-spin' : ''} />
                      </button>
                    </div>
                    {dbOpen && filteredDbs.length > 0 && (
                      <div className="db-ac-menu db-scroll" role="listbox" aria-label="Databases">
                        {filteredDbs.map((name, i) => (
                          <button
                            key={name}
                            type="button"
                            role="option"
                            aria-selected={name === form.database}
                            className={'db-ac-item' + (i === dbIdx ? ' active' : '')}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              update({ database: name });
                              setDbOpen(false);
                            }}
                          >
                            <Database size={12} />
                            <span className="truncate">{name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <label className="db-check">
                    <input
                      type="checkbox"
                      checked={form.tls}
                      onChange={(e) => update({ tls: e.target.checked })}
                    />{' '}
                    Encrypt connection and verify server certificate
                  </label>
                  {!form.tls && <p className="db-warning">Traffic may travel unencrypted.</p>}
                  {form.kind === 'sqlserver' && (
                    <label className="db-check">
                      <input
                        type="checkbox"
                        checked={!!form.integrated}
                        onChange={(e) => update({ integrated: e.target.checked, password: '', user: '' })}
                      />{' '}
                      Windows authentication
                    </label>
                  )}
                </>
              )}
              {!form.integrated && (
                <>
                  {fields('user', 'Username')}
                  {fields(
                    'password',
                    'Password',
                    form.hasPassword ? 'Saved in encrypted vault (leave blank to reuse)' : undefined,
                  )}
                  <label className="db-check">
                    <input
                      type="checkbox"
                      checked={!!form.rememberPassword || !!form.hasPassword}
                      onChange={(e) => update({ rememberPassword: e.target.checked })}
                    />{' '}
                    <Lock size={12} /> Remember password encrypted with profile key
                  </label>
                </>
              )}
              {form.kind !== 'odbc' && (
                <div className="db-ssh-box">
                  <label className="db-check">
                    <input
                      type="checkbox"
                      checked={!!ssh.enabled}
                      onChange={(e) => update({ ssh: { ...ssh, enabled: e.target.checked } })}
                    />{' '}
                    Connect through SSH tunnel (OpenSSH key auth)
                  </label>
                  {ssh.enabled && (
                    <>
                      <div className="db-host">
                        <Field
                          label="SSH host"
                          value={ssh.host}
                          set={(host) => update({ ssh: { ...ssh, host } })}
                        />
                        <Field
                          label="SSH port"
                          value={String(ssh.port || 22)}
                          set={(p) => update({ ssh: { ...ssh, port: Number(p) || 22 } })}
                        />
                      </div>
                      <div className="db-host">
                        <Field
                          label="SSH user"
                          value={ssh.user}
                          set={(user) => update({ ssh: { ...ssh, user } })}
                        />
                        <Field
                          label="Key path (optional)"
                          placeholder="~/.ssh/id_ed25519"
                          value={ssh.keyPath || ''}
                          set={(keyPath) => update({ ssh: { ...ssh, keyPath } })}
                        />
                      </div>
                    </>
                  )}
                </div>
              )}
              <p className="db-muted">
                Use a read-only database account for browsing. Stored passwords are encrypted with AES-256-GCM in the
                local profile store and never written to browser storage.
              </p>
            </>
          )}
          {status && <p role="status">{status}</p>}
          <div className="db-modal-actions">
            {initial ? (
              <Action
                disabled={busy}
                danger
                icon={Trash2}
                label={confirm ? 'Confirm removal' : 'Forget'}
                click={() => (confirm ? remove(initial) : ask(true))}
              />
            ) : (
              <Action disabled={busy} icon={ArrowLeft} label="Back" click={() => set(undefined)} />
            )}
            <span className="grow" />
            <Action icon={Cable} label="Test" disabled={busy || !valid} click={() => void test(false)} />
            <Action
              icon={Check}
              label="Save and connect"
              primary
              disabled={busy || !valid}
              click={() => void test(true)}
            />
          </div>
        </>
      )}
    </Dialog>
  );
}
