import { useState, useEffect, useRef, type CSSProperties } from 'react';
import {
  Columns2,
  Copy,
  Download,
  HardDrive,
  LockKeyhole,
  Network,
  PanelLeft,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Upload,
} from 'lucide-react';
import { Combobox } from '../components/ui/Combobox';
import { Action, Dialog } from './Controls';
import { Connections } from './Connections';
import { DbEngineIcon } from './DbIcons';
import { Workbench } from './Workbench';
import {
  errorText,
  isFile,
  local,
  poolClose,
  read,
  request,
  secretDelete,
  secretSave,
  stateGet,
  statePut,
  uuid,
  type Source,
  type StudioChat,
} from './model';
import './studio.css';

type Snapshot = { name: string; bytes: number; date: string };
type InitPayload = {
  key: string;
  windows: boolean;
  mode?: 'local' | 'host' | 'join';
  dbName?: string;
  storedSecrets?: { connId: string; kind: string }[];
};

export default function DatabaseStudio({ chat }: { chat?: StudioChat }) {
  const [info, setInfo] = useState<InitPayload>();
  const [error, fail] = useState('');
  useEffect(() => {
    void request<InitPayload>('init')
      .then(setInfo)
      .catch((e) => fail(errorText(e)));
  }, []);
  if (!info) return <div className="p-5">{error || 'Connecting to the active profile...'}</div>;
  const secretSet = new Set((info.storedSecrets || []).filter((x) => x.kind === 'password').map((x) => x.connId));
  return (
    <Studio
      windows={info.windows}
      mode={info.mode || 'local'}
      storage={'vcore.database.' + info.key}
      secretIds={secretSet}
      chat={chat}
    />
  );
}

function hydrateSecretFlags(list: Source[], secretIds: Set<string>): Source[] {
  const out: Source[] = [];
  for (const s of list) {
    out.push({ ...s, hasPassword: s.hasPassword || secretIds.has(s.id) });
  }
  return out;
}

type LayoutPrefs = {
  left?: boolean;
  ai?: boolean;
  leftWidth?: number;
  rightWidth?: number;
  editorHeight?: number;
};

