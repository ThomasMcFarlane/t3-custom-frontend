import test from "node:test";
import assert from "node:assert/strict";

import {
  ALLOWED_APPROVAL_DECISIONS,
  TrialChildApprovalsBridge,
  TrialGlobalEnvPermissionBridge,
  WIDGET_PROTOCOL,
  buildApprovalResultMessage,
  buildHostApprovalsMessage,
  createHostApprovalsStore,
  extractProjectionApprovals,
  filterVisibleUserInputs,
  isApprovalUserInput,
  isHostApprovalsReadyMessage,
  serialiseApprovalUserInput,
  serialiseHostApproval,
  usePublishThreadApprovals,
  useRegisterGlobalApprovalResponders,
} from "../src/host-approvals.mjs";
import { createTrialPendingAtom } from "../src/pending-requests.js";
import {
  ComposerWidgetSlot,
  createEmbedWidgetStateCache,
  handleEmbedWidgetMessage,
} from "../src/composer-widget-slot.mjs";

test("mo-8ufjw8: serialiseHostApproval normalises active and child approvals and rejects invalid inputs", () => {
  assert.equal(serialiseHostApproval(null, { chatKey: "hq0:t1" }), null);
  assert.equal(serialiseHostApproval({ requestId: "r1" }, { chatKey: "" }), null);

  const active = serialiseHostApproval(
    {
      requestId: "req-1",
      requestKind: "command",
      detail: "rm -rf build/",
      reason: "Clean build artifacts",
      appName: "bash",
      responseCapability: "live",
      options: [
        { decision: "decline", label: "Decline" },
        { decision: "acceptForSession", label: "Always allow", scope: "session" },
        { decision: "accept", label: "Approve" },
      ],
    },
    {
      chatKey: "hq0:t1",
      environmentId: "hq0",
      threadId: "t1",
      canOperate: true,
      isResponding: false,
    },
  );
  assert.deepEqual(active, {
    requestId: "req-1",
    chatKey: "hq0:t1",
    environmentId: "hq0",
    threadId: "t1",
    threadTitle: null,
    source: "thread",
    requestKind: "command",
    title: "Command approval",
    detail: "rm -rf build/",
    command: "rm -rf build/",
    allowSession: true,
    reason: "Clean build artifacts",
    appName: "bash",
    responseCapability: "live",
    canRespond: true,
    isResponding: false,
    fullAccessOverride: false,
    supportsFeedback: false,
    options: [
      { decision: "decline", label: "Decline" },
      { decision: "acceptForSession", label: "Always allow", scope: "session" },
      { decision: "accept", label: "Approve" },
    ],
  });

  const deadChild = serialiseHostApproval(
    {
      requestId: "req-2",
      requestKind: "file-change",
      detail: "Edit src/app.ts",
      responseCapability: "not_resumable",
    },
    {
      chatKey: "hq1:child-1",
      environmentId: "hq1",
      threadId: "child-1",
      threadTitle: "Build worker",
      source: "child",
      canOperate: true,
      isResponding: true,
    },
  );
  assert.equal(deadChild.title, "File change approval");
  assert.equal(deadChild.source, "child");
  assert.equal(deadChild.threadTitle, "Build worker");
  assert.equal(deadChild.canRespond, false);
  assert.equal(deadChild.isResponding, true);
});

test("mo-8ufjw8: isHostApprovalsReadyMessage requires protocol, type, and explicit hostApprovals capability", () => {
  assert.equal(
    isHostApprovalsReadyMessage({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_ready",
      capabilities: { hostApprovals: true },
    }),
    true,
  );
  assert.equal(
    isHostApprovalsReadyMessage({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_ready",
      supportsHostApprovals: true,
    }),
    true,
  );
  assert.equal(
    isHostApprovalsReadyMessage({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_ready",
    }),
    false,
  );
  assert.equal(
    isHostApprovalsReadyMessage({
      protocol: "wrong",
      type: "t3:widget_ready",
      capabilities: { hostApprovals: true },
    }),
    false,
  );
});

