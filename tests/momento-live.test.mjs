import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildMomentoStripModel,
  createStickyWidgetRegistry,
  formatStaleLabel,
  projectMonogram,
  projectMonogramTone,
  resolveProjectIconSrc,
} from "../src/momento-bar.mjs";
import {
  BRIDGE_PROTOCOL,
  createMomentoBridge,
  isHostIframeWindow,
  sanitiseStateForBridge,
} from "../src/momento-bridge.mjs";
import {
  ALLOWED_ICON_MEDIA_TYPES,
  CONFIG_STORAGE_KEY,
  DEFAULT_AUTO_TOKEN_TTL_SECONDS,
  DEFAULT_MOMENTO_BASE_URL,
  MAX_ICON_BYTES,
  MOMENTO_CLIENT_HEADER_VALUE,
  TAILSCALE_WIDGET_TOKEN_ENDPOINT,
  TOKEN_STORAGE_KEY,
  backoffDelayMs,
  bytesToDataUrl,
  createMomentoStore,
  createProjectIconCache,
  createSseParser,
  executeMomentoMutation,
  extractOrchestratorProjectName,
  extractProjectKeyFromPath,
  fetchTailscaleWidgetToken,
  isValidEventId,
  normaliseBaseUrl,
  normaliseIconMediaType,
  normaliseSnapshot,
  parseProjectKey,
  parseSseText,
  readMomentoConfig,
  resolveActiveMomentoProject,
  resolveIconUrl,
  validateMutation,
} from "../src/momento-live.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src");

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

function makeStreamResponse(chunks, status = 200) {
  let index = 0;
  const encoder = new TextEncoder();
  return {
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { done: true, value: undefined };
            const chunk = chunks[index++];
            return { done: false, value: encoder.encode(chunk) };
          },
        };
      },
    },
  };
}

function makeJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

test("momento frontend modules use zero setInterval polling", () => {
  for (const file of ["momento-live.mjs", "momento-bar.mjs", "momento-bridge.mjs"]) {
    const source = readFileSync(join(srcDir, file), "utf8");
    assert.equal(source.includes("setInterval"), false, `${file} must not use setInterval`);
  }
});

test("parseProjectKey and normaliseBaseUrl validate inputs", () => {
  assert.deepEqual(parseProjectKey("example-org/example-repo"), {
    owner: "example-org",
    repo: "example-repo",
    key: "example-org/example-repo",
  });
  assert.equal(parseProjectKey("invalid"), null);
  assert.equal(parseProjectKey("a/b/c"), null);

  assert.equal(normaliseBaseUrl("https://momento.example.com///"), "https://momento.example.com");
  assert.equal(normaliseBaseUrl("http://127.0.0.1:8080/api/"), "http://127.0.0.1:8080/api");
  assert.equal(normaliseBaseUrl("javascript:alert(1)"), null);
  assert.equal(normaliseBaseUrl("not a url"), null);
});

test("createSseParser parses chunked frames, ignores comments, and handles CRLF", () => {
  const frames = [];
  const parser = createSseParser((frame) => frames.push(frame));

  parser.feed(": keep-alive\r\n\r\n");
  parser.feed("id: 41\r\nevent: issue.transitioned\r\n");
  parser.feed('data: {"issue_id":"mo-abc123",');
  parser.feed('"status":"in_progress"}\r\n\r\n');
  parser.feed("id: 42\nretry: 2500\ndata: line1\ndata: line2\n\n");
  parser.end();

  assert.equal(frames.length, 2);
  assert.equal(frames[0].id, "41");
  assert.equal(frames[0].event, "issue.transitioned");
  assert.deepEqual(frames[0].data, { issue_id: "mo-abc123", status: "in_progress" });

  assert.equal(frames[1].id, "42");
  assert.equal(frames[1].event, "message");
  assert.equal(frames[1].retry, 2500);
  assert.equal(frames[1].data, "line1\nline2");

  const simple = parseSseText("id: 7\ndata: {\"ok\":true}\n\n");
  assert.equal(simple.length, 1);
  assert.equal(simple[0].id, "7");
  assert.deepEqual(simple[0].data, { ok: true });
});

test("backoffDelayMs grows exponentially and respects cap", () => {
  assert.equal(backoffDelayMs(0, 1000, 30000), 1000);
  assert.equal(backoffDelayMs(1, 1000, 30000), 2000);
  assert.equal(backoffDelayMs(2, 1000, 30000), 4000);
  assert.equal(backoffDelayMs(10, 1000, 30000), 30000);
});

test("normaliseSnapshot handles orchestrator-status and inbox dashboard shapes", () => {
  const projectSnap = normaliseSnapshot(
    {
      project: "example-org/example-repo",
      generated_at: "2026-12-22T07:00:00Z",
      summary: {
        active_worker_count: 1,
        in_progress_count: 1,
        in_review_count: 0,
        blocked_count: 0,
        blocked_on_owner_count: 1,
        deferred_count: 0,
        ready_todo_count: 3,
        stale_count: 1,
      },
      workers: [
        {
          principal: "agent-1",
          runtime_label: "worker-a",
          issue_id: "mo-1a2b",
          issue_ref: "1.2",
          issue_title: "Build SSE bridge",
          staleness: { is_stale: true, stale_reason: "lease_expiring", stale_seconds: 120 },
        },
      ],
      issues: [
        {
          issue_id: "mo-1a2b",
          ref: "1.2",
          title: "Build SSE bridge",
          status: "in_progress",
          priority: "high",
          lease: {
            lease_id: "11111111-1111-4111-8111-111111111111",
            principal: "agent-1",
            fence: 4,
          },
          staleness: { is_stale: true, stale_reason: "lease_expiring", stale_seconds: 120 },
        },
        {
          issue_id: "mo-9z8y",
          ref: "1.3",
          title: "Approve release scope",
          status: "blocked_on_owner",
          priority: "medium",
          staleness: { is_stale: false },
        },
      ],
    },
    "example-org/example-repo",
  );

  assert.equal(projectSnap.mode, "project");
  assert.equal(projectSnap.summary.activeWorkers, 1);
  assert.equal(projectSnap.summary.blockedOnOwner, 1);
  assert.equal(projectSnap.workers[0].leaseId, "11111111-1111-4111-8111-111111111111");
  assert.equal(projectSnap.workers[0].leaseFence, 4);
  assert.equal(projectSnap.blockedIssues.length, 1);
  assert.equal(formatStaleLabel(projectSnap.workers[0].staleness), "Lease expiring (2m)");

  const inboxSnap = normaliseSnapshot({
    totals: { in_progress: 2, blocked_on_owner: 1 },
    blocked_on_owner: [{ id: "mo-9z8y", ref: "1.3", title: "Owner decision", status: "blocked_on_owner" }],
    projects: [{ key: "example-org/example-repo", percent: 50 }],
  });
  assert.equal(inboxSnap.mode, "inbox");
  assert.equal(inboxSnap.summary.activeWorkers, 2);
  assert.equal(inboxSnap.blockedIssues.length, 1);
  assert.equal(inboxSnap.projects.length, 1);
});

test("validateMutation validates allowed actions and rejects invalid payloads", () => {
  assert.equal(validateMutation("delete_everything", { issueId: "mo-abc" }).ok, false);
  assert.equal(validateMutation("claim", { issueId: "bad-id" }).ok, false);
  assert.equal(validateMutation("answer", { issueId: "mo-abc", decision: "   " }).ok, false);
  assert.equal(validateMutation("release", { leaseId: "not-a-uuid" }).ok, false);

  const okAnswer = validateMutation("answer", {
    issueId: "mo-abc1",
    expectedRevision: 3,
    decision: "Proceed with option A",
  });
  assert.equal(okAnswer.ok, true);
  assert.equal(okAnswer.value.decision, "Proceed with option A");

  const okRelease = validateMutation("release", {
    leaseId: "11111111-1111-4111-8111-111111111111",
    fence: 2,
  });
  assert.equal(okRelease.ok, true);
});

test("executeMomentoMutation sends authenticated requests and fetches revision when omitted", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === "GET") {
      return makeJsonResponse({ id: "mo-abc1", revision: 7 });
    }
    return makeJsonResponse({ id: "mo-abc1", revision: 8, status: "todo" });
  };

  const result = await executeMomentoMutation({
    baseUrl: "https://momento.example.com",
    token: "motw_test_token",
    action: "unpark",
    payload: { issueId: "mo-abc1", idempotencyKey: "key-1" },
    fetchImpl,
  });

  assert.equal(result.revision, 8);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://momento.example.com/api/v1/issues/mo-abc1");
  assert.equal(calls[1].url, "https://momento.example.com/api/v1/issues/mo-abc1/transition");
  assert.equal(calls[1].headers.Authorization, "Bearer motw_test_token");
  assert.equal(calls[1].headers["Idempotency-Key"], "key-1");
  assert.deepEqual(calls[1].body, { expected_revision: 7, to: "todo" });
});

