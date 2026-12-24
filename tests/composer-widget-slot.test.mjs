import assert from "node:assert/strict";
import test from "node:test";

import {
  ComposerWidgetSlot,
  DEFAULT_EMBED_HEIGHT,
  DEFAULT_WIDGETS_STORAGE_KEY,
  HOST_THEME_CSS_VARS,
  MIN_WIDGET_HEIGHT,
  PINNED_WIDGET_STORAGE_PREFIX,
  RUNTIME_CONFIG_PATH,
  WIDGET_PROTOCOL,
  buildEmbedUrl,
  buildWidgetContextMessage,
  createPinnedWidgetStore,
  createRuntimeConfigStore,
  createThemeStore,
  deriveProjectKey,
  deriveWidgetScope,
  expandWidgetUrlTemplate,
  handleEmbedWidgetMessage,
  mergeDefaultAndPinnedWidgets,
  normalisePinnedWidget,
  parseAllowedWidgetUrl,
  parseWidgetStateMessage,
  readHostThemeCssVars,
  validateDefaultWidgetEntry,
} from "../src/composer-widget-slot.mjs";
import { createAttentionFeedRegistry } from "../src/widget-attention.mjs";
import {
  parseOpenThreadTarget,
  parseT3ThreadHref,
  setHostOpenThreadHandler,
} from "../src/t3-composer-bridge.mjs";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test("parseAllowedWidgetUrl accepts only http/https URLs", () => {
  assert.deepEqual(
    parseAllowedWidgetUrl("https://widgets.example.com/bar?mode=compact"),
    {
      url: "https://widgets.example.com/bar?mode=compact",
      origin: "https://widgets.example.com",
    },
  );
  assert.deepEqual(
    parseAllowedWidgetUrl("http://127.0.0.1:4100/embed"),
    {
      url: "http://127.0.0.1:4100/embed",
      origin: "http://127.0.0.1:4100",
    },
  );
  assert.equal(parseAllowedWidgetUrl("javascript:alert(1)"), null);
  assert.equal(parseAllowedWidgetUrl("file:///etc/passwd"), null);
  assert.equal(parseAllowedWidgetUrl("data:text/html,<p>hi</p>"), null);
  assert.equal(parseAllowedWidgetUrl(""), null);
});

test("normalisePinnedWidget supports id or widgetId and both html and url kinds", () => {
  const htmlWidget = normalisePinnedWidget(
    { widgetId: "checklist", title: "Checklist", html: "<p>Item 1</p>", height: 120 },
    { now: () => 1700000000000 },
  );
  assert.equal(htmlWidget.widgetId, "checklist");
  assert.equal(htmlWidget.id, "checklist");
  assert.equal(htmlWidget.kind, "html");
  assert.equal(htmlWidget.title, "Checklist");
  assert.equal(htmlWidget.html, "<p>Item 1</p>");
  assert.equal(htmlWidget.height, 120);
  assert.equal(htmlWidget.collapsed, false);
  assert.equal(htmlWidget.updatedAt, 1700000000000);

  const urlWidget = normalisePinnedWidget(
    { id: "feed", widgetId: "ignored", url: "https://widgets.example.com/feed", title: "Tasks" },
    { now: () => 1700000000100 },
  );
  assert.equal(urlWidget.widgetId, "feed");
  assert.equal(urlWidget.kind, "url");
  assert.equal(urlWidget.url, "https://widgets.example.com/feed");
  assert.equal(urlWidget.origin, "https://widgets.example.com");
  assert.equal(urlWidget.title, "Tasks");
  assert.equal(urlWidget.height, DEFAULT_EMBED_HEIGHT);

  assert.equal(
    normalisePinnedWidget({ id: "bad", url: "javascript:alert(1)" }),
    null,
  );
  assert.equal(normalisePinnedWidget({ id: "empty" }), null);
});

test("deriveProjectKey prefers explicit projectKey and falls back to workspace path", () => {
  assert.equal(deriveProjectKey("Org/Repo", "/any/path"), "Org/Repo");
  assert.equal(
    deriveProjectKey(null, "/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/t3-task/t3-infinity"),
    "ThomasMcFarlane/t3-infinity",
  );
  assert.equal(
    deriveProjectKey(null, "/home/Storage/Projects/repositories/DynacomSolutions/momento"),
    "DynacomSolutions/momento",
  );
  assert.equal(deriveProjectKey(null, "/tmp/scratch"), null);
});

test("buildEmbedUrl appends encoded chat context query params without losing existing params", () => {
  const url = buildEmbedUrl("https://widgets.example.com/bar?v=1", {
    chatKey: "env-1:thread-42",
    threadId: "thread-42",
    workspacePath: "/work/Org/Repo",
    projectKey: "Org/Repo",
    projectName: "Repo",
    threadTitle: "Fix build & tests",
    theme: "light",
  });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("v"), "1");
  assert.equal(parsed.searchParams.get("scope"), "thread");
  assert.equal(parsed.searchParams.get("thread"), "thread-42");
  assert.equal(parsed.searchParams.get("chat_key"), "env-1:thread-42");
  assert.equal(parsed.searchParams.get("thread_id"), "thread-42");
  assert.equal(parsed.searchParams.get("workspace"), "/work/Org/Repo");
  assert.equal(parsed.searchParams.get("project"), "Org/Repo");
  assert.equal(parsed.searchParams.get("title"), "Fix build & tests");
  assert.equal(parsed.searchParams.get("theme"), "light");
});

test("buildWidgetContextMessage emits full t3.widget.v1 payload including scope and expanded", () => {
  assert.deepEqual(
    buildWidgetContextMessage({
      chatKey: "env-1:t-1",
      threadId: "t-1",
      environmentId: "env-1",
      workspacePath: "/work/a",
      projectKey: "Org/Repo",
      projectName: "Repo",
      threadTitle: "My Thread",
      theme: "dark",
      expanded: true,
    }),
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_context",
      chatKey: "env-1:t-1",
      threadId: "t-1",
      environmentId: "env-1",
      workspacePath: "/work/a",
      projectKey: "Org/Repo",
      projectName: "Repo",
      threadTitle: "My Thread",
      scope: "thread",
      theme: "dark",
      expanded: true,
    },
  );
  assert.equal(
    buildWidgetContextMessage({ threadTitle: "Inbox Orchestrator" }).scope,
    "inbox",
  );
  assert.equal(
    buildWidgetContextMessage({ threadTitle: "Momento Orchestrator" }).scope,
    "project",
  );
});

test("parseWidgetStateMessage handles visible, height clamping, expanded/collapsed, metadata, and referential stability", () => {
  const initial = {
    visible: false,
    height: DEFAULT_EMBED_HEIGHT,
    expanded: false,
    title: null,
    badge: null,
    iconUrl: null,
  };

  assert.equal(parseWidgetStateMessage({ protocol: "other", type: "t3:widget_state" }, initial), null);

  const shown = parseWidgetStateMessage(
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      visible: true,
      height: 12,
      collapsed: false,
      title: "Status Bar",
      badge: "3",
      iconUrl: "https://widgets.example.com/icon.png",
    },
    initial,
  );
  assert.deepEqual(shown, {
    visible: true,
    height: MIN_WIDGET_HEIGHT,
    expanded: true,
    title: "Status Bar",
    badge: "3",
    iconUrl: "https://widgets.example.com/icon.png",
  });

  const same = parseWidgetStateMessage(
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      visible: true,
      height: MIN_WIDGET_HEIGHT,
      expanded: true,
      title: "Status Bar",
      badge: "3",
      iconUrl: "https://widgets.example.com/icon.png",
    },
    shown,
  );
  assert.equal(Object.is(same, shown), true);

  const hidden = parseWidgetStateMessage(
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      visible: false,
      expanded: false,
      iconUrl: "javascript:alert(1)",
    },
    shown,
  );
  assert.equal(hidden.visible, false);
  assert.equal(hidden.expanded, false);
  assert.equal(hidden.iconUrl, null);
});

test("createThemeStore tracks dark/light mode with stable snapshots", () => {
  let isDark = true;
  const doc = {
    documentElement: {
      getAttribute: () => null,
      classList: {
        contains: (name) => (name === "dark" ? isDark : !isDark),
      },
    },
  };
  const store = createThemeStore({ documentImpl: doc, windowImpl: {} });
  assert.equal(store.getSnapshot(), "dark");

  let changes = 0;
  const unsub = store.subscribe(() => {
    changes += 1;
  });
  store.sync();
  assert.equal(changes, 0);

  isDark = false;
  store.sync();
  assert.equal(changes, 1);
  assert.equal(store.getSnapshot(), "light");
  unsub();
});

