import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildApprovalAnswerBody,
  buildStructuredAnswers,
  createMomentoApiClient,
  filterIssuesByScope,
  filterQuestionsByScope,
  isApprovalQuestion,
  isMomentoBottomPillWidget,
  parseSseChunk,
  partitionScopedIssues,
  resolveApprovalOptions,
  validateMomentoOrigin,
  validateQuestionDrafts,
} from "../src/momento-api-client.mjs";
import {
  DEFAULT_DURATION_STOPS_SECS,
  NativeBottomPill,
  buildCanonicalIssueUrl,
  clearSharedMomentoApiClients,
  formatActionBadge,
  formatDurationInput,
  formatDurationLabel,
  formatElapsedClock,
  formatExpiryCountdown,
  formatGrantScope,
  nearestStopIndex,
  parseCustomDurationInput,
  resolveDurationControlSpec,
  scanHiddenChars,
  selectDefaultPillTab,
  validateDurationValue,
} from "../src/native-bottom-pill.mjs";
import {
  ComposerWidgetSlot,
  createEmbedWidgetStateCache,
  createPinnedWidgetStore,
  createThemeStore,
  createWarmEmbedHostRegistry,
} from "../src/composer-widget-slot.mjs";
import { createHostApprovalsStore, serialiseHostApproval } from "../src/host-approvals.mjs";
import { createVoiceDockStore } from "../src/voice-dock.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

function makeStatefulReact() {
  const slots = [];
  const effects = [];
  let idx = 0;
  let effectIdx = 0;

  const React = {
    useState(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = typeof init === "function" ? init() : init;
      }
      const setter = (next) => {
        slots[i] = typeof next === "function" ? next(slots[i]) : next;
      };
      return [slots[i], setter];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = { current: init };
      }
      return slots[i];
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) {
        effects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: true };
      }
    },
    useLayoutEffect(fn, deps) {
      React.useEffect(fn, deps);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
  };

  return {
    React,
    reset() {
      idx = 0;
      effectIdx = 0;
    },
    flush() {
      for (const e of effects) {
        if (e && e.dirty) {
          e.cleanup?.();
          e.dirty = false;
          const cleanup = e.fn();
          e.cleanup = typeof cleanup === "function" ? cleanup : null;
        }
      }
    },
    cleanup() {
      for (const e of effects) {
        e?.cleanup?.();
      }
    },
  };
}

function findNodes(tree, predicate, out = []) {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) {
    for (const child of tree) findNodes(child, predicate, out);
    return out;
  }
  if (predicate(tree)) out.push(tree);
  if (tree.props?.children !== undefined) {
    findNodes(tree.props.children, predicate, out);
  }
  return out;
}

function findOne(tree, predicate) {
  return findNodes(tree, predicate)[0] ?? null;
}

test("mo-lsmwj9: validateMomentoOrigin and isMomentoBottomPillWidget enforce strict origin and widget routing", () => {
  assert.equal(validateMomentoOrigin("https://momento.dynacom.dev/embed/pinned-feed"), "https://momento.dynacom.dev");
  assert.equal(validateMomentoOrigin("http://localhost:8080/embed/pinned-feed"), "http://localhost:8080");
  assert.equal(validateMomentoOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.equal(validateMomentoOrigin("http://100.64.1.5:8080"), "http://100.64.1.5:8080");
  assert.equal(validateMomentoOrigin("http://momento.tailnet.ts.net:8080"), "http://momento.tailnet.ts.net:8080");
  assert.equal(validateMomentoOrigin("http://momento.example.com"), null);
  assert.equal(validateMomentoOrigin("javascript:alert(1)"), null);
  assert.equal(validateMomentoOrigin("https://user:pass@momento.dynacom.dev"), null);

  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "momento-dock",
      kind: "url",
      isDefault: true,
      url: "https://momento.dynacom.dev/embed/pinned-feed?scope=thread",
    }),
    true,
  );
  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "custom-id",
      kind: "url",
      isDefault: true,
      url: "https://momento.dynacom.dev/embed/v2/pinned-feed?scope=inbox",
    }),
    true,
  );
  // Generic non-Momento custom widgets MUST return false so they stay on EmbedWidgetFrame / PinnedWidgetCard.
  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "custom-widget",
      kind: "url",
      isDefault: true,
      url: "https://widgets.example.com/embed/status-dock",
    }),
    false,
  );
  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "momento-project-tree",
      kind: "url",
      isDefault: false,
      url: "https://momento.dynacom.dev/embed/pinned-feed",
    }),
    false,
  );
  assert.equal(
    isMomentoBottomPillWidget({
      widgetId: "html-card",
      kind: "html",
      isDefault: true,
      html: "<p>Hello</p>",
    }),
    false,
  );
});

test("mo-lsmwj9: createMomentoApiClient keeps token strictly in memory, retries once on 401, refuses on 403, and parses SSE", async () => {
  const storageWrites = [];
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const fakeStorage = {
    setItem(k, v) { storageWrites.push({ k, v }); },
    getItem() { return null; },
    removeItem() {},
  };
  Object.defineProperty(globalThis, "localStorage", { value: fakeStorage, configurable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: fakeStorage, configurable: true });

  try {
    let tokenCalls = 0;
    let questionsCalls = 0;
    const seenAuthHeaders = [];
    const fetchImpl = async (url, init = {}) => {
      seenAuthHeaders.push({ url, method: init.method, auth: init.headers?.Authorization ?? null });
      if (url.includes("/api/v1/questions") && init.method === "GET") {
        questionsCalls += 1;
        if (questionsCalls === 1) {
          return { ok: false, status: 401, text: async () => JSON.stringify({ error: "expired" }) };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ items: [{ id: "q-1", title: "Deploy?", status: "open" }] }),
        };
      }
      if (url.includes("/api/v1/questions/q-1/answer") && init.method === "POST") {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
      }
      return { ok: true, status: 200, text: async () => "{}" };
    };

    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      fetchImpl,
      tokenExchangeImpl: async () => {
        tokenCalls += 1;
        return { token: `mem-token-${tokenCalls}`, expiresAt: new Date(Date.now() + 600_000).toISOString() };
      },
    });

    const items = await client.listQuestions({ status: "open" });
    assert.equal(items.length, 1);
    assert.equal(items[0].id, "q-1");
    assert.equal(tokenCalls, 2, "must exchange token once and refresh once on 401");
    assert.equal(seenAuthHeaders[0].auth, "Bearer mem-token-1");
    assert.equal(seenAuthHeaders[1].auth, "Bearer mem-token-2");
    assert.equal(storageWrites.length, 0, "token MUST NEVER be written to localStorage or sessionStorage");

    await client.answerQuestion("q-1", { answers: { p1: { selected_option_ids: ["yes"], selected_labels: ["Yes"] } } });
    assert.equal(tokenCalls, 2, "cached in-memory token reused without re-exchange");

    // 403/404 from token exchange uses bounded exponential backoff (NOT permanent refusal) and recovers after backoff.
    let nowMs = 1_000_000;
    let exchangeAttempts = 0;
    const backoffClient = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      fetchImpl,
      now: () => nowMs,
      tokenExchangeImpl: async () => {
        exchangeAttempts += 1;
        if (exchangeAttempts === 1) {
          const err = new Error("Forbidden");
          err.status = 403;
          throw err;
        }
        return { token: "recovered-token", expiresAt: new Date(nowMs + 600_000).toISOString() };
      },
    });
    await assert.rejects(() => backoffClient.ensureToken(), /Forbidden/);
    assert.equal(backoffClient.getAuthState().refused, false);
    assert.equal(backoffClient.getAuthState().backingOff, true);
    assert.equal(backoffClient.getAuthState().consecutiveFailures, 1);
    await assert.rejects(() => backoffClient.ensureToken(), (err) => err?.code === "auth_backoff");
    nowMs += 5_000;
    const recoveredToken = await backoffClient.ensureToken();
    assert.equal(recoveredToken, "recovered-token");
    assert.equal(backoffClient.getAuthState().consecutiveFailures, 0);

    // Shared in-flight token exchange is isolated from first caller's AbortSignal.
    let slowExchangeCalls = 0;
    const sharedClient = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ items: [] }) }),
      tokenExchangeImpl: async ({ signal }) => {
        slowExchangeCalls += 1;
        return new Promise((resolve, reject) => {
          const t = setTimeout(() => resolve({ token: "shared-tok", expiresAt: null }), 25);
          signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      },
    });
    const ac = new AbortController();
    const firstCall = sharedClient.listQuestions({}, ac.signal).then(() => "ok", (e) => e.name);
    const secondCall = sharedClient.listQuestions({}).then(() => "ok", (e) => e.name);
    ac.abort();
    assert.equal(await firstCall, "AbortError");
    assert.equal(await secondCall, "ok");
    assert.equal(slowExchangeCalls, 1);
    assert.equal(sharedClient.getAuthState().consecutiveFailures, 0);

    // SSE chunk parsing handles split frames and event IDs
    const sseEvents = [];
    const sseState = { buffer: "", frameId: null, dataLines: [], lastEventId: null };
    parseSseChunk(": keepalive\nid: 42\ndata: {\"type\":\"question.created\"}\n\n", sseState, (evt, id) => {
      sseEvents.push({ evt, id });
    });
    assert.equal(sseEvents.length, 1);
    assert.equal(sseEvents[0].id, "42");
    assert.equal(sseEvents[0].evt.type, "question.created");
  } finally {
    Object.defineProperty(globalThis, "localStorage", { value: prevLocal, configurable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: prevSession, configurable: true });
  }
});

test("mo-lsmwj9: fail-closed scoping and approval/answer builders", () => {
  const questions = [
    { id: "q-inbox", project: null, thread_key: "hq0:inbox" },
    { id: "q-proj", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "q-other", project: "OtherOrg/Repo", thread_key: "hq0:t-2" },
    { id: "q-appr", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1", approval: { title: "SSH Lease", controls: [{ type: "duration_select", requested_secs: 900 }] } },
  ];

  // Inbox returns all
  assert.equal(filterQuestionsByScope(questions, { scope: "inbox" }).length, 4);
  // Project scope fails closed when unresolved and never leaks project:null
  assert.equal(filterQuestionsByScope(questions, { scope: "project", projectKey: "" }).length, 0);
  const projScoped = filterQuestionsByScope(questions, { scope: "project", projectKey: "ThomasMcFarlane/t3-infinity" });
  assert.deepEqual(projScoped.map((q) => q.id), ["q-proj", "q-appr"]);
  // Thread scope fails closed when unresolved
  assert.equal(filterQuestionsByScope(questions, { scope: "thread" }).length, 0);
  const threadScoped = filterQuestionsByScope(questions, { scope: "thread", chatKey: "hq0:t-1", threadId: "t-1" });
  assert.deepEqual(threadScoped.map((q) => q.id), ["q-proj", "q-appr"]);

  assert.equal(isApprovalQuestion(questions[3]), true);
  assert.equal(isApprovalQuestion(questions[1]), false);

  const approvalBody = buildApprovalAnswerBody(questions[3], { decision: "approved", reason: "Looks good" });
  assert.equal("decision" in approvalBody, false, "must NOT send unknown top-level 'decision' key");
  assert.equal(approvalBody.approval_decision.decision, "approved");
  assert.equal(approvalBody.approval_decision.granted.duration_seconds, 900);
  assert.equal(approvalBody.approval_decision.reason, "Looks good");

  // Security: ambiguous / multi-scope option sets MUST NOT be treated as binary approvals
  const multiScopeQ = {
    id: "q-multi-scope",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "always", label: "Always allow" },
        { id: "once", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    }],
  };
  assert.equal(resolveApprovalOptions(multiScopeQ), null);
  assert.equal(isApprovalQuestion(multiScopeQ), false, "multi-scope options must route to normal Question view");
  assert.throws(() => buildApprovalAnswerBody(multiScopeQ, { decision: "approved" }), /ambiguous/i);

  const durationChoiceQ = {
    id: "q-duration-choice",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "30d", label: "Allow for 30 days" },
        { id: "15m", label: "Allow 15 minutes" },
        { id: "deny", label: "Deny" },
      ],
    }],
  };
  assert.equal(resolveApprovalOptions(durationChoiceQ), null);
  assert.equal(isApprovalQuestion(durationChoiceQ), false);

  const nonApprovalPairQ = {
    id: "q-continue-stop",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "c", label: "Continue" },
        { id: "s", label: "Stop" },
      ],
    }],
  };
  assert.equal(resolveApprovalOptions(nonApprovalPairQ), null);
  assert.equal(isApprovalQuestion(nonApprovalPairQ), false);
  assert.throws(() => buildApprovalAnswerBody(nonApprovalPairQ, { decision: "approved" }), /ambiguous/i);

  const binaryApprovalQ = {
    id: "q-binary-appr",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    }],
  };
  assert.equal(isApprovalQuestion(binaryApprovalQ), true);
  const binaryBody = buildApprovalAnswerBody(binaryApprovalQ, { decision: "approved" });
  assert.deepEqual(binaryBody.answers.p.selected_option_ids, ["allow"]);

  // R2: "No limit" MUST NOT match as a deny option.
  const noLimitQ = {
    id: "q-no-limit",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "nolimit", label: "No limit" },
        { id: "15m", label: "Allow 15 minutes" },
      ],
    }],
  };
  assert.equal(resolveApprovalOptions(noLimitQ), null);
  assert.equal(isApprovalQuestion(noLimitQ), false, "No limit must route to Questions view");
  assert.throws(() => buildApprovalAnswerBody(noLimitQ, { decision: "approved" }), /ambiguous/i);

  const allowBlockQ = {
    id: "q-allow-block",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "allow", label: "Allow" },
        { id: "block", label: "Block" },
      ],
    }],
  };
  assert.equal(isApprovalQuestion(allowBlockQ), true);
  assert.deepEqual(buildApprovalAnswerBody(allowBlockQ, { decision: "declined" }).answers.p.selected_option_ids, ["block"]);

  const allowNoThanksQ = {
    id: "q-allow-no-thanks",
    host_context: { kind: "permission" },
    prompts: [{
      id: "p",
      allow_free_text: false,
      options: [
        { id: "allow", label: "Allow" },
        { id: "no", label: "No thanks" },
      ],
    }],
  };
  assert.equal(isApprovalQuestion(allowNoThanksQ), true);
  assert.deepEqual(buildApprovalAnswerBody(allowNoThanksQ, { decision: "declined" }).answers.p.selected_option_ids, ["no"]);

  const issues = [
    { id: "mo-1", status: "in_progress", project_key: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "mo-1r", status: "in_review", project_key: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "mo-2", status: "blocked_on_owner", project_key: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "mo-3", status: "in_progress", project_key: "OtherOrg/Repo", thread_key: "hq0:t-2" },
  ];
  const scopedIssues = filterIssuesByScope(issues, { scope: "thread", chatKey: "hq0:t-1" });
  const { active, waiting } = partitionScopedIssues(scopedIssues);
  assert.deepEqual(active.map((i) => i.id), ["mo-1", "mo-1r"]);
  assert.deepEqual(waiting.map((i) => i.id), ["mo-2"]);

  assert.equal(selectDefaultPillTab({ approvalCount: 1, questionCount: 2 }), "approval");
  assert.equal(selectDefaultPillTab({ approvalCount: 0, questionCount: 2 }), "input");
});

