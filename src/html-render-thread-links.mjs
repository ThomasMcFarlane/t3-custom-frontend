import { getHostOpenThreadHandler, parseT3ThreadHref } from "./t3-composer-bridge.mjs";

const T3_THREAD_SCHEME_PREFIX = "t3-thread://";
const BRIDGE_MARKER = "__t3ThreadLinkBridgeInstalled";

/**
 * Returns true when `rawHref` starts with `t3-thread://` (case-insensitive, trimmed).
 */
export function isT3ThreadSchemeHref(rawHref) {
  if (typeof rawHref !== "string") return false;
  return rawHref.trim().toLowerCase().startsWith(T3_THREAD_SCHEME_PREFIX);
}

function buildBridgeScript(mode) {
  const postExpr = mode === "ui/open-link"
    ? 'window.parent.postMessage({jsonrpc:"2.0",id:"t3-thread-link-"+(++seq),method:"ui/open-link",params:{url:trimmed,metaKey:Boolean(e.metaKey),ctrlKey:Boolean(e.ctrlKey)}},"*")'
    : 'window.parent.postMessage({type:"t3:open_thread",href:trimmed},"*")';
  return [
    "<script>(function(){",
    `if(window.${BRIDGE_MARKER})return;`,
    `window.${BRIDGE_MARKER}=true;`,
    "var seq=0;",
    'document.addEventListener("click",function(e){',
    "if(e.defaultPrevented||e.button!==0)return;",
    "var t=e.target;",
    'if(!t||typeof t.closest!=="function")return;',
    'var a=t.closest("a[href]");',
    "if(!a)return;",
    'var href=a.getAttribute("href");',
    'if(typeof href!=="string")return;',
    "var trimmed=href.trim();",
    'if(trimmed.toLowerCase().indexOf("t3-thread://")!==0)return;',
    "e.preventDefault();",
    "e.stopPropagation();",
    `try{if(window.parent&&window.parent!==window){${postExpr};}}catch(_){}`,
    "},true);",
    "})();</script>",
  ].join("");
}

/**
 * Self-contained click interceptor injected into `srcDoc` widget iframes.
 * Posts `{ type: "t3:open_thread", href }` to `window.parent` (handled by `createMomentoBridge`).
 */
export const HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT = buildBridgeScript("t3:open_thread");

/**
 * Self-contained click interceptor injected into `html_render` iframes loaded from T3 server.
 * Posts JSON-RPC 2.0 `ui/open-link` to `window.parent` (handled by `handleHtmlRenderOpenLinkMessage`).
 */
export const HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT = buildBridgeScript("ui/open-link");

const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title"]);
const COLOR_SCHEME_META_RE = /^\s*<meta\b[^>]*\bname\s*=\s*(?:"color-scheme"|'color-scheme'|color-scheme)(?=[\s/>])[^>]*>/i;

/**
 * Find the end index (exclusive) of an HTML tag starting at `start` (pointing at `<`),
 * respecting quoted attribute values. Returns `-1` if unclosed.
 */
function findTagEnd(html, start) {
  let quote = null;
  for (let i = start + 1; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i + 1;
    }
  }
  return -1;
}

/**
 * Scan real HTML markup tokens while skipping HTML comments (`<!-- ... -->`) and
 * raw-text elements (`<script>`, `<style>`, `<textarea>`, `<title>`).
 */
function scanMarkupTags(html) {
  const tags = [];
  let i = 0;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      if (endComment === -1) break;
      i = endComment + 3;
      continue;
    }
    const gtEnd = findTagEnd(html, lt);
    if (gtEnd === -1) break;
    const raw = html.slice(lt, gtEnd);
    const nameMatch = /^<\s*(\/?)\s*([a-zA-Z!][a-zA-Z0-9:-]*)/.exec(raw);
    if (nameMatch) {
      const isClose = nameMatch[1] === "/";
      const name = nameMatch[2].toLowerCase();
      tags.push({ name, isClose, start: lt, end: gtEnd });
      if (!isClose && RAW_TEXT_TAGS.has(name) && !raw.endsWith("/>")) {
        const closeRe = new RegExp(`<\\/\\s*${name}\\s*>`, "ig");
        closeRe.lastIndex = gtEnd;
        const closeMatch = closeRe.exec(html);
        if (!closeMatch) break;
        i = closeMatch.index + closeMatch[0].length;
        continue;
      }
    }
    i = gtEnd;
  }
  return tags;
}