test("mo-8ufjw8: hostApprovalsStore manages readiness, thread/child merging, multi-pane isolation, and decisions", async () => {
  const store = createHostApprovalsStore();
  let readinessChanges = 0;
  let approvalChanges = 0;
  const unsubReady = store.subscribeReadiness(() => { readinessChanges += 1; });
  const unsubApprovals = store.subscribeApprovals(() => { approvalChanges += 1; });

  const frameA = Symbol("frameA");
  const frameB = Symbol("frameB");

  assert.equal(store.isHostApprovalsReady("hq0:t1"), false);
  store.setFrameStatus(frameA, { chatKey: "hq0:t1", ready: true, active: true });
  assert.equal(store.isHostApprovalsReady("hq0:t1"), true);
  assert.equal(readinessChanges, 1);

  // Suspended/inactive frame stops suppressing native UI.
  store.setFrameStatus(frameA, { chatKey: "hq0:t1", ready: true, active: false });
  assert.equal(store.isHostApprovalsReady("hq0:t1"), false);
  assert.equal(readinessChanges, 2);

  // Two frames on the same chat: removing one keeps readiness true until both leave.
  store.setFrameStatus(frameA, { chatKey: "hq0:t1", ready: true, active: true });
  store.setFrameStatus(frameB, { chatKey: "hq0:t1", ready: true, active: true });
  store.removeFrame(frameA);
  assert.equal(store.isHostApprovalsReady("hq0:t1"), true);
  store.removeFrame(frameB);
  assert.equal(store.isHostApprovalsReady("hq0:t1"), false);

  // Publish active thread approval + child approval for hq0:t1, and a separate approval for hq0:t2.
  const calls = [];
  const owner1 = Symbol("owner1");
  const owner2 = Symbol("owner2");
  store.publishThreadApprovals(
    "hq0:t1",
    [
      serialiseHostApproval(
        { requestId: "req-active", requestKind: "command", detail: "git status", responseCapability: "live" },
        { chatKey: "hq0:t1", environmentId: "hq0", threadId: "t1", canOperate: true },
      ),
    ],
    async (reqId, dec, feedback) => {
      calls.push({ kind: "thread", reqId, dec, feedback });
      return { _tag: "Success", value: null };
    },
    owner1,
  );
  store.publishChildApprovals(
    "hq0:t1",
    [
      serialiseHostApproval(
        { requestId: "req-child", requestKind: "command", detail: "npm test", responseCapability: "live" },
        { chatKey: "hq1:sub-1", environmentId: "hq1", threadId: "sub-1", threadTitle: "Test worker", source: "child", canOperate: true },
      ),
    ],
    async (reqId, dec) => {
      calls.push({ kind: "child", reqId, dec });
      return { _tag: "Success", value: null };
    },
    owner1,
  );
  store.publishThreadApprovals(
    "hq0:t2",
    [
      serialiseHostApproval(
        { requestId: "req-other-pane", requestKind: "command", detail: "echo hi", responseCapability: "live" },
        { chatKey: "hq0:t2", environmentId: "hq0", threadId: "t2", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Failure", cause: { error: new Error("Denied by host") } }),
    owner2,
  );

  assert.equal(store.getApprovalsForChat("hq0:t1").length, 2);
  assert.ok(approvalChanges >= 2);

  // Active thread approval decision succeeds.
  const res1 = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:t1",
    requestId: "req-active",
    decision: "accept",
  });
  assert.deepEqual(res1, buildApprovalResultMessage({ requestId: "req-active", ok: true }));

  // Child approval decision succeeds when targetChatKey is the child's chatKey.
  const res2 = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq1:sub-1",
    requestId: "req-child",
    decision: "acceptForSession",
  });
  assert.deepEqual(res2, buildApprovalResultMessage({ requestId: "req-child", ok: true }));
  assert.deepEqual(calls, [
    { kind: "thread", reqId: "req-active", dec: "accept", feedback: undefined },
    { kind: "child", reqId: "req-child", dec: "acceptForSession" },
  ]);

  // Multi-pane isolation: hq0:t1 cannot resolve hq0:t2's approval.
  const crossPane = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:t2",
    requestId: "req-other-pane",
    decision: "accept",
  });
  assert.equal(crossPane.ok, false);
  assert.match(crossPane.error, /no longer pending/i);

  // Target mismatch rejected even if requestId exists in owningChatKey.
  const mismatch = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:wrong",
    requestId: "req-active",
    decision: "accept",
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /mismatch/i);

  // Unsupported decision rejected.
  const badDecision = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:t1",
    requestId: "req-active",
    decision: "sudo_everything",
  });
  assert.equal(badDecision.ok, false);
  assert.match(badDecision.error, /unsupported/i);

  // Failure Exit from host RPC returns ok:false with extracted error message.
  const failure = await store.submitApprovalDecision({
    owningChatKey: "hq0:t2",
    targetChatKey: "hq0:t2",
    requestId: "req-other-pane",
    decision: "decline",
  });
  assert.equal(failure.ok, false);
  assert.equal(failure.error, "Denied by host");

  // Multi-owner cleanup safety: second owner for same chat keeps approvals alive if first unmounts.
  const owner1b = Symbol("owner1b");
  store.publishThreadApprovals(
    "hq0:t1",
    [
      serialiseHostApproval(
        { requestId: "req-active", requestKind: "command", detail: "git status", responseCapability: "live" },
        { chatKey: "hq0:t1", environmentId: "hq0", threadId: "t1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
    owner1b,
  );
  store.clearThreadApprovals("hq0:t1", owner1);
  assert.equal(store.getApprovalsForChat("hq0:t1").some((a) => a.requestId === "req-active"), true);
  store.clearThreadApprovals("hq0:t1", owner1b);
  assert.equal(store.getApprovalsForChat("hq0:t1").some((a) => a.requestId === "req-active"), false);

  unsubReady();
  unsubApprovals();
});

test("mo-8ufjw8: handleEmbedWidgetMessage routes t3:approval_decision only when allowHostApprovals is true", async () => {
  const store = createHostApprovalsStore();
  store.publishThreadApprovals(
    "hq0:t1",
    [
      serialiseHostApproval(
        { requestId: "req-9", requestKind: "command", detail: "ls", responseCapability: "live" },
        { chatKey: "hq0:t1", environmentId: "hq0", threadId: "t1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );

  const posted = [];
  const iframeWindow = {
    closed: false,
    postMessage(msg, origin) {
      posted.push({ msg, origin });
    },
  };

  // Disallowed for non-default user-pinned widgets.
  const blocked = handleEmbedWidgetMessage(
    {
      source: iframeWindow,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:approval_decision",
        requestId: "req-9",
        chatKey: "hq0:t1",
        decision: "accept",
      },
    },
    {
      iframeWindow,
      widgetOrigin: "https://momento.dynacom.dev",
      chatKey: "hq0:t1",
      hostApprovalsStore: store,
      allowHostApprovals: false,
    },
  );
  assert.equal(blocked, false);
  assert.equal(posted.length, 0);

  // Allowed for default pill with matching source & origin.
  const handled = handleEmbedWidgetMessage(
    {
      source: iframeWindow,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:approval_decision",
        requestId: "req-9",
        chatKey: "hq0:t1",
        decision: "accept",
      },
    },
    {
      iframeWindow,
      widgetOrigin: "https://momento.dynacom.dev",
      chatKey: "hq0:t1",
      hostApprovalsStore: store,
      allowHostApprovals: true,
    },
  );
  assert.equal(handled, true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(posted.length, 1);
  assert.equal(posted[0].origin, "https://momento.dynacom.dev");
  assert.deepEqual(posted[0].msg, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:approval_result",
    requestId: "req-9",
    ok: true,
  });
});

test("mo-8ufjw8: buildHostApprovalsMessage produces authoritative t3:host_approvals snapshot payload", () => {
  const msg = buildHostApprovalsMessage({
    chatKey: "hq0:t1",
    approvals: [{ requestId: "req-1" }],
  });
  assert.deepEqual(msg, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:host_approvals",
    chatKey: "hq0:t1",
    approvals: [{ requestId: "req-1" }],
  });
});

test("mo-8ufjw8 R1: offered options gate decisions, double submissions are blocked, and input/error validation holds", async () => {
  const store = createHostApprovalsStore();
  let calls = 0;
  let resolveFirst;
  const firstPromise = new Promise((resolve) => {
    resolveFirst = resolve;
  });

  const approvalWithRestrictedOptions = serialiseHostApproval(
    {
      requestId: "req-opt",
      requestKind: "command",
      detail: "rm -rf build",
      responseCapability: "live",
      fullAccessOverride: true,
      supportsFeedback: true,
      options: [
        { decision: "accept", label: "Allow once" },
        { decision: "decline", label: "Deny" },
      ],
    },
    { chatKey: "hq0:t1", environmentId: "hq0", threadId: "t1", canOperate: true },
  );
  assert.equal(approvalWithRestrictedOptions.fullAccessOverride, true);
  assert.equal(approvalWithRestrictedOptions.supportsFeedback, true);
  assert.equal(approvalWithRestrictedOptions.command, "rm -rf build");
  assert.equal(approvalWithRestrictedOptions.allowSession, false);

  store.publishThreadApprovals(
    "hq0:t1",
    [approvalWithRestrictedOptions],
    async () => {
      calls += 1;
      return firstPromise;
    },
  );

  // Unoffered decision must be rejected when options are present.
  const unoffered = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:t1",
    requestId: "req-opt",
    decision: "acceptForSession",
  });
  assert.equal(unoffered.ok, false);
  assert.match(unoffered.error, /Unsupported approval decision/);
  assert.equal(calls, 0);

  // Non-string chatKey and non-string feedback must be rejected.
  const badChatKey = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: 12345,
    requestId: "req-opt",
    decision: "accept",
  });
  assert.equal(badChatKey.ok, false);
  assert.match(badChatKey.error, /Invalid approval target chatKey/);

  const badFeedback = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:t1",
    requestId: "req-opt",
    decision: "decline",
    feedback: { nested: true },
  });
  assert.equal(badFeedback.ok, false);
  assert.match(badFeedback.error, /Invalid approval feedback/);
  assert.equal(calls, 0);

  // Concurrent double submission: only one RPC call goes through.
  const p1 = store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:t1",
    requestId: "req-opt",
    decision: "accept",
  });
  const p2 = store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:t1",
    requestId: "req-opt",
    decision: "decline",
  });
  const res2 = await p2;
  assert.equal(res2.ok, false);
  assert.match(res2.error, /already being submitted/i);
  assert.equal(calls, 1);

  resolveFirst({
    _tag: "Failure",
    cause: { reasons: [{ error: { message: "Provider refused decision" } }] },
  });
  const res1 = await p1;
  assert.equal(res1.ok, false);
  assert.equal(res1.error, "Provider refused decision");

  // Already-responding snapshot also blocks new submissions.
  store.publishThreadApprovals(
    "hq0:t1",
    [
      serialiseHostApproval(
        { requestId: "req-busy", requestKind: "command", detail: "ls", responseCapability: "live" },
        { chatKey: "hq0:t1", environmentId: "hq0", threadId: "t1", canOperate: true, isResponding: true },
      ),
    ],
    async () => {
      calls += 1;
      return { _tag: "Success" };
    },
  );
  const busyRes = await store.submitApprovalDecision({
    owningChatKey: "hq0:t1",
    targetChatKey: "hq0:t1",
    requestId: "req-busy",
    decision: "accept",
  });
  assert.equal(busyRes.ok, false);
  assert.match(busyRes.error, /already being submitted/i);
  assert.equal(calls, 1);
});

