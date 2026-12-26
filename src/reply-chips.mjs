// Agent-to-user message reply chips and assistant widget pin directives:
// line-level marker parser, timeline resolver, scroll-to-highlight controller,
// and React block renderer.

import { getPinnedWidgetStore, parseAllowedWidgetUrl } from "./composer-widget-slot.mjs";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  getAttentionFeedRegistry,
  normaliseAttentionSourceId,
  parseAllowedAttentionFeedUrl,
} from "./widget-attention.mjs";

const FENCE_OPEN_RE = /^\s*(?:(`{3,})[^`]*$|(~{3,}))/;
const HTML_PRE_OPEN_RE = /^[ ]{0,3}<pre(?:\s|>|$)/i;
const HTML_PRE_CLOSE_RE = /<\/pre\s*>/i;
const LIST_MARKER_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const LINK_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const LINK_WHITESPACE_RE = /\s/;
const LINK_TEMPLATE_CHAR_RE = /[<>{}]/;
const MAX_UNWRAP_HREF_LENGTH = 2048;
const MAX_UNWRAP_LABEL_LENGTH = 512;
const REPLY_ID_ONLY_RE = /^\s*\[\[reply:\s*id=([^\s"\]]+)\s*\]\]\s*$/;
const REPLY_QUOTE_ONLY_RE = /^\s*\[\[reply:\s*"((?:\\.|[^"\\])+)"\s*\]\]\s*$/;
const REPLY_ID_AND_QUOTE_RE = /^\s*\[\[reply:\s*id=([^\s"\]]+)\s+"((?:\\.|[^"\\])+)"\s*\]\]\s*$/;
const INCOMPLETE_REPLY_RE = /^\s*\[\[reply:/;
const WIDGET_DIRECTIVE_START_RE = /^\[\[(pin-widget|unpin-widget|register-attention-feed|unregister-attention-feed):/;
const WIDGET_ATTR_RE = /\s*([A-Za-z_][\w-]*)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s"'\]=]+))/y;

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
  return raw.replace(/\\(["'\\])/g, "$1");
}

function parseWidgetDirectiveAttributes(body) {
  const attrs = {};
  let pos = 0;
  while (pos < body.length) {
    while (pos < body.length && /\s/.test(body[pos])) pos += 1;
    if (pos >= body.length) break;
    WIDGET_ATTR_RE.lastIndex = pos;
    const match = WIDGET_ATTR_RE.exec(body);
    if (!match) return null;
    const key = match[1].toLowerCase();
    const rawValue = match[2] !== undefined
      ? unescapeQuote(match[2])
      : match[3] !== undefined
        ? unescapeQuote(match[3])
        : match[4];
    attrs[key] = rawValue;
    pos = WIDGET_ATTR_RE.lastIndex;
  }
  return attrs;
}

function findDirectiveClosingIndex(line, bodyStart) {
  let quote = null;
  let escaped = false;
  for (let i = bodyStart; i < line.length - 1; i += 1) {
    const ch = line[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "]" && line[i + 1] === "]") {
      return i;
    }
  }
  return -1;
}

function buildWidgetDirective(kind, attrs) {
  if (!attrs || typeof attrs !== "object") return null;
  const widgetId = typeof attrs.id === "string" && attrs.id.trim()
    ? attrs.id.trim()
    : typeof attrs.widgetid === "string" && attrs.widgetid.trim()
      ? attrs.widgetid.trim()
      : null;

  if (kind === "unpin-widget") {
    return {
      action: "unpin",
      payload: widgetId ? { widgetId } : {},
    };
  }

  const rawUrl = typeof attrs.url === "string" ? attrs.url.trim() : "";
  const rawHtml = typeof attrs.html === "string" ? attrs.html : "";
  const payload = {};
  if (widgetId) payload.widgetId = widgetId;
  if (typeof attrs.title === "string" && attrs.title.trim()) {
    payload.title = attrs.title.trim();
  }
  if (attrs.height !== undefined) {
    const height = Number(attrs.height);
    if (Number.isFinite(height) && height > 0) payload.height = height;
  }
  if (attrs.collapsed === "true") payload.collapsed = true;
  else if (attrs.collapsed === "false") payload.collapsed = false;
  if (attrs.expanded === "true") payload.expanded = true;
  else if (attrs.expanded === "false") payload.expanded = false;

  if (rawUrl) {
    const parsed = parseAllowedWidgetUrl(rawUrl);
    if (!parsed) return null;
    payload.url = parsed.url;
    return { action: "pin", payload };
  }

  if (rawHtml.trim()) {
    payload.html = rawHtml;
    return { action: "pin", payload };
  }

  return null;
}

function parseAttentionFeedDirective(kind, body) {
  const trimmed = body.trim();
  if (!trimmed) return null;

  if (kind === "unregister-attention-feed") {
    const attrs = parseWidgetDirectiveAttributes(trimmed);
    const rawId = attrs && (attrs.id ?? attrs.feedid) ? (attrs.id ?? attrs.feedid) : trimmed;
    const id = normaliseAttentionSourceId(rawId);
    if (!id) return null;
    return {
      action: "unregister_attention_feed",
      payload: { id },
    };
  }

  // register-attention-feed supports both `id|url` and `id="..." url="..."` forms.
  let rawId = null;
  let rawUrl = null;
  const pipeIndex = trimmed.indexOf("|");
  if (pipeIndex > 0) {
    rawId = trimmed.slice(0, pipeIndex).trim();
    rawUrl = trimmed.slice(pipeIndex + 1).trim();
  } else {
    const attrs = parseWidgetDirectiveAttributes(trimmed);
    if (attrs) {
      rawId = attrs.id ?? attrs.feedid ?? null;
      rawUrl = attrs.url ?? null;
    }
  }
  const id = normaliseAttentionSourceId(rawId);
  const parsedUrl = parseAllowedAttentionFeedUrl(rawUrl);
  if (!id || !parsedUrl) return null;
  return {
    action: "register_attention_feed",
    payload: { id, url: parsedUrl.url },
  };
}

function stripWidgetDirectivesFromLine(line, { isStreaming = false, isLastLine = false } = {}) {
  if (
    line.indexOf("[[pin-widget:") < 0 &&
    line.indexOf("[[unpin-widget:") < 0 &&
    line.indexOf("[[register-attention-feed:") < 0 &&
    line.indexOf("[[unregister-attention-feed:") < 0
  ) {
    return { line, directives: [], stripped: false, removedWholeLine: false };
  }

  const directives = [];
  let out = "";
  let pos = 0;
  let inCodeSpan = 0;
  let stripped = false;

  while (pos < line.length) {
    const ch = line[pos];
    if (ch === "`") {
      let ticks = 1;
      while (pos + ticks < line.length && line[pos + ticks] === "`") ticks += 1;
      if (inCodeSpan === 0) {
        inCodeSpan = ticks;
      } else if (inCodeSpan === ticks) {
        inCodeSpan = 0;
      }
      out += line.slice(pos, pos + ticks);
      pos += ticks;
      continue;
    }

    if (inCodeSpan === 0 && ch === "[" && line[pos + 1] === "[") {
      const headMatch = WIDGET_DIRECTIVE_START_RE.exec(line.slice(pos));
      if (headMatch) {
        const kind = headMatch[1];
        const bodyStart = pos + headMatch[0].length;
        const closeIndex = findDirectiveClosingIndex(line, bodyStart);
        if (closeIndex >= 0) {
          const body = line.slice(bodyStart, closeIndex);
          if (kind === "register-attention-feed" || kind === "unregister-attention-feed") {
            const directive = parseAttentionFeedDirective(kind, body);
            if (directive) directives.push(directive);
            stripped = true;
            pos = closeIndex + 2;
            continue;
          }
          const attrs = parseWidgetDirectiveAttributes(body);
          if (attrs !== null) {
            const directive = buildWidgetDirective(kind, attrs);
            if (directive) directives.push(directive);
            stripped = true;
            pos = closeIndex + 2;
            continue;
          }
        } else if (isStreaming && isLastLine) {
          stripped = true;
          pos = line.length;
          break;
        }
      }
    }

    out += ch;
    pos += 1;
  }

  if (!stripped) {
    return { line, directives: [], stripped: false, removedWholeLine: false };
  }

  const removedWholeLine = out.trim().length === 0;
  return {
    line: removedWholeLine ? "" : out.replace(/[ \t]{2,}/g, " ").trimEnd(),
    directives,
    stripped: true,
    removedWholeLine,
  };
}

/**
 * Extract `[[pin-widget:...]]`, `[[unpin-widget:...]]`,
 * `[[register-attention-feed:...]]`, and `[[unregister-attention-feed:...]]`
 * directives outside fenced and inline code blocks and return both the cleaned
 * markdown and the ordered list of validated directives.
 */
export function extractWidgetDirectives(text, { isStreaming = false, messageId = null } = {}) {
  if (typeof text !== "string" || text.length === 0) {
    return { text: typeof text === "string" ? text : "", directives: [], stripped: false };
  }
  if (
    text.indexOf("[[pin-widget:") < 0 &&
    text.indexOf("[[unpin-widget:") < 0 &&
    text.indexOf("[[register-attention-feed:") < 0 &&
    text.indexOf("[[unregister-attention-feed:") < 0
  ) {
    return { text, directives: [], stripped: false };
  }

  const lines = text.split(/\r?\n/);
  const outputLines = [];
  const directives = [];
  let activeFence = null;
  let stripped = false;
  let directiveIndex = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isLastLine = i === lines.length - 1;

    if (activeFence !== null) {
      outputLines.push(line);
      if (isClosingFence(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      activeFence = fenceMatch[1] ?? fenceMatch[2];
      outputLines.push(line);
      continue;
    }

    const result = stripWidgetDirectivesFromLine(line, { isStreaming, isLastLine });
    if (result.stripped) {
      stripped = true;
      for (const directive of result.directives) {
        const targetId = directive.payload.widgetId ?? directive.payload.id ?? "*";
        const key = `${messageId ?? "msg"}:${directiveIndex}:${directive.action}:${targetId}`;
        directiveIndex += 1;
        directives.push({ ...directive, key });
      }
      if (!result.removedWholeLine) {
        outputLines.push(result.line);
      }
      continue;
    }

    outputLines.push(line);
  }

  if (!stripped) {
    return { text, directives: [], stripped: false };
  }

  return {
    text: trimBlockMarkdown(outputLines),
    directives,
    stripped: true,
  };
}

/**
 * Collect chronological widget pin/unpin directives across all completed
 * assistant messages in a timeline.
 */
export function collectTimelineWidgetDirectives(timelineEntries) {
  const entries = Array.isArray(timelineEntries) ? timelineEntries : [];
  const all = [];
  for (let i = 0; i < entries.length; i += 1) {
    const msg = extractEntryMessage(entries[i]);
    if (!msg || msg.role !== "assistant" || msg.streaming) continue;
    if (typeof msg.text !== "string" || msg.text.length === 0) continue;
    const extracted = extractWidgetDirectives(msg.text, {
      isStreaming: false,
      messageId: typeof msg.id === "string" && msg.id ? msg.id : `idx-${i}`,
    });
    for (const directive of extracted.directives) {
      all.push(directive);
    }
  }
  return all;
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

function isUnwrappableLinkHref(rawHref) {
  if (typeof rawHref !== "string") return false;
  const trimmed = rawHref.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_UNWRAP_HREF_LENGTH) return false;
  if (LINK_CONTROL_CHAR_RE.test(trimmed) || LINK_WHITESPACE_RE.test(trimmed)) return false;
  if (trimmed.includes("...") || trimmed.includes("\u2026") || LINK_TEMPLATE_CHAR_RE.test(trimmed)) {
    return false;
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("t3-thread://")) {
    return parseT3ThreadHref(trimmed).ok;
  }

  if (!lower.startsWith("https://")) {
    return false;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsedUrl.protocol !== "https:") return false;
  const host = parsedUrl.hostname;
  if (!host || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return false;
  }
  return host === "localhost" || host.includes(".");
}

function skipOptionalMarkdownLinkTitle(text, start) {
  const len = text.length;
  let k = start;
  while (k < len && (text[k] === " " || text[k] === "\t")) k += 1;
  if (k >= len) return k;
  const quote = text[k];
  if (quote !== '"' && quote !== "'") return k;
  k += 1;
  while (k < len) {
    const ch = text[k];
    if (ch === "\\" && k + 1 < len) {
      k += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") return -1;
    if (ch === quote) {
      k += 1;
      while (k < len && (text[k] === " " || text[k] === "\t")) k += 1;
      return k;
    }
    k += 1;
  }
  return -1;
}

/**
 * Parse a single Markdown link `[label](url)` that must span the entire string `inner`.
 * Linear-time scan supporting nested/escaped brackets in labels and balanced parens in URLs.
 */
function parseFullMarkdownLink(inner) {
  const len = inner.length;
  if (len < 6 || inner[0] !== "[") return null;

  let i = 1;
  let bracketDepth = 1;
  const maxLabelEnd = Math.min(len, 1 + MAX_UNWRAP_LABEL_LENGTH + 1);
  while (i < maxLabelEnd && bracketDepth > 0) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) break;
    }
    i += 1;
  }
  if (bracketDepth !== 0) return null;

  const label = inner.slice(1, i);
  if (label.trim().length === 0) return null;
  if (label.includes("](") || label.includes("![") || label.includes("<")) return null;
  if (i + 1 >= len || inner[i + 1] !== "(") return null;

  let k = i + 2;
  while (k < len && (inner[k] === " " || inner[k] === "\t")) k += 1;
  if (k >= len) return null;

  const destStart = k;
  const hrefLimit = Math.min(len, destStart + MAX_UNWRAP_HREF_LENGTH + 2);
  let parenDepth = 0;
  while (k < hrefLimit) {
    const ch = inner[k];
    if (ch === "\\" && k + 1 < len) {
      k += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    } else if (ch === " " || ch === "\t") {
      break;
    }
    k += 1;
  }
  if (parenDepth !== 0) return null;

  const rawHref = inner.slice(destStart, k);
  if (rawHref.length === 0) return null;

  if (k < len && (inner[k] === " " || inner[k] === "\t")) {
    k = skipOptionalMarkdownLinkTitle(inner, k);
  }
  if (k < 0 || k >= len || inner[k] !== ")") return null;
  if (k + 1 !== len) return null;

  return { label, rawHref };
}

function buildBacktickRunIndex(text) {
  const len = text.length;
  const runsByLen = new Map();
  let i = 0;
  while (i < len) {
    if (text[i] === "`") {
      let runEnd = i + 1;
      while (runEnd < len && text[runEnd] === "`") runEnd += 1;
      const runLen = runEnd - i;
      let positions = runsByLen.get(runLen);
      if (!positions) {
        positions = [];
        runsByLen.set(runLen, positions);
      }
      positions.push(i);
      i = runEnd;
      continue;
    }
    i += 1;
  }
  return { runsByLen, cursors: new Map() };
}

function findMatchingBacktickRun(text, start, runLen, index) {
  const positions = index.runsByLen.get(runLen);
  if (!positions || positions.length < 2) return -1;
  let cursor = index.cursors.get(runLen) ?? 0;
  while (cursor < positions.length && positions[cursor] <= start) {
    cursor += 1;
  }
  index.cursors.set(runLen, cursor);
  if (cursor >= positions.length) return -1;
  return positions[cursor];
}

function isPrecededByUnescapedBang(text, index) {
  if (index <= 0 || text[index - 1] !== "!") return false;
  let backslashes = 0;
  for (let j = index - 2; j >= 0 && text[j] === "\\"; j -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
}

function unwrapBacktickedLinksInText(text) {
  if (!text.includes("`") || !text.includes("](")) {
    return text;
  }
  const index = buildBacktickRunIndex(text);
  const len = text.length;
  let out = "";
  let plainStart = 0;
  let changed = false;
  let i = 0;

  while (i < len) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let runEnd = i + 1;
      while (runEnd < len && text[runEnd] === "`") runEnd += 1;
      const runLen = runEnd - i;
      const closePos = findMatchingBacktickRun(text, i, runLen, index);
      if (closePos === -1) {
        i = runEnd;
        continue;
      }
      const spanEnd = closePos + runLen;
      if (runLen === 1 && !isPrecededByUnescapedBang(text, i)) {
        const rawInner = text.slice(runEnd, closePos);
        const trimmedInner = rawInner.trim();
        const parsed = rawInner.includes("\n") || rawInner.includes("\r") ? null : parseFullMarkdownLink(trimmedInner);
        if (parsed && isUnwrappableLinkHref(parsed.rawHref)) {
          out += text.slice(plainStart, i);
          out += trimmedInner;
          plainStart = spanEnd;
          changed = true;
        }
      }
      i = spanEnd;
      continue;
    }
    i += 1;
  }

  if (!changed) return text;
  out += text.slice(plainStart);
  return out;
}

function parseBlockquotePrefix(line) {
  let i = 0;
  let depth = 0;
  while (i < line.length) {
    let j = i;
    while (j < line.length && (line[j] === " " || line[j] === "\t")) j += 1;
    if (line[j] === ">") {
      depth += 1;
      i = j + 1;
      if (i < line.length && (line[i] === " " || line[i] === "\t")) {
        i += 1;
      }
      continue;
    }
    break;
  }
  return { depth, rest: line.slice(i) };
}

function stripListMarker(text) {
  let rest = text;
  while (true) {
    const match = LIST_MARKER_RE.exec(rest);
    if (!match) break;
    rest = rest.slice(match[0].length);
  }
  return rest;
}

function hasIndentedCodeIndent(line) {
  let cols = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") {
      cols += 1;
      if (cols >= 4) return true;
    } else if (ch === "\t") {
      return true;
    } else {
      return false;
    }
  }
  return false;
}

/**
 * Unwrap single-backtick inline code spans whose entire trimmed content is a
 * valid `[label](t3-thread://...)` or `[label](https://...)` Markdown link so
 * T3's native Markdown renderer displays them as real clickable links.
 *
 * Strictly O(n) (no ReDoS). Preserves fenced code blocks (``` / ~~~), indented
 * code blocks, HTML `<pre>` blocks, multi-backtick code spans (including across
 * lines within a paragraph), surrounding-text code spans, template/placeholder
 * URLs, image prefixes, unsafe labels, and non-https/unsafe schemes untouched.
 */
export function unwrapBacktickedLinks(text) {
  if (typeof text !== "string" || text.length === 0) {
    return typeof text === "string" ? text : "";
  }
  if (!text.includes("`") || !text.includes("](")) {
    return text;
  }

  const lineEnding = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let activeFence = null;
  let inPreBlock = false;
  let inIndentedCode = false;
  let prevLineBlank = true;
  let changed = false;
  let paraStart = -1;

  const flushParagraph = (endExclusive) => {
    if (paraStart < 0 || paraStart >= endExclusive) {
      paraStart = -1;
      return;
    }
    if (endExclusive - paraStart === 1) {
      const line = lines[paraStart];
      const unwrapped = unwrapBacktickedLinksInText(line);
      if (unwrapped !== line) {
        lines[paraStart] = unwrapped;
        changed = true;
      }
    } else {
      const chunk = lines.slice(paraStart, endExclusive).join("\n");
      const unwrapped = unwrapBacktickedLinksInText(chunk);
      if (unwrapped !== chunk) {
        const updatedLines = unwrapped.split("\n");
        for (let j = 0; j < updatedLines.length; j += 1) {
          lines[paraStart + j] = updatedLines[j];
        }
        changed = true;
      }
    }
    paraStart = -1;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const bq = parseBlockquotePrefix(line);
    const blockLine = stripListMarker(bq.rest);
    const isBlank = bq.rest.trim().length === 0;

    if (activeFence !== null) {
      if (bq.depth === activeFence.quoteDepth && isClosingFence(bq.rest, activeFence.marker)) {
        activeFence = null;
      }
      prevLineBlank = false;
      continue;
    }

    if (inPreBlock) {
      if (HTML_PRE_CLOSE_RE.test(line)) {
        inPreBlock = false;
      }
      prevLineBlank = false;
      continue;
    }

    if (isBlank) {
      flushParagraph(i);
      prevLineBlank = true;
      continue;
    }

    if (inIndentedCode) {
      if (hasIndentedCodeIndent(bq.rest)) {
        prevLineBlank = false;
        continue;
      }
      inIndentedCode = false;
    } else if (prevLineBlank && hasIndentedCodeIndent(bq.rest)) {
      flushParagraph(i);
      inIndentedCode = true;
      prevLineBlank = false;
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(blockLine);
    if (fenceMatch) {
      flushParagraph(i);
      activeFence = {
        marker: fenceMatch[1] ?? fenceMatch[2],
        quoteDepth: bq.depth,
      };
      prevLineBlank = false;
      continue;
    }

    if (HTML_PRE_OPEN_RE.test(blockLine)) {
      flushParagraph(i);
      if (!HTML_PRE_CLOSE_RE.test(blockLine)) {
        inPreBlock = true;
      }
      prevLineBlank = false;
      continue;
    }

    if (paraStart < 0) {
      paraStart = i;
    }
    prevLineBlank = false;
  }

  flushParagraph(lines.length);
  return changed ? lines.join(lineEnding) : text;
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
  chatKey = null,
  pinnedStore = getPinnedWidgetStore(),
  attentionFeedRegistry = getAttentionFeedRegistry(),
  renderMarkdown,
}) {
  const cleaned = extractWidgetDirectives(text, { isStreaming, messageId });
  const visibleText = cleaned.text;

  if (typeof chatKey === "string" && chatKey.trim()) {
    const timelineDirectives = collectTimelineWidgetDirectives(timelineEntries);
    const directivesToApply = timelineDirectives.length > 0
      ? timelineDirectives
      : (!isStreaming ? cleaned.directives : []);
    if (directivesToApply.length > 0) {
      const targetChatKey = chatKey.trim();
      const pinDirectives = directivesToApply.filter((d) => d.action === "pin" || d.action === "unpin");
      const feedDirectives = directivesToApply.filter(
        (d) => d.action === "register_attention_feed" || d.action === "unregister_attention_feed",
      );
      queueMicrotask(() => {
        if (pinDirectives.length > 0) {
          pinnedStore?.applyDirectives?.(targetChatKey, pinDirectives);
        }
        if (feedDirectives.length > 0) {
          attentionFeedRegistry?.applyDirectives?.(targetChatKey, feedDirectives);
        }
      });
    }
  }

  const blocks = parseReplyBlocks(visibleText, { isStreaming });
  if (blocks.length === 1 && blocks[0].reply === null) {
    return renderMarkdown(unwrapBacktickedLinks(blocks[0].markdown), { blockIndex: 0 });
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
        ? renderMarkdown(unwrapBacktickedLinks(block.markdown), { blockIndex: index })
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