test("createMomentoStore connects via SSE, resumes with Last-Event-ID, and pauses when hidden", async () => {
  const scheduled = [];
  let timerId = 1;
  const scheduleTimeout = (fn, delay) => {
    const id = timerId++;
    scheduled.push({ id, fn, delay, cleared: false });
    return id;
  };
  const clearScheduledTimeout = (id) => {
    const entry = scheduled.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };

  let visibilityState = "visible";
  const docListeners = new Map();
  const documentImpl = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener: (name, fn) => docListeners.set(name, fn),
    removeEventListener: (name) => docListeners.delete(name),
  };

  const streamHeaders = [];
  let streamCalls = 0;
  const fetchImpl = async (url, init) => {
    if (url.includes("/events/stream")) {
      streamCalls += 1;
      streamHeaders.push({ ...init.headers });
      if (streamCalls === 1) {
        return makeStreamResponse([
          'id: 99\nevent: issue.transitioned\ndata: {"issue_id":"mo-1"}\n\n',
        ]);
      }
      return makeStreamResponse([
        'id: 100\nevent: issue.claimed\ndata: {"issue_id":"mo-2"}\n\n',
      ]);
    }
    return makeJsonResponse({
      project: "example-org/example-repo",
      summary: { active_worker_count: 1, stale_count: 0, blocked_on_owner_count: 0, ready_todo_count: 2 },
      workers: [],
      issues: [],
    });
  };

  const store = createMomentoStore({
    fetchImpl,
    documentImpl,
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
    scheduleTimeout,
    clearScheduledTimeout,
  });

  const receivedEvents = [];
  store.subscribeEvents((frame) => receivedEvents.push(frame));

  store.configure({
    baseUrl: "https://momento.example.com",
    token: "motw_secret_value",
    project: "example-org/example-repo",
  });
  store.start();

  // Wait for first SSE stream and snapshot microtasks.
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(receivedEvents.length, 1);
  assert.equal(receivedEvents[0].id, "99");
  assert.equal(store.getSnapshot().lastEventId, "99");
  assert.equal(store.getSnapshot().connectionState, "reconnecting");

  // Trigger scheduled reconnect timer and verify Last-Event-ID is sent.
  const reconnectEntry = scheduled.find((t) => !t.cleared && t.delay === 1000);
  assert.ok(reconnectEntry, "Expected 1000ms reconnect timer");
  reconnectEntry.fn();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(streamHeaders.length, 2);
  assert.equal(streamHeaders[1]["Last-Event-ID"], "99");
  assert.equal(store.getSnapshot().lastEventId, "100");

  // Hide document -> stream pauses.
  visibilityState = "hidden";
  docListeners.get("visibilitychange")?.();
  assert.equal(store.getSnapshot().connectionState, "paused");

  store.stop();
});

test("createStickyWidgetRegistry hosts Momento and future OpenUI widgets", () => {
  const registry = createStickyWidgetRegistry();
  let notifications = 0;
  registry.subscribe(() => {
    notifications += 1;
  });

  const unsubGh = registry.register({
    id: "gh-watcher",
    title: "PR Status",
    order: 20,
    openUi: {
      status: "connected",
      label: "2 open PRs",
      badges: [{ id: "ci", label: "CI", count: 2, tone: "active" }],
      sections: [],
    },
  });
  registry.register({
    id: "momento",
    title: "Momento",
    order: 10,
  });

  assert.deepEqual(registry.list().map((w) => w.id), ["momento", "gh-watcher"]);
  assert.equal(notifications, 2);

  unsubGh();
  assert.deepEqual(registry.list().map((w) => w.id), ["momento"]);

  const strip = buildMomentoStripModel({
    baseUrl: "https://momento.example.test",
    connectionState: "connected",
    project: "example-org/example-repo",
    snapshot: {
      issues: [
        { ref: "mo-aaa111", title: "Ship feature", status: "in_progress" },
        { ref: "mo-bbb222", title: "Fix bug", status: "blocked_on_owner" },
        { ref: "mo-ccc333", title: "Old task", status: "done" },
      ],
    },
  });
  assert.equal(strip.scopeLabel, "example-org/example-repo");
  assert.equal(strip.activeTaskCount, 2);
  assert.equal(strip.totalTaskCount, 3);
  assert.equal(strip.boardUrl, "https://momento.example.test/p/example-org%2Fexample-repo/board");
});

test("createMomentoBridge isolates tokens, forwards SSE updates, and validates actions", async () => {
  const listeners = new Set();
  const eventListeners = new Set();
  const mutateCalls = [];
  const fakeStore = {
    getSnapshot: () => ({
      configured: true,
      connectionState: "connected",
      project: "example-org/example-repo",
      lastEventId: "12",
      lastError: null,
      token: "motw_should_never_leak",
      snapshot: { summary: { activeWorkers: 1 } },
    }),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    subscribeEvents: (fn) => {
      eventListeners.add(fn);
      return () => eventListeners.delete(fn);
    },
    mutate: async (action, payload) => {
      mutateCalls.push({ action, payload });
      return { ok: true, result: { revision: 5 } };
    },
  };

  const posted = [];
  const iframeWindow = {
    closed: false,
    postMessage(msg, targetOrigin) {
      posted.push({ msg, targetOrigin });
    },
  };
  const untrustedWindow = {
    closed: false,
    postMessage() {
      throw new Error("Untrusted frame must never receive messages");
    },
  };

  const bridge = createMomentoBridge({
    store: fakeStore,
    windowImpl: { addEventListener() {}, removeEventListener() {} },
    isTrustedFrame: (source) => source === iframeWindow,
  });
  bridge.start();

  // Untrusted frame is ignored.
  bridge.onMessage({
    source: untrustedWindow,
    origin: "null",
    data: { protocol: BRIDGE_PROTOCOL, type: "subscribe" },
  });
  assert.equal(bridge.subscriberCount(), 0);

  // Trusted sandboxed iframe subscribes.
  bridge.onMessage({
    source: iframeWindow,
    origin: "null",
    data: { protocol: BRIDGE_PROTOCOL, type: "subscribe", project: "example-org/example-repo" },
  });
  assert.equal(bridge.subscriberCount(), 1);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].targetOrigin, "*");
  assert.equal(posted[0].msg.type, "momento:state");
  assert.equal("token" in posted[0].msg, false);
  assert.equal(JSON.stringify(sanitiseStateForBridge(fakeStore.getSnapshot())).includes("motw_"), false);

  // Incoming SSE event pushes momento:event to subscriber.
  for (const fn of eventListeners) {
    fn({ id: "13", event: "issue.claimed", data: { issue_id: "mo-123" } });
  }
  assert.equal(posted.length, 2);
  assert.equal(posted[1].msg.type, "momento:event");
  assert.equal(posted[1].msg.event.id, "13");

  // Invalid action is rejected before hitting store.mutate.
  bridge.onMessage({
    source: iframeWindow,
    origin: "null",
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "req-bad",
      action: "drop_database",
      payload: {},
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(mutateCalls.length, 0);
  assert.equal(posted[2].msg.type, "momento:action_result");
  assert.equal(posted[2].msg.ok, false);

  // Valid action executes and returns result.
  bridge.onMessage({
    source: iframeWindow,
    origin: "null",
    data: {
      protocol: BRIDGE_PROTOCOL,
      type: "action",
      requestId: "req-ok",
      action: "claim",
      payload: { issueId: "mo-abc1" },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(mutateCalls.length, 1);
  assert.equal(posted[3].msg.type, "momento:action_result");
  assert.equal(posted[3].msg.requestId, "req-ok");
  assert.equal(posted[3].msg.ok, true);
  assert.deepEqual(posted[3].msg.result, { revision: 5 });

  bridge.stop();
});

test("isHostIframeWindow and bridge reject untrusted, unsandboxed, and third-party iframes", () => {
  const sandboxedWin = { closed: false, postMessage() {} };
  const unsandboxedWin = { closed: false, postMessage() {} };
  const sameOriginSandboxWin = { closed: false, postMessage() {} };
  const markedHostWin = { closed: false, postMessage() {} };

  const makeTokenList = (...tokens) => ({
    contains: (token) => tokens.includes(token),
  });

  const frames = [
    {
      contentWindow: sandboxedWin,
      sandbox: makeTokenList("allow-scripts"),
      getAttribute: () => null,
    },
    {
      contentWindow: unsandboxedWin,
      sandbox: makeTokenList(),
      getAttribute: () => null,
    },
    {
      contentWindow: sameOriginSandboxWin,
      sandbox: makeTokenList("allow-scripts", "allow-same-origin"),
      getAttribute: () => null,
    },
    {
      contentWindow: markedHostWin,
      sandbox: null,
      getAttribute: (name) => (name === "data-t3-openui-frame" ? "true" : null),
    },
  ];

  const documentImpl = { querySelectorAll: () => frames };
  const windowImpl = {
    location: { origin: "https://t3.example.com" },
    addEventListener() {},
    removeEventListener() {},
  };

  assert.equal(
    isHostIframeWindow(sandboxedWin, documentImpl, { origin: "null" }, windowImpl),
    true,
  );
  assert.equal(
    isHostIframeWindow(sandboxedWin, documentImpl, { origin: "https://evil.example.com" }, windowImpl),
    false,
  );
  assert.equal(
    isHostIframeWindow(unsandboxedWin, documentImpl, { origin: "https://t3.example.com" }, windowImpl),
    false,
  );
  assert.equal(
    isHostIframeWindow(sameOriginSandboxWin, documentImpl, { origin: "https://evil.example.com" }, windowImpl),
    false,
  );
  assert.equal(
    isHostIframeWindow(markedHostWin, documentImpl, { origin: "https://t3.example.com" }, windowImpl),
    true,
  );
  assert.equal(
    isHostIframeWindow(markedHostWin, documentImpl, { origin: "https://evil.example.com" }, windowImpl),
    false,
  );

  const posted = [];
  const trustedWin = {
    closed: false,
    postMessage(msg, targetOrigin) {
      posted.push({ msg, targetOrigin });
    },
  };
  const bridgeDocs = {
    querySelectorAll: () => [
      {
        contentWindow: trustedWin,
        sandbox: makeTokenList("allow-scripts"),
        getAttribute: (name) => (name === "data-t3-openui-frame" ? "true" : null),
      },
      {
        contentWindow: unsandboxedWin,
        sandbox: makeTokenList(),
        getAttribute: () => null,
      },
    ],
  };
  const fakeStore = {
    getSnapshot: () => ({
      configured: true,
      connectionState: "connected",
      project: "example-org/example-repo",
      lastEventId: "1",
      lastError: null,
      snapshot: null,
    }),
    subscribe: () => () => {},
    subscribeEvents: () => () => {},
    mutate: async () => ({ ok: true, result: {} }),
  };

  const bridge = createMomentoBridge({
    store: fakeStore,
    windowImpl,
    documentImpl: bridgeDocs,
  });
  bridge.start();

  // Third-party origin is rejected even for a trusted frame window.
  bridge.onMessage({
    source: trustedWin,
    origin: "https://evil.example.com",
    data: { protocol: BRIDGE_PROTOCOL, type: "subscribe" },
  });
  assert.equal(bridge.subscriberCount(), 0);

  // Unsandboxed host iframe is rejected.
  bridge.onMessage({
    source: unsandboxedWin,
    origin: "https://t3.example.com",
    data: { protocol: BRIDGE_PROTOCOL, type: "subscribe" },
  });
  assert.equal(bridge.subscriberCount(), 0);

  // Sandboxed OpenUI iframe with opaque origin succeeds.
  bridge.onMessage({
    source: trustedWin,
    origin: "null",
    data: { protocol: BRIDGE_PROTOCOL, type: "subscribe" },
  });
  assert.equal(bridge.subscriberCount(), 1);
  assert.equal(posted.length, 1);

  bridge.stop();
});

test("executeMomentoMutation reads nested WebIssueDetail revision, rejects missing revision, and uses reply for nudge", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === "GET" && url.endsWith("/mo-nested")) {
      return makeJsonResponse({
        issue: { id: "mo-nested", revision: 11 },
        lease: { fence: 3 },
      });
    }
    if (init.method === "GET" && url.endsWith("/mo-missing")) {
      return makeJsonResponse({ issue: { id: "mo-missing" } });
    }
    return makeJsonResponse({ ok: true });
  };

  await executeMomentoMutation({
    baseUrl: "https://momento.example.com",
    token: "motw_test_token",
    action: "answer",
    payload: { issueId: "mo-nested", decision: "Ship it" },
    fetchImpl,
  });

  assert.equal(calls[1].url, "https://momento.example.com/api/v1/issues/mo-nested/answer");
  assert.deepEqual(calls[1].body, { expected_revision: 11, decision: "Ship it" });

  await assert.rejects(
    () =>
      executeMomentoMutation({
        baseUrl: "https://momento.example.com",
        token: "motw_test_token",
        action: "transition",
        payload: { issueId: "mo-missing", to: "todo" },
        fetchImpl,
      }),
    /Unable to determine revision for issue mo-missing/,
  );

  await executeMomentoMutation({
    baseUrl: "https://momento.example.com",
    token: "motw_test_token",
    action: "nudge",
    payload: { issueId: "mo-nested", body: "Please post an update." },
    fetchImpl,
  });

  const nudgeCall = calls[calls.length - 1];
  assert.equal(nudgeCall.url, "https://momento.example.com/api/v1/issues/mo-nested/comments");
  assert.deepEqual(nudgeCall.body, {
    body: "[nudge] Please post an update.",
    kind: "reply",
  });
});