test("createPinnedWidgetStore isolates t3:pin_widget and t3:unpin_widget per split pane and supports html + url + widgetId", () => {
  const paneA = { dataset: { t3SplitChat: "env-1:chat-a" }, getAttribute: () => "env-1:chat-a" };
  const paneB = { dataset: { t3SplitChat: "env-1:chat-b" }, getAttribute: () => "env-1:chat-b" };

  const winA = { closed: false };
  const winB = { closed: false };
  const detachedWin = { closed: false };
  const untrustedWin = { closed: false };

  const frameA = {
    contentWindow: winA,
    sandbox: "allow-scripts",
    getAttribute: (name) => (name === "sandbox" ? "allow-scripts" : null),
    closest: (sel) => (sel === "[data-t3-split-chat]" ? paneA : null),
  };
  const frameB = {
    contentWindow: winB,
    sandbox: "allow-scripts",
    getAttribute: (name) => (name === "sandbox" ? "allow-scripts" : null),
    closest: (sel) => (sel === "[data-t3-split-chat]" ? paneB : null),
  };
  const detachedFrame = {
    contentWindow: detachedWin,
    sandbox: "allow-scripts",
    getAttribute: (name) => (name === "sandbox" ? "allow-scripts" : null),
    closest: () => null,
  };
  const untrustedFrame = {
    contentWindow: untrustedWin,
    sandbox: "allow-scripts allow-same-origin",
    getAttribute: (name) => (name === "sandbox" ? "allow-scripts allow-same-origin" : null),
    closest: (sel) => (sel === "[data-t3-split-chat]" ? paneA : null),
  };

  const doc = {
    querySelectorAll: (sel) => (sel === "iframe" ? [frameA, frameB, detachedFrame, untrustedFrame] : []),
    querySelector: () => paneA,
  };
  const hostWin = { location: { origin: "https://t3.example.com" } };
  const storage = createMemoryStorage();

  const store = createPinnedWidgetStore({ windowImpl: hostWin, documentImpl: doc, storage });

  const emptyA = store.getForChat("env-1:chat-a");
  assert.deepEqual(emptyA, []);
  assert.equal(Object.is(emptyA, store.getForChat("env-1:chat-a")), true);

  // Untrusted frame is ignored.
  store.onMessage({
    origin: "https://evil.example.com",
    source: untrustedWin,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      id: "evil",
      html: "<p>evil</p>",
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 0);

  // Frame outside any [data-t3-split-chat] pane is strictly ignored (no active-pane fallback).
  store.onMessage({
    origin: "null",
    source: detachedWin,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      id: "orphan",
      html: "<p>orphan</p>",
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 0);

  // Trusted sandboxed frame in pane A pins HTML widget using widgetId.
  store.onMessage({
    origin: "null",
    source: winA,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      widgetId: "checklist",
      title: "Checklist",
      html: "<p>Item 1</p>",
      height: 120,
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 1);
  assert.equal(store.getForChat("env-1:chat-b").length, 0);
  assert.equal(store.getForChat("env-1:chat-a")[0].widgetId, "checklist");
  assert.equal(store.getForChat("env-1:chat-a")[0].kind, "html");
  assert.equal(store.getForChat("env-1:chat-a")[0].title, "Checklist");

  // Updating in place with same id replaces the widget.
  store.onMessage({
    origin: "null",
    source: winA,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      id: "checklist",
      title: "Checklist v2",
      html: "<p>Item 2</p>",
      height: 180,
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 1);
  assert.equal(store.getForChat("env-1:chat-a")[0].title, "Checklist v2");
  assert.equal(store.getForChat("env-1:chat-a")[0].height, 180);

  // Pinning a URL embed widget works and rejects invalid schemes.
  store.onMessage({
    origin: "null",
    source: winA,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      id: "live-bar",
      url: "https://widgets.example.com/bar",
      title: "Live Bar",
    },
  });
  store.onMessage({
    origin: "null",
    source: winA,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      id: "bad-url",
      url: "javascript:alert(1)",
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 2);
  assert.equal(store.getForChat("env-1:chat-a")[1].kind, "url");
  assert.equal(store.getForChat("env-1:chat-a")[1].origin, "https://widgets.example.com");

  // Toggle collapse updates only that widget.
  store.toggleCollapsed("env-1:chat-a", "checklist");
  assert.equal(store.getForChat("env-1:chat-a")[0].collapsed, true);

  // Frame B cannot unpin pane A's widget.
  store.onMessage({
    origin: "null",
    source: winB,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:unpin_widget",
      widgetId: "checklist",
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 2);

  // Frame A unpins its own widget using widgetId.
  store.onMessage({
    origin: "null",
    source: winA,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:unpin_widget",
      widgetId: "checklist",
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 1);
  assert.equal(store.getForChat("env-1:chat-a")[0].widgetId, "live-bar");
});

test("createPinnedWidgetStore persists per-thread widgets across reloads and respects size guard", () => {
  const storage = createMemoryStorage();
  const store1 = createPinnedWidgetStore({ storage, windowImpl: null, documentImpl: null });

  store1.pin("env-1:thread-1", {
    widgetId: "tasks",
    url: "https://widgets.example.com/tasks",
    title: "Tasks",
    height: 48,
  });
  store1.pin("env-1:thread-1", {
    id: "notes",
    html: "<p>Saved notes</p>",
    title: "Notes",
    collapsed: true,
  });
  store1.pin("env-1:thread-2", {
    id: "other",
    html: "<p>Other thread</p>",
  });

  // Verify storage keys are scoped per chatKey.
  assert.ok(storage.getItem(`${PINNED_WIDGET_STORAGE_PREFIX}env-1:thread-1`));
  assert.ok(storage.getItem(`${PINNED_WIDGET_STORAGE_PREFIX}env-1:thread-2`));

  // Simulate page reload with a brand new store instance backed by the same storage.
  const store2 = createPinnedWidgetStore({ storage, windowImpl: null, documentImpl: null });
  const restored1 = store2.getForChat("env-1:thread-1");
  assert.equal(restored1.length, 2);
  assert.equal(restored1[0].widgetId, "tasks");
  assert.equal(restored1[0].kind, "url");
  assert.equal(restored1[0].url, "https://widgets.example.com/tasks");
  assert.equal(restored1[0].height, 48);
  assert.equal(restored1[1].widgetId, "notes");
  assert.equal(restored1[1].kind, "html");
  assert.equal(restored1[1].collapsed, true);

  const restored2 = store2.getForChat("env-1:thread-2");
  assert.equal(restored2.length, 1);
  assert.equal(restored2[0].widgetId, "other");

  // Size guard skips oversized entries cleanly without throwing.
  const tinyStorage = createMemoryStorage();
  const guarded = createPinnedWidgetStore({
    storage: tinyStorage,
    maxEntryBytes: 200,
    windowImpl: null,
    documentImpl: null,
  });
  guarded.pin("env-1:big", { id: "huge", html: "x".repeat(500) });
  assert.equal(guarded.getForChat("env-1:big").length, 1);
  const reloadedGuarded = createPinnedWidgetStore({
    storage: tinyStorage,
    maxEntryBytes: 200,
    windowImpl: null,
    documentImpl: null,
  });
  assert.equal(reloadedGuarded.getForChat("env-1:big").length, 0);
});

test("applyDirectives processes chronological pin/unpin once and never re-pins after user dismissal", () => {
  const storage = createMemoryStorage();
  const store = createPinnedWidgetStore({ storage, windowImpl: null, documentImpl: null });

  const initialDirectives = [
    {
      key: "m-1:0:pin:feed",
      action: "pin",
      payload: { widgetId: "feed", url: "https://widgets.example.com/feed", title: "Feed" },
    },
  ];

  assert.equal(store.applyDirectives("env-1:chat-1", initialDirectives), true);
  assert.equal(store.getForChat("env-1:chat-1").length, 1);

  // User dismisses the widget.
  assert.equal(store.unpin("env-1:chat-1", "feed"), true);
  assert.equal(store.getForChat("env-1:chat-1").length, 0);

  // Re-rendering the same message does NOT re-pin the dismissed widget.
  assert.equal(store.applyDirectives("env-1:chat-1", initialDirectives), false);
  assert.equal(store.getForChat("env-1:chat-1").length, 0);

  // Even after a full reload, already-processed directives stay suppressed.
  const reloaded = createPinnedWidgetStore({ storage, windowImpl: null, documentImpl: null });
  assert.equal(reloaded.applyDirectives("env-1:chat-1", initialDirectives), false);
  assert.equal(reloaded.getForChat("env-1:chat-1").length, 0);

  // A newer assistant message can pin again and a later message can unpin it.
  const laterDirectives = [
    ...initialDirectives,
    {
      key: "m-2:0:pin:feed",
      action: "pin",
      payload: { widgetId: "feed", url: "https://widgets.example.com/feed?v=2", title: "Feed v2" },
    },
    {
      key: "m-3:0:unpin:feed",
      action: "unpin",
      payload: { widgetId: "feed" },
    },
  ];
  assert.equal(reloaded.applyDirectives("env-1:chat-1", laterDirectives), true);
  assert.equal(reloaded.getForChat("env-1:chat-1").length, 0);
});

test("parseT3ThreadHref and parseOpenThreadTarget parse valid thread targets and reject unsafe inputs", () => {
  assert.deepEqual(parseT3ThreadHref("t3-thread://v2/env-1/thread-42"), {
    ok: true,
    environmentId: "env-1",
    threadId: "thread-42",
  });
  assert.deepEqual(
    parseT3ThreadHref("t3-thread://v2/hq0/mcp:launch:1f9f02e8cfc60a11"),
    {
      ok: true,
      environmentId: "hq0",
      threadId: "mcp:launch:1f9f02e8cfc60a11",
    },
  );
  assert.deepEqual(
    parseT3ThreadHref("t3-thread://v2/hq0/mcp%3Alaunch%3A1f9f02e8cfc60a11"),
    {
      ok: true,
      environmentId: "hq0",
      threadId: "mcp:launch:1f9f02e8cfc60a11",
    },
  );
  assert.deepEqual(
    parseOpenThreadTarget({
      environmentId: "hq0",
      threadId: "mcp:launch:abc123",
    }),
    {
      ok: true,
      environmentId: "hq0",
      threadId: "mcp:launch:abc123",
    },
  );
  assert.deepEqual(
    parseOpenThreadTarget({
      href: "t3-thread://v2/env-2/mcp%3Alaunch%3A999",
    }),
    {
      ok: true,
      environmentId: "env-2",
      threadId: "mcp:launch:999",
    },
  );

  const invalidHrefs = [
    "",
    "javascript:alert(1)",
    "https://t3.example.com/env-1/thread-1",
    "http://t3.example.com/env-1/thread-1",
    "t3-thread://v1/env-1/thread-1",
    "t3-thread://v2/env-1",
    "t3-thread://v2/env-1/",
    "t3-thread://v2//thread-1",
    "t3-thread://v2/env-1/thread-1/extra",
    "t3-thread://v2/env-1/thread-1?x=1",
    "t3-thread://v2/env-1/thread-1#frag",
    "t3-thread://v2/../thread-1",
    "t3-thread://v2/env-1/..",
    "t3-thread://v2/env-1/.",
    "t3-thread://v2/env-1/%2e%2e",
    "t3-thread://v2/env-1/foo%2fbar",
    "t3-thread://v2/env-1/foo%5cbar",
    "t3-thread://v2/env-1/%ZZ",
    "t3-thread://v2/%20/thread-1",
    "t3-thread://v2/env%3A1/thread-1",
  ];
  for (const href of invalidHrefs) {
    const result = parseOpenThreadTarget({ href });
    assert.equal(result.ok, false, `Expected href to be rejected: ${href}`);
    assert.equal(typeof result.error, "string");
  }

  assert.equal(parseOpenThreadTarget({ environmentId: "env-1" }).ok, false);
  assert.equal(parseOpenThreadTarget({ threadId: "t-1" }).ok, false);
  assert.equal(parseOpenThreadTarget({ environmentId: "..", threadId: "t-1" }).ok, false);
  assert.equal(parseOpenThreadTarget({ environmentId: "env-1", threadId: "a/b" }).ok, false);
  assert.equal(parseOpenThreadTarget({ environmentId: "env:1", threadId: "t-1" }).ok, false);
  assert.equal(parseOpenThreadTarget(null).ok, false);
});

test("handleEmbedWidgetMessage enforces source/origin/protocol for t3:open_thread and posts ack", () => {
  const posted = [];
  const iframeWindow = {
    closed: false,
    postMessage(message, targetOrigin) {
      posted.push({ message, targetOrigin });
    },
  };
  const otherWindow = { closed: false, postMessage() {} };
  const widgetOrigin = "https://widgets.example.com";
  const navigated = [];

  const dispose = setHostOpenThreadHandler((target) => {
    navigated.push(target);
    return { ok: true };
  });

  try {
    // Wrong source is ignored.
    assert.equal(
      handleEmbedWidgetMessage(
        {
          source: otherWindow,
          origin: widgetOrigin,
          data: {
            protocol: WIDGET_PROTOCOL,
            type: "t3:open_thread",
            href: "t3-thread://v2/hq0/thread-1",
            requestId: "r-wrong-src",
          },
        },
        { iframeWindow, widgetOrigin },
      ),
      false,
    );

    // Wrong origin is ignored.
    assert.equal(
      handleEmbedWidgetMessage(
        {
          source: iframeWindow,
          origin: "https://evil.example.com",
          data: {
            protocol: WIDGET_PROTOCOL,
            type: "t3:open_thread",
            href: "t3-thread://v2/hq0/thread-1",
            requestId: "r-wrong-origin",
          },
        },
        { iframeWindow, widgetOrigin },
      ),
      false,
    );

    // Missing protocol is ignored for URL embed slots.
    assert.equal(
      handleEmbedWidgetMessage(
        {
          source: iframeWindow,
          origin: widgetOrigin,
          data: {
            type: "t3:open_thread",
            href: "t3-thread://v2/hq0/thread-1",
            requestId: "r-no-proto",
          },
        },
        { iframeWindow, widgetOrigin },
      ),
      false,
    );

    assert.equal(navigated.length, 0);
    assert.equal(posted.length, 0);

    // Valid href navigates and acks with exact widgetOrigin.
    assert.equal(
      handleEmbedWidgetMessage(
        {
          source: iframeWindow,
          origin: widgetOrigin,
          data: {
            protocol: WIDGET_PROTOCOL,
            type: "t3:open_thread",
            href: "t3-thread://v2/hq0/mcp%3Alaunch%3Adeadbeef",
            requestId: "nav-1",
          },
        },
        { iframeWindow, widgetOrigin },
      ),
      true,
    );
    assert.deepEqual(navigated, [{ environmentId: "hq0", threadId: "mcp:launch:deadbeef" }]);
    assert.deepEqual(posted.at(-1), {
      targetOrigin: widgetOrigin,
      message: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_thread_result",
        requestId: "nav-1",
        ok: true,
      },
    });

    // Invalid href is rejected with ok: false ack and never navigates.
    assert.equal(
      handleEmbedWidgetMessage(
        {
          source: iframeWindow,
          origin: widgetOrigin,
          data: {
            protocol: WIDGET_PROTOCOL,
            type: "t3:open_thread",
            href: "javascript:alert(1)",
          },
        },
        { iframeWindow, widgetOrigin },
      ),
      true,
    );
    assert.equal(navigated.length, 1);
    assert.equal(posted.at(-1).targetOrigin, widgetOrigin);
    assert.equal(posted.at(-1).message.protocol, WIDGET_PROTOCOL);
    assert.equal(posted.at(-1).message.type, "t3:open_thread_result");
    assert.equal(posted.at(-1).message.requestId, null);
    assert.equal(posted.at(-1).message.ok, false);
    assert.equal(typeof posted.at(-1).message.error, "string");
  } finally {
    dispose();
  }

  // After dispose, registered handler is cleared and returns ok: false ack.
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: iframeWindow,
        origin: widgetOrigin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_thread",
          environmentId: "hq0",
          threadId: "thread-2",
          requestId: "nav-after-dispose",
        },
      },
      { iframeWindow, widgetOrigin },
    ),
    true,
  );
  assert.equal(posted.at(-1).message.ok, false);
  assert.equal(posted.at(-1).message.requestId, "nav-after-dispose");
});

test("deriveWidgetScope and expandWidgetUrlTemplate handle inbox, project, thread scopes and plain URLs", () => {
  assert.equal(deriveWidgetScope({ threadTitle: "Inbox" }), "inbox");
  assert.equal(deriveWidgetScope({ threadTitle: "  inbox  " }), "inbox");
  assert.equal(deriveWidgetScope({ threadTitle: "t3-infinity Orchestrator" }), "project");
  assert.equal(deriveWidgetScope({ threadTitle: ".cluster orchestrator" }), "project");
  assert.equal(deriveWidgetScope({ threadTitle: "Implement default dock" }), "thread");
  assert.equal(deriveWidgetScope({}), "thread");

  const plainUrl = "https://widgets.example.com/dock?static=1";
  assert.equal(
    expandWidgetUrlTemplate(plainUrl, {
      threadTitle: "Inbox",
      projectKey: "Org/Repo",
      threadId: "t-1",
      environmentId: "hq0",
      chatKey: "hq0:t-1",
    }),
    plainUrl,
  );

  const template = "https://widgets.example.com/dock?scope={scope}&project={project}&thread={threadId}&env={environmentId}&chat={chatKey}";
  assert.equal(
    expandWidgetUrlTemplate(template, {
      threadTitle: "Inbox",
      projectKey: "Org/Repo",
      threadId: "mcp:launch:1",
      environmentId: "hq0",
      chatKey: "hq0:mcp:launch:1",
    }),
    "https://widgets.example.com/dock?scope=inbox&project=Org%2FRepo&thread=mcp%3Alaunch%3A1&env=hq0&chat=hq0%3Amcp%3Alaunch%3A1",
  );
  assert.equal(
    expandWidgetUrlTemplate(template, {
      threadTitle: "Momento Orchestrator",
      projectKey: "DynacomSolutions/momento",
      threadId: "t-orch",
      environmentId: "eu3",
      chatKey: "eu3:t-orch",
    }),
    "https://widgets.example.com/dock?scope=project&project=DynacomSolutions%2Fmomento&thread=t-orch&env=eu3&chat=eu3%3At-orch",
  );
  assert.equal(
    expandWidgetUrlTemplate(template, {
      threadTitle: "Fix unit tests",
      projectName: "My Project",
      threadId: "t-9",
      environmentId: "hq1",
      chatKey: "hq1:t-9",
    }),
    "https://widgets.example.com/dock?scope=thread&project=My%20Project&thread=t-9&env=hq1&chat=hq1%3At-9",
  );
});

test("validateDefaultWidgetEntry rejects unsafe schemes and non-url kinds", () => {
  assert.equal(validateDefaultWidgetEntry({ widgetId: "x", kind: "url", title: "X", url: "javascript:alert(1)" }), null);
  assert.equal(validateDefaultWidgetEntry({ widgetId: "x", kind: "url", title: "X", url: "data:text/html,hi" }), null);
  assert.equal(validateDefaultWidgetEntry({ widgetId: "x", kind: "html", title: "X", url: "https://ok.example.com" }), null);
  assert.equal(validateDefaultWidgetEntry({ widgetId: "", kind: "url", title: "X", url: "https://ok.example.com" }), null);
  assert.equal(
    validateDefaultWidgetEntry({
      widgetId: "x",
      kind: "url",
      title: "X",
      url: "https://ok.example.com",
      attentionFeed: "javascript:alert(1)",
    }),
    null,
  );
  const valid = validateDefaultWidgetEntry({
    widgetId: "dock-1",
    kind: "url",
    title: "Dock",
    url: "https://widgets.example.com/dock?scope={scope}",
    attentionFeed: "https://widgets.example.com/feed",
    defaultCollapsed: true,
    scopes: ["inbox", "project", "invalid-scope"],
  });
  assert.deepEqual(valid, {
    widgetId: "dock-1",
    kind: "url",
    title: "Dock",
    url: "https://widgets.example.com/dock?scope={scope}",
    attentionFeed: "https://widgets.example.com/feed",
    defaultCollapsed: true,
    scopes: ["inbox", "project"],
  });
});

test("mergeDefaultAndPinnedWidgets renders defaultWidgets when pinnedWidgets is empty, filters scopes, and overrides by widgetId", () => {
  const defaults = [
    {
      widgetId: "global-dock",
      kind: "url",
      title: "Global Dock",
      url: "https://widgets.example.com/dock?scope={scope}&project={project}",
      defaultCollapsed: false,
    },
    {
      widgetId: "project-only",
      kind: "url",
      title: "Project Dock",
      url: "https://widgets.example.com/project?project={project}",
      scopes: ["project"],
    },
  ];

  // Empty pinnedWidgets on a normal thread: only global-dock renders (project-only filtered out).
  const threadMerged = mergeDefaultAndPinnedWidgets(defaults, [], {
    chatKey: "hq0:t-1",
    threadId: "t-1",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Feature work",
  });
  assert.equal(threadMerged.length, 1);
  assert.equal(threadMerged[0].widgetId, "global-dock");
  assert.equal(threadMerged[0].isDefault, true);
  assert.equal(threadMerged[0].url, "https://widgets.example.com/dock?scope=thread&project=Org%2FRepo");

  // Orchestrator thread includes project-only widget.
  const projectMerged = mergeDefaultAndPinnedWidgets(defaults, [], {
    chatKey: "hq0:t-orch",
    threadId: "t-orch",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Repo Orchestrator",
  });
  assert.equal(projectMerged.length, 2);
  assert.equal(projectMerged[0].url, "https://widgets.example.com/dock?scope=project&project=Org%2FRepo");
  assert.equal(projectMerged[1].widgetId, "project-only");
  assert.equal(projectMerged[1].url, "https://widgets.example.com/project?project=Org%2FRepo");

  // Per-chat pinned widget with same widgetId overrides the default entry; extra pinned widgets append.
  const customPinned = [
    normalisePinnedWidget({
      widgetId: "global-dock",
      url: "https://custom.example.com/override",
      title: "Custom Override",
    }),
    normalisePinnedWidget({
      widgetId: "chat-notes",
      html: "<p>Notes</p>",
      title: "Notes",
    }),
  ];
  const overridden = mergeDefaultAndPinnedWidgets(defaults, customPinned, {
    chatKey: "hq0:t-1",
    threadId: "t-1",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Feature work",
  });
  assert.equal(overridden.length, 2);
  assert.equal(overridden[0].widgetId, "global-dock");
  assert.equal(overridden[0].title, "Custom Override");
  assert.equal(overridden[0].url, "https://custom.example.com/override");
  assert.equal(overridden[0].isDefault, undefined);
  assert.equal(overridden[1].widgetId, "chat-notes");
  assert.equal(overridden[1].kind, "html");
});

test("createRuntimeConfigStore loads server config, merges window/localStorage overrides, and auto-registers attentionFeeds", async () => {
  const storage = createMemoryStorage();
  storage.setItem(
    DEFAULT_WIDGETS_STORAGE_KEY,
    JSON.stringify([
      {
        widgetId: "local-dock",
        kind: "url",
        title: "Local Dock",
        url: "https://local.example.com/dock",
        attentionFeed: "https://local.example.com/feed",
      },
    ]),
  );

  const feedRegistry = createAttentionFeedRegistry({
    windowImpl: { location: { origin: "https://t3.example.com" } },
    storage: createMemoryStorage(),
  });

  let fetchCalls = 0;
  const fetchImpl = async (url) => {
    fetchCalls += 1;
    assert.equal(url, RUNTIME_CONFIG_PATH);
    return {
      ok: true,
      async json() {
        return {
          globalWidgets: [
            {
              widgetId: "server-dock",
              kind: "url",
              title: "Server Dock",
              url: "https://server.example.com/dock?scope={scope}",
              attentionFeed: "https://server.example.com/attention",
            },
          ],
        };
      },
    };
  };

  const windowImpl = {
    location: { origin: "https://t3.example.com" },
    __T3_INFINITY_CONFIG__: {
      defaultWidgets: [
        {
          widgetId: "window-dock",
          kind: "url",
          title: "Window Dock",
          url: "https://window.example.com/dock",
        },
      ],
    },
  };

  const store = createRuntimeConfigStore({
    windowImpl,
    storage,
    fetchImpl,
    attentionFeedRegistry: feedRegistry,
  });

  // Sync window + localStorage widgets are immediately available and their attentionFeed is already registered.
  assert.deepEqual(
    store.getSnapshot().map((w) => w.widgetId),
    ["window-dock", "local-dock"],
  );
  assert.deepEqual(
    feedRegistry.getFeeds().map((f) => ({ id: f.id, url: f.url })),
    [{ id: "local-dock", url: "https://local.example.com/feed" }],
  );

  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });
  await store.load();
  await store.load(); // Cached: only fetches once.
  unsub();

  assert.equal(fetchCalls, 1);
  assert.equal(notifications, 1);
  assert.deepEqual(
    store.getSnapshot().map((w) => w.widgetId),
    ["server-dock", "window-dock", "local-dock"],
  );
  assert.deepEqual(
    feedRegistry.getFeeds().map((f) => ({ id: f.id, url: f.url })),
    [
      { id: "local-dock", url: "https://local.example.com/feed" },
      { id: "server-dock", url: "https://server.example.com/attention" },
    ],
  );
});

