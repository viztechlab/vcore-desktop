export function ActivityHeadline({ text, active }: { text: string; active: boolean }) {
  if (!text) return null;
  return (
    <div
      title={text}
      className={`w-fit max-w-full truncate text-[13px] font-medium leading-5 ${active ? 'vc-shimmer-text' : 'text-[var(--text)]'}`}
    >
      {text}
    </div>
  );
}