test("mo-8ufjw8 R1: hidden pill does not suppress native cards and in-place iframe reload resets readiness", () => {
  const store = createHostApprovalsStore();
  store.publishThreadApprovals(
    "hq0:t-a",
    [
      serialiseHostApproval(
        { requestId: "req-a", requestKind: "command", detail: "echo hi", responseCapability: "live" },
        { chatKey: "hq0:t-a", environmentId: "hq0", threadId: "t-a", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );

  const posted = [];
  const listeners = new Set();
  const fakeWin = {
    closed: false,
    postMessage(msg, origin) {
      posted.push({ msg, origin });
    },
  };
  const embedStateCache = createEmbedWidgetStateCache();

  const slots = [];
  const effects = [];
  let idx = 0;
  let eIdx = 0;
  const fakeReact = {
    useState(init) {
      const i = idx++;
      if (!(i in slots)) slots[i] = typeof init === "function" ? init() : init;
      return [
        slots[i],
        (val) => {
          slots[i] = typeof val === "function" ? val(slots[i]) : val;
        },
      ];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) slots[i] = { current: init };
      return slots[i];
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      const i = eIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) {
        effects[i] = { fn, deps, cleanup: prev?.cleanup, dirty: true };
      }
    },
    useLayoutEffect(fn, deps) {
      this.useEffect(fn, deps);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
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
      widgetId: "custom-approvals-dock",
      kind: "url",
      title: "Custom Dock",
      url: "https://widgets.example.test/embed/status-dock?scope={scope}",
    }],
  };

  let lastFrameTree = null;
  const renderFrame = (chatKey) => {
    const slotReact = {
      useState(init) { return [typeof init === "function" ? init() : init, () => {}]; },
      useRef(init) { return { current: init }; },
      useCallback(fn) { return fn; },
      useEffect() {},
      useLayoutEffect() {},
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
    };
    const slotTree = ComposerWidgetSlot({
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
      hostApprovalsStore: store,
    });
    const frameNode = slotTree.props.children[0].props.children[0];
    idx = 0;
    eIdx = 0;
    const tree = frameNode.type({ ...frameNode.props, React: fakeReact, jsx });
    const iframeNode = tree.props.children[0];
    iframeNode.props.ref({ contentWindow: fakeWin });
    flush();
    lastFrameTree = tree;
    return tree;
  };
  const dispatchFromIframe = (data) => {
    for (const fn of [...listeners]) {
      fn({ source: fakeWin, origin: "https://widgets.example.test", data });
    }
  };

  const prevWin = globalThis.window;
  globalThis.window = {
    location: { origin: "https://t3.example.test" },
    addEventListener(type, fn) {
      if (type === "message") listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "message") listeners.delete(fn);
    },
  };
  try {
    // 1. Initial mount + load #1 + widget_ready BEFORE widget_state:
    // pill is hidden (visible: false), so host must NOT suppress native cards yet,
    // while still posting t3:host_approvals so the pill knows to show itself.
    renderFrame("hq0:t-a");
    lastFrameTree.props.children[0].props.onLoad();
    renderFrame("hq0:t-a");
    posted.length = 0;
    dispatchFromIframe({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_ready",
      capabilities: { hostApprovals: true },
    });
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), false);
    assert.equal(
      posted.some((p) => p.msg?.type === "t3:host_approvals" && p.msg.chatKey === "hq0:t-a"),
      true,
    );

    // 2. Pill reports visible: true -> host suppresses native cards.
    dispatchFromIframe({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      chatKey: "hq0:t-a",
      visible: true,
      height: 44,
    });
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), true);

    // 3. Pill reports visible: false -> native cards fall back immediately.
    dispatchFromIframe({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      chatKey: "hq0:t-a",
      visible: false,
      height: 0,
    });
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), false);

    // 4. Pill becomes visible again, then switch to uncached thread t-b -> t-b starts hidden (not ready).
    dispatchFromIframe({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      chatKey: "hq0:t-a",
      visible: true,
      height: 44,
    });
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), true);

    posted.length = 0;
    renderFrame("hq0:t-b");
    assert.equal(store.isHostApprovalsReady("hq0:t-b"), false);
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), false);
    const ctxIdx = posted.findIndex((p) => p.msg?.type === "t3:widget_context" && p.msg.chatKey === "hq0:t-b");
    const appIdx = posted.findIndex((p) => p.msg?.type === "t3:host_approvals" && p.msg.chatKey === "hq0:t-b");
    assert.ok(ctxIdx >= 0 && appIdx > ctxIdx, "t3:widget_context must post before t3:host_approvals on chat switch");

    // 5. Switch back to t-a (cached visible: true), then simulate in-place iframe reload
    // (second load event without a new widget_ready) -> readiness MUST reset to false.
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), true);
    lastFrameTree.props.children[0].props.onLoad();
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), false);

    // 6. After reload, if widget_ready arrives BEFORE the next load, keep readiness across that load.
    dispatchFromIframe({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_ready",
      capabilities: { hostApprovals: true },
    });
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), true);

    // Early widget_ready for a subsequent reload before load fires:
    dispatchFromIframe({
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_ready",
      capabilities: { hostApprovals: true },
    });
    lastFrameTree.props.children[0].props.onLoad();
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), true);

    // Another reload with NO widget_ready resets readiness again.
    lastFrameTree.props.children[0].props.onLoad();
    renderFrame("hq0:t-a");
    assert.equal(store.isHostApprovalsReady("hq0:t-a"), false);
  } finally {
    globalThis.window = prevWin;
  }
});

