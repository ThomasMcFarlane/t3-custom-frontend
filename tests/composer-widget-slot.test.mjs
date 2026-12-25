import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ComposerWidgetSlot,
  DEFAULT_EMBED_HEIGHT,
  DEFAULT_UNTAGGED_STATE_GRACE_MS,
  DEFAULT_WIDGETS_STORAGE_KEY,
  HOST_THEME_CSS_VARS,
  MAX_EMBED_STATE_CACHE_ENTRIES,
  MIN_WIDGET_HEIGHT,
  PINNED_WIDGET_STORAGE_PREFIX,
  RUNTIME_CONFIG_PATH,
  WIDGET_PROTOCOL,
  WarmComposerEmbedLayer,
  buildEmbedUrl,
  buildWidgetContextMessage,
  createEmbedWidgetStateCache,
  createPinnedWidgetStore,
  createRuntimeConfigStore,
  createThemeStore,
  createWarmEmbedHostRegistry,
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
import { createSplitWorkspace } from "../src/chat-splits.mjs";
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
      voiceDockActive: false,
      voiceJoined: false,
      voiceJoinMode: "none",
      rightPanelAvailable: false,
      capabilities: { voice: true, rightPanel: false },
    },
  );
  assert.equal(
    buildWidgetContextMessage({ voiceDockActive: true }).voiceDockActive,
    true,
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
    collapsedHeight: DEFAULT_EMBED_HEIGHT,
    pillWidth: null,
    voiceSlotRect: null,
    expanded: true,
    title: "Status Bar",
    badge: "3",
    iconUrl: "https://widgets.example.com/icon.png",
  });

  const withPillWidth = parseWidgetStateMessage(
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      visible: true,
      expanded: false,
      height: 36,
      pillWidth: 248.4,
    },
    shown,
  );
  assert.equal(withPillWidth.pillWidth, 248);
  const clampedLow = parseWidgetStateMessage(
    { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", pillWidth: 12 },
    withPillWidth,
  );
  assert.equal(clampedLow.pillWidth, 80);
  const clampedHigh = parseWidgetStateMessage(
    { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", pillWidth: 4000 },
    withPillWidth,
  );
  assert.equal(clampedHigh.pillWidth, 960);
  const clearedWidth = parseWidgetStateMessage(
    { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", pillWidth: null },
    withPillWidth,
  );
  assert.equal(clearedWidth.pillWidth, null);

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
    "--background": "#0f1117",
    "--card": "#0f1117",
    "--secondary": "#1a1f2b",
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
  const pillWidgets = slotEl.props.children[0];
  assert.equal(pillWidgets.key, "pill-widgets");
  assert.equal(pillWidgets.props.children.length, 2);
  const [defaultChild, manualChild] = pillWidgets.props.children;
  assert.equal(defaultChild.key, "embed:default:global-dock");
  assert.equal(manualChild.key, "embed:hq0:t-1:manual-embed");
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
  assert.equal(defaultOnlySlot.props.children[0].props.children[0].key, "embed:default:global-dock");
});

test("mo-bii0eg: {thread} token, inbox/project scopes, title-only stability, 0px hidden height, and warm default key", () => {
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
      widgetId: "custom-pill",
      kind: "url",
      title: "Custom Pill",
      url: "https://widgets.example.com/embed/status-dock",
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
  assert.equal(slotA.props.children[0].props.children[0].key, "embed:default:custom-pill");
  assert.equal(slotB.props.children[0].props.children[0].key, "embed:default:custom-pill");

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

  const childA = slotA.props.children[0].props.children[0];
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
  frameStates[2] = {
    key: frameStates[2].key,
    state: { ...frameStates[2].state, visible: true, height: 44 },
  };
  renderFrame({ threadTitle: "Renamed Thread A" });
  // Run state sync and frameSrc identity effects so adding threadTitle to deps would fail this test.
  frameEffects[0].fn();
  frameEffects[1].fn();
  const afterRename = renderFrame({ threadTitle: "Renamed Thread A" });
  assert.equal(afterRename.props["data-visible"], "true");
  assert.equal(afterRename.props.children[0].props.style.height, "44px");
  assert.equal(afterRename.props.children[0].props.src, initialSrc);
});

test("mo-pbelg5: createEmbedWidgetStateCache enforces bounded LRU eviction and per-thread isolation", () => {
  assert.ok(MAX_EMBED_STATE_CACHE_ENTRIES >= 50);
  const cache = createEmbedWidgetStateCache({ maxEntries: 2 });

  assert.equal(cache.get("hq0:t-1", "momento-dock"), null);
  cache.set("hq0:t-1", "momento-dock", {
    visible: true,
    height: 12, // clamped to MIN_WIDGET_HEIGHT
    expanded: true,
    title: "Momento",
    badge: "3",
    iconUrl: "https://momento.example.com/icon.png",
  });
  cache.set("hq0:t-2", "momento-dock", {
    visible: false,
    height: 60,
    expanded: false,
    title: "Momento",
  });
  assert.equal(cache.size(), 2);

  // Touch t-1 so t-2 becomes least-recently used.
  const hit1 = cache.get("hq0:t-1", "momento-dock");
  assert.deepEqual(hit1, {
    visible: true,
    height: MIN_WIDGET_HEIGHT,
    collapsedHeight: DEFAULT_EMBED_HEIGHT,
    pillWidth: null,
    voiceSlotRect: null,
    expanded: true,
    title: "Momento",
    badge: "3",
    iconUrl: "https://momento.example.com/icon.png",
  });

  // Adding t-3 evicts t-2 while keeping t-1.
  cache.set("hq0:t-3", "momento-dock", { visible: true, height: 48 });
  assert.equal(cache.size(), 2);
  assert.equal(cache.get("hq0:t-2", "momento-dock"), null);
  assert.equal(cache.get("hq0:t-1", "momento-dock")?.visible, true);
  assert.equal(cache.get("hq0:t-3", "momento-dock")?.height, 48);

  assert.equal(cache.delete("hq0:t-1", "momento-dock"), true);
  assert.equal(cache.size(), 1);
  cache.clear();
  assert.equal(cache.size(), 0);
});

test("mo-pbelg5: warm default iframe stays mounted across thread switches, posts live scope/context, and caches per-thread visibility/height", () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const prevWindow = globalThis.window;
  const messageListeners = new Set();
  globalThis.window = {
    location: { origin: "https://t3.example.com" },
    addEventListener(type, fn) {
      if (type === "message") messageListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "message") messageListeners.delete(fn);
    },
  };

  try {
    const embedStateCache = createEmbedWidgetStateCache();
    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const pinnedByChat = new Map([
      [
        "hq0:thread-A",
        [
          normalisePinnedWidget({
            widgetId: "custom-pinned",
            url: "https://pinned.example.com/bar?scope=all",
            title: "Pinned Bar",
          }),
        ],
      ],
      [
        "hq0:thread-B",
        [
          normalisePinnedWidget({
            widgetId: "custom-pinned",
            url: "https://pinned.example.com/bar?scope=all",
            title: "Pinned Bar",
          }),
        ],
      ],
    ]);
    const pinnedStore = {
      subscribe: () => () => {},
      getForChat: (key) => pinnedByChat.get(key) ?? [],
      unpin() {},
      toggleCollapsed() {},
    };
    let defaultUrl = "https://widgets.example.com/embed/status-dock?scope={scope}&project={project}&thread={thread}";
    const runtimeConfigStore = {
      subscribe: () => () => {},
      getSnapshot: () => [{
        widgetId: "custom-dock",
        kind: "url",
        title: "Custom Dock",
        url: defaultUrl,
      }],
    };

    const makeHookHost = () => {
      const slots = [];
      const effectEntries = [];
      let idx = 0;
      let effectIdx = 0;
      const React = {
        useState(init) {
          const i = idx++;
          if (i >= slots.length) slots.push(typeof init === "function" ? init() : init);
          return [slots[i], (next) => {
            slots[i] = typeof next === "function" ? next(slots[i]) : next;
          }];
        },
        useRef(init) {
          const i = idx++;
          if (i >= slots.length) slots.push({ current: init });
          return slots[i];
        },
        useCallback(fn) { return fn; },
        useEffect(fn, deps) {
          const ei = effectIdx++;
          const prev = effectEntries[ei];
          const changed = !prev || !deps || !prev.deps
            || deps.length !== prev.deps.length
            || deps.some((d, j) => !Object.is(d, prev.deps[j]));
          effectEntries[ei] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: changed };
        },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      };
      return {
        React,
        reset() {
          idx = 0;
          effectIdx = 0;
        },
        flushEffects() {
          for (const entry of effectEntries) {
            if (!entry.dirty) continue;
            entry.dirty = false;
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = entry.fn() ?? null;
          }
        },
        cleanupAll() {
          for (const entry of effectEntries) {
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = null;
          }
        },
        slots,
      };
    };

    const slotHost = makeHookHost();
    const renderSlot = (props) => {
      slotHost.reset();
      return ComposerWidgetSlot({
        React: slotHost.React,
        jsx,
        themeStore,
        pinnedStore,
        runtimeConfigStore,
        embedStateCache,
        ...props,
      });
    };

    const posted = [];
    const iframeWindow = {
      closed: false,
      postMessage(message, targetOrigin) {
        posted.push({ message, targetOrigin });
      },
    };
    const frameHost = makeHookHost();
    const renderDefaultFrame = (slotEl) => {
      const child = slotEl.props.children[0].props.children.find((c) => c.props.widget.widgetId === "custom-dock");
      frameHost.reset();
      const tree = child.type({ ...child.props, React: frameHost.React, jsx });
      // Attach the fake contentWindow to iframeRef (hook slot 0).
      frameHost.slots[0].current = { contentWindow: iframeWindow };
      frameHost.flushEffects();
      return { child, tree };
    };

    // 1. Mount on Inbox thread: default key is warm, starts hidden, posts scope="inbox".
    const slotInbox = renderSlot({
      chatKey: "hq0:inbox-1",
      threadId: "inbox-1",
      environmentId: "hq0",
      projectKey: "Org/Inbox",
      threadTitle: "Inbox",
    });
    const inboxDefaultChild = slotInbox.props.children[0].props.children.find((c) => c.props.widget.widgetId === "custom-dock");
    assert.equal(inboxDefaultChild.key, "embed:default:custom-dock");
    assert.equal(slotInbox.props["data-has-visible"], "false");

    const { tree: inboxTree } = renderDefaultFrame(slotInbox);
    const initialIframeSrc = inboxTree.props.children[0].props.src;
    assert.equal(inboxTree.props["data-visible"], "false");
    assert.equal(inboxTree.props.children[0].props.style.height, "0px");
    assert.equal(posted.at(-1).targetOrigin, "https://widgets.example.com");
    assert.equal(posted.at(-1).message.type, "t3:widget_context");
    assert.equal(posted.at(-1).message.chatKey, "hq0:inbox-1");
    assert.equal(posted.at(-1).message.scope, "inbox");

    // Warm iframe reports visible: true, height: 52 for Inbox.
    assert.equal(messageListeners.size, 1);
    const [onWindowMessage] = [...messageListeners];
    onWindowMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_state",
        visible: true,
        height: 52,
        badge: "4",
      },
    });
    const { tree: inboxVisibleTree } = renderDefaultFrame(slotInbox);
    assert.equal(inboxVisibleTree.props["data-visible"], "true");
    assert.equal(inboxVisibleTree.props.children[0].props.style.height, "52px");
    const slotInboxAfter = renderSlot({
      chatKey: "hq0:inbox-1",
      threadId: "inbox-1",
      environmentId: "hq0",
      projectKey: "Org/Inbox",
      threadTitle: "Inbox",
    });
    assert.equal(slotInboxAfter.props["data-has-visible"], "true");

    // 2. Switch to an unvisited Project Orchestrator thread:
    //    - Same warm React key (no unmount!)
    //    - iframe.src is UNCHANGED (no reload!)
    //    - Immediately defaults hidden (no flash of Inbox pill!)
    //    - Immediately posts t3:widget_context with live scope="project" (explicitUrlScope does NOT override!)
    const slotProject = renderSlot({
      chatKey: "hq0:orch-1",
      threadId: "orch-1",
      environmentId: "hq0",
      projectKey: "DynacomSolutions/momento",
      threadTitle: "Momento Orchestrator",
    });
    assert.equal(slotProject.props.children[0].props.children[0].key, "embed:default:custom-dock");
    assert.equal(slotProject.props["data-has-visible"], "false");

    const { tree: projectTree } = renderDefaultFrame(slotProject);
    assert.equal(projectTree.props.children[0].props.src, initialIframeSrc);
    assert.equal(projectTree.props["data-visible"], "false");
    assert.equal(projectTree.props.children[0].props.style.height, "0px");
    assert.equal(posted.at(-1).message.chatKey, "hq0:orch-1");
    assert.equal(posted.at(-1).message.threadId, "orch-1");
    assert.equal(posted.at(-1).message.projectKey, "DynacomSolutions/momento");
    assert.equal(posted.at(-1).message.scope, "project");

    // Untagged late t3:widget_state right after switching is ignored during the grace window.
    onWindowMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_state",
        visible: true,
        height: 99,
      },
    });
    const { tree: projectStillHiddenTree } = renderDefaultFrame(slotProject);
    assert.equal(projectStillHiddenTree.props["data-visible"], "false");
    assert.equal(embedStateCache.get("hq0:orch-1", "custom-dock"), null);

    // Warm iframe reports tagged visible: true, height: 76 on the project thread.
    onWindowMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_state",
        chatKey: "hq0:orch-1",
        visible: true,
        height: 76,
      },
    });
    const { tree: projectVisibleTree } = renderDefaultFrame(slotProject);
    assert.equal(projectVisibleTree.props["data-visible"], "true");
    assert.equal(projectVisibleTree.props.children[0].props.style.height, "76px");

    // 3. Switch to an unvisited normal thread (thread-A) with a manually pinned widget alongside:
    //    - Default widget has warm key, unchanged src, starts hidden, posts scope="thread".
    //    - Pinned widget keeps per-chat key "embed:hq0:thread-A:custom-pinned".
    const slotThreadA = renderSlot({
      chatKey: "hq0:thread-A",
      threadId: "thread-A",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      threadTitle: "Warm pill task",
    });
    const defaultA = slotThreadA.props.children[0].props.children.find((c) => c.props.widget.widgetId === "custom-dock");
    const pinnedA = slotThreadA.props.children[0].props.children.find((c) => c.props.widget.widgetId === "custom-pinned");
    assert.equal(defaultA.key, "embed:default:custom-dock");
    assert.equal(pinnedA.key, "embed:hq0:thread-A:custom-pinned");

    const { tree: threadATree } = renderDefaultFrame(slotThreadA);
    assert.equal(threadATree.props.children[0].props.src, initialIframeSrc);
    assert.equal(threadATree.props["data-visible"], "false");
    assert.equal(posted.at(-1).message.chatKey, "hq0:thread-A");
    assert.equal(posted.at(-1).message.scope, "thread");

    // Non-default pinned widget with static ?scope=all still keeps explicit scope="all" and per-chat key on thread-B.
    const slotThreadB = renderSlot({
      chatKey: "hq0:thread-B",
      threadId: "thread-B",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      threadTitle: "Another thread",
    });
    const pinnedB = slotThreadB.props.children[0].props.children.find((c) => c.props.widget.widgetId === "custom-pinned");
    assert.equal(pinnedB.key, "embed:hq0:thread-B:custom-pinned");
    const pinnedPosted = [];
    const pinnedIframeWin = { closed: false, postMessage: (m, o) => pinnedPosted.push({ m, o }) };
    const pinnedHost = makeHookHost();
    pinnedHost.reset();
    pinnedB.type({ ...pinnedB.props, React: pinnedHost.React, jsx });
    pinnedHost.slots[0].current = { contentWindow: pinnedIframeWin };
    pinnedHost.flushEffects();
    assert.equal(pinnedPosted.at(-1).m.scope, "all");
    pinnedHost.cleanupAll();

    // 4. Switch BACK to Inbox: INSTANTLY restores cached visible=true & height=52px on first render!
    const slotBackToInbox = renderSlot({
      chatKey: "hq0:inbox-1",
      threadId: "inbox-1",
      environmentId: "hq0",
      projectKey: "Org/Inbox",
      threadTitle: "Inbox",
    });
    assert.equal(slotBackToInbox.props["data-has-visible"], "true");
    const { tree: restoredInboxTree } = renderDefaultFrame(slotBackToInbox);
    assert.equal(restoredInboxTree.props["data-visible"], "true");
    assert.equal(restoredInboxTree.props.children[0].props.style.height, "52px");
    assert.equal(restoredInboxTree.props.children[0].props.src, initialIframeSrc);
    assert.equal(posted.at(-1).message.chatKey, "hq0:inbox-1");
    assert.equal(posted.at(-1).message.scope, "inbox");

    // Out-of-order t3:widget_state tagged for orch-1 while viewing inbox-1 updates orch-1 cache only.
    onWindowMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_state",
        chatKey: "hq0:orch-1",
        visible: true,
        height: 92,
      },
    });
    assert.equal(embedStateCache.get("hq0:orch-1", "custom-dock")?.height, 92);
    assert.equal(embedStateCache.get("hq0:inbox-1", "custom-dock")?.height, 52);

    // 5. Query-only URL config changes (&view=a -> &view=b) DO reload default widgets,
    //    while thread switches keep the same template and do NOT reload.
    defaultUrl = "https://widgets.example.com/embed/status-dock?scope={scope}&project={project}&thread={thread}&view=b";
    const slotQueryChanged = renderSlot({
      chatKey: "hq0:inbox-1",
      threadId: "inbox-1",
      environmentId: "hq0",
      projectKey: "Org/Inbox",
      threadTitle: "Inbox",
    });
    renderDefaultFrame(slotQueryChanged);
    const { tree: queryReloadedTree } = renderDefaultFrame(slotQueryChanged);
    assert.notEqual(queryReloadedTree.props.children[0].props.src, initialIframeSrc);
    assert.match(queryReloadedTree.props.children[0].props.src, /[?&]view=b(?:&|$)/);

    // 6. Changing the underlying template path ALSO reloads iframe.src.
    const srcAfterQueryChange = queryReloadedTree.props.children[0].props.src;
    defaultUrl = "https://widgets.example.com/embed/v2/status-dock?scope={scope}&project={project}&thread={thread}";
    const slotPathChanged = renderSlot({
      chatKey: "hq0:inbox-1",
      threadId: "inbox-1",
      environmentId: "hq0",
      projectKey: "Org/Inbox",
      threadTitle: "Inbox",
    });
    renderDefaultFrame(slotPathChanged);
    const { tree: reloadedTree } = renderDefaultFrame(slotPathChanged);
    assert.notEqual(reloadedTree.props.children[0].props.src, srcAfterQueryChange);
    assert.match(reloadedTree.props.children[0].props.src, /\/embed\/v2\/status-dock\?/);

    frameHost.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
  }
});

