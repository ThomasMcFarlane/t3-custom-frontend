import test from "node:test";
import assert from "node:assert/strict";
import {
  clearAndroidThreadNotification,
  isAndroidShell,
  isDarkHex,
  normaliseNotificationKind,
  notifyAndroidThread,
  openAndroidNotificationSettings,
  parseCssColorToHex,
  registerAndroidDeepLinkHandler,
  signalAndroidBridgeReady,
  syncAndroidMetadata,
  syncAndroidTheme,
  useAndroidShellBridge,
} from "../src/mobile-bridge.mjs";

function makeFakeWindow() {
  const messages = [];
  const win = {
    T3InfinityAndroid: {
      postMessage(raw) {
        messages.push(JSON.parse(raw));
      },
    },
  };
  return { win, messages };
}

test("mobile-bridge is a clean no-op when Android WebMessageListener is absent", () => {
  const win = {};
  assert.equal(isAndroidShell(win), false);
  assert.equal(signalAndroidBridgeReady(win), false);
  assert.equal(syncAndroidTheme("#000000", true, win), false);
  assert.equal(syncAndroidMetadata({ groups: [{ id: "g1", name: "Games" }] }, win), false);
  assert.equal(notifyAndroidThread({ threadId: "t1" }, win), false);
  assert.equal(clearAndroidThreadNotification("hq0:t1", win), false);
  assert.equal(openAndroidNotificationSettings({}, win), false);
});

test("mobile-bridge posts structured WebMessageListener messages and preserves notification kinds", () => {
  const { win, messages } = makeFakeWindow();

  assert.equal(isAndroidShell(win), true);
  assert.equal(syncAndroidTheme("#000000", true, win), true);
  assert.equal(syncAndroidTheme("not-a-color", true, win), false);

  assert.equal(
    syncAndroidMetadata(
      {
        groups: [{ id: "g1", name: "Games" }, { id: "", name: "Bad" }],
        threads: [{ id: "hq0:t1", name: "Aftermath" }],
      },
      win,
    ),
    true,
  );

  // Preserve question/approval/error kinds and omit null optional keys
  assert.equal(
    notifyAndroidThread(
      {
        threadId: "t1",
        environmentId: null,
        title: "Need approval",
        body: "Approve tool call?",
        kind: "approval",
        groupId: null,
        groupName: null,
      },
      win,
    ),
    true,
  );
  assert.equal(normaliseNotificationKind("question"), "question");
  assert.equal(normaliseNotificationKind("error"), "error");
  assert.equal(normaliseNotificationKind("widget_attention"), "needs_input");

  assert.equal(clearAndroidThreadNotification("hq0:t1", win), true);
  assert.equal(
    openAndroidNotificationSettings({ scopeType: "group", scopeId: "g1", scopeName: "Games" }, win),
    true,
  );

  assert.deepEqual(messages[0], { type: "set_theme_color", hexColor: "#000000", isDark: true });
  assert.deepEqual(messages[1], {
    type: "sync_metadata",
    groups: [{ id: "g1", name: "Games" }],
    threads: [{ id: "hq0:t1", name: "Aftermath" }],
  });
  assert.deepEqual(messages[2], {
    type: "notify",
    threadKey: "t1",
    threadId: "t1",
    title: "Need approval",
    body: "Approve tool call?",
    kind: "approval",
  });
  assert.equal("environmentId" in messages[2], false);
  assert.equal("groupId" in messages[2], false);
  assert.equal("groupName" in messages[2], false);

  assert.deepEqual(messages[3], { type: "clear_thread_notifications", threadKey: "hq0:t1" });
  assert.deepEqual(messages[4], {
    type: "open_notification_settings",
    scopeType: "group",
    scopeId: "g1",
    scopeName: "Games",
  });
});

test("mobile-bridge does not truncate groups or threads at 150", () => {
  const { win, messages } = makeFakeWindow();
  const manyThreads = Array.from({ length: 200 }, (_, i) => ({ id: `hq0:t${i}`, name: `Thread ${i}` }));
  assert.equal(syncAndroidMetadata({ threads: manyThreads }, win), true);
  assert.equal(messages[0].threads.length, 200);
});

