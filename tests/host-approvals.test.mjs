import test from "node:test";
import assert from "node:assert/strict";

import {
  WIDGET_PROTOCOL,
  buildApprovalResultMessage,
  buildHostApprovalsMessage,
  createHostApprovalsStore,
  isHostApprovalsReadyMessage,
  serialiseHostApproval,
} from "../src/host-approvals.mjs";
import {
  ComposerWidgetSlot,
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
    reason: "Clean build artifacts",
    appName: "bash",
    responseCapability: "live",
    canRespond: true,
    isResponding: false,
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
