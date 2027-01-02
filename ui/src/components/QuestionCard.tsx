import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, HelpCircle, Search, X } from 'lucide-react';

export interface QuestionOption {
  label: string;
  description?: string;
  badge?: string;
  swatch?: string;
  swatches?: string[];
  imageUrl?: string;
  disabled?: boolean;
}

export interface QuestionItem {
  question: string;
  header?: string;
  options?: QuestionOption[];
  type?: 'radio' | 'checkbox' | 'combobox' | 'menu' | string;
  multiple?: boolean;
  custom?: boolean;
}

export interface PendingQuestionPayload {
  questionId: string;
  threadId?: string;
  questions: QuestionItem[];
  askedAt?: number;
}

interface QuestionCardProps {
  pending: PendingQuestionPayload;
  onSubmit: (answers: string[][]) => void;
  onDismiss: () => void;
}

export const QuestionCard: React.FC<QuestionCardProps> = ({ pending, onSubmit, onDismiss }) => {
  const questions = useMemo(() => pending.questions ?? [], [pending.questions]);
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState<string[][]>(() => questions.map(() => []));
  const [customTexts, setCustomTexts] = useState<string[]>(() => questions.map(() => ''));
  const [customOpen, setCustomOpen] = useState<boolean[]>(() => questions.map(() => false));
  const [submitting, setSubmitting] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [searchQueries, setSearchQueries] = useState<string[]>(() => questions.map(() => ''));
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  if (questions.length === 0) return null;

  const safeStep = Math.min(step, questions.length - 1);
  const current = questions[safeStep];
  const isMultiple = current.multiple === true || current.type === 'checkbox';
  const isCombobox = current.type === 'combobox';
  const isMenu = current.type === 'menu';
  const allowCustom = current.custom !== false;
  const options = current.options ?? [];
  const curSearch = searchQueries[safeStep] ?? '';
  const visibleOptions = isCombobox && curSearch.trim()
    ? options.filter((opt) => {
        const needle = curSearch.trim().toLowerCase();
        return (
          opt.label.toLowerCase().includes(needle) ||
          (opt.description ?? '').toLowerCase().includes(needle) ||
          (opt.badge ?? '').toLowerCase().includes(needle)
        );
      })
    : options;

  const curSelected = selected[safeStep] ?? [];
  const curCustom = customTexts[safeStep] ?? '';
  const curCustomOpen = customOpen[safeStep] ?? false;

  const getStepAnswers = (idx: number): string[] => {
    const picked = [...(selected[idx] ?? [])];
    const custom = (customTexts[idx] ?? '').trim();
    if (custom) {
      if (questions[idx]?.multiple || questions[idx]?.type === 'checkbox') {
        if (!picked.includes(custom)) picked.push(custom);
      } else {
        return [custom];
      }
    }
    return picked;
  };

  const hasAnswer = (idx: number) => getStepAnswers(idx).length > 0;
  const allAnswered = questions.every((_, i) => hasAnswer(i));
  const isLast = safeStep === questions.length - 1;

  const isInstantSingleChoice = questions.length === 1 && !isMultiple && !allowCustom;

  const toggleOption = (label: string) => {
    if (isInstantSingleChoice) {
      if (submitting) return;
      setSubmitting(true);
      onSubmit([[label]]);
      return;
    }
    setSelected((prev) => {
      const next = prev.map((arr) => [...arr]);
      const cur = next[safeStep] ?? [];
      if (isMultiple) {
        if (cur.includes(label)) {
          next[safeStep] = cur.filter((x) => x !== label);
        } else {
          next[safeStep] = [...cur, label];
        }
      } else {
        next[safeStep] = [label];
        // Choosing a preset option clears custom input for single-select
        setCustomTexts((ct) => {
          const copy = [...ct];
          copy[safeStep] = '';
          return copy;
        });
        setCustomOpen((co) => {
          const copy = [...co];
          copy[safeStep] = false;
          return copy;
        });
      }
      return next;
    });
  };

  const handleCustomChange = (val: string) => {
    setCustomTexts((prev) => {
      const copy = [...prev];
      copy[safeStep] = val;
      return copy;
    });
    if (!isMultiple && val.trim()) {
      setSelected((prev) => {
        const copy = prev.map((a) => [...a]);
        copy[safeStep] = [];
        return copy;
      });
    }
  };

  const handleSubmit = () => {
    if (submitting) return;
    setSubmitting(true);
    const answers = questions.map((_, i) => getStepAnswers(i));
    onSubmit(answers);
  };

  return (
    <div
      className="rounded-xl border text-xs overflow-hidden shadow-lg"
      style={{
        background: 'var(--bg-elevated, var(--bg-panel))',
        borderColor: 'color-mix(in srgb, var(--warning, #f59e0b) 40%, var(--border-strong))',
      }}
    >
      {/* Header */}
      <div
        className={`px-3.5 py-2.5 flex items-center justify-between gap-2 ${collapsed ? '' : 'border-b'}`}
        style={{
          borderColor: 'var(--border)',
          background: 'color-mix(in srgb, #facc15 10%, transparent)',
        }}
      >
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left bg-transparent border-0 p-0 cursor-pointer"
          title={collapsed ? 'Expand question' : 'Minimize question'}
        >
          <HelpCircle className="w-3.5 h-3.5 shrink-0" style={{ color: '#facc15' }} />
          <span className="font-semibold truncate" style={{ color: 'var(--fg)' }}>
            {current.header || 'Question'}
          </span>
          {questions.length > 1 && (
            <span
              className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
              style={{ background: 'var(--bg-hover)', color: 'var(--fg-muted)' }}
            >
              {safeStep + 1} / {questions.length}
            </span>
          )}
          {collapsed && (
            <span className="truncate text-[11px] opacity-75" style={{ color: 'var(--fg-muted)' }}>
              - {current.question}
            </span>
          )}
        </button>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? 'Expand question' : 'Minimize question'}
            className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--fg-muted)' }}
          >
            {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            title="Dismiss question"
            className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--fg-muted)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {!collapsed && (
      <>
      {/* Multi-question tabs */}
      {questions.length > 1 && (
        <div className="px-3 pt-2 flex flex-wrap gap-1.5 border-b pb-2" style={{ borderColor: 'var(--border)' }}>
          {questions.map((q, idx) => {
            const active = idx === safeStep;
            const answered = hasAnswer(idx);
            return (
              <button
                key={`${q.header ?? ''}:${q.question}`}
                type="button"
                onClick={() => setStep(idx)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors"
                style={{
                  borderColor: active ? 'var(--brand-border)' : 'var(--border)',
                  background: active ? 'var(--brand-soft)' : 'transparent',
                  color: active ? 'var(--brand-text)' : answered ? 'var(--success, #22c55e)' : 'var(--fg-muted)',
                }}
              >
                {answered && <Check className="w-3 h-3" />}
                <span>{q.header || `Q${idx + 1}`}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Body */}
      <div className="p-3.5 space-y-2.5">
        <div className="text-[13px] font-medium leading-relaxed" style={{ color: 'var(--fg)' }}>
          {current.question}
          {isMultiple && (
            <span className="ml-1.5 text-[10px] font-normal" style={{ color: 'var(--fg-muted)' }}>
              (Select one or more)
            </span>
          )}
        </div>

        {isCombobox && options.length > 0 && (
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--fg-muted)' }}
            />
            <input
              type="text"
              value={curSearch}
              onChange={(e) => {
                const val = e.target.value;
                setSearchQueries((prev) => {
                  const copy = [...prev];
                  copy[safeStep] = val;
                  return copy;
                });
              }}
              placeholder="Search options..."
              className="w-full pl-8 pr-7 py-1.5 rounded-lg border text-[12px] outline-none"
              style={{
                background: 'var(--input-bg)',
                borderColor: 'var(--input-border)',
                color: 'var(--fg)',
              }}
            />
            {curSearch && (
              <button
                type="button"
                onClick={() =>
                  setSearchQueries((prev) => {
                    const copy = [...prev];
                    copy[safeStep] = '';
                    return copy;
                  })
                }
                title="Clear search"
                className="p-0.5 rounded absolute right-2 top-1/2 -translate-y-1/2 hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--fg-muted)' }}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        <div className={isMenu ? 'rounded-lg border overflow-hidden divide-y' : 'space-y-1.5'} style={isMenu ? { borderColor: 'var(--border)' } : undefined}>
          {visibleOptions.length === 0 && isCombobox && curSearch.trim() ? (
            <div className="px-3 py-2 text-[11.5px] italic" style={{ color: 'var(--fg-muted)' }}>
              No matching options for "{curSearch.trim()}".
            </div>
          ) : null}
          {visibleOptions.map((opt) => {
            const active = curSelected.includes(opt.label);
            const imgKey = `${safeStep}:${opt.label}:${opt.imageUrl ?? ''}`;
            const showImg = Boolean(opt.imageUrl) && !failedImages[imgKey];
            const swatchList =
              opt.swatches && opt.swatches.length > 0
                ? Array.from(new Set(opt.swatches)).slice(0, 6)
                : opt.swatch
                  ? [opt.swatch]
                  : [];
            return (
              <button
                key={opt.label}
                type="button"
                disabled={opt.disabled}
                onClick={() => toggleOption(opt.label)}
                className={
                  isMenu
                    ? 'w-full text-left px-3 py-1.5 transition-colors flex items-center gap-2.5 disabled:opacity-45 hover:bg-[var(--bg-hover)]'
                    : 'w-full text-left px-3 py-2 rounded-lg border transition-colors flex items-start gap-2.5 disabled:opacity-45'
                }
                style={
                  isMenu
                    ? {
                        borderColor: 'var(--border)',
                        background: active ? 'var(--brand-soft)' : 'transparent',
                      }
                    : {
                        borderColor: active ? 'var(--brand-border)' : 'var(--border)',
                        background: active
                          ? 'var(--brand-soft)'
                          : 'var(--bg-subtle, transparent)',
                      }
                }
              >
                {!isMenu && (
                  <span
                    className={`mt-0.5 shrink-0 w-3.5 h-3.5 flex items-center justify-center border ${
                      isMultiple ? 'rounded-[4px]' : 'rounded-full'
                    }`}
                    style={{
                      borderColor: active ? 'var(--brand)' : 'var(--border-strong)',
                      background: active ? 'var(--brand)' : 'transparent',
                    }}
                  >
                    {active && (
                      isMultiple ? (
                        <Check className="w-2.5 h-2.5 text-white" strokeWidth={3} />
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-white" />
                      )
                    )}
                  </span>
                )}
                {showImg && opt.imageUrl && (
                  <img
                    src={opt.imageUrl}
                    alt={opt.label}
                    onError={() => setFailedImages((prev) => ({ ...prev, [imgKey]: true }))}
                    className="w-9 h-9 rounded-md object-cover border shrink-0"
                    style={{ borderColor: 'var(--border)' }}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {swatchList.length > 0 && (
                      <span className="inline-flex items-center gap-0.5 shrink-0" aria-hidden="true">
                        {swatchList.map((hex) => (
                          <span
                            key={hex}
                            title={hex}
                            className="w-3 h-3 rounded-full border"
                            style={{
                              backgroundColor: hex,
                              borderColor: 'color-mix(in srgb, var(--fg) 25%, transparent)',
                            }}
                          />
                        ))}
                      </span>
                    )}
                    <span className="font-medium text-[12px]" style={{ color: 'var(--fg)' }}>
                      {opt.label}
                    </span>
                    {opt.badge && (
                      <span
                        className="px-1.5 py-0.2 rounded text-[10px] font-medium"
                        style={{ background: 'var(--bg-hover)', color: 'var(--fg-muted)' }}
                      >
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  {opt.description && (
                    <div className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--fg-muted)' }}>
                      {opt.description}
                    </div>
                  )}
                </div>
                {isMenu && active && (
                  <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--brand-text, var(--brand))' }} />
                )}
              </button>
            );
          })}
        </div>

        {allowCustom && (
            <div
              className="rounded-lg border px-3 py-2 space-y-1.5"
              style={{
                borderColor: curCustom.trim() ? 'var(--brand-border)' : 'var(--border)',
                background: curCustom.trim()
                  ? 'var(--brand-soft)'
                  : 'var(--bg-subtle, transparent)',
              }}
            >
              {!curCustomOpen && !curCustom.trim() ? (
                <button
                  type="button"
                  onClick={() =>
                    setCustomOpen((co) => {
                      const copy = [...co];
                      copy[safeStep] = true;
                      return copy;
                    })
                  }
                  className="w-full text-left text-[12px] font-medium"
                  style={{ color: 'var(--fg-muted)' }}
                >
                  Other - Type your own answer…
                </button>
              ) : (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--fg-muted)' }}>
                    Other (custom answer)
                  </div>
                  <input
                    autoFocus
                    type="text"
                    value={curCustom}
                    onChange={(e) => handleCustomChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        if (!isLast && hasAnswer(safeStep)) setStep((s) => s + 1);
                        else if (allAnswered) handleSubmit();
                      }
                    }}
                    placeholder="Type your answer…"
                    className="w-full px-2.5 py-1.5 rounded-md border text-[12px] outline-none"
                    style={{
                      background: 'var(--input-bg)',
                      borderColor: 'var(--input-border)',
                      color: 'var(--fg)',
                    }}
                  />
                </div>
              )}
            </div>
          )}
      </div>

      {/* Footer */}
      <div
        className="px-3.5 py-2.5 border-t flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-1.5">
          {questions.length > 1 && safeStep > 0 && (
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: 'var(--fg-muted)' }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Back
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            className="px-2.5 py-1 rounded-md text-[11px] font-medium hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--fg-muted)' }}
          >
            Dismiss
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {!isLast ? (
            <button
              type="button"
              disabled={!hasAnswer(safeStep)}
              onClick={() => setStep((s) => Math.min(questions.length - 1, s + 1))}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-md text-[11px] font-semibold disabled:opacity-40 transition-colors"
              style={{ background: 'var(--brand)', color: '#ffffff' }}
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!allAnswered || submitting}
              onClick={handleSubmit}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-md text-[11px] font-semibold disabled:opacity-40 transition-colors"
              style={{ background: 'var(--brand)', color: '#ffffff' }}
            >
              <Check className="w-3.5 h-3.5" />
              Submit
            </button>
          )}
        </div>
      </div>
      </>
      )}
    </div>
  );
};