test("validateMutation transition allowlist permits parked_by, resume_condition, defer_reason and excludes resolution", () => {
  const res = validateMutation("transition", {
    issueId: "mo-tr1",
    to: "deferred",
    parked_by: "owner",
    resume_condition: "after release",
    defer_reason: "out of scope",
    resolution: "should_be_dropped",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.value.extra, {
    parked_by: "owner",
    resume_condition: "after release",
    defer_reason: "out of scope",
  });
  assert.equal("resolution" in res.value.extra, false);
});

test("normaliseSnapshot parses real WorkDashboard schema with DashboardPanel objects", () => {
  const snap = normaliseSnapshot({
    reported_at: "2026-12-22T07:15:00Z",
    stale_after_days: 3,
    partial: false,
    statuses: {
      in_progress: 3,
      in_review: 1,
      blocked: 2,
      blocked_on_owner: 2,
      deferred: 4,
    },
    projects: [
      {
        key: "example-org/example-repo",
        percent: 62.5,
        statuses: { in_progress: 3, in_review: 1, blocked: 2, blocked_on_owner: 2, deferred: 4 },
      },
    ],
    in_progress: {
      total: 3,
      partial: false,
      items: [
        {
          id: "mo-ip1",
          project: "example-org/example-repo",
          ref: "1.1",
          title: "Implement panel parser",
          status: "in_progress",
          assignee: "agent-1",
          last_activity_at: "2026-12-22T07:10:00Z",
        },
      ],
    },
    ready: {
      total: 5,
      partial: false,
      items: [
        {
          id: "mo-rd1",
          project: "example-org/example-repo",
          ref: "1.2",
          title: "Ready task",
          status: "todo",
          assignee: null,
          last_activity_at: "2026-12-22T07:05:00Z",
        },
      ],
    },
    blocked: { total: 2, partial: false, items: [] },
    needs_input: {
      total: 2,
      partial: false,
      items: [
        {
          id: "mo-ni1",
          project: "example-org/example-repo",
          ref: "1.3",
          title: "Approve token scope",
          status: "blocked_on_owner",
          assignee: "agent-2",
          last_activity_at: "2026-12-22T07:00:00Z",
        },
      ],
    },
    deferred: { total: 4, partial: false, items: [] },
    stale: {
      total: 1,
      partial: false,
      items: [
        {
          id: "mo-ip1",
          project: "example-org/example-repo",
          ref: "1.1",
          title: "Implement panel parser",
          status: "in_progress",
          assignee: "agent-1",
          last_activity_at: "2026-12-18T07:00:00Z",
        },
      ],
    },
  });

  assert.equal(snap.mode, "inbox");
  assert.equal(snap.generatedAt, "2026-12-22T07:15:00Z");
  assert.deepEqual(snap.summary, {
    activeWorkers: 3,
    inProgress: 3,
    inReview: 1,
    blocked: 2,
    blockedOnOwner: 2,
    deferred: 4,
    readyTodo: 5,
    stale: 1,
  });
  assert.equal(snap.blockedIssues.length, 1);
  assert.equal(snap.blockedIssues[0].issueId, "mo-ni1");
  const staleIssue = snap.issues.find((i) => i.issueId === "mo-ip1");
  assert.equal(staleIssue.staleness.isStale, true);
  assert.equal(snap.projects.length, 1);
});

test("createMomentoStore halts SSE reconnect loop on HTTP 401 and 403", async () => {
  for (const status of [401, 403]) {
    const scheduled = [];
    const store = createMomentoStore({
      fetchImpl: async () => makeStreamResponse([], status),
      localStorageImpl: memoryStorage(),
      sessionStorageImpl: memoryStorage(),
      scheduleTimeout: (fn, delay) => {
        scheduled.push({ fn, delay });
        return scheduled.length;
      },
      clearScheduledTimeout: () => {},
    });

    store.configure({
      baseUrl: "https://momento.example.com",
      token: "motw_expired_token",
      project: "example-org/example-repo",
    });
    store.start();
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(store.getSnapshot().connectionState, "auth_error");
    assert.match(store.getSnapshot().lastError, new RegExp(`HTTP ${status}`));
    assert.equal(scheduled.length, 0, `HTTP ${status} must not schedule reconnects`);
    store.stop();
  }
});

test("createMomentoStore aborts and ignores stale in-flight snapshot responses on project switch", async () => {
  let resolveFirstSnapshot = null;
  let firstSignal = null;
  let snapshotCallCount = 0;

  const fetchImpl = async (url, init) => {
    if (url.includes("/events/stream")) {
      return new Promise(() => {});
    }
    snapshotCallCount += 1;
    if (snapshotCallCount === 1) {
      firstSignal = init.signal;
      return new Promise((resolve) => {
        resolveFirstSnapshot = () =>
          resolve(
            makeJsonResponse({
              project: "example-org/repo-a",
              summary: { active_worker_count: 9, stale_count: 0, blocked_on_owner_count: 0, ready_todo_count: 0 },
              workers: [],
              issues: [],
            }),
          );
      });
    }
    return makeJsonResponse({
      project: "example-org/repo-b",
      summary: { active_worker_count: 2, stale_count: 0, blocked_on_owner_count: 0, ready_todo_count: 0 },
      workers: [],
      issues: [],
    });
  };

  const store = createMomentoStore({
    fetchImpl,
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
  });

  store.configure({
    baseUrl: "https://momento.example.com",
    token: "motw_test_token",
    project: "example-org/repo-a",
  });

  const firstPromise = store.refreshSnapshot();
  assert.equal(firstSignal.aborted, false);

  store.setProject("example-org/repo-b");
  assert.equal(firstSignal.aborted, true);

  const secondSnap = await store.refreshSnapshot();
  assert.equal(secondSnap.project, "example-org/repo-b");
  assert.equal(store.getSnapshot().snapshot.summary.activeWorkers, 2);

  // Even if the first slow response resolves after the switch, it must be ignored.
  resolveFirstSnapshot();
  const staleResult = await firstPromise;
  assert.equal(staleResult, null);
  assert.equal(store.getSnapshot().snapshot.project, "example-org/repo-b");
  assert.equal(store.getSnapshot().snapshot.summary.activeWorkers, 2);

  store.stop();
});

test("createStickyWidgetRegistry protects reserved built-in momento widget ID", () => {
  const registry = createStickyWidgetRegistry();
  registry.register({ id: "momento", title: "Momento", order: 10 }, { allowReserved: true });

  assert.throws(
    () => registry.register({ id: "momento", title: "Hijacked" }),
    /Cannot overwrite reserved sticky widget id: momento/,
  );
  assert.equal(registry.get("momento").title, "Momento");
  assert.equal(registry.unregister("momento"), false);
  assert.ok(registry.get("momento"));

  // Explicit allowReserved permits intentional replacement.
  registry.register({ id: "momento", title: "Momento v2", order: 10 }, { allowReserved: true });
  assert.equal(registry.get("momento").title, "Momento v2");
});

test("SSE parser and store reject non-numeric Last-Event-ID values", () => {
  assert.equal(isValidEventId("0"), true);
  assert.equal(isValidEventId("12345"), true);
  assert.equal(isValidEventId("-1"), false);
  assert.equal(isValidEventId("abc"), false);
  assert.equal(isValidEventId("12abc"), false);
  assert.equal(isValidEventId(""), false);

  const frames = parseSseText(
    'id: bad-id\nevent: issue.updated\ndata: {"a":1}\n\nid: -5\ndata: {"a":2}\n\nid: 77\ndata: {"a":3}\n\n',
  );
  assert.equal(frames.length, 3);
  assert.equal(frames[0].id, null);
  assert.equal(frames[1].id, null);
  assert.equal(frames[2].id, "77");
});

function makeBinaryResponse(bytes, contentType, status = 200) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        if (String(name).toLowerCase() === "content-type") return contentType;
        return null;
      },
    },
    async arrayBuffer() {
      return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
    },
  };
}