test("mo-pbelg5 R1: untagged t3:widget_state grace window and strict rejection once embed tags chatKey", () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const prevWindow = globalThis.window;
  const messageListeners = new Set();
  globalThis.window = {
    location: { origin: "https://t3.example.com" },
    addEventListener(type, fn) {
      if (type === "message") messageListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "message") messageListeners.delete(fn);
    },
  };

  try {
    let clock = 10_000;
    const now = () => clock;
    const embedStateCache = createEmbedWidgetStateCache();
    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const pinnedStore = { subscribe: () => () => {}, getForChat: () => [], unpin() {}, toggleCollapsed() {} };
    const runtimeConfigStore = {
      subscribe: () => () => {},
      getSnapshot: () => [{
        widgetId: "legacy-dock",
        kind: "url",
        title: "Legacy",
        url: "https://widgets.example.com/dock?scope={scope}&view=a",
      }],
    };

    const makeHookHost = () => {
      const slots = [];
      const effectEntries = [];
      let idx = 0;
      let effectIdx = 0;
      const React = {
        useState(init) {
          const i = idx++;
          if (i >= slots.length) slots.push(typeof init === "function" ? init() : init);
          return [slots[i], (next) => {
            slots[i] = typeof next === "function" ? next(slots[i]) : next;
          }];
        },
        useRef(init) {
          const i = idx++;
          if (i >= slots.length) slots.push({ current: init });
          return slots[i];
        },
        useCallback(fn) { return fn; },
        useEffect(fn, deps) {
          const ei = effectIdx++;
          const prev = effectEntries[ei];
          const changed = !prev || !deps || !prev.deps
            || deps.length !== prev.deps.length
            || deps.some((d, j) => !Object.is(d, prev.deps[j]));
          effectEntries[ei] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: changed };
        },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      };
      return {
        React,
        reset() { idx = 0; effectIdx = 0; },
        flushEffects() {
          for (const entry of effectEntries) {
            if (!entry.dirty) continue;
            entry.dirty = false;
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = entry.fn() ?? null;
          }
        },
        cleanupAll() {
          for (const entry of effectEntries) {
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = null;
          }
        },
        slots,
      };
    };

    const slotHost = makeHookHost();
    const frameHost = makeHookHost();
    const iframeWindow = { closed: false, postMessage() {} };
    const render = (chatKey, threadId) => {
      slotHost.reset();
      const slotEl = ComposerWidgetSlot({
        React: slotHost.React,
        jsx,
        chatKey,
        threadId,
        environmentId: "hq0",
        themeStore,
        pinnedStore,
        runtimeConfigStore,
        embedStateCache,
        warmEmbedRegistry: null,
        now,
        untaggedStateGraceMs: 1000,
      });
      const child = slotEl.props.children[0].props.children[0];
      frameHost.reset();
      const tree = child.type({ ...child.props, React: frameHost.React, jsx });
      frameHost.slots[0].current = { contentWindow: iframeWindow };
      frameHost.flushEffects();
      return tree;
    };

    // 1. Initial mount: untagged t3:widget_state is accepted (single-thread legacy embed compat).
    render("hq0:t-1", "t-1");
    const [onMessage] = [...messageListeners];
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, height: 48 },
    });
    assert.equal(render("hq0:t-1", "t-1").props["data-visible"], "true");

    // 2. Switch to t-2: untagged state within grace window (500ms < 1000ms) is ignored.
    clock += 100;
    render("hq0:t-2", "t-2");
    clock += 500;
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, height: 48 },
    });
    assert.equal(render("hq0:t-2", "t-2").props["data-visible"], "false");
    assert.equal(embedStateCache.get("hq0:t-2", "legacy-dock"), null);

    // 3. Past grace window (elapsed >= 1000ms) for a legacy embed that never tagged chatKey: accepted.
    clock += 600;
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, height: 64 },
    });
    assert.equal(render("hq0:t-2", "t-2").props["data-visible"], "true");
    assert.equal(embedStateCache.get("hq0:t-2", "legacy-dock")?.height, 64);

    // 4. Once the embed sends a tagged chatKey, untagged reports after future switches are strictly rejected
    //    even long after the grace window expires.
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", chatKey: "hq0:t-2", visible: true, height: 68 },
    });
    assert.equal(embedStateCache.get("hq0:t-2", "legacy-dock")?.height, 68);

    clock += 100;
    render("hq0:t-3", "t-3");
    clock += DEFAULT_UNTAGGED_STATE_GRACE_MS + 10_000;
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, height: 68 },
    });
    assert.equal(render("hq0:t-3", "t-3").props["data-visible"], "false");
    assert.equal(embedStateCache.get("hq0:t-3", "legacy-dock"), null);

    // Tagged message for t-3 succeeds.
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", chatKey: "hq0:t-3", visible: true, height: 72 },
    });
    assert.equal(render("hq0:t-3", "t-3").props["data-visible"], "true");
    assert.equal(embedStateCache.get("hq0:t-3", "legacy-dock")?.height, 72);

    frameHost.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
  }
});

