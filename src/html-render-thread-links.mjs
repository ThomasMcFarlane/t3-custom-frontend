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
  const isOpenLink = mode === "ui/open-link";
  const postExpr = isOpenLink
    ? 'window.parent.postMessage({jsonrpc:"2.0",id:"t3-thread-link-"+(++seq),method:"ui/open-link",params:{url:trimmed,metaKey:Boolean(e.metaKey),ctrlKey:Boolean(e.ctrlKey)}},"*")'
    : 'window.parent.postMessage({type:"t3:open_thread",href:trimmed},"*")';
  const originGuard = isOpenLink
    ? [
        "try{",
        'if(window.origin!=="null"||window.self===window.top){',
        'try{URL.revokeObjectURL(location.href.split("#")[0]);}catch(_){}',
        "try{window.stop();}catch(_){}",
        'try{location.replace("about:blank");}catch(_){}',
        'try{document.open();document.write("");document.close();}catch(_){}',
        "return;",
        "}",
        "}catch(_){",
        "try{window.stop();}catch(__){}",
        'try{location.replace("about:blank");}catch(__){}',
        "return;",
        "}",
      ].join("")
    : "";
  const hashListener = isOpenLink
    ? [
        'if(typeof window.addEventListener==="function"){',
        'window.addEventListener("click",function(e){',
        "if(e.defaultPrevented||e.button!==0)return;",
        "var t=e.target;",
        'if(!t||typeof t.closest!=="function")return;',
        'var a=t.closest("a[href]");',
        "if(!a)return;",
        'var href=a.getAttribute("href");',
        'if(typeof href!=="string")return;',
        "var trimmed=href.trim();",
        'if(trimmed.toLowerCase().indexOf("t3-thread://")===0)return;',
        'var isHashOnly=trimmed.charAt(0)==="#";',
        'var hashStr="";',
        "var isSameDocHash=isHashOnly;",
        "if(isHashOnly){hashStr=trimmed.slice(1);}",
        "else{try{",
        "var curUrl=new URL(window.location.href);",
        "var resUrl=new URL(trimmed,curUrl.href);",
        'if(resUrl.hash&&resUrl.href.split("#",1)[0]===curUrl.href.split("#",1)[0]){isSameDocHash=true;hashStr=resUrl.hash.slice(1);}',
        "}catch(_){}}",
        "if(!isSameDocHash)return;",
        "e.preventDefault();",
        'if(!hashStr||hashStr.toLowerCase()==="top"){try{window.scrollTo(0,0);}catch(_){}return;}',
        "var targetId=hashStr;",
        "try{targetId=decodeURIComponent(hashStr);}catch(_){}",
        "var el=null;",
        "try{el=document.getElementById(targetId);}catch(_){}",
        'if(!el&&typeof document.getElementsByName==="function"){try{var named=document.getElementsByName(targetId);if(named&&named.length>0)el=named[0];}catch(_){}}',
        'if(el&&typeof el.scrollIntoView==="function"){try{el.scrollIntoView({block:"start"});}catch(_){}}',
        "},false);",
        "}",
      ].join("")
    : "";
  return [
    "<script>(function(){",
    originGuard,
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
    hashListener,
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

// Raw-text elements in HTML are never self-closing (e.g. `<script/>` still opens a script block).
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "iframe", "noscript", "xmp"]);
const INERT_NESTABLE_TAGS = new Set(["template"]);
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
 * Scan real HTML markup tokens while skipping HTML comments (`<!-- ... -->`),
 * raw-text / inert elements (`<script>`, `<style>`, `<textarea>`, `<title>`,
 * `<iframe>`, `<noscript>`, `<xmp>`), and nestable `<template>` subtrees.
 */
