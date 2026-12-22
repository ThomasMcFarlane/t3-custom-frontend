import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_EMBED_HEIGHT,
  MIN_WIDGET_HEIGHT,
  PINNED_WIDGET_STORAGE_PREFIX,
  WIDGET_PROTOCOL,
  buildEmbedUrl,
  buildWidgetContextMessage,
  createPinnedWidgetStore,
  createThemeStore,
  deriveProjectKey,
  normalisePinnedWidget,
  parseAllowedWidgetUrl,
  parseWidgetStateMessage,
} from "../src/composer-widget-slot.mjs";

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
    deriveProjectKey(null, "/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/t3-task/t3-custom-frontend"),
    "ThomasMcFarlane/t3-custom-frontend",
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
  assert.equal(parsed.searchParams.get("chat_key"), "env-1:thread-42");
  assert.equal(parsed.searchParams.get("thread_id"), "thread-42");
  assert.equal(parsed.searchParams.get("workspace"), "/work/Org/Repo");
  assert.equal(parsed.searchParams.get("project"), "Org/Repo");
  assert.equal(parsed.searchParams.get("title"), "Fix build & tests");
  assert.equal(parsed.searchParams.get("theme"), "light");
});

test("buildWidgetContextMessage emits full t3.widget.v1 payload including expanded", () => {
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
      theme: "dark",
      expanded: true,
    },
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