test("mo-8ufjw8 R1: TrialChildApprovalsBridge reactively updates canRespond when session permissions load", () => {
  const store = createHostApprovalsStore();
  let envAllowed = false;

  const createHookEnv = () => {
    const slots = [];
    const effects = [];
    let idx = 0;
    let eIdx = 0;
    const React = {
      useState(init) {
        const i = idx++;
        if (!(i in slots)) slots[i] = typeof init === "function" ? init() : init;
        return [
          slots[i],
          (val) => {
            slots[i] = typeof val === "function" ? val(slots[i]) : val;
          },
        ];
      },
      useRef(init) {
        const i = idx++;
        if (!(i in slots)) slots[i] = { current: init };
        return slots[i];
      },
      useCallback(fn) {
        return fn;
      },
      useEffect(fn, deps) {
        const i = eIdx++;
        const prev = effects[i];
        const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        if (changed) {
          effects[i] = { fn, deps, cleanup: prev?.cleanup, dirty: true };
        }
      },
    };
    return {
      React,
      reset() {
        idx = 0;
        eIdx = 0;
      },
      flush() {
        for (const e of effects) {
          if (e.dirty) {
            e.cleanup?.();
            e.dirty = false;
            const c = e.fn();
            e.cleanup = typeof c === "function" ? c : null;
          }
        }
      },
    };
  };

  const parentEnv = createHookEnv();
  const childEnv = createHookEnv();
  const jsx = (type, props, key) => ({ type, props, key });
  const entries = [
    {
      title: "Child worker",
      thread: { environmentId: "hq1", threadId: "child-1" },
      approval: { requestId: "req-c1", requestKind: "command", detail: "npm test", responseCapability: "live" },
    },
  ];

  const renderAll = () => {
    parentEnv.reset();
    const watchers = TrialChildApprovalsBridge({
      React: parentEnv.React,
      jsx,
      parentChatKey: "hq0:parent-1",
      entries,
      useCanOperate: () => envAllowed,
      fallbackCanOperateEnv: () => false,
      respondRpc: async () => ({ _tag: "Success" }),
      store,
    });
    parentEnv.flush();
    for (const node of watchers) {
      childEnv.reset();
      node.type({ ...node.props, React: childEnv.React });
      childEnv.flush();
    }
  };

  renderAll();
  assert.equal(store.getApprovalsForChat("hq0:parent-1")[0].canRespond, false);

  envAllowed = true;
  renderAll();
  renderAll();
  assert.equal(store.getApprovalsForChat("hq0:parent-1")[0].canRespond, true);
});

test("mo-vb06ul: isApprovalUserInput matches Keywarden, agent-resource, Cloudwarden, and MCP permission prompts while leaving normal questions alone", () => {
  assert.ok(ALLOWED_APPROVAL_DECISIONS.includes("acceptAlways"));

  const keywardenSsh = {
    requestId: "req-kw-1",
    responseCapability: "live",
    questions: [
      {
        id: "ssh_approval",
        header: "Keywarden T3 SSH approval v1",
        question: "Approve SSH to hq0 for diagnostic check?",
        options: [
          {
            label: "Approve this exact SSH request",
            description: "Allow this one-time SSH command on hq0",
          },
          {
            label: "Refuse this exact SSH request",
            description: "Deny and block the SSH request",
          },
        ],
      },
    ],
  };
  assert.equal(isApprovalUserInput(keywardenSsh), true);

  const agentResource = {
    requestId: "req-ar-1",
    responseCapability: "live",
    questions: [
      {
        id: "raise",
        header: "agent-resource",
        question: "Raise cgroup memory limit to 16 GiB?",
        options: [
          { label: "Allow 16G" },
          { label: "Deny" },
        ],
      },
    ],
  };
  assert.equal(isApprovalUserInput(agentResource), true);

  const mcpAccess = {
    requestId: "req-mcp-1",
    responseCapability: "live",
    questions: [
      {
        id: "access",
        header: "Allow access",
        question: "Allow Matrix MCP server to read messages?",
        options: [
          { label: "Allow once" },
          { label: "Always allow" },
          { label: "Deny" },
        ],
      },
    ],
  };
  assert.equal(isApprovalUserInput(mcpAccess), true);

  const normalQuestion = {
    requestId: "req-normal-1",
    responseCapability: "live",
    questions: [
      {
        id: "color",
        header: "Theme",
        question: "Which colour palette do you prefer?",
        options: [
          { label: "Dark slate" },
          { label: "Warm parchment" },
        ],
      },
    ],
  };
  assert.equal(isApprovalUserInput(normalQuestion), false);

  const multiQuestion = {
    requestId: "req-multi-1",
    responseCapability: "live",
    questions: [
      {
        id: "q1",
        header: "Keywarden",
        question: "Approve?",
        options: [{ label: "Approve" }, { label: "Refuse" }],
      },
      {
        id: "q2",
        header: "Notes",
        question: "Reason?",
        options: [{ label: "Yes" }, { label: "No" }],
      },
    ],
  };
  assert.equal(isApprovalUserInput(multiQuestion), false);

  // filterVisibleUserInputs only strips approval prompts when the custom pill is ready.
  const mixed = [keywardenSsh, normalQuestion];
  assert.equal(filterVisibleUserInputs(mixed, false), mixed);
  assert.deepEqual(filterVisibleUserInputs(mixed, true), [normalQuestion]);
  assert.equal(filterVisibleUserInputs([keywardenSsh], true).length, 0);
});

test("mo-vb06ul: usePublishThreadApprovals bridges Keywarden SSH userInputs to t3:host_approvals and translates decisions back to onRespondUserInput", async () => {
  const store = createHostApprovalsStore();
  const keywardenSsh = {
    requestId: "req-kw-ssh-42",
    responseCapability: "live",
    questions: [
      {
        id: "keywarden_decision",
        header: "Keywarden T3 SSH approval v1",
        question: "Approve SSH to eu4 for journalctl inspection?",
        options: [
          {
            label: "Approve this exact SSH request",
            value: "Approve this exact SSH request",
            description: "One-time approval for eu4",
          },
          {
            label: "Refuse this exact SSH request",
            value: "Refuse this exact SSH request",
            description: "Reject SSH request",
          },
        ],
      },
    ],
  };

  const serialised = serialiseApprovalUserInput(keywardenSsh, {
    chatKey: "hq0:t-cluster",
    environmentId: "hq0",
    threadId: "t-cluster",
    canOperate: true,
    isResponding: false,
  });
  assert.ok(serialised);
  assert.equal(serialised.item.requestKind, "permission");
  assert.equal(serialised.item.title, "Keywarden T3 SSH approval v1");
  assert.equal(serialised.item.canRespond, true);
  assert.deepEqual(serialised.item.options, [
    { decision: "accept", label: "Approve this exact SSH request" },
    { decision: "decline", label: "Refuse this exact SSH request" },
  ]);

  const userInputCalls = [];
  const effects = [];
  const slots = [];
  let idx = 0;
  let eIdx = 0;
  const fakeReact = {
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) slots[i] = { current: init };
      return slots[i];
    },
    useEffect(fn, deps) {
      const i = eIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) effects[i] = { fn, deps, cleanup: prev?.cleanup, dirty: true };
    },
  };
  usePublishThreadApprovals(fakeReact, {
    chatKey: "hq0:t-cluster",
    environmentId: "hq0",
    threadId: "t-cluster",
    approvals: [],
    respondingRequestIds: [],
    userInputs: [keywardenSsh],
    userInputRespondingRequestIds: [],
    canOperate: true,
    onRespond: async () => ({ _tag: "Success" }),
    onRespondUserInput: async (reqId, answers) => {
      userInputCalls.push({ reqId, answers });
      return { _tag: "Success" };
    },
    store,
  });
  for (const e of effects) {
    if (e.dirty) {
      e.dirty = false;
      e.fn();
    }
  }

  const published = store.getApprovalsForChat("hq0:t-cluster");
  assert.equal(published.length, 1);
  assert.equal(published[0].requestId, "req-kw-ssh-42");
  assert.equal(published[0].requestKind, "permission");

  const res = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-cluster",
    targetChatKey: "hq0:t-cluster",
    requestId: "req-kw-ssh-42",
    decision: "accept",
  });
  assert.deepEqual(res, buildApprovalResultMessage({ requestId: "req-kw-ssh-42", ok: true }));
  assert.deepEqual(userInputCalls, [
    {
      reqId: "req-kw-ssh-42",
      answers: { keywarden_decision: "Approve this exact SSH request" },
    },
  ]);
});