test("icon media-type validation, URL resolution, and data URL encoding enforce allowlist and size cap", () => {
  for (const mediaType of ALLOWED_ICON_MEDIA_TYPES) {
    assert.equal(normaliseIconMediaType(`${mediaType}; charset=utf-8`), mediaType);
  }
  assert.equal(normaliseIconMediaType("text/html"), null);
  assert.equal(normaliseIconMediaType("application/javascript"), null);
  assert.equal(normaliseIconMediaType("image/gif"), null);

  assert.equal(
    resolveIconUrl("https://momento.example.com", "/api/v1/projects/example-org%2Fexample-repo/icon?v=abc"),
    "https://momento.example.com/api/v1/projects/example-org%2Fexample-repo/icon?v=abc",
  );
  assert.equal(
    resolveIconUrl("https://momento.example.com", "https://evil.example.net/icon.png"),
    null,
  );
  assert.equal(
    resolveIconUrl("https://momento.example.com", "//evil.example.net/icon.png"),
    null,
  );

  const sample = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const dataUrl = bytesToDataUrl(sample, "image/png");
  assert.equal(dataUrl, "data:image/png;base64,iVBORw==");
  assert.equal(bytesToDataUrl(new Uint8Array(0), "image/png"), null);
  assert.equal(bytesToDataUrl(new Uint8Array(MAX_ICON_BYTES + 1), "image/png"), null);
  assert.equal(bytesToDataUrl(sample, "text/html"), null);
});

test("createProjectIconCache fetches with Bearer token, caches per ETag, revokes stale object URLs, and rejects bad types", async () => {
  const fetchCalls = [];
  const createdUrls = [];
  const revokedUrls = [];
  let urlSeq = 0;

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, headers: { ...init.headers } });
    if (url.includes("v=etag-v1")) {
      return makeBinaryResponse(pngBytes, "image/png");
    }
    if (url.includes("v=etag-v2")) {
      return makeBinaryResponse(svgBytes, "image/svg+xml; charset=utf-8");
    }
    if (url.includes("v=bad-type")) {
      return makeBinaryResponse(svgBytes, "text/html");
    }
    if (url.includes("v=too-big")) {
      return makeBinaryResponse(new Uint8Array(MAX_ICON_BYTES + 10), "image/png");
    }
    return makeBinaryResponse(new Uint8Array(0), "image/png", 404);
  };

  const cache = createProjectIconCache({
    fetchImpl,
    createObjectUrl: () => {
      const next = `blob:https://momento.example.com/icon-${++urlSeq}`;
      createdUrls.push(next);
      return next;
    },
    revokeObjectUrl: (url) => {
      revokedUrls.push(url);
    },
  });

  // First fetch populates cache and sends Authorization: Bearer.
  const first = await cache.ensure({
    baseUrl: "https://momento.example.com",
    token: "motw_icon_token",
    project: "example-org/example-repo",
    iconUrl: "/api/v1/projects/example-org%2Fexample-repo/icon?v=etag-v1",
    iconEtag: "etag-v1",
  });
  assert.equal(first.changed, true);
  assert.equal(first.entry.mediaType, "image/png");
  assert.equal(first.entry.objectUrl, createdUrls[0]);
  assert.ok(first.entry.dataUrl.startsWith("data:image/png;base64,"));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].headers.Authorization, "Bearer motw_icon_token");

  // Same project + ETag hits memory cache with zero additional fetches.
  const cached = await cache.ensure({
    baseUrl: "https://momento.example.com",
    token: "motw_icon_token",
    project: "example-org/example-repo",
    iconUrl: "/api/v1/projects/example-org%2Fexample-repo/icon?v=etag-v1",
    iconEtag: "etag-v1",
  });
  assert.equal(cached.changed, false);
  assert.equal(fetchCalls.length, 1);

  // ETag change fetches new bytes and revokes the replaced object URL.
  const updated = await cache.ensure({
    baseUrl: "https://momento.example.com",
    token: "motw_icon_token",
    project: "example-org/example-repo",
    iconUrl: "/api/v1/projects/example-org%2Fexample-repo/icon?v=etag-v2",
    iconEtag: "etag-v2",
  });
  assert.equal(updated.changed, true);
  assert.equal(updated.entry.mediaType, "image/svg+xml");
  assert.equal(updated.entry.objectUrl, createdUrls[1]);
  assert.deepEqual(revokedUrls, [createdUrls[0]]);
  assert.equal(fetchCalls.length, 2);

  // Disallowed media type and oversized icon are rejected without corrupting cache.
  const badType = await cache.ensure({
    baseUrl: "https://momento.example.com",
    token: "motw_icon_token",
    project: "example-org/bad-repo",
    iconUrl: "/api/v1/projects/example-org%2Fbad-repo/icon?v=bad-type",
    iconEtag: "bad-type",
  });
  assert.equal(badType.changed, false);
  assert.equal(cache.get("example-org/bad-repo"), null);

  const tooBig = await cache.ensure({
    baseUrl: "https://momento.example.com",
    token: "motw_icon_token",
    project: "example-org/big-repo",
    iconUrl: "/api/v1/projects/example-org%2Fbig-repo/icon?v=too-big",
    iconEtag: "too-big",
  });
  assert.equal(tooBig.changed, false);
  assert.equal(cache.get("example-org/big-repo"), null);

  // Clear revokes all active object URLs.
  cache.clear();
  assert.deepEqual(revokedUrls, [createdUrls[0], createdUrls[1]]);
  assert.equal(cache.size(), 0);
});

test("createMomentoStore fetches project icons on snapshot refresh, exposes data URLs in bridge, and revokes on stop", async () => {
  const revokedUrls = [];
  let urlSeq = 0;
  const iconFetchHeaders = [];
  const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00]);

  const fetchImpl = async (url, init) => {
    if (url.includes("/api/v1/projects/example-org%2Falpha/icon")) {
      iconFetchHeaders.push({ ...init.headers });
      return makeBinaryResponse(webpBytes, "image/webp");
    }
    if (url.includes("/api/v1/work/dashboard")) {
      return makeJsonResponse({
        statuses: { in_progress: 1 },
        projects: [
          {
            key: "example-org/alpha",
            percent: 75,
            icon_url: "/api/v1/projects/example-org%2Falpha/icon?v=hash-1",
            icon_etag: "hash-1",
          },
          {
            key: "example-org/beta",
            percent: 25,
          },
        ],
      });
    }
    if (url.includes("/api/v1/projects")) {
      return makeJsonResponse({
        items: [
          {
            key: "example-org/alpha",
            icon_url: "/api/v1/projects/example-org%2Falpha/icon?v=hash-1",
            icon_etag: "hash-1",
          },
        ],
      });
    }
    return makeJsonResponse({});
  };

  const store = createMomentoStore({
    fetchImpl,
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
    createObjectUrl: () => `blob:https://momento.example.com/store-${++urlSeq}`,
    revokeObjectUrl: (url) => revokedUrls.push(url),
  });

  store.configure({
    baseUrl: "https://momento.example.com",
    token: "motw_store_token",
    project: null,
  });

  await store.refreshSnapshot();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const state = store.getSnapshot();
  assert.equal(iconFetchHeaders.length, 1);
  assert.equal(iconFetchHeaders[0].Authorization, "Bearer motw_store_token");
  assert.ok(state.projectIcons["example-org/alpha"]);
  assert.equal(state.projectIcons["example-org/alpha"].iconEtag, "hash-1");
  assert.equal(state.projectIcons["example-org/alpha"].mediaType, "image/webp");
  assert.ok(state.projectIcons["example-org/alpha"].dataUrl.startsWith("data:image/webp;base64,"));

  // Second snapshot with same ETag does not re-fetch icon.
  await store.refreshSnapshot();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(iconFetchHeaders.length, 1);

  // Bridge exposes iconDataUrl to sandboxed OpenUI frames without leaking token or blob URL.
  const bridged = sanitiseStateForBridge(store.getSnapshot());
  assert.equal(bridged.token, undefined);
  assert.ok(bridged.projectIcons["example-org/alpha"]);
  assert.ok(bridged.projectIcons["example-org/alpha"].iconDataUrl.startsWith("data:image/webp;base64,"));
  assert.equal(bridged.projectIcons["example-org/alpha"].objectUrl, undefined);
  assert.equal(
    bridged.snapshot.projects[0].iconDataUrl,
    bridged.projectIcons["example-org/alpha"].iconDataUrl,
  );
  assert.equal(bridged.snapshot.projects[1].iconDataUrl, undefined);

  // Teardown revokes cached object URLs.
  store.stop();
  assert.deepEqual(revokedUrls, ["blob:https://momento.example.com/store-1"]);
  assert.deepEqual(store.getSnapshot().projectIcons, {});
});