test("mo-pbelg5 R1: reconciling React + DOM mount of createSplitWorkspace keeps the exact same <iframe> DOM node connected across A -> B -> A and split panes", () => {
  // Lightweight key-reconciling React + DOM harness:
  // - Unmounts and destroys DOM nodes whenever a sibling's type or key changes (including Chat's "chat:" + key)
  // - Reuses DOM nodes strictly when type + key match (WarmComposerEmbedLayer keyed by paneId)
  // - Tracks isConnected, reparentCount (reloads on reparent), src reloads, and postMessage calls
  function createReconcilingDomHarness() {
    const windowListeners = new Map();
    const documentListeners = new Map();
    const storageMap = new Map();

    class FakeElement {
      constructor(tagName) {
        this.tagName = tagName.toUpperCase();
        this.props = {};
        this.style = {};
        this.dataset = {};
        this.children = [];
        this.parentNode = null;
        this.parentElement = null;
        this.isConnected = false;
        this.reparentCount = 0;
        this.srcHistory = [];
        this._src = "";
        this._rect = { left: 0, top: 0, width: 640, height: 480 };
        if (this.tagName === "IFRAME") {
          const posted = [];
          this.postedMessages = posted;
          this.contentWindow = {
            closed: false,
            postMessage(message, targetOrigin) {
              posted.push({ message, targetOrigin });
            },
          };
        }
      }

      get src() { return this._src; }
      set src(val) {
        const next = String(val ?? "");
        if (next !== this._src) {
          this._src = next;
          this.srcHistory.push(next);
        }
      }

      get className() { return this.props.className ?? ""; }
      get classList() {
        const parts = () => String(this.className).split(/\s+/).filter(Boolean);
        return { contains: (cls) => parts().includes(cls) };
      }

      getAttribute(name) {
        if (name in this.props) return this.props[name] == null ? null : String(this.props[name]);
        return null;
      }

      setAttribute(name, val) {
        this.props[name] = String(val);
        if (name.startsWith("data-")) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = String(val);
        }
      }

      removeAttribute(name) {
        delete this.props[name];
      }

      getBoundingClientRect() {
        return { ...this._rect };
      }

      closest(selector) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, selector)) return cur;
          cur = cur.parentElement;
        }
        return null;
      }

      contains(node) {
        let cur = node;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      }

      querySelectorAll(selector) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (matchesSelector(child, selector)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }

      querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
      }

      _setConnected(connected) {
        this.isConnected = connected;
        for (const child of this.children) child._setConnected(connected);
      }

      appendChild(child) {
        if (child.parentNode && child.parentNode !== this) {
          child.reparentCount += 1;
          const idx = child.parentNode.children.indexOf(child);
          if (idx >= 0) child.parentNode.children.splice(idx, 1);
        } else if (child.parentNode === this) {
          const idx = this.children.indexOf(child);
          if (idx >= 0) this.children.splice(idx, 1);
        }
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        child._setConnected(this.isConnected);
        return child;
      }

      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
        child._setConnected(false);
        return child;
      }
    }

    function matchesSelector(el, selector) {
      if (!el || !(el instanceof FakeElement)) return false;
      if (selector.startsWith(".")) return el.classList.contains(selector.slice(1));
      const attrMatch = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      if (attrMatch) {
        const val = el.getAttribute(attrMatch[1]);
        return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
      }
      return el.tagName.toLowerCase() === selector.toLowerCase();
    }

    const rootContainer = new FakeElement("div");
    rootContainer.isConnected = true;
    const documentElement = new FakeElement("html");
    documentElement.isConnected = true;

    const doc = {
      documentElement,
      createElement: (tag) => new FakeElement(tag),
      querySelector: (sel) => rootContainer.querySelector(sel),
      querySelectorAll: (sel) => rootContainer.querySelectorAll(sel),
      elementsFromPoint: () => [],
      addEventListener(type, fn) {
        if (!documentListeners.has(type)) documentListeners.set(type, new Set());
        documentListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        documentListeners.get(type)?.delete(fn);
      },
    };

    const win = {
      location: { origin: "https://t3.example.com", pathname: "/" },
      document: doc,
      localStorage: {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k),
      },
      ResizeObserver: class FakeResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      addEventListener(type, fn) {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        windowListeners.get(type)?.delete(fn);
      },
      dispatchEvent(event) {
        const set = windowListeners.get(event.type);
        if (set) {
          for (const fn of [...set]) fn(event);
        }
        return true;
      },
    };

    // Real key-reconciling fiber runtime
    let currentFiber = null;
    let hookIndex = 0;
    let rootFiber = null;
    let rootElement = null;
    let rendering = false;
    let dirty = false;
    const pendingLayoutEffects = [];
    const pendingEffects = [];

    const jsx = (type, props, key) => ({
      $$typeof: "react.element",
      type,
      props: props ?? {},
      key: key !== undefined ? String(key) : null,
    });

    function flattenChildren(raw) {
      const out = [];
      const visit = (item) => {
        if (item == null || typeof item === "boolean" || typeof item === "string" || typeof item === "number") {
          return;
        }
        if (Array.isArray(item)) {
          for (const sub of item) visit(sub);
          return;
        }
        if (typeof item === "object" && item.$$typeof === "react.element") {
          out.push(item);
        }
      };
      visit(raw);
      return out;
    }

    function applyHostProps(dom, props) {
      dom.props = {};
      dom.dataset = {};
      for (const [k, v] of Object.entries(props)) {
        if (k === "children" || k === "ref" || k === "key") continue;
        if (k === "style" && v && typeof v === "object") {
          dom.style = { ...v };
          continue;
        }
        if (k === "src") {
          dom.src = v;
        }
        dom.props[k] = v;
        if (k.startsWith("data-") && v !== undefined && v !== null) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          dom.dataset[camel] = String(v);
        }
      }
      if (props.ref) {
        if (typeof props.ref === "function") props.ref(dom);
        else if (typeof props.ref === "object") props.ref.current = dom;
      }
    }

    function unmountFiber(fiber) {
      if (!fiber) return;
      for (const child of fiber.children ?? []) unmountFiber(child);
      if (fiber.hooks) {
        for (const h of fiber.hooks) {
          if (h?.kind === "effect" || h?.kind === "layoutEffect") {
            if (typeof h.cleanup === "function") h.cleanup();
            h.cleanup = null;
          }
          if (h?.kind === "syncStore" && typeof h.unsubscribe === "function") {
            h.unsubscribe();
            h.unsubscribe = null;
          }
        }
      }
      if (fiber.dom) {
        const ref = fiber.prevRef;
        if (typeof ref === "function") ref(null);
        else if (ref && typeof ref === "object") ref.current = null;
        if (fiber.dom.parentNode) fiber.dom.parentNode.removeChild(fiber.dom);
      }
    }

    function scheduleRerender() {
      if (rendering) {
        dirty = true;
        return;
      }
      flushRender();
    }

    function reconcileChildren(parentDom, oldChildren, newElements, contextValues) {
      const oldByKey = new Map();
      const oldByIndex = [];
      for (let i = 0; i < oldChildren.length; i += 1) {
        const f = oldChildren[i];
        if (f.key !== null) oldByKey.set(f.key, f);
        else oldByIndex[i] = f;
      }
      const used = new Set();
      const nextFibers = [];
      for (let i = 0; i < newElements.length; i += 1) {
        const el = newElements[i];
        const candidate = el.key !== null ? oldByKey.get(el.key) : oldByIndex[i];
        const reusable = candidate && candidate.type === el.type && !used.has(candidate) ? candidate : null;
        if (reusable) used.add(reusable);
        nextFibers.push(reconcileNode(parentDom, reusable, el, contextValues));
      }
      for (const old of oldChildren) {
        if (!used.has(old)) unmountFiber(old);
      }
      return nextFibers;
    }

    function reconcileNode(parentDom, oldFiber, el, contextValues) {
      if (typeof el.type === "object" && el.type?.$$context) {
        const nextCtx = new Map(contextValues);
        nextCtx.set(el.type, el.props.value);
        const fiber = oldFiber ?? { type: el.type, key: el.key, children: [] };
        fiber.children = reconcileChildren(parentDom, fiber.children, flattenChildren(el.props.children), nextCtx);
        return fiber;
      }
      if (typeof el.type === "string") {
        const fiber = oldFiber ?? {
          type: el.type,
          key: el.key,
          dom: doc.createElement(el.type),
          children: [],
          prevRef: null,
        };
        if (fiber.dom.parentNode !== parentDom) {
          parentDom.appendChild(fiber.dom);
        }
        fiber.prevRef = el.props.ref ?? null;
        applyHostProps(fiber.dom, el.props);
        fiber.children = reconcileChildren(fiber.dom, fiber.children, flattenChildren(el.props.children), contextValues);
        return fiber;
      }
      // Function component
      const fiber = oldFiber ?? {
        type: el.type,
        key: el.key,
        hooks: [],
        children: [],
        contextValues,
      };
      fiber.contextValues = contextValues;
      currentFiber = fiber;
      hookIndex = 0;
      const rendered = el.type(el.props);
      currentFiber = null;
      fiber.children = reconcileChildren(parentDom, fiber.children, flattenChildren(rendered), contextValues);
      return fiber;
    }

    function runEffects(queue) {
      const items = queue.splice(0, queue.length);
      for (const hook of items) {
        if (!hook.dirty) continue;
        hook.dirty = false;
        if (typeof hook.cleanup === "function") hook.cleanup();
        hook.cleanup = hook.fn() ?? null;
      }
    }

    function flushRender() {
      let guard = 0;
      do {
        dirty = false;
        rendering = true;
        try {
          rootFiber = reconcileNode(rootContainer, rootFiber, rootElement, new Map());
        } finally {
          rendering = false;
        }
        runEffects(pendingLayoutEffects);
        runEffects(pendingEffects);
        guard += 1;
        if (guard > 20) throw new Error("Too many re-renders");
      } while (dirty);
    }

    const React = {
      use(ctx) {
        return currentFiber.contextValues.get(ctx) ?? ctx._defaultValue;
      },
      useState(init) {
        const fiber = currentFiber;
        const i = hookIndex++;
        if (i >= fiber.hooks.length) {
          fiber.hooks.push({ kind: "state", value: typeof init === "function" ? init() : init });
        }
        const hook = fiber.hooks[i];
        const setState = (next) => {
          const nextVal = typeof next === "function" ? next(hook.value) : next;
          if (!Object.is(nextVal, hook.value)) {
            hook.value = nextVal;
            scheduleRerender();
          }
        };
        return [hook.value, setState];
      },
      useRef(init) {
        const fiber = currentFiber;
        const i = hookIndex++;
        if (i >= fiber.hooks.length) {
          fiber.hooks.push({ kind: "ref", value: { current: init } });
        }
        return fiber.hooks[i].value;
      },
      useCallback(fn, deps) {
        const fiber = currentFiber;
        const i = hookIndex++;
        const prev = fiber.hooks[i];
        const changed = !prev || !deps || !prev.deps
          || deps.length !== prev.deps.length
          || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        if (changed) fiber.hooks[i] = { kind: "callback", fn, deps };
        return fiber.hooks[i].fn;
      },
      useEffect(fn, deps) {
        const fiber = currentFiber;
        const i = hookIndex++;
        const prev = fiber.hooks[i];
        const changed = !prev || !deps || !prev.deps
          || deps.length !== prev.deps.length
          || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        if (!prev) {
          const hook = { kind: "effect", fn, deps, cleanup: null, dirty: true };
          fiber.hooks[i] = hook;
          pendingEffects.push(hook);
        } else if (changed) {
          prev.fn = fn;
          prev.deps = deps;
          prev.dirty = true;
          pendingEffects.push(prev);
        }
      },
      useLayoutEffect(fn, deps) {
        const fiber = currentFiber;
        const i = hookIndex++;
        const prev = fiber.hooks[i];
        const changed = !prev || !deps || !prev.deps
          || deps.length !== prev.deps.length
          || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        if (!prev) {
          const hook = { kind: "layoutEffect", fn, deps, cleanup: null, dirty: true };
          fiber.hooks[i] = hook;
          pendingLayoutEffects.push(hook);
        } else if (changed) {
          prev.fn = fn;
          prev.deps = deps;
          prev.dirty = true;
          pendingLayoutEffects.push(prev);
        }
      },
      useSyncExternalStore(subscribe, getSnapshot) {
        const fiber = currentFiber;
        const i = hookIndex++;
        const snap = getSnapshot();
        if (i >= fiber.hooks.length) {
          const hook = { kind: "syncStore", subscribe, value: snap, unsubscribe: null };
          hook.unsubscribe = subscribe(() => {
            scheduleRerender();
          });
          fiber.hooks.push(hook);
        } else {
          const hook = fiber.hooks[i];
          if (hook.subscribe !== subscribe) {
            hook.unsubscribe?.();
            hook.subscribe = subscribe;
            hook.unsubscribe = subscribe(() => {
              scheduleRerender();
            });
          }
          hook.value = snap;
        }
        return snap;
      },
    };

    return {
      React,
      jsx,
      win,
      doc,
      rootContainer,
      render(el) {
        rootElement = el;
        flushRender();
      },
      unmount() {
        unmountFiber(rootFiber);
        rootFiber = null;
      },
    };
  }

  const harness = createReconcilingDomHarness();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevLocation = globalThis.location;
  const prevCustomEvent = globalThis.CustomEvent;
  const prevEvent = globalThis.Event;
  globalThis.window = harness.win;
  globalThis.document = harness.doc;
  globalThis.localStorage = harness.win.localStorage;
  globalThis.location = harness.win.location;
  if (typeof globalThis.CustomEvent !== "function") {
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
    };
  }
  if (typeof globalThis.Event !== "function") {
    globalThis.Event = class Event {
      constructor(type) { this.type = type; }
    };
  }

  try {
    const warmEmbedRegistry = createWarmEmbedHostRegistry();
    const embedStateCache = createEmbedWidgetStateCache();
    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const pinnedStore = { subscribe: () => () => {}, getForChat: () => [], unpin() {}, toggleCollapsed() {} };
    const runtimeConfigStore = {
      load: () => Promise.resolve([]),
      subscribe: () => () => {},
      getSnapshot: () => [{
        widgetId: "custom-dock",
        kind: "url",
        title: "Custom Dock",
        url: "https://widgets.example.com/embed/status-dock?scope={scope}&project={project}&thread={thread}",
      }],
    };

    const threadMeta = {
      "hq0:thread-A": {
        projectKey: "Org/Alpha",
        threadTitle: "Inbox",
        workspacePath: "/work/Org/Alpha",
      },
      "hq0:thread-B": {
        projectKey: "DynacomSolutions/momento",
        threadTitle: "Momento Orchestrator",
        workspacePath: "/work/DynacomSolutions/momento",
      },
      "hq0:thread-C": {
        projectKey: "ThomasMcFarlane/t3-infinity",
        threadTitle: "Split pane thread",
        workspacePath: "/work/ThomasMcFarlane/t3-infinity",
      },
    };

    const chatMounts = [];
    const ComposerContext = { $$context: true, _defaultValue: { current: null } };
    const SidebarInset = ({ children, ...rest }) => harness.jsx("main", { ...rest, children });
    const ThreadRouteView = ({ target }) => {
      const chatKey = `${target.threadRef.environmentId}:${target.threadRef.threadId}`;
      const meta = threadMeta[chatKey];
      harness.React.useEffect(() => {
        chatMounts.push(`mount:${chatKey}`);
        return () => chatMounts.push(`unmount:${chatKey}`);
      }, [chatKey]);
      return harness.jsx("div", {
        className: "t3-test-chat-view",
        children: harness.jsx(ComposerWidgetSlot, {
          React: harness.React,
          jsx: harness.jsx,
          chatKey,
          environmentId: target.threadRef.environmentId,
          threadId: target.threadRef.threadId,
          workspacePath: meta.workspacePath,
          projectKey: meta.projectKey,
          threadTitle: meta.threadTitle,
          themeStore,
          pinnedStore,
          runtimeConfigStore,
          embedStateCache,
          warmEmbedRegistry,
        }),
      });
    };

    const SplitWorkspace = createSplitWorkspace({
      React: harness.React,
      jsx: harness.jsx,
      SidebarInset,
      ThreadRouteView,
      useNavigate: () => () => {},
      ComposerContext,
      warmEmbedRegistry,
      runtimeConfigStore,
      themeStore,
      embedStateCache,
    });

    // 1. Mount thread A in SplitWorkspace.
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "server", threadRef: { environmentId: "hq0", threadId: "thread-A" } },
      modalOpen: false,
      fallback: null,
    }));

    const iframesA = harness.rootContainer.querySelectorAll("iframe");
    assert.equal(iframesA.length, 1, "Expected exactly one persistent warm default iframe");
    const iframeA = iframesA[0];
    assert.equal(iframeA.isConnected, true);
    assert.equal(iframeA.reparentCount, 0);
    assert.equal(iframeA.srcHistory.length, 1);
    const initialSrc = iframeA.src;

    const lastCtxA = iframeA.postedMessages.at(-1)?.message;
    assert.equal(lastCtxA.type, "t3:widget_context");
    assert.equal(lastCtxA.chatKey, "hq0:thread-A");
    assert.equal(lastCtxA.threadId, "thread-A");
    assert.equal(lastCtxA.scope, "inbox");
    assert.equal(lastCtxA.projectKey, "Org/Alpha");

    // Placeholder in ComposerWidgetSlot starts hidden (0px).
    const placeholderA0 = harness.rootContainer.querySelector("[data-t3-composer-embed-placeholder]");
    assert.ok(placeholderA0);
    assert.equal(placeholderA0.getAttribute("data-visible"), "false");
    assert.equal(placeholderA0.style.height, "0px");

    // Warm iframe reports visible: true, height: 54 for thread A.
    harness.win.dispatchEvent({
      type: "message",
      source: iframeA.contentWindow,
      origin: "https://widgets.example.com",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_state",
        chatKey: "hq0:thread-A",
        visible: true,
        height: 54,
      },
    });
    assert.equal(iframeA.style.height, "54px");
    assert.equal(placeholderA0.getAttribute("data-visible"), "true");
    assert.equal(placeholderA0.style.height, "54px");

    // 2. Switch to thread B (Chat "chat:hq0:thread-A" UNMOUNTS, "chat:hq0:thread-B" MOUNTS!).
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "server", threadRef: { environmentId: "hq0", threadId: "thread-B" } },
      modalOpen: false,
      fallback: null,
    }));
    assert.ok(chatMounts.includes("unmount:hq0:thread-A"), "Chat A must actually unmount on route switch");
    assert.ok(chatMounts.includes("mount:hq0:thread-B"), "Chat B must mount on route switch");

    const iframesB = harness.rootContainer.querySelectorAll("iframe");
    assert.equal(iframesB.length, 1);
    assert.strictEqual(iframesB[0], iframeA, "<iframe> DOM node MUST be strictly the same object (===) after A -> B");
    assert.equal(iframeA.isConnected, true);
    assert.equal(iframeA.reparentCount, 0);
    assert.equal(iframeA.src, initialSrc, "iframe.src MUST NOT reload on A -> B");
    assert.equal(iframeA.srcHistory.length, 1);

    const lastCtxB = iframeA.postedMessages.at(-1)?.message;
    assert.equal(lastCtxB.type, "t3:widget_context");
    assert.equal(lastCtxB.chatKey, "hq0:thread-B");
    assert.equal(lastCtxB.threadId, "thread-B");
    assert.equal(lastCtxB.scope, "project");
    assert.equal(lastCtxB.projectKey, "DynacomSolutions/momento");
    // Unvisited thread B starts hidden (no flash of A's 54px pill).
    assert.equal(iframeA.style.height, "0px");
    const placeholderB = harness.rootContainer.querySelector("[data-t3-composer-embed-placeholder]");
    assert.equal(placeholderB.getAttribute("data-visible"), "false");
    assert.equal(placeholderB.style.height, "0px");

    // 3. Switch BACK to thread A: same <iframe> (===), connected, no src reload,
    //    updated t3:widget_context, and cached height=54px/visible=true restored synchronously!
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "server", threadRef: { environmentId: "hq0", threadId: "thread-A" } },
      modalOpen: false,
      fallback: null,
    }));

    const iframesBackA = harness.rootContainer.querySelectorAll("iframe");
    assert.equal(iframesBackA.length, 1);
    assert.strictEqual(iframesBackA[0], iframeA, "<iframe> DOM node MUST be strictly the same object (===) after B -> A");
    assert.equal(iframeA.isConnected, true);
    assert.equal(iframeA.reparentCount, 0);
    assert.equal(iframeA.src, initialSrc);
    assert.equal(iframeA.srcHistory.length, 1);

    const lastCtxBackA = iframeA.postedMessages.at(-1)?.message;
    assert.equal(lastCtxBackA.type, "t3:widget_context");
    assert.equal(lastCtxBackA.chatKey, "hq0:thread-A");
    assert.equal(lastCtxBackA.scope, "inbox");
    assert.equal(iframeA.style.height, "54px", "Warm iframe must synchronously restore cached height on return to A");
    const placeholderBackA = harness.rootContainer.querySelector("[data-t3-composer-embed-placeholder]");
    assert.equal(placeholderBackA.getAttribute("data-visible"), "true");
    assert.equal(placeholderBackA.style.height, "54px", "Placeholder must synchronously reserve cached height on return to A");

    // 4. Split panes: opening thread-C on the right gives each pane its own warm iframe,
    //    and switching thread inside the active right pane preserves that pane's iframe (===)!
    harness.win.dispatchEvent(new CustomEvent("t3-split-add-chat", {
      detail: { key: "hq0:thread-C", zone: "right" },
    }));
    const splitIframes = harness.rootContainer.querySelectorAll("iframe");
    assert.equal(splitIframes.length, 2, "Each split pane must have its own warm default iframe");
    const [pane1Iframe, pane2Iframe] = splitIframes;
    assert.notStrictEqual(pane1Iframe, pane2Iframe);
    assert.equal(pane1Iframe.isConnected, true);
    assert.equal(pane2Iframe.isConnected, true);

    // Route active right pane from thread-C -> thread-B: both pane iframes remain strictly === and connected!
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "server", threadRef: { environmentId: "hq0", threadId: "thread-B" } },
      modalOpen: false,
      fallback: null,
    }));
    const afterSplitSwitch = harness.rootContainer.querySelectorAll("iframe");
    assert.equal(afterSplitSwitch.length, 2);
    assert.strictEqual(afterSplitSwitch[0], pane1Iframe);
    assert.strictEqual(afterSplitSwitch[1], pane2Iframe);
    assert.equal(pane1Iframe.isConnected, true);
    assert.equal(pane2Iframe.isConnected, true);
    assert.equal(pane2Iframe.reparentCount, 0);

    harness.unmount();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.location = prevLocation;
    globalThis.CustomEvent = prevCustomEvent;
    globalThis.Event = prevEvent;
  }
});

