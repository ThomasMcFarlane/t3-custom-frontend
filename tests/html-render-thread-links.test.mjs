import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import {
  HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT,
  HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT,
  HtmlRenderThreadLinkIframe,
  fetchHtmlRenderBlobUrl,
  handleHtmlRenderOpenLinkMessage,
  injectHtmlRenderThreadLinkBridge,
  isSameOriginHtmlRenderSrc,
  isT3ThreadSchemeHref,
} from "../src/html-render-thread-links.mjs";
import { createMomentoBridge } from "../src/momento-bridge.mjs";

function extractInlineScriptSource(tag) {
  const match = /^<script>([\s\S]*)<\/script>$/.exec(tag);
  assert.ok(match, "bridge script must be wrapped in <script>...</script>");
  return match[1];
}

function createIframeBridgeHarness(
  scriptTag = HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT,
  {
    withUpstreamGuest = false,
    locationHref = "blob:https://t3.example.com/11111111-2222-3333-4444-555555555555",
    origin = "null",
    topLevel = false,
    elementsById = {},
    elementsByName = {},
  } = {},
) {
  const listeners = [];
  const posted = [];
  const attrs = new Map();
  const scrollToCalls = [];
  const revokedUrls = [];
  const replacedUrls = [];
  let stopCalls = 0;
  let docCleared = false;
  let scrollIntoViewCalls = 0;
  let elScrollIntoViewCalls = 0;
  let scrollIntoViewContained = false;
  let lastScrolledElId = null;
  let lastScrollBlock = null;

  const fakeParent = {
    postMessage(message, targetOrigin) {
      posted.push({ message: structuredClone(message), targetOrigin });
    },
  };
  const parsedLoc = new URL(locationHref);
  const fakeLocation = Object.assign(parsedLoc, {
    replace(url) {
      replacedUrls.push(url);
    },
  });
  const fakeDocEl = {
    dataset: {},
    setAttribute(name, val) {
      attrs.set(name, val);
    },
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
  };
  const fakeWindow = {
    origin,
    parent: topLevel ? null : fakeParent,
    location: fakeLocation,
    addEventListener(type, fn, capture) {
      listeners.push({ type, fn, capture: Boolean(capture), target: "window" });
    },
    scrollTo(x, y) {
      scrollToCalls.push([x, y]);
    },
    stop() {
      stopCalls += 1;
    },
  };
  fakeWindow.self = fakeWindow;
  fakeWindow.top = topLevel ? fakeWindow : fakeParent;
  if (topLevel) fakeWindow.parent = fakeWindow;

  const makeTargetEl = (id) => ({
    id,
    scrollIntoView(opts) {
      elScrollIntoViewCalls += 1;
      lastScrolledElId = id;
      lastScrollBlock = opts?.block ?? null;
      scrollIntoViewContained = opts?.block === "nearest";
    },
  });

  const fakeDocument = {
    documentElement: fakeDocEl,
    addEventListener(type, fn, capture) {
      listeners.push({ type, fn, capture: Boolean(capture), target: "document" });
    },
    getElementById(id) {
      return Object.prototype.hasOwnProperty.call(elementsById, id)
        ? makeTargetEl(elementsById[id])
        : null;
    },
    getElementsByName(name) {
      return Object.prototype.hasOwnProperty.call(elementsByName, name)
        ? [makeTargetEl(elementsByName[name])]
        : [];
    },
    open() {},
    write(html) {
      if (html === "") docCleared = true;
    },
    close() {},
  };
  const FakeURL = Object.assign(function FakeURL(...args) {
    return new URL(...args);
  }, {
    revokeObjectURL(url) {
      revokedUrls.push(url);
    },
  });
  const context = vm.createContext({
    window: fakeWindow,
    document: fakeDocument,
    location: fakeLocation,
    URL: FakeURL,
    URLSearchParams,
  });
  const source = extractInlineScriptSource(scriptTag);
  vm.runInContext(source, context);

  if (withUpstreamGuest) {
    // Mirrors upstream 0.1.19 html_render guest script behaviour:
    // - reads location.hash flags: t3-theme=..., t3-inert-links, t3-contain-scroll
    // - treats href resolving to location.href (ignoring fragment) as in-page anchor
    // - blocks mailto:/non-web schemes when t3-inert-links is set
    // - posts ui/open-link only for /^https?:$/
    vm.runInContext(
      `(function(){
        var rawHash = (window.location.hash || "").replace(/^#/, "");
        var flags = new URLSearchParams(rawHash);
        var theme = flags.get("t3-theme");
        if (theme) document.documentElement.setAttribute("data-t3-theme", theme);
        var inertLinks = flags.has("t3-inert-links");
        var containScroll = flags.has("t3-contain-scroll");
        window.__t3ContainScroll = containScroll;
        window.__t3InertLinks = inertLinks;
        function stripHash(u){ return u.split("#", 1)[0]; }
        document.addEventListener("click", function(e){
          if (e.defaultPrevented || e.button !== 0) return;
          var a = e.target && typeof e.target.closest === "function" ? e.target.closest("a[href]") : null;
          if (!a) return;
          var raw = a.getAttribute("href");
          var resolved;
          try { resolved = new URL(raw, window.location.href); } catch (_) { return; }
          if (stripHash(resolved.href) === stripHash(window.location.href) && resolved.hash) {
            if (typeof a.scrollIntoView === "function") a.scrollIntoView({ block: containScroll ? "nearest" : "start" });
            return;
          }
          if (!/^https?:$/.test(resolved.protocol)) {
            if (inertLinks) e.preventDefault();
            return;
          }
          e.preventDefault();
          window.parent.postMessage({
            jsonrpc: "2.0",
            id: "guest-1",
            method: "ui/open-link",
            params: { url: resolved.href, metaKey: Boolean(e.metaKey), ctrlKey: Boolean(e.ctrlKey) }
          }, "*");
        }, false);
      })();`,
      context,
    );
  }

  function dispatchClick({
    href,
    button = 0,
    defaultPrevented = false,
    useAnchor = true,
    metaKey = false,
    ctrlKey = false,
  }) {
    let prevented = false;
    let stopped = false;
    const anchor = useAnchor
      ? {
          getAttribute(name) {
            return name === "href" ? href : null;
          },
          scrollIntoView(opts) {
            scrollIntoViewCalls += 1;
            scrollIntoViewContained = opts?.block === "nearest";
          },
        }
      : null;
    const event = {
      button,
      metaKey,
      ctrlKey,
      get defaultPrevented() {
        return prevented || defaultPrevented;
      },
      target: {
        closest(selector) {
          return selector === "a[href]" ? anchor : null;
        },
      },
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    };
    const captureListeners = listeners.filter((l) => l.capture);
    const docBubbleListeners = listeners.filter((l) => !l.capture && l.target !== "window");
    const winBubbleListeners = listeners.filter((l) => !l.capture && l.target === "window");
    for (const listener of captureListeners) {
      if (listener.type === "click") listener.fn(event);
    }
    if (!stopped) {
      for (const listener of docBubbleListeners) {
        if (listener.type === "click") listener.fn(event);
      }
    }
    if (!stopped) {
      for (const listener of winBubbleListeners) {
        if (listener.type === "click") listener.fn(event);
      }
    }
    return {
      prevented,
      stopped,
      scrollIntoViewCalls,
      elScrollIntoViewCalls,
      scrollIntoViewContained,
      lastScrolledElId,
      lastScrollBlock,
    };
  }

  return {
    listeners,
    posted,
    fakeWindow,
    fakeDocEl,
    context,
    source,
    scrollToCalls,
    revokedUrls,
    replacedUrls,
    get stopCalls() { return stopCalls; },
    get docCleared() { return docCleared; },
    dispatchClick,
  };
}