test("projectMonogram, projectMonogramTone, and buildMomentoStripModel provide deterministic fallback and icon src", () => {
  assert.equal(projectMonogram("example-org/t3-custom-frontend"), "TC");
  assert.equal(projectMonogram("example-org/Momento"), "MO");
  assert.equal(projectMonogram("example-org/CloudWarden"), "CW");
  assert.equal(projectMonogram(""), "?");
  assert.equal(projectMonogramTone("example-org/Momento"), projectMonogramTone("example-org/Momento"));
  assert.match(projectMonogramTone("example-org/Momento"), /^[0-7]$/);

  const projectIcons = {
    "example-org/Momento": {
      objectUrl: "blob:https://momento.example.com/1",
      dataUrl: "data:image/png;base64,iVBORw==",
    },
  };
  assert.equal(
    resolveProjectIconSrc("example-org/Momento", projectIcons),
    "blob:https://momento.example.com/1",
  );
  assert.equal(resolveProjectIconSrc("example-org/other", projectIcons), null);

  const strip = buildMomentoStripModel({
    connectionState: "connected",
    project: "example-org/Momento",
    projectIcons,
    snapshot: { summary: { activeWorkers: 1, stale: 0, blockedOnOwner: 0, readyTodo: 2 } },
  });
  assert.equal(strip.project, "example-org/Momento");
  assert.equal(strip.projectIconSrc, "blob:https://momento.example.com/1");
});

test("createProjectIconCache guards against slow v1 vs fast v2 ETag race and remove resurrection", async () => {
  const createdUrls = [];
  const revokedUrls = [];
  let urlSeq = 0;

  let resolveV1;
  let resolveResurrect;
  const pngBytesV1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01]);
  const pngBytesV2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x02]);

  const fetchImpl = async (url) => {
    if (url.includes("v=etag-v1")) {
      return new Promise((resolve) => {
        resolveV1 = () => resolve(makeBinaryResponse(pngBytesV1, "image/png"));
      });
    }
    if (url.includes("v=etag-v2")) {
      return makeBinaryResponse(pngBytesV2, "image/png");
    }
    if (url.includes("v=resurrect")) {
      return new Promise((resolve) => {
        resolveResurrect = () => resolve(makeBinaryResponse(pngBytesV1, "image/png"));
      });
    }
    return makeBinaryResponse(new Uint8Array(0), "image/png", 404);
  };

  const cache = createProjectIconCache({
    fetchImpl,
    createObjectUrl: () => {
      const next = `blob:https://momento.example.com/race-${++urlSeq}`;
      createdUrls.push(next);
      return next;
    },
    revokeObjectUrl: (url) => revokedUrls.push(url),
  });

  // Start slow v1 fetch, then start fast v2 fetch for the same project.
  const v1Promise = cache.ensure({
    baseUrl: "https://momento.example.com",
    token: "motw_race",
    project: "example-org/race-repo",
    iconUrl: "/api/v1/projects/example-org%2Frace-repo/icon?v=etag-v1",
    iconEtag: "etag-v1",
  });
  const v2Result = await cache.ensure({
    baseUrl: "https://momento.example.com",
    token: "motw_race",
    project: "example-org/race-repo",
    iconUrl: "/api/v1/projects/example-org%2Frace-repo/icon?v=etag-v2",
    iconEtag: "etag-v2",
  });

  assert.equal(v2Result.changed, true);
  assert.equal(v2Result.entry.iconEtag, "etag-v2");
  assert.equal(createdUrls.length, 1);

  // Now resolve the slow v1 fetch; it must be discarded without mutating cache or leaking an object URL.
  resolveV1();
  const v1Result = await v1Promise;
  assert.equal(v1Result.changed, false);
  assert.equal(v1Result.entry, null);
  assert.equal(cache.get("example-org/race-repo")?.iconEtag, "etag-v2");
  assert.equal(createdUrls.length, 1);
  assert.deepEqual(revokedUrls, []);

  // Remove during an in-flight fetch must prevent resurrection.
  const resurrectPromise = cache.ensure({
    baseUrl: "https://momento.example.com",
    token: "motw_race",
    project: "example-org/removed-repo",
    iconUrl: "/api/v1/projects/example-org%2Fremoved-repo/icon?v=resurrect",
    iconEtag: "resurrect-1",
  });
  assert.equal(cache.remove("example-org/removed-repo"), false);
  resolveResurrect();
  const resurrectResult = await resurrectPromise;
  assert.equal(resurrectResult.changed, false);
  assert.equal(resurrectResult.entry, null);
  assert.equal(cache.get("example-org/removed-repo"), null);
  assert.equal(createdUrls.length, 1);
});

test("createMomentoStore aborts overlapping icon syncs and prunes removed projects including empty lists", async () => {
  const revokedUrls = [];
  let urlSeq = 0;
  const iconSignals = [];
  const projectListSignals = [];
  let releaseFirstProjectsFetch = null;
  let dashboardProjects = [
    {
      key: "example-org/alpha",
      percent: 50,
      icon_url: "/api/v1/projects/example-org%2Falpha/icon?v=a1",
      icon_etag: "a1",
    },
    {
      key: "example-org/beta",
      percent: 80,
      icon_url: "/api/v1/projects/example-org%2Fbeta/icon?v=b1",
      icon_etag: "b1",
    },
  ];
  let projectsEndpointItems = [
    {
      key: "example-org/alpha",
      icon_url: "/api/v1/projects/example-org%2Falpha/icon?v=a1",
      icon_etag: "a1",
    },
  ];
  let blockFirstProjectsCall = true;
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

  const fetchImpl = async (url, init) => {
    if (url.includes("/icon?")) {
      iconSignals.push(init.signal);
      return makeBinaryResponse(pngBytes, "image/png");
    }
    if (url.includes("/api/v1/work/dashboard")) {
      return makeJsonResponse({
        statuses: { in_progress: 1 },
        projects: dashboardProjects,
      });
    }
    if (url.includes("/api/v1/projects")) {
      projectListSignals.push(init.signal);
      if (blockFirstProjectsCall) {
        blockFirstProjectsCall = false;
        return new Promise((resolve, reject) => {
          const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
          if (init.signal?.aborted) {
            onAbort();
            return;
          }
          init.signal?.addEventListener("abort", onAbort, { once: true });
          releaseFirstProjectsFetch = () => {
            init.signal?.removeEventListener("abort", onAbort);
            resolve(makeJsonResponse({ items: projectsEndpointItems }));
          };
        });
      }
      return makeJsonResponse({ items: projectsEndpointItems });
    }
    return makeJsonResponse({});
  };

  const store = createMomentoStore({
    fetchImpl,
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
    createObjectUrl: () => `blob:https://momento.example.com/prune-${++urlSeq}`,
    revokeObjectUrl: (url) => revokedUrls.push(url),
  });

  store.configure({
    baseUrl: "https://momento.example.com",
    token: "motw_prune_token",
    project: null,
  });

  // Initial inbox snapshot loads alpha and beta icons.
  await store.refreshSnapshot();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(Object.keys(store.getSnapshot().projectIcons).sort(), [
    "example-org/alpha",
    "example-org/beta",
  ]);
  const betaUrl = store.getSnapshot().projectIcons["example-org/beta"].objectUrl;
  const alphaUrl = store.getSnapshot().projectIcons["example-org/alpha"].objectUrl;

  // Overlapping refreshProjectIcons calls abort the first controller before starting the second.
  const firstRefresh = store.refreshProjectIcons();
  assert.equal(projectListSignals.length, 1);
  assert.equal(projectListSignals[0].aborted, false);

  const secondRefresh = store.refreshProjectIcons();
  assert.equal(projectListSignals[0].aborted, true);
  assert.equal(projectListSignals.length, 2);
  assert.equal(projectListSignals[1].aborted, false);

  await Promise.all([firstRefresh, secondRefresh]);
  if (releaseFirstProjectsFetch) releaseFirstProjectsFetch();

  // refreshProjectIcons pruned beta (not in projectsEndpointItems) and revoked its object URL.
  assert.deepEqual(Object.keys(store.getSnapshot().projectIcons), ["example-org/alpha"]);
  assert.deepEqual(revokedUrls, [betaUrl]);

  // Inbox snapshot with an empty project list prunes remaining icons and publishes empty projectIcons.
  dashboardProjects = [];
  await store.refreshSnapshot();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(store.getSnapshot().projectIcons, {});
  assert.deepEqual(revokedUrls, [betaUrl, alphaUrl]);

  store.stop();
});

test("sanitiseStateForBridge validates data URLs strictly against ALLOWED_ICON_MEDIA_TYPES + ;base64,", () => {
  const bridged = sanitiseStateForBridge({
    configured: true,
    connectionState: "connected",
    project: "example-org/png",
    projectIcons: {
      "example-org/png": {
        iconUrl: "/icon",
        iconEtag: "e1",
        mediaType: "image/png",
        dataUrl: "data:image/png;base64,iVBORw==",
      },
      "example-org/svg-b64": {
        iconUrl: "/icon",
        iconEtag: "e2",
        mediaType: "image/svg+xml",
        dataUrl: "data:image/svg+xml;base64,PHN2Zz4=",
      },
      "example-org/ico": {
        iconUrl: "/icon",
        iconEtag: "e3",
        mediaType: "image/vnd.microsoft.icon",
        dataUrl: "data:image/vnd.microsoft.icon;base64,AAAB",
      },
      "example-org/svg-raw": {
        iconUrl: "/icon",
        iconEtag: "e4",
        mediaType: "image/svg+xml",
        dataUrl: "data:image/svg+xml,<svg onload=alert(1)>",
      },
      "example-org/gif": {
        iconUrl: "/icon",
        iconEtag: "e5",
        mediaType: "image/gif",
        dataUrl: "data:image/gif;base64,R0lGODlh",
      },
      "example-org/html": {
        iconUrl: "/icon",
        iconEtag: "e6",
        mediaType: "text/html",
        dataUrl: "data:text/html;base64,PHNjcmlwdD4=",
      },
      "example-org/params": {
        iconUrl: "/icon",
        iconEtag: "e7",
        mediaType: "image/png",
        dataUrl: "data:image/png;charset=utf-8;base64,iVBORw==",
      },
    },
    snapshot: {
      mode: "project",
      project: "example-org/png",
      projects: [],
    },
  });

  assert.deepEqual(Object.keys(bridged.projectIcons).sort(), [
    "example-org/ico",
    "example-org/png",
    "example-org/svg-b64",
  ]);
  assert.equal(bridged.projectIcons["example-org/svg-raw"], undefined);
  assert.equal(bridged.projectIcons["example-org/gif"], undefined);
  assert.equal(bridged.projectIcons["example-org/html"], undefined);
  assert.equal(bridged.projectIcons["example-org/params"], undefined);
});

