import { forEachSerial } from '../lib/serial';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Camera,
  Check,
  Copy,
  Crown,
  LogOut,
  Pencil,
  Plus,
  Search,
  Trash2,
  UserCheck,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { req, type AssistantDto, type UserDto, type ModeStatus } from '../lib/api';
import { WorkspaceFootnote, type WorkspaceThreadOption } from './WorkspaceFootnote';
import type { TeamChannelInfo } from './TeamWorkspaceViews';
import { Combobox } from './ui/Combobox';
import { AvatarCropModal, readImageFileAsDataUrl } from './AvatarCropModal';
import './new-team.css';

type Person = { name: string; role: 'view' | 'use' | 'edit' | 'run' };
const ROLE_OPTIONS = [
  { value: 'view', label: 'Can View' },
  { value: 'use', label: 'Can Use' },
  { value: 'edit', label: 'Can Edit' },
  { value: 'run', label: 'Can Edit + Terminal' },
];
const ROLE_LABELS: Record<Person['role'], string> = {
  view: 'Can View',
  use: 'Can Use',
  edit: 'Can Edit',
  run: 'Can Edit + Terminal',
};
type DraftSlot = { key: string; assistant: AssistantDto; customName?: string };
type ExistingMember = {
  id: string;
  name: string;
  canUse?: boolean;
  access?: Person['role'];
  write: boolean;
  execute?: boolean;
  joined?: string | null;
  seen?: string | null;
};

type Props = {
  threads: WorkspaceThreadOption[];
  assistants: AssistantDto[];
  users: UserDto[];
  mode: ModeStatus;
  close: () => void;
  /** Create mode callback */
  created?: (id: string, leader?: string) => Promise<void>;
  /** Edit mode props - when `editThreadId` is set, opens in Edit Team mode */
  editThreadId?: string | null;
  editInfo?: TeamChannelInfo | null;
  onSaved?: () => void;
  onDeleted?: (id: string) => Promise<void> | void;
};

const send = <T,>(url: string, payload: unknown) =>
  req<T>(url, { method: 'POST', body: JSON.stringify(payload) });

function renderTeamCardItem(
  label: string,
  sub: string,
  img: string | undefined,
  key: string,
  click: () => void,
  disabled = false,
  countBadge?: number,
) {
  return (
    <button key={key} className="nt-card" onClick={click} disabled={disabled}>
      <span
        className="nt-face"
        style={{
          background: 'hsl(' + ((label.charCodeAt(0) * 41 + label.length * 53) % 360) + ' 67% 47%)',
        }}
      >
        {label
          .split(' ')
          .slice(0, 2)
          .map((n) => n[0])
          .join('')}
        {img && <img src={img} alt="" onError={(e) => (e.currentTarget.hidden = true)} />}
      </span>
      <span>
        <b>{label}</b>
        <small>{sub}</small>
      </span>
      {countBadge && countBadge > 0 ? <span className="nt-count-badge">{countBadge}×</span> : null}
      <Plus size={16} />
    </button>
  );
}

