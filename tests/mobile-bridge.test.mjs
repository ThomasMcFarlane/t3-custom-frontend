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

test("mo-f03ml7 M1: all pending-requests store kinds and unknown pending kinds map to needs_input", () => {
  for (const kind of [
    "widget_attention",
    "secret_request",
    "link_request",
    "feedback_request",
    "handoff_request",
    "user_input",
  ]) {
    assert.equal(normaliseNotificationKind(kind), "needs_input", `expected ${kind} -> needs_input`);
  }
  assert.equal(normaliseNotificationKind("approval"), "approval");
  assert.equal(normaliseNotificationKind("question"), "question");
  assert.equal(normaliseNotificationKind("error"), "error");
  assert.equal(normaliseNotificationKind("future_custom_kind", "needs_input"), "needs_input");
  assert.equal(normaliseNotificationKind("future_custom_kind"), "activity");

  const { win, messages } = makeFakeWindow();
  win.document = { documentElement: {}, body: {} };
  win.getComputedStyle = () => ({ backgroundColor: "rgb(0, 0, 0)" });
  const refs = [];
  const makeFakeReact = () => {
    let idx = 0;
    return {
      reset() { idx = 0; },
      useRef(init) { if (refs.length <= idx) refs.push({ current: init }); return refs[idx++]; },
      useEffect(fn) { fn(); },
    };
  };
  const React = makeFakeReact();
  const threads = new Map([["hq0:t1", { id: "t1", environmentId: "hq0", title: "Secret thread" }]]);

  // Seed connected empty state
  useAndroidShellBridge(React, {
    threads,
    pendingRequests: [],
    connectedEnvironments: ["hq0"],
    activeThreadKey: "hq0:other",
    win,
  });

  // Deliver secret_request, link_request, feedback_request, handoff_request, and an unknown pending kind
  React.reset();
  useAndroidShellBridge(React, {
    threads,
    pendingRequests: [
      { id: "r1", ref: { environmentId: "hq0", threadId: "t1" }, kind: "secret_request" },
      { id: "r2", ref: { environmentId: "hq0", threadId: "t1" }, kind: "link_request" },
      { id: "r3", ref: { environmentId: "hq0", threadId: "t1" }, kind: "feedback_request" },
      { id: "r4", ref: { environmentId: "hq0", threadId: "t1" }, kind: "handoff_request" },
      { id: "r5", ref: { environmentId: "hq0", threadId: "t1" }, kind: "unseen_future_pending_kind" },
    ],
    connectedEnvironments: ["hq0"],
    activeThreadKey: "hq0:other",
    win,
  });

  const notifies = messages.filter((m) => m.type === "notify");
  assert.equal(notifies.length, 5);
  assert.deepEqual(
    notifies.map((m) => m.kind),
    ["needs_input", "needs_input", "needs_input", "needs_input", "needs_input"],
  );
});