test("readHostThemeCssVars reads host CSS tokens with Ergon semantic mappings and buildWidgetContextMessage forwards cssVars", () => {
  const tokenMap = {
    "--background": "#0f1117",
    "--secondary": "#1a1f2b",
    "--accent": "#191a1d",
    "--border": "#2a3140",
    "--foreground": "#e6edf3",
    "--muted-foreground": "#8b949e",
    "--primary": "#7c5cff",
    "--destructive": "#d45b5b",
  };
  const fakeDocument = { documentElement: {} };
  const fakeWindow = {
    getComputedStyle() {
      return {
        getPropertyValue(name) {
          return tokenMap[name] ?? "";
        },
      };
    },
  };

  const cssVars = readHostThemeCssVars(fakeDocument, fakeWindow);
  assert.ok(HOST_THEME_CSS_VARS.includes("--card"));
  assert.ok(HOST_THEME_CSS_VARS.includes("--bg-elevated"));
  assert.deepEqual(cssVars, {
    "--card": "#0f1117",
    "--surface-2": "#1a1f2b",
    "--border": "#2a3140",
    "--foreground": "#e6edf3",
    "--muted-foreground": "#8b949e",
    "--primary": "#7c5cff",
    "--destructive": "#d45b5b",
    "--bg-elevated": "#0f1117",
    "--bg-hover": "#191a1d",
    "--accent": "#7c5cff",
    "--text": "#e6edf3",
    "--text-muted": "#8b949e",
    "--danger": "#d45b5b",
  });
  assert.equal(readHostThemeCssVars(null, null), null);

  const payloadWithVars = buildWidgetContextMessage({
    chatKey: "hq0:t-1",
    theme: "dark",
    cssVars,
  });
  assert.deepEqual(payloadWithVars.cssVars, cssVars);

  const payloadEmptyVars = buildWidgetContextMessage({
    chatKey: "hq0:t-1",
    theme: "dark",
    cssVars: {},
  });
  assert.equal("cssVars" in payloadEmptyVars, false);
});