test("mo-lsmwj9 + mo-sgieg3: NativeBottomPill renders inline voice dock right of yellow Approvals and left of chevron in collapsed & expanded states", () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-1", requestKind: "command", detail: "npm test", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );

  const initialQuestions = [
    {
      id: "q-1",
      title: "Choose rollout strategy",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        {
          id: "p-1",
          prompt: "How should we roll out?",
          options: [
            { id: "canary", label: "Canary" },
            { id: "full", label: "Full" },
          ],
          allow_free_text: true,
        },
      ],
    },
  ];

  const renderPill = (overrides = {}) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore,
      voiceDockActive: true,
      initialQuestions,
      disableLiveUpdates: true,
      ...overrides,
    });
    host.flush();
    return tree;
  };

  // 1. Collapsed state (Momento 1:1 parity: collapse chevron only appears when expanded)
  const collapsedTree = renderPill();
  assert.equal(collapsedTree.props["data-expanded"], "false");
  assert.equal(collapsedTree.props["data-pill-kind"], "native");
  const collapsedBar = findOne(collapsedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  assert.ok(collapsedBar, "pill bar must render in collapsed state");
  assert.equal(collapsedBar.props.role, "tablist");
  const barChildren = collapsedBar.props.children;
  // Collapsed bar direct children order (1:1 Momento .ast-tabs): [tabs (ending with yellow Approvals), inline-voice-dock]
  assert.ok(barChildren.length >= 2);
  const approvalsBtn = barChildren[barChildren.length - 2];
  assert.equal(approvalsBtn.props["data-t3-pill-tab"], "approval");
  assert.equal(approvalsBtn.props["data-t3-pill-approval-amber"], "true");
  assert.equal(barChildren[barChildren.length - 1].props["data-t3-native-voice-dock"], "true");
  assert.equal(barChildren[barChildren.length - 1].props["data-voice-dock-active"], "true");
  assert.equal(findOne(collapsedBar, (n) => n.props?.["data-t3-pill-toggle"] === "true"), null);

  // 2. Click Approvals tab -> expanded state, inline voice dock right of Approvals and left of collapse chevron!
  approvalsBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = renderPill();
  assert.equal(expandedTree.props["data-expanded"], "true");
  const expandedBar = findOne(expandedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  const expChildren = expandedBar.props.children;
  assert.ok(expChildren.length >= 3);
  assert.equal(expChildren[expChildren.length - 3].props["data-t3-pill-tab"], "approval");
  assert.equal(expChildren[expChildren.length - 2].props["data-t3-native-voice-dock"], "true");
  assert.equal(expChildren[expChildren.length - 1].props["data-t3-pill-toggle"], "true");

  // 3. Thread switch resets expanded -> false
  renderPill({ context: { chatKey: "hq0:t-2", threadId: "t-2", environmentId: "hq0", scope: "thread" } });
  const afterSwitch = renderPill({ context: { chatKey: "hq0:t-2", threadId: "t-2", environmentId: "hq0", scope: "thread" } });
  assert.equal(afterSwitch.props["data-expanded"], "false");

  host.cleanup();
});

test("mo-lsmwj9 + mo-h1d9zw critical double-submit guard: full scrollable multi-question list renders all questions & prompts simultaneously, stops propagation, and blocks in-flight double-submit", async () => {
  const host = makeStatefulReact();
  const submittedPayloads = [];
  let resolveAnswer;
  let answerCallCount = 0;
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion(id, body) {
      answerCallCount += 1;
      submittedPayloads.push({ id, body });
      await new Promise((r) => { resolveAnswer = r; });
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
  };

  const questions = [
    {
      id: "q-multi",
      title: "First question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        {
          id: "p-1",
          prompt: "Pick an option or write Other...",
          options: [
            { id: "opt-a", label: "Option A" },
            { id: "opt-b", label: "Option B" },
          ],
          allow_free_text: true,
        },
        {
          id: "p-2",
          prompt: "Second prompt",
          options: [{ id: "opt-c", label: "Option C" }],
          allow_free_text: true,
        },
      ],
    },
    {
      id: "q-second",
      title: "Second question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        {
          id: "p-3",
          prompt: "Custom multi-line input",
          options: [],
          allow_free_text: true,
        },
      ],
    },
  ];

  const renderPill = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: questions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  // Full scrollable list renders BOTH questions AND ALL prompts simultaneously (no one-at-a-time stepper).
  const listNode = findOne(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true");
  assert.ok(listNode, "full scrollable questions list container must render");
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "back"), null, "no stepper Back button");
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next"), null, "no stepper Next button");

  const questionForms = findNodes(listNode, (n) => Boolean(n.props?.["data-t3-pill-question-id"]));
  assert.deepEqual(
    questionForms.map((f) => f.props["data-t3-pill-question-id"]),
    ["q-multi", "q-second"],
    "ALL open questions must render together in the scrollable list",
  );
  const firstForm = questionForms[0];
  const promptNodes = findNodes(firstForm, (n) => Boolean(n.props?.["data-t3-pill-prompt-id"]));
  assert.deepEqual(
    promptNodes.map((p) => p.props["data-t3-pill-prompt-id"]),
    ["p-1", "p-2"],
    "ALL prompts of a question must render together",
  );
  const submitBtn = findOne(firstForm, (n) => n.props?.["data-t3-pill-action"] === "submit");
  assert.ok(submitBtn);
  assert.equal(submitBtn.props.disabled, true, "submit disabled until all prompts answered");

  // Select Option A on prompt 1
  const optA = findOne(firstForm, (n) => n.props?.["data-t3-pill-option-id"] === "opt-a");
  let optStopped = false;
  optA.props.onClick({ preventDefault() {}, stopPropagation() { optStopped = true; } });
  assert.equal(optStopped, true);

  // Type multi-line custom input in Other... textarea on prompt 2 (already visible without clicking Next!)
  tree = renderPill();
  const p2Node = findOne(tree, (n) => n.props?.["data-t3-pill-prompt-id"] === "p-2");
  const textarea = findOne(p2Node, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  assert.ok(textarea);
  textarea.props.onChange({ target: { value: "Line 1\nLine 2" } });
  tree = renderPill();

  // Plain Enter inside textarea stops propagation to composer and does NOT submit
  let plainEnterStopped = false;
  let plainEnterPrevented = false;
  const p2After = findOne(tree, (n) => n.props?.["data-t3-pill-prompt-id"] === "p-2");
  findOne(p2After, (n) => n.props?.["data-t3-pill-free-text"] === "true").props.onKeyDown({
    key: "Enter",
    metaKey: false,
    ctrlKey: false,
    stopPropagation() { plainEnterStopped = true; },
    preventDefault() { plainEnterPrevented = true; },
  });
  assert.equal(plainEnterStopped, true, "Enter in textarea must stop propagation to T3 composer");
  assert.equal(plainEnterPrevented, false, "Plain Enter inserts newline in multi-line textarea");
  assert.equal(answerCallCount, 0);

  // Rapid double-submit (Cmd+Enter followed immediately by form onSubmit) MUST fire ONLY ONE POST
  let cmdEnterStopped = false;
  let cmdEnterPrevented = false;
  const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-multi");
  const textareaAfter = findOne(p2After, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  textareaAfter.props.onKeyDown({
    key: "Enter",
    metaKey: true,
    ctrlKey: false,
    stopPropagation() { cmdEnterStopped = true; },
    preventDefault() { cmdEnterPrevented = true; },
  });
  // Second submit while first is still in-flight!
  form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });

  assert.equal(cmdEnterStopped, true);
  assert.equal(cmdEnterPrevented, true);
  assert.equal(answerCallCount, 1, "in-flight guard MUST block duplicate submit");
  assert.deepEqual(submittedPayloads[0], {
    id: "q-multi",
    body: {
      answers: {
        "p-1": { selected_option_ids: ["opt-a"], selected_labels: ["Option A"] },
        "p-2": { selected_option_ids: [], selected_labels: [], free_text: "Line 1\nLine 2" },
      },
      answer_source: null,
    },
  });

  // Root container stops click / keyDown / keyUp propagation to T3 composer underneath
  let rootClickStopped = false;
  let rootKeyUpStopped = false;
  tree.props.onClick({ stopPropagation() { rootClickStopped = true; } });
  tree.props.onKeyUp({ stopPropagation() { rootKeyUpStopped = true; } });
  assert.equal(rootClickStopped, true);
  assert.equal(rootKeyUpStopped, true);

  resolveAnswer();
  await new Promise((r) => setTimeout(r, 0));
  host.cleanup();
});

test("mo-lsmwj9 + stack-both-pills: ComposerWidgetSlot stacks original Momento iframe pill above NativeBottomPill while keeping generic non-Momento pinned widgets", () => {
  clearSharedMomentoApiClients();
  const host = makeStatefulReact();
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  pinnedStore.pin("hq0:t-1", {
    id: "custom-html-card",
    title: "Status",
    html: "<div>OK</div>",
    height: 120,
  });
  pinnedStore.pin("hq0:t-1", {
    id: "custom-url-card",
    title: "External Tool",
    url: "https://tools.example.com/widget",
    height: 180,
  });
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [{
      widgetId: "momento-dock",
      kind: "url",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/pinned-feed?scope={scope}",
    }],
  };
  const embedStateCache = createEmbedWidgetStateCache();
  embedStateCache.set("hq0:t-1", "momento-dock", { visible: true, height: 40, expanded: false });
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "pane-1", chatKeys: ["hq0:t-1"] }]);
  const voiceDockStore = createVoiceDockStore();
  voiceDockStore.setVoiceDockActive("hq0:t-1", true);
  const hostApprovalsStore = createHostApprovalsStore();

  host.reset();
  const tree = ComposerWidgetSlot({
    React: host.React,
    jsx,
    chatKey: "hq0:t-1",
    environmentId: "hq0",
    threadId: "t-1",
    projectKey: "ThomasMcFarlane/t3-infinity",
    threadTitle: "Feature thread",
    themeStore,
    pinnedStore,
    runtimeConfigStore,
    embedStateCache,
    warmEmbedRegistry,
    voiceDockStore,
    hostApprovalsStore,
  });
  host.flush();

  assert.equal(tree.props.className, "t3-composer-widget-slot");
  assert.equal(tree.props["data-voice-join-mode"], "inline");
  // No separate external voice-dock div outside NativeBottomPill
  const externalVoiceDock = tree.props.children.find((c) => c?.key === "voice-dock");
  assert.equal(externalVoiceDock, undefined);
  // Warm embed registry receives the original Momento iframe widget and hosts the voice transcript popover when opened
  const registeredSlot = warmEmbedRegistry.getSlot("pane-1");
  assert.equal(registeredSlot.widgets.length, 1);
  assert.equal(registeredSlot.widgets[0].widgetId, "momento-dock");
  assert.equal(registeredSlot.transcriptOpen, false);

  const widgetChildren = tree.props.children[0].props.children;
  assert.equal(widgetChildren.length, 4);
  // Legacy Momento iframe placeholder stacked ABOVE NativeBottomPill
  assert.equal(widgetChildren[0].key, "embed-placeholder:momento-dock");
  assert.equal(widgetChildren[0].props.className, "t3-composer-embed-placeholder");
  assert.equal(widgetChildren[0].props["data-pill-kind"], "legacy-iframe");
  assert.equal(widgetChildren[0].props["data-t3-pill-container"], "legacy-iframe:momento-dock");
  assert.equal(widgetChildren[0].props["data-visible"], "true");

  assert.equal(widgetChildren[1].key, "native-pill:momento-dock");
  assert.equal(widgetChildren[1].type, NativeBottomPill);
  assert.equal(widgetChildren[1].props.voiceDockActive, true);

  // Activating the voice dock opens the transcript in the warm overlay layer (above any expanded iframe)
  widgetChildren[1].props.onVoiceDockKeyDown({ key: "Enter", preventDefault() {} });
  host.reset();
  const treeOpen = ComposerWidgetSlot({
    React: host.React,
    jsx,
    chatKey: "hq0:t-1",
    environmentId: "hq0",
    threadId: "t-1",
    projectKey: "ThomasMcFarlane/t3-infinity",
    threadTitle: "Feature thread",
    themeStore,
    pinnedStore,
    runtimeConfigStore,
    embedStateCache,
    warmEmbedRegistry,
    voiceDockStore,
    hostApprovalsStore,
  });
  host.flush();
  assert.equal(warmEmbedRegistry.getSlot("pane-1").transcriptOpen, true);
  assert.equal(
    treeOpen.props.children.find((c) => c?.key === "voice-transcript-popover"),
    undefined,
    "hosted pane must render VoiceTranscriptPopover in warm overlay, not inside chat pane"
  );

  assert.equal(widgetChildren[2].key, "pinned:custom-html-card");
  assert.equal(widgetChildren[3].key, "embed:hq0:t-1:custom-url-card");

  host.cleanup();
});

