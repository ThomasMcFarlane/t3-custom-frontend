import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import {
  HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT,
  handleHtmlRenderOpenLinkMessage,
  injectHtmlRenderThreadLinkBridge,
  isT3ThreadSchemeHref,
} from "../src/html-render-thread-links.mjs";
import { createMomentoBridge } from "../src/momento-bridge.mjs";

function extractInlineScriptSource(tag) {
  const match = /^<script>([\s\S]*)<\/script>$/.exec(tag);
  assert.ok(match, "bridge script must be wrapped in <script>...</script>");
  return match[1];
}

function createIframeBridgeHarness() {
  const listeners = [];
  const posted = [];
  const fakeParent = {
    postMessage(message, targetOrigin) {
      posted.push({ message: { ...message }, targetOrigin });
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
  });
  const source = extractInlineScriptSource(HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT);
  vm.runInContext(source, context);

  function dispatchClick({
    href,
    button = 0,
    defaultPrevented = false,
    useAnchor = true,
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
      defaultPrevented,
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
    for (const listener of listeners) {
      if (listener.type === "click") listener.fn(event);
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

test("injectHtmlRenderThreadLinkBridge injects safely and is idempotent", () => {
  const full = "<!doctype html><html><head><title>t</title></head><body><a href='x'>hi</a></body></html>";
  const injected = injectHtmlRenderThreadLinkBridge(full);
  assert.ok(injected.includes(`${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}</body>`));
  assert.equal(injectHtmlRenderThreadLinkBridge(injected), injected);

  const headOnly = "<html><head><title>t</title></head></html>";
  assert.ok(injectHtmlRenderThreadLinkBridge(headOnly).includes(`${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}</head>`));

  const doctypeOnly = "<!doctype html><p>hi</p>";
  assert.equal(injectHtmlRenderThreadLinkBridge(doctypeOnly), `<!doctype html><p>hi</p>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}`);

  const fragment = "<p>hello</p>";
  assert.equal(injectHtmlRenderThreadLinkBridge(fragment), `<p>hello</p>${HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT}`);

  assert.equal(injectHtmlRenderThreadLinkBridge(""), "");
  assert.equal(injectHtmlRenderThreadLinkBridge(null), null);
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