test("isT3ThreadSchemeHref matches only t3-thread:// scheme (case-insensitive, trimmed)", () => {
  assert.equal(isT3ThreadSchemeHref("t3-thread://v2/hq0/thread-1"), true);
  assert.equal(isT3ThreadSchemeHref("  T3-THREAD://v2/hq1/abc  "), true);
  assert.equal(isT3ThreadSchemeHref("https://example.com"), false);
  assert.equal(isT3ThreadSchemeHref("http://example.com"), false);
  assert.equal(isT3ThreadSchemeHref("javascript:alert(1)"), false);
  assert.equal(isT3ThreadSchemeHref("data:text/html,<h1>x</h1>"), false);
  assert.equal(isT3ThreadSchemeHref("file:///etc/passwd"), false);
  assert.equal(isT3ThreadSchemeHref("#anchor"), false);
  assert.equal(isT3ThreadSchemeHref(""), false);
  assert.equal(isT3ThreadSchemeHref(null), false);
});

test("injectHtmlRenderThreadLinkBridge injects safely near start, skips <base>, and is idempotent", () => {
  const full = "<!doctype html><html><head><title>t</title></head><body><a href='x'>hi</a></body></html>";
  const injected = injectHtmlRenderThreadLinkBridge(full);
  assert.ok(injected.includes(`<head>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}<title>t</title>`));
  assert.ok(!/<base\b/i.test(injected));
  assert.equal(injectHtmlRenderThreadLinkBridge(injected), injected);

  const htmlNoHead = "<html><body><p>hi</p></body></html>";
  assert.equal(
    injectHtmlRenderThreadLinkBridge(htmlNoHead),
    `<html>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}<body><p>hi</p></body></html>`,
  );

  const doctypeWithMeta = '<!doctype html><meta name="color-scheme" content="light dark"><div>Body</div>';
  const injectedMeta = injectHtmlRenderThreadLinkBridge(doctypeWithMeta);
  assert.ok(
    injectedMeta.startsWith(`<!doctype html><meta name="color-scheme" content="light dark">${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}<div>Body</div>`),
  );

  const fragment = "<p>hello</p>";
  assert.equal(injectHtmlRenderThreadLinkBridge(fragment), `${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}<p>hello</p>`);

  assert.equal(injectHtmlRenderThreadLinkBridge(""), "");
  assert.equal(injectHtmlRenderThreadLinkBridge(null), null);
});