test("stack-both-pills: non-hosted ComposerWidgetSlot renders both legacy EmbedWidgetFrame and NativeBottomPill with distinct containers and independent visibility/expand state", () => {
  clearSharedMomentoApiClients();
  const host = makeStatefulReact();
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [{
      widgetId: "momento-dock",
      kind: "url",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/pinned-feed?scope={scope}",
    }],
  };
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  const voiceDockStore = createVoiceDockStore();
  const hostApprovalsStore = createHostApprovalsStore();

  const renderSlot = () => {
    host.reset();
    const tree = ComposerWidgetSlot({
      React: host.React,
      jsx,
      chatKey: "hq0:t-stack",
      environmentId: "hq0",
      threadId: "t-stack",
      projectKey: "ThomasMcFarlane/t3-infinity",
      threadTitle: "Stacked pills test",
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
      voiceDockStore,
      hostApprovalsStore,
    });
    host.flush();
    return tree;
  };

  let tree = renderSlot();
  let widgetChildren = tree.props.children[0].props.children;
  assert.equal(widgetChildren.length, 2);
  assert.equal(widgetChildren[0].key, "embed:default:momento-dock");
  assert.equal(widgetChildren[1].key, "native-pill:momento-dock");
  assert.equal(widgetChildren[1].type, NativeBottomPill);
  assert.notEqual(widgetChildren[0].props.onVisibilityChange, widgetChildren[1].props.onVisibilityChange);

  // Toggling native visibility does not clobber legacy visibility and vice versa
  widgetChildren[1].props.onVisibilityChange("momento-dock", true, "hq0:t-stack");
  tree = renderSlot();
  assert.equal(tree.props["data-has-visible"], "true");

  // Legacy iframe reports visible=false while native stays visible=true
  widgetChildren = tree.props.children[0].props.children;
  widgetChildren[0].props.onVisibilityChange("momento-dock", false, "hq0:t-stack");
  tree = renderSlot();
  assert.equal(tree.props["data-has-visible"], "true");

  // Render both pills independently and verify distinct data-pill-kind & independent expand state
  const nativeHost = makeStatefulReact();
  const initialQuestions = [
    {
      id: "moq-stack-1",
      title: "Compare stacked pills?",
      status: "open",
      thread_key: "hq0:t-stack",
      prompts: [
        {
          id: "p-stack-1",
          prompt: "Compare stacked pills?",
          options: [{ id: "yes", label: "Yes" }],
        },
      ],
    },
  ];
  const renderNative = () => {
    nativeHost.reset();
    const out = NativeBottomPill({
      React: nativeHost.React,
      jsx,
      widgetId: "momento-dock",
      momentoOrigin: "https://momento.dynacom.dev",
      context: {
        chatKey: "hq0:t-stack",
        environmentId: "hq0",
        threadId: "t-stack",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions,
      disableLiveUpdates: true,
      hostApprovalsStore,
    });
    nativeHost.flush();
    return out;
  };
  let nativeTree = renderNative();

  assert.equal(nativeTree.props.className.includes("t3-native-bottom-pill"), true);
  assert.equal(nativeTree.props["data-pill-kind"], "native");
  assert.equal(nativeTree.props["data-t3-pill-container"], "native:momento-dock");
  assert.equal(nativeTree.props["data-expanded"], "false");

  // Expanding legacy iframe in embedStateCache does NOT expand NativeBottomPill
  embedStateCache.set("hq0:t-stack", "momento-dock", { visible: true, height: 320, expanded: true });
  nativeTree = renderNative();
  assert.equal(nativeTree.props["data-expanded"], "false");

  // Expanding NativeBottomPill via Questions tab does NOT alter embedStateCache for the legacy iframe
  const tabBtn = findOne(nativeTree, (n) => n?.props?.["data-t3-pill-tab"] === "input");
  assert.ok(tabBtn);
  tabBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  nativeTree = renderNative();
  assert.equal(nativeTree.props["data-expanded"], "true");
  assert.equal(embedStateCache.get("hq0:t-stack", "momento-dock")?.expanded, true);

  // Collapsing legacy iframe in embedStateCache does NOT collapse NativeBottomPill
  embedStateCache.set("hq0:t-stack", "momento-dock", { visible: true, height: 40, expanded: false });
  nativeTree = renderNative();
  assert.equal(nativeTree.props["data-expanded"], "true");

  nativeHost.cleanup();
  host.cleanup();
});

test("mo-lsmwj9 + mo-h1d9zw: native-bottom-pill.css enforces min-width: 0, overflow-x: clip/hidden, dark/light Momento palette, compact widths, and animations", () => {
  const css = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /overflow-x:\s*(?:clip|hidden)/);
  assert.match(css, /var\(--background/);
  assert.match(css, /var\(--foreground/);
  assert.match(css, /var\(--border/);
  assert.match(css, /t3-np-voice-dock/);
  assert.match(css, /\.ast-tab\[data-t="approval"\]/);
  assert.match(css, /width:\s*min\(100%,\s*420px\)/);
  assert.match(css, /\.ast-shell\.is-wide\s*\{[\s\S]*?width:\s*min\(100%,\s*580px\)/);
  assert.match(css, /\.ast-shell\.is-closed\s*\{[\s\S]*?border-radius:\s*999px/);
  assert.match(css, /@keyframes\s+ast-spin\b/);
  assert.match(css, /@keyframes\s+ast-fade-in\b/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test("mo-lsmwj9 R1 fixes: host approvals invoke real responder with single-object signature, inbox snapshot is referentially stable, and thread_key/status queries are sent", async () => {
  // 1. Real-store host approval submission uses { owningChatKey, owningScope, targetChatKey, requestId, decision }
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const responderCalls = [];
  const appr = serialiseHostApproval(
    { requestId: "req-real-1", requestKind: "command", detail: "npm run build", responseCapability: "live" },
    { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
  );
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [appr],
    async (requestId, decision) => {
      responderCalls.push({ requestId, decision });
      return { _tag: "Success" };
    },
    "owner-1",
  );

  // 2. Inbox snapshot stability (useSyncExternalStore requirement)
  const snap1 = hostApprovalsStore.getApprovalsForScope("hq0:inbox", "inbox");
  const snap2 = hostApprovalsStore.getApprovalsForScope("hq0:inbox", "inbox");
  assert.strictEqual(snap1, snap2, "repeated getApprovalsForScope(inbox) calls MUST return the exact same reference");
  assert.equal(snap1.length, 1);

  host.reset();
  const tree = NativeBottomPill({
    React: host.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    hostApprovalsStore,
    initialExpanded: true,
    initialTab: "approval",
    disableLiveUpdates: true,
  });
  host.flush();

  const approveBtn = findOne(tree, (n) => n.props?.["data-t3-approval-decision"] === "accept");
  assert.ok(approveBtn);
  await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(responderCalls, [{ requestId: "req-real-1", decision: "accept" }]);
  host.cleanup();

  // 3. Thread scope merges bare-key, full-chatKey, and host_context.chat_key questions from exact-match server,
  //    and sends a single comma-separated issue status query (in_progress,in_review,blocked,blocked_on_owner).
  const requestedUrls = [];
  const exactMatchRows = [
    { id: "q-bare", title: "Bare", status: "open", thread_key: "t-99", thread_link: "t3-thread://v2/hq0/t-99", prompts: [{ id: "p1", prompt: "?", options: [{ id: "a", label: "A" }] }] },
    { id: "q-ctx", title: "Ctx", status: "open", thread_key: "other", host_context: { chat_key: "hq0:t-99" }, prompts: [{ id: "p2", prompt: "?", options: [{ id: "a", label: "A" }] }] },
    { id: "q-pref", title: "Pref", status: "open", thread_key: "hq0:t-99", prompts: [{ id: "p3", prompt: "?", options: [{ id: "a", label: "A" }] }] },
    { id: "q-other", title: "Other", status: "open", thread_key: "hq0:t-other", prompts: [{ id: "p4", prompt: "?", options: [{ id: "a", label: "A" }] }] },
  ];
  const validStatuses = new Set(["todo", "in_progress", "in_review", "blocked", "blocked_on_owner"]);
  const apiClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/api/v1/questions")) {
        const k = parsed.searchParams.get("thread_key");
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ items: exactMatchRows.filter((r) => !k || r.thread_key === k) }),
        };
      }
      if (parsed.pathname.endsWith("/api/v1/issues")) {
        const rawStatus = parsed.searchParams.get("status") ?? "";
        const statuses = rawStatus.split(",").filter(Boolean);
        const allValid = statuses.length > 0 && statuses.every((s) => validStatuses.has(s));
        return {
          ok: allValid,
          status: allValid ? 200 : 400,
          text: async () => JSON.stringify(allValid
            ? { items: [{ id: "mo-rev", status: "in_review", project: "ThomasMcFarlane/t3-infinity", title: "R" }] }
            : { error: { message: "bad status" } }),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ items: [] }) };
    },
  });
  const host2 = makeStatefulReact();
  const renderHost2 = () => {
    host2.reset();
    const tree2 = NativeBottomPill({
      React: host2.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient,
      context: {
        chatKey: "hq0:t-99",
        threadId: "t-99",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      hostApprovalsStore: null,
    });
    host2.flush();
    return tree2;
  };
  renderHost2();
  await new Promise((r) => setTimeout(r, 25));
  const afterFetchTree = renderHost2();
  const qBadge = findOne(afterFetchTree, (n) => n.props?.["data-t3-pill-tab"] === "input");
  const qCountNode = findOne(qBadge, (n) => n.type === "b");
  assert.equal(qCountNode?.props?.children, "3", "bare-key, full-chatKey, and host_context.chat_key questions must all appear");
  host2.cleanup();

  const issueUrls = requestedUrls.filter((u) => u.includes("/api/v1/issues"));
  assert.equal(issueUrls.length, 1, `expected a single comma-separated /api/v1/issues request, got: ${JSON.stringify(issueUrls)}`);
  const statusParam = new URL(issueUrls[0]).searchParams.get("status");
  assert.equal(statusParam, "in_progress,in_review,blocked,blocked_on_owner");
});

test("mo-lsmwj9 R1 fixes: stale refresh cannot resurrect answered question, selected question stays by id on prepend, and structured approval details render", async () => {
  const host = makeStatefulReact();
  let triggerRefresh;
  let pendingRefreshResolve = null;
  let refreshMode = "immediate";
  let currentData = [
    {
      id: "q-1",
      title: "First",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        { id: "p-1", prompt: "Step 1", options: [{ id: "a", label: "A" }], allow_free_text: true },
        { id: "p-2", prompt: "Step 2", options: [{ id: "b", label: "B" }], allow_free_text: true },
      ],
    },
    {
      id: "q-2",
      title: "Second",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-2a", prompt: "Q2", options: [{ id: "x", label: "X" }], allow_free_text: true }],
    },
  ];
  const postedIds = [];
  const fakeClient = {
    listQuestions() {
      if (refreshMode === "gated") {
        return new Promise((r) => { pendingRefreshResolve = r; });
      }
      return Promise.resolve(currentData);
    },
    async listIssues() { return []; },
    startLiveUpdates({ onRefresh }) {
      triggerRefresh = onRefresh;
      return () => {};
    },
    async answerQuestion(id) {
      postedIds.push(id);
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
  };

  const renderPill = (extra = {}) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: null,
      initialExpanded: true,
      initialTab: "input",
      ...extra,
    });
    host.flush();
    return tree;
  };

  let tree = renderPill();
  await new Promise((r) => setTimeout(r, 0));
  tree = renderPill();

  // Both q-1 (all prompts) and q-2 render simultaneously in the full scrollable list
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-prompt-id"] === "p-1"));
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-prompt-id"] === "p-2"));
  assert.ok(findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-2"));

  // Select option x on q-2, then prepend q-new -> q-2's draft stays intact!
  const q2FormBefore = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-2");
  findOne(q2FormBefore, (n) => n.props?.["data-t3-pill-option-id"] === "x").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();

  currentData = [
    { id: "q-new", title: "New", status: "open", thread_key: "hq0:t-1", prompts: [{ id: "p-n", prompt: "?", options: [{ id: "y", label: "Y" }], allow_free_text: true }] },
    ...currentData,
  ];
  triggerRefresh();
  await new Promise((r) => setTimeout(r, 0));
  tree = renderPill();
  const q2FormAfterPrepend = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-2");
  assert.ok(q2FormAfterPrepend, "q-2 remains in list after prepend");
  assert.match(
    findOne(q2FormAfterPrepend, (n) => n.props?.["data-t3-pill-option-id"] === "x")?.props?.className ?? "",
    /\bis-picked\b/,
    "prepend must preserve q-2 selection draft by question.id",
  );

  // Start a slow refresh BEFORE submitting q-2, then resolve it AFTER submit -> q-2 MUST NOT resurrect!
  const staleSnapshot = [...currentData];
  refreshMode = "gated";
  triggerRefresh();
  await q2FormAfterPrepend.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  assert.deepEqual(postedIds, ["q-2"]);

  pendingRefreshResolve(staleSnapshot);
  await new Promise((r) => setTimeout(r, 0));
  tree = renderPill();
  const stillHasQ2 = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === "q-2");
  assert.equal(stillHasQ2, null, "stale refresh must not resurrect answered question q-2");
  host.cleanup();

  // Structured Momento approval details render before Approve/Deny buttons
  const host3 = makeStatefulReact();
  host3.reset();
  const apprTree = NativeBottomPill({
    React: host3.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    hostApprovalsStore: null,
    initialExpanded: true,
    initialTab: "approval",
    disableLiveUpdates: true,
    initialQuestions: [{
      id: "qa-1",
      status: "open",
      thread_key: "hq0:t-1",
      title: "SSH Lease",
      approval: {
        title: "SSH lease",
        summary: "Temporary access",
        subject: { node: "hq0" },
        target: { host: "prod-db" },
        grant_scope: "thread_tree",
        expires_at: "2026-12-26T00:00:00Z",
        controls: [{ type: "duration_select", requested_secs: 86400 }],
      },
    }],
  });
  host3.flush();
  const detailsNode = findOne(apprTree, (n) => n.props?.["data-t3-approval-details"] === "true");
  assert.ok(detailsNode, "structured approval details list must render");
  const detailsText = JSON.stringify(detailsNode);
  assert.match(detailsText, /prod-db/);
  assert.match(detailsText, /hq0/);
  assert.doesNotMatch(detailsText, /thread_tree/, "Scope belongs in .mo-ap-badges, not extra <dl> rows");
  const scopeBadge = findOne(apprTree, (n) => n.props?.["data-ap-scope"] === "1");
  assert.equal(scopeBadge?.props?.children, "Thread tree");
  const expiryBadge = findOne(apprTree, (n) => n.props?.["data-ap-expiry"] === "1");
  assert.ok(expiryBadge, "expiry countdown badge must render");
  const durBadge = findOne(apprTree, (n) => n.props?.["data-t3-duration-badge"] === "qa-1");
  assert.equal(durBadge?.props?.children, "24 hr");
  host3.cleanup();
});

