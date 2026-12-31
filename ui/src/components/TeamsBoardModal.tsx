import { useClock } from '../lib/use-clock';
import { useKeyedState } from '../lib/use-keyed-state';
import { sortedCopy } from '../lib/array-order';
import { useCommittedRef } from '../lib/use-committed-ref';
import { Voice } from './Voice';
import { useEffect, useMemo, useState } from 'react';
import { req, vcoreApi, type AssistantDto, type TeamDto, type ModeStatus, type UserDto } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { notifyDesktop } from './NotificationSettings';
import { Hash, X, Users, Bot, Search, RefreshCw, Plus, MessageSquare, AtSign } from 'lucide-react';
import { buildTeamMemberSlots, type TeamChannelInfo } from './TeamWorkspaceViews';
import './channels.css';
export const post = <T,>(path: string, data: unknown) =>
  req<T>(path, { method: 'POST', body: JSON.stringify(data) });
type AccessRole = 'view' | 'use' | 'edit' | 'run';
const ACCESS_LABELS: Record<AccessRole, string> = {
  view: 'Can View',
  use: 'Can Use',
  edit: 'Can Edit',
  run: 'Can Edit + Terminal',
};
const accessLabel = (m: { execute?: boolean; write?: boolean; canUse?: boolean; access?: AccessRole }) => {
  const role: AccessRole = m.access ?? (m.execute ? 'run' : m.write ? 'edit' : m.canUse ? 'use' : 'view');
  return ACCESS_LABELS[role] ?? 'Can View';
};
type Info = TeamChannelInfo & {
  ownerName?: string;
  ownerMemberId?: string | null;
};
const action = <T = Info,>(id: string, op: string, data = {}) =>
  post<T>('/api/channels/' + id + '/action', { op, ...data });