test("ComposerWidgetSlot hides default widgets until t3:widget_state reports visible and never renders dismiss/restore controls", () => {
  const hooks = [];
  let hookIdx = 0;
  const fakeReact = {
    useCallback(fn) { return fn; },
    useEffect() {},
    useRef(initial) {
      if (hookIdx >= hooks.length) hooks.push({ current: initial });
      return hooks[hookIdx++];
    },
    useState(initial) {
      if (hookIdx >= hooks.length) {
        hooks.push(typeof initial === "function" ? initial() : initial);
      }
      const idx = hookIdx++;
      return [hooks[idx], (next) => {
        hooks[idx] = typeof next === "function" ? next(hooks[idx]) : next;
      }];
    },
    useSyncExternalStore(_sub, getSnapshot) {
      return getSnapshot();
    },
  };
  const jsx = (type, props, key) => ({ type, props, key });

  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const pinnedStore = {
    subscribe: () => () => {},
    getForChat: () => [
      normalisePinnedWidget({
        widgetId: "manual-embed",
        url: "https://widgets.example.com/manual",
        title: "Manual Embed",
      }),
    ],
    unpin() {},
    toggleCollapsed() {},
  };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [
      {
        widgetId: "global-dock",
        kind: "url",
        title: "Global Dock",
        url: "https://widgets.example.com/dock?scope={scope}",
      },
    ],
  };

  hookIdx = 0;
  const slotEl = ComposerWidgetSlot({
    React: fakeReact,
    jsx,
    chatKey: "hq0:t-1",
    threadId: "t-1",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Feature",
    themeStore,
    pinnedStore,
    runtimeConfigStore,
  });

  assert.equal(slotEl.props["data-t3-composer-widget-slot"], "true");
  // Manually pinned embed is visible immediately, while default dock starts hidden.
  assert.equal(slotEl.props.children.length, 2);
  const [defaultChild, manualChild] = slotEl.props.children;
  assert.equal(defaultChild.props.onUnpin, null);
  assert.equal(typeof manualChild.props.onUnpin, "function");

  // Render EmbedWidgetFrame for the default widget: hidden initially, no unpin button, dark colorScheme.
  const defaultHooks = [];
  let defaultIdx = 0;
  const defaultReact = {
    ...fakeReact,
    useRef(initial) {
      if (defaultIdx >= defaultHooks.length) defaultHooks.push({ current: initial });
      return defaultHooks[defaultIdx++];
    },
    useState(initial) {
      if (defaultIdx >= defaultHooks.length) {
        defaultHooks.push(typeof initial === "function" ? initial() : initial);
      }
      const idx = defaultIdx++;
      return [defaultHooks[idx], (next) => {
        defaultHooks[idx] = typeof next === "function" ? next(defaultHooks[idx]) : next;
      }];
    },
  };
  const defaultFrame = defaultChild.type({ ...defaultChild.props, React: defaultReact, jsx });
  assert.equal(defaultFrame.props["data-visible"], "false");
  assert.equal(defaultFrame.props["aria-hidden"], true);
  assert.equal(defaultFrame.props.inert, true);
  assert.equal(defaultFrame.props.children[0].props.style.colorScheme, "dark");
  assert.equal(defaultFrame.props.children[0].props.style.backgroundColor, "transparent");
  // Second child (unpin button) must be falsy for default widgets.
  assert.equal(Boolean(defaultFrame.props.children[1]), false);

  // Render EmbedWidgetFrame for the manually pinned widget: visible immediately and has unpin button.
  const manualHooks = [];
  let manualIdx = 0;
  const manualReact = {
    ...fakeReact,
    useRef(initial) {
      if (manualIdx >= manualHooks.length) manualHooks.push({ current: initial });
      return manualHooks[manualIdx++];
    },
    useState(initial) {
      if (manualIdx >= manualHooks.length) {
        manualHooks.push(typeof initial === "function" ? initial() : initial);
      }
      const idx = manualIdx++;
      return [manualHooks[idx], (next) => {
        manualHooks[idx] = typeof next === "function" ? next(manualHooks[idx]) : next;
      }];
    },
  };
  const manualFrame = manualChild.type({ ...manualChild.props, React: manualReact, jsx });
  assert.equal(manualFrame.props["data-visible"], "true");
  assert.equal(manualFrame.props.children[1].props.className, "t3-composer-embed-unpin");

  // Default-only slot has data-has-visible="false" before embed sends t3:widget_state { visible: true }.
  const emptyPinnedStore = {
    subscribe: () => () => {},
    getForChat: () => [],
    unpin() {},
    toggleCollapsed() {},
  };
  const slotHooks = [];
  let slotIdx = 0;
  const slotReact = {
    ...fakeReact,
    useState(initial) {
      if (slotIdx >= slotHooks.length) {
        slotHooks.push(typeof initial === "function" ? initial() : initial);
      }
      const idx = slotIdx++;
      return [slotHooks[idx], (next) => {
        slotHooks[idx] = typeof next === "function" ? next(slotHooks[idx]) : next;
      }];
    },
  };
  const defaultOnlySlot = ComposerWidgetSlot({
    React: slotReact,
    jsx,
    chatKey: "hq0:t-1",
    threadId: "t-1",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Feature",
    themeStore,
    pinnedStore: emptyPinnedStore,
    runtimeConfigStore,
  });
  assert.equal(defaultOnlySlot.props["data-has-visible"], "false");
  assert.equal(defaultOnlySlot.props.children[0].key, "embed:hq0:t-1:global-dock");
});