export function NewTeam({
  threads,
  assistants,
  users,
  mode,
  close,
  created,
  editThreadId,
  editInfo,
  onSaved,
  onDeleted,
}: Props) {
  const isEdit = Boolean(editThreadId);
  const [people, tab] = useState(false);
  const [query, search] = useState('');
  const [members, select] = useState<DraftSlot[]>([]);
  const [leaderKey, setLeaderKey] = useState<string>('');
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [guests, invite] = useState<Person[]>([]);
  const [existingMembers, setExistingMembers] = useState<ExistingMember[]>([]);
  const [isOwner, setIsOwner] = useState(true);
  const [ownerName, setOwnerName] = useState('');
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [ownerMemberId, setOwnerMemberId] = useState<string | null>(null);

  const [solo, owner] = useState(false);
  const [audio, voice] = useState(false);
  const [name, title] = useState('');
  const [description, describe] = useState('');
  const [teamAvatar, setTeamAvatar] = useState<string | null>(null);
  const [folder, path] = useState('');
  const [error, warn] = useState('');
  const [busy, lock] = useState(false);
  const [done, finish] = useState('');
  const [codes, save] = useState<{ name: string; code: string }[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const q = query.trim().toLowerCase();
  const host = mode.mode === 'host';

  const hydrateFromInfo = (info: TeamChannelInfo & { ownerName?: string; ownerMemberId?: string | null }) => {
    const byCode = new Map(assistants.map((a) => [a.code, a]));
    const rawCodes = Array.isArray(info.assistants) ? info.assistants : [];
    const slotNames = info.slotNames && typeof info.slotNames === 'object' ? info.slotNames : {};
    const built: DraftSlot[] = [];
    rawCodes.forEach((code, idx) => {
      const a = byCode.get(code);
      if (!a) return;
      const custom = typeof slotNames[String(idx)] === 'string' ? slotNames[String(idx)].trim() : '';
      built.push({
        key: `${code}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        assistant: a,
        customName: custom || undefined,
      });
    });
    select(built);
    const lIdx =
      typeof info.leaderSlot === 'number' && info.leaderSlot >= 0 && info.leaderSlot < built.length
        ? info.leaderSlot
        : Math.max(0, built.findIndex((b) => b.assistant.code === info.leader));
    setLeaderKey(built[lIdx]?.key ?? built[0]?.key ?? '');
    title(info.name || '');
    describe(info.description || '');
    setTeamAvatar(info.teamAvatar || null);
    owner(Boolean(info.ownerMode));
    voice(Boolean(info.audio));
    setIsOwner(info.owner !== false);
    setOwnerName(info.ownerName || info.hostName || 'Owner');
    setOwnerMemberId(info.ownerMemberId ?? null);
    setExistingMembers(
      Array.isArray(info.members)
        ? info.members.map((m) => ({
            id: m.id,
            name: m.name,
            canUse: Boolean(m.canUse ?? m.write),
            access: m.access ?? (m.execute ? 'run' : m.write ? 'edit' : m.canUse ? 'use' : 'view'),
            write: Boolean(m.write),
            execute: Boolean(m.execute),
            joined: m.joined ?? null,
            seen: m.seen ?? null,
          }))
        : [],
    );
  };

  const editKey = isEdit && editThreadId ? editThreadId : '';
  const [prevEditKey, setPrevEditKey] = useState('');
  if (prevEditKey !== editKey) {
    setPrevEditKey(editKey);
    if (editKey && editInfo) hydrateFromInfo(editInfo as TeamChannelInfo & { ownerName?: string; ownerMemberId?: string | null });
  }

  useEffect(() => {
    if (!isEdit || !editThreadId) return;
    let cancelled = false;
    void send<TeamChannelInfo & { ownerName?: string; ownerMemberId?: string | null }>(
      `/api/channels/${editThreadId}/action`,
      { op: 'info' },
    )
      .then((fresh) => {
        if (!cancelled && fresh) hydrateFromInfo(fresh);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, editThreadId]);

  const orderedMembers = useMemo(() => {
    if (!leaderKey) return members;
    const lead = members.filter((m) => m.key === leaderKey);
    if (!lead.length) return members;
    return [...lead, ...members.filter((m) => m.key !== leaderKey)];
  }, [members, leaderKey]);

  const memberDisplayNames = useMemo(() => {
    const seen = new Map<string, number>();
    const map = new Map<string, string>();
    for (const m of orderedMembers) {
      const idx = seen.get(m.assistant.code) ?? 0;
      seen.set(m.assistant.code, idx + 1);
      const fallback = idx === 0 ? m.assistant.name : `${m.assistant.name} (${idx})`;
      map.set(m.key, m.customName?.trim() || fallback);
    }
    return map;
  }, [orderedMembers]);

  const leaderAssistant = orderedMembers[0]?.assistant;
  const effectiveAvatar =
    teamAvatar ||
    leaderAssistant?.avatar ||
    (leaderAssistant ? `/assets/avatars/${leaderAssistant.code}.jpg` : undefined);

  function addAssistant(a: AssistantDto) {
    if (members.length >= 24) return;
    const slot: DraftSlot = {
      key: `${a.code}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      assistant: a,
    };
    select((prev) => [...prev, slot]);
    setLeaderKey((cur) => cur || slot.key);
  }

  function removeAssistant(key: string) {
    select((prev) => {
      const next = prev.filter((m) => m.key !== key);
      if (leaderKey === key) setLeaderKey(next[0]?.key ?? '');
      return next;
    });
    if (renamingKey === key) {
      setRenamingKey(null);
      setRenameDraft('');
    }
  }

  function commitRename(key: string) {
    const val = renameDraft.trim();
    select((prev) => prev.map((m) => (m.key === key ? { ...m, customName: val || undefined } : m)));
    setRenamingKey(null);
    setRenameDraft('');
  }

  function addGuest(n: string) {
    const trimmed = n.trim();
    if (!trimmed) return;
    const low = trimmed.toLowerCase();
    if (guests.some((g) => g.name.toLowerCase() === low)) return;
    if (existingMembers.some((m) => m.name.toLowerCase() === low)) return;
    if (ownerName && ownerName.toLowerCase() === low) return;
    invite([...guests, { name: trimmed, role: 'use' }]);
  }

  async function handleAvatarPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      warn('Please select an image file (PNG, JPG, WebP, etc.).');
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file);
      setCropSrc(dataUrl);
    } catch (err) {
      warn(String(err));
    }
  }

  async function handleMemberRoleChange(memberId: string, role: Person['role']) {
    if (!editThreadId) return;
    warn('');
    try {
      await send(`/api/channels/${editThreadId}/action`, { op: 'access', member: memberId, role });
      setExistingMembers((prev) =>
        prev.map((m) =>
          m.id === memberId
            ? { ...m, access: role, canUse: role !== 'view', write: role === 'edit' || role === 'run', execute: role === 'run' }
            : m,
        ),
      );
      onSaved?.();
    } catch (e) {
      warn(String(e));
    }
  }

  async function handleRemoveExistingMember(memberId: string, memberName: string) {
    if (!editThreadId) return;
    if (!window.confirm(`Remove ${memberName} from this team?`)) return;
    warn('');
    try {
      await send(`/api/channels/${editThreadId}/action`, { op: 'remove', member: memberId });
      setExistingMembers((prev) => prev.filter((m) => m.id !== memberId));
      if (ownerMemberId === memberId) setOwnerMemberId(null);
      onSaved?.();
    } catch (e) {
      warn(String(e));
    }
  }

  async function handleTransferOwner(memberId: string, memberName: string) {
    if (!editThreadId) return;
    if (!window.confirm(`Transfer team ownership to ${memberName}?`)) return;
    warn('');
    try {
      await send(`/api/channels/${editThreadId}/action`, { op: 'transfer_owner', member: memberId });
      setOwnerName(memberName);
      setOwnerMemberId(memberId);
      setExistingMembers((prev) =>
        prev.map((m) => (m.id === memberId ? { ...m, write: true, execute: true } : m)),
      );
      onSaved?.();
    } catch (e) {
      warn(String(e));
    }
  }

  async function handleDeleteTeam() {
    if (!editThreadId) return;
    lock(true);
    warn('');
    try {
      await req(`/api/ai-cowork/teams/${editThreadId}`, { method: 'DELETE' });
      await onDeleted?.(editThreadId);
      close();
    } catch (e) {
      warn(String(e));
      lock(false);
    }
  }

  async function handleLeaveTeam() {
    if (!editThreadId) return;
    lock(true);
    warn('');
    try {
      await send(`/api/channels/${editThreadId}/action`, { op: 'leave' });
      await onDeleted?.(editThreadId);
      close();
    } catch (e) {
      warn(String(e));
      lock(false);
      setConfirmLeave(false);
    }
  }

  function buildSlotNamesPayload(): Record<string, string> {
    const out: Record<string, string> = {};
    orderedMembers.forEach((m, idx) => {
      if (m.customName?.trim()) out[String(idx)] = m.customName.trim();
    });
    return out;
  }

  async function submit() {
    lock(true);
    warn('');
    try {
      if (done) {
        if (isEdit) {
          onSaved?.();
          close();
        } else {
          await created?.(done, orderedMembers[0]?.assistant.code);
        }
        return;
      }

      if (isEdit && editThreadId) {
        await send(`/api/channels/${editThreadId}/action`, {
          op: 'update_meta',
          name: name.trim(),
          description: description.trim(),
          teamAvatar: teamAvatar || null,
        });
        await send(`/api/channels/${editThreadId}/action`, {
          op: 'roster',
          assistants: orderedMembers.map((m) => m.assistant.code),
          leaderSlot: orderedMembers.length ? 0 : undefined,
          ownerMode: !!orderedMembers.length && solo,
          slotNames: buildSlotNamesPayload(),
        });
        await send(`/api/channels/${editThreadId}/action`, {
          op: 'preferences',
          audio,
          ownerMode: !!orderedMembers.length && solo,
        });

        const failures: string[] = [];
        const newCodes: { name: string; code: string }[] = [];
        await forEachSerial(guests, async g => {
          try {
            const r = await send<{ code?: string }>(`/api/channels/${editThreadId}/action`, {
              op: 'invite',
              name: g.name,
              role: g.role,
              use: g.role !== 'view',
              write: g.role === 'edit' || g.role === 'run',
              execute: g.role === 'run',
              local: !host,
            });
            if (r?.code) newCodes.push({ name: g.name, code: r.code });
          } catch (e) {
            failures.push(g.name + ' · ' + String(e));
          }
        });
        onSaved?.();
        if (newCodes.length) {
          save(newCodes);
          finish(editThreadId);
          if (failures.length) warn('Some invitations failed: ' + failures.join(', '));
          return;
        }
        if (failures.length) {
          warn('Saved, but some invitations failed: ' + failures.join(', '));
          return;
        }
        close();
        return;
      }

      // Create mode
      const team = await send<{ id: string }>('/api/ai-cowork/teams', {
        name: name.trim(),
        description,
        workspace: folder.trim() || undefined,
        assistants: orderedMembers.map((m) => m.assistant.code),
        leaderSlot: orderedMembers.length ? 0 : undefined,
        ownerMode: !!orderedMembers.length && solo,
        audioEnabled: audio,
      });
      const slotNames = buildSlotNamesPayload();
      if (Object.keys(slotNames).length > 0) {
        await send(`/api/channels/${team.id}/action`, {
          op: 'roster',
          assistants: orderedMembers.map((m) => m.assistant.code),
          leaderSlot: 0,
          ownerMode: !!orderedMembers.length && solo,
          slotNames,
        }).catch(() => {});
      }
      if (teamAvatar) {
        await send(`/api/channels/${team.id}/action`, {
          op: 'update_meta',
          name: name.trim(),
          description: description.trim(),
          teamAvatar,
        }).catch(() => {});
      }
      const failures: string[] = [];
      const newCodes: { name: string; code: string }[] = [];
      await forEachSerial(guests, async g => {
        try {
          const r = await send<{ code?: string }>('/api/channels/' + team.id + '/action', {
            op: 'invite',
            name: g.name,
            role: g.role,
            use: g.role !== 'view',
            write: g.role === 'edit' || g.role === 'run',
            execute: g.role === 'run',
            local: !host,
          });
          if (r?.code) newCodes.push({ name: g.name, code: r.code });
        } catch (e) {
          failures.push(g.name + ' · ' + String(e));
        }
      });
      if (newCodes.length) {
        save(newCodes);
        finish(team.id);
        if (failures.length) warn('Channel created. Retry these invitations in Edit Team. ' + failures.join(', '));
        return;
      }
      if (failures.length) warn('Channel created. Retry these invitations in Edit Team. ' + failures.join(', '));
      await created?.(team.id, orderedMembers[0]?.assistant.code);
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }

  const item = renderTeamCardItem;

  const totalUsersCount = (isEdit ? 1 + existingMembers.length : 0) + guests.length;
  const canSubmit =
    done ||
    (Boolean(name.trim()) &&
      (isEdit ? orderedMembers.length + existingMembers.length + guests.length > 0 : orderedMembers.length + guests.length > 0));

  return (
    <div className="vc-shade" onMouseDown={() => !busy && close()}>
      <section
        className="new-team"
        role="dialog"
        aria-modal
        aria-label={isEdit ? 'Edit Team' : 'New Team'}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header>
          <button disabled={busy} onClick={close} aria-label="Close">
            <X size={16} />
          </button>
          <div className="nt-head-row">
            {!done && (
              <button
                type="button"
                className="nt-avatar-btn"
                onClick={() => fileInputRef.current?.click()}
                title="Upload custom team avatar (defaults to Leader avatar)"
                disabled={!isOwner}
              >
                {effectiveAvatar ? (
                  <img src={effectiveAvatar} alt="" />
                ) : (
                  <Users size={18} />
                )}
                {isOwner && (
                  <span className="nt-avatar-cam">
                    <Camera size={14} />
                  </span>
                )}
              </button>
            )}
            <div style={{ minWidth: 0 }}>
              <h2>{done ? (isEdit ? 'Invitations created' : 'Team created') : isEdit ? 'Edit Team' : 'New Team'}</h2>
              <p>
                {done
                  ? 'Share each one-time code privately with its recipient. Codes expire after 30 minutes.'
                  : isEdit
                    ? 'Manage AI assistants, team members, permissions, and channel settings.'
                    : 'Let multiple AI assistants team up and collaborate. Give each team a single goal.'}
              </p>
            </div>
          </div>
        </header>

        {done ? (
          <div className="nt-codes">
            <h3>{name}</h3>
            <p>{mode.lanAddresses.map((ip) => ip + ':' + mode.port).join(' · ')}</p>
            {codes.map((c) => (
              <label key={c.name}>
                {c.name}
                <input readOnly value={c.code} onFocus={(e) => e.target.select()} />
                <button onClick={() => navigator.clipboard.writeText(c.code).catch((e) => warn(String(e)))}>
                  <Copy size={15} /> Copy
                </button>
              </label>
            ))}
          </div>
        ) : (
          <div className="nt-body">
            <aside>
              <div className="nt-tabs">
                <button
                  aria-pressed={!people}
                  onClick={() => {
                    tab(false);
                    search('');
                  }}
                >
                  <Bot size={15} />
                  AI assistants
                </button>
                <button
                  aria-pressed={people}
                  onClick={() => {
                    tab(true);
                    search('');
                  }}
                >
                  <Users size={14} />
                  Users
                </button>
              </div>
              <div className="nt-search">
                <Search size={15} />
                <input
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  placeholder={people ? (host ? 'Search users or enter a LAN name' : 'Search or add user name') : 'Search assistants'}
                />
              </div>
              <div className="nt-list">
                {people ? (
                  <>
                    {!host && (
                      <p style={{ marginTop: 0 }}>
                        Local mode: users added here join directly. Enable Host in Settings to invite over LAN.
                      </p>
                    )}
                    {isOwner && q && (
                      <button
                        className="nt-card"
                        onClick={() => {
                          addGuest(query);
                          search('');
                        }}
                      >
                        <Plus size={14} />
                        {host ? `Invite “${query.trim()}”` : `Add “${query.trim()}”`}
                      </button>
                    )}
                    {users
                      .filter(
                        (u) => u.isActive && (u.displayName + ' ' + u.username).toLowerCase().includes(q),
                      )
                      .map((u) => {
                        const low = u.displayName.toLowerCase();
                        const already =
                          guests.some((g) => g.name.toLowerCase() === low) ||
                          existingMembers.some((m) => m.name.toLowerCase() === low) ||
                          (ownerName && ownerName.toLowerCase() === low);
                        return item(
                          u.displayName,
                          '@' + u.username,
                          u.avatarUrl || undefined,
                          u.id,
                          () => addGuest(u.displayName),
                          !isOwner || Boolean(already),
                        );
                      })}
                  </>
                ) : (
                  assistants
                    .filter((a) => (a.name + ' ' + a.description).toLowerCase().includes(q))
                    .map((a) => {
                      const count = members.filter((m) => m.assistant.code === a.code).length;
                      return item(
                        a.name,
                        a.description,
                        a.avatar || '/assets/avatars/' + a.code + '.jpg',
                        a.id,
                        () => addAssistant(a),
                        !isOwner || members.length >= 24,
                        count,
                      );
                    })
                )}
              </div>
            </aside>

            <main>
              <h3>
                <small style={{ float: 'right' }}>
                  <Crown size={13} color="#efbe64" /> = Leader
                </small>
                AI members {orderedMembers.length}
              </h3>
              <p>Choose members and assign one leader. You can add an assistant more than once and rename per team.</p>
              <div className="nt-selected">
                {!orderedMembers.length && (
                  <center>
                    Select at least one AI assistant or invite a user.<p>A users-only team is allowed.</p>
                  </center>
                )}
                {orderedMembers.map((slot) => {
                  const isLeader = slot.key === leaderKey || (!leaderKey && orderedMembers[0]?.key === slot.key);
                  const shownName = memberDisplayNames.get(slot.key) ?? slot.assistant.name;
                  const isRenaming = renamingKey === slot.key;
                  return (
                    <div className="nt-member" key={slot.key}>
                      <span
                        className="nt-face"
                        style={{
                          width: 24,
                          height: 24,
                          fontSize: 10,
                          flexShrink: 0,
                          background: 'hsl(' + ((slot.assistant.name.charCodeAt(0) * 41) % 360) + ' 67% 47%)',
                        }}
                      >
                        {slot.assistant.name.slice(0, 2).toUpperCase()}
                        <img
                          src={slot.assistant.avatar || `/assets/avatars/${slot.assistant.code}.jpg`}
                          alt=""
                          onError={(e) => (e.currentTarget.hidden = true)}
                        />
                      </span>
                      {isRenaming ? (
                        <input
                          autoFocus
                          className="nt-rename-input"
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitRename(slot.key);
                            } else if (e.key === 'Escape') {
                              setRenamingKey(null);
                              setRenameDraft('');
                            }
                          }}
                          onBlur={() => commitRename(slot.key)}
                          placeholder={slot.assistant.name}
                        />
                      ) : (
                        <span
                          className="nt-member-name"
                          title={slot.customName ? `${shownName} (Base: ${slot.assistant.name})` : shownName}
                        >
                          {shownName}
                        </span>
                      )}
                      {isOwner && (
                        <span className="nt-member-actions">
                          {isRenaming ? (
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => commitRename(slot.key)}
                              title="Save display name"
                            >
                              <Check size={14} color="#269afa" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingKey(slot.key);
                                setRenameDraft(slot.customName ?? shownName);
                              }}
                              title="Rename display name for this team"
                            >
                              <Pencil size={13} />
                            </button>
                          )}
                          <button type="button" title={isLeader ? 'Current Leader' : 'Set as Leader'} onClick={() => setLeaderKey(slot.key)}>
                            <Crown
                              size={15}
                              color={isLeader ? '#efbe64' : 'currentColor'}
                              fill={isLeader ? '#efbe64' : 'none'}
                            />
                          </button>
                          <button type="button" aria-label="Remove assistant" title="Remove" onClick={() => removeAssistant(slot.key)}>
                            <X size={14} />
                          </button>
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              <h4>Users ({totalUsersCount})</h4>
              <div className="nt-selected">
                {!isEdit && !guests.length && <center>Optional · pick users from the Users tab.</center>}
                {isEdit && (
                  <div className="nt-member">
                    <span className="nt-member-name">{ownerName || 'Owner'}</span>
                    <span className="nt-role-badge owner">Owner</span>
                  </div>
                )}
                {existingMembers.map((m) => {
                  const roleVal: Person['role'] =
                    m.access ?? (m.execute ? 'run' : m.write ? 'edit' : m.canUse ? 'use' : 'view');
                  const isAssignedOwner = ownerMemberId === m.id;
                  return (
                    <div key={m.id} className="nt-member">
                      <span className="nt-member-name">
                        {m.name}
                        {!m.joined && <small style={{ marginLeft: 6 }}>(pending)</small>}
                      </span>
                      {isAssignedOwner ? (
                        <span className="nt-role-badge owner">Owner</span>
                      ) : isOwner ? (
                        <Combobox
                          value={roleVal}
                          options={ROLE_OPTIONS}
                          onChange={(v) => void handleMemberRoleChange(m.id, v as Person['role'])}
                          size="sm"
                          ariaLabel={`Role for ${m.name}`}
                        />
                      ) : (
                        <span className="nt-role-badge">{ROLE_LABELS[roleVal]}</span>
                      )}
                      {isOwner && !isAssignedOwner && (
                        <span className="nt-member-actions">
                          <button
                            type="button"
                            title={`Transfer ownership to ${m.name}`}
                            onClick={() => void handleTransferOwner(m.id, m.name)}
                          >
                            <UserCheck size={14} />
                          </button>
                          <button
                            type="button"
                            title={`Remove ${m.name}`}
                            onClick={() => void handleRemoveExistingMember(m.id, m.name)}
                          >
                            <UserX size={14} />
                          </button>
                        </span>
                      )}
                    </div>
                  );
                })}
                {guests.map((g, i) => (
                  <div key={g.name} className="nt-member">
                    <span className="nt-member-name">{g.name}</span>
                    <span className="nt-role-badge invited">{host ? 'New invite' : 'Adding'}</span>
                    <Combobox
                      value={g.role}
                      options={ROLE_OPTIONS}
                      onChange={(v) =>
                        invite(
                          guests.map((guestItem, k) =>
                            i === k ? { ...g, role: v as Person['role'] } : guestItem,
                          ),
                        )
                      }
                      size="sm"
                      ariaLabel={`Role for ${g.name}`}
                    />
                    <button type="button" onClick={() => invite(guests.filter((_, k) => k !== i))}>
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>

              {guests.some((g) => g.role === 'run') && (
                <p role="alert">
                  Terminal access allows commands as your OS user, including outside this folder. Grant only
                  to trusted members.
                </p>
              )}

              <label
                className="nt-owner"
                title="Keep the roster out of assistant instructions. Members can still be mentioned directly."
              >
                <input
                  type="checkbox"
                  disabled={!isOwner || !orderedMembers.length}
                  checked={!!orderedMembers.length && solo}
                  onChange={(e) => owner(e.target.checked)}
                />{' '}
                Owner mode <small>ⓘ</small>
              </label>

              <div className="nt-fields">
                <label>
                  Team name <em>*</em>
                </label>
                <input
                  placeholder="Team name"
                  value={name}
                  disabled={!isOwner}
                  onChange={(e) => title(e.target.value)}
                />
                <label>Description</label>
                <textarea
                  placeholder="What is this team for? (optional)"
                  value={description}
                  disabled={!isOwner}
                  onChange={(e) => describe(e.target.value)}
                />
                <label>Audio</label>
                <div className="nt-audio">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={audio}
                    disabled={!isOwner}
                    onClick={() => voice(!audio)}
                  >
                    <span />
                  </button>
                  <small>
                    Allow members to join voice calls in this channel. Microphone access is requested when
                    joining.
                  </small>
                </div>
                <label>Profile picture</label>
                <div className="nt-picture-field">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleAvatarPick}
                  />
                  <div className="nt-picture-thumb" title={teamAvatar ? 'Custom team picture' : 'Uses the Leader avatar'}>
                    {effectiveAvatar ? <img src={effectiveAvatar} alt="Team picture" /> : <Users size={18} />}
                  </div>
                  <div className="nt-picture-copy">
                    <div className="nt-picture-actions">
                      <button
                        type="button"
                        className="nt-picture-btn"
                        disabled={!isOwner || busy}
                        onClick={() => fileInputRef.current?.click()}
                        title={isOwner ? 'Upload team picture' : 'Only the team owner can change the picture'}
                      >
                        <Camera size={13} /> Upload
                      </button>
                      {teamAvatar && isOwner && (
                        <button
                          type="button"
                          className="nt-picture-btn nt-picture-remove"
                          disabled={busy}
                          onClick={() => setTeamAvatar(null)}
                          title="Remove team picture (fall back to Leader avatar)"
                        >
                          <Trash2 size={13} /> Remove
                        </button>
                      )}
                    </div>
                    <small>
                      {!isOwner
                        ? 'Only the team owner can change the picture.'
                        : teamAvatar
                          ? isEdit
                            ? 'Click Save changes to apply the new team picture.'
                            : 'Saved with this team when you create it.'
                          : 'PNG, JPG, GIF or WebP. Falls back to the Leader avatar.'}
                    </small>
                  </div>
                </div>
                {!isEdit && (
                  <>
                    <label>Workspace</label>
                    <div>
                      <WorkspaceFootnote
                        value={folder || null}
                        threads={threads}
                        onChange={(key) => path(key ?? '')}
                      />
                      {!folder && <small>Creates a separate folder for this team</small>}
                    </div>
                  </>
                )}
              </div>
              {!isEdit && (
                <p>
                  Members can read chat history and shared files. Editors change the host folder immediately.
                  Choose a dedicated project without secrets.
                </p>
              )}
            </main>
          </div>
        )}

        <footer>
          {isEdit && !done && (
            <div className="nt-footer-left">
              {isOwner ? (
                confirmDelete ? (
                  <>
                    <button type="button" className="nt-danger" disabled={busy} onClick={() => void handleDeleteTeam()}>
                      Confirm delete
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>
                      Keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="nt-danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
                    <Trash2 size={14} /> Delete team
                  </button>
                )
              ) : confirmLeave ? (
                <>
                  <button type="button" className="nt-danger" disabled={busy} onClick={() => void handleLeaveTeam()}>
                    Confirm leave
                  </button>
                  <button type="button" disabled={busy} onClick={() => setConfirmLeave(false)}>
                    Stay
                  </button>
                </>
              ) : (
                <button type="button" className="nt-danger" disabled={busy} onClick={() => setConfirmLeave(true)}>
                  <LogOut size={14} /> Leave team
                </button>
              )}
            </div>
          )}
          {error && <small role="alert">{error}</small>}
          <button type="button" disabled={busy} onClick={close}>
            {done ? 'Close' : 'Cancel'}
          </button>
          {(isOwner || !isEdit || done) && (
            <button
              type="button"
              className="nt-confirm"
              disabled={busy || !canSubmit}
              onClick={() => void submit()}
            >
              {busy ? 'Please wait…' : done ? (isEdit ? 'Done' : 'Open chat') : isEdit ? 'Save changes' : 'Confirm Create'}
            </button>
          )}
        </footer>
      </section>
      {cropSrc && (
        <AvatarCropModal
          imageSrc={cropSrc}
          title="Crop team picture"
          shape="rounded"
          outputSize={256}
          onClose={() => setCropSrc(null)}
          onSave={(dataUrl) => {
            setTeamAvatar(dataUrl);
            setCropSrc(null);
          }}
        />
      )}
    </div>
  );
}
