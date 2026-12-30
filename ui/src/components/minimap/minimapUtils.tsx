import type { ReactNode } from 'react';
import type { MessageDto } from '../../lib/api';

export const MAX_LINE_LEN = 92;
export const PANEL_MIN_WIDTH = 420;
export const PANEL_MAX_WIDTH = 980;
export const PANEL_WIDTH_RATIO = 0.72;
export const PANEL_MARGIN = 12;
export const PANEL_OFFSET = 8;
export const HEADER_HEIGHT = 52;
export const ITEM_ROW_ESTIMATED_HEIGHT = 80;
export const PANEL_VISIBLE_ITEM_CAP = 5;
export const PANEL_HEIGHT = 420;
export const PANEL_MIN_HEIGHT = 200;

export type TurnPreviewItem = {
  /** 1-based global turn number. */
  index: number;
  question: string;
  answer: string;
  questionRaw: string;
  answerRaw: string;
  /** User message id used to scroll the chat to this turn. */
  messageId: string;
};

export type MessageAnchorItem = {
  /** 1-based turn number. */
  index: number;
  /** Truncated user question for the preview card. */
  question: string;
  /** Truncated first AI reply of the turn; empty when the turn has no reply yet. */
  answer: string;
  messageId: string;
};

/** Preview card truncation length (Cowork anchors.ts). */
const PREVIEW_MAX_LEN = 120;

/**
 * A text turn is a user or assistant message with real content. System rows
 * (compaction notices etc.) are not part of the conversation flow.
 */
export const isTextMessage = (message: MessageDto): boolean =>
  (message.senderType === 'user' || message.senderType === 'assistant') &&
  typeof message.content === 'string' &&
  message.content.trim().length > 0;

export const normalizeText = (value: string) => value.replace(/\s+/g, ' ').trim();

export const truncate = (value: string, maxLen = MAX_LINE_LEN) => {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, maxLen - 1)}…`;
};

export const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const buildSearchSnippet = (text: string, keyword: string, maxLen = MAX_LINE_LEN) => {
  if (!keyword) return truncate(text, maxLen);
  const lowerText = text.toLowerCase();
  const lowerKeyword = keyword.toLowerCase();
  const matchIndex = lowerText.indexOf(lowerKeyword);
  if (matchIndex === -1) return truncate(text, maxLen);

  const keywordLen = lowerKeyword.length;
  const halfWindow = Math.max(8, Math.floor((maxLen - keywordLen) / 2));
  let start = Math.max(0, matchIndex - halfWindow);
  const end = Math.min(text.length, start + maxLen);
  if (end === text.length) {
    start = Math.max(0, end - maxLen);
  }

  const snippet = text.slice(start, end);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${snippet}${suffix}`;
};

/** Render a search snippet with the keyword wrapped in <strong>. */
export const renderHighlightedText = (
  text: string,
  keyword: string,
  maxLen = MAX_LINE_LEN
): ReactNode => {
  const snippet = buildSearchSnippet(text, keyword, maxLen);
  if (!keyword) return snippet;
  const escaped = escapeRegExp(keyword);
  const re = new RegExp(`(${escaped})`, 'ig');
  const parts = snippet.split(re);
  if (parts.length <= 1) return snippet;
  const lowerKeyword = keyword.toLowerCase();
  let offset = 0;
  return (
    <>
      {parts.map((part) => {
        const start = offset;
        offset += part.length;
        return part.toLowerCase() === lowerKeyword ? (
          <strong key={start} className="font-extrabold text-[var(--text)]">
            {part}
          </strong>
        ) : (
          <span key={start}>{part}</span>
        );
      })}
    </>
  );
};

export const buildIndexSearchTokens = (index: number) => {
  const arabic = String(index);
  return [arabic, `#${arabic}`];
};

export const isIndexMatch = (index: number, keyword: string) => {
  if (!keyword) return false;
  const normalized = keyword.toLowerCase();
  return buildIndexSearchTokens(index).some((token) => token.toLowerCase().includes(normalized));
};

export const getPanelWidth = (anchorWidth?: number) => {
  if (typeof window === 'undefined') return PANEL_MAX_WIDTH;
  const viewportWidth = window.innerWidth;
  const viewportCap = viewportWidth - PANEL_MARGIN * 2;
  if (viewportWidth < 768) return Math.max(240, viewportCap);
  const basis = anchorWidth && anchorWidth > 0 ? anchorWidth : viewportWidth;
  const ratioWidth = Math.floor(basis * PANEL_WIDTH_RATIO);
  const target = Math.min(PANEL_MAX_WIDTH, ratioWidth, viewportCap);
  return Math.max(Math.min(PANEL_MIN_WIDTH, viewportCap), target);
};

/**
 * Collect the user turns of a thread into searchable Q&A previews. A user
 * message starts a turn; the first finished assistant text reply fills the
 * answer. Newest turn first is NOT applied here - callers reverse for display.
 */
export const buildTurnPreview = (messages: MessageDto[]): TurnPreviewItem[] => {
  const turns: TurnPreviewItem[] = [];
  let turnIndex = 0;
  let currentTurn: TurnPreviewItem | null = null;

  for (const message of messages) {
    if (!isTextMessage(message)) continue;

    const text = normalizeText(message.content || '');
    if (!text) continue;

    if (message.senderType === 'user') {
      if (currentTurn) turns.push(currentTurn);
      turnIndex += 1;
      currentTurn = {
        index: turnIndex,
        question: truncate(text),
        answer: '',
        questionRaw: text,
        answerRaw: '',
        messageId: message.id,
      };
      continue;
    }

    if (message.senderType === 'assistant' && currentTurn && !currentTurn.answer) {
      // Only a finished reply counts as the turn's answer (a live stream is
      // still partial, so the preview would be mid-sentence).
      if (message.status === 'sent') {
        currentTurn.answer = truncate(text);
        currentTurn.answerRaw = text;
      }
      continue;
    }
  }

  if (currentTurn) turns.push(currentTurn);
  return turns;
};

/**
 * Collect the user messages of a thread into rail anchors. Each anchor carries
 * the first AI reply of its turn so the hover card can show a two-line preview.
 */
export const buildMessageAnchors = (messages: MessageDto[]): MessageAnchorItem[] => {
  const anchors: MessageAnchorItem[] = [];
  let current: MessageAnchorItem | null = null;

  for (const message of messages) {
    if (!isTextMessage(message)) continue;

    const text = normalizeText(message.content || '');
    if (!text) continue;

    if (message.senderType === 'user') {
      if (current) anchors.push(current);
      current = {
        index: anchors.length + 1,
        question: truncate(text, PREVIEW_MAX_LEN),
        answer: '',
        messageId: message.id,
      };
      continue;
    }

    if (
      message.senderType === 'assistant' &&
      current &&
      !current.answer &&
      message.status === 'sent'
    ) {
      current.answer = truncate(text, PREVIEW_MAX_LEN);
    }
  }

  if (current) anchors.push(current);
  return anchors;
};