test("registerAndroidDeepLinkHandler normalises payload and cleans up", () => {
  const win = {};
  const opened = [];
  const unregister = registerAndroidDeepLinkHandler((target) => {
    opened.push(target);
    return true;
  }, win);

  assert.equal(typeof win.__t3InfinityOpenThread, "function");
  assert.equal(win.__t3InfinityOpenThread({ threadId: "mcp:1", environmentId: "hq0" }), true);
  assert.equal(win.__t3InfinityOpenThread({ threadId: "" }), false);
  assert.deepEqual(opened, [{ threadId: "mcp:1", environmentId: "hq0", threadKey: "hq0:mcp:1" }]);

  unregister();
  assert.equal(win.__t3InfinityOpenThread, undefined);
});

test("parseCssColorToHex and isDarkHex handle rgb/rgba/hex cleanly", () => {
  assert.equal(parseCssColorToHex("rgb(0, 0, 0)"), "#000000");
  assert.equal(parseCssColorToHex("rgba(255, 255, 255, 1)"), "#ffffff");
  assert.equal(parseCssColorToHex("rgba(0, 0, 0, 0)"), null);
  assert.equal(isDarkHex("#000000"), true);
  assert.equal(isDarkHex("#ffffff"), false);
});

test("useAndroidShellBridge wires deep links, metadata, theme, and new pending notifications", () => {
  const { win, messages } = makeFakeWindow();
  win.document = { documentElement: {}, body: {} };
  win.getComputedStyle = () => ({ backgroundColor: "rgb(0, 0, 0)" });

  const refs = [];
  const cleanups = [];
  const makeFakeReact = () => {
    let refIndex = 0;
    return {
      reset() {
        refIndex = 0;
      },
      useRef(init) {
        if (refs.length <= refIndex) refs.push({ current: init });
        return refs[refIndex++];
      },
      useEffect(fn) {
        const cleanup = fn();
        if (typeof cleanup === "function") cleanups.push(cleanup);
      },
    };
  };

  const React = makeFakeReact();
  const opened = [];
  const threads = new Map([["hq0:t1", { id: "t1", environmentId: "hq0", title: "Alpha" }]]);
  const customGroups = [{ id: "g1", name: "Games" }];
  const customGroupThreads = new Map([["g1", [{ key: "hq0:t1" }]]]);

  // First render: seeds pending set without spamming existing pending items
  useAndroidShellBridge(React, {
    threads,
    pendingRequests: [],
    customGroups,
    customGroupThreads,
    activeThreadKey: "hq0:other",
    onOpenThread: (target) => {
      opened.push(target);
      return true;
    },
    win,
  });

  assert.equal(messages.some((m) => m.type === "bridge_ready"), true);
  assert.equal(messages.some((m) => m.type === "set_theme_color" && m.hexColor === "#000000"), true);
  assert.equal(messages.some((m) => m.type === "sync_metadata" && m.groups.length === 1), true);
  assert.equal(win.__t3InfinityOpenThread({ threadId: "t1", environmentId: "hq0" }), true);
  assert.deepEqual(opened, [{ threadId: "t1", environmentId: "hq0", threadKey: "hq0:t1" }]);

  // Second render: new approval request arrives -> fires Android notification
  React.reset();
  useAndroidShellBridge(React, {
    threads,
    pendingRequests: [{ id: "req-1", ref: { environmentId: "hq0", threadId: "t1" }, kind: "approval" }],
    customGroups,
    customGroupThreads,
    activeThreadKey: "hq0:other",
    onOpenThread: () => true,
    win,
  });

  const notif = messages.find((m) => m.type === "notify");
  assert.deepEqual(notif, {
    type: "notify",
    threadKey: "hq0:t1",
    threadId: "t1",
    environmentId: "hq0",
    title: "Alpha",
    body: "Approval required",
    kind: "approval",
    groupId: "g1",
    groupName: "Games",
  });

  for (const fn of cleanups) fn();
});