test("mo-pbelg5 R2 #1: memoised ThreadRouteView keeps pills registered and visible across split, close, and 2x2 grid transpose", () => {
  // Reconciling harness that honours element-reference bailout (simulating React Compiler
  // memoisation of ComposerWidgetSlot inside ChatView) while still re-rendering fibers whose
  // own useSyncExternalStore subscription fires.
  const windowListeners = new Map();
  const storageMap = new Map();

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.props = {};
      this.style = {};
      this.dataset = {};
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.isConnected = false;
      this._rect = { left: 0, top: 0, width: 640, height: 480 };
      if (this.tagName === "IFRAME") {
        this.postedMessages = [];
        this.contentWindow = {
          closed: false,
          postMessage: (message, targetOrigin) => {
            this.postedMessages.push({ message, targetOrigin });
          },
        };
      }
    }
    get className() { return this.props.className ?? ""; }
    get classList() {
      const parts = () => String(this.className).split(/\s+/).filter(Boolean);
      return { contains: (cls) => parts().includes(cls) };
    }
    getAttribute(name) {
      return name in this.props ? (this.props[name] == null ? null : String(this.props[name])) : null;
    }
    setAttribute(name, val) {
      this.props[name] = String(val);
      if (name.startsWith("data-")) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = String(val);
      }
    }
    removeAttribute(name) { delete this.props[name]; }
    getBoundingClientRect() { return { ...this._rect }; }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSel(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (matchesSel(child, selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    _setConnected(connected) {
      this.isConnected = connected;
      for (const child of this.children) child._setConnected(connected);
    }
    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      child._setConnected(this.isConnected);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child._setConnected(false);
      return child;
    }
    addEventListener() {}
    removeEventListener() {}
  }

  function matchesSel(el, selector) {
    if (!el || !(el instanceof FakeElement)) return false;
    if (selector.startsWith(".")) return el.classList.contains(selector.slice(1));
    const attrMatch = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const val = el.getAttribute(attrMatch[1]);
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
    }
    return el.tagName.toLowerCase() === selector.toLowerCase();
  }

  const rootContainer = new FakeElement("div");
  rootContainer.isConnected = true;
  const documentElement = new FakeElement("html");
  documentElement.isConnected = true;

  const doc = {
    documentElement,
    createElement: (tag) => new FakeElement(tag),
    querySelector: (sel) => rootContainer.querySelector(sel),
    querySelectorAll: (sel) => rootContainer.querySelectorAll(sel),
    elementsFromPoint: () => [],
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    location: { origin: "https://t3.example.com", pathname: "/" },
    document: doc,
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = windowListeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn(event);
      }
      return true;
    },
  };

  let currentFiber = null;
  let hookIndex = 0;
  let rootFiber = null;
  let rootElement = null;
  let rendering = false;
  let dirty = false;
  const pendingLayoutEffects = [];
  const pendingEffects = [];

  const jsx = (type, props, key) => ({
    $$typeof: "react.element",
    type,
    props: props ?? {},
    key: key !== undefined ? String(key) : null,
  });

  function flattenChildren(raw) {
    const out = [];
    const visit = (item) => {
      if (item == null || typeof item === "boolean" || typeof item === "string" || typeof item === "number") return;
      if (Array.isArray(item)) { for (const sub of item) visit(sub); return; }
      if (typeof item === "object" && item.$$typeof === "react.element") out.push(item);
    };
    visit(raw);
    return out;
  }

  function applyHostProps(dom, props) {
    dom.props = {};
    dom.dataset = {};
    for (const [k, v] of Object.entries(props)) {
      if (k === "children" || k === "ref" || k === "key") continue;
      if (k === "style" && v && typeof v === "object") { dom.style = { ...v }; continue; }
      dom.props[k] = v;
      if (k.startsWith("data-") && v !== undefined && v !== null) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        dom.dataset[camel] = String(v);
      }
    }
    if (props.ref) {
      if (typeof props.ref === "function") props.ref(dom);
      else if (typeof props.ref === "object") props.ref.current = dom;
    }
  }

  function unmountFiber(fiber) {
    if (!fiber) return;
    for (const child of fiber.children ?? []) unmountFiber(child);
    if (fiber.hooks) {
      for (const h of fiber.hooks) {
        if ((h?.kind === "effect" || h?.kind === "layoutEffect") && typeof h.cleanup === "function") {
          h.cleanup();
          h.cleanup = null;
        }
        if (h?.kind === "syncStore" && typeof h.unsubscribe === "function") {
          h.unsubscribe();
          h.unsubscribe = null;
        }
      }
    }
    if (fiber.dom) {
      if (typeof fiber.prevRef === "function") fiber.prevRef(null);
      else if (fiber.prevRef && typeof fiber.prevRef === "object") fiber.prevRef.current = null;
      if (fiber.dom.parentNode) fiber.dom.parentNode.removeChild(fiber.dom);
    }
  }

  function hasDirtyDescendant(fiber) {
    if (!fiber) return false;
    if (fiber.selfDirty) return true;
    for (const child of fiber.children ?? []) {
      if (hasDirtyDescendant(child)) return true;
    }
    return false;
  }

  function scheduleRerender() {
    if (rendering) { dirty = true; return; }
    flushRender();
  }

  function reconcileChildren(parentDom, oldChildren, newElements, contextValues) {
    const oldByKey = new Map();
    const oldByIndex = [];
    for (let i = 0; i < oldChildren.length; i += 1) {
      const f = oldChildren[i];
      if (f.key !== null) oldByKey.set(f.key, f);
      else oldByIndex[i] = f;
    }
    const used = new Set();
    const nextFibers = [];
    for (let i = 0; i < newElements.length; i += 1) {
      const el = newElements[i];
      const candidate = el.key !== null ? oldByKey.get(el.key) : oldByIndex[i];
      const reusable = candidate && candidate.type === el.type && !used.has(candidate) ? candidate : null;
      if (reusable) used.add(reusable);
      nextFibers.push(reconcileNode(parentDom, reusable, el, contextValues));
    }
    for (const old of oldChildren) {
      if (!used.has(old)) unmountFiber(old);
    }
    return nextFibers;
  }

  function reconcileNode(parentDom, oldFiber, el, contextValues) {
    if (typeof el.type === "object" && el.type?.$$context) {
      const nextCtx = new Map(contextValues);
      nextCtx.set(el.type, el.props.value);
      const fiber = oldFiber ?? { type: el.type, key: el.key, children: [] };
      fiber.children = reconcileChildren(parentDom, fiber.children, flattenChildren(el.props.children), nextCtx);
      return fiber;
    }
    if (typeof el.type === "string") {
      const fiber = oldFiber ?? {
        type: el.type, key: el.key, dom: doc.createElement(el.type), children: [], prevRef: null,
      };
      if (fiber.dom.parentNode !== parentDom) parentDom.appendChild(fiber.dom);
      fiber.prevRef = el.props.ref ?? null;
      applyHostProps(fiber.dom, el.props);
      fiber.children = reconcileChildren(fiber.dom, fiber.children, flattenChildren(el.props.children), contextValues);
      return fiber;
    }
    // Function component with React.memo-style bailout: if oldFiber exists, its own
    // props haven't changed (via custom $$areEqual or element ===), and it isn't selfDirty,
    // skip calling el.type(el.props) and only recurse if a descendant is selfDirty.
    if (oldFiber && !oldFiber.selfDirty) {
      const canBail = oldFiber.lastEl === el
        || (typeof el.type.$$areEqual === "function" && el.type.$$areEqual(oldFiber.lastProps, el.props));
      if (canBail) {
        if (hasDirtyDescendant(oldFiber)) {
          oldFiber.children = reconcileChildren(parentDom, oldFiber.children, oldFiber.lastRenderedChildren, contextValues);
        }
        return oldFiber;
      }
    }
    const fiber = oldFiber ?? {
      type: el.type, key: el.key, hooks: [], children: [], contextValues, selfDirty: false,
    };
    fiber.selfDirty = false;
    fiber.lastEl = el;
    fiber.lastProps = el.props;
    fiber.contextValues = contextValues;
    currentFiber = fiber;
    hookIndex = 0;
    const rendered = el.type(el.props);
    currentFiber = null;
    const flat = flattenChildren(rendered);
    fiber.lastRenderedChildren = flat;
    fiber.children = reconcileChildren(parentDom, fiber.children, flat, contextValues);
    return fiber;
  }

  function runEffects(queue) {
    const items = queue.splice(0, queue.length);
    for (const hook of items) {
      if (!hook.dirty) continue;
      hook.dirty = false;
      if (typeof hook.cleanup === "function") hook.cleanup();
      hook.cleanup = hook.fn() ?? null;
    }
  }

  function flushRender() {
    let guard = 0;
    do {
      dirty = false;
      rendering = true;
      try {
        rootFiber = reconcileNode(rootContainer, rootFiber, rootElement, new Map());
      } finally {
        rendering = false;
      }
      runEffects(pendingLayoutEffects);
      runEffects(pendingEffects);
      guard += 1;
      if (guard > 30) throw new Error("Too many re-renders");
    } while (dirty);
  }

  const React = {
    use(ctx) { return currentFiber.contextValues.get(ctx) ?? ctx._defaultValue; },
    useState(init) {
      const fiber = currentFiber;
      const i = hookIndex++;
      if (i >= fiber.hooks.length) {
        fiber.hooks.push({ kind: "state", value: typeof init === "function" ? init() : init });
      }
      const hook = fiber.hooks[i];
      const setState = (next) => {
        const nextVal = typeof next === "function" ? next(hook.value) : next;
        if (!Object.is(nextVal, hook.value)) {
          hook.value = nextVal;
          fiber.selfDirty = true;
          scheduleRerender();
        }
      };
      return [hook.value, setState];
    },
    useRef(init) {
      const fiber = currentFiber;
      const i = hookIndex++;
      if (i >= fiber.hooks.length) fiber.hooks.push({ kind: "ref", value: { current: init } });
      return fiber.hooks[i].value;
    },
    useCallback(fn, deps) {
      const fiber = currentFiber;
      const i = hookIndex++;
      const prev = fiber.hooks[i];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) fiber.hooks[i] = { kind: "callback", fn, deps };
      return fiber.hooks[i].fn;
    },
    useEffect(fn, deps) {
      const fiber = currentFiber;
      const i = hookIndex++;
      const prev = fiber.hooks[i];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (!prev) {
        const hook = { kind: "effect", fn, deps, cleanup: null, dirty: true };
        fiber.hooks[i] = hook;
        pendingEffects.push(hook);
      } else if (changed) {
        prev.fn = fn;
        prev.deps = deps;
        prev.dirty = true;
        pendingEffects.push(prev);
      }
    },
    useLayoutEffect(fn, deps) {
      const fiber = currentFiber;
      const i = hookIndex++;
      const prev = fiber.hooks[i];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (!prev) {
        const hook = { kind: "layoutEffect", fn, deps, cleanup: null, dirty: true };
        fiber.hooks[i] = hook;
        pendingLayoutEffects.push(hook);
      } else if (changed) {
        prev.fn = fn;
        prev.deps = deps;
        prev.dirty = true;
        pendingLayoutEffects.push(prev);
      }
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const fiber = currentFiber;
      const i = hookIndex++;
      const snap = getSnapshot();
      const onChange = () => {
        const nextSnap = hook.getSnapshot();
        if (!Object.is(nextSnap, hook.value)) {
          fiber.selfDirty = true;
          scheduleRerender();
        }
      };
      let hook;
      if (i >= fiber.hooks.length) {
        hook = { kind: "syncStore", subscribe, getSnapshot, value: snap, unsubscribe: null };
        hook.unsubscribe = subscribe(onChange);
        fiber.hooks.push(hook);
      } else {
        hook = fiber.hooks[i];
        hook.getSnapshot = getSnapshot;
        if (hook.subscribe !== subscribe) {
          hook.unsubscribe?.();
          hook.subscribe = subscribe;
          hook.unsubscribe = subscribe(onChange);
        }
        hook.value = snap;
      }
      return snap;
    },
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevLocation = globalThis.location;
  const prevCustomEvent = globalThis.CustomEvent;
  const prevEvent = globalThis.Event;
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.localStorage = win.localStorage;
  globalThis.location = win.location;
  if (typeof globalThis.CustomEvent !== "function") {
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
    };
  }
  if (typeof globalThis.Event !== "function") {
    globalThis.Event = class Event {
      constructor(type) { this.type = type; }
    };
  }

  try {
    const warmEmbedRegistry = createWarmEmbedHostRegistry();
    const embedStateCache = createEmbedWidgetStateCache();
    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const pinnedStore = { subscribe: () => () => {}, getForChat: () => [], unpin() {}, toggleCollapsed() {} };
    const runtimeConfigStore = {
      load: () => Promise.resolve([]),
      subscribe: () => () => {},
      getSnapshot: () => [{
        widgetId: "custom-dock",
        kind: "url",
        title: "Custom Dock",
        url: "https://widgets.example.com/embed/status-dock?scope={scope}&thread={thread}",
      }],
    };

    const routeRenderCounts = new Map();
    const ThreadRouteView = ({ target }) => {
      const chatKey = `${target.threadRef.environmentId}:${target.threadRef.threadId}`;
      routeRenderCounts.set(chatKey, (routeRenderCounts.get(chatKey) ?? 0) + 1);
      return jsx("div", {
        className: "t3-test-chat-view",
        children: jsx(ComposerWidgetSlot, {
          React,
          jsx,
          chatKey,
          environmentId: target.threadRef.environmentId,
          threadId: target.threadRef.threadId,
          workspacePath: `/work/Org/${target.threadRef.threadId}`,
          projectKey: "Org/Repo",
          threadTitle: target.threadRef.threadId,
          themeStore,
          pinnedStore,
          runtimeConfigStore,
          embedStateCache,
          warmEmbedRegistry,
        }),
      });
    };
    // Memoise ThreadRouteView strictly on target identity (never re-renders on split changes).
    ThreadRouteView.$$areEqual = (prevProps, nextProps) => prevProps?.target === nextProps?.target;

    const ComposerContext = { $$context: true, _defaultValue: { current: null } };
    const SidebarInset = ({ children, ...rest }) => jsx("main", { ...rest, children });
    const SplitWorkspace = createSplitWorkspace({
      React,
      jsx,
      SidebarInset,
      ThreadRouteView,
      useNavigate: () => () => {},
      ComposerContext,
      warmEmbedRegistry,
      runtimeConfigStore,
      themeStore,
      embedStateCache,
    });

    const renderRoot = (threadId) => {
      rootElement = jsx(SplitWorkspace, {
        target: { kind: "server", threadRef: { environmentId: "hq0", threadId } },
        modalOpen: false,
        fallback: null,
      });
      flushRender();
    };

    const emitVisibleForPane = (paneId, chatKey, height) => {
      const paneEl = rootContainer.querySelector(`[data-t3-warm-embed-pane="${paneId}"]`);
      assert.ok(paneEl, `Expected warm pane ${paneId}`);
      const iframe = paneEl.querySelector("iframe");
      assert.ok(iframe, `Expected iframe inside pane ${paneId}`);
      win.dispatchEvent({
        type: "message",
        source: iframe.contentWindow,
        origin: "https://widgets.example.com",
        data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", chatKey, visible: true, height },
      });
    };

    const getPaneWidgetVisible = (paneId) => {
      const paneEl = rootContainer.querySelector(`[data-t3-warm-embed-pane="${paneId}"]`);
      const widgetEl = paneEl?.querySelector('[data-t3-warm-embed-widget="custom-dock"]');
      return widgetEl?.getAttribute("data-visible") ?? null;
    };

    // 1. Mount thread A at paneId "root" and show its pill.
    renderRoot("thread-A");
    assert.equal(routeRenderCounts.get("hq0:thread-A"), 1);
    emitVisibleForPane("root", "hq0:thread-A", 52);
    assert.equal(warmEmbedRegistry.getSlot("root")?.chatKey, "hq0:thread-A");
    assert.equal(getPaneWidgetVisible("root"), "true");

    // 2. Split pane A by adding thread-C on the right: A moves "root" -> "first", C is "second".
    win.dispatchEvent(new CustomEvent("t3-split-add-chat", {
      detail: { key: "hq0:thread-C", zone: "right" },
    }));
    // ThreadRouteView for A did NOT re-render (memoised!), yet A's slot re-registered under "first"!
    assert.equal(routeRenderCounts.get("hq0:thread-A"), 1, "Memoised ThreadRouteView(A) must not re-render on split");
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-A"), "first");
    assert.equal(warmEmbedRegistry.getSlot("first")?.chatKey, "hq0:thread-A");
    assert.equal(
      getPaneWidgetVisible("first"),
      "true",
      "A's pill must stay visible after splitting A -> first",
    );
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-C"), "second");
    assert.equal(warmEmbedRegistry.getSlot("second")?.chatKey, "hq0:thread-C");
    emitVisibleForPane("second", "hq0:thread-C", 60);
    assert.equal(getPaneWidgetVisible("second"), "true");

    // 3. Close pane A: C moves "second" -> "root" without ThreadRouteView(C) re-rendering!
    win.dispatchEvent(new CustomEvent("t3-split-pane-command", {
      detail: { action: "close", key: "hq0:thread-A" },
    }));
    assert.equal(routeRenderCounts.get("hq0:thread-C"), 1, "Memoised ThreadRouteView(C) must not re-render when pane A closes");
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-C"), "root");
    assert.equal(warmEmbedRegistry.getSlot("root")?.chatKey, "hq0:thread-C");
    assert.ok(warmEmbedRegistry.getSlot("root")?.placeholders?.get("custom-dock"), "C's placeholder must stay registered");
    assert.equal(
      getPaneWidgetVisible("root"),
      "true",
      "C's pill must stay visible after closing pane A",
    );

    // 4. Build a 2x2 grid (C, D on left/right, then split bottom on each -> 4 panes) and drag a
    //    half-divider to trigger transposeSplit (swapping first.second <-> second.first).
    win.dispatchEvent(new CustomEvent("t3-split-add-chat", {
      detail: { key: "hq0:thread-D", zone: "right" },
    }));
    win.dispatchEvent(new CustomEvent("t3-split-add-chat", {
      detail: { key: "hq0:thread-E", zone: "bottom" },
    }));
    // Activate C ("first") and split bottom with F so we have an aligned 2x2 grid:
    // first.first=C, first.second=F, second.first=D, second.second=E.
    win.dispatchEvent(new CustomEvent("t3-split-add-chat", {
      detail: { key: "hq0:thread-C", zone: "centre" },
    }));
    win.dispatchEvent(new CustomEvent("t3-split-add-chat", {
      detail: { key: "hq0:thread-F", zone: "bottom" },
    }));
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-C"), "first.first");
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-F"), "first.second");
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-D"), "second.first");
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-E"), "second.second");
    emitVisibleForPane("first.second", "hq0:thread-F", 48);
    emitVisibleForPane("second.first", "hq0:thread-D", 56);

    // Trigger pointerdown on the first vertical 2x2 divider segment (triggers transposeSplit!).
    const verticalDivider = rootContainer.querySelectorAll(".t3-split-divider")
      .find((el) => el.getAttribute("aria-orientation") === "vertical");
    assert.ok(verticalDivider, "Expected vertical 2x2 divider segment");
    verticalDivider.props.onPointerDown({ button: 0, preventDefault() {}, ctrlKey: false, metaKey: false });
    win.dispatchEvent({ type: "pointerup" });

    // After transposeSplit, F and D swapped paneIds: D -> first.second, F -> second.first!
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-D"), "first.second");
    assert.equal(warmEmbedRegistry.getPaneIdForChat("hq0:thread-F"), "second.first");
    assert.equal(routeRenderCounts.get("hq0:thread-D"), 1, "Memoised ThreadRouteView(D) must not re-render on 2x2 transpose");
    assert.equal(routeRenderCounts.get("hq0:thread-F"), 1, "Memoised ThreadRouteView(F) must not re-render on 2x2 transpose");
    assert.equal(warmEmbedRegistry.getSlot("first.second")?.chatKey, "hq0:thread-D");
    assert.equal(warmEmbedRegistry.getSlot("second.first")?.chatKey, "hq0:thread-F");
    assert.equal(
      getPaneWidgetVisible("first.second"),
      "true",
      "D's pill must stay visible after 2x2 transpose",
    );
    assert.equal(
      getPaneWidgetVisible("second.first"),
      "true",
      "F's pill must stay visible after 2x2 transpose",
    );

    unmountFiber(rootFiber);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.location = prevLocation;
    globalThis.CustomEvent = prevCustomEvent;
    globalThis.Event = prevEvent;
  }
});