function Studio({
  storage,
  windows,
  mode,
  secretIds,
  chat,
}: {
  storage: string;
  windows: boolean;
  mode: 'local' | 'host' | 'join';
  secretIds: Set<string>;
  chat?: StudioChat;
}) {
  const layoutKey = storage + '.layout';
  const [layout, setLayout] = useState<LayoutPrefs>(() => {
    const savedLayout = read<LayoutPrefs>(layoutKey, {});
    return {
      left: savedLayout.left ?? window.innerWidth > 950,
      ai: savedLayout.ai ?? true,
      leftWidth: savedLayout.leftWidth,
      rightWidth: savedLayout.rightWidth,
      editorHeight: savedLayout.editorHeight,
    };
  });
  const left = layout.left ?? true;
  const ai = layout.ai ?? true;
  function updateLayout(patch: Partial<LayoutPrefs>) {
    setLayout((prev) => {
      const next = { ...prev, ...patch };
      void statePut(layoutKey, next);
      return next;
    });
  }
  const toggleLeft = (v: boolean) => updateLayout({ left: v });
  const toggleAI = (v: boolean) => updateLayout({ ai: v });

  const defaultLocal: Source =
    mode === 'join' ? { ...local, name: 'My Personal DB' } : local;
  const [saved, setSaved] = useState<Source[]>(() =>
    hydrateSecretFlags(read<Source[]>(storage, []), secretIds),
  );
  const [source, setSource] = useState<Source>(defaultLocal);
  const [dialog, show] = useState('');
  const [notice, report] = useState('');
  const [pending, wait] = useState(false);
  const [files, list] = useState<Snapshot[]>([]);
  const [restore, preview] = useState('');
  const [target, setTarget] = useState<Source>(local);
  const actions = useRef<((name: string) => void) | null>(null);

  useEffect(() => {
    let alive = true;
    void stateGet<LayoutPrefs>(layoutKey, {}).then((fromDb) => {
      if (!alive || !fromDb || !Object.keys(fromDb).length) return;
      setLayout((prev) => ({ ...prev, ...fromDb }));
    });
    return () => {
      alive = false;
    };
  }, [layoutKey]);

  useEffect(() => {
    let alive = true;
    void stateGet<Source[]>(storage + '.connections', []).then((fromDb) => {
      if (!alive || !fromDb.length) return;
      setSaved(hydrateSecretFlags(fromDb, secretIds));
    });
    return () => {
      alive = false;
    };
  }, [storage, secretIds]);

  function activate(s: Source) {
    setSource(s);
    show('');
    report('');
  }

  function persistConnections(next: Source[]) {
    const sanitized = next.map((x) => ({ ...x, password: undefined }));
    void statePut(storage + '.connections', sanitized);
    try {
      localStorage.setItem(storage, JSON.stringify(sanitized));
    } catch {
      // Rust state DB is authoritative.
    }
  }

  function connect(s: Source) {
    const prior = saved.find((x) => x.id === s.id);
    if (
      prior &&
      (['host', 'port', 'database', 'path', 'user', 'dsn', 'integrated'] as const).some((k) => prior[k] !== s[k])
    ) {
      void poolClose(prior.id);
      s = { ...s, id: uuid() };
    }
    const wantsSave = !!s.rememberPassword;
    let hasPwd = !!s.hasPassword;
    if (!isFile(s) && !s.integrated) {
      if (wantsSave && s.password) {
        void secretSave(s.id, s.password, 'password');
        hasPwd = true;
      } else if (!wantsSave) {
        void secretDelete(s.id);
        hasPwd = false;
      }
    }
    const finalSource: Source = { ...s, hasPassword: hasPwd };
    const next = [...saved.filter((x) => x.id !== prior?.id), finalSource];
    persistConnections(next);
    setSaved(next);
    activate(finalSource);
  }

  function remove(s: Source) {
    void secretDelete(s.id);
    void poolClose(s.id);
    const next = saved.filter((x) => x.id !== s.id);
    persistConnections(next);
    setSaved(next);
    activate(defaultLocal);
  }

  function select(id: string) {
    if (id === 'new') {
      show('new');
      return;
    }
    const s = saved.find((x) => x.id === id) || defaultLocal;
    if (isFile(s) || s.password !== undefined || s.hasPassword || s.integrated) activate(s);
    else {
      setTarget(s);
      show('edit');
    }
  }

  async function job(op: 'copy' | 'backup' | 'backups') {
    wait(true);
    report('');
    try {
      if (op === 'copy') {
        const result = await request<{ name: string; path: string }>('copy', { source: local, backup: restore });
        connect({
          kind: 'sqlite',
          id: uuid(),
          name: 'Working copy ' + result.name.slice(-10, -3),
          engine: 'SQLite',
          env: 'dev',
          path: result.path,
          writable: true,
        });
        return;
      }
      if (op === 'backup') {
        const result = await request<{ backup: string }>('backup');
        report('Backup created at ' + result.backup);
      }
      list(await request<Snapshot[]>('backups'));
    } catch (e) {
      report(errorText(e));
    } finally {
      wait(false);
    }
  }

  const launch = (name: string) => actions.current?.(name);
  const envTag = source.env || (source.kind === 'local' ? 'local' : 'dev');

  return (
    <div
      className={'db-studio' + (envTag === 'prod' ? ' db-env-prod' : '')}
      style={
        {
          ...(layout.leftWidth ? { '--db-left': `${layout.leftWidth}px` } : {}),
          ...(layout.rightWidth ? { '--db-right': `${layout.rightWidth}px` } : {}),
          ...(layout.editorHeight ? { '--db-editor': `${layout.editorHeight}px` } : {}),
        } as CSSProperties
      }
    >
      <div className="db-bar db-toolbar">
        <Action icon={PanelLeft} title="Toggle explorer" active={left} click={() => toggleLeft(!left)} />
        <Combobox
          size="sm"
          ariaLabel="Database connection"
          className="w-44 shrink-0"
          searchable={saved.length > 4}
          value={source.id}
          options={[
            ...[defaultLocal, ...saved].map((s) => ({
              value: s.id,
              label: s.name,
              icon: <DbEngineIcon engine={s.engine} kind={s.kind} size={15} />,
              sublabel: s.engine,
              badge: s.id === 'local' && mode === 'join' ? 'PERSONAL' : s.env?.toUpperCase(),
            })),
            { value: 'new', label: 'Add connection', icon: <Plus size={13} /> },
          ]}
          onChange={select}
        />
        <Action icon={Plus} title="Add connection" click={() => show('new')} />
        {source.id !== 'local' && (
          <Action
            icon={Settings2}
            title="Connection settings"
            click={() => {
              setTarget(source);
              show('edit');
            }}
          />
        )}
        <span
          className={`db-env-pill db-env-${envTag}`}
          title={
            source.id === 'local' && mode === 'join'
              ? 'Connected to your personal local database (not the host database)'
              : undefined
          }
        >
          {source.id === 'local' && mode === 'join' ? 'PERSONAL DB' : envTag.toUpperCase()}
        </span>
        <span className="db-badge">
          {isFile(source) && !source.writable && <LockKeyhole size={11} />}
          {isFile(source) ? (source.writable ? 'Review writes' : 'Read only') : 'Server permissions'}
        </span>
        {source.id === 'local' && (
          <Action
            icon={Copy}
            title="Open editable copy"
            click={() => {
              preview('');
              show('copy');
            }}
          />
        )}
        <Action icon={Plus} label="New query" click={() => launch('query')} />
        <Action icon={Search} title="Quick search (Ctrl+P)" click={() => launch('quicksearch')} />
        <Action icon={Network} label="Schema map" click={() => launch('map')} />
        <Action icon={Columns2} title="Compare schemas" click={() => launch('compare')} />
        <span className="grow" />
        <Action icon={Upload} title="Import data or SQL" click={() => launch('import')} />
        <Action icon={Download} title="Export data or SQL" click={() => launch('export')} />
        <Action
          icon={HardDrive}
          title="VCORE Local backups"
          click={() => {
            show('backup');
            void job('backups');
          }}
        />
        <Action icon={Sparkles} label="AI assistant" active={ai} click={() => toggleAI(!ai)} />
      </div>
      <Workbench
        key={`${source.id}|${source.database || ''}|${source.host || ''}|${String(source.writable)}`}
        source={source}
        storage={storage + '.' + source.id}
        sources={[defaultLocal, ...saved]}
        actions={actions}
        left={left}
        ai={ai}
        chat={chat}
        setAI={toggleAI}
        onResize={(key, px) =>
          updateLayout(
            key === '--db-left'
              ? { leftWidth: px }
              : key === '--db-right'
                ? { rightWidth: px }
                : { editorHeight: px },
          )
        }
        onSwitchSource={select}
      />
      {['new', 'edit'].includes(dialog) && (
        <Connections
          windows={windows}
          initial={dialog === 'edit' ? target : undefined}
          close={() => show('')}
          connect={connect}
          remove={remove}
        />
      )}
      {['backup', 'copy'].includes(dialog) && (
        <Dialog
          title={
            dialog === 'backup'
              ? 'VCORE Local backups'
              : restore
                ? 'Restore into a new copy'
                : 'Open editable copy'
          }
          close={() => {
            if (!pending) {
              show('');
              report('');
            }
          }}
        >
          {dialog === 'backup' ? (
            <>
              <p>
                Portable backups contain your local profile database and channel assets. Store them securely. Open a
                snapshot as a separate editable copy to inspect or test changes safely.
              </p>
              <Action
                label="Create full backup"
                icon={HardDrive}
                click={() => void job('backup')}
                primary
                disabled={pending}
              />
              {files.map((f) => (
                <div key={f.name} className="db-row">
                  <div className="min-w-0">
                    <div className="truncate" title={f.name}>
                      {f.name}
                    </div>
                    <small>
                      {new Date(f.date).toLocaleString()} · {(f.bytes / 1048576).toFixed(2)} MiB
                    </small>
                  </div>
                  <Action
                    label="Restore copy"
                    disabled={pending}
                    click={() => {
                      preview(f.name);
                      show('copy');
                      report('');
                    }}
                  />
                </div>
              ))}
            </>
          ) : (
            <>
              <p>
                Create a full working SQLite copy of {restore || defaultLocal.name}, including all tables, views,
                indexes, triggers, and foreign keys. Changes stay in this copy without modifying the live app
                database. Removing a connection leaves the file on disk.
              </p>
              <Action label="Create editable copy" disabled={pending} primary click={() => void job('copy')} />
            </>
          )}
          <p role="status">{pending ? 'Working...' : notice}</p>
        </Dialog>
      )}
    </div>
  );
}
