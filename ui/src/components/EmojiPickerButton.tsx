import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, Smile } from 'lucide-react';

interface EmojiGroup {
  id: string;
  label: string;
  icon: string;
  items: string[];
}

const EMOJI_GROUPS: EmojiGroup[] = [
  {
    id: 'smileys',
    label: 'Smileys',
    icon: '😀',
    items: [
      '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂',
      '🙂', '🙃', '🫠', '😉', '😊', '😇', '🥰', '😍',
      '🤩', '😘', '😗', '☺️', '😚', '😙', '🥲', '😋',
      '😛', '😜', '🤪', '😝', '🤑', '🤗', '🤭', '🫢',
      '🫣', '🤫', '🤔', '🫡', '🤐', '🤨', '😐', '😑',
      '😶', '🫥', '😏', '😒', '🙄', '😬', '🤥', '😌',
      '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕', '🤢',
      '🤮', '🤧', '🥵', '🥶', '🥴', '😵', '😵‍💫', '🤯',
      '🤠', '🥳', '🥸', '😎', '🤓', '🧐', '😕', '🫤',
      '😟', '🙁', '☹️', '😮', '😯', '😲', '😳', '🥺',
      '🥹', '😦', '😧', '😨', '😰', '😥', '😢', '😭',
      '😱', '😖', '😣', '😞', '😓', '😩', '😫', '🥱',
      '😤', '😡', '😠', '🤬', '😈', '👿', '💀', '☠️',
      '💩', '🤡', '👹', '👺', '👻', '👽', '👾', '🤖',
      '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿',
      '😾', '❤️', '🧡', '💛', '💚', '💙', '💜', '🤎',
      '🖤', '🩶', '🤍', '🩷', '🩵', '💔', '❤️‍🔥', '❤️‍🩹',
      '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝',
    ],
  },
  {
    id: 'people',
    label: 'People',
    icon: '👍',
    items: [
      '👋', '🤚', '🖐️', '✋', '🖖', '🫱', '🫲', '🫳',
      '🫴', '👌', '🤌', '🤏', '✌️', '🤞', '🫰', '🤟',
      '🤘', '🤙', '👈', '👉', '👆', '🖕', '👇', '☝️',
      '🫵', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏',
      '🙌', '🫶', '👐', '🤲', '🤝', '🙏', '✍️', '💅',
      '🤳', '💪', '🦾', '🦵', '🦶', '👂', '🦻', '👃',
      '🧠', '🫀', '🫁', '🦷', '🦴', '👀', '👁️', '👅',
      '👄', '🫦', '👶', '🧒', '👦', '👧', '🧑', '👱',
      '👨', '🧔', '👩', '🧓', '👴', '👵', '🙍', '🙎',
      '🙅', '🙆', '💁', '🙋', '🧏', '🙇', '🤦', '🤷',
      '👮', '🕵️', '💂', '🥷', '👷', '🫅', '🤴', '👸',
      '🧙', '🧚', '🧛', '🧜', '🧝', '🧞', '🧟', '🧑‍💻',
      '👨‍💻', '👩‍💻', '🧑‍🎨', '🧑‍🔬', '🧑‍🚀', '🧑‍🍳', '🧑‍🏫', '🧑‍⚕️',
      '🏃', '🚶', '💃', '🕺', '🧘', '🫂', '👥', '👤',
    ],
  },
  {
    id: 'nature',
    label: 'Nature',
    icon: '🌿',
    items: [
      '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼',
      '🐻‍❄️', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵',
      '🙈', '🙉', '🙊', '🐒', '🐔', '🐧', '🐦', '🐤',
      '🐣', '🐥', '🦆', '🦅', '🦉', '🦇', '🐺', '🐗',
      '🐴', '🦄', '🐝', '🪱', '🐛', '🦋', '🐌', '🐞',
      '🐜', '🪰', '🪲', '🪳', '🦟', '🦗', '🕷️', '🦂',
      '🐢', '🐍', '🦎', '🦖', '🦕', '🐙', '🦑', '🦐',
      '🦞', '🦀', '🐡', '🐠', '🐟', '🐬', '🐳', '🐋',
      '🦈', '🐊', '🐅', '🐆', '🦓', '🦍', '🦧', '🐘',
      '🦛', '🦏', '🐪', '🐫', '🦒', '🦘', '🦬', '🐃',
      '🌵', '🎄', '🌲', '🌳', '🌴', '🪵', '🌱', '🌿',
      '☘️', '🍀', '🎍', '🪴', '🎋', '🍃', '🍂', '🍁',
      '🍄', '🐚', '💐', '🌷', '🌹', '🥀', '🌺', '🌸',
      '🌼', '🌻', '🌞', '🌝', '🌛', '🌜', '🌚', '🌕',
      '⭐', '🌟', '💫', '✨', '☀️', '🌤️', '⛅', '🌥️',
      '☁️', '🌦️', '🌧️', '⛈️', '🌩️', '🌨️', '❄️', '☃️',
      '🌈', '☔', '⚡', '🔥', '💧', '🌊', '🌬️', '🌪️',
    ],
  },
  {
    id: 'food',
    label: 'Food',
    icon: '🍔',
    items: [
      '🍏', '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇',
      '🍓', '🫐', '🍈', '🍒', '🍑', '🥭', '🍍', '🥥',
      '🥝', '🍅', '🍆', '🥑', '🥦', '🥬', '🥒', '🌶️',
      '🫑', '🌽', '🥕', '🫒', '🧄', '🧅', '🥔', '🍠',
      '🥐', '🥯', '🍞', '🥖', '🥨', '🧀', '🥚', '🍳',
      '🧈', '🥞', '🧇', '🥓', '🥩', '🍗', '🍖', '🌭',
      '🍔', '🍟', '🍕', '🫓', '🥪', '🥙', '🧆', '🌮',
      '🌯', '🥗', '🥘', '🍝', '🍜', '🍲', '🍛', '🍣',
      '🍱', '🥟', '🍤', '🍙', '🍚', '🍘', '🍥', '🥮',
      '🍢', '🍡', '🍧', '🍨', '🍦', '🥧', '🧁', '🍰',
      '🎂', '🍮', '🍭', '🍬', '🍫', '🍿', '🍩', '🍪',
      '☕', '🍵', '🧃', '🥤', '🧋', '🍶', '🍺', '🍻',
      '🥂', '🍷', '🥃', '🍸', '🍹', '🧉', '🍾', '🧊',
    ],
  },
  {
    id: 'travel',
    label: 'Travel',
    icon: '🚀',
    items: [
      '🚗', '🚕', '🚙', '🚌', '🚎', '🏎️', '🚓', '🚑',
      '🚒', '🚐', '🛻', '🚚', '🚛', '🚜', '🏍️', '🛵',
      '🚲', '🛴', '🚨', '🚔', '🚍', '🚘', '🚖', '🚂',
      '🚃', '🚄', '🚅', '🚆', '🚇', '🚈', '🚉', '🚊',
      '✈️', '🛫', '🛬', '🛩️', '🪂', '🚁', '🚀', '🛸',
      '⛵', '🚤', '🛳️', '⛴️', '🛥️', '🚢', '⚓', '🗺️',
      '🧭', '🏔️', '⛰️', '🌋', '🗻', '🏕️', '🏖️', '🏜️',
      '🏝️', '🏞️', '🏟️', '🏛️', '🏗️', '🧱', '🏠', '🏡',
      '🏢', '🏣', '🏤', '🏥', '🏦', '🏨', '🏩', '🏪',
      '🏫', '🏬', '🏭', '🏯', '🏰', '🗼', '🗽', '⛪',
      '🕌', '🛕', '🕍', '⛩️', '🕋', '⛲', '⛺', '🌃',
      '🏙️', '🌄', '🌅', '🌆', '🌇', '🌉', '🌌', '🌍',
    ],
  },
  {
    id: 'activities',
    label: 'Activities',
    icon: '🎮',
    items: [
      '⚽', '🏀', '🏈', '⚾', '🥎', '🎾', '🏐', '🏉',
      '🥏', '🎱', '🪀', '🏓', '🏸', '🏒', '🏑', '🥍',
      '🏏', '🪃', '🥅', '⛳', '🪁', '🏹', '🎣', '🤿',
      '🥊', '🥋', '🎽', '🛹', '🛼', '🛷', '⛸️', '🎿',
      '🏆', '🥇', '🥈', '🥉', '🏅', '🎖️', '🏵️', '🎗️',
      '🎫', '🎟️', '🎪', '🎭', '🎨', '🎬', '🎤', '🎧',
      '🎼', '🎹', '🥁', '🪘', '🎷', '🎺', '🎸', '🪕',
      '🎻', '🎲', '♟️', '🎯', '🎳', '🎮', '🕹️', '🧩',
      '🎉', '🎊', '🎈', '🎂', '🎁', '🎀', '🎇', '🎆',
      '🧨', '✨', '🎄', '🎃', '🎗️', '🪄', '🔮', '🧸',
    ],
  },
  {
    id: 'objects',
    label: 'Objects',
    icon: '💻',
    items: [
      '⌚', '📱', '📲', '💻', '⌨️', '🖥️', '🖨️', '🖱️',
      '🖲️', '🕹️', '💾', '💿', '📀', '📼', '📷', '📸',
      '📹', '🎥', '📞', '☎️', '📟', '📠', '📺', '📻',
      '🎙️', '🎚️', '🎛️', '⏱️', '⏲️', '⏰', '🕰️', '⌛',
      '⏳', '📡', '🔋', '🪫', '🔌', '💡', '🔦', '🕯️',
      '🧯', '💵', '💴', '💶', '💷', '💰', '💳', '💎',
      '⚖️', '🪜', '🧰', '🪛', '🔧', '🔨', '⚒️', '🛠️',
      '⛏️', '🪚', '🔩', '⚙️', '🪤', '🧲', '🔗', '⛓️',
      '📎', '🖇️', '📏', '📐', '✂️', '📌', '📍', '✏️',
      '✒️', '🖋️', '🖊️', '🖌️', '🖍️', '📝', '📁', '📂',
      '🗂️', '📅', '📆', '🗒️', '🗓️', '📇', '📈', '📉',
      '📊', '📋', '📄', '📃', '📑', '🔖', '🏷️', '📦',
      '📫', '📬', '📧', '📨', '📩', '📤', '📥', '🔒',
      '🔓', '🔏', '🔐', '🔑', '🗝️', '🔔', '🔕', '📣',
      '📢', '🔍', '🔎', '🧪', '🧫', '🧬', '🔬', '🔭',
    ],
  },
  {
    id: 'symbols',
    label: 'Symbols',
    icon: '✅',
    items: [
      '✅', '☑️', '✔️', '❌', '❎', '➕', '➖', '➗',
      '✖️', '🟰', '♾️', '‼️', '⁉️', '❓', '❔', '❕',
      '❗', '〰️', '⚠️', '🚸', '⛔', '🚫', '🚳', '🚭',
      '🚯', '🚱', '🚷', '📵', '🔞', '☢️', '☣️', '🛑',
      '⬆️', '↗️', '➡️', '↘️', '⬇️', '↙️', '⬅️', '↖️',
      '↕️', '↔️', '↩️', '↪️', '⤴️', '⤵️', '🔃', '🔄',
      '🔙', '🔚', '🔛', '🔜', '🔝', '🔀', '🔁', '🔂',
      '▶️', '⏩', '⏭️', '⏯️', '◀️', '⏪', '⏮️', '🔼',
      '⏫', '🔽', '⏬', '⏸️', '⏹️', '⏺️', '⏏️', 'ℹ️',
      '🟢', '🟡', '🟠', '🔴', '🔵', '🟣', '🟤', '⚫',
      '⚪', '🟩', '🟨', '🟧', '🟥', '🟦', '🟪', '🟫',
      '⬛', '⬜', '💯', '💢', '💥', '💫', '💦', '💨',
      '🕳️', '💬', '👁️‍🗨️', '🗨️', '🗯️', '💭', '💤', '🔔',
      '🆕', '🆙', '🆒', '🆓', '🆗', '🆘', 'ℹ️', '©️',
      '®️', '™️', '#️⃣', '*️⃣', '0️⃣', '1️⃣', '2️⃣', '3️⃣',
    ],
  },
  {
    id: 'flags',
    label: 'Flags',
    icon: '🏳️',
    items: [
      '🇮🇩', '🇺🇸', '🇬🇧', '🇯🇵', '🇰🇷', '🇨🇳', '🇸🇬', '🇲🇾',
      '🇹🇭', '🇻🇳', '🇵🇭', '🇮🇳', '🇦🇺', '🇨🇦', '🇩🇪', '🇫🇷',
      '🇮🇹', '🇪🇸', '🇵🇹', '🇳🇱', '🇧🇪', '🇨🇭', '🇦🇹', '🇸🇪',
      '🇳🇴', '🇩🇰', '🇫🇮', '🇵🇱', '🇷🇺', '🇺🇦', '🇹🇷', '🇸🇦',
      '🇦🇪', '🇶🇦', '🇪🇬', '🇿🇦', '🇧🇷', '🇦🇷', '🇲🇽', '🇨🇱',
      '🇨🇴', '🇵🇪', '🇳🇿', '🇭🇰', '🇹🇼', '🇲🇴', '🇧🇳', '🇱🇦',
      '🏳️', '🏴', '🏁', '🚩', '🏳️‍🌈', '🏳️‍⚧️', '🏴‍☠️', '🇺🇳',
    ],
  },
];

