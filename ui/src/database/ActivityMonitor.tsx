import { memo, useCallback, useEffect, useState } from 'react';
import { RefreshCw, Square, TriangleAlert } from 'lucide-react';
import { Action } from './Controls';
import { errorText, request, text, type Output, type Source } from './model';

type SessionRow = {
  pid: string;
  user: string;
  db: string;
  state: string;
  duration: string;
  sql: string;
};

function sessionsQuery(source: Source): string | null {
  switch (source.kind) {
    case 'postgres':
      return `SELECT pid::text, COALESCE(usename,''), COALESCE(datname,''), COALESCE(state,''),
        COALESCE(ROUND(EXTRACT(EPOCH FROM (now() - query_start))::numeric, 1)::text || 's', ''),
        LEFT(COALESCE(query,''), 400)
        FROM pg_stat_activity
        WHERE pid <> pg_backend_pid()
        ORDER BY query_start DESC NULLS LAST
        LIMIT 100;`;
    case 'mysql':
      return `SELECT CAST(ID AS CHAR), COALESCE(USER,''), COALESCE(DB,''), COALESCE(STATE, COMMAND, ''),
        CONCAT(COALESCE(TIME, 0), 's'), LEFT(COALESCE(INFO,''), 400)
        FROM information_schema.PROCESSLIST
        WHERE ID <> CONNECTION_ID()
        ORDER BY TIME DESC
        LIMIT 100;`;
    case 'sqlserver':
      return `SELECT TOP 100 CAST(s.session_id AS VARCHAR(20)),
        COALESCE(s.login_name, ''),
        COALESCE(DB_NAME(s.database_id), ''),
        COALESCE(r.status, s.status, ''),
        CASE WHEN r.total_elapsed_time IS NOT NULL THEN CAST(r.total_elapsed_time / 1000 AS VARCHAR(20)) + 's' ELSE '' END,
        LEFT(COALESCE(t.text, ''), 400)
        FROM sys.dm_exec_sessions s
        LEFT JOIN sys.dm_exec_requests r ON s.session_id = r.session_id
        OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
        WHERE s.is_user_process = 1 AND s.session_id <> @@SPID
        ORDER BY r.total_elapsed_time DESC, s.last_request_start_time DESC;`;
    default:
      return null;
  }
}

function killQuery(source: Source, pid: string): string | null {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return null;
  if (source.kind === 'postgres') return `SELECT pg_cancel_backend(${num});`;
  if (source.kind === 'mysql') return `KILL QUERY ${num};`;
  if (source.kind === 'sqlserver') return `KILL ${num};`;
  return null;
}

export const ActivityMonitor = memo(function ActivityMonitor({ source }: { source: Source }) {
  const [rows, setRows] = useState<SessionRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [confirmPid, setConfirmPid] = useState('');

  const loadSessions = useCallback(async () => {
    const sql = sessionsQuery(source);
    if (!sql) {
      setErr('Live session monitoring is available for PostgreSQL, MySQL, and SQL Server.');
      return;
    }
    setLoading(true);
    setErr('');
    try {
      const out = await request<Output>('query', { source, sql, confirmed: true, maxRows: 100 });
      const raw = out.results?.[0]?.rows || [];
      setRows(
        raw.map((r) => ({
          pid: text(r[0]),
          user: text(r[1]),
          db: text(r[2]),
          state: text(r[3]),
          duration: text(r[4]),
          sql: text(r[5]),
        })),
      );
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [source]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadSessions(), 0);
    return () => window.clearTimeout(t);
  }, [loadSessions]);

  async function terminate(pid: string) {
    const sql = killQuery(source, pid);
    if (!sql) return;
    setConfirmPid('');
    setMsg('');
    try {
      await request<Output>('query', { source, sql, write: true, confirmed: true });
      setMsg(`Sent cancel/kill signal to session ${pid}.`);
      void loadSessions();
    } catch (e) {
      setErr(errorText(e));
    }
  }

  return (
    <div className="db-activity-wrap">
      <div className="db-row" style={{ marginTop: 0 }}>
        <span className="db-badge">{rows.length} active session{rows.length === 1 ? '' : 's'}</span>
        <span className="grow" />
        <Action icon={RefreshCw} label="Refresh" disabled={loading} click={() => void loadSessions()} />
      </div>
      {err && <p className="db-warning">{err}</p>}
      {msg && <p className="db-toast">{msg}</p>}
      {confirmPid && (
        <div className="db-pending-bar" style={{ borderRadius: 7, marginBottom: 8 }}>
          <TriangleAlert size={13} />
          <span>Terminate session #{confirmPid}?</span>
          <span className="grow" />
          <Action label="Cancel" click={() => setConfirmPid('')} />
          <Action label="Confirm kill" danger click={() => void terminate(confirmPid)} />
        </div>
      )}
      <div className="db-activity-list db-scroll">
        {!rows.length && !loading && !err && (
          <p className="db-muted">No other user sessions currently running.</p>
        )}
        {rows.map((s) => (
          <div key={s.pid} className="db-activity-row">
            <div className="db-row" style={{ margin: 0 }}>
              <span className="db-badge">PID {s.pid}</span>
              <strong>{s.user || 'unknown'}</strong>
              {s.db && <small>{s.db}</small>}
              <span className="db-badge">{s.state || 'idle'}</span>
              {s.duration && <small>{s.duration}</small>}
              <span className="grow" />
              <Action
                icon={Square}
                label="Kill"
                danger
                title={`Cancel or kill session ${s.pid}`}
                click={() => setConfirmPid(s.pid)}
              />
            </div>
            {s.sql && <pre className="db-activity-sql">{s.sql}</pre>}
          </div>
        ))}
      </div>
    </div>
  );
});