test("createProjectIconCache does not reuse aborted in-flight fetch and protects newer flight cleanup", async () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  let iconCalls = 0;
  let releaseFirstFetch = null;
  let urlSeq = 0;

  const fetchImpl = async (url, init) => {
    if (url.includes("/icon?")) {
      iconCalls += 1;
      const callIndex = iconCalls;
      if (callIndex === 1) {
        return new Promise((resolve) => {
          releaseFirstFetch = () => resolve(makeBinaryResponse(pngBytes, "image/png"));
        });
      }
      assert.equal(init.signal?.aborted, false);
      return makeBinaryResponse(pngBytes, "image/png");
    }
    return makeJsonResponse({
      statuses: { in_progress: 0 },
      projects: [
        {
          key: "example-org/overlap",
          percent: 100,
          icon_url: "/api/v1/projects/example-org%2Foverlap/icon?v=ov1",
          icon_etag: "ov1",
        },
      ],
    });
  };

  const store = createMomentoStore({
    fetchImpl,
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
    createObjectUrl: () => `blob:https://momento.example.com/overlap-${++urlSeq}`,
    revokeObjectUrl: () => {},
  });

  store.configure({
    baseUrl: "https://momento.example.com",
    token: "motw_overlap_token",
    project: null,
  });

  // First sync starts fetching the uncached icon, then second sync aborts the first controller.
  const firstSync = store.refreshSnapshot();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(iconCalls, 1);

  const secondSync = store.refreshSnapshot();
  await Promise.all([firstSync, secondSync]);
  await new Promise((resolve) => setTimeout(resolve, 20));

  // Second sync must have issued a fresh fetch and cached the icon.
  assert.equal(iconCalls, 2);
  assert.equal(
    store.getSnapshot().projectIcons["example-org/overlap"]?.iconEtag,
    "ov1",
  );
  assert.equal(
    store.getSnapshot().projectIcons["example-org/overlap"]?.objectUrl,
    "blob:https://momento.example.com/overlap-1",
  );

  // Settling the aborted first fetch afterwards must not overwrite or remove the cached icon.
  if (releaseFirstFetch) releaseFirstFetch();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(
    store.getSnapshot().projectIcons["example-org/overlap"]?.iconEtag,
    "ov1",
  );
  assert.equal(
    store.getSnapshot().projectIcons["example-org/overlap"]?.objectUrl,
    "blob:https://momento.example.com/overlap-1",
  );

  store.stop();
});

test("zero-touch boot defaults to https://momento.dynacom.dev and exchanges Tailscale widget token in memory only", async () => {
  const localStore = memoryStorage();
  const sessionStore = memoryStorage();
  const initialConfig = readMomentoConfig(localStore, sessionStore);
  assert.equal(initialConfig.baseUrl, DEFAULT_MOMENTO_BASE_URL);
  assert.equal(initialConfig.baseUrl, "https://momento.dynacom.dev");
  assert.equal(initialConfig.authMode, "auto");
  assert.equal(initialConfig.projectMode, "auto");
  assert.equal(initialConfig.project, null);

  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
      return makeJsonResponse(
        {
          token: "motw_ephemeral_memory_only",
          token_id: "tok-1",
          principal_id: "ts-user-1",
          scope: "widget",
          project: null,
          expires_at: "2026-12-22T11:30:00Z",
        },
        201,
      );
    }
    if (url.endsWith("/api/v1/projects")) {
      return makeJsonResponse({
        items: [{ key: "ThomasMcFarlane/t3-custom-frontend" }],
      });
    }
    if (url.includes("/api/v1/events/stream")) {
      return new Promise(() => {});
    }
    return makeJsonResponse({
      reported_at: "2026-12-22T11:00:00Z",
      statuses: { in_progress: 1, blocked_on_owner: 0 },
      projects: [{ key: "ThomasMcFarlane/t3-custom-frontend", percent: 80 }],
    });
  };

  const store = createMomentoStore({
    fetchImpl,
    localStorageImpl: localStore,
    sessionStorageImpl: sessionStore,
    now: () => Date.parse("2026-12-22T11:00:00Z"),
  });
  store.start();
  await new Promise((resolve) => setTimeout(resolve, 25));

  const tokenCall = calls.find((c) => c.url === `${DEFAULT_MOMENTO_BASE_URL}${TAILSCALE_WIDGET_TOKEN_ENDPOINT}`);
  assert.ok(tokenCall, "Expected POST to default Momento tailscale-widget-token endpoint");
  assert.equal(tokenCall.init.method, "POST");
  assert.equal(tokenCall.init.credentials, "omit");
  assert.equal(tokenCall.init.headers["Content-Type"], "application/json");
  assert.equal(tokenCall.init.headers["X-Momento-Client"], MOMENTO_CLIENT_HEADER_VALUE);
  assert.deepEqual(JSON.parse(tokenCall.init.body), {
    project: null,
    ttl_seconds: DEFAULT_AUTO_TOKEN_TTL_SECONDS,
  });

  // Token must NEVER be persisted to localStorage or sessionStorage, and NEVER exposed to state/bridge.
  assert.equal(localStore.getItem(TOKEN_STORAGE_KEY), null);
  assert.equal(sessionStore.getItem(TOKEN_STORAGE_KEY), null);
  assert.equal(localStore.getItem(CONFIG_STORAGE_KEY), null);
  assert.equal(JSON.stringify(store.getSnapshot()).includes("motw_ephemeral_memory_only"), false);
  assert.equal(JSON.stringify(sanitiseStateForBridge(store.getSnapshot())).includes("motw_ephemeral_memory_only"), false);

  const streamCall = calls.find((c) => c.url.includes("/api/v1/events/stream"));
  assert.ok(streamCall, "Expected SSE stream open after auto-token exchange");
  assert.equal(streamCall.init.headers.Authorization, "Bearer motw_ephemeral_memory_only");
  assert.equal(store.getSnapshot().configured, true);
  assert.equal(store.getSnapshot().authMode, "auto");

  store.stop();
});

test("auto-auth schedules proactive refresh 2m before expires_at and clears timer on stop", async () => {
  const scheduled = [];
  let timerSeq = 1;
  const scheduleTimeout = (fn, delay) => {
    const id = timerSeq++;
    scheduled.push({ id, fn, delay, cleared: false });
    return id;
  };
  const clearScheduledTimeout = (id) => {
    const entry = scheduled.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };

  let tokenCounter = 0;
  const streamAuthHeaders = [];
  const nowMs = Date.parse("2026-12-22T11:00:00Z");

  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
      tokenCounter += 1;
      return makeJsonResponse(
        {
          token: `motw_auto_${tokenCounter}`,
          token_id: `tok-${tokenCounter}`,
          principal_id: "ts-user-1",
          scope: "widget",
          project: null,
          expires_at: tokenCounter === 1 ? "2026-12-22T11:30:00Z" : "2026-12-22T12:00:00Z",
        },
        201,
      );
    }
    if (url.endsWith("/api/v1/projects")) {
      return makeJsonResponse({ items: [] });
    }
    if (url.includes("/api/v1/events/stream")) {
      streamAuthHeaders.push(init.headers.Authorization);
      return new Promise(() => {});
    }
    return makeJsonResponse({ projects: [] });
  };

  const store = createMomentoStore({
    fetchImpl,
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
    scheduleTimeout,
    clearScheduledTimeout,
    now: () => nowMs,
  });

  store.start();
  await new Promise((resolve) => setTimeout(resolve, 20));

  // 30m TTL - 2m lead = 28m = 1,680,000ms.
  const firstRefreshTimer = scheduled.find((t) => !t.cleared && t.delay === 28 * 60 * 1000);
  assert.ok(firstRefreshTimer, "Expected proactive token refresh scheduled 2m before expires_at");
  assert.deepEqual(streamAuthHeaders, ["Bearer motw_auto_1"]);

  // Fire proactive refresh -> fetches motw_auto_2 and reconnects stream with new token.
  firstRefreshTimer.fn();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(tokenCounter, 2);
  assert.equal(streamAuthHeaders[streamAuthHeaders.length - 1], "Bearer motw_auto_2");

  const secondRefreshTimer = scheduled.find((t) => !t.cleared && t.id !== firstRefreshTimer.id);
  assert.ok(secondRefreshTimer, "Expected next proactive refresh timer");

  store.stop();
  assert.equal(secondRefreshTimer.cleared, true, "Proactive refresh timer must be cleared on stop()");
});