// Clean any accidental placeholder text tokens from the list above.
const CLEAN_GROUPS: EmojiGroup[] = EMOJI_GROUPS.map((g) => ({
  id: g.id,
  label: g.label,
  icon: g.icon,
  items: Array.from(new Set(g.items.filter((s) => s.trim().length > 0 && !/^[a-z\s]+$/i.test(s)))),
}));

const EMOJI_KEYWORDS: Record<string, string> = {
  '😀': 'smile happy grin',
  '😃': 'smile happy joy',
  '😄': 'smile laugh happy',
  '😂': 'laugh cry lol haha',
  '🤣': 'rofl laugh lol haha',
  '😍': 'love heart eyes',
  '🥰': 'love blush cute',
  '😘': 'kiss love',
  '😎': 'cool sunglasses',
  '🤩': 'star excited wow',
  '🥳': 'party celebrate',
  '🤔': 'think hmm',
  '😢': 'sad cry tear',
  '😭': 'cry sob sad',
  '😡': 'angry mad',
  '🤯': 'mindblown shocked',
  '😴': 'sleep tired zzz',
  '👍': 'thumbs up ok yes good like',
  '👎': 'thumbs down bad no',
  '👋': 'wave hi hello bye',
  '🙌': 'yay celebrate hands',
  '👏': 'clap bravo applause',
  '🙏': 'pray thanks please',
  '💪': 'strong muscle power',
  '❤️': 'heart love red',
  '🔥': 'fire hot lit',
  '✨': 'sparkle magic shiny',
  '⭐': 'star favorite',
  '💯': '100 perfect',
  '🎉': 'party tada celebrate',
  '🚀': 'rocket launch ship fast',
  '🐛': 'bug error debug',
  '💻': 'laptop code dev computer',
  '🔧': 'wrench tool fix',
  '⚙️': 'gear settings config',
  '☕': 'coffee tea drink',
  '🍕': 'pizza food',
  '🍔': 'burger food',
  '✅': 'check done ok yes success',
  '❌': 'cross error no fail cancel',
  '⚠️': 'warning alert caution',
  '🚨': 'siren alert urgent',
  '⏳': 'loading wait hourglass',
  '🔍': 'search find zoom',
  '📝': 'note edit memo',
  '📁': 'folder dir',
  '🔒': 'lock private secure',
  '🔑': 'key auth password',
  '💡': 'idea light bulb tip',
  '🎯': 'target goal bullseye',
  '🇮🇩': 'indonesia id flag',
  '🇺🇸': 'usa us flag',
  '🇯🇵': 'japan jp flag',
  '🇸🇬': 'singapore sg flag',
};