test("mo-f03ml7 M2: cold start disconnected mount and reload never re-alert already-pending requests", () => {
  const storage = new Map();
  const localStorage = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(k, String(v)); },
  };
  const makeEnv = () => {
    const { win, messages } = makeFakeWindow();
    win.localStorage = localStorage;
    win.document = { documentElement: {}, body: {} };
    win.getComputedStyle = () => ({ backgroundColor: "rgb(0, 0, 0)" });
    const refs = [];
    let idx = 0;
    const React = {
      reset() { idx = 0; },
      useRef(init) { if (refs.length <= idx) refs.push({ current: init }); return refs[idx++]; },
      useEffect(fn) { fn(); },
    };
    return { win, messages, React };
  };

  const existing = [
    { id: "req-1", ref: { environmentId: "hq0", threadId: "t1" }, kind: "question" },
    { id: "req-2", ref: { environmentId: "hq0", threadId: "t2" }, kind: "approval" },
  ];

  // Session 1: mount disconnected (empty), then connect with 2 already-pending requests -> 0 alerts
  const s1 = makeEnv();
  useAndroidShellBridge(s1.React, {
    threads: new Map(),
    pendingRequests: [],
    connectedEnvironments: [],
    win: s1.win,
  });
  assert.equal(s1.messages.filter((m) => m.type === "notify").length, 0);

  s1.React.reset();
  useAndroidShellBridge(s1.React, {
    threads: new Map(),
    pendingRequests: existing,
    connectedEnvironments: ["hq0"],
    win: s1.win,
  });
  assert.equal(s1.messages.filter((m) => m.type === "notify").length, 0);

  // Genuine new request arrives after connection -> 1 alert
  s1.React.reset();
  useAndroidShellBridge(s1.React, {
    threads: new Map(),
    pendingRequests: [
      ...existing,
      { id: "req-3", ref: { environmentId: "hq0", threadId: "t3" }, kind: "secret_request" },
    ],
    connectedEnvironments: ["hq0"],
    win: s1.win,
  });
  const s1Notifies = s1.messages.filter((m) => m.type === "notify");
  assert.equal(s1Notifies.length, 1);
  assert.equal(s1Notifies[0].threadId, "t3");
  assert.equal(s1Notifies[0].kind, "needs_input");

  // Session 2 (reload / renderer recovery): fresh refs, same localStorage, disconnected then connected -> 0 alerts
  const s2 = makeEnv();
  useAndroidShellBridge(s2.React, {
    threads: new Map(),
    pendingRequests: [],
    connectedEnvironments: [],
    win: s2.win,
  });
  s2.React.reset();
  useAndroidShellBridge(s2.React, {
    threads: new Map(),
    pendingRequests: [
      ...existing,
      { id: "req-3", ref: { environmentId: "hq0", threadId: "t3" }, kind: "secret_request" },
    ],
    connectedEnvironments: ["hq0"],
    win: s2.win,
  });
  assert.equal(s2.messages.filter((m) => m.type === "notify").length, 0);
});