/**
 * Find a markup-safe insertion offset near the start of an HTML document:
 * 1. Immediately after the first real `<head>` open tag.
 * 2. Else immediately after the first real `<html>` open tag.
 * 3. Else immediately after a leading `<!doctype ...>` (and any immediately following
 *    `<meta name="color-scheme" ...>` tag so existing color-scheme invariants hold).
 * 4. Else `0`.
 */
function findSafeBridgeInsertionIndex(html, tags = scanMarkupTags(html)) {
  const headOpen = tags.find((t) => !t.isClose && t.name === "head");
  if (headOpen) return headOpen.end;
  const htmlOpen = tags.find((t) => !t.isClose && t.name === "html");
  if (htmlOpen) return htmlOpen.end;
  const doctype = tags.find((t) => !t.isClose && t.name === "!doctype");
  if (doctype) {
    const afterDoctype = html.slice(doctype.end);
    const metaMatch = COLOR_SCHEME_META_RE.exec(afterDoctype);
    if (metaMatch) return doctype.end + metaMatch[0].length;
    return doctype.end;
  }
  return 0;
}

function escapeHtmlAttr(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function hasRealBaseTag(tags) {
  return tags.some((t) => !t.isClose && t.name === "base");
}

/**
 * Inject the `t3-thread://` click interceptor script into an HTML `srcDoc` string.
 * Inserts near the document start in real markup (never inside HTML comments or
 * `<script>`/`<style>` blocks). Idempotent if already present.
 */
export function injectHtmlRenderThreadLinkBridge(
  html,
  { mode = "t3:open_thread", baseHref = null } = {},
) {
  if (typeof html !== "string" || !html) return html;
  if (html.includes(BRIDGE_MARKER)) return html;

  const tags = scanMarkupTags(html);
  const insertAt = findSafeBridgeInsertionIndex(html, tags);
  const script = mode === "ui/open-link"
    ? HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT
    : HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT;
  let prefix = "";
  if (typeof baseHref === "string" && baseHref.trim() && !hasRealBaseTag(tags)) {
    prefix = `<base href="${escapeHtmlAttr(baseHref.trim())}">`;
  }
  return `${html.slice(0, insertAt)}${prefix}${script}${html.slice(insertAt)}`;
}

/**
 * Return true when `src` is a same-origin URL (or `t3code://app` desktop bootstrap URL)
 * that can safely be fetched client-side with `credentials: "same-origin"`.
 */
export function isSameOriginHtmlRenderSrc(src, baseHref = globalThis.window?.location?.href) {
  if (typeof src !== "string" || !src.trim()) return false;
  if (typeof baseHref !== "string" || !baseHref.trim()) return false;
  let base;
  let target;
  try {
    base = new URL(baseHref);
    target = new URL(src, base);
  } catch {
    return false;
  }
  if (target.protocol === "http:" || target.protocol === "https:") {
    return target.origin !== "null" && target.origin === base.origin;
  }
  if (base.protocol === "t3code:" && base.host === "app") {
    return target.protocol === "t3code:" && target.host === "app";
  }
  return false;
}

/**
 * Fetch a same-origin `html_render` document and inject the `ui/open-link`
 * `t3-thread://` click interceptor. Returns `null` on cross-origin, non-HTML,
 * non-2xx, or network errors so the caller falls back cleanly to `src`.
 */
export async function fetchHtmlRenderSrcDoc(
  src,
  {
    fetchImpl = globalThis.fetch,
    baseHref = globalThis.window?.location?.href,
    signal = undefined,
  } = {},
) {
  if (typeof fetchImpl !== "function") return null;
  if (!isSameOriginHtmlRenderSrc(src, baseHref)) return null;
  const resolvedUrl = new URL(src, baseHref).href;
  try {
    const response = await fetchImpl(resolvedUrl, {
      credentials: "same-origin",
      signal,
    });
    if (!response || !response.ok) return null;
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (contentType && !/\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
      return null;
    }
    const html = await response.text();
    if (typeof html !== "string" || !html) return null;
    return injectHtmlRenderThreadLinkBridge(html, {
      mode: "ui/open-link",
      baseHref: resolvedUrl,
    });
  } catch {
    return null;
  }
}

/**
 * React wrapper for upstream `html_render` iframes (`pageScrollController-*.js`).
 * Upgrades same-origin `src` URLs to `srcDoc` with the injected `t3-thread://`
 * click interceptor while keeping the exact same `sandbox` attribute.
 * Falls back cleanly to `src` unchanged if fetching fails or is cross-origin.
 */
export function HtmlRenderThreadLinkIframe({
  React,
  jsx,
  iframeRef,
  src,
  title,
  sandbox = "allow-scripts allow-forms",
  allow,
  loading,
  onLoad,
  className,
  style,
}) {
  const [resolved, setResolved] = React.useState(() => {
    const canUpgrade = isSameOriginHtmlRenderSrc(src);
    return { src, srcDoc: null, fallback: !canUpgrade };
  });

  React.useEffect(() => {
    if (!isSameOriginHtmlRenderSrc(src)) {
      setResolved({ src, srcDoc: null, fallback: true });
      return undefined;
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let active = true;
    setResolved({ src, srcDoc: null, fallback: false });
    void fetchHtmlRenderSrcDoc(src, {
      signal: controller ? controller.signal : undefined,
    }).then((srcDoc) => {
      if (!active) return;
      if (srcDoc) {
        setResolved({ src, srcDoc, fallback: false });
      } else {
        setResolved({ src, srcDoc: null, fallback: true });
      }
    });
    return () => {
      active = false;
      controller?.abort();
    };
  }, [src]);

  const current = resolved.src === src
    ? resolved
    : { src, srcDoc: null, fallback: !isSameOriginHtmlRenderSrc(src) };

  const iframeProps = {
    ref: iframeRef,
    title,
    sandbox,
    allow,
    loading,
    onLoad,
    className,
    style,
  };
  if (current.srcDoc !== null) {
    iframeProps.srcDoc = current.srcDoc;
  } else if (current.fallback) {
    iframeProps.src = src;
  }

  return jsx("iframe", iframeProps);
}

function isOpaqueSandboxedFrame(frame) {
  if (!frame) return false;
  if (typeof frame.sandbox?.contains === "function") {
    return Boolean(frame.sandbox.contains("allow-scripts") && !frame.sandbox.contains("allow-same-origin"));
  }
  const attr = typeof frame.sandbox === "string"
    ? frame.sandbox
    : typeof frame.getAttribute === "function"
      ? frame.getAttribute("sandbox")
      : null;
  if (typeof attr !== "string") return false;
  const tokens = new Set(attr.trim().split(/\s+/).filter(Boolean));
  return tokens.has("allow-scripts") && !tokens.has("allow-same-origin");
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Intercept JSON-RPC 2.0 `ui/open-link` messages from upstream T3 `html_render`
 * iframes when the requested URL uses the `t3-thread://` scheme.
 *
 * Returns `true` when the message was consumed (including invalid/malformed
 * `t3-thread://` URLs so they never fall through to `openExternal`/`window.open`).
 * Returns `false` for non-`ui/open-link` messages, unverified sources, or non-`t3-thread://` URLs.
 */
export function handleHtmlRenderOpenLinkMessage(
  event,
  frame,
  { openThread = undefined, ackFn = null } = {},
) {
  if (!event || !frame) return false;
  const contentWindow = frame.contentWindow;
  if (!contentWindow || event.source !== contentWindow) return false;
  if (isOpaqueSandboxedFrame(frame) && event.origin !== undefined && event.origin !== "null") {
    return false;
  }

  const data = event.data;
  if (!isPlainObject(data)) return false;
  const { jsonrpc, id, method, params } = data;
  if (jsonrpc !== "2.0" || method !== "ui/open-link") return false;
  if (typeof id !== "string" && (typeof id !== "number" || !Number.isFinite(id))) return false;
  if (!isPlainObject(params)) return false;

  const rawUrl = params.url;
  if (!isT3ThreadSchemeHref(rawUrl)) return false;

  const trimmed = rawUrl.trim();
  const normalised = `${T3_THREAD_SCHEME_PREFIX}${trimmed.slice(T3_THREAD_SCHEME_PREFIX.length)}`;
  const parsed = parseT3ThreadHref(normalised);
  if (parsed.ok) {
    const handler = openThread === undefined ? getHostOpenThreadHandler() : openThread;
    if (typeof handler === "function") {
      try {
        handler({
          environmentId: parsed.environmentId,
          threadId: parsed.threadId,
        });
      } catch {
        // Swallow handler errors so the guest iframe still receives its ack.
      }
    }
  }

  if (typeof ackFn === "function" && typeof contentWindow.postMessage === "function") {
    try {
      contentWindow.postMessage(ackFn(id), "*");
    } catch {
      // Ignore postMessage errors during iframe teardown.
    }
  }

  return true;
}