test("injectHtmlRenderThreadLinkBridge skips comments, raw-text tags, self-closing <script/>, and inert subtrees", () => {
  // Script string literal containing </body> must stay intact.
  const scriptWithBodyClose = '<!doctype html><html><body><script>const t="<p></p></body>";window.x=t;</script></body></html>';
  const injectedScript = injectHtmlRenderThreadLinkBridge(scriptWithBodyClose);
  assert.ok(injectedScript.includes('const t="<p></p></body>";window.x=t;'));
  assert.ok(injectedScript.startsWith(`<!doctype html><html>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}<body>`));

  // HTML comment containing </body> and <head> must be skipped completely.
  const commentedTags = "<!-- </body> <head> --><html><head><meta charset='utf-8'></head><body>ok</body></html>";
  const injectedComment = injectHtmlRenderThreadLinkBridge(commentedTags);
  assert.ok(injectedComment.startsWith("<!-- </body> <head> --><html><head>"));
  assert.ok(injectedComment.includes(`<head>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}<meta charset='utf-8'>`));
  assert.ok(!injectedComment.includes(`<!-- ${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}`));

  // <style> raw text containing <head> must be skipped.
  const styleWithHead = "<style>/* <head> */</style><html><head></head><body>ok</body></html>";
  const injectedStyle = injectHtmlRenderThreadLinkBridge(styleWithHead);
  assert.ok(injectedStyle.startsWith("<style>/* <head> */</style><html><head>"));
  assert.ok(injectedStyle.includes(`<head>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}</head>`));

  // <script/> is NOT self-closing in HTML; <head> inside it must be skipped.
  const selfClosingScript = "<script/>var s='<head>';</script><html><head></head><body>ok</body></html>";
  const injectedSelfClose = injectHtmlRenderThreadLinkBridge(selfClosingScript);
  assert.ok(injectedSelfClose.startsWith("<script/>var s='<head>';</script><html><head>"));
  assert.ok(injectedSelfClose.includes(`<head>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}</head>`));

  // Nested <template>, <iframe>, <noscript>, and <xmp> subtrees must be skipped.
  const inertSubtrees =
    "<template><head><template><head></head></template></head></template>"
    + "<iframe><head></head></iframe>"
    + "<noscript><head></head></noscript>"
    + "<xmp><head></head></xmp>"
    + "<html><head><title>real</title></head><body>ok</body></html>";
  const injectedInert = injectHtmlRenderThreadLinkBridge(inertSubtrees);
  assert.ok(injectedInert.includes(`<head>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}<title>real</title>`));
});

