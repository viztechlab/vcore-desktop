import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Activity,
  Columns2,
  Copy,
  Database,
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
import { useCommittedRef } from '../lib/use-committed-ref';
import { Action, Dialog } from './Controls';
import { BackupManager } from './BackupManager';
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
  const secretSet = useMemo(
    () =>
      new Set(
        (info?.storedSecrets || [])
          .filter((x) => x.kind === 'password')
          .map((x) => x.connId),
      ),
    [info?.storedSecrets],
  );
  if (!info) return <div className="p-5">{error || 'Connecting to the active profile...'}</div>;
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

const EMPTY_DBS: string[] = [];

const Studio = memo(function Studio({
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
  const updateLayout = useCallback(
    (patch: Partial<LayoutPrefs>) => {
      setLayout((prev) => {
        const next = { ...prev, ...patch };
        void statePut(layoutKey, next);
        return next;
      });
    },
    [layoutKey],
  );
  const toggleLeft = useCallback((v: boolean) => updateLayout({ left: v }), [updateLayout]);
  const toggleAI = useCallback((v: boolean) => updateLayout({ ai: v }), [updateLayout]);
  const handleResize = useCallback(
    (key: '--db-left' | '--db-right' | '--db-editor', px: number) =>
      updateLayout(
        key === '--db-left'
          ? { leftWidth: px }
          : key === '--db-right'
            ? { rightWidth: px }
            : { editorHeight: px },
      ),
    [updateLayout],
  );

  const defaultLocal: Source = useMemo(
    () => (mode === 'join' ? { ...local, name: 'My Personal DB' } : local),
    [mode],
  );
  const activeSourceKey = storage + '.activeSourceId';
  const [saved, setSaved] = useState<Source[]>(() =>
    hydrateSecretFlags(read<Source[]>(storage, []), secretIds),
  );
  const [source, setSource] = useState<Source>(() => {
    const initialList = hydrateSecretFlags(read<Source[]>(storage, []), secretIds);
    const lastId = read<string>(activeSourceKey, '');
    const found = lastId ? initialList.find((x) => x.id === lastId) : undefined;
    if (found && (isFile(found) || found.password !== undefined || found.hasPassword || found.integrated)) {
      return found;
    }
    return defaultLocal;
  });
  const savedRef = useCommittedRef(saved);
  const sourceRef = useCommittedRef(source);
  const [dialog, show] = useState('');
  const [notice, report] = useState('');
  const [pending, wait] = useState(false);
  const [restore, preview] = useState('');
  const [target, setTarget] = useState<Source>(local);
  const [workbenchRev, setWorkbenchRev] = useState(0);
  const [serverDbsByKey, setServerDbsByKey] = useState<Record<string, string[]>>({});
  const dbCacheRef = useRef<Map<string, string[]>>(new Map());
  const actions = useRef<((name: string) => void) | null>(null);

  const serverEndpointKey =
    source.kind === 'postgres' || source.kind === 'mysql' || source.kind === 'sqlserver'
      ? `${source.id}|${source.kind}|${source.host || ''}|${source.port || ''}|${source.user || ''}|${source.integrated ? '1' : '0'}`
      : '';
  const serverDbs = serverEndpointKey ? (serverDbsByKey[serverEndpointKey] ?? EMPTY_DBS) : EMPTY_DBS;

  useEffect(() => {
    if (!serverEndpointKey || dbCacheRef.current.has(serverEndpointKey)) return;
    let alive = true;
    void request<{ databases?: string[] }>('databases', { source })
      .then((res) => {
        if (!alive) return;
        const listDbs = Array.isArray(res?.databases) ? res.databases : [];
        dbCacheRef.current.set(serverEndpointKey, listDbs);
        setServerDbsByKey((prev) => ({ ...prev, [serverEndpointKey]: listDbs }));
      })
      .catch(() => {
        if (alive) {
          dbCacheRef.current.set(serverEndpointKey, EMPTY_DBS);
        }
      });
    return () => {
      alive = false;
    };
  }, [serverEndpointKey, source]);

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
    void Promise.all([
      stateGet<Source[]>(storage + '.connections', []),
      stateGet<string>(activeSourceKey, ''),
    ]).then(([fromDb, lastId]) => {
      if (!alive) return;
      const listNext = fromDb.length ? hydrateSecretFlags(fromDb, secretIds) : savedRef.current;
      if (fromDb.length) setSaved(listNext);
      if (lastId && lastId !== sourceRef.current.id) {
        const found = listNext.find((x) => x.id === lastId);
        if (found && (isFile(found) || found.password !== undefined || found.hasPassword || found.integrated)) {
          setSource(found);
        }
      }
    });
    return () => {
      alive = false;
    };
  }, [storage, secretIds, activeSourceKey, savedRef, sourceRef]);

  const activate = useCallback(
    (s: Source) => {
      setSource(s);
      void statePut(activeSourceKey, s.id);
      show('');
      report('');
    },
    [activeSourceKey],
  );

  const persistConnections = useCallback(
    (next: Source[]) => {
      const sanitized = next.map((x) => ({ ...x, password: undefined }));
      void statePut(storage + '.connections', sanitized);
      try {
        localStorage.setItem(storage, JSON.stringify(sanitized));
      } catch {
        // Rust state DB is authoritative.
      }
    },
    [storage],
  );

  const connect = useCallback(
    (s: Source) => {
      const curSaved = savedRef.current;
      const prior = curSaved.find((x) => x.id === s.id);
      if (
        prior &&
        (['host', 'port', 'database', 'path', 'user', 'dsn', 'integrated'] as const).some((k) => prior[k] !== s[k])
      ) {
        void poolClose(prior.id);
        s = { ...s, id: uuid() };
      }
      const wantsSave = !!s.rememberPassword;
      let hasPwd = !!s.hasPassword;
      if ((!isFile(s) || s.kind === 'access') && !s.integrated) {
        if (wantsSave && s.password) {
          void secretSave(s.id, s.password, 'password');
          hasPwd = true;
        } else if (!wantsSave) {
          void secretDelete(s.id);
          hasPwd = false;
        }
      }
      const finalSource: Source = { ...s, hasPassword: hasPwd };
      const next = [...curSaved.filter((x) => x.id !== prior?.id), finalSource];
      persistConnections(next);
      setSaved(next);
      activate(finalSource);
    },
    [savedRef, persistConnections, activate],
  );

  const remove = useCallback(
    (s: Source) => {
      void secretDelete(s.id);
      void poolClose(s.id);
      const next = savedRef.current.filter((x) => x.id !== s.id);
      persistConnections(next);
      setSaved(next);
      activate(defaultLocal);
    },
    [savedRef, persistConnections, activate, defaultLocal],
  );

  const select = useCallback(
    (id: string) => {
      if (id === 'new') {
        show('new');
        return;
      }
      const s = savedRef.current.find((x) => x.id === id) || defaultLocal;
      if (isFile(s) || s.password !== undefined || s.hasPassword || s.integrated) activate(s);
      else {
        setTarget(s);
        show('edit');
      }
    },
    [savedRef, defaultLocal, activate],
  );

  async function runCopy() {
    wait(true);
    report('');
    try {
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
    } catch (e) {
      report(errorText(e));
    } finally {
      wait(false);
    }
  }

  const switchDatabase = useCallback(
    (nextDb: string) => {
      const cur = sourceRef.current;
      if (!nextDb || cur.database === nextDb) return;
      void poolClose(cur.id);
      const updated: Source = { ...cur, database: nextDb };
      const nextSaved = savedRef.current.map((x) => (x.id === cur.id ? updated : x));
      persistConnections(nextSaved);
      setSaved(nextSaved);
      setSource(updated);
    },
    [sourceRef, savedRef, persistConnections],
  );

  const importConnections = useCallback(
    (incoming: Source[]) => {
      if (!incoming.length) return;
      const cur = savedRef.current;
      const existingNames = new Set(cur.map((x) => x.name.toLowerCase()));
      const additions: Source[] = [];
      for (const x of incoming) {
        if (!x || !x.kind || !x.name || x.kind === 'local') continue;
        const cleanName = existingNames.has(x.name.toLowerCase()) ? `${x.name} (imported)` : x.name;
        additions.push({
          ...x,
          id: uuid(),
          name: cleanName,
          password: undefined,
          hasPassword: false,
        });
      }
      if (!additions.length) return;
      const next = [...cur, ...additions];
      persistConnections(next);
      setSaved(next);
      show('');
    },
    [savedRef, persistConnections],
  );

  const allSources = useMemo(() => [defaultLocal, ...saved], [defaultLocal, saved]);
  const dbOptions = useMemo(() => {
    const set = new Set<string>(serverDbs);
    if (source.database) set.add(source.database);
    return Array.from(set).map((d) => ({
      value: d,
      label: d,
      icon: <Database size={12} />,
    }));
  }, [serverDbs, source.database]);
  const connectionOptions = useMemo(
    () => [
      ...allSources.map((s) => ({
        value: s.id,
        label: s.name,
        icon: <DbEngineIcon engine={s.engine} kind={s.kind} size={15} />,
        sublabel: s.engine,
        badge: s.id === 'local' && mode === 'join' ? 'PERSONAL' : s.env?.toUpperCase(),
      })),
      { value: 'new', label: 'Add connection', icon: <Plus size={13} /> },
    ],
    [allSources, mode],
  );

  const launch = (name: string) => actions.current?.(name);
  const envTag = source.env || (source.kind === 'local' ? 'local' : 'dev');

  const studioStyle = useMemo(
    () =>
      ({
        ...(layout.leftWidth ? { '--db-left': `${layout.leftWidth}px` } : {}),
        ...(layout.rightWidth ? { '--db-right': `${layout.rightWidth}px` } : {}),
        ...(layout.editorHeight ? { '--db-editor': `${layout.editorHeight}px` } : {}),
      }) as CSSProperties,
    [layout.leftWidth, layout.rightWidth, layout.editorHeight],
  );

  return (
    <div className={'db-studio' + (envTag === 'prod' ? ' db-env-prod' : '')} style={studioStyle}>
      <div className="db-bar db-toolbar">
        <Action icon={PanelLeft} title="Toggle explorer" active={left} click={() => toggleLeft(!left)} />
        <Combobox
          size="sm"
          ariaLabel="Database connection"
          className="w-44 shrink-0"
          searchable={saved.length > 4}
          value={source.id}
          options={connectionOptions}
          onChange={select}
        />
        {serverEndpointKey && dbOptions.length > 0 && (
          <Combobox
            size="sm"
            ariaLabel="Active database"
            className="w-36 shrink-0"
            searchable={dbOptions.length > 5}
            value={source.database || dbOptions[0].value}
            options={dbOptions}
            onChange={switchDatabase}
          />
        )}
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
        {serverEndpointKey && (
          <Action icon={Activity} title="Activity monitor (active sessions & queries)" click={() => launch('activity')} />
        )}
        <span className="grow" />
        <Action icon={Upload} title="Import data or SQL" click={() => launch('import')} />
        <Action icon={Download} title="Export data or SQL" click={() => launch('export')} />
        <Action
          icon={HardDrive}
          title="Backup & Restore"
          click={() => {
            show('backup');
          }}
        />
        <Action icon={Sparkles} label="AI assistant" active={ai} click={() => toggleAI(!ai)} />
      </div>
      <Workbench
        key={`${source.id}|${source.database || ''}|${source.host || ''}|${String(source.writable)}|${workbenchRev}`}
        source={source}
        storage={storage + '.' + source.id}
        sources={allSources}
        actions={actions}
        left={left}
        ai={ai}
        leftWidth={layout.leftWidth || 240}
        rightWidth={layout.rightWidth || 380}
        chat={chat}
        setAI={toggleAI}
        onResize={handleResize}
        onSwitchSource={select}
      />
      {envTag === 'prod' && (
        <div className="db-prod-watermark" aria-hidden="true">
          PRODUCTION
        </div>
      )}
      {['new', 'edit'].includes(dialog) && (
        <Connections
          windows={windows}
          initial={dialog === 'edit' ? target : undefined}
          savedConnections={saved}
          onImportConnections={importConnections}
          close={() => show('')}
          connect={connect}
          remove={remove}
        />
      )}
      <BackupManager
        open={dialog === 'backup'}
        sources={allSources}
        activeSource={source}
        onClose={() => show('')}
        onRestoreLocalCopy={(snapshotName) => {
          preview(snapshotName);
          show('copy');
          report('');
        }}
        onRestored={(restoredSource) => {
          if (restoredSource.id === sourceRef.current.id) {
            setWorkbenchRev((r) => r + 1);
          }
        }}
      />
      {dialog === 'copy' && (
        <Dialog
          title={restore ? 'Restore into a new copy' : 'Open editable copy'}
          close={() => {
            if (!pending) {
              show('');
              report('');
            }
          }}
        >
          <p>
            Create a full working SQLite copy of {restore || defaultLocal.name}, including all tables, views,
            indexes, triggers, and foreign keys. Changes stay in this copy without modifying the live app
            database. Removing a connection leaves the file on disk.
          </p>
          <Action label="Create editable copy" disabled={pending} primary click={() => void runCopy()} />
          <p role="status">{pending ? 'Working...' : notice}</p>
        </Dialog>
      )}
    </div>
  );
});
