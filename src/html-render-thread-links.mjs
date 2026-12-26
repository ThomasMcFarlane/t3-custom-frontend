import { getHostOpenThreadHandler, parseT3ThreadHref } from "./t3-composer-bridge.mjs";

const T3_THREAD_SCHEME_PREFIX = "t3-thread://";

/**
 * Returns true when `rawHref` starts with `t3-thread://` (case-insensitive, trimmed).
 */
export function isT3ThreadSchemeHref(rawHref) {
  if (typeof rawHref !== "string") return false;
  return rawHref.trim().toLowerCase().startsWith(T3_THREAD_SCHEME_PREFIX);
}

/**
 * Self-contained click interceptor injected into `srcDoc` html_render iframes.
 * Captures left-clicks on `<a href="t3-thread://...">`, prevents default navigation,
 * and posts `{ type: "t3:open_thread", href }` to `window.parent`.
 * Normal `http(s)://`, `#anchor`, and other links keep their default behaviour.
 */
export const HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT = [
  "<script>(function(){",
  'if(window.__t3ThreadLinkBridgeInstalled)return;',
  "window.__t3ThreadLinkBridgeInstalled=true;",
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
  'try{if(window.parent&&window.parent!==window){window.parent.postMessage({type:"t3:open_thread",href:trimmed},"*");}}catch(_){}',
  "},true);",
  "})();</script>",
].join("");

const BODY_CLOSE_TAG_PATTERN = /<\/body\s*>/i;
const HEAD_CLOSE_TAG_PATTERN = /<\/head\s*>/i;

/**
 * Inject the `t3-thread://` click interceptor script into an HTML `srcDoc` string.
 * Idempotent if the bridge marker is already present.
 */
export function injectHtmlRenderThreadLinkBridge(html) {
  if (typeof html !== "string" || !html) return html;
  if (html.includes("__t3ThreadLinkBridgeInstalled")) return html;
  const bodyClose = BODY_CLOSE_TAG_PATTERN.exec(html);
  if (bodyClose) {
    return `${html.slice(0, bodyClose.index)}${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}${html.slice(bodyClose.index)}`;
  }
  const headClose = HEAD_CLOSE_TAG_PATTERN.exec(html);
  if (headClose) {
    return `${html.slice(0, headClose.index)}${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}${html.slice(headClose.index)}`;
  }
  return `${html}${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}`;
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