test("mo-vb06ul R1: rejects ordinary questions, previews, message-mode, and unmappable extra options; preserves raw values and clean titles/descriptions", async () => {
  // R1-F2 false-positive regressions: none of these should be captured as host approvals.
  const falsePositives = [
    {
      requestId: "fp-1",
      responseCapability: "live",
      questions: [{
        id: "deploy_gate",
        header: "Deploy gate",
        question: "Should the deploy job need manual approval?",
        options: [{ label: "Yes, add a gate" }, { label: "No, deploy on green" }],
      }],
    },
    {
      requestId: "fp-2",
      responseCapability: "live",
      questions: [{
        id: "inbound",
        header: "Firewall",
        question: "Default inbound policy?",
        options: [{ label: "Allow all" }, { label: "Deny all" }],
      }],
    },
    {
      requestId: "fp-3",
      responseCapability: "live",
      questions: [{
        id: "design",
        header: "Design review",
        question: "Is this design right?",
        options: [{ label: "Approve" }, { label: "Reject" }, { label: "Approve with changes" }],
      }],
    },
    {
      requestId: "fp-4",
      responseCapability: "live",
      questions: [{
        id: "order",
        header: "Approval flow",
        question: "Which part first?",
        options: [
          { label: "Acceptance tests first" },
          { label: "Notification first" },
          { label: "Cancel button first" },
        ],
      }],
    },
    // R1-F3: option with preview must remain in the native drawer.
    {
      requestId: "fp-preview",
      responseCapability: "live",
      questions: [{
        id: "ssh",
        header: "Keywarden T3 SSH approval v1",
        question: "Approve SSH?",
        options: [
          { label: "Approve", preview: "ssh hq0 journalctl -u foo" },
          { label: "Refuse" },
        ],
      }],
    },
    // R1 minor: message-mode prompts are natively dismissible.
    {
      requestId: "fp-message",
      responseCapability: "message",
      questions: [{
        id: "ssh",
        header: "Keywarden T3 SSH approval v1",
        question: "Approve SSH?",
        options: [{ label: "Approve" }, { label: "Refuse" }],
      }],
    },
    // R1 minor: unmappable extra option ("Ask me later") stays in native drawer.
    {
      requestId: "fp-extra",
      responseCapability: "live",
      questions: [{
        id: "ssh",
        header: "Keywarden T3 SSH approval v1",
        question: "Approve SSH?",
        options: [
          { label: "Approve" },
          { label: "Refuse" },
          { label: "Ask me later" },
        ],
      }],
    },
  ];

  for (const candidate of falsePositives) {
    assert.equal(isApprovalUserInput(candidate), false, `Expected ${candidate.requestId} to stay in native drawer`);
    assert.equal(serialiseApprovalUserInput(candidate, { chatKey: "hq0:t-1" }), null);
  }

  // Concise two-option toolless prompt ("Allow 16G" / "Deny") still matches.
  const conciseRaise = {
    requestId: "ok-raise",
    responseCapability: "live",
    questions: [{
      id: "mem",
      header: "Question 1",
      question: "Allow 16G memory limit?",
      options: [
        { label: "Allow 16G", value: "  Allow 16G  ", description: "Allow 16G" },
        { label: "Deny", value: "Deny", description: "Keep current 8G cap" },
      ],
    }],
  };
  assert.equal(isApprovalUserInput(conciseRaise), true);
  const serialised = serialiseApprovalUserInput(conciseRaise, { chatKey: "hq0:t-1" });
  assert.ok(serialised);
  // Generic "Question 1" header falls back to "Permission approval".
  assert.equal(serialised.item.title, "Permission approval");
  // Repeated description equal to label is skipped; distinct description is kept.
  assert.equal(serialised.item.reason, "Deny: Keep current 8G cap");
  // Raw untrimmed opt.value is preserved verbatim.
  assert.equal(serialised.decisionToAnswerValue.accept, "  Allow 16G  ");
  assert.equal(serialised.decisionToAnswerValue.decline, "Deny");
});