test("mo-lsmwj9 R2 fixes: two-option approval card shows prompt & option descriptions, acceptForSession label is 'This session', and steady refreshes do not starve", async () => {
  // 1. Two-option non-structured approval card renders prompts[0].prompt and option descriptions
  const host = makeStatefulReact();
  host.reset();
  const twoOptTree = NativeBottomPill({
    React: host.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    hostApprovalsStore: null,
    initialExpanded: true,
    initialTab: "approval",
    disableLiveUpdates: true,
    initialQuestions: [{
      id: "q-two-opt",
      status: "open",
      thread_key: "hq0:t-1",
      title: "Permission request",
      host_context: { kind: "permission" },
      prompts: [{
        id: "p",
        prompt: "Grant prod-db write access for 1 hour?",
        allow_free_text: false,
        options: [
          { id: "o0", label: "Approve", description: "Allows INSERT/UPDATE on prod-db" },
          { id: "o1", label: "Deny", description: "Keep read-only access" },
        ],
      }],
    }],
  });
  host.flush();
  const promptNode = findOne(twoOptTree, (n) => n.props?.["data-t3-approval-prompt"] === "true");
  assert.equal(promptNode?.props?.children, "Grant prod-db write access for 1 hour?");
  const optDescNode = findOne(twoOptTree, (n) => n.props?.["data-t3-approval-option-descriptions"] === "true");
  const optDescText = JSON.stringify(optDescNode);
  assert.match(optDescText, /Approve/);
  assert.match(optDescText, /Allows INSERT\/UPDATE on prod-db/);
  assert.match(optDescText, /Deny/);
  assert.match(optDescText, /Keep read-only access/);
  host.cleanup();

  // 2. Host approval button label: acceptForSession -> "This session", acceptAlways -> "Always"
  const hostStore = {
    subscribeApprovals: () => () => {},
    getApprovalsForScope: () => [
      {
        requestId: "req-sess",
        chatKey: "hq0:t-1",
        title: "Session command",
        detail: "echo session",
        canRespond: true,
        isResponding: false,
        decisions: ["accept", "acceptForSession", "decline"],
      },
      {
        requestId: "req-always",
        chatKey: "hq0:t-1",
        title: "Always command",
        detail: "echo always",
        canRespond: true,
        isResponding: false,
        decisions: ["accept", "acceptAlways", "decline"],
      },
    ],
  };
  const hostBtn = makeStatefulReact();
  hostBtn.reset();
  const hostBtnTree = NativeBottomPill({
    React: hostBtn.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    hostApprovalsStore: hostStore,
    initialExpanded: true,
    initialTab: "approval",
    disableLiveUpdates: true,
  });
  hostBtn.flush();
  const sessBtn = findOne(hostBtnTree, (n) => n.props?.["data-t3-approval-decision"] === "acceptForSession");
  const alwaysBtn = findOne(hostBtnTree, (n) => n.props?.["data-t3-approval-decision"] === "acceptAlways");
  assert.equal(sessBtn?.props?.children, "This session");
  assert.equal(alwaysBtn?.props?.children, "Always");
  hostBtn.cleanup();

  // 3. Steady refreshes faster than server latency must NOT starve updates
  let onRefresh;
  const slowClient = {
    listQuestions: () => new Promise((resolve) => {
      setTimeout(() => resolve([{
        id: "LIVE",
        title: "Live question",
        status: "open",
        thread_key: "hq0:t-1",
        prompts: [{ id: "p-live", prompt: "?", options: [{ id: "a", label: "A" }], allow_free_text: true }],
      }]), 60);
    }),
    listIssues: async () => [],
    startLiveUpdates: (opts) => {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };
  const hostLive = makeStatefulReact();
  const renderLive = () => {
    hostLive.reset();
    const t = NativeBottomPill({
      React: hostLive.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: slowClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: null,
      initialExpanded: true,
      initialTab: "input",
    });
    hostLive.flush();
    return t;
  };
  renderLive();
  for (let i = 0; i < 6; i++) {
    onRefresh();
    await new Promise((r) => setTimeout(r, 35));
  }
  const liveTree = renderLive();
  assert.ok(
    findOne(liveTree, (n) => n.props?.["data-t3-pill-question-id"] === "LIVE"),
    "LIVE question must appear even while events arrive faster than server latency",
  );
  hostLive.cleanup();
});

test("mo-1qcpsl: degraded-only mode hides 0-count tabs/chevron/popover, keeps inline voice dock, and Retry resets backoff and recovers", async () => {
  const host = makeStatefulReact();
  let shouldFail = true;
  let resetBackoffCalls = 0;
  const fakeClient = {
    resetAuthBackoff() {
      resetBackoffCalls += 1;
    },
    async listQuestions() {
      if (shouldFail) throw new Error("Failed to fetch");
      return [{
        id: "q-rec",
        title: "Recovered question",
        status: "open",
        thread_key: "hq0:t-1",
        prompts: [{ id: "p-1", prompt: "Ready?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async listIssues() {
      if (shouldFail) throw new Error("Failed to fetch");
      return [];
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = (extra = {}) => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      hostApprovalsStore: null,
      voiceDockActive: true,
      initialExpanded: true,
      ...extra,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  const degradedTree = renderPill();

  assert.equal(degradedTree.props["data-expanded"], "false", "degraded-only pill must never expand");
  assert.match(degradedTree.props.className, /\bis-collapsed\b/);
  assert.doesNotMatch(degradedTree.props.className, /\bis-expanded\b/);
  assert.equal(findOne(degradedTree, (n) => n.props?.["data-t3-pill-popover"] === "true"), null);
  assert.equal(findOne(degradedTree, (n) => n.props?.["data-t3-pill-toggle"] === "true"), null);
  assert.equal(findNodes(degradedTree, (n) => Boolean(n.props?.["data-t3-pill-tab"])).length, 0);
  assert.equal(findOne(degradedTree, (n) => n.props?.className === "t3-np-load-error"), null, "no separate stacked error box");

  const bar = findOne(degradedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  assert.ok(bar);
  assert.match(bar.props.className, /\bis-degraded\b/);
  assert.equal(bar.props["data-t3-pill-degraded"], "true");

  const statusNode = findOne(bar, (n) => n.props?.["data-t3-pill-load-error"] === "true");
  assert.ok(statusNode);
  assert.equal(statusNode.props.role, "status");
  assert.ok(findOne(statusNode, (n) => n.props?.className === "t3-np-degraded-dot"));
  const labelNode = findOne(statusNode, (n) => n.props?.className === "t3-np-degraded-label");
  assert.equal(labelNode?.props?.children, "Momento unavailable");
  assert.equal(labelNode?.props?.title, "Failed to fetch");

  const voiceDock = findOne(bar, (n) => n.props?.["data-t3-native-voice-dock"] === "true");
  assert.ok(voiceDock, "inline voice dock must remain mounted in degraded-only mode");
  assert.equal(voiceDock.props["data-voice-dock-active"], "true");

  const retryBtn = findOne(statusNode, (n) => n.props?.["data-t3-pill-retry"] === "true");
  assert.ok(retryBtn);
  assert.equal(retryBtn.props.children, "Retry");

  // Retry resets auth backoff and recovers to non-zero Momento tabs (Momento hides 0-count tabs).
  shouldFail = false;
  retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(resetBackoffCalls, 1, "Retry must call resetAuthBackoff()");
  await new Promise((r) => setTimeout(r, 10));
  const recoveredTree = renderPill();
  const recoveredTabs = findNodes(recoveredTree, (n) => Boolean(n.props?.["data-t3-pill-tab"]));
  assert.deepEqual(
    recoveredTabs.map((n) => n.props["data-t3-pill-tab"]),
    ["input"],
  );
  assert.equal(findOne(recoveredTree, (n) => n.props?.["data-t3-pill-degraded"] === "true"), null);
  // Clicking the recovered Questions tab expands the panel and renders the collapse chevron.
  recoveredTabs[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedRecoveredTree = renderPill();
  assert.ok(findOne(expandedRecoveredTree, (n) => n.props?.["data-t3-pill-toggle"] === "true"));

  host.cleanup();
});

test("mo-1qcpsl: mixed degraded + local T3 host approvals renders only Approvals tab, inline Retry Momento, voice dock, and chevron", async () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-local-1", requestKind: "command", detail: "git status", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );
  const failingClient = {
    resetAuthBackoff() {},
    async listQuestions() { throw new Error("Failed to fetch"); },
    async listIssues() { throw new Error("Failed to fetch"); },
    startLiveUpdates() { return () => {}; },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: failingClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      voiceDockActive: true,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  const mixedTree = renderPill();

  assert.equal(findOne(mixedTree, (n) => n.props?.className === "t3-np-load-error"), null, "no separate stacked error box");
  const bar = findOne(mixedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  assert.ok(bar);
  assert.equal(bar.props["data-t3-pill-degraded"], undefined);

  const tabs = findNodes(bar, (n) => Boolean(n.props?.["data-t3-pill-tab"]));
  assert.deepEqual(tabs.map((n) => n.props["data-t3-pill-tab"]), ["approval"], "0-count Momento tabs must be hidden");
  assert.equal(tabs[0].props["data-t3-pill-approval-amber"], "true");

  const retryBtn = findOne(bar, (n) => n.props?.["data-t3-pill-retry"] === "true");
  assert.ok(retryBtn);
  assert.equal(retryBtn.props["data-t3-pill-load-error"], "true");
  assert.equal(retryBtn.props.children, "Retry Momento");
  assert.equal(retryBtn.props.title, "Momento unavailable: Failed to fetch");

  assert.ok(findOne(bar, (n) => n.props?.["data-t3-native-voice-dock"] === "true"));
  assert.equal(findOne(bar, (n) => n.props?.["data-t3-pill-toggle"] === "true"), null, "collapse chevron hidden while collapsed");

  // Expanding via Approvals tab opens the Approvals popover showing the local host approval and collapse chevron.
  tabs[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = renderPill();
  assert.equal(expandedTree.props["data-expanded"], "true");
  assert.ok(findOne(expandedTree, (n) => n.props?.["data-t3-pill-toggle"] === "true"));
  assert.ok(findOne(expandedTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-local-1"));

  host.cleanup();
});

test("mo-1qcpsl: refresh failure with cached Momento items keeps items visible and shows Momento sync paused bar", async () => {
  const host = makeStatefulReact();
  let onRefresh;
  let shouldFail = false;
  const cachedClient = {
    resetAuthBackoff() {},
    async listQuestions() {
      if (shouldFail) throw new Error("Network lost");
      return [{
        id: "q-cached",
        title: "Cached question",
        status: "open",
        thread_key: "hq0:t-1",
        prompts: [{ id: "p-1", prompt: "Keep?", options: [{ id: "yes", label: "Yes" }] }],
      }];
    },
    async listIssues() {
      if (shouldFail) throw new Error("Network lost");
      return [];
    },
    startLiveUpdates(opts) {
      onRefresh = opts.onRefresh;
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: cachedClient,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  shouldFail = true;
  onRefresh();
  await new Promise((r) => setTimeout(r, 10));
  const pausedTree = renderPill();

  const errBar = findOne(pausedTree, (n) => n.props?.["data-t3-pill-load-error"] === "true");
  assert.ok(errBar, "compact sync paused banner must appear when cached items exist");
  const errTxt = findOne(errBar, (n) => n.props?.className?.includes("t3-np-load-error-text"));
  assert.equal(errTxt?.props?.children, "Momento sync paused");
  assert.equal(errTxt?.props?.title, "Network lost");
  assert.ok(findOne(errBar, (n) => n.props?.["data-t3-pill-retry"] === "true"));

  const tabs = findNodes(pausedTree, (n) => Boolean(n.props?.["data-t3-pill-tab"]));
  assert.deepEqual(tabs.map((n) => n.props["data-t3-pill-tab"]), ["input"]);
  host.cleanup();
});

test("mo-1qcpsl R1: Retry in flight stays degraded with disabled Retrying button (voice idle and active), no 0-count tabs or empty popover", async () => {
  for (const voiceDockActive of [false, true]) {
    const host = makeStatefulReact();
    let mode = "fail";
    let resolveInFlight = null;
    const fakeClient = {
      resetAuthBackoff() {},
      listQuestions() {
        if (mode === "fail") return Promise.reject(new Error("Failed to fetch"));
        if (mode === "hang") {
          return new Promise((resolve) => {
            resolveInFlight = resolve;
          });
        }
        return Promise.resolve([]);
      },
      listIssues() {
        if (mode === "fail") return Promise.reject(new Error("Failed to fetch"));
        return Promise.resolve([]);
      },
      startLiveUpdates() {
        return () => {};
      },
    };

    const renderPill = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        hostApprovalsStore: null,
        context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
        voiceDockActive,
      });
      host.flush();
      return t;
    };

    renderPill();
    await new Promise((r) => setTimeout(r, 10));
    const degradedTree = renderPill();
    assert.ok(degradedTree, `pill must render in degraded state (voice=${voiceDockActive})`);

    mode = "hang";
    const retryBtn = findOne(degradedTree, (n) => n.props?.["data-t3-pill-retry"] === "true");
    retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });

    const inFlightTree = renderPill();
    assert.ok(inFlightTree, `pill must NOT vanish while Retry is in flight (voice=${voiceDockActive})`);
    assert.equal(inFlightTree.props["data-expanded"], "false");
    assert.equal(findOne(inFlightTree, (n) => n.props?.["data-t3-pill-popover"] === "true"), null);
    assert.equal(findNodes(inFlightTree, (n) => Boolean(n.props?.["data-t3-pill-tab"])).length, 0, "no 0-count tabs while Retry is in flight");
    const bar = findOne(inFlightTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
    assert.equal(bar?.props?.["data-t3-pill-degraded"], "true");
    const inFlightRetryBtn = findOne(inFlightTree, (n) => n.props?.["data-t3-pill-retry"] === "true");
    assert.equal(inFlightRetryBtn?.props?.disabled, true);
    assert.equal(inFlightRetryBtn?.props?.children, "Retrying…");

    // Settle Retry with partial failure (questions succeed empty, issues fail) -> stale loadError clears.
    mode = "recover";
    resolveInFlight([]);
    await new Promise((r) => setTimeout(r, 10));
    const afterTree = renderPill();
    if (!voiceDockActive) {
      assert.equal(afterTree, null, "pill hides after recovering empty with voice idle");
    } else {
      assert.equal(findOne(afterTree, (n) => n.props?.["data-t3-pill-degraded"] === "true"), null);
    }
    host.cleanup();
  }
});

test("mo-1qcpsl R1: Approvals popover open -> approval resolves -> degrades -> Retry does NOT reopen empty popover", async () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-exp-1", requestKind: "command", detail: "echo hi", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
  );
  let mode = "fail";
  const fakeClient = {
    resetAuthBackoff() {},
    async listQuestions() {
      if (mode === "fail") throw new Error("Failed to fetch");
      return [];
    },
    async listIssues() {
      if (mode === "fail") throw new Error("Failed to fetch");
      return [];
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      voiceDockActive: true,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  const mixedTree = renderPill();

  // Open Approvals popover
  findOne(mixedTree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = renderPill();
  assert.equal(expandedTree.props["data-expanded"], "true");

  // Approval resolves -> drops to degraded-only mode
  hostApprovalsStore.publishThreadApprovals("hq0:t-1", [], async () => ({ _tag: "Success" }));
  renderPill();
  const degradedTree = renderPill();
  assert.equal(degradedTree.props["data-expanded"], "false");
  assert.equal(findOne(degradedTree, (n) => n.props?.["data-t3-pill-degraded"] === "true") !== null, true);

  // Retry succeeds -> popover MUST stay closed (never reopen empty)
  mode = "recover";
  const retryBtn = findOne(degradedTree, (n) => n.props?.["data-t3-pill-retry"] === "true");
  await retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const recoveredTree = renderPill();
  assert.equal(recoveredTree.props["data-expanded"], "false", "popover must NOT reopen empty after Retry");
  assert.equal(findOne(recoveredTree, (n) => n.props?.["data-t3-pill-popover"] === "true"), null);
  host.cleanup();
});

test("mo-1qcpsl R1: mixed-state Approve/Deny works while Momento is unavailable, and questions ok + issues fail clears stale loadError", async () => {
  const host = makeStatefulReact();
  const decisions = [];
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-mix-1", requestKind: "command", detail: "npm test", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async (requestId, decision) => {
      decisions.push({ requestId, decision });
      return { _tag: "Success" };
    },
  );
  let issuesFail = true;
  let questionsFail = true;
  const fakeClient = {
    resetAuthBackoff() {},
    async listQuestions() {
      if (questionsFail) throw new Error("Momento down");
      return [];
    },
    async listIssues() {
      if (issuesFail) throw new Error("Issues down");
      return [];
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderPill = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      voiceDockActive: true,
    });
    host.flush();
    return t;
  };

  renderPill();
  await new Promise((r) => setTimeout(r, 10));
  const mixedTree = renderPill();
  assert.ok(findOne(mixedTree, (n) => n.props?.["data-t3-pill-retry"] === "true"));

  // Expand Approvals and click Approve while Momento is unavailable.
  findOne(mixedTree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = renderPill();
  const approveBtn = findOne(expandedTree, (n) => n.props?.["data-t3-approval-decision"] === "accept");
  assert.ok(approveBtn);
  await approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(decisions, [{ requestId: "req-mix-1", decision: "accept" }]);

  // Partial recovery: questions succeeds, issues still fails -> stale loadError clears.
  questionsFail = false;
  issuesFail = true;
  const retryBtn = findOne(renderPill(), (n) => n.props?.["data-t3-pill-retry"] === "true");
  await retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const partialTree = renderPill();
  assert.equal(findOne(partialTree, (n) => n.props?.["data-t3-pill-load-error"] === "true"), null, "stale loadError must clear when questions succeed");
  host.cleanup();
});

test("mo-004jkk: native T3 approvals stay collapsed in pill bar and render unified structured approval card when expanded", async () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const calls = [];
  const cmdApproval = serialiseHostApproval(
    {
      requestId: "req-cmd-1",
      requestKind: "command",
      detail: "rm -rf /home/Storage/Projects/repositories/.data/tmp/cache",
      reason: "Clean build cache before running tests",
      appName: "Bash",
      fullAccessOverride: true,
      supportsFeedback: true,
      options: [
        { decision: "accept", label: "Allow once" },
        { decision: "acceptForSession", label: "Allow for session" },
        { decision: "decline", label: "Deny" },
      ],
      responseCapability: "live",
    },
    { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
  );
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [cmdApproval],
    async (requestId, decision, feedback) => {
      calls.push({ requestId, decision, feedback });
      return { _tag: "Success" };
    },
    "owner-cmd",
  );

  const renderPill = (extra = {}) => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      voiceDockActive: true,
      disableLiveUpdates: true,
      ...extra,
    });
    host.flush();
    return t;
  };

  // Collapsed pill bar must NOT render inline approval cards or decision buttons.
  const collapsedTree = renderPill({ initialExpanded: false });
  assert.equal(collapsedTree.props["data-expanded"], "false");
  assert.equal(findOne(collapsedTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-cmd-1"), null);
  assert.equal(findOne(collapsedTree, (n) => n.props?.["data-t3-approval-decision"]), null);
  const approvalChip = findOne(collapsedTree, (n) => n.props?.["data-t3-pill-tab"] === "approval");
  assert.ok(approvalChip);
  assert.equal(approvalChip.props["data-t3-pill-approval-amber"], "true");

  // Expand via clicking the yellow Approvals chip (real user flow).
  approvalChip.props.onClick({ preventDefault() {}, stopPropagation() {} });
  let expandedTree = renderPill();
  const card = findOne(expandedTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-cmd-1");
  assert.ok(card);
  // Kind badge uses clean Momento label without circular dot icon.
  const kindBadge = findOne(card, (n) => n.props?.["data-t3-approval-kind-badge"] === "true");
  assert.equal(kindBadge?.props?.children, "Command Approval");
  // S3: Generic "Command approval" title is NOT repeated verbatim below the badge; appName renders in .mo-host-ap-app.
  assert.equal(findOne(card, (n) => n.props?.className?.includes("mo-host-ap-title")), null);
  const appNode = findOne(card, (n) => n.props?.className === "mo-host-ap-app");
  assert.equal(appNode?.props?.children, "Bash");
  // Command renders in Momento <pre class="ast-code mo-host-ap-command"> and reason in .mo-host-ap-reason.
  const cmdBlock = findOne(card, (n) => n.props?.["data-t3-host-approval-command"] === "true");
  assert.ok(cmdBlock);
  assert.equal(cmdBlock.props.children.props.children, "rm -rf /home/Storage/Projects/repositories/.data/tmp/cache");
  const reasonNode = findOne(card, (n) => n.props?.className?.includes("mo-host-ap-reason"));
  assert.equal(reasonNode?.props?.children, "Clean build cache before running tests");
  // Structured <dl class="mo-ap-meta-grid"> shows App and Access.
  const detailsList = findOne(card, (n) => n.props?.["data-t3-approval-details"] === "true");
  assert.ok(detailsList);
  const detailLabels = detailsList.props.children.map((row) => row.props.children[0].props.children);
  assert.deepEqual(detailLabels, ["App", "Access"]);
  // Raw detail is NOT duplicated outside the command block when identical to command.
  assert.equal(findOne(card, (n) => n.props?.className?.includes("mo-host-ap-detail")), null);

  // Action buttons preserve item.options labels and Momento button variants.
  const acceptBtn = findOne(card, (n) => n.props?.["data-t3-approval-decision"] === "accept");
  const sessionBtn = findOne(card, (n) => n.props?.["data-t3-approval-decision"] === "acceptForSession");
  const declineBtn = findOne(card, (n) => n.props?.["data-t3-approval-decision"] === "decline");
  assert.equal(acceptBtn?.props?.children, "Allow once");
  assert.match(acceptBtn?.props?.className ?? "", /ast-btn is-primary/);
  assert.equal(sessionBtn?.props?.children, "Allow for session");
  assert.equal(sessionBtn?.props?.className, "ast-btn");
  assert.equal(declineBtn?.props?.children, "Deny");
  assert.match(declineBtn?.props?.className ?? "", /ast-btn is-danger/);

  // B1: Feedback input uses decline-only placeholder, is omitted on accept, and sent trimmed on decline.
  const feedbackInput = findOne(card, (n) => n.props?.["data-t3-approval-reason"] === "req-cmd-1");
  assert.ok(feedbackInput);
  assert.equal(feedbackInput.props.placeholder, "Reason if you deny...");
  feedbackInput.props.onChange({ target: { value: "  only clean target/  " } });
  expandedTree = renderPill({ initialExpanded: true, initialTab: "approval" });
  const updatedAccept = findOne(expandedTree, (n) => n.props?.["data-t3-approval-decision"] === "accept");
  await updatedAccept.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, [{ requestId: "req-cmd-1", decision: "accept", feedback: undefined }]);

  // Re-publish a second approval with feedback support to verify decline sends trimmed feedback.
  const cmdApproval2 = serialiseHostApproval(
    {
      requestId: "req-cmd-2",
      requestKind: "command",
      detail: "rm -rf build",
      supportsFeedback: true,
      options: [
        { decision: "accept", label: "Allow once" },
        { decision: "decline", label: "Deny" },
      ],
      responseCapability: "live",
    },
    { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
  );
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [cmdApproval2],
    async (requestId, decision, feedback) => {
      calls.push({ requestId, decision, feedback });
      return { _tag: "Success" };
    },
    "owner-cmd",
  );
  expandedTree = renderPill({ initialExpanded: true, initialTab: "approval" });
  const card2 = findOne(expandedTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-cmd-2");
  const feedbackInput2 = findOne(card2, (n) => n.props?.["data-t3-approval-reason"] === "req-cmd-2");
  feedbackInput2.props.onChange({ target: { value: "  only clean target/  " } });
  expandedTree = renderPill({ initialExpanded: true, initialTab: "approval" });
  const declineBtn2 = findOne(expandedTree, (n) => n.props?.["data-t3-approval-decision"] === "decline");
  await declineBtn2.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, [
    { requestId: "req-cmd-1", decision: "accept", feedback: undefined },
    { requestId: "req-cmd-2", decision: "decline", feedback: "only clean target/" },
  ]);

  host.cleanup();
});

test("mo-004jkk R1: preserves option warning/scope and shows unavailable notice when provider process is gone", () => {
  const host = makeStatefulReact();
  const hostApprovalsStore = createHostApprovalsStore();
  const staleApproval = serialiseHostApproval(
    {
      requestId: "req-cmd-warn",
      requestKind: "command",
      detail: "git push --force",
      options: [
        { decision: "accept", label: "Allow once" },
        {
          decision: "acceptAlways",
          label: "Always",
          scope: "project",
          warning: "Applies to all threads in this project.",
        },
        { decision: "decline", label: "Deny" },
      ],
      responseCapability: "not_resumable",
    },
    { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
  );
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [staleApproval],
    async () => ({ _tag: "Success" }),
    "owner-warn",
  );

  host.reset();
  const tree = NativeBottomPill({
    React: host.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    hostApprovalsStore,
    context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    initialExpanded: true,
    initialTab: "approval",
    disableLiveUpdates: true,
  });
  host.flush();

  const card = findOne(tree, (n) => n.props?.["data-t3-host-approval-id"] === "req-cmd-warn");
  assert.ok(card);
  // S3: Without appName, duplicate generic title "Command approval" is omitted completely.
  assert.equal(findOne(card, (n) => n.props?.className?.includes("mo-host-ap-title")), null);
  // S1: Scope suffix and tooltip + warning note rendered for acceptAlways.
  const alwaysBtn = findOne(card, (n) => n.props?.["data-t3-approval-decision"] === "acceptAlways");
  assert.ok(alwaysBtn);
  assert.equal(alwaysBtn.props.children, "Always (project)");
  assert.equal(alwaysBtn.props["data-t3-approval-scope"], "project");
  assert.equal(alwaysBtn.props.title, "Scope: project - Applies to all threads in this project.");
  assert.equal(alwaysBtn.props.disabled, true);
  const warningNode = findOne(card, (n) => n.props?.["data-t3-approval-warning-for"] === "acceptAlways");
  assert.equal(warningNode?.props?.children, "Always: Applies to all threads in this project.");
  // S2: Disabled card notice matches upstream message when canRespond === false.
  const noticeNode = findOne(card, (n) => n.props?.["data-t3-approval-unavailable"] === "true");
  assert.equal(noticeNode?.props?.children, "Provider process is gone. Interrupt or restart the run to respond.");

  host.cleanup();
});

test("mo-2qrref: duration_select helper parsing, formatting, stops, and no 60m ceiling", () => {
  assert.equal(formatDurationLabel(300), "5 min");
  assert.equal(formatDurationLabel(900), "15 min");
  assert.equal(formatDurationLabel(3600), "1 hr");
  assert.equal(formatDurationLabel(5400), "1.5 hr");
  assert.equal(formatDurationLabel(14400), "4 hr");
  assert.equal(formatDurationLabel(86400), "24 hr");
  assert.equal(formatDurationLabel(172800), "2d");
  assert.equal(formatDurationInput(900), "15m");
  assert.equal(formatDurationInput(3600), "1h");
  assert.equal(formatDurationInput(5400), "90m");
  assert.equal(formatDurationInput(86400), "24h");
  assert.equal(formatDurationInput(172800), "2d");

  assert.deepEqual(parseCustomDurationInput("45"), { ok: true, secs: 2700 });
  assert.deepEqual(parseCustomDurationInput("75"), { ok: true, secs: 4500 });
  assert.deepEqual(parseCustomDurationInput("90m"), { ok: true, secs: 5400 });
  assert.deepEqual(parseCustomDurationInput("2h"), { ok: true, secs: 7200 });
  assert.deepEqual(parseCustomDurationInput("1.5h"), { ok: true, secs: 5400 });
  assert.deepEqual(parseCustomDurationInput("1d"), { ok: true, secs: 86400 });
  assert.deepEqual(parseCustomDurationInput("30s", { minSecs: 10 }), { ok: true, secs: 30 });
  assert.equal(parseCustomDurationInput("").ok, false);
  assert.equal(parseCustomDurationInput("0").ok, false);
  assert.equal(parseCustomDurationInput("-10m").ok, false);
  assert.equal(parseCustomDurationInput("abc").ok, false);
  assert.equal(parseCustomDurationInput("10s", { minSecs: 60 }).ok, false);
  assert.equal(parseCustomDurationInput("4h", { maxSecs: 7200 }).ok, false);

  const spec = resolveDurationControlSpec({ type: "duration_select", requested_secs: 4500, allow_custom: true });
  assert.ok(spec);
  assert.equal(spec.requestedSecs, 4500);
  assert.ok(spec.stops.includes(300), "must include 5m stop");
  assert.ok(spec.stops.includes(4500), "must merge requested non-stop value 75m");
  assert.ok(spec.stops.includes(86400), "must allow sliding up to 24h (no 60m ceiling)");
  assert.equal(spec.sliderMaxSecs >= 86400, true);
  assert.equal(nearestStopIndex(spec.stops, 4500), spec.stops.indexOf(4500));

  const specMins = resolveDurationControlSpec({
    type: "duration_select",
    default_minutes: 120,
    max_minutes: 2880,
    min_minutes: 10,
    allow_custom: true,
    presets: [20, 45].map((m) => ({ minutes: m })),
  });
  assert.equal(specMins.requestedSecs, 7200);
  assert.equal(specMins.minSecs, 600);
  assert.equal(specMins.maxSecs, 172800);
  assert.ok(specMins.stops.includes(1200));
  assert.ok(specMins.stops.includes(172800));
  assert.ok(!specMins.stops.includes(300), "respects explicit min_minutes");
  assert.equal(DEFAULT_DURATION_STOPS_SECS.includes(86400), true);

  const q = {
    id: "q-dur-override",
    approval: { title: "SSH Lease", controls: [{ type: "duration_select", requested_secs: 900 }] },
  };
  const bodyDefault = buildApprovalAnswerBody(q, { decision: "approved" });
  assert.equal(bodyDefault.approval_decision.granted.duration_seconds, 900);
  const bodyOverride = buildApprovalAnswerBody(q, {
    decision: "approved",
    grantedOverrides: { duration_seconds: 14400 },
  });
  assert.equal(bodyOverride.approval_decision.granted.duration_seconds, 14400);
});

test("mo-2qrref: duration slider pre-positions, slides down and up past 60m, syncs bidirectionally with custom input, rejects invalid values, stops propagation, and submits exact duration", async () => {
  const host = makeStatefulReact();
  const submitted = [];
  const client = {
    async answerQuestion(id, body) {
      submitted.push({ id, body });
      return { ok: true };
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderWith = (questions) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host.flush();
    return tree;
  };

  const baseQ = {
    id: "q-dur-1",
    status: "open",
    thread_key: "hq0:t-1",
    title: "SSH Lease",
    approval: {
      title: "SSH lease",
      summary: "Temporary SSH access",
      controls: [{ type: "duration_select", requested_secs: 4500, allow_custom: true }], // 75m (custom non-stop)
    },
  };

  let tree = renderWith([baseQ]);
  const spec = resolveDurationControlSpec(baseQ.approval.controls[0]);
  let slider = findOne(tree, (n) => n.props?.["data-t3-duration-slider"] === "q-dur-1");
  let customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  let badge = findOne(tree, (n) => n.props?.["data-t3-duration-badge"] === "q-dur-1");
  assert.ok(slider, "duration slider must render");
  assert.ok(customInput, "custom duration input must render");
  assert.equal(slider.props.value, spec.stops.indexOf(4500), "pre-positioned at requested 75m");
  assert.equal(customInput.props.value, "75m");
  assert.equal(badge.props.children, "1h 15m");

  // Slide down below 60m (5m)
  slider.props.onChange({ target: { value: String(spec.stops.indexOf(300)) } });
  tree = renderWith([baseQ]);
  customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  badge = findOne(tree, (n) => n.props?.["data-t3-duration-badge"] === "q-dur-1");
  assert.equal(customInput.props.value, "5m");
  assert.equal(badge.props.children, "5 min");

  // Slide up past 60m (24h = 86400s) — no 60m ceiling!
  slider = findOne(tree, (n) => n.props?.["data-t3-duration-slider"] === "q-dur-1");
  slider.props.onChange({ target: { value: String(spec.stops.indexOf(86400)) } });
  tree = renderWith([baseQ]);
  customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  badge = findOne(tree, (n) => n.props?.["data-t3-duration-badge"] === "q-dur-1");
  assert.equal(customInput.props.value, "24h");
  assert.equal(badge.props.children, "24 hr");

  // Type invalid value -> shows error & disables Approve
  customInput.props.onChange({ target: { value: "bogus" } });
  tree = renderWith([baseQ]);
  const errNode = findOne(tree, (n) => n.props?.["data-t3-duration-error"] === "q-dur-1");
  let approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  assert.ok(errNode, "invalid custom input shows inline error");
  assert.equal(approveBtn.props.disabled, true, "Approve disabled while duration input invalid");

  // Type exact non-stop custom duration (e.g. 95m = 5700s) -> clears error, updates badge & keeps exact value
  customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  customInput.props.onChange({ target: { value: "95m" } });
  tree = renderWith([baseQ]);
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-duration-error"] === "q-dur-1"), null);
  badge = findOne(tree, (n) => n.props?.["data-t3-duration-badge"] === "q-dur-1");
  assert.equal(badge.props.children, "1h 35m");

  // Propagation stop check on control wrapper, slider, and custom input
  const control = findOne(tree, (n) => n.props?.["data-t3-duration-control"] === "q-dur-1");
  slider = findOne(tree, (n) => n.props?.["data-t3-duration-slider"] === "q-dur-1");
  customInput = findOne(tree, (n) => n.props?.["data-t3-duration-input"] === "q-dur-1");
  let stopped = 0;
  const fakeEvent = { stopPropagation() { stopped += 1; }, preventDefault() {} };
  control.props.onClick(fakeEvent);
  control.props.onKeyDown(fakeEvent);
  slider.props.onKeyDown(fakeEvent);
  customInput.props.onKeyDown(fakeEvent);
  assert.equal(stopped, 4);

  // Double-submit guard & exact submitted duration_seconds payload
  approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  await Promise.all([
    approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }),
    approveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }),
  ]);
  assert.equal(submitted.length, 1, "double-submit guard prevents duplicate POST");
  assert.equal(submitted[0].id, "q-dur-1");
  assert.equal(submitted[0].body.approval_decision.decision, "approved");
  assert.equal(submitted[0].body.approval_decision.granted.duration_seconds, 5700);

  host.cleanup();
});

test("mo-2qrref R1: real Momento duration_select contract (allow_custom false/true), label, bounds, and safe integer checks", () => {
  // Nit: formatDurationLabel rounding never produces "60 min" or "1h 60m"
  assert.equal(formatDurationLabel(3599), "59m 59s");
  assert.notEqual(formatDurationLabel(3599), "60 min");
  assert.equal(formatDurationLabel(7199), "1h 59m 59s");
  assert.notEqual(formatDurationLabel(7199), "1h 60m");
  assert.equal(formatDurationLabel(86399), "23h 59m 59s");
  assert.equal(formatDurationLabel(172799), "1d 23h 59m 59s");

  // S2: Huge / non-safe-integer durations report out of range, NOT "greater than 0"
  const hugeDays = parseCustomDurationInput("99999999999999999999d");
  assert.equal(hugeDays.ok, false);
  assert.match(hugeDays.error, /out of range/i);
  assert.doesNotMatch(hugeDays.error, /greater than 0/i);

  const fourHundredDigits = parseCustomDurationInput(`${"9".repeat(400)}s`);
  assert.equal(fourHundredDigits.ok, false);
  assert.match(fourHundredDigits.error, /out of range/i);
  assert.doesNotMatch(fourHundredDigits.error, /greater than 0/i);

  // Compound duration parsing
  assert.deepEqual(parseCustomDurationInput("2h 30m"), { ok: true, secs: 9000 });
  assert.deepEqual(parseCustomDurationInput("1d 2h 15m"), { ok: true, secs: 94500 });
  assert.deepEqual(parseCustomDurationInput("1h30m"), { ok: true, secs: 5400 });
  assert.equal(parseCustomDurationInput("2h 30m", { maxSecs: 7200 }).ok, false);

  // B1: Real Momento contract with allow_custom: false
  const presetOnlyControl = {
    id: "lease_duration",
    type: "duration_select",
    label: "SSH lease duration",
    options_secs: [900, 1800, 3600],
    requested_secs: 900,
    min_secs: 60,
    max_secs: 3600,
    allow_custom: false,
  };
  const presetSpec = resolveDurationControlSpec(presetOnlyControl);
  assert.equal(presetSpec.label, "SSH lease duration");
  assert.equal(presetSpec.allowCustom, false);
  assert.deepEqual(presetSpec.stops, [900, 1800, 3600], "must use ONLY options_secs when allow_custom is false");
  assert.equal(
    parseCustomDurationInput("45m", {
      minSecs: presetSpec.minSecs,
      maxSecs: presetSpec.maxSecs,
      allowCustom: false,
      allowedSecs: presetSpec.stops,
    }).ok,
    false,
    "non-preset value must be rejected when allow_custom is false",
  );
  assert.equal(validateDurationValue(2700, presetSpec) !== null, true);
  assert.equal(validateDurationValue(1800, presetSpec), null);

  // B1: Real Momento contract with allow_custom: true
  const customAllowedControl = {
    id: "lease_duration",
    type: "duration_select",
    label: "Access window",
    options_secs: [900, 1800, 3600],
    requested_secs: 900,
    min_secs: 60,
    max_secs: 14400,
    allow_custom: true,
  };
  const customSpec = resolveDurationControlSpec(customAllowedControl);
  assert.equal(customSpec.label, "Access window");
  assert.equal(customSpec.allowCustom, true);
  assert.ok(customSpec.stops.includes(300), "merged defaults include 5m");
  assert.ok(customSpec.stops.includes(14400), "merged stops go up to max_secs");
  assert.ok(!customSpec.stops.includes(21600), "stops stay within max_secs");
  assert.deepEqual(
    parseCustomDurationInput("45m", { minSecs: customSpec.minSecs, maxSecs: customSpec.maxSecs }),
    { ok: true, secs: 2700 },
  );
  assert.deepEqual(
    parseCustomDurationInput("2h 30m", { minSecs: customSpec.minSecs, maxSecs: customSpec.maxSecs }),
    { ok: true, secs: 9000 },
  );
  assert.equal(
    parseCustomDurationInput("5h", { minSecs: customSpec.minSecs, maxSecs: customSpec.maxSecs }).ok,
    false,
  );

  // S1: buildApprovalAnswerBody uses resolveDurationControlSpec so non-requested_secs alias never silently drops duration_seconds
  const legacyAliasQ = {
    id: "q-legacy-alias",
    approval: {
      title: "Lease",
      controls: [{ type: "duration_select", default_minutes: 30, allow_custom: true }],
    },
  };
  const aliasBody = buildApprovalAnswerBody(legacyAliasQ, { decision: "approved" });
  assert.equal(aliasBody.approval_decision.granted.duration_seconds, 1800);
});

test("mo-2qrref R1 UI: allow_custom false hides input, initial out-of-bounds disables Approve, state isolated per card, maxSecs enforced, and Decline sends empty granted", async () => {
  const host = makeStatefulReact();
  const submitted = [];
  const client = {
    async answerQuestion(id, body) {
      submitted.push({ id, body });
      return { ok: true };
    },
    startLiveUpdates() {
      return () => {};
    },
  };

  const renderWith = (questions) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host.flush();
    return tree;
  };

  // B1/B3: allow_custom: false hides custom input, renders control.label, only reaches options_secs
  const presetQ = {
    id: "q-preset-only",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Prod SSH",
    approval: {
      title: "Prod SSH",
      controls: [{
        id: "duration",
        type: "duration_select",
        label: "Lease window",
        options_secs: [900, 1800, 3600],
        requested_secs: 900,
        min_secs: 60,
        max_secs: 3600,
        allow_custom: false,
      }],
    },
  };
  const presetTree = renderWith([presetQ]);
  const presetControl = findOne(presetTree, (n) => n.props?.["data-t3-duration-control"] === "q-preset-only");
  assert.ok(presetControl);
  const labelNode = findOne(presetControl, (n) => n.props?.className === "mo-ap-control-label");
  assert.equal(labelNode?.props?.children, "Lease window");
  assert.equal(findOne(presetTree, (n) => n.props?.["data-t3-duration-input"] === "q-preset-only"), null, "custom input hidden when allow_custom is false");
  const presetSlider = findOne(presetTree, (n) => n.props?.["data-t3-duration-slider"] === "q-preset-only");
  assert.equal(presetSlider.props.min, 0);
  assert.equal(presetSlider.props.max, 2);

  // S3: Initial out-of-bounds requested_secs shows error and disables Approve immediately
  const hostOob = makeStatefulReact();
  const oobQ = {
    id: "q-oob",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Out of bounds",
    approval: {
      title: "Out of bounds",
      controls: [{
        id: "duration",
        type: "duration_select",
        label: "Lease",
        options_secs: [900, 1800, 3600],
        requested_secs: 7200,
        min_secs: 60,
        max_secs: 3600,
        allow_custom: true,
      }],
    },
  };
  hostOob.reset();
  const oobTree = NativeBottomPill({
    React: hostOob.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: client,
    hostApprovalsStore: null,
    context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
    initialExpanded: true,
    initialTab: "approval",
    disableLiveUpdates: true,
    initialQuestions: [oobQ],
  });
  hostOob.flush();
  assert.ok(findOne(oobTree, (n) => n.props?.["data-t3-duration-error"] === "q-oob"));
  const oobApprove = findOne(oobTree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  assert.equal(oobApprove.props.disabled, true, "Approve must be disabled for out-of-bounds initial requested_secs");
  hostOob.cleanup();

  // Mutation-caught cases 1, 2, 3: two cards, maxSecs enforced, Decline sends granted: {}
  const host2 = makeStatefulReact();
  const renderTwo = (questions) => {
    host2.reset();
    const tree = NativeBottomPill({
      React: host2.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      hostApprovalsStore: null,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "approval",
      disableLiveUpdates: true,
      initialQuestions: questions,
    });
    host2.flush();
    return tree;
  };
  const cardA = {
    id: "q-card-a",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Card A",
    approval: {
      title: "Card A",
      controls: [{
        id: "d-a",
        type: "duration_select",
        label: "Duration A",
        options_secs: [900, 1800, 3600],
        requested_secs: 900,
        min_secs: 60,
        max_secs: 3600,
        allow_custom: true,
      }],
    },
  };
  const cardB = {
    id: "q-card-b",
    status: "open",
    thread_key: "hq0:t-1",
    title: "Card B",
    approval: {
      title: "Card B",
      controls: [{
        id: "d-b",
        type: "duration_select",
        label: "Duration B",
        options_secs: [600, 1800, 7200],
        requested_secs: 1800,
        min_secs: 60,
        max_secs: 7200,
        allow_custom: true,
      }],
    },
  };

  let twoTree = renderTwo([cardA, cardB]);
  // Mutation 2: typing value above max_secs (2h > 1h max) disables Card A Approve & shows error
  const inputA = findOne(twoTree, (n) => n.props?.["data-t3-duration-input"] === "q-card-a");
  inputA.props.onChange({ target: { value: "2h" } });
  twoTree = renderTwo([cardA, cardB]);
  const domA = findOne(twoTree, (n) => n.props?.["data-t3-momento-approval-id"] === "q-card-a");
  const domB = findOne(twoTree, (n) => n.props?.["data-t3-momento-approval-id"] === "q-card-b");
  assert.ok(findOne(domA, (n) => n.props?.["data-t3-duration-error"] === "q-card-a"));
  assert.equal(findOne(domA, (n) => n.props?.["data-t3-momento-decision"] === "approved").props.disabled, true);
  // Mutation 1: Card B is completely unaffected (keeps 30m, no error, Approve enabled)
  assert.equal(findOne(domB, (n) => n.props?.["data-t3-duration-error"] === "q-card-b"), null);
  assert.equal(findOne(domB, (n) => n.props?.["data-t3-duration-badge"] === "q-card-b").props.children, "30 min");
  assert.equal(findOne(domB, (n) => n.props?.["data-t3-momento-decision"] === "approved").props.disabled, false);

  // Mutation 3: Clicking Decline on Card B sends granted: {} (never duration_seconds)
  const declineB = findOne(domB, (n) => n.props?.["data-t3-momento-decision"] === "declined");
  await declineB.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].id, "q-card-b");
  assert.equal(submitted[0].body.approval_decision.decision, "declined");
  assert.deepEqual(submitted[0].body.approval_decision.granted, {});

  host.cleanup();
  host2.cleanup();
});

test("mo-h1d9zw: 1:1 Momento visual parity (inline SVG icons, zero innerHTML, compact shell widths, full scrollable questions list, and scanHiddenChars)", async () => {
  // 1. Zero innerHTML / dangerouslySetInnerHTML anywhere in src/native-bottom-pill.mjs
  const src = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.mjs"), "utf8");
  assert.doesNotMatch(src, /\.innerHTML\b/);
  assert.doesNotMatch(src, /\bdangerouslySetInnerHTML\b/);

  // 2. scanHiddenChars flags zero-width & BiDi control chars while keeping LF/TAB
  const clean = scanHiddenChars("npm test\n\tok");
  assert.equal(clean.hasHiddenChars, false);
  const sneaky = scanHiddenChars("rm -rf \u202Ebuild\u200B");
  assert.equal(sneaky.hasHiddenChars, true);
  assert.ok(sneaky.segments.some((s) => s.kind === "hidden" && s.code === "U+202E"));
  assert.ok(sneaky.segments.some((s) => s.kind === "hidden" && s.code === "U+200B"));

  // 3. Shell width classes (.is-closed / default 420px / .is-wide 580px) + inline SVG icons in all tabs
  const host = makeStatefulReact();
  const dismissedIds = [];
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion(id) {
      dismissedIds.push(id);
      return { ok: true };
    },
  };
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-1",
    [
      serialiseHostApproval(
        { requestId: "req-hc", requestKind: "command", detail: "echo hi\u200Bworld", responseCapability: "live" },
        { chatKey: "hq0:t-1", environmentId: "hq0", threadId: "t-1", canOperate: true },
      ),
    ],
    async () => ({ _tag: "Success" }),
    "owner-hc",
  );
  const initialIssues = [
    { id: "mo-act-1", title: "Port widget", status: "in_progress", thread_key: "hq0:t-1", provider: "claude", model: "claude-opus-4-6" },
    { id: "mo-wait-1", title: "Deploy staging", status: "blocked_on_owner", thread_key: "hq0:t-1", provider: "gemini", model: "gemini-4-neon" },
  ];
  const initialQuestions = [
    {
      id: "q-list-1",
      title: "First question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-a", prompt: "Pick one", options: [{ id: "o1", label: "One" }], allow_free_text: true }],
    },
    {
      id: "q-list-2",
      title: "Second question",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [{ id: "p-b", prompt: "Pick two", options: [{ id: "o2", label: "Two" }], allow_free_text: true }],
    },
  ];

  const renderPill = (overrides = {}) => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread", projectKey: "ThomasMcFarlane/t3-infinity" },
      initialIssues,
      initialQuestions,
      disableLiveUpdates: true,
      ...overrides,
    });
    host.flush();
    return tree;
  };

  // Collapsed -> .ast-shell.is-closed, all 4 non-zero tabs have inline SVG icons
  const closedTree = renderPill({ initialExpanded: false });
  assert.equal(closedTree.props["data-pill-kind"], "native");
  const closedShell = findOne(closedTree, (n) => n.props?.className?.includes("ast-shell"));
  assert.match(closedShell.props.className, /\bis-closed\b/);
  for (const tabId of ["own", "waiting", "input", "approval"]) {
    const tabBtn = findOne(closedTree, (n) => n.props?.["data-t3-pill-tab"] === tabId);
    assert.ok(tabBtn, `tab ${tabId} must render when count > 0`);
    assert.ok(findOne(tabBtn, (n) => n.type === "svg"), `tab ${tabId} must render an inline SVG icon`);
  }

  // Click Active tab -> compact 420px shell (NOT .is-wide) + .is-fade animation + collapse SVG chevron
  findOne(closedTree, (n) => n.props?.["data-t3-pill-tab"] === "own").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const activeTree = renderPill();
  const activeShell = findOne(activeTree, (n) => n.props?.className?.includes("ast-shell"));
  assert.doesNotMatch(activeShell.props.className, /\bis-closed\b/);
  assert.doesNotMatch(activeShell.props.className, /\bis-wide\b/);
  const activePanel = findOne(activeTree, (n) => n.props?.["data-t3-pill-popover"] === "true");
  assert.match(activePanel.props.className, /\bis-fade\b/);
  const chevBtn = findOne(activeTree, (n) => n.props?.["data-t3-pill-toggle"] === "true");
  assert.ok(findOne(chevBtn, (n) => n.type === "svg"), "collapse button must render inline SVG chevron");

  // Click Questions tab -> .is-wide (580px) + full scrollable list with independent drafts & Dismiss
  findOne(activeTree, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick({ preventDefault() {}, stopPropagation() {} });
  let qTree = renderPill();
  const qShell = findOne(qTree, (n) => n.props?.className?.includes("ast-shell"));
  assert.match(qShell.props.className, /\bis-wide\b/);
  const forms = findNodes(qTree, (n) => Boolean(n.props?.["data-t3-pill-question-id"]));
  assert.equal(forms.length, 2);
  // Dismiss first question -> removes q-list-1 while q-list-2 stays visible
  const dismissFirst = findOne(forms[0], (n) => n.props?.["data-t3-pill-action"] === "dismiss");
  assert.ok(dismissFirst);
  await dismissFirst.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(dismissedIds, ["q-list-1"]);

  // Click Approvals tab -> hidden-char warning & badge render on HostApprovalCard
  findOne(qTree, (n) => n.props?.["data-t3-pill-tab"] === "approval").props.onClick({ preventDefault() {}, stopPropagation() {} });
  const apprTree = renderPill();
  const hcCard = findOne(apprTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-hc");
  assert.ok(hcCard);
  assert.ok(findOne(hcCard, (n) => n.props?.className?.includes("mo-host-ap-hidden-warning")), "hidden-char alert must render");
  assert.ok(findOne(hcCard, (n) => n.props?.["data-hidden-char"] === "U+200B"), "hidden-char badge must highlight U+200B");

  host.cleanup();
});