test("ui/open-link guard injects before any guest script and neutralises non-opaque / top-level loads", () => {
  // With <!doctype html>: guard lands immediately after doctype, before <head> and any <script>.
  const withDoctype = "<!doctype html><html><head><script>window.__ran=true;</script></head><body></body></html>";
  const injectedDoctype = injectHtmlRenderThreadLinkBridge(withDoctype, { mode: "ui/open-link" });
  assert.ok(
    injectedDoctype.startsWith(`<!doctype html>${HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT}<html><head><script>`),
  );
  assert.equal(injectHtmlRenderThreadLinkBridge(injectedDoctype, { mode: "ui/open-link" }), injectedDoctype);

  // Without <!doctype>: guard lands at offset 0, even before a leading <script> or <head>.
  const noDoctype = "<script>window.__ran=true;</script><html><head></head><body></body></html>";
  const injectedNoDoctype = injectHtmlRenderThreadLinkBridge(noDoctype, { mode: "ui/open-link" });
  assert.ok(injectedNoDoctype.startsWith(`${HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT}<script>`));

  // Leading HTML comment containing marker string cannot spoof idempotency.
  const spoofed = "<!-- __t3ThreadLinkBridgeInstalled --><script>window.__ran=true;</script>";
  const injectedSpoofed = injectHtmlRenderThreadLinkBridge(spoofed, { mode: "ui/open-link" });
  assert.ok(injectedSpoofed.startsWith(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT));

  // All parser-differential bypass prefixes must place the guard BEFORE every <script>.
  const bypassCases = [
    '<!doctype html "><script>window.__ran=true;</script>',
    '<?x "><script>window.__ran=true;</script>',
    "<!--><script>window.__ran=true;</script>",
    "<!-- x --!><script>window.__ran=true;</script>",
    "< template><script>window.__ran=true;</script>",
    `<!-- ${HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT} --><script>window.__ran=true;</script>`,
    `\t\n <!DOCTYPE html><script>window.__ran=true;</script>`,
  ];
  for (const sample of bypassCases) {
    const out = injectHtmlRenderThreadLinkBridge(sample, { mode: "ui/open-link" });
    const guardIdx = out.indexOf(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT);
    const guestScriptIdx = out.indexOf("<script>window.__ran=true;</script>");
    assert.ok(guardIdx !== -1, `guard missing for bypass: ${sample}`);
    assert.ok(guardIdx < guestScriptIdx, `guard must precede guest <script> for: ${sample}`);
    // Second pass is idempotent at the same insertion offset.
    assert.equal(injectHtmlRenderThreadLinkBridge(out, { mode: "ui/open-link" }), out);
  }

  // Non-opaque origin ("https://t3.example.com") triggers full kill sequence and installs no listener.
  const nonOpaque = createIframeBridgeHarness(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT, {
    locationHref: "blob:https://t3.example.com/non-opaque-1#t3-theme=dark",
    origin: "https://t3.example.com",
    topLevel: false,
  });
  assert.deepEqual(nonOpaque.revokedUrls, ["blob:https://t3.example.com/non-opaque-1"]);
  assert.equal(nonOpaque.stopCalls, 1);
  assert.deepEqual(nonOpaque.replacedUrls, ["about:blank"]);
  assert.equal(nonOpaque.docCleared, true);
  assert.equal(nonOpaque.listeners.length, 0);

  // Top-level load (self === top) even with opaque origin triggers full kill sequence.
  const topLevel = createIframeBridgeHarness(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT, {
    locationHref: "blob:https://t3.example.com/top-1#sec",
    origin: "null",
    topLevel: true,
  });
  assert.deepEqual(topLevel.revokedUrls, ["blob:https://t3.example.com/top-1"]);
  assert.equal(topLevel.stopCalls, 1);
  assert.deepEqual(topLevel.replacedUrls, ["about:blank"]);
  assert.equal(topLevel.docCleared, true);
  assert.equal(topLevel.listeners.length, 0);
});