test("mo-henhgu: captures Cloudwarden secret_request write/read/delete prompts into host approvals and suppresses inline Question card", () => {
  // Exact reproduction from AppSwitcher Orchestrator screenshot (mo-henhgu).
  const cloudwardenWrite = {
    requestId: "req-cw-write-1",
    responseCapability: "live",
    questions: [
      {
        id: "decision",
        header: "Question 1",
        question:
          "Session run-f4099e7347 asks to write 1 key(s) (APPSWITCHER_HOMEBREW_TAP_SSH_KEY_BASE64) in project appswitcher. Reason: Store newly generated ed25519 deploy key for DynacomSolutions/homebrew-tap release automation (mo-qdqvm4). Allow it once?",
        options: [
          {
            label:
              "Allow write appswitcher APPSWITCHER_HOMEBREW_TAP_SSH_KEY_BASE64 request 061f27886d06d6c250351a1d586163a4bb3c830f33fbad0cd7c3bd6394aa7ef7",
          },
          { label: "Deny" },
        ],
      },
    ],
  };

  assert.equal(isApprovalUserInput(cloudwardenWrite), true);
  assert.equal(filterVisibleUserInputs([cloudwardenWrite], true).length, 0);
  assert.equal(filterVisibleUserInputs([cloudwardenWrite], false).length, 1);

  const serialised = serialiseApprovalUserInput(cloudwardenWrite, {
    chatKey: "hq0:appswitcher-orch",
    environmentId: "hq0",
    threadId: "appswitcher-orch",
    threadTitle: "AppSwitcher Orchestrator",
    canOperate: true,
  });
  assert.ok(serialised);
  assert.equal(serialised.item.requestKind, "permission");
  assert.equal(serialised.item.title, "Permission approval");
  assert.equal(serialised.item.options.length, 2);
  assert.equal(serialised.item.options[0].decision, "accept");
  assert.equal(serialised.item.options[1].decision, "decline");
  assert.equal(
    serialised.decisionToAnswerValue.accept,
    "Allow write appswitcher APPSWITCHER_HOMEBREW_TAP_SSH_KEY_BASE64 request 061f27886d06d6c250351a1d586163a4bb3c830f33fbad0cd7c3bd6394aa7ef7",
  );
  assert.equal(serialised.decisionToAnswerValue.decline, "Deny");

  // Variant without "Session ... asks to" still matches via scoped action-grant request-<hex> option + Deny.
  const cloudwardenReadActionOnly = {
    requestId: "req-cw-read-2",
    responseCapability: "live",
    questions: [
      {
        id: "decision",
        header: "Question 1",
        question: "Grant access to MY_API_KEY in project demo?",
        options: [
          { label: "Allow read demo MY_API_KEY request abcdef1234" },
          { label: "Deny" },
        ],
      },
    ],
  };
  assert.equal(isApprovalUserInput(cloudwardenReadActionOnly), true);
  assert.equal(filterVisibleUserInputs([cloudwardenReadActionOnly], true).length, 0);

  // Cloudwarden delete prompt also matches cleanly.
  const cloudwardenDelete = {
    requestId: "req-cw-delete-3",
    responseCapability: "live",
    questions: [
      {
        id: "decision",
        header: "Question 1",
        question: "Session run-99aa88 asks to delete 1 key(s) (OLD_TOKEN) in project demo. Allow it once?",
        options: [
          { label: "Allow delete demo OLD_TOKEN request 9876543210abcdef" },
          { label: "Deny" },
        ],
      },
    ],
  };
  assert.equal(isApprovalUserInput(cloudwardenDelete), true);
  assert.equal(filterVisibleUserInputs([cloudwardenDelete], true).length, 0);

  // R1 M1: Ordinary questions with "asks to", "allow once", or unscoped "Allow read/write/Approve update"
  // options must NOT be misclassified as approvals.
  const nonApprovalQuestions = [
    {
      requestId: "fp-issue-asks-create",
      responseCapability: "live",
      questions: [{
        id: "q1",
        header: "Question 1",
        question: "The issue asks to create a new endpoint. Should I include tests?",
        options: [{ label: "Yes, include tests" }, { label: "No, endpoint only" }],
      }],
    },
    {
      requestId: "fp-ticket-asks-delete",
      responseCapability: "live",
      questions: [{
        id: "q1",
        header: "Question 1",
        question: "The ticket asks to delete the legacy table. How should I proceed?",
        options: [{ label: "Yes, drop it now" }, { label: "Allow a grace period" }, { label: "No, keep it" }],
      }],
    },
    {
      requestId: "fp-rate-limiter-allow-once",
      responseCapability: "live",
      questions: [{
        id: "q1",
        header: "Question 1",
        question: "Should the rate limiter allow once per minute or block?",
        options: [{ label: "Yes, once per minute" }, { label: "No, block" }],
      }],
    },
    {
      requestId: "fp-proxy-read-replicas",
      responseCapability: "live",
      questions: [{
        id: "q1",
        header: "Question 1",
        question: "How should the proxy treat replica traffic?",
        options: [{ label: "Allow read replicas" }, { label: "Deny" }],
      }],
    },
    {
      requestId: "fp-default-role-policy",
      responseCapability: "live",
      questions: [{
        id: "q1",
        header: "Question 1",
        question: "Default role policy?",
        options: [{ label: "Allow write for all members" }, { label: "Deny" }],
      }],
    },
    {
      requestId: "fp-rollout-design",
      responseCapability: "live",
      questions: [{
        id: "q1",
        header: "Question 1",
        question: "Is this rollout design right?",
        options: [{ label: "Approve update strategy" }, { label: "Reject" }],
      }],
    },
  ];
  for (const candidate of nonApprovalQuestions) {
    assert.equal(isApprovalUserInput(candidate), false, `Expected ${candidate.requestId} to stay in native drawer`);
    assert.equal(filterVisibleUserInputs([candidate], true).length, 1);
  }

  // R1 Minor 3: Guard against ReDoS on pathological whitespace-padded option labels.
  const redosCandidate = {
    requestId: "fp-redos-spaces",
    responseCapability: "live",
    questions: [{
      id: "q1",
      header: "Question 1",
      question: "Proceed?",
      options: [{ label: `allow 1${" ".repeat(100000)}x` }, { label: "Deny" }],
    }],
  };
  const t0 = performance.now();
  assert.equal(isApprovalUserInput(redosCandidate), false);
  assert.ok(performance.now() - t0 < 50, "isApprovalUserInput must complete in linear/bounded time");
});

test("mo-c7idxc: extractProjectionApprovals extracts pending approvals and bridged userInputs from thread projections", () => {
  const instant = { epochMilliseconds: Date.parse("2026-12-25T19:45:00.000Z") };
  const projection = {
    thread: { id: "t-worker", title: "Fix banner mark identity" },
    runtimeRequests: [
      {
        id: "req-cmd-1",
        kind: "command",
        status: "pending",
        createdAt: instant,
        responseCapability: { type: "live", supportsFeedback: true },
      },
      {
        id: "req-resolved",
        kind: "command",
        status: "resolved",
        createdAt: instant,
        responseCapability: { type: "live" },
      },
      {
        id: "req-internal",
        kind: "auth_refresh",
        status: "pending",
        createdAt: instant,
        responseCapability: { type: "live" },
      },
      {
        id: "req-kw-1",
        kind: "user_input",
        status: "pending",
        createdAt: "2026-12-25T19:46:00.000Z",
        responseCapability: { type: "live" },
      },
    ],
    turnItems: [
      {
        type: "approval_request",
        requestId: "req-cmd-1",
        prompt: "git push origin main",
        reason: "Push release tag",
      },
      {
        type: "user_input_request",
        requestId: "req-kw-1",
        questions: [
          {
            id: "ssh_approval",
            header: "Keywarden T3 SSH approval v1",
            question: "Approve SSH to eu4?",
            options: [
              { label: "Approve this exact SSH request" },
              { label: "Refuse this exact SSH request" },
            ],
          },
        ],
      },
    ],
  };

  const extracted = extractProjectionApprovals(projection);
  assert.equal(extracted.approvals.length, 1);
  assert.equal(extracted.approvals[0].requestId, "req-cmd-1");
  assert.equal(extracted.approvals[0].detail, "git push origin main");
  assert.equal(extracted.approvals[0].reason, "Push release tag");
  assert.equal(extracted.approvals[0].supportsFeedback, true);
  assert.equal(extracted.approvals[0].createdAt, "2026-12-25T19:45:00.000Z");

  assert.equal(extracted.userInputs.length, 1);
  assert.equal(extracted.userInputs[0].requestId, "req-kw-1");
  assert.equal(isApprovalUserInput(extracted.userInputs[0]), true);
});

