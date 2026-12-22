import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_EMBED_HEIGHT,
  MIN_WIDGET_HEIGHT,
  WIDGET_PROTOCOL,
  buildEmbedUrl,
  buildWidgetContextMessage,
  createEmbedConfigStore,
  createPinnedWidgetStore,
  createThemeStore,
  deriveProjectKey,
  normaliseComposerEmbeds,
  parseWidgetStateMessage,
} from "../src/composer-widget-slot.mjs";

test("normaliseComposerEmbeds accepts only http/https URLs and deduplicates ids", () => {
  const result = normaliseComposerEmbeds([
    { id: "primary", url: "https://widgets.example.com/bar?mode=compact" },
    { id: "primary", url: "https://other.example.com/dup" },
    { id: "xss", url: "javascript:alert(1)" },
    { id: "file", url: "file:///etc/passwd" },
    { id: "local", url: "http://127.0.0.1:4100/embed" },
    { id: "", url: "https://widgets.example.com/no-id" },
  ]);
  assert.deepEqual(result, [
    {
      id: "primary",
      url: "https://widgets.example.com/bar?mode=compact",
      origin: "https://widgets.example.com",
    },
    {
      id: "local",
      url: "http://127.0.0.1:4100/embed",
      origin: "http://127.0.0.1:4100",
    },
  ]);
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

  // Unrelated messages return null.
  assert.equal(parseWidgetStateMessage({ protocol: "other", type: "t3:widget_state" }, initial), null);

  // Height clamps to MIN_WIDGET_HEIGHT; expanded derives from !collapsed when expanded is omitted.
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

  // Identical state returns the exact previous reference (referentially stable).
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

  // Unsafe iconUrl is stripped and visible: false hides the widget.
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

test("createEmbedConfigStore fetches /t3-custom-config.json once and keeps snapshots referentially stable", async () => {
  let fetches = 0;
  const store = createEmbedConfigStore({
    fetchImpl: async (url) => {
      fetches += 1;
      assert.equal(url, "/t3-custom-config.json");
      return {
        ok: true,
        async json() {
          return {
            composerEmbeds: [
              { id: "embed-1", url: "https://widgets.example.com/bar" },
            ],
          };
        },
      };
    },
    initialConfig: null,
  });

  const before = store.getSnapshot();
  assert.deepEqual(before, []);
  assert.equal(Object.is(before, store.getSnapshot()), true);

  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });
  await store.load();
  unsub();

  assert.equal(fetches, 1);
  assert.equal(notifications, 1);
  const after = store.getSnapshot();
  assert.equal(after.length, 1);
  assert.equal(after[0].id, "embed-1");
  assert.equal(Object.is(after, store.getSnapshot()), true);

  // Setting identical embeds does not notify or replace snapshot reference.
  store.setEmbeds([{ id: "embed-1", url: "https://widgets.example.com/bar" }]);
  assert.equal(notifications, 1);
  assert.equal(Object.is(after, store.getSnapshot()), true);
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

test("createPinnedWidgetStore isolates t3:pin_widget and t3:unpin_widget per split pane and trusts only host iframes", () => {
  const paneA = { dataset: { t3SplitChat: "env-1:chat-a" }, getAttribute: () => "env-1:chat-a" };
  const paneB = { dataset: { t3SplitChat: "env-1:chat-b" }, getAttribute: () => "env-1:chat-b" };

  const winA = { closed: false };
  const winB = { closed: false };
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
  const untrustedFrame = {
    contentWindow: untrustedWin,
    sandbox: "allow-scripts allow-same-origin",
    getAttribute: (name) => (name === "sandbox" ? "allow-scripts allow-same-origin" : null),
    closest: (sel) => (sel === "[data-t3-split-chat]" ? paneA : null),
  };

  const doc = {
    querySelectorAll: (sel) => (sel === "iframe" ? [frameA, frameB, untrustedFrame] : []),
    querySelector: () => null,
  };
  const hostWin = { location: { origin: "https://t3.example.com" } };

  const store = createPinnedWidgetStore({ windowImpl: hostWin, documentImpl: doc });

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

  // Trusted sandboxed frame in pane A pins only to pane A.
  store.onMessage({
    origin: "null",
    source: winA,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      id: "checklist",
      title: "Checklist",
      html: "<p>Item 1</p>",
      height: 120,
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 1);
  assert.equal(store.getForChat("env-1:chat-b").length, 0);
  assert.equal(store.getForChat("env-1:chat-a")[0].title, "Checklist");
  assert.equal(store.getForChat("env-1:chat-a")[0].collapsed, false);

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
      id: "checklist",
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 1);

  // Frame A unpins its own widget cleanly.
  store.onMessage({
    origin: "null",
    source: winA,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:unpin_widget",
      id: "checklist",
    },
  });
  assert.equal(store.getForChat("env-1:chat-a").length, 0);
});
