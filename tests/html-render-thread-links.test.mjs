import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import {
  HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT,
  HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT,
  fetchHtmlRenderSrcDoc,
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

function createIframeBridgeHarness(scriptTag = HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT, { withUpstreamGuest = false } = {}) {
  const listeners = [];
  const posted = [];
  const fakeParent = {
    postMessage(message, targetOrigin) {
      posted.push({ message: structuredClone(message), targetOrigin });
    },
  };
  const fakeWindow = {
    parent: fakeParent,
  };
  const fakeDocument = {
    addEventListener(type, fn, capture) {
      listeners.push({ type, fn, capture });
    },
  };
  const context = vm.createContext({
    window: fakeWindow,
    document: fakeDocument,
    URL,
  });
  const source = extractInlineScriptSource(scriptTag);
  vm.runInContext(source, context);

  if (withUpstreamGuest) {
    // Mirrors upstream T3 server guest click handler: only posts ui/open-link for /^https?:$/
    vm.runInContext(
      `document.addEventListener("click",function(e){
        if(e.defaultPrevented||e.button!==0)return;
        var a=e.target&&typeof e.target.closest==="function"?e.target.closest("a[href]"):null;
        if(!a)return;
        var raw=a.getAttribute("href");
        var u;try{u=new URL(raw,"https://t3.example.com/attachment/1");}catch(_){return;}
        if(!/^https?:$/.test(u.protocol))return;
        e.preventDefault();
        window.parent.postMessage({jsonrpc:"2.0",id:"guest-1",method:"ui/open-link",params:{url:u.href,metaKey:Boolean(e.metaKey),ctrlKey:Boolean(e.ctrlKey)}},"*");
      },false);`,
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
    const bubbleListeners = listeners.filter((l) => !l.capture);
    for (const listener of captureListeners) {
      if (listener.type === "click") listener.fn(event);
    }
    if (!stopped) {
      for (const listener of bubbleListeners) {
        if (listener.type === "click") listener.fn(event);
      }
    }
    return { prevented, stopped };
  }

  return { listeners, posted, fakeWindow, context, source, dispatchClick };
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

test("injectHtmlRenderThreadLinkBridge injects safely near start and is idempotent", () => {
  const full = "<!doctype html><html><head><title>t</title></head><body><a href='x'>hi</a></body></html>";
  const injected = injectHtmlRenderThreadLinkBridge(full);
  assert.ok(injected.includes(`<head>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}<title>t</title>`));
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

test("injectHtmlRenderThreadLinkBridge never splits </body> inside <script> or HTML comments", () => {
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
});

test("injected click interceptor forwards t3-thread:// clicks and leaves other links untouched", () => {
  const harness = createIframeBridgeHarness();
  assert.equal(harness.listeners.length, 1);
  assert.equal(harness.listeners[0].capture, true);

  // Re-running script is a no-op (idempotent guard).
  vm.runInContext(harness.source, harness.context);
  assert.equal(harness.listeners.length, 1);

  // Valid t3-thread:// link is intercepted and posted.
  const r1 = harness.dispatchClick({ href: "t3-thread://v2/hq0/thread-42" });
  assert.deepEqual(r1, { prevented: true, stopped: true });
  assert.deepEqual(harness.posted, [
    {
      message: { type: "t3:open_thread", href: "t3-thread://v2/hq0/thread-42" },
      targetOrigin: "*",
    },
  ]);

  // Case-insensitive and padded href is trimmed and posted.
  const r2 = harness.dispatchClick({ href: "  T3-THREAD://v2/hq1/mcp%3Alaunch%3Aabc  " });
  assert.deepEqual(r2, { prevented: true, stopped: true });
  assert.deepEqual(harness.posted.at(-1), {
    message: { type: "t3:open_thread", href: "T3-THREAD://v2/hq1/mcp%3Alaunch%3Aabc" },
    targetOrigin: "*",
  });

  // Normal http/https, #anchor, javascript:, data:, file: links are untouched.
  for (const href of [
    "https://example.com/docs",
    "http://example.com",
    "#section-2",
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///tmp/x",
  ]) {
    const res = harness.dispatchClick({ href });
    assert.deepEqual(res, { prevented: false, stopped: false }, `should not intercept ${href}`);
  }
  assert.equal(harness.posted.length, 2);

  // Non-left button and already defaultPrevented events are ignored.
  assert.deepEqual(
    harness.dispatchClick({ href: "t3-thread://v2/hq0/t-1", button: 1 }),
    { prevented: false, stopped: false },
  );
  assert.deepEqual(
    harness.dispatchClick({ href: "t3-thread://v2/hq0/t-1", defaultPrevented: true }),
    { prevented: false, stopped: false },
  );
  assert.deepEqual(
    harness.dispatchClick({ href: "t3-thread://v2/hq0/t-1", useAnchor: false }),
    { prevented: false, stopped: false },
  );
  assert.equal(harness.posted.length, 2);
});

test("upstream guest script (/^https?:$/) + injected ui/open-link bridge work together end-to-end", () => {
  const harness = createIframeBridgeHarness(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT, {
    withUpstreamGuest: true,
  });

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

  // 1. Clicking t3-thread:// is captured by our bridge, posts ui/open-link, and routes to openThread.
  const t3Res = harness.dispatchClick({ href: "t3-thread://v2/hq0/thread-guest-e2e" });
  assert.deepEqual(t3Res, { prevented: true, stopped: true });
  assert.equal(harness.posted.length, 1);
  assert.equal(harness.posted[0].message.method, "ui/open-link");
  assert.equal(harness.posted[0].message.params.url, "t3-thread://v2/hq0/thread-guest-e2e");

  const handled = handleHtmlRenderOpenLinkMessage(
    { source: iframeWin, origin: "null", data: harness.posted[0].message },
    frame,
    {
      openThread: (target) => {
        opened.push(target);
        return { ok: true };
      },
      ackFn,
    },
  );
  assert.equal(handled, true);
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: "thread-guest-e2e" }]);
  assert.equal(iframePosted.length, 1);

  // 2. Clicking https:// is NOT captured by our bridge; upstream guest script handles it.
  const httpsRes = harness.dispatchClick({ href: "https://example.com/page" });
  assert.deepEqual(httpsRes, { prevented: true, stopped: false });
  assert.equal(harness.posted.length, 2);
  assert.equal(harness.posted[1].message.id, "guest-1");
  assert.equal(harness.posted[1].message.params.url, "https://example.com/page");
  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      { source: iframeWin, origin: "null", data: harness.posted[1].message },
      frame,
      { openThread: (target) => opened.push(target), ackFn },
    ),
    false,
  );
  assert.equal(opened.length, 1);

  // 3. javascript: and data: links are ignored by both bridge and upstream guest script.
  for (const unsafe of ["javascript:alert(1)", "data:text/html,<script>1</script>"]) {
    const res = harness.dispatchClick({ href: unsafe });
    assert.deepEqual(res, { prevented: false, stopped: false });
  }
  assert.equal(harness.posted.length, 2);
});