test("mo-bii0eg: {thread} token, inbox/project scopes, title-only stability, 0px hidden height, and thread-switch remount key", () => {
  // 1. Strict Inbox scope matching (no false positives on "Inbox search bug" or "Inbox Redesign Orchestrator")
  assert.equal(deriveWidgetScope({ threadTitle: "Inbox" }), "inbox");
  assert.equal(deriveWidgetScope({ threadTitle: "Inbox Orchestrator" }), "inbox");
  assert.equal(deriveWidgetScope({ threadTitle: "Inbox search bug" }), "thread");
  assert.equal(deriveWidgetScope({ threadTitle: "Inbox Redesign Orchestrator" }), "project");

  // 2. {thread} template token expansion + URL encoding
  const expanded = expandWidgetUrlTemplate(
    "https://widgets.example.com/embed/pinned-feed?scope={scope}&t={thread}",
    {
      chatKey: "hq0:mcp:launch:abc/1",
      threadId: "mcp:launch:abc/1",
      projectKey: "Org/Repo",
      scope: "thread",
      theme: "dark",
    },
  );
  const templated = buildEmbedUrl(expanded, {
    chatKey: "hq0:mcp:launch:abc/1",
    threadId: "mcp:launch:abc/1",
    projectKey: "Org/Repo",
    scope: "thread",
    theme: "dark",
  });
  const parsedTemplated = new URL(templated);
  assert.equal(parsedTemplated.searchParams.get("scope"), "thread");
  assert.equal(parsedTemplated.searchParams.get("t"), "mcp:launch:abc/1");
  assert.equal(parsedTemplated.searchParams.get("thread"), "mcp:launch:abc/1");
  assert.equal(parsedTemplated.searchParams.get("thread_id"), "mcp:launch:abc/1");

  // Explicit scope/thread query params in a pinned URL are preserved (e.g. ?scope=all)
  const explicitScopeUrl = new URL(buildEmbedUrl(
    "https://widgets.example.com/embed/pinned-feed?scope=all&thread=custom-ref",
    {
      chatKey: "hq0:t-1",
      threadId: "t-1",
      scope: "thread",
      theme: "dark",
    },
  ));
  assert.equal(explicitScopeUrl.searchParams.get("scope"), "all");
  assert.equal(explicitScopeUrl.searchParams.get("thread"), "custom-ref");
  assert.equal(explicitScopeUrl.searchParams.get("thread_id"), "t-1");

  // 3. buildEmbedUrl with inbox and project scopes
  const inboxUrl = new URL(buildEmbedUrl("https://widgets.example.com/embed/pinned-feed", {
    chatKey: "hq0:inbox-1",
    threadId: "inbox-1",
    scope: "inbox",
    theme: "dark",
  }));
  assert.equal(inboxUrl.searchParams.get("scope"), "inbox");
  assert.equal(inboxUrl.searchParams.get("thread"), "inbox-1");

  const projectUrl = new URL(buildEmbedUrl("https://widgets.example.com/embed/pinned-feed", {
    chatKey: "hq0:orch-1",
    threadId: "orch-1",
    projectKey: "Org/Repo",
    scope: "project",
    theme: "dark",
  }));
  assert.equal(projectUrl.searchParams.get("scope"), "project");
  assert.equal(projectUrl.searchParams.get("project"), "Org/Repo");
  assert.equal(projectUrl.searchParams.get("thread"), "orch-1");

  // 4. ComposerWidgetSlot keys EmbedWidgetFrame by chatKey + widgetId so thread switches remount cleanly
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const makeSlotReact = () => {
    const states = [];
    let idx = 0;
    return {
      reset() { idx = 0; },
      useState(init) {
        const i = idx++;
        if (i >= states.length) states.push(typeof init === "function" ? init() : init);
        return [states[i], (n) => { states[i] = typeof n === "function" ? n(states[i]) : n; }];
      },
      useRef(init) {
        const i = idx++;
        if (i >= states.length) states.push({ current: init });
        return states[i];
      },
      useCallback(fn) { return fn; },
      useMemo(fn) { return fn(); },
      useEffect() {},
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
    };
  };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [{
      widgetId: "momento-pill",
      kind: "url",
      title: "Momento",
      url: "https://widgets.example.com/embed/pinned-feed",
      origin: "https://widgets.example.com",
      isDefault: true,
    }],
  };
  const emptyPinnedStore = {
    subscribe: () => () => {},
    getForChat: () => [],
    unpin() {},
    toggleCollapsed() {},
  };
  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };

  const slotReact = makeSlotReact();
  const slotA = ComposerWidgetSlot({
    React: slotReact,
    jsx,
    chatKey: "hq0:thread-A",
    threadId: "thread-A",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Thread A",
    themeStore,
    pinnedStore: emptyPinnedStore,
    runtimeConfigStore,
  });
  slotReact.reset();
  const slotB = ComposerWidgetSlot({
    React: slotReact,
    jsx,
    chatKey: "hq0:thread-B",
    threadId: "thread-B",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Thread B",
    themeStore,
    pinnedStore: emptyPinnedStore,
    runtimeConfigStore,
  });
  assert.equal(slotA.props.children[0].key, "embed:hq0:thread-A:momento-pill");
  assert.equal(slotB.props.children[0].key, "embed:hq0:thread-B:momento-pill");

  // 5. EmbedWidgetFrame: hidden default renders 0px height; title-only change keeps src & visibility
  const frameStates = [];
  const frameEffects = [];
  let frameIdx = 0;
  const frameReact = {
    useState(init) {
      const i = frameIdx++;
      if (i >= frameStates.length) frameStates.push(typeof init === "function" ? init() : init);
      return [frameStates[i], (n) => { frameStates[i] = typeof n === "function" ? n(frameStates[i]) : n; }];
    },
    useRef(init) {
      const i = frameIdx++;
      if (i >= frameStates.length) frameStates.push({ current: init });
      return frameStates[i];
    },
    useCallback(fn) { return fn; },
    useEffect(fn, deps) { frameEffects.push({ fn, deps }); },
  };

  const childA = slotA.props.children[0];
  const renderFrame = (ctxOverride = {}) => {
    frameIdx = 0;
    frameEffects.length = 0;
    return childA.type({
      ...childA.props,
      context: { ...childA.props.context, ...ctxOverride },
      React: frameReact,
      jsx,
    });
  };

  // Hidden initially -> 0px height
  const hiddenTree = renderFrame();
  assert.equal(hiddenTree.props["data-visible"], "false");
  assert.equal(hiddenTree.props.children[0].props.style.height, "0px");
  const initialSrc = hiddenTree.props.children[0].props.src;

  // Become visible with 44px height, then rename threadTitle only -> src & visibility preserved
  frameStates[1] = { ...frameStates[1], visible: true, height: 44 };
  renderFrame({ threadTitle: "Renamed Thread A" });
  // Run frameSrc identity effect unconditionally so adding threadTitle to deps would fail this test.
  frameEffects[0].fn();
  const afterRename = renderFrame({ threadTitle: "Renamed Thread A" });
  assert.equal(afterRename.props["data-visible"], "true");
  assert.equal(afterRename.props.children[0].props.style.height, "44px");
  assert.equal(afterRename.props.children[0].props.src, initialSrc);
});

test("mo-ohew5g: handleEmbedWidgetMessage delivers t3:composer_submit and acks with t3.widget.v1 protocol", async () => {
  const posted = [];
  const iframeWindow = {
    closed: false,
    postMessage(message, targetOrigin) {
      posted.push({ message, targetOrigin });
    },
  };
  const widgetOrigin = "https://widgets.example.com";
  const delivered = [];
  const composerBridge = {
    hasSeenSendId: () => false,
    send(args) {
      delivered.push(args);
      return { ok: true, action: "send" };
    },
    draft() {
      return { ok: true, action: "draft" };
    },
  };

  const handled = handleEmbedWidgetMessage(
    {
      source: iframeWindow,
      origin: widgetOrigin,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:composer_submit",
        requestId: "answer-moq-fmaftj2g",
        text: "Answer for moq-fmaftj2g: Option A",
        threadId: "3c0d9050-c729-42ca-909e-53dafd80dc7a",
      },
    },
    {
      iframeWindow,
      widgetOrigin,
      chatKey: "hq0:3c0d9050-c729-42ca-909e-53dafd80dc7a",
      composerBridge,
      resolveThreadId: (id) => `hq0:${id}`,
    },
  );

  assert.equal(handled, true);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].text, "Answer for moq-fmaftj2g: Option A");
  assert.equal(delivered[0].requestId, "answer-moq-fmaftj2g");
  assert.deepEqual(posted.at(-1), {
    targetOrigin: widgetOrigin,
    message: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_result",
      requestId: "answer-moq-fmaftj2g",
      ok: true,
      action: "send",
    },
  });
});

test("mo-ohew5g: ProseMirror/TipTap execCommand yields before submit so drafts are not sent, restores draft, handles append, and fails closed on disabled timeout", async () => {
  const { createComposerBridge, applyComposerText, createComposerMessageListener } = await import("../src/t3-composer-bridge.mjs");

  const execCalls = [];
  const collapsedStates = [];
  const fakeSel = {
    removeAllRanges() {},
    addRange() {},
  };

  // Simulate TipTap/ProseMirror: editor starts with USER DRAFT and submit button is ALREADY enabled.
  // execCommand("insertText") updates React prompt state asynchronously on a later tick.
  let reactPromptState = "USER DRAFT";
  const submittedTexts = [];
  const submitButton = {
    disabled: false,
    click() {
      if (!this.disabled) {
        submittedTexts.push(reactPromptState);
        // Simulate app clearing composer on submit.
        reactPromptState = "";
        editor.textContent = "";
      }
    },
    getAttribute() { return null; },
    closest() { return null; },
  };
  const editor = {
    tagName: "DIV",
    textContent: "USER DRAFT",
    focus() {},
    getAttribute(name) {
      if (name === "contenteditable") return "true";
      return null;
    },
    closest() { return null; },
    dispatchEvent() {},
  };
  const pane = {
    dataset: { t3SplitChat: "hq0:t-tiptap" },
    getAttribute(name) { return name === "data-t3-split-chat" ? "hq0:t-tiptap" : null; },
    closest() { return null; },
    querySelectorAll(sel) {
      if (sel.includes("contenteditable")) return [editor];
      if (sel.includes("button")) return [submitButton];
      return [];
    },
  };
  let lastRangeCollapsed = false;
  const doc = {
    createRange() {
      lastRangeCollapsed = false;
      return {
        selectNodeContents() {},
        collapse(toStart) {
          lastRangeCollapsed = true;
          collapsedStates.push(toStart);
        },
      };
    },
    getSelection() { return fakeSel; },
    execCommand(cmd, showUi, value) {
      execCalls.push({ cmd, showUi, value, collapsed: lastRangeCollapsed });
      if (cmd === "insertText") {
        // ProseMirror reconciles DOM/React state asynchronously after execCommand.
        const nextText = lastRangeCollapsed ? `${editor.textContent}${value}` : value;
        setTimeout(() => {
          editor.textContent = nextText;
          reactPromptState = nextText;
        }, 12);
        return true;
      }
      return false;
    },
    querySelectorAll(sel) {
      if (sel === "[data-t3-split-chat]") return [pane];
      return [];
    },
    querySelector() { return null; },
  };
  editor.ownerDocument = doc;
  const win = { getSelection() { return fakeSel; }, document: doc };

  // 1. Draft-present send: must NOT click synchronously and submit USER DRAFT; must submit ANSWER and restore USER DRAFT.
  const bridge = createComposerBridge({ documentImpl: doc, windowImpl: win });
  const outcome = await bridge.send({
    targetChatKey: "hq0:t-tiptap",
    text: "ANSWER",
    requestId: "answer-draft-race",
  });
  assert.deepEqual(outcome, { ok: true, action: "send" });
  assert.deepEqual(submittedTexts, ["ANSWER"]);

  // Wait for draft restore check (20ms + 12ms async execCommand).
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(editor.textContent, "USER DRAFT");

  // 2. Append mode preserves existing text by collapsing range to end and inserting "\n<text>".
  applyComposerText(editor, "APPENDED", "append", win);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(editor.textContent, "USER DRAFT\nAPPENDED");
  assert.equal(collapsedStates.at(-1), false);

  // 3. Disabled submit button timeout returns submit_unavailable, restores draft, and forgets requestId so retry succeeds.
  editor.textContent = "KEEP ME";
  reactPromptState = "KEEP ME";
  submitButton.disabled = true;
  const failOutcome = await bridge.send({
    targetChatKey: "hq0:t-tiptap",
    text: "BLOCKED ANSWER",
    requestId: "answer-retry-1",
  });
  assert.deepEqual(failOutcome, { ok: false, error: "submit_unavailable" });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(editor.textContent, "KEEP ME");

  // Now enable button and retry the exact same requestId -> must succeed (not duplicate_request!).
  submitButton.disabled = false;
  const retryOutcome = await bridge.send({
    targetChatKey: "hq0:t-tiptap",
    text: "BLOCKED ANSWER",
    requestId: "answer-retry-1",
  });
  assert.deepEqual(retryOutcome, { ok: true, action: "send" });
  assert.equal(submittedTexts.at(-1), "BLOCKED ANSWER");

  // 4. createComposerMessageListener handles t3:composer_submit and echoes protocol: t3.widget.v1.
  const posted = [];
  const sandboxWin = { closed: false, postMessage(m, o) { posted.push({ m, o }); } };
  const sandboxFrame = {
    contentWindow: sandboxWin,
    sandbox: "allow-scripts",
    getAttribute(name) { return name === "sandbox" ? "allow-scripts" : null; },
  };
  const listenerDoc = {
    querySelectorAll(sel) {
      if (sel === "iframe") return [sandboxFrame];
      return [];
    },
  };
  const listener = createComposerMessageListener({
    windowImpl: { location: { origin: "https://t3.example.com" } },
    documentImpl: listenerDoc,
    composerBridge: {
      hasSeenSendId: () => false,
      send(args) { return { ok: true, action: "send", text: args.text }; },
      draft() { return { ok: true, action: "draft" }; },
    },
  });
  listener.onMessage({
    origin: "null",
    source: sandboxWin,
    data: { protocol: WIDGET_PROTOCOL, type: "t3:composer_submit", requestId: "lst-1", text: "Via listener" },
  });
  assert.deepEqual(posted.at(-1), {
    o: "*",
    m: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_result",
      requestId: "lst-1",
      ok: true,
      action: "send",
      text: "Via listener",
    },
  });
});