function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.trim().slice(0, 2).toUpperCase() || '?';
}
function PersonAvatar({ name, src }: { name: string; src?: string | null }) {
  const [failed, setFailed] = useKeyedState(src, false);
  return (
    <span className="vc-people-avatar">
      {initials(name)}
      {src && !failed && (
        <img src={src} alt="" onError={() => setFailed(true)} />
      )}
    </span>
  );
}
type Feed = {
  me: string;
  tasks: [string, string, string][];
  id: string;
  name: string;
  error?: string;
  cursor: number;
  events: { id: string; name: string; text: string; at: string; incoming: boolean }[];
};
export function useChannels(enabled: boolean, active: string | null, refresh: () => void) {
  const current = useCommittedRef({ active, refresh });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [prevActive, setPrevActive] = useState(active);
  if (prevActive !== active) {
    setPrevActive(active);
    if (active && unread[active]) setUnread((p) => ({ ...p, [active]: 0 }));
  }
  useEffect(() => {
    if (!enabled) return;
    let stop = false,
      timer: number;
    const cursors: Record<string, number> = {},
      start = Date.now(),
      notified = new Set<string>();
    async function tick() {
      try {
        const teams = await post<Feed[]>('/api/channels/poll', { cursors });
        if (stop) return;
        const failures: Record<string, string> = {};
        for (const t of teams) {
          if (t.error) {
            failures[t.id] = t.error;
            continue;
          }
          cursors[t.id] = t.cursor;
          for (const [id, task, at] of t.tasks || []) {
            if (!notified.has(id) && Date.parse(at) >= start)
              notifyDesktop('mentions', t.name + ' · Task assigned', task, { roomId: t.id });
            notified.add(id);
          }
          const incoming = t.events.filter((e) => e.incoming);
          if (!incoming.length) continue;
          if (t.id === current.current.active) current.current.refresh();
          else {
            const fresh = incoming.filter((e) => Date.parse(e.at) >= start).length;
            if (fresh) setUnread((p) => ({ ...p, [t.id]: (p[t.id] || 0) + fresh }));
          }
          const last = incoming.at(-1)!;
          if (Date.parse(last.at) >= start)
            notifyDesktop(
              last.text.toLowerCase().includes('@' + t.me.toLowerCase()) ? 'mentions' : 'teams',
              t.name + ' · ' + last.name,
              last.text,
              { roomId: t.id },
            );
        }
        setErrors((p) => (JSON.stringify(p) === JSON.stringify(failures) ? p : failures));
      } catch (e) {
        if (!stop && current.current.active) setErrors({ [current.current.active]: String(e) });
      } finally {
        if (!stop) timer = window.setTimeout(tick, 2500);
      }
    }
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [current, enabled]);
  return { errors, unread };
}
export function ChannelBar({
  id,
  assistants,
  error,
  channelOnly,
  select,
  open,
}: {
  id: string;
  assistants: AssistantDto[];
  error?: string;
  channelOnly: boolean;
  select: (code: string) => void;
  open: () => void;
}) {
  const [info, set] = useState<Info>(),
    [note, status] = useState('');
  useEffect(() => {
    let live = true;
    const refresh = () =>
      action(id, 'info')
        .then((v) => {
          if (live) {
            set(v);
            status('');
          }
        })
        .catch((e) => {
          if (live) status(String(e));
        });
    void refresh();
    const timer = setInterval(refresh, 12000);
    return () => {
      clearInterval(timer);
      live = false;
    };
  }, [id, error]);
  return (
    <div className="vc-channel vc-row">
      <button onClick={open}>
        <Users size={14} /> Team
      </button>
      <button aria-pressed={channelOnly} onClick={() => select(channelOnly ? '*' : '')}>
        {channelOnly ? 'Channel only' : 'Assistant on'}
      </button>
      {assistants
        .filter((a) => info?.assistants.includes(a.code))
        .map((a) => (
          <button key={a.id} onClick={() => select(a.code)}>
            @{a.name}
            {info?.leader === a.code ? ' ★' : ''}
          </button>
        ))}
      {info && !info.owner && (
        <small>Live · {accessLabel(info)}</small>
      )}
      {info?.audio && <Voice info={info} id={id} member={info.member} />}
      <small>{error || note}</small>
    </div>
  );
}
type MentionTarget = {
  teamId: string;
  kind: 'user' | 'assistant';
  name: string;
  assistantCode?: string;
};
type Props = {
  onCreate: () => void;
  initialTeam?: string;
  open: boolean;
  serverOnline: boolean;
  mode: ModeStatus;
  assistants: AssistantDto[];
  users?: UserDto[];
  currentUser?: UserDto | null;
  unread: Record<string, number>;
  onOpenTeam: (id: string, leader?: string | null) => Promise<void>;
  onChatUser?: (user: UserDto) => Promise<void> | void;
  onChatAssistant?: (assistantCode: string) => void;
  onMention?: (target: MentionTarget) => void;
  onClose: () => void;
  onOpenDmThread: (name: string) => Promise<void>;
  onStartDirectMessage?: () => void;
};
export function TeamsBoardModal(p: Props) {
  const [list, teams] = useState<TeamDto[]>([]),
    [id, choose] = useState(''),
    [info, set] = useState<Info>(),
    [invite, code] = useState(''),
    [query, setQuery] = useState(''),
    [error, warn] = useState(''),
    [busy, lock] = useState(false);
  const backdrop = useBackdropDismiss(p.onClose);

  async function load(next?: string) {
    const all = await vcoreApi.listTeams();
    teams(all);
    const key = all.some((t) => t.id === (next ?? id)) ? (next ?? id) : '';
    choose(key);
    set(key ? await action(key, 'info') : undefined);
  }
  async function perform(fn: () => Promise<unknown>) {
    if (busy) return;
    lock(true);
    warn('');
    try {
      await fn();
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }
  const loadRef = useCommittedRef(load);
  const performRef = useCommittedRef(perform);
  const onCloseRef = useCommittedRef(p.onClose);
  const modalResetKey = `${p.open ? 1 : 0}|${p.initialTeam ?? ''}`;
  const [prevModalResetKey, setPrevModalResetKey] = useState('');
  if (prevModalResetKey !== modalResetKey) {
    setPrevModalResetKey(modalResetKey);
    if (p.open) {
      code('');
      setQuery('');
      set(undefined);
    }
  }
  useEffect(() => {
    if (!p.open) return;
    const t = window.setTimeout(() => {
      void performRef.current(() => loadRef.current(p.initialTeam ?? ''));
    }, 0);
    return () => window.clearTimeout(t);
  }, [p.open, p.initialTeam, loadRef, performRef]);
  useEffect(() => {
    if (!p.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p.open, onCloseRef]);
  useEffect(() => {
    if (!p.open || !id || busy) return;
    let live = true;
    const interval = setInterval(
      () =>
        action(id, 'info')
          .then((x) => {
            if (live) set(x);
          })
          .catch(() => {}),
      6000,
    );
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, [id, p.open, busy]);

  const userByName = useMemo(() => {
    const map = new Map<string, UserDto>();
    for (const u of p.users ?? []) {
      map.set(u.displayName.toLowerCase(), u);
      map.set(u.username.toLowerCase(), u);
    }
    return map;
  }, [p.users]);

  const effectiveAssistants = useMemo<AssistantDto[]>(() => {
    if (info && !info.owner && info.ownerAssistants?.length) {
      return info.ownerAssistants.map((a, i) => ({
        ...a,
        avatar: a.avatar || '',
        assistantType: 'CUSTOM',
        category: 'Team',
        description: 'Runs on the team owner’s desktop',
        systemPrompt: '',
        defaultPrompts: [],
        sortOrder: i,
        isOfficial: false,
      }));
    }
    return p.assistants;
  }, [info, p.assistants]);

  const slots = useMemo(
    () =>
      info
        ? buildTeamMemberSlots(
            effectiveAssistants,
            info.assistants ?? [],
            info.leader ?? null,
            info.leaderSlot,
            info.slotNames,
          )
        : [],
    [effectiveAssistants, info],
  );

  const q = query.trim().toLowerCase();

  const now = useClock(!!info, 5000);
  const userRows = useMemo(() => {
    if (!info) return [];
    const meId = p.currentUser?.id;
    const meNames = new Set(
      [p.currentUser?.displayName, p.currentUser?.username]
        .filter((v): v is string => Boolean(v && v.trim()))
        .map((v) => v.trim().toLowerCase()),
    );
    const isSelfUser = (name: string, memberId?: string, matchedUser?: UserDto) =>
      (Boolean(meId) && (memberId === meId || matchedUser?.id === meId)) ||
      meNames.has(name.trim().toLowerCase());

    const ownerName = info.ownerName || info.hostName || 'Owner';
    const ownerMemberId = info.ownerMemberId ?? null;
    const ownerInMembers = Boolean(
      ownerMemberId && info.members.some((m) => m.id === ownerMemberId),
    );
    const rows: {
      key: string;
      name: string;
      roleBadge: string | null;
      statusText: string;
      online: boolean;
      avatar?: string | null;
      isSelf: boolean;
      userDto?: UserDto;
    }[] = [];

    if (!ownerInMembers) {
      const matched = userByName.get(ownerName.toLowerCase());
      rows.push({
        key: '__owner__',
        name: ownerName,
        roleBadge: 'Owner',
        statusText: info.owner ? 'Host · Owner' : 'Host',
        online: true,
        avatar: matched?.avatarUrl,
        isSelf: info.owner || isSelfUser(ownerName, undefined, matched),
        userDto: matched,
      });
    }

    const sortedMembers = sortedCopy(info.members, (a, b) => {
      const aOwner = Number(ownerMemberId === a.id);
      const bOwner = Number(ownerMemberId === b.id);
      if (bOwner !== aOwner) return bOwner - aOwner;
      const aOnline = Number(Boolean(a.joined) && now - Date.parse(a.seen) < 20000);
      const bOnline = Number(Boolean(b.joined) && now - Date.parse(b.seen) < 20000);
      if (bOnline !== aOnline) return bOnline - aOnline;
      return a.name.localeCompare(b.name);
    });

    for (const m of sortedMembers) {
      const isOwnerMember = ownerMemberId === m.id;
      const online = Boolean(m.joined) && now - Date.parse(m.seen) < 20000;
      const presenceText = !m.joined ? 'Invited' : online ? 'Online' : 'Offline';
      const perm = accessLabel(m);
      const matched = (p.users ?? []).find((u) => u.id === m.id) ?? userByName.get(m.name.toLowerCase());
      rows.push({
        key: m.id,
        name: m.name,
        roleBadge: isOwnerMember ? 'Owner' : null,
        statusText: isOwnerMember ? presenceText : `${presenceText} · ${perm}`,
        online,
        avatar: matched?.avatarUrl,
        isSelf: isSelfUser(m.name, m.id, matched),
        userDto: matched,
      });
    }

    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (r.roleBadge ?? '').toLowerCase().includes(q) ||
        r.statusText.toLowerCase().includes(q),
    );
  }, [info, userByName, p.users, p.currentUser, q, now]);

  const filteredSlots = useMemo(() => {
    if (!q) return slots;
    return slots.filter(
      (s) =>
        s.displayName.toLowerCase().includes(q) ||
        s.assistant.name.toLowerCase().includes(q) ||
        s.code.toLowerCase().includes(q),
    );
  }, [slots, q]);

  if (!p.open) return null;

  const teamName = list.find((t) => t.id === id)?.name || info?.name || '';
  function change(next: string) {
    set(undefined);
    code('');
    setQuery('');
    void perform(() => load(next));
  }

  return (
    <div className="vc-shade" {...backdrop}>
      <section
        className="vc-channel vc-people-modal"
        role="dialog"
        aria-modal="true"
        aria-label={id ? 'People' : 'Team channels'}
      >
        <header className="vc-people-head">
          <Users size={15} />
          <div className="vc-people-title">
            <strong>{id ? 'People' : 'Team channels'}</strong>
            {id && teamName && <span className="vc-people-team">#{teamName}</span>}
          </div>
          <button
            type="button"
            className="vc-people-iconbtn"
            disabled={busy || !p.serverOnline}
            onClick={() => change(id)}
            aria-label="Refresh"
            title="Refresh"
          >
            <RefreshCw size={13} className={busy ? 'vc-spin' : undefined} />
          </button>
          <button
            type="button"
            className="vc-people-iconbtn"
            onClick={p.onClose}
            aria-label="Close People"
            title="Close"
          >
            <X size={14} />
          </button>
        </header>

        <div className="vc-people-body">
          {error && <p role="alert">{error}</p>}

          {!id ? (
            <>
              <div className="vc-people-section">
                <p className="vc-people-empty">
                  Choose a team to see its users and assistants, create a new team, or join by invitation.
                </p>
                <div className="vc-row">
                  <button type="button" className="vc-people-action" onClick={p.onCreate}>
                    <Plus size={14} /> New Team
                  </button>
                  {p.onStartDirectMessage && (
                    <button
                      type="button"
                      className="vc-people-pickbtn"
                      style={{ width: 'auto' }}
                      onClick={() => {
                        p.onClose();
                        p.onStartDirectMessage?.();
                      }}
                    >
                      <MessageSquare size={14} /> Direct Message
                    </button>
                  )}
                </div>
              </div>

              {list.length > 0 && (
                <>
                  <h3 className="vc-people-heading">
                    <Users size={14} /> Teams <span>{list.length}</span>
                  </h3>
                  {list.map((t) => (
                    <button
                      type="button"
                      className="vc-people-pickbtn"
                      disabled={busy}
                      key={t.id}
                      onClick={() => change(t.id)}
                    >
                      <Hash size={13} />
                      <span style={{ flex: 1, fontWeight: 500 }}>{t.name}</span>
                      {p.unread[t.id] ? <span className="vc-people-role">{p.unread[t.id]}</span> : null}
                    </button>
                  ))}
                </>
              )}

              <div className="vc-people-section">
                <h3 className="vc-people-heading" style={{ marginTop: 0 }}>
                  Join with invitation
                </h3>
                {p.mode.mode === 'join' ? (
                  <div className="vc-row">
                    <input
                      placeholder="Paste one-time code"
                      value={invite}
                      onChange={(e) => code(e.target.value)}
                    />
                    <button
                      type="button"
                      className="vc-people-action"
                      disabled={!invite.trim() || busy || !p.serverOnline}
                      onClick={() =>
                        perform(async () => {
                          const t = await post<{ id: string }>('/api/channels/join', {
                            code: invite.trim(),
                          });
                          code('');
                          await load(t.id);
                          await p.onOpenTeam(t.id);
                          p.onClose();
                        })
                      }
                    >
                      Join
                    </button>
                  </div>
                ) : (
                  <p className="vc-people-empty">
                    Choose Join in Settings and enter the host IP and port.
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="vc-people-search">
                <Search size={14} />
                <input
                  aria-label="Search users or assistants"
                  placeholder="Search users or assistants…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQuery('')}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              {!info ? (
                <p className="vc-people-empty">Loading members…</p>
              ) : (
                <>
                  <h3 className="vc-people-heading">
                    <Users size={14} /> Users <span>{userRows.length}</span>
                  </h3>
                  {userRows.length === 0 ? (
                    <p className="vc-people-empty">No users match your search.</p>
                  ) : (
                    userRows.map((u) => (
                      <div className="vc-people-card" key={u.key}>
                        <PersonAvatar name={u.name} src={u.avatar} />
                        <span className="vc-people-info">
                          <strong>
                            {u.name}
                            {u.isSelf && ' (you)'}
                            {u.roleBadge && <span className="vc-people-role">{u.roleBadge}</span>}
                          </strong>
                          <small>{u.statusText}</small>
                        </span>
                        <i
                          className={`vc-people-dot${u.online ? ' online' : ''}`}
                          title={u.online ? 'Online' : 'Offline'}
                        />
                        {!u.isSelf && (p.onMention || (p.onChatUser && u.userDto)) && (
                          <div className="vc-people-actions">
                            {p.onMention && (
                              <button
                                type="button"
                                className="vc-people-rowbtn"
                                disabled={busy}
                                title={`Mention @${u.name} in team chat`}
                                onClick={() =>
                                  p.onMention?.({ teamId: id, kind: 'user', name: u.name })
                                }
                              >
                                <AtSign size={12} /> Mention
                              </button>
                            )}
                            {p.onChatUser && u.userDto && (
                              <button
                                type="button"
                                className="vc-people-rowbtn"
                                disabled={busy || !p.serverOnline}
                                title={`Direct message ${u.name}`}
                                onClick={() =>
                                  void perform(async () => {
                                    await p.onChatUser?.(u.userDto!);
                                  })
                                }
                              >
                                <MessageSquare size={12} /> Chat
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  )}

                  <h3 className="vc-people-heading">
                    <Bot size={14} /> Assistants <span>{filteredSlots.length}</span>
                  </h3>
                  {filteredSlots.length === 0 ? (
                    <p className="vc-people-empty">
                      {q ? 'No assistants match your search.' : 'No assistants in this team.'}
                    </p>
                  ) : (
                    filteredSlots.map((slot) => (
                      <div className="vc-people-card" key={slot.slotId}>
                        <PersonAvatar
                          name={slot.displayName}
                          src={slot.assistant.avatar || `/assets/avatars/${slot.code}.jpg`}
                        />
                        <span className="vc-people-info">
                          <strong>
                            {slot.displayName}
                            {slot.isLeader && <span className="vc-people-role">Leader</span>}
                          </strong>
                          <small>
                            @{slot.code} · {slot.isLeader ? 'Team Leader' : 'Assistant'}
                          </small>
                        </span>
                        <i className="vc-people-dot online" title="Available" />
                        {(p.onMention || p.onChatAssistant) && (
                          <div className="vc-people-actions">
                            {p.onMention && (
                              <button
                                type="button"
                                className="vc-people-rowbtn"
                                disabled={busy}
                                title={`Mention @${slot.displayName} in team chat`}
                                onClick={() =>
                                  p.onMention?.({
                                    teamId: id,
                                    kind: 'assistant',
                                    name: slot.displayName,
                                    assistantCode: slot.code,
                                  })
                                }
                              >
                                <AtSign size={12} /> Mention
                              </button>
                            )}
                            {p.onChatAssistant && (
                              <button
                                type="button"
                                className="vc-people-rowbtn"
                                disabled={busy}
                                title={`New conversation with ${slot.displayName}`}
                                onClick={() => p.onChatAssistant?.(slot.code)}
                              >
                                <MessageSquare size={12} /> Chat
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