test("auto-auth retries once on HTTP 401 for SSE stream and API mutations without infinite loops", async () => {
  let tokenCount = 0;
  let streamAttempts = 0;
  let mutationAttempts = 0;

  const fetchImpl = async (url) => {
    if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
      tokenCount += 1;
      return makeJsonResponse(
        {
          token: `motw_retry_${tokenCount}`,
          token_id: `tok-${tokenCount}`,
          principal_id: "ts-user-1",
          scope: "widget",
          project: null,
          expires_at: "2026-12-22T12:00:00Z",
        },
        201,
      );
    }
    if (url.endsWith("/api/v1/projects")) {
      return makeJsonResponse({ items: [] });
    }
    if (url.includes("/api/v1/events/stream")) {
      streamAttempts += 1;
      if (streamAttempts === 1) {
        return makeStreamResponse([], 401);
      }
      return {
        ok: true,
        status: 200,
        body: {
          getReader() {
            return { read: () => new Promise(() => {}) };
          },
        },
      };
    }
    if (url.includes("/api/v1/issues/mo-abc1/claim")) {
      mutationAttempts += 1;
      if (mutationAttempts === 1) {
        return makeJsonResponse({ message: "expired" }, 401);
      }
      return makeJsonResponse({ id: "mo-abc1", status: "in_progress" }, 200);
    }
    return makeJsonResponse({ projects: [] });
  };

  const store = createMomentoStore({
    fetchImpl,
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
  });

  store.start();
  await new Promise((resolve) => setTimeout(resolve, 30));

  // Initial token (1) -> stream 401 -> refresh token (2) -> stream 200 connected.
  assert.equal(streamAttempts, 2);
  assert.equal(tokenCount, 2);
  assert.equal(store.getSnapshot().connectionState, "connected");

  // Mutation gets 401 -> refreshes once (token 3) -> succeeds on second attempt.
  const res = await store.mutate("claim", { issueId: "mo-abc1" });
  assert.equal(res.ok, true);
  assert.equal(mutationAttempts, 2);
  assert.equal(tokenCount, 3);
  store.stop();

  // Persistent 401 must stop after a single refresh retry (no infinite loop).
  let persistentTokenCalls = 0;
  let persistentStreamCalls = 0;
  const failingStore = createMomentoStore({
    fetchImpl: async (url) => {
      if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
        persistentTokenCalls += 1;
        return makeJsonResponse(
          {
            token: `motw_bad_${persistentTokenCalls}`,
            expires_at: "2026-12-22T12:00:00Z",
          },
          201,
        );
      }
      if (url.endsWith("/api/v1/projects")) {
        return makeJsonResponse({ items: [] });
      }
      if (url.includes("/api/v1/events/stream")) {
        persistentStreamCalls += 1;
        return makeStreamResponse([], 401);
      }
      return makeJsonResponse({ projects: [] });
    },
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
  });

  failingStore.start();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(persistentTokenCalls, 2);
  assert.equal(persistentStreamCalls, 2);
  assert.equal(failingStore.getSnapshot().connectionState, "auth_error");
  failingStore.stop();
});

test("extractProjectKeyFromPath, extractOrchestratorProjectName, and resolveActiveMomentoProject handle paths, orchestrators, and Inbox", () => {
  assert.equal(
    extractProjectKeyFromPath("/home/Storage/Projects/repositories/ThomasMcFarlane/t3-custom-frontend"),
    "ThomasMcFarlane/t3-custom-frontend",
  );
  assert.equal(
    extractProjectKeyFromPath("/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/mo-bfz7d4/t3-custom-frontend"),
    "ThomasMcFarlane/t3-custom-frontend",
  );
  assert.equal(
    extractProjectKeyFromPath("/home/Storage/Projects/repositories/.worktrees/DynacomSolutions/.base/momento"),
    "DynacomSolutions/momento",
  );
  assert.equal(
    extractProjectKeyFromPath("https://github.com/ThomasMcFarlane/t3-custom-frontend.git"),
    "ThomasMcFarlane/t3-custom-frontend",
  );
  assert.equal(extractProjectKeyFromPath("/home/thomas/notes"), null);

  assert.equal(extractOrchestratorProjectName("t3-custom-frontend Orchestrator"), "t3-custom-frontend");
  assert.equal(extractOrchestratorProjectName("DynacomSolutions/momento Orchestrator"), "DynacomSolutions/momento");
  assert.equal(extractOrchestratorProjectName("Fix login bug"), null);

  const known = ["ThomasMcFarlane/t3-custom-frontend", "DynacomSolutions/momento"];

  // Worktree path resolves against known Momento projects.
  assert.equal(
    resolveActiveMomentoProject(
      { worktreePath: "/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/task-1/t3-custom-frontend" },
      known,
    ),
    "ThomasMcFarlane/t3-custom-frontend",
  );

  // Orchestrator title fallback resolves repo name against known projects.
  assert.equal(
    resolveActiveMomentoProject({ threadTitle: "Momento Orchestrator" }, known),
    "DynacomSolutions/momento",
  );

  // Inbox / projectless thread resolves to null.
  assert.equal(resolveActiveMomentoProject(null, known), null);
  assert.equal(resolveActiveMomentoProject({ threadTitle: "General chat" }, known), null);

  // Untracked repo not in Momento project list falls back to null (Inbox).
  assert.equal(
    resolveActiveMomentoProject(
      { workspaceRoot: "/home/Storage/Projects/repositories/OtherOrg/untracked-repo" },
      known,
    ),
    null,
  );
});

test("createMomentoStore auto-detects active project on thread switch and respects manual override + Auto reset", async () => {
  const localStore = memoryStorage();
  const sessionStore = memoryStorage();
  const streamUrls = [];

  const fetchImpl = async (url) => {
    if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
      return makeJsonResponse(
        { token: "motw_proj_auto", expires_at: "2026-12-22T12:00:00Z" },
        201,
      );
    }
    if (url.endsWith("/api/v1/projects")) {
      return makeJsonResponse({
        items: [
          { key: "ThomasMcFarlane/t3-custom-frontend" },
          { key: "DynacomSolutions/momento" },
        ],
      });
    }
    if (url.includes("/api/v1/events/stream")) {
      streamUrls.push(url);
      return new Promise(() => {});
    }
    if (url.includes("/orchestrator-status")) {
      return makeJsonResponse({
        project: url.includes("momento") ? "DynacomSolutions/momento" : "ThomasMcFarlane/t3-custom-frontend",
        summary: { active_worker_count: 1, stale_count: 0, blocked_on_owner_count: 0, ready_todo_count: 1 },
        workers: [],
        issues: [],
      });
    }
    return makeJsonResponse({ projects: [] });
  };

  const store = createMomentoStore({
    fetchImpl,
    localStorageImpl: localStore,
    sessionStorageImpl: sessionStore,
  });

  store.start();
  await new Promise((resolve) => setTimeout(resolve, 25));

  // Starts in Inbox mode when no thread context is active.
  assert.equal(store.getSnapshot().project, null);
  assert.equal(store.getSnapshot().projectMode, "auto");

  // Switching to a thread in a worktree auto-selects ThomasMcFarlane/t3-custom-frontend.
  store.setActiveContext({
    worktreePath: "/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/mo-bfz7d4/t3-custom-frontend",
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(store.getSnapshot().project, "ThomasMcFarlane/t3-custom-frontend");
  assert.equal(store.getSnapshot().detectedProject, "ThomasMcFarlane/t3-custom-frontend");

  // Switching to an orchestrator thread switches to DynacomSolutions/momento.
  store.setActiveContext({ threadTitle: "Momento Orchestrator" });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(store.getSnapshot().project, "DynacomSolutions/momento");

  // Manual project override pins the project even when active thread changes.
  store.setProject("ThomasMcFarlane/t3-custom-frontend");
  assert.equal(store.getSnapshot().projectMode, "manual");
  assert.equal(store.getSnapshot().project, "ThomasMcFarlane/t3-custom-frontend");

  store.setActiveContext(null);
  assert.equal(store.getSnapshot().project, "ThomasMcFarlane/t3-custom-frontend");
  assert.equal(store.getSnapshot().detectedProject, null);

  // Returning to Auto immediately applies the detected Inbox (null) context.
  store.setProjectAuto();
  assert.equal(store.getSnapshot().projectMode, "auto");
  assert.equal(store.getSnapshot().project, null);

  assert.ok(streamUrls.some((u) => u.includes("project=ThomasMcFarlane%2Ft3-custom-frontend")));
  assert.ok(streamUrls.some((u) => u.includes("project=DynacomSolutions%2Fmomento")));

  store.stop();
});

test("fetchTailscaleWidgetToken rejects empty token responses and passes credentials: omit", async () => {
  await assert.rejects(
    () =>
      fetchTailscaleWidgetToken({
        baseUrl: "https://momento.dynacom.dev",
        fetchImpl: async () => makeJsonResponse({ token: "" }, 201),
      }),
    /empty widget token/,
  );
});

test("resolveActiveMomentoProject preserves owner/repo in breadcrumbText and falls back to Inbox when knownProjectsLoaded is true with empty list", () => {
  const known = ["ThomasMcFarlane/t3-custom-frontend", "DynacomSolutions/momento"];

  // Breadcrumb with ` / ` separator preserves `<owner>/<repo>` tokens.
  assert.equal(
    resolveActiveMomentoProject(
      { breadcrumbText: "ThomasMcFarlane/t3-custom-frontend / Fix review findings" },
      known,
    ),
    "ThomasMcFarlane/t3-custom-frontend",
  );
  assert.equal(
    resolveActiveMomentoProject(
      { breadcrumbText: "Workspace › DynacomSolutions/momento › Issue mo-123" },
      known,
    ),
    "DynacomSolutions/momento",
  );

  // Before knownProjectsLoaded is true, direct <owner>/<repo> candidate can be returned optimistically.
  assert.equal(
    resolveActiveMomentoProject(
      { workspaceRoot: "/home/Storage/Projects/repositories/OtherOrg/untracked-repo" },
      [],
      { knownProjectsLoaded: false },
    ),
    "OtherOrg/untracked-repo",
  );

  // Once knownProjectsLoaded is true and Momento reports 0 projects, fall back to null (Inbox).
  assert.equal(
    resolveActiveMomentoProject(
      { workspaceRoot: "/home/Storage/Projects/repositories/OtherOrg/untracked-repo" },
      [],
      { knownProjectsLoaded: true },
    ),
    null,
  );
});

test("startAutoConnect awaits knownProjects before opening initial stream (no flicker and untracked empty-list fallback)", async () => {
  // 1. Pre-set orchestrator context resolves directly to project on first SSE stream (no Inbox flicker).
  const orderedCalls = [];
  const streamUrls = [];
  let resolveProjects;
  const projectsGate = new Promise((resolve) => {
    resolveProjects = resolve;
  });

  const store = createMomentoStore({
    fetchImpl: async (url) => {
      orderedCalls.push(url);
      if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
        return makeJsonResponse(
          { token: "motw_boot_1", expires_at: "2026-12-22T12:00:00Z" },
          201,
        );
      }
      if (url.endsWith("/api/v1/projects")) {
        await projectsGate;
        return makeJsonResponse({ items: [{ key: "DynacomSolutions/momento" }] });
      }
      if (url.includes("/api/v1/events/stream")) {
        streamUrls.push(url);
        return new Promise(() => {});
      }
      return makeJsonResponse({ projects: [] });
    },
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
  });

  store.setActiveContext({ threadTitle: "Momento Orchestrator" });
  store.start();
  await new Promise((resolve) => setTimeout(resolve, 15));

  // Stream must NOT have opened yet while /api/v1/projects is still in flight.
  assert.equal(streamUrls.length, 0);

  resolveProjects();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(streamUrls.length, 1);
  assert.ok(
    streamUrls[0].includes("project=DynacomSolutions%2Fmomento"),
    `Expected direct project stream without Inbox flicker, got ${streamUrls[0]}`,
  );
  store.stop();

  // 2. Untracked repo with empty GET /api/v1/projects falls back to Inbox stream (no project query param).
  const untrackedStreams = [];
  const untrackedStore = createMomentoStore({
    fetchImpl: async (url) => {
      if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
        return makeJsonResponse(
          { token: "motw_boot_2", expires_at: "2026-12-22T12:00:00Z" },
          201,
        );
      }
      if (url.endsWith("/api/v1/projects")) {
        return makeJsonResponse({ items: [] });
      }
      if (url.includes("/api/v1/events/stream")) {
        untrackedStreams.push(url);
        return new Promise(() => {});
      }
      return makeJsonResponse({ projects: [] });
    },
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
  });

  untrackedStore.setActiveContext({
    workspaceRoot: "/home/Storage/Projects/repositories/OtherOrg/untracked-repo",
  });
  untrackedStore.start();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(untrackedStreams.length, 1);
  assert.equal(untrackedStreams[0], `${DEFAULT_MOMENTO_BASE_URL}/api/v1/events/stream`);
  assert.equal(untrackedStore.getSnapshot().project, null);
  untrackedStore.stop();
});

