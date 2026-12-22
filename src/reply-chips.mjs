// Agent-to-user message reply chips: line-level marker parser, timeline
// resolver, scroll-to-highlight controller, and React block renderer.

const FENCE_OPEN_RE = /^\s*(?:(`{3,})[^`]*$|(~{3,}))/;
const REPLY_ID_ONLY_RE = /^\s*\[\[reply:\s*id=([^\s"\]]+)\s*\]\]\s*$/;
const REPLY_QUOTE_ONLY_RE = /^\s*\[\[reply:\s*"((?:\\.|[^"\\])+)"\s*\]\]\s*$/;
const REPLY_ID_AND_QUOTE_RE = /^\s*\[\[reply:\s*id=([^\s"\]]+)\s+"((?:\\.|[^"\\])+)"\s*\]\]\s*$/;
const INCOMPLETE_REPLY_RE = /^\s*\[\[reply:/;

const HIGHLIGHT_ATTR = "data-trial-reply-highlight";
export const EXCERPT_HIGHLIGHT_NAME = "t3-reply-excerpt";
const HIGHLIGHT_DURATION_MS = 2000;
const MAX_MOUNT_POLL_FRAMES = 24;

export const REPLY_CHIP_CLASS =
  "t3-reply-chip block w-full max-w-full min-w-0 overflow-hidden rounded-lg " +
  "bg-black/10 px-2.5 py-1.5 text-start text-sm text-muted-foreground! " +
  "no-underline! wrap-break-word hover:bg-black/14 dark:bg-black/35 dark:hover:bg-black/50";

const activeHighlightTimers = new WeakMap();
let activeExcerptHighlight = null;
let activeScrollPoll = null;

function unescapeQuote(raw) {
  return raw.replace(/\\(["\\])/g, "$1");
}

export function normalizeWhitespace(text) {
  if (typeof text !== "string") return "";
  return text.trim().replace(/\s+/g, " ");
}

function escapeAttrValue(value) {
  const str = String(value);
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(str);
  }
  return str.replace(/["\\]/g, "\\$&");
}

function isClosingFence(line, fence) {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fence[0]) return false;
  }
  return true;
}

/**
 * Parse a single line for a `[[reply:...]]` marker.
 * Returns `{ id, quote }` or `null` if the line is not a valid marker.
 */
export function parseReplyMarkerLine(line) {
  if (typeof line !== "string") return null;

  let match = REPLY_ID_AND_QUOTE_RE.exec(line);
  if (match) {
    const quote = unescapeQuote(match[2]).trim();
    return { id: match[1], quote: quote.length > 0 ? quote : null };
  }

  match = REPLY_ID_ONLY_RE.exec(line);
  if (match) {
    return { id: match[1], quote: null };
  }

  match = REPLY_QUOTE_ONLY_RE.exec(line);
  if (match) {
    const quote = unescapeQuote(match[1]).trim();
    if (quote.length === 0) return null;
    return { id: null, quote };
  }

  return null;
}

function trimBlockMarkdown(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end).join("\n");
}

/**
 * Split assistant markdown on line-level `[[reply:...]]` markers into ordered
 * `{ reply, markdown }` blocks.
 *
 * Markers inside fenced code blocks (``` or ~~~) are ignored. When
 * `isStreaming` is true, an incomplete trailing `[[reply:` line outside a code
 * fence is suppressed so raw partial syntax does not flash in the UI.
 */
export function parseReplyBlocks(text, { isStreaming = false } = {}) {
  if (typeof text !== "string") {
    return [{ reply: null, markdown: "" }];
  }
  if (text.length === 0) {
    return [{ reply: null, markdown: "" }];
  }

  const lines = text.split(/\r?\n/);
  const blocks = [];
  let currentReply = null;
  let currentLines = [];
  let hasMarker = false;
  let suppressedTrailing = false;
  let activeFence = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isLastLine = i === lines.length - 1;

    if (activeFence !== null) {
      currentLines.push(line);
      if (isClosingFence(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      activeFence = fenceMatch[1] ?? fenceMatch[2];
      currentLines.push(line);
      continue;
    }

    const marker = parseReplyMarkerLine(line);
    if (marker) {
      hasMarker = true;
      if (currentReply !== null || currentLines.some((item) => item.trim().length > 0)) {
        blocks.push({
          reply: currentReply,
          markdown: trimBlockMarkdown(currentLines),
        });
      }
      currentReply = marker;
      currentLines = [];
      continue;
    }

    if (isStreaming && isLastLine && INCOMPLETE_REPLY_RE.test(line)) {
      suppressedTrailing = true;
      continue;
    }

    currentLines.push(line);
  }

  if (!hasMarker && !suppressedTrailing) {
    return [{ reply: null, markdown: text }];
  }

  if (currentReply !== null || currentLines.some((item) => item.trim().length > 0)) {
    blocks.push({
      reply: currentReply,
      markdown: trimBlockMarkdown(currentLines),
    });
  }

  if (blocks.length === 0) {
    return [{ reply: null, markdown: "" }];
  }

  return blocks;
}

function extractEntryMessage(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.kind === "message" && entry.message && typeof entry.message === "object") {
    return entry.message;
  }
  if (typeof entry.role === "string" && typeof entry.id === "string") {
    return entry;
  }
  return null;
}

/**
 * Resolve a parsed `{ id, quote }` reply marker against `timelineEntries`.
 *
 * Searches only prior user messages relative to `assistantMessageId` when that
 * assistant message is present in `timelineEntries`, otherwise searches all
 * user messages. Quote matching runs newest-first using case-insensitive
 * whitespace-normalized substring matching.
 */
export function resolveReplyTarget(reply, timelineEntries, assistantMessageId = null) {
  if (!reply || typeof reply !== "object") {
    return { messageId: null, rowIndex: -1, previewText: "", quote: null, resolved: false };
  }

  const entries = Array.isArray(timelineEntries) ? timelineEntries : [];
  let upperBound = entries.length;

  if (typeof assistantMessageId === "string" && assistantMessageId.length > 0) {
    const assistantIndex = entries.findIndex((entry) => {
      const msg = extractEntryMessage(entry);
      return msg?.role === "assistant" && msg?.id === assistantMessageId;
    });
    if (assistantIndex >= 0) {
      upperBound = assistantIndex;
    }
  }

  const candidates = [];
  for (let i = 0; i < upperBound; i += 1) {
    const msg = extractEntryMessage(entries[i]);
    if (msg && msg.role === "user") {
      candidates.push({ rowIndex: i, message: msg });
    }
  }

  const excerpt = typeof reply.quote === "string" ? reply.quote.trim() : "";
  const quote = excerpt.length > 0 ? excerpt : null;

  if (typeof reply.id === "string" && reply.id.length > 0) {
    const match = candidates.find(({ message }) => message.id === reply.id);
    if (match) {
      const preview = quote || normalizeWhitespace(match.message.text) || match.message.id;
      return {
        messageId: match.message.id,
        rowIndex: match.rowIndex,
        previewText: preview,
        quote,
        resolved: true,
      };
    }
    return {
      messageId: reply.id,
      rowIndex: -1,
      previewText: quote || reply.id,
      quote,
      resolved: false,
    };
  }

  if (quote !== null) {
    const normalizedQuote = normalizeWhitespace(quote).toLowerCase();
    if (normalizedQuote.length > 0) {
      for (let i = candidates.length - 1; i >= 0; i -= 1) {
        const candidate = candidates[i];
        const normalizedText = normalizeWhitespace(candidate.message.text).toLowerCase();
        if (normalizedText.includes(normalizedQuote)) {
          return {
            messageId: candidate.message.id,
            rowIndex: candidate.rowIndex,
            previewText: quote,
            quote,
            resolved: true,
          };
        }
      }
    }
    return {
      messageId: null,
      rowIndex: -1,
      previewText: quote,
      quote,
      resolved: false,
    };
  }

  return { messageId: null, rowIndex: -1, previewText: "", quote: null, resolved: false };
}

function findUserMessageElement(root, messageId) {
  if (!messageId) return null;
  const selector = `[data-message-id="${escapeAttrValue(messageId)}"][data-message-role="user"]`;
  if (root && typeof root.querySelector === "function") {
    const scoped = root.querySelector(selector);
    if (scoped) return scoped;
  }
  if (typeof document !== "undefined" && typeof document.querySelector === "function") {
    return document.querySelector(selector);
  }
  return null;
}

function collectTextNodes(root) {
  const nodes = [];
  if (!root) return nodes;
  const doc = root.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (doc && typeof doc.createTreeWalker === "function") {
    const walker = doc.createTreeWalker(root, 4);
    let current = walker.nextNode();
    while (current) {
      nodes.push(current);
      current = walker.nextNode();
    }
    return nodes;
  }
  const visit = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      nodes.push(node);
      return;
    }
    const children = node.childNodes;
    if (children && typeof children.length === "number") {
      for (let i = 0; i < children.length; i += 1) {
        visit(children[i]);
      }
    }
  };
  visit(root);
  return nodes;
}

/**
 * Locate the first case-insensitive, whitespace-normalized DOM Range matching
 * `quote` within `element`, or `null` when unavailable or unmatched.
 */
export function findQuoteRangeInElement(element, quote) {
  if (!element || typeof quote !== "string") return null;
  const normalizedQuote = normalizeWhitespace(quote).toLowerCase();
  if (normalizedQuote.length === 0) return null;

  const doc = element.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.createRange !== "function") return null;

  const textNodes = collectTextNodes(element);
  if (textNodes.length === 0) return null;

  let normalized = "";
  const charMap = [];
  let inWhitespace = false;

  for (let n = 0; n < textNodes.length; n += 1) {
    const node = textNodes[n];
    const value = typeof node.nodeValue === "string" ? node.nodeValue : "";
    for (let i = 0; i < value.length; i += 1) {
      const ch = value[i];
      if (/\s/.test(ch)) {
        if (normalized.length > 0 && !inWhitespace) {
          normalized += " ";
          charMap.push({ node, start: i, end: i + 1 });
          inWhitespace = true;
        }
      } else {
        normalized += ch.toLowerCase();
        charMap.push({ node, start: i, end: i + 1 });
        inWhitespace = false;
      }
    }
  }

  const matchIndex = normalized.indexOf(normalizedQuote);
  if (matchIndex < 0) return null;

  const startPos = charMap[matchIndex];
  const endPos = charMap[matchIndex + normalizedQuote.length - 1];
  if (!startPos || !endPos) return null;

  try {
    const range = doc.createRange();
    range.setStart(startPos.node, startPos.start);
    range.setEnd(endPos.node, endPos.end);
    return range;
  } catch {
    return null;
  }
}

function clearExcerptHighlight() {
  if (activeExcerptHighlight) {
    clearTimeout(activeExcerptHighlight.timer);
    activeExcerptHighlight = null;
  }
  if (typeof CSS !== "undefined" && CSS.highlights && typeof CSS.highlights.delete === "function") {
    CSS.highlights.delete(EXCERPT_HIGHLIGHT_NAME);
  }
}

function tryPulseExcerptHighlight(element, quote, durationMs) {
  if (
    typeof quote !== "string" ||
    quote.trim().length === 0 ||
    typeof CSS === "undefined" ||
    !CSS.highlights ||
    typeof CSS.highlights.set !== "function" ||
    typeof Highlight !== "function"
  ) {
    return false;
  }

  const range = findQuoteRangeInElement(element, quote);
  if (!range) return false;

  try {
    clearExcerptHighlight();
    const highlight = new Highlight(range);
    CSS.highlights.set(EXCERPT_HIGHLIGHT_NAME, highlight);
    const entry = { timer: null };
    entry.timer = setTimeout(() => {
      if (activeExcerptHighlight === entry) {
        activeExcerptHighlight = null;
        if (typeof CSS !== "undefined" && CSS.highlights && typeof CSS.highlights.delete === "function") {
          CSS.highlights.delete(EXCERPT_HIGHLIGHT_NAME);
        }
      }
    }, durationMs);
    activeExcerptHighlight = entry;
    return true;
  } catch {
    return false;
  }
}

/**
 * Apply the 2-second highlight pulse to a target message element.
 *
 * When `quote` is provided and matches text inside `element` (and the CSS
 * Custom Highlight API is available), highlights the matched excerpt range.
 * Otherwise falls back to pulsing `data-trial-reply-highlight` on `element`.
 */
export function pulseReplyHighlight(element, durationMs = HIGHLIGHT_DURATION_MS, quote = null) {
  if (!element) return;

  if (tryPulseExcerptHighlight(element, quote, durationMs)) {
    return;
  }

  clearExcerptHighlight();

  if (typeof element.setAttribute !== "function") return;
  const previousTimer = activeHighlightTimers.get(element);
  if (previousTimer !== undefined) {
    clearTimeout(previousTimer);
  }
  if (typeof element.removeAttribute === "function") {
    element.removeAttribute(HIGHLIGHT_ATTR);
  }
  // Trigger style recalculation if available so repeated clicks restart the animation.
  void element.offsetWidth;
  element.setAttribute(HIGHLIGHT_ATTR, "true");
  const timer = setTimeout(() => {
    if (typeof element.removeAttribute === "function") {
      element.removeAttribute(HIGHLIGHT_ATTR);
    }
    activeHighlightTimers.delete(element);
  }, durationMs);
  activeHighlightTimers.set(element, timer);
}

/**
 * Scroll to a resolved user message and highlight it once mounted in the DOM.
 */
export function scrollToAndHighlightReply({
  target,
  listRef = null,
  requestFrame = typeof requestAnimationFrame === "function"
    ? requestAnimationFrame
    : (cb) => setTimeout(cb, 0),
  cancelFrame = typeof cancelAnimationFrame === "function"
    ? cancelAnimationFrame
    : (id) => clearTimeout(id),
  durationMs = HIGHLIGHT_DURATION_MS,
  maxFrames = MAX_MOUNT_POLL_FRAMES,
}) {
  if (!target || !target.resolved || target.rowIndex < 0 || !target.messageId) {
    return false;
  }

  if (activeScrollPoll) {
    activeScrollPoll.cancel();
    activeScrollPoll = null;
  }

  const list = listRef?.current ?? null;
  const scrollRoot = typeof list?.getScrollableNode === "function" ? list.getScrollableNode() : null;

  let usedListScroll = false;
  if (list && typeof list.scrollToIndex === "function") {
    try {
      const result = list.scrollToIndex({
        index: target.rowIndex,
        animated: true,
        viewPosition: 0.3,
      });
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
      usedListScroll = true;
    } catch {
      // Fall through to DOM fallback below.
    }
  }

  if (!usedListScroll) {
    const immediateEl = findUserMessageElement(scrollRoot, target.messageId);
    if (immediateEl && typeof immediateEl.scrollIntoView === "function") {
      immediateEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  let cancelled = false;
  let frameHandle = null;
  const pollState = {
    cancel() {
      cancelled = true;
      if (frameHandle !== null && typeof cancelFrame === "function") {
        cancelFrame(frameHandle);
        frameHandle = null;
      }
    },
  };
  activeScrollPoll = pollState;

  let frames = 0;
  const poll = () => {
    frameHandle = null;
    if (cancelled || activeScrollPoll !== pollState) {
      return;
    }
    const el = findUserMessageElement(scrollRoot, target.messageId);
    if (el) {
      if (activeScrollPoll === pollState) {
        activeScrollPoll = null;
      }
      if (!usedListScroll && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      pulseReplyHighlight(el, durationMs, target.quote ?? null);
      return;
    }
    frames += 1;
    if (frames < maxFrames) {
      frameHandle = requestFrame(poll);
    } else if (activeScrollPoll === pollState) {
      activeScrollPoll = null;
    }
  };

  frameHandle = requestFrame(poll);
  return true;
}

function makeElementFactory(jsx) {
  if (jsx && typeof jsx.jsx === "function") {
    return {
      jsx: jsx.jsx,
      jsxs: typeof jsx.jsxs === "function" ? jsx.jsxs : jsx.jsx,
    };
  }
  if (typeof jsx === "function") {
    const wrap = (type, props, key) => {
      const nextProps = key !== undefined ? { ...props, key } : props;
      const { children, ...rest } = nextProps ?? {};
      if (Array.isArray(children)) return jsx(type, rest, ...children);
      if (children !== undefined) return jsx(type, rest, children);
      return jsx(type, rest);
    };
    return { jsx: wrap, jsxs: wrap };
  }
  const fallback = (type, props, key) => ({ type, props: props ?? {}, key });
  return { jsx: fallback, jsxs: fallback };
}

function renderReplyIcon(factory) {
  return factory.jsx("svg", {
    "aria-hidden": "true",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.6",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    className: "t3-reply-chip-icon size-3.5 shrink-0 opacity-75",
    children: factory.jsx("path", {
      d: "M6.5 4.5 3 8l3.5 3.5M3.5 8H9.5a3.5 3.5 0 0 1 3.5 3.5V12",
    }),
  });
}

function renderReplyChip(factory, target, listRef, key) {
  const canJump = Boolean(target.resolved && target.rowIndex >= 0 && target.messageId);
  const label = target.previewText || target.messageId || "Referenced message";
  const chipClass = canJump
    ? `${REPLY_CHIP_CLASS} cursor-pointer`
    : `${REPLY_CHIP_CLASS} t3-reply-chip-unresolved cursor-default opacity-75`;

  return factory.jsx(
    "button",
    {
      type: "button",
      disabled: !canJump,
      "aria-disabled": !canJump ? "true" : undefined,
      "aria-label": canJump ? `Jump to replied message: ${label}` : `Replied message: ${label}`,
      "data-trial-reply-chip": "true",
      "data-trial-reply-resolved": canJump ? "true" : "false",
      "data-trial-reply-target-id": target.messageId ?? undefined,
      className: chipClass,
      onClick: canJump
        ? (event) => {
            event?.stopPropagation?.();
            scrollToAndHighlightReply({ target, listRef });
          }
        : undefined,
      children: factory.jsxs("span", {
        className: "t3-reply-chip-inner flex w-full min-w-0 items-start gap-1.5",
        children: [
          renderReplyIcon(factory),
          factory.jsx("span", {
            className: "t3-reply-chip-preview line-clamp-2 min-w-0 flex-1",
            children: label,
          }),
        ],
      }),
    },
    key,
  );
}

/**
 * Render assistant markdown split into optional reply-chip blocks.
 *
 * When no reply markers are present (and no trailing marker was suppressed),
 * delegates directly to `renderMarkdown(text)` with zero extra wrapper nodes.
 */
export function AssistantReplyBlocks({
  jsx,
  text,
  messageId = null,
  isStreaming = false,
  timelineEntries = [],
  listRef = null,
  renderMarkdown,
}) {
  const blocks = parseReplyBlocks(text, { isStreaming });
  if (blocks.length === 1 && blocks[0].reply === null) {
    return renderMarkdown(blocks[0].markdown, { blockIndex: 0 });
  }

  const factory = makeElementFactory(jsx);
  const children = blocks.map((block, index) => {
    const blockKey = `${messageId ?? "msg"}:reply-block:${index}`;
    const chip = block.reply
      ? renderReplyChip(
          factory,
          resolveReplyTarget(block.reply, timelineEntries, messageId),
          listRef,
          `${blockKey}:chip`,
        )
      : null;
    const body =
      block.markdown.length > 0
        ? renderMarkdown(block.markdown, { blockIndex: index })
        : null;

    if (!chip) {
      return factory.jsx(
        "div",
        {
          className: "t3-reply-block min-w-0 max-w-full",
          "data-trial-reply-block": String(index),
          children: body,
        },
        blockKey,
      );
    }

    return factory.jsxs(
      "div",
      {
        className: "t3-reply-block min-w-0 max-w-full",
        "data-trial-reply-block": String(index),
        children: [chip, body],
      },
      blockKey,
    );
  });

  return factory.jsxs("div", {
    className: "t3-reply-blocks flex min-w-0 max-w-full flex-col gap-2.5",
    "data-trial-reply-blocks": "true",
    children,
  });
}
