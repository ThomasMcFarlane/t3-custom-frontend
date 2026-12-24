// Safe inline Markdown link parser and renderer for collapsed cross-thread message snippets.

import { getHostOpenThreadHandler, parseT3ThreadHref } from "./t3-composer-bridge.mjs";

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_RE = /\s/;
const MAX_LABEL_LENGTH = 512;
const MAX_HREF_LENGTH = 2048;

export const COLLAPSED_SNIPPET_LINK_CLASS =
  "t3-collapsed-snippet-link underline decoration-current/50 underline-offset-2 " +
  "hover:decoration-current text-foreground/90 hover:text-foreground cursor-pointer";

/**
 * Validate a link destination strictly.
 * Allows only `http:`, `https:`, and valid `t3-thread://v2/<env>/<thread>` URLs.
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, control characters, and malformed URLs.
 */
export function classifySafeHref(rawHref) {
  if (typeof rawHref !== "string") {
    return { ok: false, reason: "href must be a string" };
  }
  const trimmed = rawHref.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_HREF_LENGTH) {
    return { ok: false, reason: "href is empty or too long" };
  }
  if (CONTROL_CHAR_RE.test(trimmed) || WHITESPACE_RE.test(trimmed)) {
    return { ok: false, reason: "href contains whitespace or control characters" };
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("t3-thread://")) {
    const parsed = parseT3ThreadHref(trimmed);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.error };
    }
    return {
      ok: true,
      kind: "thread",
      href: trimmed,
      threadTarget: {
        environmentId: parsed.environmentId,
        threadId: parsed.threadId,
      },
    };
  }

  if (!lower.startsWith("http://") && !lower.startsWith("https://")) {
    return { ok: false, reason: "unsupported URL scheme" };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return { ok: false, reason: "malformed URL" };
  }

  if (
    (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") ||
    !parsedUrl.hostname
  ) {
    return { ok: false, reason: "unsupported or incomplete URL" };
  }

  return {
    ok: true,
    kind: "external",
    href: trimmed,
  };
}

function findInlineCodeSpanEnd(text, start) {
  const len = text.length;
  let tickEnd = start + 1;
  while (tickEnd < len && text[tickEnd] === "`") {
    tickEnd += 1;
  }
  const tickCount = tickEnd - start;
  let i = tickEnd;
  while (i < len) {
    if (text[i] === "`") {
      let runEnd = i + 1;
      while (runEnd < len && text[runEnd] === "`") {
        runEnd += 1;
      }
      if (runEnd - i === tickCount) {
        return runEnd;
      }
      i = runEnd;
      continue;
    }
    i += 1;
  }
  return -1;
}

function skipOptionalLinkTitle(text, start) {
  const len = text.length;
  let k = start;
  while (k < len && (text[k] === " " || text[k] === "\t")) {
    k += 1;
  }
  if (k >= len) return k;
  const quote = text[k];
  if (quote !== '"' && quote !== "'") {
    return k;
  }
  k += 1;
  while (k < len) {
    const ch = text[k];
    if (ch === "\\" && k + 1 < len) {
      k += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      return -1;
    }
    if (ch === quote) {
      k += 1;
      while (k < len && (text[k] === " " || text[k] === "\t")) {
        k += 1;
      }
      return k;
    }
    k += 1;
  }
  return -1;
}