test("regression: blob URL + fragment preserves all 5 upstream html_render guest behaviours", async () => {
  const createdBlobs = [];
  let blobSeq = 0;
  const fakeUrl = {
    createObjectURL(blob) {
      blobSeq += 1;
      createdBlobs.push(blob);
      return `blob:https://t3.example.com/mock-${blobSeq}`;
    },
    revokeObjectURL() {},
  };
  const result = await fetchHtmlRenderBlobUrl(
    "/api/att/99#t3-theme=dark&t3-inert-links&t3-contain-scroll",
    {
      baseHref: "https://t3.example.com/hq0/t-1",
      urlImpl: fakeUrl,
      BlobImpl: class FakeBlob {
        constructor(parts, opts) {
          this.text = parts.join("");
          this.type = opts?.type;
        }
      },
      fetchImpl: async () => ({
        ok: true,
        headers: { get: () => "text/html; charset=utf-8" },
        text: async () => "<!doctype html><html><head><title>R</title></head><body><a href='#sec'>toc</a></body></html>",
      }),
    },
  );
  assert.ok(result);
  assert.equal(result.blobUrl, "blob:https://t3.example.com/mock-1");
  assert.equal(result.url, "blob:https://t3.example.com/mock-1#t3-theme=dark&t3-inert-links&t3-contain-scroll");
  assert.equal(createdBlobs[0].type, "text/html;charset=utf-8");
  assert.ok(createdBlobs[0].text.includes(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT));
  assert.ok(!/<base\b/i.test(createdBlobs[0].text), "must NOT inject <base>");

  // Run the injected bridge + upstream guest script at the exact blob URL with fragments.
  const harness = createIframeBridgeHarness(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT, {
    withUpstreamGuest: true,
    locationHref: result.url,
    origin: "null",
    topLevel: false,
    elementsById: { sec: "sec", "my section": "my section" },
    elementsByName: { legacy: "legacy" },
  });

  // 1. #t3-theme=dark applies theme on first paint.
  assert.equal(harness.fakeDocEl.getAttribute("data-t3-theme"), "dark");
  // 2. #t3-contain-scroll and #t3-inert-links are active.
  assert.equal(harness.context.window.__t3ContainScroll, true);
  assert.equal(harness.context.window.__t3InertLinks, true);

  // 3. Clicking #sec, #top, #, decoded id, [name], and same-blob full URL scrolls in-page
  //    in bubble phase without blocking guest click handlers or calling stopPropagation.
  const anchorRes = harness.dispatchClick({ href: "#sec" });
  assert.equal(anchorRes.prevented, true);
  assert.equal(anchorRes.stopped, false);
  assert.equal(anchorRes.elScrollIntoViewCalls, 1);
  assert.equal(anchorRes.lastScrolledElId, "sec");
  assert.equal(anchorRes.lastScrollBlock, "start");
  assert.equal(harness.posted.length, 0);

  const decodedRes = harness.dispatchClick({ href: "#my%20section" });
  assert.equal(decodedRes.lastScrolledElId, "my section");
  const namedRes = harness.dispatchClick({ href: "#legacy" });
  assert.equal(namedRes.lastScrolledElId, "legacy");
  const fullBlobRes = harness.dispatchClick({ href: `${result.blobUrl}#sec` });
  assert.equal(fullBlobRes.prevented, true);
  assert.equal(fullBlobRes.stopped, false);
  assert.equal(fullBlobRes.lastScrolledElId, "sec");

  const topRes = harness.dispatchClick({ href: "#top" });
  assert.equal(topRes.prevented, true);
  assert.equal(topRes.stopped, false);
  assert.deepEqual(harness.scrollToCalls, [[0, 0]]);
  assert.equal(harness.posted.length, 0);

  // Guest handler calling return false / preventDefault() must NOT trigger bridge scroll.
  const beforeElScrollCalls = topRes.elScrollIntoViewCalls;
  const guestPreventedHash = harness.dispatchClick({ href: "#", defaultPrevented: true });
  assert.equal(guestPreventedHash.prevented, false);
  assert.equal(guestPreventedHash.stopped, false);
  assert.equal(harness.scrollToCalls.length, 1);

  const guestPreventedPanel = harness.dispatchClick({ href: "#sec", defaultPrevented: true });
  assert.equal(guestPreventedPanel.prevented, false);
  assert.equal(guestPreventedPanel.stopped, false);
  assert.equal(guestPreventedPanel.elScrollIntoViewCalls, beforeElScrollCalls);

  // Unhandled href="#" scrolls to top when no guest listener / t3-inert-links calls preventDefault().
  const noInertHarness = createIframeBridgeHarness(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT, {
    withUpstreamGuest: true,
    locationHref: result.blobUrl,
    origin: "null",
    topLevel: false,
  });
  const hashOnlyRes = noInertHarness.dispatchClick({ href: "#" });
  assert.equal(hashOnlyRes.prevented, true);
  assert.equal(hashOnlyRes.stopped, false);
  assert.deepEqual(noInertHarness.scrollToCalls, [[0, 0]]);
  assert.equal(noInertHarness.posted.length, 0);

  // 4. #t3-inert-links blocks mailto: and unsafe schemes without posting.
  for (const unsafe of ["mailto:test@example.com", "javascript:alert(1)", "data:text/html,hi"]) {
    const res = harness.dispatchClick({ href: unsafe });
    assert.equal(res.prevented, true, `should block ${unsafe} when t3-inert-links is set`);
  }
  assert.equal(harness.posted.length, 0);

  // 5. Clicking t3-thread://v2/... posts ui/open-link and navigates via handleHtmlRenderOpenLinkMessage.
  const iframePosted = [];
  const iframeWin = {
    postMessage(message, targetOrigin) {
      iframePosted.push({ message, targetOrigin });
    },
  };
  const frame = {
    contentWindow: iframeWin,
    sandbox: "allow-scripts allow-forms",
    getAttribute(name) {
      return name === "sandbox" ? this.sandbox : null;
    },
  };
  const opened = [];
  const ackFn = (id) => ({ jsonrpc: "2.0", id, result: {} });

  const t3Res = harness.dispatchClick({ href: "t3-thread://v2/hq0/thread-blob-e2e" });
  assert.equal(t3Res.prevented, true);
  assert.equal(t3Res.stopped, true);
  assert.equal(harness.posted.length, 1);
  assert.equal(harness.posted[0].message.method, "ui/open-link");
  assert.equal(harness.posted[0].message.params.url, "t3-thread://v2/hq0/thread-blob-e2e");

  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      { source: iframeWin, origin: "null", data: harness.posted[0].message },
      frame,
      {
        openThread: (target) => {
          opened.push(target);
          return { ok: true };
        },
        ackFn,
      },
    ),
    true,
  );
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: "thread-blob-e2e" }]);
  assert.equal(iframePosted.length, 1);

  // Bonus: clicking https:// still passes through to upstream guest script.
  const httpsRes = harness.dispatchClick({ href: "https://example.com/page" });
  assert.equal(httpsRes.prevented, true);
  assert.equal(httpsRes.stopped, false);
  assert.equal(harness.posted.length, 2);
  assert.equal(harness.posted[1].message.id, "guest-1");
});