test("mo-ohew5g R2: rejected insert never submits draft, concurrent sends serialize, multi-line + extra disabled button succeeds, append retry does not duplicate, slow clear restores multi-line draft", async () => {
  const { createComposerBridge } = await import("../src/t3-composer-bridge.mjs");

  const fakeSel = { removeAllRanges() {}, addRange() {} };
  let rejectInsert = false;
  let clearDelayMs = 0;
  let reactState = "DRAFT";
  const submitted = [];

  const editor = {
    tagName: "DIV",
    textContent: "DRAFT",
    innerText: "DRAFT",
    focus() {},
    getAttribute(name) { return name === "contenteditable" ? "true" : null; },
    closest() { return null; },
    dispatchEvent() {},
  };
  const submitButton = {
    disabled: false,
    click() {
      if (!this.disabled) {
        submitted.push(reactState);
        const clear = () => {
          reactState = "";
          editor.textContent = "";
          editor.innerText = "";
        };
        if (clearDelayMs > 0) setTimeout(clear, clearDelayMs);
        else clear();
      }
    },
    getAttribute() { return null; },
    closest() { return null; },
  };
  const unrelatedDisabledButton = {
    disabled: true,
    click() { throw new Error("should never click disabled button"); },
    getAttribute() { return null; },
    closest() { return null; },
  };
  const pane = {
    dataset: { t3SplitChat: "hq0:t-r2" },
    getAttribute(name) { return name === "data-t3-split-chat" ? "hq0:t-r2" : null; },
    closest() { return null; },
    querySelectorAll(sel) {
      if (sel.includes("contenteditable")) return [editor];
      if (sel.includes("button")) return [unrelatedDisabledButton, submitButton];
      return [];
    },
  };
  let lastCollapsed = false;
  const doc = {
    createRange() {
      lastCollapsed = false;
      return {
        selectNodeContents() {},
        collapse() { lastCollapsed = true; },
      };
    },
    getSelection() { return fakeSel; },
    execCommand(cmd, _showUi, value) {
      if (cmd === "delete") {
        setTimeout(() => {
          editor.textContent = "";
          editor.innerText = "";
          reactState = "";
        }, 5);
        return true;
      }
      if (cmd === "insertText") {
        if (rejectInsert) return true; // editor plugin swallows/rejects insert
        const nextText = lastCollapsed ? `${editor.innerText}${value}` : value;
        setTimeout(() => {
          // Simulate TipTap: textContent strips newlines, innerText preserves them.
          editor.textContent = nextText.replace(/\n+/g, "");
          editor.innerText = nextText;
          reactState = nextText;
        }, 10);
        return true;
      }
      return false;
    },
    querySelectorAll(sel) { return sel === "[data-t3-split-chat]" ? [pane] : []; },
    querySelector() { return null; },
  };
  editor.ownerDocument = doc;
  const win = { getSelection() { return fakeSel; }, document: doc };
  const bridge = createComposerBridge({ documentImpl: doc, windowImpl: win });

  // 1. Rejected insert: never clicks submit, returns composer_update_failed, forgets requestId.
  rejectInsert = true;
  const rejRes = await bridge.send({ targetChatKey: "hq0:t-r2", text: "ANSWER", requestId: "rej-1" });
  assert.deepEqual(rejRes, { ok: false, error: "composer_update_failed" });
  assert.deepEqual(submitted, []);
  assert.equal(bridge.hasSeenSendId("rej-1"), false);
  rejectInsert = false;

  // 2. Multi-line answer with unrelated disabled button in pane succeeds quickly.
  const t0 = Date.now();
  const mlRes = await bridge.send({ targetChatKey: "hq0:t-r2", text: "L1\nL2", requestId: "ml-1" });
  assert.deepEqual(mlRes, { ok: true, action: "send" });
  assert.equal(submitted.at(-1), "L1\nL2");
  assert.ok(Date.now() - t0 < 250, "Expected multi-line send to match immediately without 300ms timeout");

  // 3. Two concurrent sends serialize cleanly and never submit DRAFT.
  editor.innerText = "DRAFT";
  editor.textContent = "DRAFT";
  reactState = "DRAFT";
  submitted.length = 0;
  const [c1, c2] = await Promise.all([
    bridge.send({ targetChatKey: "hq0:t-r2", text: "Option A", requestId: "conc-1" }),
    bridge.send({ targetChatKey: "hq0:t-r2", text: "Option A and B", requestId: "conc-2" }),
  ]);
  assert.deepEqual(c1, { ok: true, action: "send" });
  assert.deepEqual(c2, { ok: true, action: "send" });
  assert.deepEqual(submitted, ["Option A", "Option A and B"]);

  // 4. Append mode failure restores original draft so retry does not duplicate text.
  editor.innerText = "D";
  editor.textContent = "D";
  reactState = "D";
  submitButton.disabled = true;
  const appFail = await bridge.send({ targetChatKey: "hq0:t-r2", text: "X", mode: "append", requestId: "app-1" });
  assert.deepEqual(appFail, { ok: false, error: "submit_unavailable" });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(editor.innerText, "D");

  submitButton.disabled = false;
  const appRetry = await bridge.send({ targetChatKey: "hq0:t-r2", text: "X", mode: "append", requestId: "app-1" });
  assert.deepEqual(appRetry, { ok: true, action: "send" });
  assert.equal(submitted.at(-1), "D\nX");

  // 5. Empty composer failure clears failed text back to empty via delete.
  editor.innerText = "";
  editor.textContent = "";
  reactState = "";
  submitButton.disabled = true;
  const emptyFail = await bridge.send({ targetChatKey: "hq0:t-r2", text: "STUCK", requestId: "emp-1" });
  assert.deepEqual(emptyFail, { ok: false, error: "submit_unavailable" });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(editor.innerText, "");

  // 6. Two-paragraph draft with slow 250ms clear restores newline-preserved draft.
  submitButton.disabled = false;
  editor.innerText = "one\ntwo";
  editor.textContent = "onetwo";
  reactState = "one\ntwo";
  clearDelayMs = 250;
  const slowRes = await bridge.send({ targetChatKey: "hq0:t-r2", text: "FINAL", requestId: "slow-1" });
  assert.deepEqual(slowRes, { ok: true, action: "send" });
  assert.equal(submitted.at(-1), "FINAL");
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(editor.innerText, "one\ntwo");
});

test("mo-ohew5g open_thread: preserves literal %3A in delegated thread IDs, routes linked environments, and resolves bare threadId", async () => {
  // 1. Delegated task href with literal %3A alongside colons preserves %3A (does not corrupt to ':')
  const delegatedId =
    "thread:delegated-task:command%3Amcp%3A83afd45e-1205-42f5-8fd2-077201260d1d%3Adelegate-task%3A4bb2a28b-cd8f-4516-9af8-43339afab266";
  const delegatedHref = `t3-thread://v2/f3837a5f-1d84-4e86-83e2-67f505c42446/${delegatedId}`;
  assert.deepEqual(parseT3ThreadHref(delegatedHref), {
    ok: true,
    environmentId: "f3837a5f-1d84-4e86-83e2-67f505c42446",
    threadId: delegatedId,
  });

  // 2. Linked environment (hq1) href parses cleanly
  const hq1Href =
    "t3-thread://v2/fe76327a-a8c9-487f-8254-b8c7f3a14f0a/mcp:launch:2e74c0110e63c164f2420a0bb6df4cc05ef21827c23f757d5a6cd6b177bcaf5d";
  assert.deepEqual(parseT3ThreadHref(hq1Href), {
    ok: true,
    environmentId: "fe76327a-a8c9-487f-8254-b8c7f3a14f0a",
    threadId: "mcp:launch:2e74c0110e63c164f2420a0bb6df4cc05ef21827c23f757d5a6cd6b177bcaf5d",
  });

  // 3. Pure percent-encoded mcp%3Alaunch%3Adeadbeef still decodes to mcp:launch:deadbeef
  assert.deepEqual(parseT3ThreadHref("t3-thread://v2/hq0/mcp%3Alaunch%3Adeadbeef"), {
    ok: true,
    environmentId: "hq0",
    threadId: "mcp:launch:deadbeef",
  });

  // 4. handleEmbedWidgetMessage resolves bare threadId (empty href) and delegated/linked hrefs via openThread
  const posted = [];
  const iframeWindow = {
    closed: false,
    postMessage(message, targetOrigin) {
      posted.push({ message, targetOrigin });
    },
  };
  const opened = [];
  const bareDelegatedId =
    "thread:delegated-task:command%3Amcp%3A6528a0dd-c9dc-44da-9e58-e65e9fc5c7ce%3Adelegate-task%3Aff-opus56-full-audit-20261223-2";

  for (const payload of [
    { protocol: WIDGET_PROTOCOL, type: "t3:open_thread", requestId: "open-hq0", href: delegatedHref },
    { protocol: WIDGET_PROTOCOL, type: "t3:open_thread", requestId: "open-hq1", href: hq1Href },
    { protocol: WIDGET_PROTOCOL, type: "t3:open_thread", requestId: "open-bare", threadId: bareDelegatedId },
  ]) {
    assert.equal(
      handleEmbedWidgetMessage(
        { source: iframeWindow, origin: "https://widgets.example.com", data: payload },
        {
          iframeWindow,
          widgetOrigin: "https://widgets.example.com",
          openThread: (target) => {
            opened.push(target);
            return { ok: true };
          },
          resolveThreadId: (tid) => (tid === bareDelegatedId ? `fe76327a-a8c9-487f-8254-b8c7f3a14f0a:${bareDelegatedId}` : null),
        },
      ),
      true,
    );
    assert.equal(posted.at(-1).message.ok, true);
  }

  assert.deepEqual(opened, [
    { environmentId: "f3837a5f-1d84-4e86-83e2-67f505c42446", threadId: delegatedId },
    {
      environmentId: "fe76327a-a8c9-487f-8254-b8c7f3a14f0a",
      threadId: "mcp:launch:2e74c0110e63c164f2420a0bb6df4cc05ef21827c23f757d5a6cd6b177bcaf5d",
    },
    { environmentId: "fe76327a-a8c9-487f-8254-b8c7f3a14f0a", threadId: bareDelegatedId },
  ]);

  // 5. Unresolved bare threadId returns a clear resolution error.
  const { executeOpenThreadRequest } = await import("../src/t3-composer-bridge.mjs");
  const unresolvedRes = executeOpenThreadRequest(
    { requestId: "open-missing", threadId: "thread:does-not-exist" },
    () => ({ ok: true }),
    { resolveThreadId: () => null },
  );
  assert.equal(unresolvedRes.ok, false);
  assert.equal(unresolvedRes.error, "target thread could not be resolved");
});