test("mo-pbelg5 R2 #2: WarmComposerEmbedLayer repositions pill when terminal drawer shifts composer without resizing placeholder", () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const observedResizeTargets = [];
  const resizeCallbacks = [];
  const observedMutations = [];
  const mutationCallbacks = [];
  const rafQueue = [];

  const makeNode = (tag, attrs = {}, rect = { left: 0, top: 0, width: 600, height: 500 }) => {
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      attrs,
      parentElement: null,
      _rect: { ...rect },
      getBoundingClientRect: () => ({ ...node._rect }),
      getAttribute: (k) => (k in node.attrs ? node.attrs[k] : null),
      closest(sel) {
        let cur = node;
        while (cur) {
          if (sel === "[data-t3-split-chat]" && cur.attrs["data-t3-split-chat"]) return cur;
          if (sel === ".t3-split-root" && cur.attrs.className?.includes("t3-split-root")) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type) {
        for (const fn of [...(listeners.get(type) ?? [])]) fn({ type, target: node });
      },
    };
    return node;
  };

  const paneHost = makeNode("section", { "data-t3-split-chat": "hq0:t-1" }, { left: 0, top: 0, width: 600, height: 500 });
  const chatBody = makeNode("div", { className: "chat-body" }, { left: 0, top: 0, width: 600, height: 500 });
  const composerWrap = makeNode("div", { className: "composer-wrap" }, { left: 20, top: 380, width: 560, height: 100 });
  const placeholderEl = makeNode("div", { className: "t3-composer-embed-placeholder" }, { left: 20, top: 400, width: 560, height: 48 });
  const layerEl = makeNode("div", { className: "t3-warm-embed-pane" }, { left: 0, top: 0, width: 600, height: 500 });
  chatBody.parentElement = paneHost;
  composerWrap.parentElement = chatBody;
  placeholderEl.parentElement = composerWrap;

  globalThis.document = { documentElement: makeNode("html") };
  globalThis.window = {
    location: { origin: "https://t3.example.com" },
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) {
      const id = rafQueue.length + 1;
      rafQueue.push({ id, cb, cancelled: false });
      return id;
    },
    cancelAnimationFrame(id) {
      const entry = rafQueue.find((item) => item.id === id);
      if (entry) entry.cancelled = true;
    },
    ResizeObserver: class FakeResizeObserver {
      constructor(cb) { resizeCallbacks.push(cb); }
      observe(el) { observedResizeTargets.push(el); }
      disconnect() {}
    },
    MutationObserver: class FakeMutationObserver {
      constructor(cb) { mutationCallbacks.push(cb); }
      observe(target, opts) { observedMutations.push({ target, opts }); }
      disconnect() {}
    },
  };

  try {
    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
    const warmEmbedRegistry = createWarmEmbedHostRegistry();
    const embedStateCache = createEmbedWidgetStateCache();
    embedStateCache.set("hq0:t-1", "momento-dock", { visible: true, height: 48, expanded: false });
    warmEmbedRegistry.syncPanes([{ paneId: "root", chatKeys: ["hq0:t-1"] }]);
    const widget = {
      widgetId: "momento-dock",
      kind: "url",
      title: "Momento",
      url: "https://momento.example.com/embed/pinned-feed?scope=thread",
      origin: "https://momento.example.com",
      urlTemplate: "https://momento.example.com/embed/pinned-feed?scope={scope}",
      isDefault: true,
      height: 48,
      collapsed: false,
    };
    warmEmbedRegistry.registerSlot("root", {
      chatKey: "hq0:t-1",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread", theme: "dark" },
      widgets: [widget],
      placeholders: new Map([["momento-dock", placeholderEl]]),
    });

    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const runtimeConfigStore = {
      subscribe: () => () => {},
      getSnapshot: () => [{
        widgetId: "momento-dock",
        kind: "url",
        title: "Momento",
        url: "https://momento.example.com/embed/pinned-feed?scope={scope}",
      }],
    };

    const makeHookHost = () => {
      const slots = [];
      const effects = [];
      let idx = 0;
      let effIdx = 0;
      const React = {
        useState(init) {
          const i = idx++;
          if (i >= slots.length) slots.push(typeof init === "function" ? init() : init);
          return [slots[i], (next) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
        },
        useRef(init) {
          const i = idx++;
          if (i >= slots.length) slots.push({ current: init });
          return slots[i];
        },
        useCallback(fn) { return fn; },
        useEffect(fn, deps) {
          const ei = effIdx++;
          const prev = effects[ei];
          const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
            || deps.some((d, j) => !Object.is(d, prev.deps[j]));
          effects[ei] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: changed };
        },
        useLayoutEffect(fn, deps) { return React.useEffect(fn, deps); },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      };
      return {
        React,
        reset() { idx = 0; effIdx = 0; },
        flushEffects() {
          for (const entry of effects) {
            if (!entry.dirty) continue;
            entry.dirty = false;
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = entry.fn() ?? null;
          }
        },
        cleanupAll() {
          for (const entry of effects) {
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = null;
          }
        },
      };
    };

    const layerHost = makeHookHost();
    const itemHost = makeHookHost();
    const renderLayer = () => {
      layerHost.reset();
      const layerTree = WarmComposerEmbedLayer({
        React: layerHost.React,
        jsx,
        paneId: "root",
        chatKey: "hq0:t-1",
        paneVisible: true,
        modalOpen: false,
        warmEmbedRegistry,
        runtimeConfigStore,
        themeStore,
        embedStateCache,
      });
      layerTree.props.ref.current = layerEl;
      const itemEl = layerTree.props.children[0];
      itemHost.reset();
      const itemTree = itemEl.type({ ...itemEl.props, React: itemHost.React, jsx });
      itemHost.flushEffects();
      return itemTree;
    };

    // Initial render measures bottom=52px (layerHeight 500 - (top 400 + height 48)) and attaches observers.
    renderLayer();
    const initialTree = renderLayer();
    assert.equal(initialTree.props.style.bottom, "52px");

    // ResizeObserver must observe placeholder AND all ancestors up to paneHost.
    assert.ok(observedResizeTargets.includes(placeholderEl), "Must observe placeholderEl");
    assert.ok(observedResizeTargets.includes(composerWrap), "Must observe composerWrap ancestor");
    assert.ok(observedResizeTargets.includes(chatBody), "Must observe chatBody ancestor");
    assert.ok(observedResizeTargets.includes(paneHost), "Must observe paneHost");

    // MutationObserver must observe paneHost for childList/subtree/style/class/hidden/data-state.
    assert.equal(observedMutations.length, 1);
    assert.strictEqual(observedMutations[0].target, paneHost);
    assert.equal(observedMutations[0].opts.childList, true);
    assert.equal(observedMutations[0].opts.subtree, true);
    assert.deepEqual(observedMutations[0].opts.attributeFilter, [
      "style",
      "class",
      "hidden",
      "data-state",
      "data-voice-dock-active",
      "data-voice-joined",
      "data-voice-join-mode",
    ]);

    // Simulate terminal drawer opening below composer: placeholder moves up to top=220
    // without resizing placeholderEl or paneHost. MutationObserver fires -> rAF -> repositioned!
    placeholderEl._rect = { left: 20, top: 220, width: 560, height: 48 };
    mutationCallbacks[0]([{ target: chatBody }]);
    assert.equal(rafQueue.length, 1, "Mutation should schedule one rAF measurement");
    rafQueue[0].cb();
    const afterDrawerTree = renderLayer();
    assert.equal(afterDrawerTree.props.style.bottom, "232px", "Overlay must move up when terminal drawer opens");

    // Simulate transitionend after drawer animation finishes at top=180.
    placeholderEl._rect = { left: 20, top: 180, width: 560, height: 48 };
    paneHost.dispatch("transitionend");
    rafQueue.at(-1).cb();
    const afterTransitionTree = renderLayer();
    assert.equal(afterTransitionTree.props.style.bottom, "272px", "Overlay must follow transitionend shifts");

    itemHost.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});

