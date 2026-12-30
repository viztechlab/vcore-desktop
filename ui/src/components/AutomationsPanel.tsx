import {
  Bot, CalendarClock, ChevronDown, Clock, Code2, History, MessageSquare, Pause, Pencil,
  Play, Plus, RefreshCw, Terminal, Trash2, UserRound, Workflow as WorkflowIcon, X, Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { sortedCopy } from '../lib/array-order';
import { createPortal } from 'react-dom';
import {
  AssistantDto, AutomationAction, AutomationDto, AutomationRunDto, AutomationTrigger,
  CreateAutomationPayload, ThreadDto, UserDto, WorkflowDto, vcoreApi,
} from '../lib/api';
import { getLocalTimeZone, getTimeZoneOptions } from '../lib/timezones';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { ConfirmDialog } from './ConfirmDialog';
import { Combobox, type ComboboxOption } from './ui/Combobox';

interface AutomationsPanelProps {
  automations: AutomationDto[];
  workflows: WorkflowDto[];
  assistants?: AssistantDto[];
  users?: UserDto[];
  activeThreadId?: string | null;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string) => void;
}

type TriggerType = 'at' | 'every' | 'cron' | 'event';
type ActionType = 'prompt' | 'shell' | 'workflow' | 'code';
type FormMode = 'simple' | 'advanced';
type CronPreset = 'daily' | 'weekdays' | 'weekly' | 'hourly' | 'custom';
type IntervalUnit = 'minutes' | 'hours' | 'days';
type AtMode = 'relative' | 'datetime';

const inputStyle: CSSProperties = {
  background: 'var(--input-bg)',
  borderColor: 'var(--input-border)',
  color: 'var(--text)',
};

const inputCls = 'h-8 w-full px-2.5 rounded-lg border outline-none text-xs transition-colors';
const textareaCls = 'w-full px-3 py-2 rounded-lg border outline-none text-xs resize-y transition-colors';
const labelCls = 'block text-[11px] font-medium mb-1';

const TRIGGER_OPTIONS: ComboboxOption[] = [
  { value: 'cron', label: 'Recurring schedule', sublabel: 'Daily, weekly, hourly, or custom cron' },
  { value: 'every', label: 'Every interval', sublabel: 'Repeat every N minutes, hours, or days' },
  { value: 'at', label: 'One-time', sublabel: 'Run once after a delay or at a specific date' },
  { value: 'event', label: 'On event', sublabel: 'Fires when an event is emitted (workflow.*, *)' },
];

const SIMPLE_TRIGGER_OPTIONS = TRIGGER_OPTIONS.filter((o) => o.value !== 'event');

const ACTION_OPTIONS: ComboboxOption[] = [
  { value: 'prompt', label: 'Prompt an agent', sublabel: 'Send a prompt into a Cowork thread' },
  { value: 'workflow', label: 'Run a Workflow', sublabel: 'Execute a visual DAG workflow' },
  { value: 'shell', label: 'Shell command', sublabel: 'Run a command on this machine' },
  { value: 'code', label: 'Code (JavaScript)', sublabel: 'Sandboxed JS with persisted state + input' },
];

const INTERVAL_UNIT_OPTIONS: ComboboxOption[] = [
  { value: 'minutes', label: 'Minutes' },
  { value: 'hours', label: 'Hours' },
  { value: 'days', label: 'Days' },
];

const WEEKDAYS: { cron: string; short: string; label: string }[] = [
  { cron: '1', short: 'Mon', label: 'Monday' },
  { cron: '2', short: 'Tue', label: 'Tuesday' },
  { cron: '3', short: 'Wed', label: 'Wednesday' },
  { cron: '4', short: 'Thu', label: 'Thursday' },
  { cron: '5', short: 'Fri', label: 'Friday' },
  { cron: '6', short: 'Sat', label: 'Saturday' },
  { cron: '0', short: 'Sun', label: 'Sunday' },
];

const QUICK_INTERVALS: { label: string; amount: number; unit: IntervalUnit }[] = [
  { label: '5 min', amount: 5, unit: 'minutes' },
  { label: '15 min', amount: 15, unit: 'minutes' },
  { label: '30 min', amount: 30, unit: 'minutes' },
  { label: '1 hour', amount: 1, unit: 'hours' },
  { label: '6 hours', amount: 6, unit: 'hours' },
  { label: '1 day', amount: 1, unit: 'days' },
];

const EVENT_SUGGESTIONS = ['workflow.completed', 'workflow.failed', 'workflow.*', '*'];

function triggerType(a: AutomationDto): TriggerType {
  const t = a.trigger?.type;
  return t === 'at' || t === 'every' || t === 'event' ? t : 'cron';
}

function actionType(a: AutomationDto): ActionType {
  const t = a.action?.type;
  return t === 'shell' || t === 'workflow' || t === 'code' ? t : 'prompt';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function friendlyCron(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return `Cron ${expr}`;
  const [min, hour, dom, mon, dow] = parts;
  if (dom !== '*' || mon !== '*') return `Cron ${expr}`;
  if (dow === '*') {
    if (min.startsWith('*/') && hour === '*') return `Every ${min.slice(2)} min`;
    if (hour === '*') {
      if (min === '*') return 'Every minute';
      if (min === '0') return 'Every hour';
      const m = Number(min);
      return Number.isFinite(m) ? `Every hour at :${pad2(m)}` : `Cron ${expr}`;
    }
    const m = Number(min);
    const h = Number(hour);
    if (Number.isFinite(m) && Number.isFinite(h)) return `Every day at ${pad2(h)}:${pad2(m)}`;
    return `Cron ${expr}`;
  }
  const m = Number(min);
  const h = Number(hour);
  if (!Number.isFinite(m) || !Number.isFinite(h)) return `Cron ${expr}`;
  const t = `${pad2(h)}:${pad2(m)}`;
  if (dow === '1-5') return `Weekdays at ${t}`;
  if (dow === '0' || dow === '7') return `Sundays at ${t}`;
  if (dow === '6') return `Saturdays at ${t}`;
  if (/^[0-7](,[0-7])*$/.test(dow)) {
    const names = dow
      .split(',')
      .map((d) => WEEKDAYS.find((w) => w.cron === (d === '7' ? '0' : d))?.short || d);
    return `${names.join(', ')} at ${t}`;
  }
  return `Cron ${expr}`;
}

function parseCronToVisual(expr: string): {
  preset: CronPreset;
  time: string;
  hourlyMinute: number;
  days: string[];
} {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    return { preset: 'custom', time: '09:00', hourlyMinute: 0, days: ['1', '3', '5'] };
  }
  const [min, hour, dom, mon, dow] = parts;
  if (dom !== '*' || mon !== '*') {
    return { preset: 'custom', time: '09:00', hourlyMinute: 0, days: ['1', '3', '5'] };
  }
  const m = /^\d+$/.test(min) ? Number(min) : NaN;
  const h = /^\d+$/.test(hour) ? Number(hour) : NaN;

  if (hour === '*' && dow === '*' && Number.isFinite(m) && m >= 0 && m <= 59) {
    return { preset: 'hourly', time: '09:00', hourlyMinute: m, days: ['1', '3', '5'] };
  }
  if (Number.isFinite(m) && m >= 0 && m <= 59 && Number.isFinite(h) && h >= 0 && h <= 23) {
    const time = `${pad2(h)}:${pad2(m)}`;
    if (dow === '*') return { preset: 'daily', time, hourlyMinute: m, days: ['1', '2', '3', '4', '5'] };
    if (dow === '1-5') return { preset: 'weekdays', time, hourlyMinute: m, days: ['1', '2', '3', '4', '5'] };
    if (/^[0-7](,[0-7])*$/.test(dow)) {
      const normalized = Array.from(new Set(dow.split(',').map((d) => (d === '7' ? '0' : d))));
      return { preset: 'weekly', time, hourlyMinute: m, days: normalized };
    }
  }
  return { preset: 'custom', time: '09:00', hourlyMinute: 0, days: ['1', '3', '5'] };
}