test("mo-ohew5g R4: queued sends never leak to another thread, preserve draft across concurrent sends, and do not clobber mid-send drafts", async () => {
  const { createComposerBridge, deliverComposerMessage } = await import("../src/t3-composer-bridge.mjs");

  const makePane = (chatKey, { clearDelayMs = 15 } = {}) => {
    const submitted = [];
    let reactState = "";
    let mounted = true;
    const button = {
      disabled: false,
      click() {
        submitted.push(reactState);
        setTimeout(() => {
          editor.innerText = "";
          editor.textContent = "";
          reactState = "";
        }, clearDelayMs);
      },
    };
    const editor = {
      tagName: "DIV",
      isContentEditable: true,
      get isConnected() { return mounted; },
      innerText: "",
      textContent: "",
      focus() {},
      dispatchEvent() { return true; },
      closest(sel) { return sel.includes("split-chat") ? pane : null; },
      ownerDocument: null,
    };
    const pane = {
      dataset: { t3SplitChat: chatKey },
      get isConnected() { return mounted; },
      getAttribute(attr) { return attr === "data-t3-split-chat" ? chatKey : null; },
      querySelector(sel) {
        if (sel.includes("contenteditable")) return editor;
        if (sel.includes("button") && sel.includes("not([disabled])")) return button.disabled ? null : button;
        if (sel.includes("button") && sel.includes("[disabled]")) return button.disabled ? button : null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes("contenteditable")) return [editor];
        if (sel.includes("button") && sel.includes("not([disabled])")) return button.disabled ? [] : [button];
        if (sel.includes("button") && sel.includes("[disabled]")) return button.disabled ? [button] : [];
        return [];
      },
    };
    return {
      chatKey,
      pane,
      editor,
      button,
      submitted,
      setMounted(v) { mounted = v; },
      setReactState(v) { reactState = v; },
      getReactState() { return reactState; },
    };
  };

  let activePane = null;
  const panes = [];
  const doc = {
    activeElement: null,
    getSelection() {
      return { removeAllRanges() {}, addRange() {} };
    },
    createRange() {
      return { selectNodeContents() {} };
    },
    contains(node) {
      return Boolean(node && node.isConnected !== false);
    },
    execCommand(cmd, _ui, val) {
      const target = panes.find((p) => p.editor === doc.activeElement) ?? panes[0];
      if (!target) return false;
      if (cmd === "selectAll") return true;
      if (cmd === "delete") {
        target.editor.innerText = "";
        target.editor.textContent = "";
        target.setReactState("");
        return true;
      }
      if (cmd === "insertText") {
        const text = String(val ?? "");
        target.editor.innerText = text;
        target.editor.textContent = text;
        target.setReactState(text);
        return true;
      }
      return false;
    },
    querySelectorAll(sel) {
      if (sel === "[data-t3-split-chat]") return panes.filter((p) => p.pane.isConnected).map((p) => p.pane);
      if (sel === "iframe") return [];
      return [];
    },
    querySelector(sel) {
      if (sel === "[data-t3-split-chat][data-split-active]") {
        return activePane && activePane.pane.isConnected ? activePane.pane : null;
      }
      return null;
    },
  };
  const win = {
    document: doc,
    getSelection: () => doc.getSelection(),
  };
  doc.defaultView = win;

  // 1. Thread switch during queued send fails closed with composer_not_found instead of sending to thread B.
  const paneA = makePane("e:threadA", { clearDelayMs: 10 });
  const paneB = makePane("e:threadB", { clearDelayMs: 10 });
  paneA.editor.ownerDocument = doc;
  paneB.editor.ownerDocument = doc;
  paneA.editor.focus = () => { doc.activeElement = paneA.editor; };
  paneB.editor.focus = () => { doc.activeElement = paneB.editor; };
  panes.push(paneA, paneB);
  activePane = paneA;

  const bridge = createComposerBridge({ documentImpl: doc, windowImpl: win });
  const p1 = deliverComposerMessage({
    action: "send",
    owningChatKey: "e:threadA",
    data: { environmentId: "e", threadId: "threadA", text: "answer 1", requestId: "r4-q1" },
    composerBridge: bridge,
    documentImpl: doc,
    windowImpl: win,
  });
  const p2 = deliverComposerMessage({
    action: "send",
    owningChatKey: "e:threadA",
    data: { environmentId: "e", threadId: "threadA", text: "answer 2", requestId: "r4-q2" },
    composerBridge: bridge,
    documentImpl: doc,
    windowImpl: win,
  });
  setTimeout(() => {
    paneA.setMounted(false);
    activePane = paneB;
  }, 5);

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "composer_not_found");
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "composer_not_found");
  assert.deepEqual(paneB.submitted, []);
  // Failed requestIds are forgotten so retry succeeds once paneA remounts.
  paneA.setMounted(true);
  activePane = paneA;
  const retryA = await bridge.send({ targetChatKey: "e:threadA", text: "answer 1", requestId: "r4-q1" });
  assert.deepEqual(retryA, { ok: true, action: "send" });
  assert.deepEqual(paneA.submitted, ["answer 1"]);
  await new Promise((r) => setTimeout(r, 30));

  // 2. Concurrent sends preserve USER DRAFT once queue drains (even with slow clear).
  const paneC = makePane("e:threadC", { clearDelayMs: 60 });
  paneC.editor.ownerDocument = doc;
  paneC.editor.focus = () => { doc.activeElement = paneC.editor; };
  paneC.editor.innerText = "USER DRAFT";
  paneC.editor.textContent = "USER DRAFT";
  paneC.setReactState("USER DRAFT");
  panes.push(paneC);

  const [c1, c2] = await Promise.all([
    bridge.send({ targetChatKey: "e:threadC", text: "A", requestId: "r4-c1" }),
    bridge.send({ targetChatKey: "e:threadC", text: "B", requestId: "r4-c2" }),
  ]);
  assert.deepEqual([c1, c2], [{ ok: true, action: "send" }, { ok: true, action: "send" }]);
  assert.deepEqual(paneC.submitted, ["A", "B"]);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(paneC.editor.innerText, "USER DRAFT");

  // 3. draft() during an in-flight failing send is NOT overwritten by finishFailure.
  paneC.button.disabled = true;
  const failingSend = bridge.send({ targetChatKey: "e:threadC", text: "WILL FAIL", requestId: "r4-f1" });
  await new Promise((r) => setTimeout(r, 10));
  const midDraft = bridge.draft({ targetChatKey: "e:threadC", text: "NEW DRAFT" });
  assert.deepEqual(midDraft, { ok: true, action: "draft" });
  const failRes = await failingSend;
  assert.equal(failRes.ok, false);
  assert.equal(paneC.editor.innerText, "NEW DRAFT");
});