function tryParseMarkdownLinkAt(text, start) {
  const len = text.length;
  if (text[start] !== "[") return null;

  const labelLimit = Math.min(len, start + 1 + MAX_LABEL_LENGTH);
  let labelDepth = 1;
  let j = start + 1;
  while (j < labelLimit) {
    const ch = text[j];
    if (ch === "\\" && j + 1 < len) {
      j += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      return null;
    }
    if (ch === "[") {
      labelDepth += 1;
    } else if (ch === "]") {
      labelDepth -= 1;
      if (labelDepth === 0) break;
    }
    j += 1;
  }
  if (labelDepth !== 0) return null;

  const labelEnd = j;
  if (labelEnd + 1 >= len || text[labelEnd + 1] !== "(") {
    return null;
  }

  const rawLabel = text.slice(start + 1, labelEnd);
  const label = rawLabel.replace(/\\([\\[\]])/g, "$1");
  if (label.trim().length === 0) {
    return null;
  }

  let k = labelEnd + 2;
  while (k < len && (text[k] === " " || text[k] === "\t")) {
    k += 1;
  }
  if (k >= len) return null;

  let rawHref = "";
  const hrefLimit = Math.min(len, k + MAX_HREF_LENGTH + 2);

  if (text[k] === "<") {
    k += 1;
    const destStart = k;
    let foundClose = false;
    while (k < hrefLimit) {
      const ch = text[k];
      if (ch === "\\" && k + 1 < len) {
        k += 2;
        continue;
      }
      if (ch === "\n" || ch === "\r" || ch === "<") {
        return null;
      }
      if (ch === ">") {
        foundClose = true;
        break;
      }
      k += 1;
    }
    if (!foundClose) return null;
    rawHref = text.slice(destStart, k);
    k += 1;
    k = skipOptionalLinkTitle(text, k);
    if (k < 0 || k >= len || text[k] !== ")") {
      return null;
    }
  } else {
    const destStart = k;
    let parenDepth = 0;
    while (k < hrefLimit) {
      const ch = text[k];
      if (ch === "\\" && k + 1 < len) {
        k += 2;
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        return null;
      }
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
    rawHref = text.slice(destStart, k);
    if (k < len && (text[k] === " " || text[k] === "\t")) {
      k = skipOptionalLinkTitle(text, k);
    }
    if (k < 0 || k >= len || text[k] !== ")") {
      return null;
    }
  }

  if (rawHref.length === 0) {
    return null;
  }

  return {
    label,
    rawHref,
    nextIndex: k + 1,
  };
}

/**
 * Parse inline Markdown links (`[label](url)`) in a single-line collapsed summary.
 * Returns an array of `{ type: "text", text }` and `{ type: "link", label, href, kind }` tokens.
 * Unsafe URLs, inline code spans, and image syntax stay plain text.
 */
export function parseInlineMarkdownLinks(text) {
  if (typeof text !== "string" || text.length === 0) {
    return [];
  }
  if (!text.includes("](")) {
    return [{ type: "text", text }];
  }

  const tokens = [];
  const len = text.length;
  let plainStart = 0;
  let i = 0;

  const pushPlain = (end) => {
    if (end <= plainStart) return;
    const slice = text.slice(plainStart, end);
    if (tokens.length > 0 && tokens[tokens.length - 1].type === "text") {
      tokens[tokens.length - 1].text += slice;
    } else {
      tokens.push({ type: "text", text: slice });
    }
  };

  while (i < len) {
    const ch = text[i];

    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }

    if (ch === "`") {
      const codeEnd = findInlineCodeSpanEnd(text, i);
      if (codeEnd !== -1) {
        i = codeEnd;
        continue;
      }
      let tickEnd = i + 1;
      while (tickEnd < len && text[tickEnd] === "`") {
        tickEnd += 1;
      }
      i = tickEnd;
      continue;
    }

    if (ch === "!" && i + 1 < len && text[i + 1] === "[") {
      i += 2;
      continue;
    }

    if (ch === "[") {
      const parsed = tryParseMarkdownLinkAt(text, i);
      if (parsed) {
        const safe = classifySafeHref(parsed.rawHref);
        if (safe.ok) {
          pushPlain(i);
          tokens.push({
            type: "link",
            label: parsed.label,
            href: safe.href,
            kind: safe.kind,
            ...(safe.threadTarget ? { threadTarget: safe.threadTarget } : {}),
          });
          i = parsed.nextIndex;
          plainStart = i;
          continue;
        }
        i = parsed.nextIndex;
        continue;
      }
    }

    i += 1;
  }

  pushPlain(len);
  return tokens;
}

export function handleCollapsedLinkClick(event, token, options = {}) {
  if (event && typeof event.stopPropagation === "function") {
    event.stopPropagation();
  }
  if (!token || typeof token !== "object") {
    return false;
  }

  const openExternal = options.openExternal !== undefined
    ? options.openExternal
    : (typeof window !== "undefined" && typeof window.desktopBridge?.openExternal === "function"
      ? (url) => window.desktopBridge.openExternal(url)
      : null);

  if (token.kind === "thread") {
    if (event && typeof event.preventDefault === "function") {
      event.preventDefault();
    }
    const openThread = options.openThread !== undefined
      ? options.openThread
      : getHostOpenThreadHandler();
    if (typeof openThread === "function" && token.threadTarget) {
      try {
        const result = openThread({
          environmentId: token.threadTarget.environmentId,
          threadId: token.threadTarget.threadId,
        });
        if (result && typeof result.catch === "function") {
          result.catch(() => {});
        }
        return true;
      } catch {
        return false;
      }
    }
    if (typeof openExternal === "function") {
      try {
        const result = openExternal(token.href);
        if (result && typeof result.catch === "function") {
          result.catch(() => {});
        }
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  if (token.kind === "external" && typeof openExternal === "function") {
    if (event && typeof event.preventDefault === "function") {
      event.preventDefault();
    }
    try {
      const result = openExternal(token.href);
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Render collapsed cross-thread summary children.
 * Returns the original string unchanged when no safe Markdown links are present.
 */
export function renderCollapsedSummaryChildren(jsx, summary, options = {}) {
  if (typeof summary !== "string" || summary.length === 0) {
    return summary;
  }
  const tokens = parseInlineMarkdownLinks(summary);
  if (!tokens.some((token) => token.type === "link")) {
    return summary;
  }

  const createElement = typeof jsx === "function" ? jsx : jsx?.jsx;
  if (typeof createElement !== "function") {
    return tokens.map((token) => (token.type === "link" ? token.label : token.text)).join("");
  }

  return tokens.map((token, index) => {
    if (token.type === "text") {
      return token.text;
    }
    const props = {
      href: token.href,
      title: token.href,
      className: COLLAPSED_SNIPPET_LINK_CLASS,
      "data-collapsed-snippet-link": token.kind,
      onClick: (event) => handleCollapsedLinkClick(event, token, options),
      children: token.label,
    };
    if (token.kind === "external") {
      props.target = "_blank";
      props.rel = "noopener noreferrer";
    }
    return createElement("a", props, `collapsed-link-${index}`);
  });
}
