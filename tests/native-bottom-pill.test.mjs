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
  validateMomentoOrigin,
  validateQuestionDrafts,
} from "../src/momento-api-client.mjs";
import {
  NativeBottomPill,
  clearSharedMomentoApiClients,
  selectDefaultPillTab,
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

    // 403 refusal permanently blocks subsequent exchanges
    const refusedClient = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      fetchImpl,
      tokenExchangeImpl: async () => {
        const err = new Error("Forbidden");
        err.status = 403;
        throw err;
      },
    });
    await assert.rejects(() => refusedClient.ensureToken(), /Forbidden/);
    assert.equal(refusedClient.getAuthState().refused, true);
    await assert.rejects(() => refusedClient.ensureToken(), /refused/i);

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
  assert.equal(approvalBody.decision.decision, "approved");
  assert.equal(approvalBody.decision.granted.duration_seconds, 900);
  assert.equal(approvalBody.decision.reason, "Looks good");

  const issues = [
    { id: "mo-1", status: "in_progress", project_key: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "mo-2", status: "blocked_on_owner", project_key: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:t-1" },
    { id: "mo-3", status: "in_progress", project_key: "OtherOrg/Repo", thread_key: "hq0:t-2" },
  ];
  const scopedIssues = filterIssuesByScope(issues, { scope: "thread", chatKey: "hq0:t-1" });
  const { active, waiting } = partitionScopedIssues(scopedIssues);
  assert.deepEqual(active.map((i) => i.id), ["mo-1"]);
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

  // 1. Collapsed state
  const collapsedTree = renderPill();
  assert.equal(collapsedTree.props["data-expanded"], "false");
  const collapsedBar = findOne(collapsedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  assert.ok(collapsedBar, "pill bar must render in collapsed state");
  const barChildren = collapsedBar.props.children;
  // Bar children order: [tabs (ending with yellow Approvals), inline-voice-dock, chevron]
  assert.equal(barChildren.length, 3);
  const tabsChildren = barChildren[0].props.children;
  const approvalsBtn = tabsChildren[tabsChildren.length - 1];
  assert.equal(approvalsBtn.props["data-t3-pill-tab"], "approval");
  assert.equal(approvalsBtn.props["data-t3-pill-approval-amber"], "true");
  assert.equal(barChildren[1].props["data-t3-native-voice-dock"], "true");
  assert.equal(barChildren[1].props["data-voice-dock-active"], "true");
  assert.equal(barChildren[2].props["data-t3-pill-toggle"], "true");

  // 2. Click chevron -> expanded state, SAME inline voice dock placement!
  barChildren[2].props.onClick({ preventDefault() {}, stopPropagation() {} });
  const expandedTree = renderPill();
  assert.equal(expandedTree.props["data-expanded"], "true");
  const expandedBar = findOne(expandedTree, (n) => n.props?.["data-t3-pill-bar"] === "true");
  const expChildren = expandedBar.props.children;
  assert.equal(expChildren.length, 3);
  assert.equal(expChildren[0].props.children.at(-1).props["data-t3-pill-tab"], "approval");
  assert.equal(expChildren[1].props["data-t3-native-voice-dock"], "true");
  assert.equal(expChildren[2].props["data-t3-pill-toggle"], "true");

  // 3. Thread switch resets expanded -> false
  renderPill({ context: { chatKey: "hq0:t-2", threadId: "t-2", environmentId: "hq0", scope: "thread" } });
  const afterSwitch = renderPill({ context: { chatKey: "hq0:t-2", threadId: "t-2", environmentId: "hq0", scope: "thread" } });
  assert.equal(afterSwitch.props["data-expanded"], "false");

  host.cleanup();
});

test("mo-lsmwj9 critical double-submit guard (05:05 ICT repro): Back/Next/Submit, option & Other... custom input ONLY POST to Momento, stop propagation, and block in-flight double-submit", async () => {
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
  // Verify Back / Next / Submit buttons exist
  const backBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "back");
  const nextBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next");
  const submitBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit");
  assert.ok(backBtn && nextBtn && submitBtn);
  assert.equal(backBtn.props.disabled, true);
  assert.equal(nextBtn.props.disabled, false);
  assert.equal(submitBtn.props.disabled, true, "submit disabled until all prompts answered");

  // Select Option A on prompt 1
  const optA = findOne(tree, (n) => n.props?.["data-t3-pill-option-id"] === "opt-a");
  let optStopped = false;
  optA.props.onClick({ preventDefault() {}, stopPropagation() { optStopped = true; } });
  assert.equal(optStopped, true);

  // Navigate Next -> prompt 2 -> Back -> prompt 1 -> Next -> prompt 2
  tree = renderPill();
  findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-prompt-id"])?.props?.["data-t3-pill-prompt-id"], "p-2");

  findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "back").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();
  assert.equal(findOne(tree, (n) => n.props?.["data-t3-pill-prompt-id"])?.props?.["data-t3-pill-prompt-id"], "p-1");

  findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next").props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = renderPill();

  // Type multi-line custom input in Other... textarea on prompt 2
  const textarea = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  assert.ok(textarea);
  textarea.props.onChange({ target: { value: "Line 1\nLine 2" } });
  tree = renderPill();

  // Plain Enter inside textarea stops propagation to composer and does NOT submit
  let plainEnterStopped = false;
  let plainEnterPrevented = false;
  findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true").props.onKeyDown({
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
  const textareaAfter = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  const form = findOne(tree, (n) => n.type === "form");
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

test("mo-lsmwj9: ComposerWidgetSlot renders NativeBottomPill for Momento (zero iframe) while keeping generic non-Momento pinned widgets", () => {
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

  assert.equal(tree.props["data-voice-join-mode"], "inline");
  // No separate external voice-dock div outside NativeBottomPill
  const externalVoiceDock = tree.props.children.find((c) => c?.key === "voice-dock");
  assert.equal(externalVoiceDock, undefined);
  // Warm embed registry receives ZERO Momento iframes and transcriptOpen=false (no duplicate popover)
  const registeredSlot = warmEmbedRegistry.getSlot("pane-1");
  assert.equal(registeredSlot.widgets.length, 0);
  assert.equal(registeredSlot.transcriptOpen, false);

  const widgetChildren = tree.props.children[0].props.children;
  assert.equal(widgetChildren.length, 3);
  assert.equal(widgetChildren[0].type, NativeBottomPill);
  assert.equal(widgetChildren[0].props.voiceDockActive, true);
  assert.equal(widgetChildren[1].key, "pinned:custom-html-card");
  assert.equal(widgetChildren[2].key, "embed:hq0:t-1:custom-url-card");

  host.cleanup();
});

test("mo-lsmwj9: native-bottom-pill.css enforces min-width: 0, overflow-x: clip/hidden, and dark/light CSS variables", () => {
  const css = fs.readFileSync(path.join(__dirname, "../src/native-bottom-pill.css"), "utf8");
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /overflow-x:\s*(?:clip|hidden)/);
  assert.match(css, /var\(--background\)/);
  assert.match(css, /var\(--foreground\)/);
  assert.match(css, /var\(--border\)/);
  assert.match(css, /t3-np-voice-dock/);
  assert.match(css, /t3-np-chip-approval\.is-amber/);
});