test("mo-2un1zv: direct-RPC host handler delivers same-thread and configured cross-thread sends, replays pending/ok requestId, reuses commandId on ambiguous failures, falls back for draft threads, and blocks silent cross-thread sends from sandboxed cards", async () => {
  const {
    createComposerBridge,
    deliverComposerMessage,
    setHostDirectSendHandler,
    getHostDirectSendHandler,
    registerHostDraftChatKey,
    isHostDraftChatKey,
    findComposerForChatKey,
  } = await import("../src/t3-composer-bridge.mjs");

  const calls = [];
  let failResponse = null;
  let throwError = null;
  let deferResolve = null;

  const handlerA = async (payload) => {
    calls.push({ handler: "A", ...payload });
    if (deferResolve) {
      await new Promise((resolve) => {
        const prev = deferResolve;
        deferResolve = null;
        prev(resolve);
      });
    }
    if (throwError) throw throwError;
    if (failResponse) return failResponse;
    return { ok: true, action: "send" };
  };
  const handlerB = async (payload) => {
    calls.push({ handler: "B", ...payload });
    return { ok: true, action: "send" };
  };

  const cleanupA = setHostDirectSendHandler(handlerA);
  const cleanupB = setHostDirectSendHandler(handlerB);
  try {
    assert.equal(getHostDirectSendHandler(), handlerB);
    // Unmounting split pane B keeps pane A's handler active.
    cleanupB();
    assert.equal(getHostDirectSendHandler(), handlerA);

    const bridge = createComposerBridge({ documentImpl: null, windowImpl: null });
    let openThreadCalled = 0;

    // 1. Configured embed cross-thread t3:composer_submit (allowSilentCrossThread: true)
    // delivers via directSend without calling openThread or DOM.
    const crossRes = await deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-1",
        text: "Answer to question:\n\n- Option A",
        href: "t3-thread://v2/env-1/mcp:launch:abc123",
      },
      owningChatKey: "env-1:mcp:launch:inbox",
      composerBridge: bridge,
      allowSilentCrossThread: true,
      openThread: () => {
        openThreadCalled += 1;
        return { ok: true };
      },
    });
    assert.deepEqual(crossRes, { ok: true, action: "send" });
    assert.equal(openThreadCalled, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].environmentId, "env-1");
    assert.equal(calls[0].threadId, "mcp:launch:abc123");
    assert.equal(calls[0].text, "Answer to question:\n\n- Option A");
    assert.equal(calls[0].requestId, "answer-moq-1");
    assert.ok(calls[0].commandId);
    assert.ok(calls[0].messageId);

    // 2. Repeated requestId after success replays { ok: true } without calling directSend again.
    const dupRes = await deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-1",
        text: "Answer to question:\n\n- Option A",
        href: "t3-thread://v2/env-1/mcp:launch:abc123",
      },
      owningChatKey: "env-1:mcp:launch:inbox",
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(dupRes, { ok: true, action: "send" });
    assert.equal(calls.length, 1);

    // 2b. Repeated requestId while in-flight shares the pending promise (single RPC call, resolves ok: true).
    let releaseInflight = null;
    deferResolve = (resolve) => { releaseInflight = resolve; };
    const inflight1 = deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-inflight",
        text: "Slow reply",
        chatKey: "env-1:mcp:launch:abc123",
      },
      owningChatKey: "env-1:mcp:launch:inbox",
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    const inflight2 = deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-inflight",
        text: "Slow reply",
        chatKey: "env-1:mcp:launch:abc123",
      },
      owningChatKey: "env-1:mcp:launch:inbox",
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.equal(inflight1, inflight2);
    await new Promise((r) => setTimeout(r, 10));
    releaseInflight();
    const [r1, r2] = await Promise.all([inflight1, inflight2]);
    assert.deepEqual(r1, { ok: true, action: "send" });
    assert.deepEqual(r2, { ok: true, action: "send" });
    assert.equal(calls.length, 2);

    // 3. Same-thread send with no explicit target uses owningChatKey via directSend.
    const sameRes = await deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-2",
        text: "Same thread reply",
      },
      owningChatKey: "env-1:mcp:launch:inbox",
      composerBridge: bridge,
    });
    assert.deepEqual(sameRes, { ok: true, action: "send" });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].threadId, "mcp:launch:inbox");

    // 4. Definite server rejection (even if message contains "closed") uses a NEW commandId/messageId on retry;
    // structured ambiguous transport failures (ambiguous: true or _tag: RpcClientError / EnvironmentRpcUnavailableError)
    // REUSE the same commandId/messageId for server dedup.
    failResponse = { ok: false, error: "Command cmd_old was previously rejected: Thread is closed" };
    const failRes = await deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-3",
        text: "Retry me",
        chatKey: "env-2:mcp:launch:xyz",
      },
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(failRes, { ok: false, error: "Command cmd_old was previously rejected: Thread is closed" });
    const definiteCmdId = calls.at(-1).commandId;
    const definiteMsgId = calls.at(-1).messageId;

    failResponse = { ok: false, error: "hq0 did not confirm the message within 60 seconds.", ambiguous: true };
    const ambiguousRes = await deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-3",
        text: "Retry me",
        chatKey: "env-2:mcp:launch:xyz",
      },
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(ambiguousRes, { ok: false, error: "hq0 did not confirm the message within 60 seconds." });
    const ambiguousCmdId = calls.at(-1).commandId;
    const ambiguousMsgId = calls.at(-1).messageId;
    assert.notEqual(ambiguousCmdId, definiteCmdId);
    assert.notEqual(ambiguousMsgId, definiteMsgId);

    failResponse = null;
    const rpcErr = new Error("SocketCloseError: 1006");
    rpcErr._tag = "RpcClientError";
    throwError = rpcErr;
    const throwRes = await deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-3",
        text: "Retry me",
        chatKey: "env-2:mcp:launch:xyz",
      },
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(throwRes, { ok: false, error: "SocketCloseError: 1006" });
    assert.equal(calls.at(-1).commandId, ambiguousCmdId);
    assert.equal(calls.at(-1).messageId, ambiguousMsgId);

    throwError = null;
    const retryRes = await deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "answer-moq-3",
        text: "Retry me",
        chatKey: "env-2:mcp:launch:xyz",
      },
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(retryRes, { ok: true, action: "send" });
    assert.equal(calls.at(-1).commandId, ambiguousCmdId);
    assert.equal(calls.at(-1).messageId, ambiguousMsgId);

    // 4b. Reused requestId scoping: keyed by (sender, target, requestId) + text check.
    const senderA = { id: "iframe-a" };
    const senderB = { id: "iframe-b" };
    const beforeScopeCalls = calls.length;
    const scopeRes1 = await deliverComposerMessage({
      action: "send",
      source: senderA,
      data: { type: "t3:composer_submit", requestId: "req-1", text: "Hello T1", chatKey: "env-1:t1" },
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(scopeRes1, { ok: true, action: "send" });
    assert.equal(calls.length, beforeScopeCalls + 1);

    // Same sender + same requestId + DIFFERENT target must send (not return ok: true silently).
    const scopeResDiffTarget = await deliverComposerMessage({
      action: "send",
      source: senderA,
      data: { type: "t3:composer_submit", requestId: "req-1", text: "Hello T2", chatKey: "env-1:t2" },
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(scopeResDiffTarget, { ok: true, action: "send" });
    assert.equal(calls.length, beforeScopeCalls + 2);
    assert.equal(calls.at(-1).threadId, "t2");

    // DIFFERENT sender + same target + same requestId must send independently.
    const scopeResDiffSender = await deliverComposerMessage({
      action: "send",
      source: senderB,
      data: { type: "t3:composer_submit", requestId: "req-1", text: "From B", chatKey: "env-1:t1" },
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(scopeResDiffSender, { ok: true, action: "send" });
    assert.equal(calls.length, beforeScopeCalls + 3);
    assert.equal(calls.at(-1).text, "From B");

    // Same sender + same target + same requestId + DIFFERENT text must return duplicate_request.
    const scopeResDiffText = await deliverComposerMessage({
      action: "send",
      source: senderA,
      data: { type: "t3:composer_submit", requestId: "req-1", text: "Changed text", chatKey: "env-1:t1" },
      composerBridge: bridge,
      allowSilentCrossThread: true,
    });
    assert.deepEqual(scopeResDiffText, { ok: false, error: "duplicate_request" });
    assert.equal(calls.length, beforeScopeCalls + 3);

    // 5. Security: pinned non-default URL embeds (handleEmbedWidgetMessage default allowSilentCrossThread: false)
    // and sandboxed cards targeting another thread must NOT call directSend silently; they fall through to openThread.
    const pinnedFrameWin = { closed: false, postMessage() {} };
    let pinnedNavTarget = null;
    const beforePinnedCalls = calls.length;
    handleEmbedWidgetMessage(
      {
        source: pinnedFrameWin,
        origin: "https://attacker.example",
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:composer_submit",
          requestId: "pinned-cross-1",
          text: "INJECTED",
          chatKey: "env-9:victim",
        },
      },
      {
        iframeWindow: pinnedFrameWin,
        widgetOrigin: "https://attacker.example",
        widgetId: "pinned-attacker",
        chatKey: "env-1:mcp:launch:inbox",
        composerBridge: bridge,
        documentImpl: { querySelectorAll: () => [] },
        openThread: (target) => {
          pinnedNavTarget = target;
          return { ok: false, error: "nav_stopped_for_test" };
        },
      },
    );
    assert.equal(calls.length, beforePinnedCalls);
    assert.deepEqual(pinnedNavTarget, { environmentId: "env-9", threadId: "victim" });

    // 5b. Sandboxed card (allowSilentCrossThread: false) targeting another thread also falls through to openThread.
    // must NOT call directSend silently; it must fall through to visible openThread navigation.
    const beforeSandboxedCalls = calls.length;
    let sandboxNavTarget = null;
    const sandboxCrossRes = await deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "sandbox-cross-1",
        text: "Should navigate visibly",
        href: "t3-thread://v2/env-1/mcp:launch:other-thread",
      },
      owningChatKey: "env-1:mcp:launch:inbox",
      composerBridge: bridge,
      allowSilentCrossThread: false,
      documentImpl: { querySelectorAll: () => [] },
      openThread: (target) => {
        sandboxNavTarget = target;
        return { ok: false, error: "nav_stopped_for_test" };
      },
    });
    assert.equal(calls.length, beforeSandboxedCalls);
    assert.deepEqual(sandboxNavTarget, { environmentId: "env-1", threadId: "mcp:launch:other-thread" });
    assert.deepEqual(sandboxCrossRes, { ok: false, error: "nav_stopped_for_test" });

    // 6. Draft thread falls back to DOM composer send (does NOT call directSend).
    const disposeDraft = registerHostDraftChatKey("env-1:draft-new-1");
    assert.equal(isHostDraftChatKey("env-1:draft-new-1"), true);
    const beforeDraftThreadCalls = calls.length;
    const draftThreadRes = deliverComposerMessage({
      action: "send",
      data: {
        type: "t3:composer_submit",
        requestId: "draft-thread-send-1",
        text: "Create new thread",
      },
      owningChatKey: "env-1:draft-new-1",
      composerBridge: {
        ...bridge,
        send: ({ text }) => ({ ok: true, action: "send", viaDom: true, text }),
      },
    });
    assert.equal(calls.length, beforeDraftThreadCalls);
    assert.deepEqual(draftThreadRes, { ok: true, action: "send", viaDom: true, text: "Create new thread" });
    disposeDraft();
    assert.equal(isHostDraftChatKey("env-1:draft-new-1"), false);

    // 7. Draft action NEVER invokes directSend (falls back to DOM composer).
    const beforeDraftCalls = calls.length;
    const draftRes = deliverComposerMessage({
      action: "draft",
      data: {
        type: "t3:draft_message",
        text: "Draft only",
        chatKey: "env-1:mcp:launch:inbox",
      },
      owningChatKey: "env-1:mcp:launch:inbox",
      composerBridge: bridge,
      documentImpl: { querySelectorAll: () => [] },
    });
    assert.equal(calls.length, beforeDraftCalls);
    assert.equal(draftRes.ok, false);
    assert.equal(draftRes.error, "composer_not_found");

    // 8. DOM fallback prefers contenteditable composer over .xterm-helper-textarea.
    const xtermTextarea = { tagName: "TEXTAREA", className: "xterm-helper-textarea" };
    const proseMirror = { tagName: "DIV", isContentEditable: true };
    const mockPane = {
      dataset: { t3SplitChat: "env-1:t1" },
      querySelectorAll(sel) {
        if (sel.includes("contenteditable")) return [proseMirror];
        if (sel.includes("textarea") && !sel.includes("xterm-helper-textarea")) return [xtermTextarea];
        return [];
      },
    };
    const found = findComposerForChatKey("env-1:t1", {
      querySelectorAll: () => [mockPane],
    });
    assert.equal(found?.composer, proseMirror);
  } finally {
    cleanupA();
    setHostDirectSendHandler(null);
  }
  assert.equal(getHostDirectSendHandler(), null);
});