test("mo-h1d9zw R2 fixes (findings 2-8): canonical /p/ URLs, hidden-char scan on labels/project/thread, --ast-fill & light-on-dark-OS CSS, height animation, layout parity, and supportsFeedback gating", async () => {
  // Finding 2: canonical Momento issue URLs use /p/<owner>%2F<repo>/issues/<id> (never /projects/...)
  assert.equal(
    buildCanonicalIssueUrl("https://momento.dynacom.dev", "ThomasMcFarlane/t3-infinity", "mo-h1d9zw"),
    "https://momento.dynacom.dev/p/ThomasMcFarlane%2Ft3-infinity/issues/mo-h1d9zw",
  );
  assert.equal(
    buildCanonicalIssueUrl("https://momento.dynacom.dev/", "DynacomSolutions/Momento", "mo-123"),
    "https://momento.dynacom.dev/p/DynacomSolutions%2FMomento/issues/mo-123",
  );

  // Helper formatters match original Momento verbatim
  assert.equal(formatActionBadge("ssh_lease"), "SSH lease");
  assert.equal(formatGrantScope("same_thread"), "Same thread");
  assert.equal(formatGrantScope("one_shot"), "One-shot");
  assert.equal(formatGrantScope("thread_tree"), "Thread tree");
  const baseNow = Date.parse("2026-12-26T12:00:00Z");
  assert.equal(formatElapsedClock("2026-12-26T11:56:48Z", baseNow), "3m 12s");
  assert.equal(formatElapsedClock("2026-12-26T11:59:15Z", baseNow), "45s");
  const expLive = formatExpiryCountdown("2026-12-26T12:01:30Z", baseNow);
  assert.equal(expLive.label, "Expires in 1m 30s");
  assert.equal(expLive.urgent, true);
  assert.equal(expLive.expired, false);
  const expPast = formatExpiryCountdown("2026-12-26T11:59:00Z", baseNow);
  assert.equal(expPast.label, "Expired");
  assert.equal(expPast.expired, true);

  // Findings 4, 5, 6, 8: CSS checks (no prefers-color-scheme override, --ast-fill uses --accent not --popover, height animation, prompt weight 450)
  const cssPath = path.join(__dirname, "..", "src", "native-bottom-pill.css");
  const cssText = fs.readFileSync(cssPath, "utf8");
  assert.doesNotMatch(cssText, /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/, "CSS must NEVER override light T3 on dark OS via prefers-color-scheme");
  assert.match(cssText, /--ast-fill:\s*var\(--bg-hover,\s*var\(--accent,/);
  assert.doesNotMatch(cssText, /--ast-fill:[^\n;]*--popover/, "--ast-fill must NOT fall through to --popover");
  assert.match(cssText, /\.ast-shell\.is-height-anim/);
  assert.match(cssText, /\.ast-shell\.is-collapsing\s*>\s*\.ast-panel/);
  assert.match(cssText, /\.ast-qtitle[\s\S]*?font-weight:\s*450;/);

  // Findings 2, 3, 6, 7: Render NativeBottomPill in thread scope and verify every tab
  const host = makeStatefulReact();
  let answerCalls = 0;
  const fakeClient = {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { answerCalls += 1; return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  const hostApprovalsStore = createHostApprovalsStore();
  hostApprovalsStore.publishThreadApprovals(
    "hq0:t-r2",
    [
      serialiseHostApproval(
        {
          requestId: "req-bidi",
          requestKind: "command",
          detail: "echo ok",
          supportsFeedback: false,
          options: [
            { decision: "accept", label: "Allow" },
            { decision: "decline", label: "De\u202Eny\u200B" },
          ],
          responseCapability: "live",
        },
        {
          chatKey: "hq0:t-r2",
          environmentId: "hq0",
          threadId: "t-r2",
          projectName: "Repo\u200BName",
          threadTitle: "Thread\u202ETitle",
          canOperate: true,
        },
      ),
    ],
    async () => ({ _tag: "Success" }),
    "owner-r2",
  );

  const nowIsoMinus3m12s = new Date(Date.now() - (3 * 60 + 12) * 1000).toISOString();
  const futureExpiry = new Date(Date.now() + 90_000).toISOString();
  const expiredExpiry = new Date(Date.now() - 30_000).toISOString();

  const initialIssues = [
    {
      id: "mo-act-r2",
      title: "Implement parity",
      status: "in_progress",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      lease_thread_link: "t3-thread://v2/hq0/t-r2",
      started_at: nowIsoMinus3m12s,
      provider: "claude",
      model: "claude-opus-4-6",
    },
    {
      id: "mo-wait-r2",
      title: "Await review",
      status: "blocked_on_owner",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      lease_thread_link: "t3-thread://v2/hq0/t-r2",
      started_at: nowIsoMinus3m12s,
      provider: "gemini",
      model: "gemini-4-neon",
    },
  ];
  const initialQuestions = [
    {
      id: "q-r2-1",
      title: "Layout check",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      prompts: [
        {
          id: "p-r2-1",
          prompt: "Which strategy should we ship?",
          options: [
            { id: "opt-rec", label: "Direct port", description: "Matches Momento verbatim", recommended: true },
            { id: "opt-alt", label: "Hybrid", description: "Partial reuse" },
          ],
          allow_free_text: true,
        },
      ],
    },
    {
      id: "qa-live-r2",
      title: "SSH lease on prod-db",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      asked_by: "claude-opus-4-6",
      approval: {
        action: "ssh_lease",
        title: "SSH lease on prod-db",
        summary: "Inspect replication lag",
        reason: "Read-only diagnostic session",
        grant_scope: "same_thread",
        expires_at: futureExpiry,
        subject: { node: "hq0" },
        target: { host: "prod-db" },
        controls: [{ id: "dur", type: "duration_select", label: "Lease duration", requested_secs: 1800, min_secs: 300, max_secs: 7200, allow_custom: true }],
      },
    },
    {
      id: "qa-expired-r2",
      title: "Expired SSH lease",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      thread_key: "hq0:t-r2",
      approval: {
        action: "ssh_lease",
        title: "Expired SSH lease",
        grant_scope: "one_shot",
        expires_at: expiredExpiry,
        target: { host: "eu3" },
        controls: [],
      },
    },
  ];

  const hosts = [host];
  const renderPill = (overrides = {}) => {
    const localHost = makeStatefulReact();
    hosts.push(localHost);
    localHost.reset();
    const tree = NativeBottomPill({
      React: localHost.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      hostApprovalsStore,
      context: {
        chatKey: "hq0:t-r2",
        threadId: "t-r2",
        environmentId: "hq0",
        scope: "thread",
        projectKey: "ThomasMcFarlane/t3-infinity",
        threadTitle: "Fix R2 parity",
        threadTitles: { "hq0:t-r2": "Fix R2 parity" },
      },
      initialIssues,
      initialQuestions,
      disableLiveUpdates: true,
      ...overrides,
    });
    localHost.flush();
    return tree;
  };

  // A. Questions tab: description nested inside .ast-qopt-label, Recommended sibling in .ast-qopt-text, attach + mic buttons, T3 link in thread scope
  const qTree = renderPill({ initialExpanded: true, initialTab: "input" });
  const recOpt = findOne(qTree, (n) => n.props?.["data-t3-pill-option-id"] === "opt-rec");
  assert.ok(recOpt);
  assert.equal(recOpt.props.role, "radio");
  const optText = findOne(recOpt, (n) => n.props?.className === "ast-qopt-text");
  const optLabel = findOne(optText, (n) => n.props?.className === "ast-qopt-label");
  assert.ok(findOne(optLabel, (n) => n.props?.className?.includes("ast-qopt-desc")), "option description MUST live inside .ast-qopt-label (under label)");
  assert.ok(findOne(optText, (n) => n.props?.className === "ast-qopt-rec"), "Recommended badge MUST be sibling inside .ast-qopt-text");
  assert.equal(findOne(optLabel, (n) => n.props?.className === "ast-qopt-rec"), null, "Recommended badge must not be inside .ast-qopt-label");
  assert.equal(findOne(qTree, (n) => n.props?.["data-t3-composer-attach"] === "true"), null, "Dead attach button must not be rendered");
  assert.equal(findOne(qTree, (n) => n.props?.["data-t3-composer-voice"] === "true"), null, "Dead voice button must not be rendered");
  assert.ok(findOne(qTree, (n) => n.props?.["data-t3-pill-open-thread"] === "true"), "T3 thread link must render in thread scope");

  // B. Approvals tab:
  const apprTree = renderPill({ initialExpanded: true, initialTab: "approval" });
  // Finding 3: hidden chars scanned on button label, projectName, and threadTitle
  const bidiCard = findOne(apprTree, (n) => n.props?.["data-t3-host-approval-id"] === "req-bidi");
  assert.ok(bidiCard);
  assert.ok(findOne(bidiCard, (n) => n.props?.className?.includes("mo-host-ap-hidden-warning")), "hidden-char alert must fire for label/project/thread");
  const declineBtn = findOne(bidiCard, (n) => n.props?.["data-t3-approval-decision"] === "decline");
  assert.ok(findOne(declineBtn, (n) => n.props?.["data-hidden-char"] === "U+202E"), "button label must visibly flag U+202E");
  assert.ok(findOne(declineBtn, (n) => n.props?.["data-hidden-char"] === "U+200B"), "button label must visibly flag U+200B");
  const projectNameSpan = findOne(bidiCard, (n) => n.props?.className === "ast-meta-project-name");
  assert.ok(findOne(projectNameSpan, (n) => n.props?.["data-hidden-char"] === "U+200B"), "projectName must be scanned for hidden chars");
  const threadNameSpan = findOne(bidiCard, (n) => n.props?.className?.includes("mo-host-ap-thread"));
  assert.ok(findOne(threadNameSpan, (n) => n.props?.["data-hidden-char"] === "U+202E"), "threadTitle must be scanned for hidden chars");
  // Finding 7: supportsFeedback === false hides deny-reason box even with decline option present
  assert.equal(findOne(bidiCard, (n) => n.props?.["data-t3-approval-reason"] === "req-bidi"), null, "deny-reason input must be gated on supportsFeedback");
  // Finding 6: T3 thread link renders in thread scope on HostApprovalCard
  assert.ok(findOne(bidiCard, (n) => n.props?.["data-t3-pill-open-thread"] === "true"), "HostApprovalCard must show T3 thread link in thread scope");

  // Finding 6: Momento live SSH approval card
  const liveCard = findOne(apprTree, (n) => n.props?.["data-t3-momento-approval-id"] === "qa-live-r2");
  assert.ok(liveCard);
  const metaTitle = findOne(liveCard, (n) => n.props?.className === "ast-qmeta-title");
  assert.equal(metaTitle?.props?.children, "SSH lease on prod-db", "header title must show card title, not badge");
  const actionBadge = findOne(liveCard, (n) => n.props?.className === "mo-ap-badge is-action");
  assert.equal(actionBadge?.props?.children, "SSH lease");
  const scopeBadge = findOne(liveCard, (n) => n.props?.["data-ap-scope"] === "1");
  assert.equal(scopeBadge?.props?.children, "Same thread");
  const expiryBadge = findOne(liveCard, (n) => n.props?.["data-ap-expiry"] === "1");
  assert.match(String(expiryBadge?.props?.children ?? ""), /^Expires in /);
  const dlNode = findOne(liveCard, (n) => n.props?.["data-t3-approval-details"] === "true");
  const dlLabels = dlNode.props.children.map((row) => row.props.children[0].props.children);
  assert.deepEqual(dlLabels, ["Asked by", "Node", "Host"], "metadata <dl> must NOT include extra Action/Scope/Duration/Expires rows");
  assert.ok(findOne(liveCard, (n) => n.props?.["data-t3-duration-slider"] === "qa-live-r2"), "mo-2qrref slider preserved");
  assert.ok(findOne(liveCard, (n) => n.props?.["data-t3-duration-input"] === "qa-live-r2"), "mo-2qrref custom input preserved");
  assert.ok(findOne(liveCard, (n) => n.props?.["data-t3-pill-open-thread"] === "true"), "Momento approval shows T3 link in thread scope");

  // Finding 6: Expired Momento approval disables Approve and blocks submission
  const expCard = findOne(apprTree, (n) => n.props?.["data-t3-momento-approval-id"] === "qa-expired-r2");
  assert.ok(expCard);
  const expBadge = findOne(expCard, (n) => n.props?.["data-ap-expiry"] === "1");
  assert.equal(expBadge?.props?.children, "Expired");
  assert.match(expBadge?.props?.className ?? "", /\bis-expired\b/);
  const expApproveBtn = findOne(expCard, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  assert.equal(expApproveBtn?.props?.disabled, true, "Approve button MUST be disabled when expired");
  await expApproveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(answerCalls, 0, "expired approval must NOT call answerQuestion on approve");

  // C. Active tab: /p/ URLs, project/thread line in thread scope, seconds in elapsed clock, T3 links
  const ownTree = renderPill({ initialExpanded: true, initialTab: "own" });
  const ownLinks = findNodes(ownTree, (n) => n.type === "a" && n.props?.className?.includes("mo-icon-link-momento"));
  assert.ok(ownLinks.length >= 2, "Active header and row must link to Momento");
  for (const link of ownLinks) {
    assert.equal(link.props.href, "https://momento.dynacom.dev/p/ThomasMcFarlane%2Ft3-infinity/issues/mo-act-r2");
  }
  assert.ok(findOne(ownTree, (n) => n.props?.className?.includes("ast-step-meta-line")), "Active row must render project/thread meta line in thread scope");
  const ownT3Links = findNodes(ownTree, (n) => n.props?.["data-t3-pill-open-thread"] === "true");
  assert.ok(ownT3Links.length >= 2, "Active header and row must render T3 thread link in thread scope");
  const ownTime = findOne(ownTree, (n) => n.type === "time");
  assert.match(String(ownTime?.props?.children ?? ""), /^\d+m \d+s$|^\d+s$/, "elapsed time must include seconds");

  // D. Waiting tab: /p/ URL + T3 link in thread scope
  const waitTree = renderPill({ initialExpanded: true, initialTab: "waiting" });
  const waitMomentoLink = findOne(waitTree, (n) => n.type === "a" && n.props?.className?.includes("mo-icon-link-momento"));
  assert.equal(waitMomentoLink?.props?.href, "https://momento.dynacom.dev/p/ThomasMcFarlane%2Ft3-infinity/issues/mo-wait-r2");
  assert.ok(findOne(waitTree, (n) => n.props?.["data-t3-pill-open-thread"] === "true"), "Waiting row must render T3 thread link in thread scope");

  for (const h of hosts) h.cleanup();
});

test("mo-h1d9zw R2: pod_raise resource approval visibly displays Memory and CPU controls and deduplicates Pod/Namespace rows", () => {
  const localHost = makeStatefulReact();
  const podRaiseQuestion = {
    id: "qa-pod-raise",
    title: "Raise pod resources",
    asked_by: "worker-hq0",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-1",
    approval: {
      action: "pod_raise",
      title: "Raise pod resources",
      summary: "Raise memory and CPU limits for build pod",
      subject: { pod: "t3-agent-1", namespace: "agents" },
      target: { pod: "t3-agent-1", namespace: "agents" },
      controls: [
        { type: "memory_slider", requested_bytes: 17179869184 },
        { type: "cpu_slider", requested_milli: 4000 },
      ],
    },
  };
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [podRaiseQuestion]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  localHost.reset();
  const tree = NativeBottomPill({
    React: localHost.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: fakeClient,
    context: {
      chatKey: "hq0:t-1",
      threadId: "t-1",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      scope: "thread",
    },
    initialIssues: [],
    initialQuestions: [podRaiseQuestion],
    disableLiveUpdates: true,
    initialExpanded: true,
    initialTab: "approval",
  });
  localHost.flush();

  const card = findOne(tree, (n) => n.props?.["data-t3-momento-approval-id"] === "qa-pod-raise");
  assert.ok(card);
  const dlNode = findOne(card, (n) => n.props?.["data-t3-approval-details"] === "true");
  assert.ok(dlNode);
  const pairs = dlNode.props.children.map((row) => [row.props.children[0].props.children, row.props.children[1].props.children]);
  assert.deepEqual(pairs, [
    ["Asked by", "worker-hq0"],
    ["Pod", "t3-agent-1"],
    ["Namespace", "agents"],
    ["Memory", "16 GiB"],
    ["CPU", "4000m"],
  ]);
  localHost.cleanup();
});

test("mo-h1d9zw R3: pod_exec preserves differing target.pod as Target pod and always shows granted controls Memory/CPU", () => {
  const localHost = makeStatefulReact();
  const podExecQuestion = {
    id: "qa-pod-exec",
    title: "Exec into postgres-primary-0",
    asked_by: "worker-hq0",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-1",
    approval: {
      action: "pod_exec",
      title: "Exec into postgres-primary-0",
      summary: "Run pg_isready on postgres-primary-0",
      subject: { pod: "agent-run-caller", namespace: "agents" },
      target: { pod: "postgres-primary-0", namespace: "databases", memory: "8 GiB" },
      controls: [
        { type: "memory_slider", requested_bytes: 68719476736 },
        { type: "cpu_slider", requested_milli: 8000 },
      ],
    },
  };
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [podExecQuestion]; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };
  localHost.reset();
  const tree = NativeBottomPill({
    React: localHost.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: fakeClient,
    context: {
      chatKey: "hq0:t-1",
      threadId: "t-1",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      scope: "thread",
    },
    initialIssues: [],
    initialQuestions: [podExecQuestion],
    disableLiveUpdates: true,
    initialExpanded: true,
    initialTab: "approval",
  });
  localHost.flush();

  const card = findOne(tree, (n) => n.props?.["data-t3-momento-approval-id"] === "qa-pod-exec");
  assert.ok(card);
  const dlNode = findOne(card, (n) => n.props?.["data-t3-approval-details"] === "true");
  assert.ok(dlNode);
  const pairs = dlNode.props.children.map((row) => [row.props.children[0].props.children, row.props.children[1].props.children]);
  assert.deepEqual(pairs, [
    ["Asked by", "worker-hq0"],
    ["Pod", "agent-run-caller"],
    ["Namespace", "agents"],
    ["Target pod", "postgres-primary-0"],
    ["Target namespace", "databases"],
    ["Memory", "8 GiB"],
    ["Memory", "64 GiB"],
    ["CPU", "8000m"],
  ]);
  localHost.cleanup();
});