test("mo-c7idxc: background thread approvals roll up into Inbox across environments and resolve via global RPC responders while preserving non-Inbox isolation", async () => {
  const store = createHostApprovalsStore();

  // Minimal reactive atom harness matching createTrialPendingAtom's interface.
  const values = new Map();
  const makeAtom = (init) => {
    const atom = typeof init === "function" ? { derive: init } : { value: init };
    if (!atom.derive) values.set(atom, init);
    return atom;
  };
  const get = (atom) => (atom.derive ? atom.derive(get) : values.get(atom));
  const registry = { set: (atom, v) => values.set(atom, v) };

  const projections = new Map([
    [
      "hq1:t-bg-cmd",
      {
        projection: {
          thread: { id: "t-bg-cmd", title: "Fix mo-c26ud9: copied banner mark identity" },
          runtimeRequests: [
            {
              id: "req-bg-cmd",
              kind: "command",
              status: "pending",
              createdAt: "2026-12-25T19:40:00.000Z",
              responseCapability: { type: "live", supportsFeedback: true },
            },
          ],
          turnItems: [
            {
              type: "approval_request",
              requestId: "req-bg-cmd",
              prompt: "npm run deploy",
              reason: "Deploy staging build",
            },
          ],
          messages: [],
          runs: [],
        },
      },
    ],
    [
      "hq0:t-bg-kw",
      {
        projection: {
          thread: { id: "t-bg-kw", title: "Inspect eu4 logs" },
          runtimeRequests: [
            {
              id: "req-bg-kw",
              kind: "user_input",
              status: "pending",
              createdAt: "2026-12-25T19:41:00.000Z",
              responseCapability: { type: "live" },
            },
          ],
          turnItems: [
            {
              type: "user_input_request",
              requestId: "req-bg-kw",
              questions: [
                {
                  id: "ssh_decision",
                  header: "Keywarden T3 SSH approval v1",
                  question: "Approve SSH to eu4?",
                  options: [
                    { label: "Approve this exact SSH request" },
                    { label: "Refuse this exact SSH request" },
                  ],
                },
              ],
            },
          ],
          messages: [],
          runs: [],
        },
      },
    ],
  ]);

  const shellsAtom = makeAtom([
    {
      id: "t-inbox",
      environmentId: "hq0",
      title: "Inbox",
      source: { archivedAt: null, pendingRuntimeRequest: null },
    },
    {
      id: "t-bg-cmd",
      environmentId: "hq1",
      title: "Fix mo-c26ud9: copied banner mark identity",
      source: {
        archivedAt: null,
        pendingRuntimeRequest: { id: "req-bg-cmd", kind: "command", createdAt: "2026-12-25T19:40:00.000Z" },
      },
    },
    {
      id: "t-bg-kw",
      environmentId: "hq0",
      title: "Inspect eu4 logs",
      source: {
        archivedAt: null,
        pendingRuntimeRequest: { id: "req-bg-kw", kind: "user_input", createdAt: "2026-12-25T19:41:00.000Z" },
      },
    },
    {
      id: "t-archived",
      environmentId: "hq0",
      title: "Archived thread",
      source: {
        archivedAt: "2026-12-25T18:00:00.000Z",
        pendingRuntimeRequest: { id: "req-archived", kind: "command", createdAt: "2026-12-25T18:00:00.000Z" },
      },
    },
  ]);
  const connectedIdsAtom = makeAtom(["hq0", "hq1"]);
  const knownIdsAtom = makeAtom(["hq0", "hq1"]);
  const detailAtom = (ref) => makeAtom(projections.get(`${ref.environmentId}:${ref.threadId}`) ?? null);

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    null,
    null,
    store,
  );
  get(pendingAtom);
  // Flush scheduled microtask that publishes global approvals into hostApprovalsStore.
  await Promise.resolve();

  // Register global RPC responders as ChatView does.
  const approvalRpcCalls = [];
  const userInputRpcCalls = [];
  let allowHq1 = true;
  const responderToken = Symbol("chat-view");
  store.registerGlobalResponders(responderToken, {
    respondToApproval: async (args) => {
      approvalRpcCalls.push(args);
      return { _tag: "Success" };
    },
    respondToUserInput: async (args) => {
      userInputRpcCalls.push(args);
      return { _tag: "Success" };
    },
    canOperateEnv: (envId) => (envId === "hq1" ? allowHq1 : true),
  });

  // Inbox gets both background approvals; normal thread/project scopes do NOT.
  const inboxList = store.getApprovalsForScope("hq0:t-inbox", "inbox");
  assert.equal(inboxList.length, 2);
  assert.deepEqual(
    inboxList.map((a) => a.requestId),
    ["req-bg-cmd", "req-bg-kw"],
  );
  assert.equal(store.getApprovalsForScope("hq0:t-other", "thread").length, 0);
  assert.equal(store.getApprovalsForScope("hq0:t-other", "project").length, 0);

  // Strict non-Inbox isolation: a normal thread frame cannot resolve a foreign approval.
  const isolatedDenied = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-other",
    owningScope: "thread",
    targetChatKey: "hq1:t-bg-cmd",
    requestId: "req-bg-cmd",
    decision: "accept",
  });
  assert.equal(isolatedDenied.ok, false);
  assert.equal(approvalRpcCalls.length, 0);

  // Target thread mismatch is rejected even in Inbox.
  const mismatch = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-inbox",
    owningScope: "inbox",
    targetChatKey: "hq0:wrong-thread",
    requestId: "req-bg-cmd",
    decision: "accept",
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /mismatch/i);

  // When canOperateEnv returns false for hq1, canRespond flips false and submit fails closed.
  allowHq1 = false;
  assert.equal(
    store.getApprovalsForScope("hq0:t-inbox", "inbox").find((a) => a.requestId === "req-bg-cmd").canRespond,
    false,
  );
  const noPerm = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-inbox",
    owningScope: "inbox",
    targetChatKey: "hq1:t-bg-cmd",
    requestId: "req-bg-cmd",
    decision: "accept",
  });
  assert.equal(noPerm.ok, false);
  allowHq1 = true;

  // Inbox resolves the unmounted hq1 command approval via global respondToApproval RPC.
  const cmdResult = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-inbox",
    owningScope: "inbox",
    targetChatKey: "hq1:t-bg-cmd",
    requestId: "req-bg-cmd",
    decision: "acceptForSession",
  });
  assert.equal(cmdResult.ok, true);
  assert.deepEqual(approvalRpcCalls, [
    {
      environmentId: "hq1",
      input: {
        threadId: "t-bg-cmd",
        requestId: "req-bg-cmd",
        decision: "acceptForSession",
      },
    },
  ]);

  // Inbox resolves the unmounted hq0 Keywarden SSH bridged userInput via global respondToUserInput RPC.
  const kwResult = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-inbox",
    owningScope: "inbox",
    targetChatKey: "hq0:t-bg-kw",
    requestId: "req-bg-kw",
    decision: "accept",
  });
  assert.equal(kwResult.ok, true);
  assert.deepEqual(userInputRpcCalls, [
    {
      environmentId: "hq0",
      input: {
        threadId: "t-bg-kw",
        requestId: "req-bg-kw",
        answers: { ssh_decision: "Approve this exact SSH request" },
      },
    },
  ]);

  // Deduplication: if a mounted thread also publishes a pending global request,
  // Inbox shows it once and prefers the mounted thread's live responder.
  store.publishGlobalApprovals([
    {
      item: serialiseHostApproval(
        { requestId: "req-bg-mounted", requestKind: "command", detail: "npm run build", responseCapability: "live" },
        { chatKey: "hq1:t-bg-cmd", environmentId: "hq1", threadId: "t-bg-cmd", source: "global", canOperate: true },
      ),
      bridged: null,
    },
  ]);
  const liveCalls = [];
  store.publishThreadApprovals(
    "hq1:t-bg-cmd",
    [
      serialiseHostApproval(
        { requestId: "req-bg-mounted", requestKind: "command", detail: "npm run build", responseCapability: "live" },
        { chatKey: "hq1:t-bg-cmd", environmentId: "hq1", threadId: "t-bg-cmd", source: "thread", canOperate: true },
      ),
    ],
    async (reqId, dec) => {
      liveCalls.push({ reqId, dec });
      return { _tag: "Success" };
    },
  );
  const deduped = store.getApprovalsForScope("hq0:t-inbox", "inbox");
  assert.equal(deduped.filter((a) => a.requestId === "req-bg-mounted").length, 1);
  assert.equal(deduped.find((a) => a.requestId === "req-bg-mounted").source, "thread");
  const liveResult = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-inbox",
    owningScope: "inbox",
    targetChatKey: "hq1:t-bg-cmd",
    requestId: "req-bg-mounted",
    decision: "accept",
  });
  assert.equal(liveResult.ok, true);
  assert.deepEqual(liveCalls, [{ reqId: "req-bg-mounted", dec: "accept" }]);

  store.unregisterGlobalResponders(responderToken);
});