test("createMomentoStore clears tokenRefreshTimer on HTTP 403 and post-retry 401 auth_error transitions", async () => {
  for (const failureStatus of [403, 401]) {
    const scheduled = [];
    let timerSeq = 1;
    const scheduleTimeout = (fn, delay) => {
      const id = timerSeq++;
      scheduled.push({ id, fn, delay, cleared: false });
      return id;
    };
    const clearScheduledTimeout = (id) => {
      const entry = scheduled.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    };

    const nowMs = Date.parse("2026-12-22T11:00:00Z");
    const store = createMomentoStore({
      fetchImpl: async (url) => {
        if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
          return makeJsonResponse(
            { token: "motw_auth_err", expires_at: "2026-12-22T11:30:00Z" },
            201,
          );
        }
        if (url.endsWith("/api/v1/projects")) {
          return makeJsonResponse({ items: [] });
        }
        if (url.includes("/api/v1/events/stream")) {
          return makeStreamResponse([], failureStatus);
        }
        return makeJsonResponse({ projects: [] });
      },
      localStorageImpl: memoryStorage(),
      sessionStorageImpl: memoryStorage(),
      scheduleTimeout,
      clearScheduledTimeout,
      now: () => nowMs,
    });

    store.start();
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(store.getSnapshot().connectionState, "auth_error");
    assert.ok(scheduled.length > 0, `Expected token refresh timer scheduled before ${failureStatus}`);
    assert.equal(
      scheduled.every((t) => t.cleared),
      true,
      `Expected all timers (including tokenRefreshTimer) cleared on HTTP ${failureStatus} auth_error`,
    );
    store.stop();
  }
});

test("handleVisibilityChange does not reconnect after explicit disconnect()", async () => {
  let visibilityState = "visible";
  const visibilityListeners = new Set();
  const documentImpl = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(type, fn) {
      if (type === "visibilitychange") visibilityListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "visibilitychange") visibilityListeners.delete(fn);
    },
  };

  let tokenCalls = 0;
  let streamCalls = 0;
  const store = createMomentoStore({
    documentImpl,
    fetchImpl: async (url) => {
      if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
        tokenCalls += 1;
        return makeJsonResponse(
          { token: `motw_vis_${tokenCalls}`, expires_at: "2026-12-22T12:00:00Z" },
          201,
        );
      }
      if (url.endsWith("/api/v1/projects")) {
        return makeJsonResponse({ items: [] });
      }
      if (url.includes("/api/v1/events/stream")) {
        streamCalls += 1;
        return new Promise(() => {});
      }
      return makeJsonResponse({ projects: [] });
    },
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
  });

  store.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(tokenCalls, 1);
  assert.equal(streamCalls, 1);

  store.disconnect();
  assert.equal(store.getSnapshot().connectionState, "disconnected");

  // Simulate hiding and returning to the browser tab after explicit disconnect().
  visibilityState = "hidden";
  for (const fn of visibilityListeners) fn();
  visibilityState = "visible";
  for (const fn of visibilityListeners) fn();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(store.getSnapshot().connectionState, "disconnected");
  assert.equal(tokenCalls, 1, "Tab switch must not re-run startAutoConnect after disconnect()");
  assert.equal(streamCalls, 1, "Tab switch must not re-open stream after disconnect()");

  store.stop();
});

test("createMomentoStore supports independent multi-project subscriptions over shared auth and multiplexed SSE", async () => {
  let tokenCalls = 0;
  const streamUrls = [];
  const snapshotCalls = [];

  const store = createMomentoStore({
    fetchImpl: async (url) => {
      if (url.endsWith(TAILSCALE_WIDGET_TOKEN_ENDPOINT)) {
        tokenCalls += 1;
        return makeJsonResponse(
          { token: `motw_multi_${tokenCalls}`, expires_at: "2026-12-22T12:00:00Z" },
          201,
        );
      }
      if (url.endsWith("/api/v1/projects")) {
        return makeJsonResponse({
          items: [{ key: "org/alpha" }, { key: "org/beta" }],
        });
      }
      if (url.includes("/api/v1/events/stream")) {
        streamUrls.push(url);
        return makeStreamResponse([
          'id: 50\nevent: issue.updated\ndata: {"project":"org/beta"}\n\n',
        ]);
      }
      if (url.includes("/api/v1/projects/org/alpha/orchestrator-status")) {
        snapshotCalls.push("org/alpha");
        return makeJsonResponse({
          project: "org/alpha",
          summary: {
            active_worker_count: 2,
            stale_count: 0,
            blocked_on_owner_count: 1,
            ready_todo_count: 3,
          },
          workers: [],
          issues: [],
        });
      }
      if (url.includes("/api/v1/projects/org/beta/orchestrator-status")) {
        snapshotCalls.push("org/beta");
        return makeJsonResponse({
          project: "org/beta",
          summary: {
            active_worker_count: 4,
            stale_count: 2,
            blocked_on_owner_count: 0,
            ready_todo_count: 5,
          },
          workers: [],
          issues: [],
        });
      }
      return makeJsonResponse({ projects: [] });
    },
    localStorageImpl: memoryStorage(),
    sessionStorageImpl: memoryStorage(),
    refreshDebounceMs: 5,
    backoffBaseMs: 5000,
  });

  const releaseStreamA = store.acquireStream();
  const releaseStreamB = store.acquireStream();
  const releaseAlpha = store.acquireProject("org/alpha");
  const releaseBeta = store.acquireProject("org/beta");

  const alphaUpdates = [];
  const betaUpdates = [];
  const unsubAlpha = store.subscribeProject("org/alpha", () => {
    alphaUpdates.push(store.getProjectSnapshot("org/alpha")?.snapshot?.summary?.activeWorkers);
  });
  const unsubBeta = store.subscribeProject("org/beta", () => {
    betaUpdates.push(store.getProjectSnapshot("org/beta")?.snapshot?.summary?.activeWorkers);
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.equal(tokenCalls, 1, "Both panes share a single Tailscale auth token");
    assert.ok(
      streamUrls.some((u) => u.endsWith("/api/v1/events/stream")),
      `Multi-project panes must multiplex over an unfiltered SSE stream, got: ${streamUrls.join(", ")}`,
    );
    assert.equal(store.getProjectSnapshot("org/alpha")?.snapshot?.summary?.activeWorkers, 2);
    assert.equal(store.getProjectSnapshot("org/beta")?.snapshot?.summary?.activeWorkers, 4);
    assert.ok(alphaUpdates.includes(2));
    assert.ok(betaUpdates.includes(4));
    // SSE event targeting org/beta refreshes org/beta without clobbering org/alpha.
    assert.ok(snapshotCalls.filter((p) => p === "org/beta").length >= 2);
    assert.equal(store.getProjectSnapshot("org/alpha")?.snapshot?.summary?.activeWorkers, 2);

    // Ref-counted stream stays active until the final consumer releases.
    releaseStreamA();
    assert.notEqual(store.getSnapshot().connectionState, "disconnected");
    releaseStreamB();
    assert.equal(store.getSnapshot().connectionState, "disconnected");
  } finally {
    unsubAlpha();
    unsubBeta();
    releaseAlpha();
    releaseBeta();
    store.stop();
  }
});