test("mo-pbelg5 R2 #3: pre-PR#452 untagged embed state is held during grace window and applied on expiry, while tagged embeds strictly reject untagged reports", async () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const prevWindow = globalThis.window;
  const messageListeners = new Set();
  globalThis.window = {
    location: { origin: "https://t3.example.com" },
    addEventListener(type, fn) { if (type === "message") messageListeners.add(fn); },
    removeEventListener(type, fn) { messageListeners.delete(fn); },
  };

  try {
    let clock = 100_000;
    const now = () => clock;
    const embedStateCache = createEmbedWidgetStateCache();
    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const pinnedStore = { subscribe: () => () => {}, getForChat: () => [], unpin() {}, toggleCollapsed() {} };
    const runtimeConfigStore = {
      subscribe: () => () => {},
      getSnapshot: () => [{
        widgetId: "legacy-dock",
        kind: "url",
        title: "Legacy",
        url: "https://widgets.example.com/dock?scope={scope}",
      }],
    };

    const makeHookHost = () => {
      const slots = [];
      const effects = [];
      let idx = 0;
      let effIdx = 0;
      const React = {
        useState(init) {
          const i = idx++;
          if (i >= slots.length) slots.push(typeof init === "function" ? init() : init);
          return [slots[i], (next) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
        },
        useRef(init) {
          const i = idx++;
          if (i >= slots.length) slots.push({ current: init });
          return slots[i];
        },
        useCallback(fn) { return fn; },
        useEffect(fn, deps) {
          const ei = effIdx++;
          const prev = effects[ei];
          const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
            || deps.some((d, j) => !Object.is(d, prev.deps[j]));
          effects[ei] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: changed };
        },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      };
      return {
        React,
        slots,
        reset() { idx = 0; effIdx = 0; },
        flushEffects() {
          for (const entry of effects) {
            if (!entry.dirty) continue;
            entry.dirty = false;
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = entry.fn() ?? null;
          }
        },
        cleanupAll() {
          for (const entry of effects) {
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = null;
          }
        },
      };
    };

    const slotHost = makeHookHost();
    const frameHost = makeHookHost();
    const iframeWindow = { closed: false, postMessage() {} };
    const render = (chatKey, threadId) => {
      slotHost.reset();
      const slotEl = ComposerWidgetSlot({
        React: slotHost.React,
        jsx,
        chatKey,
        threadId,
        environmentId: "hq0",
        themeStore,
        pinnedStore,
        runtimeConfigStore,
        embedStateCache,
        warmEmbedRegistry: null,
        now,
        untaggedStateGraceMs: 40,
      });
      const child = slotEl.props.children[0].props.children[0];
      frameHost.reset();
      const tree = child.type({ ...child.props, React: frameHost.React, jsx });
      frameHost.slots[0].current = { contentWindow: iframeWindow };
      frameHost.flushEffects();
      return tree;
    };

    // 1. Mount thread A and switch to thread B.
    render("hq0:t-A", "t-A");
    const [onMessage] = [...messageListeners];
    clock += 100;
    render("hq0:t-B", "t-B");

    // 2. Pre-PR#452 untagged embed sends stale report (48px) then fresh report (60px) during grace window.
    clock += 5;
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, height: 48 },
    });
    clock += 5;
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, height: 60 },
    });
    // Still hidden during grace window.
    assert.equal(render("hq0:t-B", "t-B").props["data-visible"], "false");
    assert.equal(embedStateCache.get("hq0:t-B", "legacy-dock"), null);

    // After grace timer expires, the latest held untagged report (60px) is applied automatically!
    await new Promise((resolve) => setTimeout(resolve, 65));
    assert.equal(render("hq0:t-B", "t-B").props["data-visible"], "true");
    assert.equal(embedStateCache.get("hq0:t-B", "legacy-dock")?.height, 60);

    // 3. Another switch before grace expires cancels the held untagged state.
    clock += 100;
    render("hq0:t-C", "t-C");
    clock += 5;
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, height: 74 },
    });
    clock += 5;
    render("hq0:t-D", "t-D");
    await new Promise((resolve) => setTimeout(resolve, 65));
    assert.equal(embedStateCache.get("hq0:t-C", "legacy-dock"), null);
    assert.equal(embedStateCache.get("hq0:t-D", "legacy-dock"), null);

    // 4. Once the embed sends a tagged chatKey report, untagged reports are strictly rejected (never held).
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", chatKey: "hq0:t-D", visible: true, height: 55 },
    });
    assert.equal(embedStateCache.get("hq0:t-D", "legacy-dock")?.height, 55);

    clock += 100;
    render("hq0:t-E", "t-E");
    clock += 5;
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, height: 88 },
    });
    await new Promise((resolve) => setTimeout(resolve, 65));
    assert.equal(render("hq0:t-E", "t-E").props["data-visible"], "false");
    assert.equal(embedStateCache.get("hq0:t-E", "legacy-dock"), null);

    frameHost.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
  }
});

test("mo-pbelg5 R2 #4: embedStateCache.set is never invoked inside a React setState updater", () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const prevWindow = globalThis.window;
  const messageListeners = new Set();
  globalThis.window = {
    location: { origin: "https://t3.example.com" },
    addEventListener(type, fn) { if (type === "message") messageListeners.add(fn); },
    removeEventListener(type, fn) { messageListeners.delete(fn); },
  };

  try {
    let insideStateUpdater = false;
    let cacheNotifiedInsideUpdater = false;
    const embedStateCache = createEmbedWidgetStateCache();
    embedStateCache.subscribe(() => {
      if (insideStateUpdater) cacheNotifiedInsideUpdater = true;
    });

    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const pinnedStore = { subscribe: () => () => {}, getForChat: () => [], unpin() {}, toggleCollapsed() {} };
    const runtimeConfigStore = {
      subscribe: () => () => {},
      getSnapshot: () => [{
        widgetId: "custom-dock",
        kind: "url",
        title: "Custom Dock",
        url: "https://widgets.example.com/dock?scope={scope}",
      }],
    };

    const makeHookHost = () => {
      const slots = [];
      const effects = [];
      let idx = 0;
      let effIdx = 0;
      const React = {
        useState(init) {
          const i = idx++;
          if (i >= slots.length) slots.push(typeof init === "function" ? init() : init);
          return [slots[i], (next) => {
            if (typeof next === "function") {
              insideStateUpdater = true;
              try {
                slots[i] = next(slots[i]);
              } finally {
                insideStateUpdater = false;
              }
            } else {
              slots[i] = next;
            }
          }];
        },
        useRef(init) {
          const i = idx++;
          if (i >= slots.length) slots.push({ current: init });
          return slots[i];
        },
        useCallback(fn) { return fn; },
        useEffect(fn, deps) {
          const ei = effIdx++;
          const prev = effects[ei];
          const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
            || deps.some((d, j) => !Object.is(d, prev.deps[j]));
          effects[ei] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: changed };
        },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      };
      return {
        React,
        slots,
        reset() { idx = 0; effIdx = 0; },
        flushEffects() {
          for (const entry of effects) {
            if (!entry.dirty) continue;
            entry.dirty = false;
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = entry.fn() ?? null;
          }
        },
        cleanupAll() {
          for (const entry of effects) {
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = null;
          }
        },
      };
    };

    const slotHost = makeHookHost();
    const frameHost = makeHookHost();
    const iframeWindow = { closed: false, postMessage() {} };
    slotHost.reset();
    const slotEl = ComposerWidgetSlot({
      React: slotHost.React,
      jsx,
      chatKey: "hq0:t-1",
      threadId: "t-1",
      environmentId: "hq0",
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry: null,
    });
    const child = slotEl.props.children[0].props.children[0];
    frameHost.reset();
    child.type({ ...child.props, React: frameHost.React, jsx });
    frameHost.slots[0].current = { contentWindow: iframeWindow };
    frameHost.flushEffects();

    const [onMessage] = [...messageListeners];
    onMessage({
      source: iframeWindow,
      origin: "https://widgets.example.com",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", chatKey: "hq0:t-1", visible: true, height: 54 },
    });
    assert.equal(embedStateCache.get("hq0:t-1", "custom-dock")?.height, 54);
    assert.equal(cacheNotifiedInsideUpdater, false, "cache.set must never fire inside a setState updater");

    frameHost.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
  }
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