export function EmojiPickerButton({
  onSelect,
  appearance = 'default',
}: {
  onSelect: (emoji: string) => void;
  appearance?: 'default' | 'ghost';
}) {
  const [open, setOpen] = useState(false);
  const [groupId, setGroupId] = useState(CLEAN_GROUPS[0].id);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<{ left: number; bottom: number }>({ left: 12, bottom: 12 });
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const updateCoords = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const panelW = Math.min(304, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelW - 8));
    const bottom = Math.max(8, window.innerHeight - rect.top + 8);
    setCoords({ left, bottom });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updateCoords();
    window.addEventListener('resize', updateCoords);
    window.addEventListener('scroll', updateCoords, true);
    return () => {
      window.removeEventListener('resize', updateCoords);
      window.removeEventListener('scroll', updateCoords, true);
    };
  }, [open, updateCoords]);

  useEffect(() => {
    if (!open) return;
    window.requestAnimationFrame(() => searchRef.current?.focus());
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const activeGroup = CLEAN_GROUPS.find((g) => g.id === groupId) ?? CLEAN_GROUPS[0];
  const q = query.trim().toLowerCase();

  const displayedGroups = useMemo(() => {
    if (!q) return [activeGroup];
    return CLEAN_GROUPS.map((g) => {
      const groupHit = g.label.toLowerCase().includes(q) || g.id.includes(q);
      const items = groupHit
        ? g.items
        : g.items.filter((e) => {
            if (e.includes(q)) return true;
            const kw = EMOJI_KEYWORDS[e];
            return kw ? kw.includes(q) : false;
          });
      return { ...g, items };
    }).filter((g) => g.items.length > 0);
  }, [q, activeGroup]);

  return (
    <div className="relative inline-flex">
      <button
        ref={btnRef}
        type="button"
        className={
          appearance === 'ghost'
            ? 'h-7 w-7 rounded-lg flex items-center justify-center border border-transparent hover:bg-[var(--bg-hover)] transition-colors'
            : 'h-7 w-7 rounded-full flex items-center justify-center border hover:bg-[var(--bg-hover)] transition-colors'
        }
        style={
          appearance === 'ghost'
            ? {
                background: open ? 'var(--bg-hover)' : 'transparent',
                color: open ? 'var(--text)' : 'var(--text-muted)',
              }
            : {
                borderColor: open ? 'var(--border-strong)' : 'var(--border)',
                background: open ? 'var(--bg-hover)' : 'var(--bg)',
                color: open ? 'var(--text)' : 'var(--text-muted)',
              }
        }
        onClick={() => {
          setOpen((v) => !v);
          if (open) setQuery('');
        }}
        title="Insert emoji"
        aria-label="Insert emoji"
        aria-expanded={open}
      >
        <Smile size={14} />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="fixed z-[9999] w-[304px] max-w-[calc(100vw-16px)] rounded-xl border shadow-2xl overflow-hidden"
            style={{
              left: coords.left,
              bottom: coords.bottom,
              background: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
            }}
          >
          {/* Category Tabs */}
          <div
            className="flex items-center gap-0.5 px-1.5 py-1 border-b overflow-x-auto"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            {CLEAN_GROUPS.map((g) => {
              const active = !q && g.id === activeGroup.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setGroupId(g.id);
                  }}
                  title={g.label}
                  className="h-7 w-7 shrink-0 rounded-lg flex items-center justify-center text-sm transition-colors border-0 cursor-pointer"
                  style={{
                    background: active ? 'var(--bg-elevated)' : 'transparent',
                    color: active ? 'var(--text)' : 'var(--text-muted)',
                    boxShadow: active ? 'var(--oc-elevation-button)' : 'none',
                  }}
                >
                  {g.icon}
                </button>
              );
            })}
          </div>

          {/* Search */}
          <div className="px-2 py-1.5 border-b" style={{ borderColor: 'var(--border)' }}>
            <div
              className="flex items-center gap-1.5 h-7 px-2 rounded-lg border"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            >
              <Search size={12} style={{ color: 'var(--text-dim)' }} className="shrink-0" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search category or emoji…"
                className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[11.5px]"
                style={{ color: 'var(--text)' }}
              />
            </div>
          </div>

          {/* Emoji Grid */}
          <div className="p-2 max-h-[240px] overflow-y-auto space-y-2.5">
            {displayedGroups.length === 0 ? (
              <div className="py-6 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                No matching emojis.
              </div>
            ) : (
              displayedGroups.map((g) => (
                <div key={g.id}>
                  <div
                    className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-dim)' }}
                  >
                    {g.label} ({g.items.length})
                  </div>
                  <div className="grid grid-cols-8 gap-0.5">
                    {g.items.map((emoji) => (
                      <button
                        key={`${g.id}-${emoji}`}
                        type="button"
                        onClick={() => {
                          onSelect(emoji);
                          setQuery('');
                          setOpen(false);
                        }}
                        className="h-8 w-8 rounded-md flex items-center justify-center text-[18px] leading-none border-0 bg-transparent hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                        title={EMOJI_KEYWORDS[emoji] ? `${emoji} ${EMOJI_KEYWORDS[emoji]}` : emoji}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>,
          document.body,
        )}
    </div>
  );
}