function buildCronFromVisual(preset: CronPreset, time: string, hourlyMinute: number, days: string[]): string {
  if (preset === 'hourly') {
    const m = Math.max(0, Math.min(59, Math.round(Number(hourlyMinute) || 0)));
    return `${m} * * * *`;
  }
  const [hRaw, mRaw] = (time || '09:00').split(':');
  const h = Math.max(0, Math.min(23, Number(hRaw) || 0));
  const m = Math.max(0, Math.min(59, Number(mRaw) || 0));
  if (preset === 'daily') return `${m} ${h} * * *`;
  if (preset === 'weekdays') return `${m} ${h} * * 1-5`;
  const chosen = days.length > 0 ? days : ['1'];
  return `${m} ${h} * * ${chosen.join(',')}`;
}

function parseIntervalString(raw: string): { amount: number; unit: IntervalUnit } {
  const m = raw.trim().match(/^(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i);
  if (!m) return { amount: 15, unit: 'minutes' };
  const amount = Math.max(1, Number(m[1]) || 15);
  const u = m[2].toLowerCase();
  if (u.startsWith('h')) return { amount, unit: 'hours' };
  if (u.startsWith('d')) return { amount, unit: 'days' };
  return { amount, unit: 'minutes' };
}

function formatIntervalString(amount: number, unit: IntervalUnit): string {
  const n = Math.max(1, Math.round(amount) || 1);
  if (n === 1) return `1 ${unit.replace(/s$/, '')}`;
  return `${n} ${unit}`;
}

function parseAtString(raw: string): {
  atMode: AtMode;
  relAmount: number;
  relUnit: IntervalUnit;
  dateTimeLocal: string;
} {
  const trimmed = raw.trim();
  const rel = trimmed.match(/^in\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i);
  if (rel) {
    const parsed = parseIntervalString(`${rel[1]} ${rel[2]}`);
    return {
      atMode: 'relative',
      relAmount: parsed.amount,
      relUnit: parsed.unit,
      dateTimeLocal: defaultDateTimeLocal(),
    };
  }
  const dtMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (dtMatch) {
    return {
      atMode: 'datetime',
      relAmount: 10,
      relUnit: 'minutes',
      dateTimeLocal: `${dtMatch[1]}T${dtMatch[2]}`,
    };
  }
  return {
    atMode: 'relative',
    relAmount: 10,
    relUnit: 'minutes',
    dateTimeLocal: defaultDateTimeLocal(),
  };
}

function defaultDateTimeLocal(): string {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function describeTrigger(a: AutomationDto): string {
  switch (triggerType(a)) {
    case 'at':
      return `At ${(a.trigger as { at?: string }).at || ''}`;
    case 'every':
      return `Every ${(a.trigger as { every?: string }).every || ''}`;
    case 'event':
      return `On event ${(a.trigger as { event?: string }).event || ''}`;
    default:
      return `Cron ${(a.trigger as { cron?: string }).cron || ''}${a.tz ? ` (${a.tz})` : ''}`;
  }
}

function friendlySchedule(a: AutomationDto): string {
  const trig = a.trigger as Record<string, unknown>;
  switch (triggerType(a)) {
    case 'at':
      return `Once at ${String(trig.at || '')}`;
    case 'every':
      return `Every ${String(trig.every || '')}`;
    case 'event':
      return `On event ${String(trig.event || '')}`;
    default: {
      const base = friendlyCron(String(trig.cron || ''));
      return a.tz && a.tz !== 'UTC' ? `${base} (${a.tz})` : base;
    }
  }
}

function isSimpleAutomation(a: AutomationDto): boolean {
  return actionType(a) === 'prompt' && triggerType(a) !== 'event';
}

function threadLabelFor(a: AutomationDto, threads: ThreadDto[]): string {
  const act = a.action as Record<string, unknown>;
  const tid = String(act.threadId || '');
  const found = threads.find((t) => t.id === tid);
  return found?.title || tid || '(missing thread)';
}

function describeAction(a: AutomationDto, workflows: WorkflowDto[]): string {
  const action = a.action as Record<string, unknown>;
  switch (actionType(a)) {
    case 'workflow': {
      const id = String(action.workflowId || '');
      const wf = workflows.find((w) => w.id === id);
      return `Workflow: ${wf ? wf.name : id || '(missing)'}`;
    }
    case 'shell':
      return `Shell: ${String(action.command || '')}`;
    case 'code':
      return 'Code (JavaScript)';
    default:
      return 'Prompt an agent';
  }
}

function fmtTime(raw?: string | null): string {
  if (!raw) return '-';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString();
}

function outcomeColor(outcome?: string | null): string {
  switch ((outcome || '').toLowerCase()) {
    case 'fired':
      return 'var(--success, #00b42a)';
    case 'late':
      return '#f77234';
    case 'skipped':
      return '#f7ba1e';
    case 'failed':
      return 'var(--error, #f53f3f)';
    case 'expired':
      return 'var(--text-muted)';
    default:
      return 'var(--text-muted)';
  }
}

function statusStyle(status: string): CSSProperties {
  if (status === 'active') return { background: 'rgba(0,180,42,0.14)', color: '#00b42a' };
  if (status === 'paused') return { background: 'rgba(247,186,30,0.16)', color: '#d48806' };
  return { background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' };
}

export interface AutomationModalProps {
  open: boolean;
  editing?: AutomationDto | null;
  initialThreadId?: string | null;
  threads?: ThreadDto[];
  workflows?: WorkflowDto[];
  assistants?: AssistantDto[];
  users?: UserDto[];
  onClose: () => void;
  onSaved?: () => Promise<void> | void;
  onNotice?: (msg: string) => void;
}

export function AutomationModal({
  open,
  editing = null,
  initialThreadId = null,
  threads: propThreads,
  workflows: propWorkflows,
  assistants: propAssistants,
  users: propUsers,
  onClose,
  onSaved,
  onNotice,
}: AutomationModalProps) {
  const [fetchedThreads, setFetchedThreads] = useState<ThreadDto[]>([]);
  const [fetchedWorkflows, setFetchedWorkflows] = useState<WorkflowDto[]>([]);
  const [fetchedAssistants, setFetchedAssistants] = useState<AssistantDto[]>([]);
  const [fetchedUsers, setFetchedUsers] = useState<UserDto[]>([]);
  const [saving, setSaving] = useState(false);

  const threads = propThreads && propThreads.length > 0 ? propThreads : fetchedThreads;
  const workflows = propWorkflows && propWorkflows.length > 0 ? propWorkflows : fetchedWorkflows;
  const assistants = propAssistants && propAssistants.length > 0 ? propAssistants : fetchedAssistants;
  const users = propUsers && propUsers.length > 0 ? propUsers : fetchedUsers;

  const [mode, setMode] = useState<FormMode>('simple');
  const [name, setName] = useState('');
  const [trigType, setTrigType] = useState<TriggerType>('cron');
  const [cronPreset, setCronPreset] = useState<CronPreset>('daily');
  const [cronTime, setCronTime] = useState('09:00');
  const [cronHourlyMin, setCronHourlyMin] = useState(0);
  const [cronDays, setCronDays] = useState<string[]>(['1', '2', '3', '4', '5']);
  const [cronValue, setCronValue] = useState('0 9 * * *');
  const [intervalAmount, setIntervalAmount] = useState(15);
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>('minutes');
  const [atMode, setAtMode] = useState<AtMode>('relative');
  const [atRelAmount, setAtRelAmount] = useState(10);
  const [atRelUnit, setAtRelUnit] = useState<IntervalUnit>('minutes');
  const [atDateTime, setAtDateTime] = useState(defaultDateTimeLocal);
  const [eventValue, setEventValue] = useState('');
  const [tz, setTz] = useState<string>(getLocalTimeZone);
  const [actType, setActType] = useState<ActionType>('prompt');
  const [prompt, setPrompt] = useState('');
  const [threadId, setThreadId] = useState('');
  const [assistantCode, setAssistantCode] = useState('');
  const [senderName, setSenderName] = useState('User');
  const [shellCommand, setShellCommand] = useState('');
  const [shellCwd, setShellCwd] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [workflowInput, setWorkflowInput] = useState('{}');
  const [code, setCode] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [timeoutSecs, setTimeoutSecs] = useState('');

  const closeModal = useCallback(() => {
    if (saving) return;
    onClose();
  }, [saving, onClose]);
  const backdrop = useBackdropDismiss(closeModal);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, saving, onClose]);

  useEffect(() => {
    if (!open) return;
    if (!propThreads || propThreads.length === 0) {
      vcoreApi.listThreads().then(setFetchedThreads).catch(() => setFetchedThreads([]));
    }
    if (!propWorkflows || propWorkflows.length === 0) {
      vcoreApi.listWorkflows().then(setFetchedWorkflows).catch(() => setFetchedWorkflows([]));
    }
    if (!propAssistants || propAssistants.length === 0) {
      vcoreApi.listAssistants().then(setFetchedAssistants).catch(() => setFetchedAssistants([]));
    }
    if (!propUsers || propUsers.length === 0) {
      vcoreApi.listUsers().then(setFetchedUsers).catch(() => setFetchedUsers([]));
    }
  }, [open, propThreads, propWorkflows, propAssistants, propUsers]);

  // Hydrate form whenever the modal opens or editing/initialThreadId changes
  useEffect(() => {
    if (!open) return;
    const hydrateTimer = window.setTimeout(() => {
    if (editing) {
      setName(editing.name);
      const tt = triggerType(editing);
      setTrigType(tt);
      const trig = editing.trigger as Record<string, unknown>;
      if (tt === 'at') {
        const parsedAt = parseAtString(String(trig.at || ''));
        setAtMode(parsedAt.atMode);
        setAtRelAmount(parsedAt.relAmount);
        setAtRelUnit(parsedAt.relUnit);
        setAtDateTime(parsedAt.dateTimeLocal);
      }
      if (tt === 'every') {
        const parsedEvery = parseIntervalString(String(trig.every || ''));
        setIntervalAmount(parsedEvery.amount);
        setIntervalUnit(parsedEvery.unit);
      }
      if (tt === 'cron') {
        const expr = String(trig.cron || '0 9 * * *');
        setCronValue(expr);
        const vis = parseCronToVisual(expr);
        setCronPreset(vis.preset);
        setCronTime(vis.time);
        setCronHourlyMin(vis.hourlyMinute);
        setCronDays(vis.days);
      }
      if (tt === 'event') setEventValue(String(trig.event || ''));
      setTz(editing.tz || getLocalTimeZone());
      const at = actionType(editing);
      setActType(at);
      setMode(at === 'prompt' && tt !== 'event' ? 'simple' : 'advanced');
      const act = editing.action as Record<string, unknown>;
      if (at === 'prompt') {
        setPrompt(String(act.prompt || ''));
        setThreadId(String(act.threadId || ''));
        setAssistantCode(String(act.assistantCode || ''));
        setSenderName(String(act.senderName || 'User'));
      } else if (at === 'shell') {
        setShellCommand(String(act.command || ''));
        setShellCwd(String(act.cwd || ''));
      } else if (at === 'workflow') {
        setWorkflowId(String(act.workflowId || ''));
        setWorkflowInput(JSON.stringify(act.input ?? {}, null, 2));
      } else if (at === 'code') {
        setCode(String(act.code || ''));
      }
      setExpiresAt(editing.expiresAt || '');
      setTimeoutSecs(editing.timeoutSecs ? String(editing.timeoutSecs) : '');
    } else {
      setMode('simple');
      setName('');
      setTrigType('cron');
      setCronPreset('daily');
      setCronTime('09:00');
      setCronHourlyMin(0);
      setCronDays(['1', '2', '3', '4', '5']);
      setCronValue('0 9 * * *');
      setIntervalAmount(15);
      setIntervalUnit('minutes');
      setAtMode('relative');
      setAtRelAmount(10);
      setAtRelUnit('minutes');
      setAtDateTime(defaultDateTimeLocal());
      setEventValue('');
      setTz(getLocalTimeZone());
      setActType('prompt');
      setPrompt('');
      const preferred =
        initialThreadId ||
        threads.find((t) => t.threadType !== 'direct' && t.threadType !== 'space')?.id ||
        '';
      setThreadId(preferred);
      setAssistantCode('');
      setSenderName('User');
      setShellCommand('');
      setShellCwd('');
      setWorkflowId(workflows[0]?.id || '');
      setWorkflowInput('{}');
      setCode('');
      setExpiresAt('');
      setTimeoutSecs('');
    }
    }, 0);
    return () => window.clearTimeout(hydrateTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing, initialThreadId]);

  const timezoneOptions = useMemo(() => getTimeZoneOptions(tz), [tz]);

  const threadOptions = useMemo<ComboboxOption[]>(
    () =>
      threads
        .filter((t) => t.threadType !== 'direct' && t.threadType !== 'space')
        .map((t) => ({
          value: t.id,
          label: t.title || 'Untitled thread',
          sublabel: t.threadType,
        })),
    [threads],
  );

  const assistantOptions = useMemo<ComboboxOption[]>(() => {
    const opts: ComboboxOption[] = [
      {
        value: '',
        label: 'Thread default assistant',
        sublabel: 'Use whichever assistant is active in the thread',
      },
      ...assistants
        .filter((a) => a.isActive !== false)
        .map((a) => ({
          value: a.code,
          label: a.name,
          sublabel: `@${a.code}`,
          avatar: a.avatar || undefined,
          badge: a.category || undefined,
        })),
    ];
    if (assistantCode && !opts.some((o) => o.value === assistantCode)) {
      opts.push({ value: assistantCode, label: assistantCode, sublabel: 'Saved code' });
    }
    return opts;
  }, [assistants, assistantCode]);

  const senderOptions = useMemo<ComboboxOption[]>(() => {
    const seen = new Set<string>(['User']);
    const opts: ComboboxOption[] = [
      {
        value: 'User',
        label: 'User (default)',
        sublabel: 'Generic scheduler sender',
        icon: <UserRound size={13} />,
      },
    ];
    for (const u of users) {
      if (!u.isActive) continue;
      const val = (u.displayName || u.username || '').trim();
      if (!val || seen.has(val)) continue;
      seen.add(val);
      opts.push({
        value: val,
        label: val,
        sublabel: `@${u.username}`,
        avatar: u.avatarUrl || undefined,
        badge: u.isAdmin ? 'Admin' : undefined,
      });
    }
    if (senderName && !seen.has(senderName)) {
      opts.push({ value: senderName, label: senderName, sublabel: 'Custom sender' });
    }
    return opts;
  }, [users, senderName]);

  const workflowOptions = useMemo<ComboboxOption[]>(
    () => workflows.map((w) => ({ value: w.id, label: w.name, sublabel: w.cronExpression || undefined })),
    [workflows],
  );

  const effectiveCron = useMemo(() => {
    if (cronPreset === 'custom') return cronValue;
    return buildCronFromVisual(cronPreset, cronTime, cronHourlyMin, cronDays);
  }, [cronPreset, cronTime, cronHourlyMin, cronDays, cronValue]);

  const scheduleSummary = useMemo(() => {
    if (trigType === 'event') return eventValue.trim() ? `On event "${eventValue.trim()}"` : 'Waiting for event name';
    if (trigType === 'every') return `Every ${formatIntervalString(intervalAmount, intervalUnit)}`;
    if (trigType === 'at') {
      if (atMode === 'relative') return `Once, in ${formatIntervalString(atRelAmount, atRelUnit)}`;
      return `Once at ${atDateTime.replace('T', ' ')} (${tz})`;
    }
    return `${friendlyCron(effectiveCron)} · ${tz}`;
  }, [trigType, eventValue, intervalAmount, intervalUnit, atMode, atRelAmount, atRelUnit, atDateTime, tz, effectiveCron]);

  function switchMode(next: FormMode) {
    setMode(next);
    if (next === 'simple') {
      setActType('prompt');
      if (trigType === 'event') setTrigType('cron');
    }
  }

  function selectCronPreset(next: CronPreset) {
    if (next === 'custom' && cronPreset !== 'custom') {
      setCronValue(effectiveCron);
    }
    setCronPreset(next);
  }

  function toggleWeekday(cronNum: string) {
    setCronDays((prev) => {
      if (prev.includes(cronNum)) {
        return prev.length > 1 ? prev.filter((d) => d !== cronNum) : prev;
      }
      const order = WEEKDAYS.map((w) => w.cron);
      return sortedCopy([...prev, cronNum], (a, b) => order.indexOf(a) - order.indexOf(b));
    });
  }

  async function save() {
    if (saving) return;
    if (!name.trim()) {
      onNotice?.('Automation name is required.');
      return;
    }
    const simple = mode === 'simple';
    const resolvedTz = tz.trim() || getLocalTimeZone();
    let trigger: AutomationTrigger;
    if (trigType === 'at') {
      const atStr =
        atMode === 'relative'
          ? `in ${formatIntervalString(atRelAmount, atRelUnit)}`
          : atDateTime.replace('T', ' ').trim();
      if (!atStr) {
        onNotice?.('Choose when this automation should run.');
        return;
      }
      trigger = { type: 'at', at: atStr };
    } else if (trigType === 'every') {
      trigger = { type: 'every', every: formatIntervalString(intervalAmount, intervalUnit) };
    } else if (trigType === 'event' && !simple) {
      if (!eventValue.trim()) {
        onNotice?.('Enter an event name to listen for.');
        return;
      }
      trigger = { type: 'event', event: eventValue.trim() };
    } else {
      const expr = effectiveCron.trim();
      if (expr.split(/\s+/).length !== 5) {
        onNotice?.('Cron expression must have 5 fields (minute hour day month weekday).');
        return;
      }
      trigger = { type: 'cron', cron: expr, tz: resolvedTz };
    }
    const effectiveActionType: ActionType = simple ? 'prompt' : actType;
    let action: AutomationAction;
    if (effectiveActionType === 'prompt') {
      if (!threadId.trim()) {
        onNotice?.('Select a target thread for the prompt.');
        return;
      }
      if (!prompt.trim()) {
        onNotice?.('Enter a prompt to send into the thread.');
        return;
      }
      action = {
        type: 'prompt',
        prompt: prompt.trim(),
        threadId: threadId.trim(),
        senderName: senderName.trim() || 'User',
        ...(assistantCode.trim() ? { assistantCode: assistantCode.trim() } : {}),
      };
    } else if (effectiveActionType === 'shell') {
      action = {
        type: 'shell',
        command: shellCommand.trim(),
        ...(shellCwd.trim() ? { cwd: shellCwd.trim() } : {}),
      };
    } else if (effectiveActionType === 'workflow') {
      let parsed: Record<string, unknown> = {};
      if (workflowInput.trim()) {
        try {
          parsed = JSON.parse(workflowInput);
        } catch {
          onNotice?.('Workflow input must be valid JSON.');
          return;
        }
      }
      action = { type: 'workflow', workflowId: workflowId.trim(), input: parsed };
    } else {
      action = { type: 'code', code };
    }
    const timeoutNum = timeoutSecs.trim() ? Number(timeoutSecs) : NaN;
    const payload: CreateAutomationPayload = {
      name: name.trim(),
      trigger,
      tz: resolvedTz,
      action,
      expiresAt: expiresAt.trim() || null,
      timeoutSecs: Number.isFinite(timeoutNum) && timeoutNum > 0 ? Math.round(timeoutNum) : null,
    };
    setSaving(true);
    try {
      if (editing) {
        await vcoreApi.updateAutomation(editing.id, payload);
        onNotice?.(`Updated "${payload.name}"`);
      } else {
        await vcoreApi.createAutomation(payload);
        onNotice?.(`Created "${payload.name}"`);
      }
      onClose();
      window.dispatchEvent(new Event('vcore-automations-changed'));
      await onSaved?.();
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Failed to save automation');
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.58)', backdropFilter: 'blur(4px)' }}
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={
          editing
            ? mode === 'simple' ? 'Edit simple scheduler' : 'Edit automation'
            : mode === 'simple' ? 'New simple scheduler' : 'New automation'
        }
        className="w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        {/* Header */}
        <div
          className="px-5 py-4 border-b flex items-start justify-between gap-4 shrink-0"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
        >
          <div className="space-y-2 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
              >
                <CalendarClock size={14} />
              </span>
              <h3 className="text-sm font-semibold tracking-tight">
                {editing
                  ? mode === 'simple' ? 'Edit Simple Scheduler' : 'Edit Automation'
                  : mode === 'simple' ? 'New Simple Scheduler' : 'New Automation'}
              </h3>
              <div
                className="inline-flex rounded-lg border p-0.5"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <button
                  type="button"
                  onClick={() => switchMode('simple')}
                  className="h-6 px-2.5 rounded-md text-[11px] font-medium transition-colors"
                  style={mode === 'simple'
                    ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }
                    : { background: 'transparent', color: 'var(--text-muted)' }}
                >
                  Simple scheduler
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('advanced')}
                  className="h-6 px-2.5 rounded-md text-[11px] font-medium transition-colors"
                  style={mode === 'advanced'
                    ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }
                    : { background: 'transparent', color: 'var(--text-muted)' }}
                >
                  Advanced
                </button>
              </div>
            </div>
            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {mode === 'simple'
                ? 'Automatically send a prompt into a thread on your chosen schedule so the assistant replies for you.'
                : 'Full control over triggers and actions: events, Workflows, shell commands, and sandboxed JavaScript.'}
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] shrink-0"
            style={{ color: 'var(--text-muted)' }}
            title="Close"
            aria-label="Close modal"
          >
            <X size={15} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="px-5 py-4 overflow-y-auto space-y-4 flex-1 min-h-0">
          <div>
            <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
              Name
            </label>
            <input
              autoFocus
              className={inputCls}
              style={inputStyle}
              placeholder="e.g. Morning summary"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          {/* Schedule Section */}
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                <Clock size={12} /> {mode === 'simple' ? 'Schedule' : 'Trigger & Schedule'}
              </div>
              <span
                className="text-[10.5px] px-2 py-0.5 rounded-md border font-mono truncate max-w-[65%]"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}
                title={scheduleSummary}
              >
                {scheduleSummary}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                  {mode === 'simple' ? 'Repeat type' : 'Trigger type'}
                </label>
                <Combobox
                  className="w-full"
                  value={trigType}
                  options={mode === 'simple' ? SIMPLE_TRIGGER_OPTIONS : TRIGGER_OPTIONS}
                  onChange={(v) => setTrigType(v as TriggerType)}
                  size="md"
                  ariaLabel={mode === 'simple' ? 'Schedule type' : 'Trigger type'}
                />
              </div>
              <div>
                <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                  Timezone
                </label>
                <Combobox
                  className="w-full"
                  value={tz}
                  options={timezoneOptions}
                  onChange={setTz}
                  searchable
                  searchPlaceholder="Search city or UTC offset…"
                  size="md"
                  disabled={trigType === 'event'}
                  ariaLabel="Timezone"
                />
              </div>
            </div>

            {trigType === 'cron' && (
              <div className="space-y-3 pt-1 border-t" style={{ borderColor: 'var(--border-muted)' }}>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'daily', label: 'Every day' },
                      { id: 'weekdays', label: 'Weekdays' },
                      { id: 'weekly', label: 'Weekly' },
                      { id: 'hourly', label: 'Hourly' },
                      { id: 'custom', label: 'Custom cron' },
                    ] as { id: CronPreset; label: string }[]
                  ).map((p) => {
                    const active = cronPreset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => selectCronPreset(p.id)}
                        className="h-7 px-2.5 rounded-lg border text-[11px] font-medium transition-colors"
                        style={
                          active
                            ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', borderColor: 'transparent' }
                            : { background: 'var(--bg)', color: 'var(--text-muted)', borderColor: 'var(--border)' }
                        }
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>

                {cronPreset === 'weekly' && (
                  <div>
                    <span className={labelCls} style={{ color: 'var(--text-muted)' }}>
                      Days of week
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {WEEKDAYS.map((d) => {
                        const active = cronDays.includes(d.cron);
                        return (
                          <button
                            key={d.cron}
                            type="button"
                            onClick={() => toggleWeekday(d.cron)}
                            title={d.label}
                            className="h-7 min-w-[42px] px-2 rounded-lg border text-[11px] font-medium transition-colors"
                            style={
                              active
                                ? { background: 'var(--bg-active)', color: 'var(--text)', borderColor: 'var(--accent)' }
                                : { background: 'var(--bg)', color: 'var(--text-muted)', borderColor: 'var(--border)' }
                            }
                          >
                            {d.short}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {(cronPreset === 'daily' || cronPreset === 'weekdays' || cronPreset === 'weekly') && (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-36">
                      <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                        Time of day
                      </label>
                      <input
                        type="time"
                        className={`${inputCls} font-mono`}
                        style={inputStyle}
                        value={cronTime}
                        onChange={(e) => setCronTime(e.target.value || '09:00')}
                      />
                    </div>
                    <div className="text-[11px] pb-1.5 font-mono" style={{ color: 'var(--text-dim)' }}>
                      cron: {effectiveCron}
                    </div>
                  </div>
                )}

                {cronPreset === 'hourly' && (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-36">
                      <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                        At minute (0-59)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={59}
                        className={`${inputCls} font-mono`}
                        style={inputStyle}
                        value={cronHourlyMin}
                        onChange={(e) => setCronHourlyMin(Math.max(0, Math.min(59, Number(e.target.value) || 0)))}
                      />
                    </div>
                    <div className="flex items-center gap-1 pb-0.5">
                      {[0, 15, 30, 45].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setCronHourlyMin(m)}
                          className="h-7 px-2 rounded-md border text-[11px] font-mono hover:bg-[var(--bg-hover)]"
                          style={{
                            borderColor: cronHourlyMin === m ? 'var(--accent)' : 'var(--border)',
                            background: cronHourlyMin === m ? 'var(--bg-active)' : 'var(--bg)',
                          }}
                        >
                          :{pad2(m)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {cronPreset === 'custom' && (
                  <div>
                    <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                      Cron expression (5 fields)
                    </label>
                    <input
                      className={`${inputCls} font-mono`}
                      style={inputStyle}
                      placeholder="0 9 * * 1-5"
                      value={cronValue}
                      onChange={(e) => setCronValue(e.target.value)}
                    />
                    <div className="mt-1 text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                      minute · hour · day-of-month · month · day-of-week
                    </div>
                  </div>
                )}
              </div>
            )}

            {trigType === 'every' && (
              <div className="space-y-2.5 pt-1 border-t" style={{ borderColor: 'var(--border-muted)' }}>
                <div className="grid grid-cols-2 gap-3 max-w-xs">
                  <div>
                    <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                      Every
                    </label>
                    <input
                      type="number"
                      min={1}
                      className={`${inputCls} font-mono`}
                      style={inputStyle}
                      value={intervalAmount}
                      onChange={(e) => setIntervalAmount(Math.max(1, Number(e.target.value) || 1))}
                    />
                  </div>
                  <div>
                    <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                      Unit
                    </label>
                    <Combobox
                      className="w-full"
                      value={intervalUnit}
                      options={INTERVAL_UNIT_OPTIONS}
                      onChange={(v) => setIntervalUnit(v as IntervalUnit)}
                      size="md"
                      ariaLabel="Interval unit"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_INTERVALS.map((q) => {
                    const active = intervalAmount === q.amount && intervalUnit === q.unit;
                    return (
                      <button
                        key={q.label}
                        type="button"
                        onClick={() => {
                          setIntervalAmount(q.amount);
                          setIntervalUnit(q.unit);
                        }}
                        className="h-6 px-2 rounded-md border text-[10.5px] transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          borderColor: active ? 'var(--accent)' : 'var(--border)',
                          background: active ? 'var(--bg-active)' : 'var(--bg)',
                          color: active ? 'var(--text)' : 'var(--text-muted)',
                        }}
                      >
                        {q.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {trigType === 'at' && (
              <div className="space-y-2.5 pt-1 border-t" style={{ borderColor: 'var(--border-muted)' }}>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAtMode('relative')}
                    className="h-7 px-2.5 rounded-lg border text-[11px] font-medium"
                    style={
                      atMode === 'relative'
                        ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', borderColor: 'transparent' }
                        : { background: 'var(--bg)', color: 'var(--text-muted)', borderColor: 'var(--border)' }
                    }
                  >
                    After a delay
                  </button>
                  <button
                    type="button"
                    onClick={() => setAtMode('datetime')}
                    className="h-7 px-2.5 rounded-lg border text-[11px] font-medium"
                    style={
                      atMode === 'datetime'
                        ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', borderColor: 'transparent' }
                        : { background: 'var(--bg)', color: 'var(--text-muted)', borderColor: 'var(--border)' }
                    }
                  >
                    Specific date &amp; time
                  </button>
                </div>
                {atMode === 'relative' ? (
                  <div className="grid grid-cols-2 gap-3 max-w-xs">
                    <div>
                      <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                        Run in
                      </label>
                      <input
                        type="number"
                        min={1}
                        className={`${inputCls} font-mono`}
                        style={inputStyle}
                        value={atRelAmount}
                        onChange={(e) => setAtRelAmount(Math.max(1, Number(e.target.value) || 1))}
                      />
                    </div>
                    <div>
                      <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                        Unit
                      </label>
                      <Combobox
                        className="w-full"
                        value={atRelUnit}
                        options={INTERVAL_UNIT_OPTIONS}
                        onChange={(v) => setAtRelUnit(v as IntervalUnit)}
                        size="md"
                        ariaLabel="Delay unit"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="max-w-xs">
                    <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                      Date &amp; time ({tz})
                    </label>
                    <input
                      type="datetime-local"
                      className={`${inputCls} font-mono`}
                      style={inputStyle}
                      value={atDateTime}
                      onChange={(e) => setAtDateTime(e.target.value)}
                    />
                  </div>
                )}
                <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                  Fires once, then automatically marks itself as done.
                </div>
              </div>
            )}

            {mode === 'advanced' && trigType === 'event' && (
              <div className="space-y-2 pt-1 border-t" style={{ borderColor: 'var(--border-muted)' }}>
                <div>
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Event pattern
                  </label>
                  <input
                    className={`${inputCls} font-mono`}
                    style={inputStyle}
                    placeholder="workflow.completed, workflow.*, or *"
                    value={eventValue}
                    onChange={(e) => setEventValue(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {EVENT_SUGGESTIONS.map((ev) => (
                    <button
                      key={ev}
                      type="button"
                      onClick={() => setEventValue(ev)}
                      className="h-6 px-2 rounded-md border text-[10.5px] font-mono hover:bg-[var(--bg-hover)]"
                      style={{
                        borderColor: eventValue === ev ? 'var(--accent)' : 'var(--border)',
                        background: eventValue === ev ? 'var(--bg-active)' : 'var(--bg)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      {ev}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Action / Message Section */}
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <div className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
              <MessageSquare size={12} /> {mode === 'simple' ? 'Destination & Prompt' : 'Action'}
            </div>

            {mode === 'advanced' && (
              <div>
                <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                  Action type
                </label>
                <Combobox
                  className="w-full"
                  value={actType}
                  options={ACTION_OPTIONS}
                  onChange={(v) => setActType(v as ActionType)}
                  size="md"
                  ariaLabel="Action type"
                />
              </div>
            )}

            {(mode === 'simple' || actType === 'prompt') && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                      Target thread
                    </label>
                    <Combobox
                      className="w-full"
                      value={threadId}
                      options={threadOptions}
                      onChange={setThreadId}
                      placeholder={threadOptions.length ? 'Select a thread…' : 'No AI/team threads yet'}
                      searchable
                      searchPlaceholder="Search threads…"
                      size="md"
                      ariaLabel="Target thread"
                    />
                  </div>
                  <div>
                    <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                      Assistant (optional)
                    </label>
                    <Combobox
                      className="w-full"
                      value={assistantCode}
                      options={assistantOptions}
                      onChange={setAssistantCode}
                      placeholder="Thread default assistant"
                      searchable
                      searchPlaceholder="Search assistants…"
                      size="md"
                      ariaLabel="Assistant"
                    />
                  </div>
                </div>

                <div>
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Prompt message
                  </label>
                  <textarea
                    className={`${textareaCls} ${mode === 'advanced' ? 'font-mono' : ''}`}
                    style={inputStyle}
                    rows={4}
                    placeholder={
                      mode === 'simple'
                        ? "e.g. Summarize today's priorities and open tasks."
                        : "Summarize today's priorities. Supports {{input.x}}, {{event}}, {{payload}} and {{state}}."
                    }
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                  />
                </div>

                <div className="max-w-xs">
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Send as
                  </label>
                  <Combobox
                    className="w-full"
                    value={senderName}
                    options={senderOptions}
                    onChange={setSenderName}
                    placeholder="User (default)"
                    searchable
                    searchPlaceholder="Search workspace users…"
                    size="md"
                    ariaLabel="Sender"
                  />
                  <div className="mt-1 text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                    Sender shown in the thread when this prompt fires.
                  </div>
                </div>
              </div>
            )}

            {mode === 'advanced' && actType === 'workflow' && (
              <div className="space-y-3">
                <div>
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Workflow
                  </label>
                  <Combobox
                    className="w-full"
                    value={workflowId}
                    options={workflowOptions}
                    onChange={setWorkflowId}
                    placeholder={workflowOptions.length ? 'Select a workflow…' : 'Create a workflow first'}
                    searchable
                    searchPlaceholder="Search workflows…"
                    size="md"
                    ariaLabel="Workflow"
                  />
                </div>
                <div>
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Input JSON (optional)
                  </label>
                  <textarea
                    className={`${textareaCls} font-mono`}
                    style={inputStyle}
                    rows={4}
                    placeholder='{"source": "automation"}'
                    value={workflowInput}
                    onChange={(e) => setWorkflowInput(e.target.value)}
                  />
                </div>
              </div>
            )}

            {mode === 'advanced' && actType === 'shell' && (
              <div className="space-y-3">
                <div>
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Command
                  </label>
                  <textarea
                    className={`${textareaCls} font-mono`}
                    style={inputStyle}
                    rows={4}
                    placeholder="git status --short"
                    value={shellCommand}
                    onChange={(e) => setShellCommand(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Working directory (optional)
                  </label>
                  <input
                    className={`${inputCls} font-mono`}
                    style={inputStyle}
                    placeholder="Default: app working directory"
                    value={shellCwd}
                    onChange={(e) => setShellCwd(e.target.value)}
                  />
                </div>
              </div>
            )}

            {mode === 'advanced' && actType === 'code' && (
              <div>
                <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                  JavaScript body (async) - use state, input, console.log, fetch; return a value to set output
                </label>
                <textarea
                  className={`${textareaCls} font-mono`}
                  style={inputStyle}
                  rows={8}
                  placeholder={'const count = (state.count || 0) + 1;\nstate.count = count;\nreturn { count, at: new Date().toISOString() };'}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </div>
            )}
          </div>

          {mode === 'advanced' && (
            <div
              className="rounded-xl border p-3.5 space-y-3"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Limits (optional)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Expires at
                  </label>
                  <input
                    className={inputCls}
                    style={inputStyle}
                    placeholder="in 2 hours or 2026-12-31 18:00"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls} style={{ color: 'var(--text-muted)' }}>
                    Timeout (seconds)
                  </label>
                  <input
                    className={inputCls}
                    style={inputStyle}
                    type="number"
                    min={5}
                    placeholder="Default 300"
                    value={timeoutSecs}
                    onChange={(e) => setTimeoutSecs(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div
          className="px-5 py-3 border-t flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
        >
          <div className="text-[11px] truncate" style={{ color: 'var(--text-dim)' }}>
            {scheduleSummary}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={closeModal}
              disabled={saving}
              className="h-8 px-3.5 rounded-lg border text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
              style={{ borderColor: 'var(--border)' }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="h-8 px-4 rounded-lg text-xs font-medium disabled:opacity-40"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              {saving
                ? 'Saving...'
                : editing
                  ? 'Save Changes'
                  : mode === 'simple' ? 'Create Scheduler' : 'Create Automation'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function AutomationsPanel({
  automations, workflows, assistants: propAssistants, users: propUsers,
  activeThreadId, onRefresh, onNotice,
}: AutomationsPanelProps) {
  const [threads, setThreads] = useState<ThreadDto[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AutomationDto | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<AutomationDto | null>(null);
  const [historyOpen, setHistoryOpen] = useState<Record<string, boolean>>({});
  const [runsByAuto, setRunsByAuto] = useState<Record<string, AutomationRunDto[]>>({});
  const [runsBusy, setRunsBusy] = useState<string | null>(null);

  useEffect(() => {
    vcoreApi.listThreads().then(setThreads).catch(() => setThreads([]));
  }, []);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(a: AutomationDto) {
    setEditing(a);
    setModalOpen(true);
  }

  async function runNow(a: AutomationDto) {
    setBusyId(a.id);
    try {
      await vcoreApi.runAutomation(a.id);
      onNotice(`Started "${a.name}"`);
      window.setTimeout(() => {
        void onRefresh();
        if (historyOpen[a.id]) void loadRuns(a.id);
      }, 1500);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to start automation');
    } finally {
      setBusyId(null);
    }
  }

  async function togglePause(a: AutomationDto) {
    setBusyId(a.id);
    try {
      if (a.status === 'active') {
        await vcoreApi.pauseAutomation(a.id);
        onNotice(`Paused "${a.name}"`);
      } else {
        await vcoreApi.resumeAutomation(a.id);
        onNotice(`Resumed "${a.name}"`);
      }
      window.dispatchEvent(new Event('vcore-automations-changed'));
      await onRefresh();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to update automation');
    } finally {
      setBusyId(null);
    }
  }

  async function loadRuns(id: string) {
    setRunsBusy(id);
    try {
      const runs = await vcoreApi.listAutomationRuns(id);
      setRunsByAuto((prev) => ({ ...prev, [id]: runs }));
    } catch {
      onNotice('Failed to load automation runs');
    } finally {
      setRunsBusy(null);
    }
  }

  function toggleHistory(a: AutomationDto) {
    const next = !historyOpen[a.id];
    setHistoryOpen((prev) => ({ ...prev, [a.id]: next }));
    if (next) void loadRuns(a.id);
  }

  async function removeAutomation(a: AutomationDto) {
    try {
      await vcoreApi.deleteAutomation(a.id);
      onNotice(`Deleted "${a.name}"`);
      window.dispatchEvent(new Event('vcore-automations-changed'));
      await onRefresh();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to delete automation');
    } finally {
      setConfirm(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Use a <span className="font-medium" style={{ color: 'var(--text)' }}>Simple scheduler</span> to nudge a thread
          with a prompt on a schedule, or switch to Advanced for events, Workflows, shell commands, and JavaScript.
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="h-8 px-3 rounded-lg font-medium text-xs flex items-center gap-1.5 shrink-0"
          style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
        >
          <Plus size={13} /> New Automation
        </button>
      </div>

      <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
        {automations.length === 0 ? (
          <div className="p-8 text-center text-xs space-y-2" style={{ color: 'var(--text-muted)' }}>
            <Zap size={20} className="mx-auto opacity-60" />
            <div>No automations yet. Create a simple scheduler to send a prompt into a thread on a schedule.</div>
          </div>
        ) : (
          automations.map((a) => {
            const isWorkflowSchedule = a.id.startsWith('aut_wf_');
            const simple = isSimpleAutomation(a);
            const actionObj = a.action as Record<string, unknown>;
            const promptText = actionType(a) === 'prompt' ? String(actionObj.prompt || '').trim() : '';
            const sender = String(actionObj.senderName || 'User');
            const expanded = !!historyOpen[a.id];
            const runs = runsByAuto[a.id] || [];
            return (
              <div key={a.id}>
                <div className="p-3.5 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-sm truncate">{a.name}</span>
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-medium capitalize"
                        style={statusStyle(a.status)}
                      >
                        {a.status}
                      </span>
                      {isWorkflowSchedule && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] inline-flex items-center gap-1"
                          style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                        >
                          <WorkflowIcon size={10} /> Workflow schedule
                        </span>
                      )}
                      {simple && !isWorkflowSchedule && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px]"
                          style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                        >
                          Simple scheduler
                        </span>
                      )}
                      {a.lastOutcome && (
                        <span className="text-[10px] font-mono" style={{ color: outcomeColor(a.lastOutcome) }}>
                          last: {a.lastOutcome}
                        </span>
                      )}
                    </div>
                    {simple ? (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Clock size={11} /> {friendlySchedule(a)}
                        </span>
                        <span className="font-mono">→</span>
                        <span className="inline-flex items-center gap-1 font-medium" style={{ color: 'var(--text)' }}>
                          <MessageSquare size={11} /> {threadLabelFor(a, threads)}
                        </span>
                        {sender && sender !== 'User' && (
                          <span className="text-[10px]">as {sender}</span>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Clock size={11} /> {friendlySchedule(a) || describeTrigger(a)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          {actionType(a) === 'workflow' ? <WorkflowIcon size={11} />
                            : actionType(a) === 'shell' ? <Terminal size={11} />
                            : actionType(a) === 'code' ? <Code2 size={11} />
                            : <MessageSquare size={11} />}
                          {describeAction(a, workflows)}
                        </span>
                      </div>
                    )}
                    {promptText && (
                      <div className="text-xs line-clamp-2 break-words" style={{ color: 'var(--text-muted)' }}>
                        {promptText.slice(0, 260)}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                      <span>next: {a.status === 'active' ? fmtTime(a.nextDueAt) : '-'}</span>
                      <span>last run: {fmtTime(a.lastRunAt)}</span>
                      <span>runs: {a.runCount}</span>
                      {a.expiresAt && <span>expires: {fmtTime(a.expiresAt)}</span>}
                    </div>
                    {a.lastError && (
                      <div className="text-[11px] font-mono break-words" style={{ color: 'var(--error, #f53f3f)' }}>
                        {a.lastError.slice(0, 240)}
                      </div>
                    )}
                    {a.lastOutput && !a.lastError && (
                      <div className="text-[11px] font-mono break-words line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                        {a.lastOutput.slice(0, 200)}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      onClick={() => void runNow(a)}
                      className="h-7 px-2 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-40"
                      style={{ borderColor: 'var(--border)' }}
                      title="Run now"
                    >
                      <Play size={11} /> Run
                    </button>
                    {(a.status === 'active' || a.status === 'paused') && (
                      <button
                        type="button"
                        disabled={busyId === a.id}
                        onClick={() => void togglePause(a)}
                        className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-40"
                        style={{ borderColor: 'var(--border)' }}
                        title={a.status === 'active' ? 'Pause' : 'Resume'}
                      >
                        {a.status === 'active' ? <Pause size={12} /> : <Play size={12} />}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => toggleHistory(a)}
                      className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                      title="Run history"
                    >
                      {expanded ? <ChevronDown size={12} /> : <History size={12} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(a)}
                      className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                      title="Edit"
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirm(a)}
                      className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                      title="Delete"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                {expanded && (
                  <div className="px-3.5 pb-3.5">
                    <div className="rounded-lg border p-2.5 space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                      <div className="flex items-center justify-between">
                        <div className="text-[11px] font-medium inline-flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                          <History size={11} /> Recent runs
                        </div>
                        <button
                          type="button"
                          onClick={() => void loadRuns(a.id)}
                          className="h-6 px-2 rounded border text-[10px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: 'var(--border)' }}
                          disabled={runsBusy === a.id}
                        >
                          <RefreshCw size={10} className={runsBusy === a.id ? 'animate-spin' : ''} /> Refresh
                        </button>
                      </div>
                      {runs.length === 0 ? (
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {runsBusy === a.id ? 'Loading runs...' : 'No runs recorded yet.'}
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {runs.map((r) => (
                            <div key={r.id} className="text-[11px] rounded border px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono capitalize" style={{ color: outcomeColor(r.status) }}>{r.status}</span>
                                <span className="font-mono" style={{ color: 'var(--text-muted)' }}>{r.triggerKind}</span>
                                <span className="font-mono" style={{ color: 'var(--text-muted)' }}>{fmtTime(r.startedAt)}</span>
                              </div>
                              {r.error && (
                                <div className="mt-1 font-mono whitespace-pre-wrap break-words" style={{ color: 'var(--error, #f53f3f)' }}>
                                  {r.error}
                                </div>
                              )}
                              {r.output && (
                                <div className="mt-1 font-mono whitespace-pre-wrap break-words" style={{ color: 'var(--text-muted)' }}>
                                  {r.output.slice(0, 1500)}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <AutomationModal
        open={modalOpen}
        editing={editing}
        initialThreadId={activeThreadId}
        threads={threads}
        workflows={workflows}
        assistants={propAssistants}
        users={propUsers}
        onClose={() => setModalOpen(false)}
        onSaved={onRefresh}
        onNotice={onNotice}
      />

      {confirm && (
        <ConfirmDialog
          variant="danger"
          title="Delete automation?"
          message={
            <>
              Delete <span className="font-semibold text-[var(--text)]">{confirm.name}</span>? Its schedule and run history will be removed.
            </>
          }
          confirmText="Delete"
          onYes={() => removeAutomation(confirm)}
          onNo={() => setConfirm(null)}
        />
      )}

      {automations.length > 0 && (
        <div className="text-[10px] flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
          <Bot size={11} /> Event automations can be triggered with POST /api/ai-cowork/automations/events
          {' '}(body: <code className="font-mono">{'{ "event": "workflow.completed", "payload": {} }'}</code>).
        </div>
      )}
    </div>
  );
}