test("HtmlRenderThreadLinkIframe upgrades same-origin src to blob URL, revokes on change/unmount/late-resolve, and falls back safely", async () => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  const origCreate = globalThis.URL.createObjectURL;
  const origRevoke = globalThis.URL.revokeObjectURL;

  const revoked = [];
  let blobSeq = 0;
  let pendingFetch = null;

  globalThis.window = { location: { href: "https://t3.example.com/hq0/t-1" } };
  globalThis.URL.createObjectURL = () => `blob:https://t3.example.com/lifecycle-${++blobSeq}`;
  globalThis.URL.revokeObjectURL = (url) => {
    revoked.push(url);
  };
  globalThis.fetch = () => new Promise((resolve) => {
    pendingFetch = resolve;
  });

  function createMiniReact() {
    let state;
    let effectFn = null;
    let cleanupFn = null;
    let lastDeps = null;
    const React = {
      useState(init) {
        if (state === undefined) state = typeof init === "function" ? init() : init;
        return [
          state,
          (next) => {
            state = typeof next === "function" ? next(state) : next;
          },
        ];
      },
      useEffect(fn, deps) {
        const changed = !lastDeps || !deps || deps.some((d, i) => d !== lastDeps[i]);
        if (changed) {
          if (typeof cleanupFn === "function") cleanupFn();
          effectFn = fn;
          lastDeps = deps;
        }
      },
    };
    return {
      React,
      render(props) {
        const out = HtmlRenderThreadLinkIframe({
          React,
          jsx: (type, p) => ({ type, props: p }),
          ...props,
        });
        if (effectFn) {
          const fn = effectFn;
          effectFn = null;
          cleanupFn = fn();
        }
        return out;
      },
      unmount() {
        if (typeof cleanupFn === "function") cleanupFn();
        cleanupFn = null;
      },
    };
  }

  try {
    const r = createMiniReact();
    // Initial render for src 1 starts fetch (no src yet while upgrading).
    const el1 = r.render({ src: "/api/att/1#t3-theme=light", title: "doc1", sandbox: "allow-scripts allow-forms" });
    assert.equal(el1.props.sandbox, "allow-scripts allow-forms");
    assert.equal(el1.props.src, undefined);

    // Resolve fetch 1 -> blob URL with fragment.
    pendingFetch({
      ok: true,
      headers: { get: () => "text/html" },
      text: async () => "<html><head></head><body>1</body></html>",
    });
    await new Promise((res) => setTimeout(res, 0));
    const el1Ready = r.render({ src: "/api/att/1#t3-theme=light", title: "doc1", sandbox: "allow-scripts allow-forms" });
    assert.equal(el1Ready.props.src, "blob:https://t3.example.com/lifecycle-1#t3-theme=light");

    // Change src -> revokes lifecycle-1.
    r.render({ src: "/api/att/2#t3-theme=dark", title: "doc2", sandbox: "allow-scripts allow-forms" });
    assert.deepEqual(revoked, ["blob:https://t3.example.com/lifecycle-1"]);

    // Unmount before fetch 2 resolves, then resolve fetch 2 -> late blob URL is revoked immediately!
    r.unmount();
    pendingFetch({
      ok: true,
      headers: { get: () => "text/html" },
      text: async () => "<html><head></head><body>2</body></html>",
    });
    await new Promise((res) => setTimeout(res, 0));
    assert.deepEqual(revoked, [
      "blob:https://t3.example.com/lifecycle-1",
      "blob:https://t3.example.com/lifecycle-2",
    ]);

    // When fetch fails, falls back cleanly to original src.
    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    const rFail = createMiniReact();
    rFail.render({ src: "/api/att/3#sec", title: "doc3", sandbox: "allow-scripts allow-forms" });
    await new Promise((res) => setTimeout(res, 0));
    const elFail = rFail.render({ src: "/api/att/3#sec", title: "doc3", sandbox: "allow-scripts allow-forms" });
    assert.equal(elFail.props.src, "/api/att/3#sec");
    rFail.unmount();

    // When URL.createObjectURL is unavailable, falls back immediately to original src.
    globalThis.URL.createObjectURL = undefined;
    const rNoBlob = createMiniReact();
    const elNoBlob = rNoBlob.render({ src: "/api/att/4#sec", title: "doc4", sandbox: "allow-scripts allow-forms" });
    assert.equal(elNoBlob.props.src, "/api/att/4#sec");
    rNoBlob.unmount();
  } finally {
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
    globalThis.URL.createObjectURL = origCreate;
    globalThis.URL.revokeObjectURL = origRevoke;
  }
});