test("mo-tinmpa: t3-warm-embed-host, pane, and unmeasured/collapsed warm overlay items never intercept chat feed pointer events", () => {
  const css = readFileSync(new URL("../src/composer-widget-slot.css", import.meta.url), "utf8");
  const splitsSrc = readFileSync(new URL("../src/chat-splits.mjs", import.meta.url), "utf8");

  // CSS invariants: host and pane are never position: absolute and always 0x0 pointer-events: none !important; item is fail-closed.
  assert.match(css, /\.t3-warm-embed-host\s*\{[^}]*position:\s*static;[^}]*width:\s*0;[^}]*height:\s*0;[^}]*pointer-events:\s*none\s*!important;/s);
  assert.match(css, /\.t3-warm-embed-pane\s*\{[^}]*position:\s*static;[^}]*width:\s*0;[^}]*height:\s*0;[^}]*pointer-events:\s*none\s*!important;/s);
  assert.match(css, /\.t3-warm-embed-item\s*\{[^}]*pointer-events:\s*none;/s);
  assert.match(css, /\.t3-warm-embed-item\s*\{[^}]*transition:\s*none;/s);
  assert.doesNotMatch(css, /\.t3-warm-embed-item\s*\{[^}]*transition:\s*height/s);
  assert.match(css, /\.t3-warm-embed-item\[data-visible="true"\]\s*\{[^}]*pointer-events:\s*auto;/s);
  assert.match(css, /\.t3-warm-embed-item\[data-visible="false"\]\s*\{[^}]*height:\s*0;[^}]*visibility:\s*hidden;[^}]*pointer-events:\s*none\s*!important;/s);
  assert.match(css, /\.t3-warm-embed-pane\[data-pane-visible="false"\]\s+\.t3-warm-embed-item\s*\{[^}]*pointer-events:\s*none\s*!important;/s);
  // Inline defense in depth on t3-warm-embed-host in chat-splits.mjs.
  assert.match(splitsSrc, /className:\s*"t3-warm-embed-host",\s*style:\s*\{\s*pointerEvents:\s*"none"\s*\}/);

  // Runtime invariants for WarmComposerEmbedLayer / WarmEmbedOverlayItem:
  const defaultDef = {
    widgetId: "momento-questions",
    title: "Questions",
    url: "https://momento.example.test/embed?thread={thread}",
    height: 120,
    scopes: ["thread"],
  };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [defaultDef],
  };
  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const embedStateCache = createEmbedWidgetStateCache();
  embedStateCache.set("hq0:t-1", "momento-questions", { visible: true, height: 120, expanded: false });

  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "root", chatKeys: ["hq0:t-1"] }]);
  warmEmbedRegistry.flushPaneMapping();

  const stateSlots = [];
  let hookIdx = 0;
  let pendingLayoutEffects = [];
  const fakeReact = {
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = typeof init === "function" ? init() : init;
      return [stateSlots[idx], (v) => { stateSlots[idx] = typeof v === "function" ? v(stateSlots[idx]) : v; }];
    },
    useRef(init) {
      const idx = hookIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = { current: init };
      return stateSlots[idx];
    },
    useCallback(fn) { return fn; },
    useEffect() {},
    useLayoutEffect(fn) { pendingLayoutEffects.push(fn); },
    useSyncExternalStore(_sub, getSnap) { return getSnap(); },
  };
  const jsx = (type, props, key) => ({ type, props, key });

  const layerEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  };

  function renderLayer(placeholderEl) {
    const placeholders = new Map();
    if (placeholderEl) placeholders.set("momento-questions", placeholderEl);
    warmEmbedRegistry.registerSlot("root", {
      chatKey: "hq0:t-1",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread", theme: "dark" },
      widgets: [{ ...defaultDef, kind: "url", isDefault: true, origin: "https://momento.example.test" }],
      placeholders,
    });
    let paneTree;
    let itemTree;
    for (let pass = 0; pass < 3; pass++) {
      hookIdx = 0;
      pendingLayoutEffects = [];
      paneTree = WarmComposerEmbedLayer({
        React: fakeReact,
        jsx,
        paneId: "root",
        chatKey: "hq0:t-1",
        paneVisible: true,
        modalOpen: false,
        box: { x: 0, y: 0, width: 100, height: 100 },
        warmEmbedRegistry,
        runtimeConfigStore,
        themeStore,
        embedStateCache,
      });
      // Attach layerRef before running item layout effect
      if (paneTree.props.ref) paneTree.props.ref.current = layerEl;
      const child = paneTree.props.children[0];
      itemTree = child.type(child.props);
      for (const eff of pendingLayoutEffects) eff();
    }
    return { paneTree, itemTree };
  }

  // 1. Null placeholder -> fail-closed 0px height, pointerEvents: "none", data-visible="false", inert: true.
  const nullCase = renderLayer(null);
  assert.equal(nullCase.paneTree.props.style.pointerEvents, "none");
  assert.equal(nullCase.itemTree.props["data-visible"], "false");
  assert.equal(nullCase.itemTree.props.inert, true);
  assert.deepEqual(nullCase.itemTree.props.style, {
    left: "0px",
    bottom: "0px",
    width: "100%",
    height: "0px",
    pointerEvents: "none",
  });

  // 2. Collapsed 0-height placeholder -> still fail-closed 0px height, preserves measured width, pointerEvents: "none".
  const collapsedPlaceholder = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 40, top: 460, width: 720, height: 0 }),
  };
  const collapsedCase = renderLayer(collapsedPlaceholder);
  assert.equal(collapsedCase.itemTree.props["data-visible"], "false");
  assert.equal(collapsedCase.itemTree.props.inert, true);
  assert.equal(collapsedCase.itemTree.props.style.pointerEvents, "none");
  assert.equal(collapsedCase.itemTree.props.style.width, "720px");
  assert.equal(collapsedCase.itemTree.props.style.height, "0px");

  // 3. Visible measured placeholder -> strictly bounded to placeholder rect above composer.
  const visiblePlaceholder = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 40, top: 420, width: 720, height: 120 }),
  };
  const visibleCase = renderLayer(visiblePlaceholder);
  assert.equal(visibleCase.itemTree.props["data-visible"], "true");
  assert.equal(visibleCase.itemTree.props.inert, undefined);
  assert.deepEqual(visibleCase.itemTree.props.style, {
    left: "40px",
    bottom: "60px",
    width: "720px",
    height: "120px",
    pointerEvents: "auto",
  });

  // 4. Placeholder detaches -> stale rect is cleared, returns immediately to 0px height pointerEvents: "none" (keeps last width).
  const detachedPlaceholder = {
    isConnected: false,
    getBoundingClientRect: () => ({ left: 40, top: 420, width: 720, height: 120 }),
  };
  const detachedCase = renderLayer(detachedPlaceholder);
  assert.equal(detachedCase.itemTree.props["data-visible"], "false");
  assert.equal(detachedCase.itemTree.props.inert, true);
  assert.equal(detachedCase.itemTree.props.style.pointerEvents, "none");
  assert.equal(detachedCase.itemTree.props.style.width, "720px");
  assert.equal(detachedCase.itemTree.props.style.height, "0px");
});

test("mo-tinmpa R1: warm overlay uses .t3-split-root coordinates, clips to paneHost via clip-path, and fails closed on empty intersection", () => {
  const defaultDef = {
    widgetId: "momento-questions",
    url: "https://momento.example.test/embed/pinned-feed?scope={scope}",
    title: "Questions",
    height: 317,
    scopes: ["thread"],
  };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [defaultDef],
  };
  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const embedStateCache = createEmbedWidgetStateCache();
  embedStateCache.set("hq0:t-lower", "momento-questions", { visible: true, height: 317, expanded: false });
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "lower-pane", chatKeys: ["hq0:t-lower"] }]);
  warmEmbedRegistry.flushPaneMapping();

  const stateSlots = [];
  let hookIdx = 0;
  let pendingLayoutEffects = [];
  const fakeReact = {
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = typeof init === "function" ? init() : init;
      return [stateSlots[idx], (v) => { stateSlots[idx] = typeof v === "function" ? v(stateSlots[idx]) : v; }];
    },
    useRef(init) {
      const idx = hookIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = { current: init };
      return stateSlots[idx];
    },
    useCallback(fn) { return fn; },
    useEffect() {},
    useLayoutEffect(fn) { pendingLayoutEffects.push(fn); },
    useSyncExternalStore(_sub, getSnap) { return getSnap(); },
  };
  const jsx = (type, props, key) => ({ type, props, key });

  // Non-zero .t3-split-root offset (e.g. sidebar 260px, topbar 48px).
  const splitRootEl = {
    getBoundingClientRect: () => ({ left: 260, top: 48, right: 1260, bottom: 848, width: 1000, height: 800 }),
  };
  const layerEl = {
    closest: (sel) => (sel === ".t3-split-root" ? splitRootEl : null),
    getBoundingClientRect: () => ({ left: 260, top: 48, right: 260, bottom: 48, width: 0, height: 0 }),
  };
  // Lower stacked split pane card (400px tall starting at y=448).
  const lowerPaneHost = {
    getBoundingClientRect: () => ({ left: 260, top: 448, right: 1260, bottom: 848, width: 1000, height: 400 }),
  };

  function renderWithPlaceholder(placeholderRect) {
    const placeholderEl = {
      isConnected: true,
      closest: (sel) => (sel === "[data-t3-split-chat]" ? lowerPaneHost : sel === ".t3-split-root" ? splitRootEl : null),
      getBoundingClientRect: () => placeholderRect,
    };
    const placeholders = new Map([["momento-questions", placeholderEl]]);
    warmEmbedRegistry.registerSlot("lower-pane", {
      chatKey: "hq0:t-lower",
      context: { chatKey: "hq0:t-lower", threadId: "t-lower", environmentId: "hq0", scope: "thread", theme: "dark" },
      widgets: [{ ...defaultDef, kind: "url", isDefault: true, origin: "https://momento.example.test" }],
      placeholders,
    });
    let itemTree;
    for (let pass = 0; pass < 3; pass++) {
      hookIdx = 0;
      pendingLayoutEffects = [];
      const paneTree = WarmComposerEmbedLayer({
        React: fakeReact,
        jsx,
        paneId: "lower-pane",
        chatKey: "hq0:t-lower",
        paneVisible: true,
        modalOpen: false,
        box: { x: 0, y: 50, width: 100, height: 50 },
        warmEmbedRegistry,
        runtimeConfigStore,
        themeStore,
        embedStateCache,
      });
      if (paneTree.props.ref) paneTree.props.ref.current = layerEl;
      const child = paneTree.props.children[0];
      itemTree = child.type(child.props);
      for (const eff of pendingLayoutEffects) eff();
    }
    return itemTree;
  }

  // 1. Tall lower-pane widget that would spill 62px above lowerPaneHost.top (448) is clamped to available space (703 - 448 - 12 = 243px) with zero top clipping; horizontal overflow still clips via clipPath.
  const spilled = renderWithPlaceholder({
    left: 300,
    top: 386,
    right: 1220,
    bottom: 703,
    width: 920,
    height: 317,
  });
  assert.equal(spilled.props["data-visible"], "true");
  assert.deepEqual(spilled.props.style, {
    left: "40px",
    bottom: "145px",
    width: "920px",
    height: "243px",
    pointerEvents: "auto",
  });

  // 1b. Horizontal overflow outside lowerPaneHost (left 240 < host.left 260) still clips via clipPath.
  const horizSpilled = renderWithPlaceholder({
    left: 240,
    top: 660,
    right: 1220,
    bottom: 703,
    width: 980,
    height: 43,
  });
  assert.equal(horizSpilled.props["data-visible"], "true");
  assert.deepEqual(horizSpilled.props.style, {
    left: "-20px",
    bottom: "145px",
    width: "980px",
    height: "43px",
    clipPath: "inset(0px 0px 0px 20px)",
    pointerEvents: "auto",
  });

  // 2. Placeholder completely outside lowerPaneHost (empty intersection) -> fails closed, preserves last width (920px).
  const outside = renderWithPlaceholder({
    left: 300,
    top: 100,
    right: 1220,
    bottom: 400,
    width: 920,
    height: 300,
  });
  assert.equal(outside.props["data-visible"], "false");
  assert.equal(outside.props.inert, true);
  assert.deepEqual(outside.props.style, {
    left: "0px",
    bottom: "0px",
    width: "920px",
    height: "0px",
    pointerEvents: "none",
  });
});

test("mo-48k2at: expanded bottom pill overlays upward over chat feed up to 80% pane height, stays bottom-anchored, and resets expanded state on thread switch", () => {
  const defaultDef = {
    widgetId: "momento-questions",
    url: "https://momento.example.test/embed/pinned-feed?scope={scope}",
    title: "Questions",
    height: 44,
    scopes: ["thread"],
  };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [defaultDef],
  };
  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const embedStateCache = createEmbedWidgetStateCache();
  // Thread A has an expanded 720px question card over a 44px collapsed pill.
  embedStateCache.set("hq0:t-a", "momento-questions", {
    visible: true,
    height: 720,
    collapsedHeight: 44,
    expanded: true,
  });
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "pane-1", chatKeys: ["hq0:t-a"] }]);
  warmEmbedRegistry.flushPaneMapping();

  const stateSlots = [];
  let hookIdx = 0;
  let pendingLayoutEffects = [];
  const fakeReact = {
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = typeof init === "function" ? init() : init;
      return [stateSlots[idx], (v) => { stateSlots[idx] = typeof v === "function" ? v(stateSlots[idx]) : v; }];
    },
    useRef(init) {
      const idx = hookIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = { current: init };
      return stateSlots[idx];
    },
    useCallback(fn) { return fn; },
    useEffect() {},
    useLayoutEffect(fn) { pendingLayoutEffects.push(fn); },
    useSyncExternalStore(_sub, getSnap) { return getSnap(); },
  };
  const jsx = (type, props, key) => ({ type, props, key });

  // Pane is 800px tall -> 80% cap = 640px.
  const splitRootEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }),
  };
  const layerEl = {
    closest: (sel) => (sel === ".t3-split-root" ? splitRootEl : null),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  };
  const paneHost = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }),
  };
  // Placeholder stays compact at 44px height (bottom=740 -> bottom offset 60px from splitRoot bottom 800).
  const placeholderEl = {
    isConnected: true,
    closest: (sel) => (sel === "[data-t3-split-chat]" ? paneHost : sel === ".t3-split-root" ? splitRootEl : null),
    getBoundingClientRect: () => ({ left: 40, top: 696, right: 960, bottom: 740, width: 920, height: 44 }),
  };

  warmEmbedRegistry.registerSlot("pane-1", {
    chatKey: "hq0:t-a",
    context: { chatKey: "hq0:t-a", threadId: "t-a", environmentId: "hq0", scope: "thread", theme: "dark" },
    widgets: [{ ...defaultDef, kind: "url", isDefault: true, origin: "https://momento.example.test" }],
    placeholders: new Map([["momento-questions", placeholderEl]]),
  });

  let itemTree;
  for (let pass = 0; pass < 3; pass++) {
    hookIdx = 0;
    pendingLayoutEffects = [];
    const paneTree = WarmComposerEmbedLayer({
      React: fakeReact,
      jsx,
      paneId: "pane-1",
      chatKey: "hq0:t-a",
      paneVisible: true,
      modalOpen: false,
      box: { x: 0, y: 0, width: 100, height: 100 },
      warmEmbedRegistry,
      runtimeConfigStore,
      themeStore,
      embedStateCache,
    });
    if (paneTree.props.ref) paneTree.props.ref.current = layerEl;
    const child = paneTree.props.children[0];
    itemTree = child.type(child.props);
    for (const eff of pendingLayoutEffects) eff();
  }

  // Overlay expands upward to 640px (80% of 800px pane), anchored to bottom: 60px, while placeholder stays 44px.
  assert.equal(itemTree.props["data-visible"], "true");
  assert.equal(itemTree.props["data-expanded"], "true");
  assert.deepEqual(itemTree.props.style, {
    left: "40px",
    bottom: "60px",
    width: "920px",
    height: "640px",
    pointerEvents: "auto",
  });
});

test("mo-99ace9: parseOpenThreadTarget and handleEmbedWidgetMessage handle https URLs, threadKey, and resolveThreadId fallback", () => {
  // 1. https://t3.dynacom.dev/v2/<env>/<threadId> parses cleanly
  const fromHttps = parseOpenThreadTarget({
    href: "https://t3.dynacom.dev/v2/hq1/thread%3Adelegated-task%3Aabc",
  });
  assert.deepEqual(fromHttps, {
    ok: true,
    environmentId: "hq1",
    threadId: "thread:delegated-task:abc",
  });

  // 2. threadKey fallback works when href is omitted
  const fromThreadKey = parseOpenThreadTarget({
    threadKey: "hq0:mcp:launch:1234",
  });
  assert.deepEqual(fromThreadKey, {
    ok: true,
    environmentId: "hq0",
    threadId: "mcp:launch:1234",
  });

  // 3. resolveThreadId remaps mismatched environmentId / slug to live shell target
  const opened = [];
  const posted = [];
  const fakeWin = { postMessage: (msg, origin) => posted.push({ msg, origin }) };
  const handled = handleEmbedWidgetMessage(
    {
      source: fakeWin,
      origin: "https://momento.example.test",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_thread",
        href: "t3-thread://v2/wrong-env/t3-abcdef12",
        requestId: "req-open-1",
      },
    },
    {
      iframeWindow: fakeWin,
      widgetOrigin: "https://momento.example.test",
      widgetId: "momento-questions",
      chatKey: "hq0:t-cur",
      openThread: (target) => {
        opened.push(target);
        return true;
      },
      resolveThreadId: (raw) => (raw === "t3-abcdef12" ? { environmentId: "hq1", threadId: "mcp:launch:abcdef129999" } : null),
    },
  );
  assert.equal(handled, true);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].environmentId, "hq1");
  assert.equal(opened[0].threadId, "mcp:launch:abcdef129999");
  assert.equal(posted.at(-1).msg.ok, true);
});

