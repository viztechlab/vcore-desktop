import {
  AlarmClock, BookOpen, Bot, Boxes, Brain, CheckCheck, Clock, Compass, FileDiff, Globe,
  HelpCircle, History, Lightbulb, ListChecks, MessageCircleQuestion, Mic, Network,
  Palette, PencilLine, Plus, Puzzle, Redo2, Scissors, Settings2, ShieldCheck, Smartphone,
  Square, Timer, Trash2, Undo2, Users, Wrench, Zap, type LucideIcon,
} from 'lucide-react';

const icons: Record<string, LucideIcon> = {
  goal: Timer, compact: Scissors, summarize: Scissors, schedule: Clock, browser: Globe,
  plan: ListChecks, 'grill-me': MessageCircleQuestion, teamwork: Network, learn: Lightbulb,
  automation: AlarmClock, pair: Smartphone, theme: Palette, swarm: Users, btw: HelpCircle,
  voice: Mic, new: Plus, stop: Square, clear: Trash2, mode: Settings2, model: Brain,
  assistant: Bot, skills: BookOpen, mcp: Boxes, tools: Wrench, permission: ShieldCheck,
  approve: CheckCheck, help: HelpCircle, undo: Undo2, redo: Redo2, context: History,
  diff: FileDiff, boost: Zap, agents: Compass, 'run-workflow': PencilLine,
};

export function CommandIcon({ name, size = 14 }: { name: string; size?: number }) {
  const key = name.replace(/^\//, '').toLowerCase();
  const Icon = Object.hasOwn(icons, key) ? icons[key] : Puzzle;
  return <Icon size={size} aria-hidden="true" className="shrink-0" data-command-icon={key} />;
}

export function commandGroup(key: string) {
  return key.startsWith('skill:') || key.startsWith('skillcmd:') ? 'Skills' : 'System commands';
}