test("isSameOriginHtmlRenderSrc and fetchHtmlRenderBlobUrl handle cross-origin and errors safely", async () => {
  assert.equal(isSameOriginHtmlRenderSrc("/api/att/1", "https://t3.example.com/hq0/t-1"), true);
  assert.equal(isSameOriginHtmlRenderSrc("https://t3.example.com/api/att/1", "https://t3.example.com/hq0/t-1"), true);
  assert.equal(isSameOriginHtmlRenderSrc("https://evil.example.com/att/1", "https://t3.example.com/hq0/t-1"), false);
  assert.equal(isSameOriginHtmlRenderSrc("t3code://app/att/1", "t3code://app/index.html"), true);
  assert.equal(isSameOriginHtmlRenderSrc("https://other.example/att/1", "t3code://app/index.html"), false);
  assert.equal(isSameOriginHtmlRenderSrc("javascript:alert(1)", "https://t3.example.com/"), false);

  let crossCalled = false;
  assert.equal(
    await fetchHtmlRenderBlobUrl("https://evil.example.com/att/1", {
      baseHref: "https://t3.example.com/",
      fetchImpl: async () => {
        crossCalled = true;
        return { ok: true, text: async () => "<p>x</p>" };
      },
    }),
    null,
  );
  assert.equal(crossCalled, false);

  assert.equal(
    await fetchHtmlRenderBlobUrl("/api/att/404", {
      baseHref: "https://t3.example.com/",
      fetchImpl: async () => ({ ok: false, headers: { get: () => "text/html" }, text: async () => "" }),
    }),
    null,
  );
  assert.equal(
    await fetchHtmlRenderBlobUrl("/api/att/bin", {
      baseHref: "https://t3.example.com/",
      fetchImpl: async () => ({ ok: true, headers: { get: () => "application/octet-stream" }, text: async () => "bin" }),
    }),
    null,
  );
  assert.equal(
    await fetchHtmlRenderBlobUrl("/api/att/err", {
      baseHref: "https://t3.example.com/",
      fetchImpl: async () => {
        throw new Error("network down");
      },
    }),
    null,
  );
});