test("isSameOriginHtmlRenderSrc and fetchHtmlRenderSrcDoc upgrade same-origin HTML and fall back safely", async () => {
  assert.equal(isSameOriginHtmlRenderSrc("/api/att/1", "https://t3.example.com/hq0/t-1"), true);
  assert.equal(isSameOriginHtmlRenderSrc("https://t3.example.com/api/att/1", "https://t3.example.com/hq0/t-1"), true);
  assert.equal(isSameOriginHtmlRenderSrc("https://evil.example.com/att/1", "https://t3.example.com/hq0/t-1"), false);
  assert.equal(isSameOriginHtmlRenderSrc("t3code://app/att/1", "t3code://app/index.html"), true);
  assert.equal(isSameOriginHtmlRenderSrc("https://other.example/att/1", "t3code://app/index.html"), false);
  assert.equal(isSameOriginHtmlRenderSrc("javascript:alert(1)", "https://t3.example.com/"), false);

  const calls = [];
  const doc = await fetchHtmlRenderSrcDoc("/api/att/42", {
    baseHref: "https://t3.example.com/hq0/t-1",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        headers: { get: (k) => (k.toLowerCase() === "content-type" ? "text/html; charset=utf-8" : null) },
        text: async () => "<!doctype html><html><head><title>R</title></head><body><a href='t3-thread://v2/hq0/t-2'>go</a></body></html>",
      };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://t3.example.com/api/att/42");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.ok(doc.includes('<base href="https://t3.example.com/api/att/42">'));
  assert.ok(doc.includes(HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT));

  // Existing <base> tag is preserved (no duplicate <base> added).
  const docWithBase = await fetchHtmlRenderSrcDoc("/api/att/43", {
    baseHref: "https://t3.example.com/hq0/t-1",
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => "text/html" },
      text: async () => '<html><head><base href="https://cdn.example/"></head><body>ok</body></html>',
    }),
  });
  assert.equal((docWithBase.match(/<base\b/gi) ?? []).length, 1);

  // Cross-origin skips fetch entirely.
  let crossCalled = false;
  assert.equal(
    await fetchHtmlRenderSrcDoc("https://evil.example.com/att/1", {
      baseHref: "https://t3.example.com/",
      fetchImpl: async () => {
        crossCalled = true;
        return { ok: true, text: async () => "<p>x</p>" };
      },
    }),
    null,
  );
  assert.equal(crossCalled, false);

  // Non-2xx, non-HTML, and network errors return null cleanly.
  assert.equal(
    await fetchHtmlRenderSrcDoc("/api/att/404", {
      baseHref: "https://t3.example.com/",
      fetchImpl: async () => ({ ok: false, headers: { get: () => "text/html" }, text: async () => "" }),
    }),
    null,
  );
  assert.equal(
    await fetchHtmlRenderSrcDoc("/api/att/bin", {
      baseHref: "https://t3.example.com/",
      fetchImpl: async () => ({ ok: true, headers: { get: () => "application/octet-stream" }, text: async () => "bin" }),
    }),
    null,
  );
  assert.equal(
    await fetchHtmlRenderSrcDoc("/api/att/err", {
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

  // Malformed JSON-RPC envelope returns false.
  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      {
        source: contentWindow,
        origin: "null",
        data: { jsonrpc: "1.0", id: 1, method: "ui/open-link", params: { url: "t3-thread://v2/hq0/t-1" } },
      },
      frame,
      { openThread, ackFn },
    ),
    false,
  );
  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      {
        source: contentWindow,
        origin: "null",
        data: { jsonrpc: "2.0", id: Number.NaN, method: "ui/open-link", params: { url: "t3-thread://v2/hq0/t-1" } },
      },
      frame,
      { openThread, ackFn },
    ),
    false,
  );

  // Throwing openThread handler is swallowed and ack is still posted.
  const beforeThrowAck = posted.length;
  assert.equal(
    handleHtmlRenderOpenLinkMessage(
      {
        source: contentWindow,
        origin: "null",
        data: {
          jsonrpc: "2.0",
          id: "throw-1",
          method: "ui/open-link",
          params: { url: "t3-thread://v2/hq0/thread-throw" },
        },
      },
      frame,
      {
        openThread: () => {
          throw new Error("boom");
        },
        ackFn,
      },
    ),
    true,
  );
  assert.equal(posted.length, beforeThrowAck + 1);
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