function scanMarkupTags(html) {
  const tags = [];
  let i = 0;
  let templateDepth = 0;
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
      if (INERT_NESTABLE_TAGS.has(name)) {
        if (isClose) {
          if (templateDepth > 0) templateDepth -= 1;
        } else {
          templateDepth += 1;
        }
        i = gtEnd;
        continue;
      }
      if (templateDepth > 0) {
        i = gtEnd;
        continue;
      }
      tags.push({ name, isClose, start: lt, end: gtEnd });
      // HTML raw-text elements are never self-closing; always skip to the matching end tag.
      if (!isClose && RAW_TEXT_TAGS.has(name)) {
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

/**
 * Find the leading insertion offset for the opaque-origin guard in `blob:` documents.
 * Uses only a strict leading-doctype match (never `scanMarkupTags`) so malformed
 * doctypes, processing instructions, comments, or bogus tags cannot smuggle a
 * `<script>` ahead of the guard.
 */
function findLeadingGuardInsertionIndex(html) {
  return /^[\t\n\f\r ]*<!doctype[^>]*>/i.exec(html)?.[0].length ?? 0;
}

/**
 * Inject the `t3-thread://` click interceptor script into an HTML string.
 * - For `mode: "ui/open-link"` (`blob:` `html_render` iframes), injects right after
 *   a leading `<!doctype ...>` (or offset `0`) without using `scanMarkupTags` so
 *   no guest `<script>` can execute before the guard. Idempotency only skips when
 *   `html.startsWith(script, insertAt)`.
 * - For `mode: "t3:open_thread"` (`srcDoc` widget cards), inserts near the start
 *   in real markup (after `<head>`, `<html>`, or `<!doctype>` + color-scheme meta).
 * Never injects inside HTML comments, raw-text/inert blocks (`<script>`, `<style>`,
 * `<iframe>`, `<noscript>`, `<textarea>`, `<title>`, `<xmp>`), or `<template>` subtrees.
 * Does NOT inject `<base>`. Idempotent if already present.
 */
export function injectHtmlRenderThreadLinkBridge(
  html,
  { mode = "t3:open_thread" } = {},
) {
  if (typeof html !== "string" || !html) return html;
  const isOpenLink = mode === "ui/open-link";
  const script = isOpenLink
    ? HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT
    : HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT;

  if (isOpenLink) {
    const insertAt = findLeadingGuardInsertionIndex(html);
    if (html.startsWith(script, insertAt)) return html;
    return `${html.slice(0, insertAt)}${script}${html.slice(insertAt)}`;
  }

  if (html.includes(script)) return html;
  const tags = scanMarkupTags(html);
  const insertAt = findSafeBridgeInsertionIndex(html, tags);
  return `${html.slice(0, insertAt)}${script}${html.slice(insertAt)}`;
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
 * Extract the fragment (including leading `#`) from a URL string, or `""` if absent.
 */
function extractUrlHash(src) {
  if (typeof src !== "string") return "";
  const idx = src.indexOf("#");
  return idx === -1 ? "" : src.slice(idx);
}

/**
 * Fetch a same-origin `html_render` document, inject the `ui/open-link`
 * `t3-thread://` click interceptor (without adding `<base>`), and return a
 * `{ blobUrl, url }` where `url = blobUrl + originalHash`.
 *
 * Returns `null` if `URL.createObjectURL`/`Blob` is unavailable, `src` is
 * cross-origin, response is non-2xx/non-HTML, or fetch fails so the caller
 * falls back cleanly to the original `src`.
 */
export async function fetchHtmlRenderBlobUrl(
  src,
  {
    fetchImpl = globalThis.fetch,
    baseHref = globalThis.window?.location?.href,
    signal = undefined,
    urlImpl = globalThis.URL,
    BlobImpl = globalThis.Blob,
  } = {},
) {
  if (typeof fetchImpl !== "function") return null;
  if (typeof urlImpl?.createObjectURL !== "function") return null;
  if (typeof BlobImpl !== "function") return null;
  if (!isSameOriginHtmlRenderSrc(src, baseHref)) return null;

  const parsed = new URL(src, baseHref);
  const hash = extractUrlHash(src);
  const fetchUrl = parsed.href.split("#", 1)[0];

  try {
    const response = await fetchImpl(fetchUrl, {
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
    const injected = injectHtmlRenderThreadLinkBridge(html, { mode: "ui/open-link" });
    const blob = new BlobImpl([injected], { type: "text/html;charset=utf-8" });
    const blobUrl = urlImpl.createObjectURL(blob);
    if (typeof blobUrl !== "string" || !blobUrl) return null;
    return { blobUrl, url: `${blobUrl}${hash}` };
  } catch {
    return null;
  }
}

function safeRevokeObjectURL(blobUrl, urlImpl = globalThis.URL) {
  if (typeof blobUrl !== "string" || !blobUrl) return;
  if (typeof urlImpl?.revokeObjectURL !== "function") return;
  try {
    urlImpl.revokeObjectURL(blobUrl);
  } catch {
    // Ignore revoke failures during teardown.
  }
}

function canUseBlobUpgrade(src, baseHref = globalThis.window?.location?.href) {
  return (
    typeof globalThis.URL?.createObjectURL === "function"
    && typeof globalThis.Blob === "function"
    && isSameOriginHtmlRenderSrc(src, baseHref)
  );
}

/**
 * React wrapper for upstream `html_render` iframes (`pageScrollController-*.js`).
 * Upgrades same-origin `src` URLs to a `blob:` URL with the original `#hash`
 * fragment preserved and the `t3-thread://` click interceptor injected, keeping
 * the exact same `sandbox` attribute. Revokes `blob:` URLs cleanly on `src`
 * change, unmount, or late resolution after cancellation.
 * Falls back cleanly to `src` unchanged if fetching fails, is cross-origin, or
 * `URL.createObjectURL` is unavailable.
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
    const canUpgrade = canUseBlobUpgrade(src);
    return { src, url: canUpgrade ? null : src, fallback: !canUpgrade };
  });

  React.useEffect(() => {
    if (!canUseBlobUpgrade(src)) {
      setResolved({ src, url: src, fallback: true });
      return undefined;
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let active = true;
    let ownedBlobUrl = null;
    setResolved({ src, url: null, fallback: false });

    void fetchHtmlRenderBlobUrl(src, {
      signal: controller ? controller.signal : undefined,
    }).then((result) => {
      if (!active) {
        if (result?.blobUrl) safeRevokeObjectURL(result.blobUrl);
        return;
      }
      if (result?.url) {
        ownedBlobUrl = result.blobUrl;
        setResolved({ src, url: result.url, fallback: false });
      } else {
        setResolved({ src, url: src, fallback: true });
      }
    });

    return () => {
      active = false;
      controller?.abort();
      if (ownedBlobUrl) {
        safeRevokeObjectURL(ownedBlobUrl);
        ownedBlobUrl = null;
      }
    };
  }, [src]);

  const current = resolved.src === src
    ? resolved
    : { src, url: canUseBlobUpgrade(src) ? null : src, fallback: !canUseBlobUpgrade(src) };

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
  if (current.url !== null) {
    iframeProps.src = current.url;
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