test("handleHtmlRenderOpenLinkMessage verifies source, origin, scheme, and payload", () => {
  const posted = [];
  const contentWindow = {
    postMessage(message, targetOrigin) {
      posted.push({ message, targetOrigin });
    },
  };
  const frame = {
    contentWindow,
    sandbox: "allow-scripts allow-forms",
    getAttribute(name) {
      return name === "sandbox" ? this.sandbox : null;
    },
  };
  const opened = [];
  const openThread = (target) => {
    opened.push(target);
    return { ok: true };
  };
  const ackFn = (id) => ({ jsonrpc: "2.0", id, result: {} });

  // Valid t3-thread:// URL routes to openThread and posts ack.
  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      {
        source: contentWindow,
        origin: "null",
        data: {
          jsonrpc: "2.0",
          id: 7,
          method: "ui/open-link",
          params: { url: "t3-thread://v2/hq0/mcp%3Alaunch%3Aabc123" },
        },
      },
      frame,
      { openThread, ackFn },
    ),
    true,
  );
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: "mcp:launch:abc123" }]);
  assert.deepEqual(posted.at(-1), {
    targetOrigin: "*",
    message: { jsonrpc: "2.0", id: 7, result: {} },
  });

  // Case-insensitive trimmed URL works with string id.
  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      {
        source: contentWindow,
        origin: "null",
        data: {
          jsonrpc: "2.0",
          id: "req-2",
          method: "ui/open-link",
          params: { url: "  T3-Thread://v2/eu2/thread-99  ", metaKey: true },
        },
      },
      frame,
      { openThread, ackFn },
    ),
    true,
  );
  assert.deepEqual(opened.at(-1), { environmentId: "eu2", threadId: "thread-99" });

  // Wrong source is rejected.
  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      {
        source: {},
        origin: "null",
        data: {
          jsonrpc: "2.0",
          id: 8,
          method: "ui/open-link",
          params: { url: "t3-thread://v2/hq0/thread-1" },
        },
      },
      frame,
      { openThread, ackFn },
    ),
    false,
  );
  assert.equal(opened.length, 2);

  // Opaque sandboxed frame with non-"null" origin is rejected.
  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      {
        source: contentWindow,
        origin: "https://evil.example.com",
        data: {
          jsonrpc: "2.0",
          id: 9,
          method: "ui/open-link",
          params: { url: "t3-thread://v2/hq0/thread-1" },
        },
      },
      frame,
      { openThread, ackFn },
    ),
    false,
  );
  assert.equal(opened.length, 2);

  // Non-t3-thread:// schemes return false so upstream handles http(s) or rejects unsafe schemes.
  for (const url of [
    "https://example.com",
    "http://example.com",
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///etc/passwd",
    "#section",
  ]) {
    assert.equal(
      handleHtmlRenderOpenLinkMessage(
        {
          source: contentWindow,
          origin: "null",
          data: {
            jsonrpc: "2.0",
            id: 10,
            method: "ui/open-link",
            params: { url },
          },
        },
        frame,
        { openThread, ackFn },
      ),
      false,
      `should not intercept ${url}`,
    );
  }
  assert.equal(opened.length, 2);

  // Malformed t3-thread:// URLs are consumed (return true) without calling openThread, and still acked.
  for (const badUrl of [
    "t3-thread://invalid",
    "t3-thread://v2/hq0/../escape",
    "t3-thread://v2/mcp/thread-1",
    "t3-thread://v2/a:b/thread-1",
    "t3-thread://v2/hq0/%ZZ",
  ]) {
    const beforePosted = posted.length;
    assert.equal(
      handleHtmlRenderOpenLinkMessage(
        {
          source: contentWindow,
          origin: "null",
          data: {
            jsonrpc: "2.0",
            id: "bad-1",
            method: "ui/open-link",
            params: { url: badUrl },
          },
        },
        frame,
        { openThread, ackFn },
      ),
      true,
      `should consume malformed ${badUrl}`,
    );
    assert.equal(opened.length, 2, `should not navigate for ${badUrl}`);
    assert.equal(posted.length, beforePosted + 1, `should ack malformed ${badUrl}`);
  }
});

test("end-to-end: injected srcDoc click message routes through createMomentoBridge", () => {
  const harness = createIframeBridgeHarness();
  harness.dispatchClick({ href: "t3-thread://v2/hq1/thread-e2e" });
  assert.equal(harness.posted.length, 1);

  const iframePosted = [];
  const iframeWin = {
    closed: false,
    postMessage(message, targetOrigin) {
      iframePosted.push({ message, targetOrigin });
    },
  };
  const iframe = {
    contentWindow: iframeWin,
    sandbox: "allow-scripts",
    getAttribute(name) {
      return name === "sandbox" ? this.sandbox : null;
    },
    closest() {
      return null;
    },
  };
  const opened = [];
  const bridge = createMomentoBridge({
    store: {
      getWidgetState: async () => ({ found: false, item: null }),
      setWidgetState: async () => ({}),
      deleteWidgetState: async () => ({}),
    },
    windowImpl: {
      location: { origin: "https://t3.example.com", pathname: "/hq0/t-0" },
    },
    documentImpl: {
      querySelectorAll(selector) {
        return selector === "iframe" ? [iframe] : [];
      },
    },
    openThread(target) {
      opened.push(target);
      return { ok: true };
    },
  });

  bridge.onMessage({
    origin: "null",
    source: iframeWin,
    data: harness.posted[0].message,
  });

  assert.deepEqual(opened, [{ environmentId: "hq1", threadId: "thread-e2e" }]);
  assert.equal(iframePosted.at(-1).message.type, "t3:open_thread_result");
  assert.equal(iframePosted.at(-1).message.ok, true);
});