test("mo-48k2at + mo-99ace9 R1 fixes: collapsedHeight cap, thread-switch expanded=false context, strict web URL parsing, explicit env/thread precedence", () => {
  // 1. Collapsed widget height is clamped to 360px so it never pushes the chat feed
  const parsedCollapsed = parseWidgetStateMessage({
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_state",
    visible: true,
    expanded: false,
    height: 700,
  });
  assert.equal(parsedCollapsed.collapsedHeight, 360);

  // 2. Web URL parser rejects non-thread routes and extra segments
  assert.equal(parseOpenThreadTarget({ href: "https://t3.dynacom.dev/v2/abc" }).ok, false);
  assert.equal(parseOpenThreadTarget({ href: "https://t3.dynacom.dev/v2/hq0/" }).ok, false);
  assert.equal(parseOpenThreadTarget({ href: "https://t3.dynacom.dev/settings/providers" }).ok, false);
  assert.equal(parseOpenThreadTarget({ href: "https://t3.dynacom.dev/v2/hq0/thr-1/extra" }).ok, false);
  assert.deepEqual(parseOpenThreadTarget({ href: "https://t3.dynacom.dev/hq0/thr-1/" }), {
    ok: true,
    environmentId: "hq0",
    threadId: "thr-1",
  });

  // 3. Explicit environmentId + threadId takes precedence over threadKey
  assert.deepEqual(
    parseOpenThreadTarget({
      environmentId: "hq0",
      threadId: "explicit-thread",
      threadKey: "hq1:wrong-thread",
    }),
    {
      ok: true,
      environmentId: "hq0",
      threadId: "explicit-thread",
    },
  );

  // 4. Thread switch onto a thread cached as expanded posts expanded: false and resets cache
  const embedStateCache = createEmbedWidgetStateCache();
  embedStateCache.set("hq0:t-a", "custom-status-dock", {
    visible: true,
    expanded: true,
    height: 520,
    collapsedHeight: 44,
    title: null,
    badge: null,
    iconUrl: null,
  });
  embedStateCache.set("hq0:t-b", "custom-status-dock", {
    visible: true,
    expanded: true,
    height: 480,
    collapsedHeight: 44,
    title: null,
    badge: null,
    iconUrl: null,
  });
  const posted = [];
  const fakeWin = { closed: false, postMessage: (msg, origin) => posted.push({ msg, origin }) };
  const slots = [];
  const effects = [];
  let idx = 0;
  let eIdx = 0;
  const fakeReact = {
    useState(init) {
      const i = idx++;
      if (i >= slots.length) slots.push(typeof init === "function" ? init() : init);
      return [slots[i], (next) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useRef(init) {
      const i = idx++;
      if (i >= slots.length) slots.push({ current: init });
      return slots[i];
    },
    useCallback(fn) { return fn; },
    useEffect(fn, deps) {
      const i = eIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      effects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: changed };
    },
    useLayoutEffect(fn, deps) { this.useEffect(fn, deps); },
  };
  const flush = () => {
    for (const e of effects) {
      if (e.dirty) {
        e.cleanup?.();
        e.dirty = false;
        const c = e.fn();
        e.cleanup = typeof c === "function" ? c : null;
      }
    }
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const pinnedStore = { subscribe: () => () => {}, getForChat: () => [], unpin() {}, toggleCollapsed() {} };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [{
      widgetId: "custom-status-dock",
      kind: "url",
      title: "Custom Dock",
      url: "https://widgets.example.test/embed/status-dock?scope={scope}",
    }],
  };
  const renderSlot = (chatKey) => {
    const slotReact = {
      useState(init) { return [typeof init === "function" ? init() : init, () => {}]; },
      useRef(init) { return { current: init }; },
      useCallback(fn) { return fn; },
      useEffect() {},
      useLayoutEffect() {},
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
    };
    return ComposerWidgetSlot({
      React: slotReact,
      jsx,
      chatKey,
      threadId: chatKey.split(":")[1],
      environmentId: "hq0",
      threadTitle: "Thread",
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
    });
  };
  const renderFrame = (chatKey) => {
    const slotTree = renderSlot(chatKey);
    const frameNode = slotTree.props.children[0].props.children[0];
    idx = 0;
    eIdx = 0;
    const tree = frameNode.type({ ...frameNode.props, React: fakeReact, jsx });
    if (slots[0]) slots[0].current = { contentWindow: fakeWin };
    flush();
    return tree;
  };
  const prevWin = globalThis.window;
  globalThis.window = {
    location: { origin: "https://t3.example.test" },
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    renderFrame("hq0:t-a");
    posted.length = 0;
    renderFrame("hq0:t-b");
    assert.equal(posted.length > 0, true);
    assert.equal(posted.at(-1).msg.chatKey, "hq0:t-b");
    assert.equal(posted.at(-1).msg.expanded, false);
    assert.equal(embedStateCache.get("hq0:t-b", "custom-status-dock")?.expanded, false);
    assert.equal(embedStateCache.get("hq0:t-a", "custom-status-dock")?.expanded, false);
  } finally {
    globalThis.window = prevWin;
  }
});

test("mo-1bru8n: pinned URL widget renders underneath bottom pill with collapse/unpin, context pinnedWidgetIds, and self-unpin", () => {
  const ctxMsg = buildWidgetContextMessage({
    chatKey: "hq0:inbox",
    pinnedWidgetIds: ["momento-project-tree"],
    pinned: true,
  });
  assert.deepEqual(ctxMsg.pinnedWidgetIds, ["momento-project-tree"]);
  assert.equal(ctxMsg.pinned, true);

  // Self-unpin via handleEmbedWidgetMessage works for non-default pinned widgets, rejects default or mismatched ids.
  const fakeWin = { postMessage() {} };
  let unpinnedCount = 0;
  const selfUnpinOk = handleEmbedWidgetMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "momento-project-tree" },
    },
    {
      iframeWindow: fakeWin,
      widgetOrigin: "https://momento.dynacom.dev",
      widgetId: "momento-project-tree",
      chatKey: "hq0:inbox",
      isDefault: false,
      onUnpin: () => { unpinnedCount += 1; },
    },
  );
  assert.equal(selfUnpinOk, true);
  assert.equal(unpinnedCount, 1);

  const mismatchedUnpin = handleEmbedWidgetMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "other-widget" },
    },
    {
      iframeWindow: fakeWin,
      widgetOrigin: "https://momento.dynacom.dev",
      widgetId: "momento-project-tree",
      chatKey: "hq0:inbox",
      isDefault: false,
      onUnpin: () => { unpinnedCount += 1; },
    },
  );
  assert.equal(mismatchedUnpin, false);
  assert.equal(unpinnedCount, 1);

  const defaultUnpin = handleEmbedWidgetMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "momento-questions" },
    },
    {
      iframeWindow: fakeWin,
      widgetOrigin: "https://momento.dynacom.dev",
      widgetId: "momento-questions",
      chatKey: "hq0:inbox",
      isDefault: true,
      onUnpin: () => { unpinnedCount += 1; },
    },
  );
  assert.equal(defaultUnpin, false);
  assert.equal(unpinnedCount, 1);

  // ComposerWidgetSlot orders default bottom pill first, pinned project tree underneath, sets data-has-pinned, and toggles collapse.
  const storageMap = new Map();
  const pinnedStore = createPinnedWidgetStore({
    windowImpl: null,
    documentImpl: null,
    storage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); },
      removeItem: (k) => { storageMap.delete(k); },
    },
  });
  pinnedStore.pin("hq0:inbox", {
    id: "momento-project-tree",
    url: "https://momento.dynacom.dev/embed/project-tree",
    title: "Core Projects Tree",
    height: 320,
  });
  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [{
      widgetId: "custom-status-dock",
      kind: "url",
      title: "Custom Dock",
      url: "https://widgets.example.test/embed/status-dock?scope={scope}",
    }],
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const renderSlot = () => ComposerWidgetSlot({
    React: {
      useState(init) { return [typeof init === "function" ? init() : init, () => {}]; },
      useRef(init) { return { current: init }; },
      useCallback(fn) { return fn; },
      useEffect() {},
      useLayoutEffect() {},
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
    },
    jsx,
    chatKey: "hq0:inbox",
    threadId: "inbox",
    environmentId: "hq0",
    threadTitle: "Inbox",
    themeStore,
    pinnedStore,
    runtimeConfigStore,
  });

  const slotExpanded = renderSlot();
  assert.equal(slotExpanded.props["data-has-pinned"], "true");
  const children = slotExpanded.props.children[0].props.children;
  assert.equal(children[0].key, "embed:default:custom-status-dock");
  assert.equal(children[1].key, "embed:hq0:inbox:momento-project-tree");
  assert.deepEqual(children[1].props.context.pinnedWidgetIds, ["momento-project-tree"]);

  // Render expanded pinned frame -> has unpin + collapse buttons.
  const hooks = [];
  let hIdx = 0;
  const frameReact = {
    useRef(init) {
      if (hIdx >= hooks.length) hooks.push({ current: init });
      return hooks[hIdx++];
    },
    useState(init) {
      if (hIdx >= hooks.length) hooks.push(typeof init === "function" ? init() : init);
      const i = hIdx++;
      return [hooks[i], (next) => { hooks[i] = typeof next === "function" ? next(hooks[i]) : next; }];
    },
    useCallback(fn) { return fn; },
    useEffect() {},
  };
  const expandedTree = children[1].type({ ...children[1].props, React: frameReact, jsx });
  assert.equal(expandedTree.props["data-pinned"], "true");
  assert.equal(expandedTree.props.children[1].props.className, "t3-composer-embed-unpin");
  assert.equal(expandedTree.props.children[2].props.className, "t3-composer-embed-collapse");

  // Click collapse -> pinnedStore persists collapsed=true -> renders compact collapsed card.
  expandedTree.props.children[2].props.onClick();
  const slotCollapsed = renderSlot();
  const collapsedChild = slotCollapsed.props.children[0].props.children[1];
  hIdx = 0;
  const collapsedTree = collapsedChild.type({ ...collapsedChild.props, React: frameReact, jsx });
  assert.equal(collapsedTree.props.className, "t3-composer-pinned-card");
  assert.equal(collapsedTree.props["data-collapsed"], "true");
  assert.equal(collapsedTree.props["data-pinned"], "true");

  // Reopen a widget that started collapsed -> context reports expanded: true (mo-1bru8n R1 #5).
  const restoredStore = createPinnedWidgetStore({
    windowImpl: null,
    documentImpl: null,
    storage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); },
      removeItem: (k) => { storageMap.delete(k); },
    },
  });
  const postedContexts = [];
  const restoredHooks = [];
  let rIdx = 0;
  const restoredEffects = [];
  const restoredReact = {
    useRef(init) {
      if (rIdx >= restoredHooks.length) restoredHooks.push({ current: init });
      return restoredHooks[rIdx++];
    },
    useState(init) {
      if (rIdx >= restoredHooks.length) restoredHooks.push(typeof init === "function" ? init() : init);
      const i = rIdx++;
      return [restoredHooks[i], (next) => { restoredHooks[i] = typeof next === "function" ? next(restoredHooks[i]) : next; }];
    },
    useCallback(fn) { return fn; },
    useEffect(fn) { restoredEffects.push(fn); },
  };
  const collapsedWidget = restoredStore.getForChat("hq0:inbox")[0];
  assert.equal(collapsedWidget.collapsed, true);
  const baseFrameProps = {
    React: restoredReact,
    jsx,
    context: { chatKey: "hq0:inbox", threadId: "inbox", environmentId: "hq0", scope: "inbox", theme: "dark", pinnedWidgetIds: ["momento-project-tree"] },
    onVisibilityChange: () => {},
    onUnpin: () => {},
    onToggle: () => {},
  };
  // Initial render while collapsed.
  rIdx = 0;
  collapsedChild.type({ ...baseFrameProps, widget: collapsedWidget });
  // Expand the persisted widget -> mounted iframe receives expanded: true.
  restoredStore.toggleCollapsed("hq0:inbox", "momento-project-tree");
  const reopenedWidget = restoredStore.getForChat("hq0:inbox")[0];
  assert.equal(reopenedWidget.collapsed, false);
  rIdx = 0;
  restoredEffects.length = 0;
  const reopenedTree = collapsedChild.type({ ...baseFrameProps, widget: reopenedWidget });
  const iframeEl = reopenedTree.props.children[0];
  iframeEl.props.ref({
    contentWindow: {
      closed: false,
      postMessage: (msg) => postedContexts.push(msg),
    },
  });
  const prevWindow = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    for (const eff of restoredEffects) eff();
  } finally {
    globalThis.window = prevWindow;
  }
  const ctxMsgs = postedContexts.filter((m) => m?.type === "t3:widget_context");
  assert.ok(ctxMsgs.length > 0, "reopened pinned widget should post t3:widget_context");
  assert.equal(ctxMsgs.at(-1).expanded, true, "reopened collapsed pinned widget must report expanded: true");

  // Hidden pinned widget (embedVisibility = false) sets data-has-pinned="false" (mo-1bru8n R1 #4).
  const hiddenSlot = ComposerWidgetSlot({
    React: {
      useState(init) {
        const val = typeof init === "function" ? init() : init;
        if (val && typeof val === "object" && !Array.isArray(val)) {
          return [{ "hq0:inbox\0momento-project-tree": false }, () => {}];
        }
        return [val, () => {}];
      },
      useRef(init) { return { current: init }; },
      useCallback(fn) { return fn; },
      useEffect() {},
      useLayoutEffect() {},
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
    },
    jsx,
    chatKey: "hq0:inbox",
    threadId: "inbox",
    environmentId: "hq0",
    threadTitle: "Inbox",
    themeStore,
    pinnedStore: restoredStore,
    runtimeConfigStore,
  });
  assert.equal(hiddenSlot.props["data-has-pinned"], "false", "hidden pinned widget must not set data-has-pinned=true");
});