test("mo-f03ml7 M2 R3: staggered multi-env connections, reruns before second env connects, and late thread lists never re-alert", () => {
  const storage = new Map();
  const localStorage = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(k, String(v)); },
  };
  const makeSession = () => {
    const { win, messages } = makeFakeWindow();
    win.localStorage = localStorage;
    win.document = { documentElement: {}, body: {} };
    win.getComputedStyle = () => ({ backgroundColor: "rgb(0, 0, 0)" });
    const refs = [];
    let idx = 0;
    const React = {
      reset() { idx = 0; },
      useRef(init) { if (refs.length <= idx) refs.push({ current: init }); return refs[idx++]; },
      useEffect(fn) { fn(); },
    };
    return {
      win,
      messages,
      render(props) {
        React.reset();
        messages.length = 0;
        useAndroidShellBridge(React, { ...props, win });
        return messages.filter((m) => m.type === "notify");
      },
    };
  };

  const tA = { id: "a", environmentId: "hq0", title: "A" };
  const tB = { id: "b", environmentId: "hq1", title: "B" };
  const reqA = { id: "req-a", ref: { environmentId: "hq0", threadId: "a" }, kind: "question" };
  const reqB = { id: "req-b", ref: { environmentId: "hq1", threadId: "b" }, kind: "question" };
  const allThreads = new Map([["hq0:a", tA], ["hq1:b", tB]]);

  // 1. Staggered first start: hq0 connects first, then hq1 connects with already-pending reqB -> 0 alerts
  const s1 = makeSession();
  assert.equal(s1.render({ threads: allThreads, pendingRequests: [], connectedEnvironments: [] }).length, 0);
  assert.equal(s1.render({ threads: allThreads, pendingRequests: [reqA], connectedEnvironments: ["hq0"] }).length, 0);
  assert.equal(s1.render({ threads: allThreads, pendingRequests: [reqA, reqB], connectedEnvironments: ["hq0", "hq1"] }).length, 0);

  // 2. Reload with reqB already saved: hq0 connects, extra dep rerun happens, then hq1 connects -> 0 alerts
  const s2 = makeSession();
  assert.equal(s2.render({ threads: allThreads, pendingRequests: [], connectedEnvironments: [] }).length, 0);
  assert.equal(s2.render({ threads: allThreads, pendingRequests: [reqA], connectedEnvironments: ["hq0"] }).length, 0);
  assert.equal(s2.render({ threads: allThreads, pendingRequests: [reqA], connectedEnvironments: ["hq0"], customGroups: [{ id: "g1", name: "G" }] }).length, 0);
  assert.equal(s2.render({ threads: allThreads, pendingRequests: [reqA, reqB], connectedEnvironments: ["hq0", "hq1"] }).length, 0);

  // Genuine new request on hq1 after hq1 is live -> 1 alert
  const reqB2 = { id: "req-b2", ref: { environmentId: "hq1", threadId: "b" }, kind: "secret_request" };
  const n1 = s2.render({ threads: allThreads, pendingRequests: [reqA, reqB, reqB2], connectedEnvironments: ["hq0", "hq1"] });
  assert.equal(n1.length, 1);
  assert.equal(n1[0].threadId, "b");
  assert.equal(n1[0].kind, "needs_input");

  // 3. Connected before thread list arrives (first start and reload) -> 0 alerts
  storage.clear();
  const s3 = makeSession();
  assert.equal(s3.render({ threads: new Map(), pendingRequests: [], connectedEnvironments: ["hq0"] }).length, 0);
  assert.equal(s3.render({ threads: new Map([["hq0:a", tA]]), pendingRequests: [reqA], connectedEnvironments: ["hq0"] }).length, 0);

  const s4 = makeSession();
  assert.equal(s4.render({ threads: new Map(), pendingRequests: [], connectedEnvironments: ["hq0"] }).length, 0);
  assert.equal(s4.render({ threads: new Map(), pendingRequests: [], connectedEnvironments: ["hq0"], customGroups: [{ id: "g1", name: "G" }] }).length, 0);
  assert.equal(s4.render({ threads: new Map([["hq0:a", tA]]), pendingRequests: [reqA], connectedEnvironments: ["hq0"] }).length, 0);

  // 4. Reload with persisted secondary request arriving after seed (detail projection) + extra rerun in between -> 0 alerts
  storage.clear();
  const reqA1 = { id: "req-a1", ref: { environmentId: "hq0", threadId: "a" }, kind: "question" };
  const reqA2 = { id: "req-a2", ref: { environmentId: "hq0", threadId: "a" }, kind: "approval" };
  const s5 = makeSession();
  // First start: reqA1 seeds, then reqA2 arrives and alerts once (and gets persisted)
  assert.equal(s5.render({ threads: new Map([["hq0:a", tA]]), pendingRequests: [reqA1], connectedEnvironments: ["hq0"] }).length, 0);
  assert.equal(s5.render({ threads: new Map([["hq0:a", tA]]), pendingRequests: [reqA1, reqA2], connectedEnvironments: ["hq0"] }).length, 1);

  // Reload: shell snapshot only has reqA1, extra dep rerun happens, then detail projection adds reqA2 -> 0 alerts
  const s6 = makeSession();
  assert.equal(s6.render({ threads: new Map([["hq0:a", tA]]), pendingRequests: [reqA1], connectedEnvironments: ["hq0"] }).length, 0);
  assert.equal(s6.render({ threads: new Map([["hq0:a", tA]]), pendingRequests: [reqA1], connectedEnvironments: ["hq0"], customGroups: [{ id: "g1", name: "G" }] }).length, 0);
  assert.equal(s6.render({ threads: new Map([["hq0:a", tA]]), pendingRequests: [reqA1, reqA2], connectedEnvironments: ["hq0"] }).length, 0);
});