test("mo-c7idxc R1: TrialGlobalEnvPermissionBridge pushes updated canRespond to Inbox on false-to-true transition, blocks duplicate submit until removed, requires targetChatKey, and skips message-mode userInputs", async () => {
  const store = createHostApprovalsStore();
  let envAllowed = false;
  const pushedSnapshots = [];
  const unsub = store.subscribeApprovals(() => {
    pushedSnapshots.push(store.getApprovalsForScope("hq0:t-inbox", "inbox"));
  });

  const rpcCalls = [];
  store.registerGlobalResponders(Symbol("responders"), {
    respondToApproval: async (args) => {
      rpcCalls.push(args);
      return { _tag: "Success" };
    },
    canOperateEnv: () => envAllowed,
  });

  store.publishGlobalApprovals([
    {
      item: serialiseHostApproval(
        { requestId: "req-perm-1", requestKind: "command", detail: "kubectl rollout status", responseCapability: "live" },
        { chatKey: "hq1:t-deploy", environmentId: "hq1", threadId: "t-deploy", source: "global", canOperate: true },
      ),
      bridged: null,
    },
  ]);

  const createHookEnv = () => {
    const slots = [];
    const effects = [];
    let idx = 0;
    let eIdx = 0;
    const React = {
      useRef(init) {
        const i = idx++;
        if (!(i in slots)) slots[i] = { current: init };
        return slots[i];
      },
      useCallback(fn) { return fn; },
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      useEffect(fn, deps) {
        const i = eIdx++;
        const prev = effects[i];
        const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        if (changed) effects[i] = { fn, deps, cleanup: prev?.cleanup, dirty: true };
      },
    };
    return {
      React,
      reset() { idx = 0; eIdx = 0; },
      flush() {
        for (const e of effects) {
          if (e.dirty) {
            e.cleanup?.();
            e.dirty = false;
            const c = e.fn();
            e.cleanup = typeof c === "function" ? c : null;
          }
        }
      },
    };
  };

  const bridgeEnv = createHookEnv();
  const watcherEnv = createHookEnv();
  const jsx = (type, props, key) => ({ type, props, key });

  const renderBridge = () => {
    bridgeEnv.reset();
    const watchers = TrialGlobalEnvPermissionBridge({
      React: bridgeEnv.React,
      jsx,
      useCanOperate: () => envAllowed,
      store,
    });
    bridgeEnv.flush();
    for (const node of watchers ?? []) {
      watcherEnv.reset();
      node.type({ ...node.props, React: watcherEnv.React });
      watcherEnv.flush();
    }
  };

  // Initial mount while session permission is false -> pushed snapshot has canRespond: false.
  renderBridge();
  assert.equal(pushedSnapshots[pushedSnapshots.length - 1][0].canRespond, false);

  // Permission loads (false -> true) WITHOUT republishing global entries ->
  // store MUST notify subscribers and push canRespond: true.
  const countBefore = pushedSnapshots.length;
  envAllowed = true;
  renderBridge();
  assert.ok(pushedSnapshots.length > countBefore, "Expected permission flip to push a fresh Inbox snapshot");
  assert.equal(pushedSnapshots[pushedSnapshots.length - 1][0].canRespond, true);

  // Missing targetChatKey is rejected for cross-thread Inbox decisions.
  const missingTarget = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-inbox",
    owningScope: "inbox",
    requestId: "req-perm-1",
    decision: "accept",
  });
  assert.equal(missingTarget.ok, false);
  assert.match(missingTarget.error, /target chatKey/i);

  // First decision succeeds; second decision before projection removes req-perm-1 is blocked.
  const first = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-inbox",
    owningScope: "inbox",
    targetChatKey: "hq1:t-deploy",
    requestId: "req-perm-1",
    decision: "accept",
  });
  assert.equal(first.ok, true);
  assert.equal(store.getApprovalsForScope("hq0:t-inbox", "inbox")[0].isResponding, true);

  const second = await store.submitApprovalDecision({
    owningChatKey: "hq0:t-inbox",
    owningScope: "inbox",
    targetChatKey: "hq1:t-deploy",
    requestId: "req-perm-1",
    decision: "decline",
  });
  assert.equal(second.ok, false);
  assert.equal(rpcCalls.length, 1);

  // Once projection clears req-perm-1, resolvedRequests is pruned cleanly.
  store.publishGlobalApprovals([]);
  assert.equal(store.getApprovalsForScope("hq0:t-inbox", "inbox").length, 0);

  // Message-mode userInput prompts with live capability stay in native drawer.
  assert.equal(
    isApprovalUserInput({
      requestId: "req-msg-mode",
      responseCapability: "live",
      responseMode: "message",
      questions: [{
        id: "ssh",
        header: "Keywarden T3 SSH approval v1",
        question: "Approve SSH?",
        options: [{ label: "Approve" }, { label: "Refuse" }],
      }],
    }),
    false,
  );

  unsub();
});

test("mo-c7idxc: handleEmbedWidgetMessage forwards inbox scope for cross-thread approval decisions", async () => {
  const store = createHostApprovalsStore();
  const calls = [];
  store.publishGlobalApprovals([
    {
      item: serialiseHostApproval(
        { requestId: "req-inbox-1", requestKind: "command", detail: "kubectl apply", responseCapability: "live" },
        {
          chatKey: "hq1:t-cluster",
          environmentId: "hq1",
          threadId: "t-cluster",
          threadTitle: "Cluster deploy",
          source: "global",
          canOperate: true,
        },
      ),
      bridged: null,
    },
  ]);
  store.registerGlobalResponders(Symbol("test"), {
    respondToApproval: async (args) => {
      calls.push(args);
      return { _tag: "Success" };
    },
  });

  const posted = [];
  const iframeWin = { postMessage(msg, origin) { posted.push({ msg, origin }); } };

  const handled = handleEmbedWidgetMessage(
    {
      source: iframeWin,
      origin: "https://momento.example.test",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:approval_decision",
        requestId: "req-inbox-1",
        chatKey: "hq1:t-cluster",
        decision: "accept",
      },
    },
    {
      iframeWindow: iframeWin,
      widgetOrigin: "https://momento.example.test",
      widgetId: "momento-questions",
      chatKey: "hq0:t-inbox",
      scope: "inbox",
      allowHostApprovals: true,
      hostApprovalsStore: store,
    },
  );
  assert.equal(handled, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].environmentId, "hq1");
  assert.equal(calls[0].input.threadId, "t-cluster");
  assert.equal(posted.length, 1);
  assert.equal(posted[0].msg.type, "t3:approval_result");
  assert.equal(posted[0].msg.ok, true);
});
