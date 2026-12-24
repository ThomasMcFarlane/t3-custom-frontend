import assert from "node:assert/strict";
import test from "node:test";
import {
  RIGHT_PANELS_STORAGE_KEY,
  RightPanelSurfaceFrame,
  WIDGET_PROTOCOL,
  buildRightPanelContextMessage,
  createRightPanelSurfaceIcon,
  extractRightPanelsFromPayload,
  filterRightPanelsByScope,
  getRightPanelIconComponent,
  handleRightPanelMessage,
  loadRightPanelsFromGlobals,
  mergeRightPanelLists,
  resolveRightPanelIconUrl,
  resolveRightPanelUrl,
  validateRightPanelEntry,
} from "../src/right-panel-slot.mjs";
import {
  buildComposerResultMessage,
  claimComposerMessageEvent,
  expandWidgetUrlTemplate,
} from "../src/t3-composer-bridge.mjs";
import { HOST_THEME_CSS_VARS, buildEmbedUrl, createPinnedWidgetStore, createThemeStore, readHostThemeCssVars } from "../src/composer-widget-slot.mjs";

test("validateRightPanelEntry accepts valid descriptors and rejects unsafe inputs", () => {
  const valid = validateRightPanelEntry({
    id: "tasks",
    title: "Tasks",
    icon: "list",
    url: "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    scopes: ["inbox", "project", "thread", "invalid"],
  });
  assert.deepEqual(valid, {
    id: "tasks",
    title: "Tasks",
    icon: "list",
    url: "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    scopes: ["inbox", "project", "thread"],
  });

  assert.equal(validateRightPanelEntry({ id: "", url: "https://widgets.example.com/panel" }), null);
  assert.equal(validateRightPanelEntry({ id: "bad", url: "javascript:alert(1)" }), null);
  assert.equal(validateRightPanelEntry(null), null);
});

test("extractRightPanelsFromPayload and mergeRightPanelLists deduplicate by id", () => {
  const extracted = extractRightPanelsFromPayload({
    rightPanels: [
      { id: "a", title: "A1", url: "https://widgets.example.com/a1" },
    ],
    defaultRightPanels: [
      { id: "a", title: "A2", url: "https://widgets.example.com/a2" },
      { id: "b", title: "B", url: "https://widgets.example.com/b" },
    ],
  });
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].title, "A2");
  assert.equal(extracted[1].id, "b");

  const merged = mergeRightPanelLists(extracted, [
    { id: "b", title: "B-override", url: "https://widgets.example.com/b2" },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].title, "B-override");
});

test("loadRightPanelsFromGlobals merges window.__T3_INFINITY_CONFIG__ and localStorage", () => {
  const storage = new Map([
    [
      RIGHT_PANELS_STORAGE_KEY,
      JSON.stringify([
        { id: "local", title: "Local Panel", url: "https://widgets.example.com/local" },
      ]),
    ],
  ]);
  const panels = loadRightPanelsFromGlobals({
    windowImpl: {
      __T3_INFINITY_CONFIG__: {
        rightPanels: [
          { id: "global", title: "Global Panel", url: "https://widgets.example.com/global" },
        ],
      },
    },
    storageImpl: { getItem: (k) => storage.get(k) ?? null },
  });
  assert.deepEqual(panels.map((p) => p.id), ["global", "local"]);
});

test("expandWidgetUrlTemplate and resolveRightPanelUrl expand all panel placeholders", () => {
  const url = expandWidgetUrlTemplate(
    "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    {
      scope: "project",
      project: "org/repo",
      threadId: "thr-123",
      theme: "light",
      origin: "https://app.example.com",
    },
  );
  assert.equal(
    url,
    "https://widgets.example.com/embed/panel?scope=project&project=org%2Frepo&thread=thr-123&theme=light&parentOrigin=https%3A%2F%2Fapp.example.com",
  );

  const resolved = resolveRightPanelUrl(
    {
      id: "panel",
      title: "Panel",
      url: "https://widgets.example.com/embed/panel?scope={scope}&theme={theme}&parentOrigin={origin}",
    },
    { scope: "inbox", theme: "dark", origin: "https://app.example.com" },
  );
  assert.equal(resolved.origin, "https://widgets.example.com");
  assert.ok(resolved.url.includes("scope=inbox"));
  assert.ok(resolved.url.includes("theme=dark"));
});

test("filterRightPanelsByScope respects optional scopes array", () => {
  const panels = [
    { id: "all", title: "All", url: "https://widgets.example.com/all" },
    { id: "inbox-only", title: "Inbox", url: "https://widgets.example.com/in", scopes: ["inbox"] },
    { id: "thread-only", title: "Thread", url: "https://widgets.example.com/th", scopes: ["thread"] },
  ];
  assert.deepEqual(filterRightPanelsByScope(panels, "inbox").map((p) => p.id), ["all", "inbox-only"]);
  assert.deepEqual(filterRightPanelsByScope(panels, "thread").map((p) => p.id), ["all", "thread-only"]);
  assert.deepEqual(filterRightPanelsByScope(panels, "project").map((p) => p.id), ["all"]);
});

test("buildRightPanelContextMessage emits full t3.widget.v1 context payload", () => {
  const msg = buildRightPanelContextMessage({
    widgetId: "tasks",
    scope: "project",
    projectKey: "org/repo",
    threadId: "thr-1",
    theme: "light",
    cssVars: { "--card": "#fff" },
  });
  assert.deepEqual(msg, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_context",
    widgetId: "tasks",
    scope: "project",
    projectKey: "org/repo",
    project: "org/repo",
    threadId: "thr-1",
    theme: "light",
    expanded: true,
    cssVars: { "--card": "#fff" },
  });
});

test("handleRightPanelMessage verifies origin/source and handles ready, state, open_thread, composer_submit", async () => {
  const posted = [];
  const iframe = { contentWindow: { postMessage: (data, origin) => posted.push({ data, origin }) } };
  const ctx = buildRightPanelContextMessage({ widgetId: "tasks", scope: "thread", projectKey: "org/repo", threadId: "thr-1", theme: "dark" });

  // Wrong origin rejected
  const rejected = await handleRightPanelMessage(
    {
      origin: "https://evil.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready" },
    },
    { iframe, expectedOrigin: "https://widgets.example.com", widgetId: "tasks", getContext: () => ctx },
  );
  assert.equal(rejected, false);
  assert.equal(posted.length, 0);

  // Ready posts context
  const readyOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready" },
    },
    { iframe, expectedOrigin: "https://widgets.example.com", widgetId: "tasks", getContext: () => ctx },
  );
  assert.equal(readyOk, true);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].data.type, "t3:widget_context");

  // State callback invoked
  let seenState = null;
  const stateOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", title: "Tasks (3)" },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      onState: (d) => { seenState = d; },
    },
  );
  assert.equal(stateOk, true);
  assert.equal(seenState.title, "Tasks (3)");

  // Composer submit delegates to deliverComposerMessage signature and posts t3:composer_result ack
  const submitted = [];
  const submitOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:composer_submit",
        requestId: "answer-moq-1",
        text: "Hello",
        mode: "append",
        threadId: "thr-target",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      chatKey: "hq0:thr-1",
      composerDeliver: async (payload) => {
        submitted.push(payload);
        return { ok: true, action: payload.action };
      },
    },
  );
  assert.equal(submitOk, true);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].action, "send");
  assert.equal(submitted[0].owningChatKey, "hq0:thr-1");
  assert.equal(submitted[0].data.text, "Hello");
  assert.equal(submitted[0].data.threadId, "thr-target");
  assert.deepEqual(posted.at(-1), {
    origin: "https://widgets.example.com",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_result",
      requestId: "answer-moq-1",
      ok: true,
      action: "send",
    },
  });

  // t3:send_message and t3:draft_message also route and ack with protocol: t3.widget.v1
  const draftOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:draft_message",
        requestId: "draft-1",
        text: "Draft reply",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      chatKey: "hq0:thr-1",
      composerDeliver: async (payload) => ({ ok: true, action: payload.action }),
    },
  );
  assert.equal(draftOk, true);
  assert.deepEqual(posted.at(-1).data, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:composer_result",
    requestId: "draft-1",
    ok: true,
    action: "draft",
  });

  // t3:open_thread invokes handler with exact target and posts t3:open_thread_result
  const opened = [];
  const openOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_thread",
        requestId: "open-1",
        environmentId: "hq0",
        threadId: "thr-target",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      openThreadHandler: (target) => {
        opened.push(target);
        return { ok: true };
      },
    },
  );
  assert.equal(openOk, true);
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: "thr-target" }]);
  assert.deepEqual(posted.at(-1).data, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:open_thread_result",
    requestId: "open-1",
    ok: true,
  });

  // Fail-closed checks: missing iframe, wrong source, and missing expectedOrigin all reject.
  const otherWin = { postMessage() {} };
  const validEvent = {
    origin: "https://widgets.example.com",
    source: iframe.contentWindow,
    data: { protocol: WIDGET_PROTOCOL, type: "t3:composer_submit", requestId: "sec-1", text: "Hi" },
  };
  const postedBefore = posted.length;
  assert.equal(await handleRightPanelMessage(validEvent, { iframe: null, expectedOrigin: "https://widgets.example.com" }), false);
  assert.equal(await handleRightPanelMessage({ ...validEvent, source: otherWin }, { iframe, expectedOrigin: "https://widgets.example.com" }), false);
  assert.equal(await handleRightPanelMessage(validEvent, { iframe, expectedOrigin: null }), false);
  assert.equal(posted.length, postedBefore);

  // Bare threadId in t3:composer_submit resolves through resolveThreadId in real deliverComposerMessage.
  const resolvedCalls = [];
  const sentArgs = [];
  const realDeliveryOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:composer_submit",
        requestId: "bare-thr-1",
        text: "Answer for bare thread",
        threadId: "thr-bare",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      chatKey: "hq0:thr-bare",
      resolveThreadId: (tid) => {
        resolvedCalls.push(tid);
        return `hq0:${tid}`;
      },
      composerBridge: {
        hasSeenSendId: () => false,
        send(args) {
          sentArgs.push(args);
          return { ok: true, action: "send" };
        },
        draft() { return { ok: true, action: "draft" }; },
      },
    },
  );
  assert.equal(realDeliveryOk, true);
  assert.deepEqual(resolvedCalls, ["thr-bare"]);
  assert.equal(sentArgs.length, 1);
  assert.equal(sentArgs[0].text, "Answer for bare thread");
  assert.equal(posted.at(-1).data.ok, true);
  assert.equal(posted.at(-1).data.protocol, WIDGET_PROTOCOL);
});

test("RightPanelSurfaceFrame mounts natively inside T3 right panel and skips global composer listener", async () => {
  const mod = await import("../src/right-panel-slot.mjs");
  const { RightPanelSurfaceFrame, createRightPanelSurfaceIcon } = mod;
  const { createComposerMessageListener } = await import("../src/t3-composer-bridge.mjs");

  // Floating RightPanelHost drawer/popover must be removed (mo-fwuy2f).
  assert.equal("RightPanelHost" in mod, false);

  const posted = [];
  const refs = [];
  const fakeReact = {
    useState(init) {
      const val = typeof init === "function" ? init() : init;
      return [val, () => {}];
    },
    useRef(init) {
      const ref = { current: init };
      refs.push(ref);
      return ref;
    },
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
    useEffect() {},
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const jsxs = (type, props, key) => ({ type, props: props ?? {}, key });

  const tree = RightPanelSurfaceFrame({
    React: fakeReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    panels: [{ id: "momento", title: "Momento", url: "https://widgets.example.com/embed/panel?thread={threadId}" }],
    chatKey: "hq0:thr-1",
    threadId: "thr-1",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Feature",
    theme: "dark",
  });

  assert.equal(tree.type, "div");
  assert.equal(tree.props.className, "t3-right-panel-surface");
  assert.equal(tree.props["data-t3-right-panel-surface"], "momento");

  const iframeNode = tree.props.children;
  assert.ok(iframeNode && iframeNode.type === "iframe", "Expected RightPanelSurfaceFrame to render an iframe");
  assert.equal(iframeNode.props["data-t3-composer-embed-origin"], "https://widgets.example.com");
  assert.equal(typeof iframeNode.props.onLoad, "function");

  // Invoking onLoad posts t3:widget_context to the iframe origin.
  refs[0].current = {
    contentWindow: {
      postMessage(data, origin) {
        posted.push({ data, origin });
      },
    },
  };
  iframeNode.props.onLoad();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].origin, "https://widgets.example.com");
  assert.equal(posted[0].data.type, "t3:widget_context");
  assert.equal(posted[0].data.widgetId, "momento");

  // Verify createRightPanelSurfaceIcon produces an accessible SVG element.
  const Icon = createRightPanelSurfaceIcon(jsxs, jsx);
  const svg = Icon({ className: "size-3 shrink-0" });
  assert.equal(svg.type, "svg");
  assert.equal(svg.props.className, "size-3 shrink-0");
  assert.equal(svg.props["aria-hidden"], true);

  // Missing panel renders loading placeholder instead of throwing.
  const missingTree = RightPanelSurfaceFrame({
    React: fakeReact,
    jsx,
    surface: { id: "custom-panel:missing", kind: "custom-panel", panelId: "missing", title: "Momento" },
    visible: true,
    panels: [],
  });
  assert.equal(missingTree.props.className, "t3-right-panel-surface t3-right-panel-empty");

  // Verify createComposerMessageListener skips protocol-tagged messages from this iframe.
  const panelWin = { postMessage() {} };
  const fakeFrame = {
    contentWindow: panelWin,
    dataset: { t3ComposerEmbedOrigin: iframeNode.props["data-t3-composer-embed-origin"] },
    getAttribute(name) {
      return name === "data-t3-composer-embed-origin" ? iframeNode.props["data-t3-composer-embed-origin"] : null;
    },
  };
  let listenerSent = 0;
  const listener = createComposerMessageListener({
    windowImpl: { location: { origin: "https://t3.example.com" } },
    documentImpl: { querySelectorAll: (sel) => (sel === "iframe" ? [fakeFrame] : []) },
    composerBridge: {
      hasSeenSendId: () => false,
      send() { listenerSent += 1; return { ok: true, action: "send" }; },
      draft() { return { ok: true, action: "draft" }; },
    },
  });
  listener.onMessage({
    origin: "https://widgets.example.com",
    source: panelWin,
    data: { protocol: WIDGET_PROTOCOL, type: "t3:composer_submit", requestId: "no-dup-1", text: "Hello" },
  });
  assert.equal(listenerSent, 0);
});

test("mo-2un1zv: composer ack hardening prevents double-handling, preserves result envelope, and appends parentOrigin", async () => {
  // 1. buildComposerResultMessage never lets result fields overwrite protocol/type/requestId/ok.
  const ack = buildComposerResultMessage({
    protocol: WIDGET_PROTOCOL,
    requestId: "answer-moq-99",
    result: {
      protocol: "wrong.proto",
      type: "t3:send_message_result",
      requestId: "wrong-id",
      ok: true,
      action: "send",
    },
  });
  assert.deepEqual(ack, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:composer_result",
    requestId: "answer-moq-99",
    ok: true,
    action: "send",
  });

  const nonBoolOk = buildComposerResultMessage({
    protocol: WIDGET_PROTOCOL,
    requestId: "answer-moq-100",
    result: { ok: "yes" },
  });
  assert.equal(nonBoolOk.ok, false);
  assert.equal(nonBoolOk.error, "Delivery failed");

  // 2. claimComposerMessageEvent guarantees a single MessageEvent is handled at most once.
  const posted = [];
  const iframe = {
    contentWindow: {
      postMessage(data, origin) {
        posted.push({ data, origin });
      },
    },
  };
  let deliveries = 0;
  const sharedEvent = {
    origin: "https://widgets.example.com",
    source: iframe.contentWindow,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_submit",
      requestId: "answer-moq-once",
      text: "Deliver once",
    },
  };
  assert.equal(claimComposerMessageEvent({}), true);
  await handleRightPanelMessage(sharedEvent, {
    iframe,
    expectedOrigin: "https://widgets.example.com",
    widgetId: "tasks",
    chatKey: "hq0:thr-1",
    composerDeliver: async () => {
      deliveries += 1;
      return { ok: true, action: "send", type: "should-not-win" };
    },
  });
  await handleRightPanelMessage(sharedEvent, {
    iframe,
    expectedOrigin: "https://widgets.example.com",
    widgetId: "tasks",
    chatKey: "hq0:thr-1",
    composerDeliver: async () => {
      deliveries += 1;
      return { ok: false, error: "duplicate_request" };
    },
  });
  assert.equal(deliveries, 1);
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].data, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:composer_result",
    requestId: "answer-moq-once",
    ok: true,
    action: "send",
  });

  // 3. resolveRightPanelUrl and buildEmbedUrl append parentOrigin without clobbering explicit values.
  const panelUrl = resolveRightPanelUrl(
    { id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel?scope={scope}" },
    { scope: "thread", origin: "http://100.69.199.83:5173" },
  );
  assert.equal(new URL(panelUrl.url).searchParams.get("parentOrigin"), "http://100.69.199.83:5173");

  const embedUrl = buildEmbedUrl("https://momento.dynacom.dev/embed/pinned-feed", {
    chatKey: "hq0:thr-1",
    threadId: "thr-1",
    parentOrigin: "http://100.69.199.83:5173",
  });
  assert.equal(new URL(embedUrl).searchParams.get("parentOrigin"), "http://100.69.199.83:5173");

  const explicitParentUrl = buildEmbedUrl("https://momento.dynacom.dev/embed/pinned-feed?parentOrigin=t3code%3A%2F%2Fapp", {
    chatKey: "hq0:thr-1",
    threadId: "thr-1",
    parentOrigin: "http://100.69.199.83:5173",
  });
  assert.equal(new URL(explicitParentUrl).searchParams.get("parentOrigin"), "t3code://app");
});

test("mo-fwuy2f: non-OK runtime config response retries cleanly, URL cache tracks URL changes, and missing panel shows unavailable after load", async () => {
  const {
    RightPanelSurfaceFrame,
    resetRightPanelsCacheForTests,
    useConfiguredRightPanels,
  } = await import("../src/right-panel-slot.mjs");

  // 1. A transient 503 must NOT cache an empty list; a subsequent mount retries and succeeds.
  resetRightPanelsCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    if (fetchCount === 1) {
      return { ok: false, status: 503, json: async () => ({ rightPanels: [] }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        rightPanels: [{ id: "momento", title: "Momento", url: "https://momento.example.com/embed/panel" }],
      }),
    };
  };

  function runHookMount() {
    const states = [];
    const effects = [];
    let stateIdx = 0;
    const fakeReact = {
      useState(init) {
        const idx = stateIdx++;
        if (!(idx in states)) {
          states[idx] = typeof init === "function" ? init() : init;
        }
        return [states[idx], (v) => { states[idx] = typeof v === "function" ? v(states[idx]) : v; }];
      },
      useEffect(fn) {
        effects.push(fn);
      },
      useMemo(fn) {
        return fn();
      },
    };
    const initial = useConfiguredRightPanels({ React: fakeReact, threadTitle: "Feature" });
    for (const eff of effects) eff();
    return { states, initial };
  }

  try {
    const mount1 = runHookMount();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCount, 1);
    assert.equal(mount1.states[0].length, 0);
    assert.equal(mount1.states[1], true);

    // Second mount retries against now-healthy server and receives Momento.
    const mount2 = runHookMount();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCount, 2);
    assert.equal(mount2.states[0].length, 1);
    assert.equal(mount2.states[0][0].id, "momento");
    assert.equal(mount2.states[1], true);
  } finally {
    globalThis.fetch = originalFetch;
    resetRightPanelsCacheForTests();
  }

  // 2. URL cache keys by (panel.id, panel.url) so a changed origin updates iframe src.
  const sharedRefs = [];
  let refCursor = 0;
  const statefulReact = {
    useRef(init) {
      const idx = refCursor++;
      if (!sharedRefs[idx]) sharedRefs[idx] = { current: init };
      return sharedRefs[idx];
    },
    useMemo(fn) { return fn(); },
    useEffect() {},
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

  refCursor = 0;
  const treeA = RightPanelSurfaceFrame({
    React: statefulReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    panels: [{ id: "momento", title: "Momento", url: "https://old.example.com/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(treeA.props.children.props.src, "https://old.example.com/embed/panel");
  assert.equal(treeA.props.children.props["data-t3-composer-embed-origin"], "https://old.example.com");

  refCursor = 0;
  const treeB = RightPanelSurfaceFrame({
    React: statefulReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    panels: [{ id: "momento", title: "Momento", url: "https://new.example.com/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(treeB.props.children.props.src, "https://new.example.com/embed/panel");
  assert.equal(treeB.props.children.props["data-t3-composer-embed-origin"], "https://new.example.com");

  // 3. Missing panel shows unavailable once panelsLoaded is true instead of endless Loading...
  refCursor = 0;
  const unavailableTree = RightPanelSurfaceFrame({
    React: statefulReact,
    jsx,
    surface: { id: "custom-panel:removed", kind: "custom-panel", panelId: "removed", title: "Momento" },
    visible: true,
    panels: [],
    panelsLoaded: true,
  });
  assert.equal(unavailableTree.props.children, "Momento is unavailable");
});

test("mo-ntdih9: RightPanelSurfaceFrame, PinnedWidgetCard, theme store, and CSS enforce theme colorScheme and transparent iframe background", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const path = await import("node:path");
  const { RightPanelSurfaceFrame } = await import("../src/right-panel-slot.mjs");
  const {
    ComposerWidgetSlot,
    createThemeStore,
    detectDocumentTheme,
    injectDefaultColorSchemeMeta,
  } = await import("../src/composer-widget-slot.mjs");
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

  const mockReact = {
    useRef: (init) => ({ current: init }),
    useMemo: (fn) => fn(),
    useEffect: () => {},
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useCallback: (fn) => fn,
    useSyncExternalStore: (_sub, getSnap) => getSnap(),
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const darkStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const lightStore = { subscribe: () => () => {}, getSnapshot: () => "light" };

  // Non-string theme (e.g. accidental function prop) falls back to themeStore ("dark").
  const darkTree = RightPanelSurfaceFrame({
    React: mockReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    theme: () => {},
    themeStore: darkStore,
    panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(darkTree.props.style.colorScheme, "dark");
  assert.equal(darkTree.props.children.props.style.colorScheme, "dark");
  assert.equal(darkTree.props.children.props.style.backgroundColor, "transparent");

  // Light theme store propagates "light" colorScheme and live switches cleanly.
  let activeTheme = "dark";
  const listeners = new Set();
  const mutableStore = {
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => activeTheme,
  };
  const switchedDark = RightPanelSurfaceFrame({
    React: mockReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    themeStore: mutableStore,
    panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(switchedDark.props.style.colorScheme, "dark");
  activeTheme = "light";
  const switchedLight = RightPanelSurfaceFrame({
    React: mockReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    themeStore: mutableStore,
    panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(switchedLight.props.style.colorScheme, "light");
  assert.equal(switchedLight.props.children.props.style.colorScheme, "light");
  assert.equal(switchedLight.props.children.props.style.backgroundColor, "transparent");

  // detectDocumentTheme respects root computed color-scheme for .dark-only hosts (light T3 + dark OS).
  let hasDarkClass = false;
  let rootColorScheme = "light";
  const fakeDoc = {
    documentElement: {
      getAttribute: () => null,
      classList: { contains: (cls) => cls === "dark" && hasDarkClass },
    },
  };
  const fakeWin = {
    getComputedStyle: () => ({ colorScheme: rootColorScheme, getPropertyValue: () => rootColorScheme }),
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  };
  assert.equal(detectDocumentTheme(fakeDoc, fakeWin), "light");
  hasDarkClass = true;
  rootColorScheme = "dark";
  assert.equal(detectDocumentTheme(fakeDoc, fakeWin), "dark");

  // createThemeStore refreshes stale theme when re-attaching after a 0-subscriber gap.
  const store = createThemeStore({ documentImpl: fakeDoc, windowImpl: fakeWin });
  assert.equal(store.getSnapshot(), "dark");
  const unsub1 = store.subscribe(() => {});
  unsub1();
  // Theme changes while no subscribers are attached.
  hasDarkClass = false;
  rootColorScheme = "light";
  const unsub2 = store.subscribe(() => {});
  assert.equal(store.getSnapshot(), "light");
  unsub2();

  // injectDefaultColorSchemeMeta inserts <meta name="color-scheme" content="light dark"> cleanly.
  assert.equal(
    injectDefaultColorSchemeMeta("<!doctype html><html><head><title>x</title></head><body>hi</body></html>"),
    '<!doctype html><html><head><meta name="color-scheme" content="light dark"><title>x</title></head><body>hi</body></html>',
  );
  assert.equal(
    injectDefaultColorSchemeMeta("<!DOCTYPE html><div>hi</div>"),
    '<!DOCTYPE html><meta name="color-scheme" content="light dark"><div>hi</div>',
  );
  assert.equal(
    injectDefaultColorSchemeMeta("<div>hi</div>"),
    '<meta name="color-scheme" content="light dark"><div>hi</div>',
  );
  const existingMeta = '<meta name="color-scheme" content="dark"><div>hi</div>';
  assert.equal(injectDefaultColorSchemeMeta(existingMeta), existingMeta);

  // PinnedWidgetCard applies inline colorScheme/transparent bg and injects color-scheme meta into srcDoc.
  const pinnedSlot = ComposerWidgetSlot({
    React: mockReact,
    jsx,
    chatKey: "hq0:thr-1",
    themeStore: lightStore,
    pinnedStore: {
      subscribe: () => () => {},
      getForChat: () => [{
        widgetId: "html-1",
        kind: "html",
        title: "Card",
        html: "<!doctype html><div>Body</div>",
        height: 120,
        collapsed: false,
      }],
      toggleCollapsed: () => {},
      unpin: () => {},
    },
    runtimeConfigStore: { subscribe: () => () => {}, getSnapshot: () => [] },
  });
  const cardElement = pinnedSlot.props.children[0].props.children[0];
  const cardTree = cardElement.type(cardElement.props);
  const pinnedIframe = cardTree.props.children[1];
  assert.equal(pinnedIframe.props.style.colorScheme, "light");
  assert.equal(pinnedIframe.props.style.backgroundColor, "transparent");
  assert.match(pinnedIframe.props.srcDoc, /^<!doctype html><meta name="color-scheme" content="light dark">/i);

  // CSS sheets use color-scheme: inherit (matching .dark-only hosts) and transparent iframe backgrounds.
  const rightCss = readFileSync(path.join(srcDir, "right-panel-slot.css"), "utf8");
  assert.match(rightCss, /\.t3-right-panel-surface\s*\{[^}]*background:\s*var\(--background,\s*transparent\)/);
  assert.match(rightCss, /\.t3-right-panel-surface\s*\{[^}]*color-scheme:\s*inherit/);
  assert.match(rightCss, /\.t3-right-panel-frame\s*\{[^}]*color-scheme:\s*inherit/);
  assert.match(rightCss, /\.t3-right-panel-frame\s*\{[^}]*background:\s*transparent/);

  const composerCss = readFileSync(path.join(srcDir, "composer-widget-slot.css"), "utf8");
  assert.match(composerCss, /\.t3-composer-embed-frame\s*\{[^}]*color-scheme:\s*inherit/);
  assert.match(composerCss, /\.t3-composer-embed-frame\s*\{[^}]*background:\s*transparent/);
  assert.match(composerCss, /\.t3-composer-pinned-frame\s*\{[^}]*color-scheme:\s*inherit/);
  assert.match(composerCss, /\.t3-composer-pinned-frame\s*\{[^}]*background:\s*transparent/);
});

test("mo-qehps7: right-panel icon resolves explicit iconUrl, derives origin /favicon.svg, rejects unsafe URLs, and falls back to SVG on error", () => {
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const jsxs = (type, props) => ({ type, props: props ?? {} });

  // validateRightPanelEntry accepts safe iconUrl and rejects unsafe schemes.
  const withIconUrl = validateRightPanelEntry({
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
    iconUrl: "https://momento.dynacom.dev/favicon.svg",
  });
  assert.equal(withIconUrl.iconUrl, "https://momento.dynacom.dev/favicon.svg");

  const withUnsafeIconUrl = validateRightPanelEntry({
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
    iconUrl: "javascript:alert(1)",
  });
  assert.equal(withUnsafeIconUrl.iconUrl, undefined);

  // resolveRightPanelIconUrl derives <origin>/favicon.svg when iconUrl is omitted.
  assert.equal(
    resolveRightPanelIconUrl({ id: "momento", url: "https://momento.dynacom.dev/embed/panel?scope=inbox" }),
    "https://momento.dynacom.dev/favicon.svg",
  );
  // Persisted surface object resolves icon from configured panels by panelId.
  assert.equal(
    resolveRightPanelIconUrl(
      { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
      [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    ),
    "https://momento.dynacom.dev/favicon.svg",
  );

  // Component renders <img> with fallback <svg style={{display:"none"}}>, and onError swaps to SVG.
  const IconComp = getRightPanelIconComponent(jsxs, jsx, {
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
  });
  assert.equal(
    getRightPanelIconComponent(jsxs, jsx, {
      id: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/panel",
    }),
    IconComp,
    "getRightPanelIconComponent must cache component identity per panel/iconUrl",
  );
  const tree = IconComp({ className: "size-3 shrink-0" });
  assert.equal(tree.type, "span");
  const [img, fallbackSvg] = tree.props.children;
  assert.equal(img.type, "img");
  assert.equal(img.props.src, "https://momento.dynacom.dev/favicon.svg");
  assert.equal(fallbackSvg.type, "svg");
  assert.deepEqual(fallbackSvg.props.style, { display: "none" });

  // Simulate image load failure -> hides img and reveals fallback svg.
  const fakeSvgNode = { style: { display: "none" } };
  const fakeImgNode = { style: { display: "" }, nextElementSibling: fakeSvgNode };
  img.props.onError({ currentTarget: fakeImgNode });
  assert.equal(fakeImgNode.style.display, "none");
  assert.equal(fakeSvgNode.style.display, "");

  // Without panel/url, createRightPanelSurfaceIcon renders the default SVG directly.
  const DefaultIcon = createRightPanelSurfaceIcon(jsxs, jsx);
  const defaultTree = DefaultIcon({ className: "size-3 shrink-0" });
  assert.equal(defaultTree.type, "svg");
});

test("mo-57zakb: HOST_THEME_CSS_VARS and readHostThemeCssVars forward --background, --popover, --muted, --secondary, and --sidebar", () => {
  for (const token of ["--background", "--popover", "--muted", "--secondary", "--sidebar", "--sidebar-border"]) {
    assert.ok(HOST_THEME_CSS_VARS.includes(token), `expected ${token} in HOST_THEME_CSS_VARS`);
  }
  const values = {
    "--background": "#000000",
    "--card": "#000000",
    "--popover": "#0a0a0a",
    "--muted": "#111111",
    "--secondary": "#141414",
    "--sidebar": "#000000",
    "--sidebar-border": "#1f1f1f",
    "--border": "#1f1f1f",
    "--foreground": "#ffffff",
    "--muted-foreground": "#a3a3a3",
  };
  const fakeDoc = { documentElement: {} };
  const fakeWin = {
    getComputedStyle: () => ({
      getPropertyValue: (name) => values[name] ?? "",
    }),
  };
  const cssVars = readHostThemeCssVars(fakeDoc, fakeWin);
  assert.equal(cssVars["--background"], "#000000");
  assert.equal(cssVars["--card"], "#000000");
  assert.equal(cssVars["--popover"], "#0a0a0a");
  assert.equal(cssVars["--muted"], "#111111");
  assert.equal(cssVars["--secondary"], "#141414");
  assert.equal(cssVars["--sidebar"], "#000000");
  assert.equal(cssVars["--sidebar-border"], "#1f1f1f");
});

test("mo-57zakb + mo-qehps7 R1 fixes: dark-to-true-black theme switch posts updated cssVars, configured icon takes precedence, long data URI preserved", () => {
  // 1. Long data URI in `icon` is not truncated when promoted to `iconUrl`
  const longDataUri = `data:image/svg+xml;base64,${"A".repeat(320)}`;
  const validated = validateRightPanelEntry({
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
    icon: longDataUri,
  });
  assert.equal(validated.iconUrl, longDataUri);

  // 2. Configured panel iconUrl/url takes precedence over stale persisted tab url
  assert.equal(
    resolveRightPanelIconUrl(
      { id: "custom-panel:momento", panelId: "momento", url: "https://old.example/panel" },
      [{ id: "momento", url: "https://momento.dynacom.dev/embed/panel", iconUrl: "https://momento.dynacom.dev/brand.svg" }],
    ),
    "https://momento.dynacom.dev/brand.svg",
  );

  // 3. Switching dark (#161616) -> true-black (#000000) bumps themeStore revision and posts updated cssVars
  let activeThemeId = "default-dark";
  let activeBg = "#161616";
  let mutationCb = null;
  const fakeDoc = {
    documentElement: {
      className: "dark",
      classList: { contains: (c) => c === "dark" },
      getAttribute: (name) => (name === "data-theme-id" ? activeThemeId : name === "data-theme" ? "dark" : null),
    },
  };
  const fakeWin = {
    addEventListener() {},
    removeEventListener() {},
    MutationObserver: class {
      constructor(cb) { mutationCb = cb; }
      observe() {}
      disconnect() {}
    },
    getComputedStyle: () => ({
      colorScheme: "dark",
      getPropertyValue: (name) => (name === "--background" || name === "--card" ? activeBg : ""),
    }),
  };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = fakeDoc;
  globalThis.window = fakeWin;
  try {
    const store = createThemeStore({ documentImpl: fakeDoc, windowImpl: fakeWin });
    let notifications = 0;
    const unsub = store.subscribe(() => { notifications += 1; });
    const rev0 = store.getRevision();
    assert.equal(store.getSnapshot(), "dark");

    const posted = [];
    const iframeWin = { closed: false, postMessage: (msg, origin) => posted.push({ msg, origin }) };
    const refs = [];
    const memos = [];
    const effects = [];
    let refIdx = 0;
    let memoIdx = 0;
    let effIdx = 0;
    const fakeReact = {
      useCallback(fn) { return fn; },
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      useRef(init) {
        const i = refIdx++;
        if (i >= refs.length) refs.push({ current: init });
        return refs[i];
      },
      useMemo(fn, deps) {
        const i = memoIdx++;
        const prev = memos[i];
        const changed = !prev || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        if (changed) memos[i] = { value: fn(), deps };
        return memos[i].value;
      },
      useEffect(fn, deps) {
        const i = effIdx++;
        const prev = effects[i];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        effects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: changed };
      },
    };
    const jsx = (type, props, key) => ({ type, props, key });
    const render = () => {
      refIdx = 0;
      memoIdx = 0;
      effIdx = 0;
      RightPanelSurfaceFrame({
        React: fakeReact,
        jsx,
        surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento" },
        visible: true,
        chatKey: "hq0:t-1",
        threadId: "t-1",
        environmentId: "hq0",
        themeStore: store,
        panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
        panelsLoaded: true,
      });
      if (refs[0]) refs[0].current = { contentWindow: iframeWin };
      if (refs[1]) refs[1].current = iframeWin;
      for (const e of effects) {
        if (e.dirty) {
          e.cleanup?.();
          e.dirty = false;
          const c = e.fn();
          e.cleanup = typeof c === "function" ? c : null;
        }
      }
    };

    render();
    assert.equal(posted.length, 1);
    assert.equal(posted[0].msg.cssVars["--background"], "#161616");

    // Switch dark theme -> true-black theme (both are "dark"!).
    activeThemeId = "true-black";
    activeBg = "#000000";
    mutationCb?.();
    assert.equal(notifications, 1);
    assert.equal(store.getRevision(), rev0 + 1);
    assert.equal(store.getSnapshot(), "dark");

    render();
    assert.equal(posted.length, 2);
    assert.equal(posted[1].msg.cssVars["--background"], "#000000");
    unsub();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("mo-d4u97z: clicked Momento links open right surface panel with ?deep_link= cold and t3:widget_navigate warm", async () => {
  const {
    RightPanelSurfaceFrame,
    buildWidgetNavigateMessage,
    handleRightPanelDocumentClick,
    matchRightPanelDeepLink,
    openRightPanelDeepLink,
    registerRightPanelOpener,
    resetRightPanelDeepLinksForTests,
  } = await import("../src/right-panel-slot.mjs");

  const panels = [
    { id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel?project={project}" },
  ];

  // Matching + security checks.
  const matched = matchRightPanelDeepLink("https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-abc123?tab=1#top", panels);
  assert.ok(matched);
  assert.equal(matched.panel.id, "momento");
  assert.equal(matched.path, "/p/Org%2FRepo/issues/mo-abc123?tab=1#top");
  assert.equal(matched.origin, "https://momento.dynacom.dev");

  assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev/api/issues", panels), null);
  assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev/embed/panel", panels), null);
  assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev/login", panels), null);
  assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev.evil.test/p/Org/issues/mo-1", panels), null);
  assert.equal(matchRightPanelDeepLink("javascript:alert(1)", panels), null);

  resetRightPanelDeepLinksForTests();
  try {
    const opened = [];
    const docListeners = new Set();
    const fakeDoc = {
      addEventListener(type, fn) { if (type === "click") docListeners.add(fn); },
      removeEventListener(type, fn) { if (type === "click") docListeners.delete(fn); },
    };
    const disposeA = registerRightPanelOpener("hq0:t-1", (p) => opened.push({ pane: "A", id: p.id }), { documentImpl: fakeDoc });
    const disposeB = registerRightPanelOpener("hq0:t-2", (p) => opened.push({ pane: "B", id: p.id }), { documentImpl: fakeDoc });
    assert.equal(docListeners.size, 1);

    // Modified click (Cmd/Ctrl+click) must NOT be intercepted.
    let prevented = false;
    const makeClickEvent = ({ href, chatKey = "hq0:t-1", ctrlKey = false, inRightPanel = false } = {}) => {
      const anchor = {
        href,
        hasAttribute: () => false,
        closest(sel) {
          if (sel === "a[href]") return anchor;
          if (sel === ".t3-right-panel-surface") return inRightPanel ? {} : null;
          if (sel === "[data-t3-split-chat]") return chatKey ? { dataset: { t3SplitChat: chatKey } } : null;
          return null;
        },
      };
      return {
        button: 0,
        ctrlKey,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        defaultPrevented: false,
        target: anchor,
        preventDefault() { prevented = true; this.defaultPrevented = true; },
        stopPropagation() {},
      };
    };

    assert.equal(
      handleRightPanelDocumentClick(makeClickEvent({ href: "https://momento.dynacom.dev/questions/moq-1", ctrlKey: true }), { panels }),
      false,
    );
    assert.equal(prevented, false);

    // Click inside right panel itself must NOT be intercepted.
    assert.equal(
      handleRightPanelDocumentClick(makeClickEvent({ href: "https://momento.dynacom.dev/questions/moq-1", inRightPanel: true }), { panels }),
      false,
    );

    // Cold click in pane A opens pane A's panel and appends ?deep_link= to initial iframe src.
    assert.equal(
      handleRightPanelDocumentClick(makeClickEvent({ href: "https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-cold", chatKey: "hq0:t-1" }), { panels }),
      true,
    );
    assert.equal(prevented, true);
    assert.deepEqual(opened, [{ pane: "A", id: "momento" }]);

    // Mount RightPanelSurfaceFrame for pane A and verify cold ?deep_link= src + warm t3:widget_navigate.
    const posted = [];
    const iframeWin = { closed: false, postMessage: (msg, origin) => posted.push({ msg, origin }) };
    const refs = [];
    const effects = [];
    const fakeReact = {
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useRef(init) {
        const ref = { current: init };
        refs.push(ref);
        return ref;
      },
      useEffect(fn) {
        effects.push(fn);
      },
    };
    const jsx = (type, props, key) => ({ type, props, key });
    const tree = RightPanelSurfaceFrame({
      React: fakeReact,
      jsx,
      surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
      visible: true,
      chatKey: "hq0:t-1",
      threadId: "t-1",
      environmentId: "hq0",
      projectKey: "Org/Repo",
      panels,
      panelsLoaded: true,
    });
    const iframeEl = tree.props.children;
    const srcUrl = new URL(iframeEl.props.src);
    assert.equal(srcUrl.searchParams.get("deep_link"), "/p/Org%2FRepo/issues/mo-cold");

    // Run effects to register warm frame, set ref, and trigger onLoad.
    const cleanups = effects.map((fn) => fn()).filter((c) => typeof c === "function");
    iframeEl.props.ref({ contentWindow: iframeWin });
    iframeEl.props.onLoad();
    // Cold load already encoded deep_link in src, so onLoad posts context only (no duplicate navigate).
    assert.equal(posted.filter((p) => p.msg.type === "t3:widget_navigate").length, 0);

    // Warm click in pane A posts t3:widget_navigate directly to the live iframe!
    assert.equal(
      openRightPanelDeepLink({
        chatKey: "hq0:t-1",
        href: "https://momento.dynacom.dev/questions/moq-warm",
        panels,
      }),
      true,
    );
    const navMsg = posted.find((p) => p.msg.type === "t3:widget_navigate");
    assert.ok(navMsg, "Expected warm t3:widget_navigate postMessage");
    assert.equal(navMsg.origin, "https://momento.dynacom.dev");
    assert.equal(navMsg.msg.protocol, "t3.widget.v1");
    assert.equal(navMsg.msg.path, "/questions/moq-warm");
    assert.equal(navMsg.msg.url, "https://momento.dynacom.dev/questions/moq-warm");

    // Click in pane B opens pane B (not pane A).
    assert.equal(
      handleRightPanelDocumentClick(makeClickEvent({ href: "https://momento.dynacom.dev/p/Org%2FRepo", chatKey: "hq0:t-2" }), { panels }),
      true,
    );
    assert.equal(opened.at(-1).pane, "B");

    // F1/F3: Unsupported Momento routes (documents, memory files, activity items, settings, root, overview, api/auth/embed)
    // must NOT be intercepted so they open normally in the browser.
    for (const skippedHref of [
      "https://momento.dynacom.dev/",
      "https://momento.dynacom.dev/overview",
      "https://momento.dynacom.dev/settings/profile",
      "https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-1/documents",
      "https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-1/documents/doc-123",
      "https://momento.dynacom.dev/p/Org%2FRepo/memory/GLOBAL.md",
      "https://momento.dynacom.dev/p/Org%2FRepo/activity/mo-1",
      "https://momento.dynacom.dev/api",
      "https://momento.dynacom.dev/auth",
      "https://momento.dynacom.dev/embed",
    ]) {
      assert.equal(matchRightPanelDeepLink(skippedHref, panels), null, `Expected skip for ${skippedHref}`);
    }
    // Supported Momento routes (issues, questions, projects, known project views) match cleanly.
    for (const okHref of [
      "https://momento.dynacom.dev/issues/mo-1",
      "https://momento.dynacom.dev/questions/moq-1",
      "https://momento.dynacom.dev/p/Org%2FRepo",
      "https://momento.dynacom.dev/p/Org%2FRepo/board?issue=mo-1",
      "https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-1?tab=docs#top",
      "https://momento.dynacom.dev/p/Org/Repo/questions/moq-1",
    ]) {
      assert.ok(matchRightPanelDeepLink(okHref, panels), `Expected match for ${okHref}`);
    }

    // F2: Protocol-relative //host and backslash paths are rejected everywhere.
    assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev//evil.com/issues/mo-1", panels), null);
    assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev/\\evil.com/issues/mo-1", panels), null);
    assert.equal(buildWidgetNavigateMessage({ path: "//evil.com/x" }), null);
    assert.equal(buildWidgetNavigateMessage({ path: "/\\evil.com/x" }), null);
    const unsafeDeepLinkUrl = resolveRightPanelUrl(panels[0], { deepLink: "//evil.com/x" });
    assert.equal(new URL(unsafeDeepLinkUrl.url).searchParams.get("deep_link"), null);

    // F4: If opener returns false (e.g. thread not ready), click is NOT cancelled and returns false.
    const disposeFalse = registerRightPanelOpener("hq0:t-3", () => false, { documentImpl: fakeDoc });
    const falseEv = makeClickEvent({ href: "https://momento.dynacom.dev/issues/mo-9", chatKey: "hq0:t-3" });
    assert.equal(handleRightPanelDocumentClick(falseEv, { panels }), false);
    assert.equal(falseEv.defaultPrevented, false);
    disposeFalse();

    for (const c of cleanups) c();
    disposeA();
    assert.equal(docListeners.size, 1);
    disposeB();
    assert.equal(docListeners.size, 0);
  } finally {
    resetRightPanelDeepLinksForTests();
  }
});

test("mo-9lgv8c: isChunkLoadError and RightPanelErrorBoundary isolate lazy panel failures with accurate actions and surface close", async () => {
  const { isChunkLoadError, RightPanelErrorBoundary } = await import("../src/right-panel-slot.mjs");

  assert.equal(isChunkLoadError(new Error("Failed to fetch dynamically imported module: https://t3.dynacom.dev/assets/DiffPanel-abc.js")), true);
  assert.equal(isChunkLoadError(new Error("Importing a module script failed.")), true);
  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'default')")), false);
  assert.equal(isChunkLoadError(new Error("Regular logic error")), false);
  assert.equal(isChunkLoadError(null), false);

  class FakeComponent {
    constructor(props) {
      this.props = props;
      this.state = null;
    }
    setState(updater) {
      const patch = typeof updater === "function" ? updater(this.state, this.props) : updater;
      this.state = { ...(this.state ?? {}), ...(patch ?? {}) };
    }
  }
  const FakeReact = { Component: FakeComponent };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const jsxs = (type, props, key) => ({ type, props: props ?? {}, key });
  const LazyPanel = function LazyPanel() {};
  const closedSurfaces = [];
  const surfaceObj = { id: "diff", kind: "diff", title: "Changes" };

  const wrapper = RightPanelErrorBoundary({
    React: FakeReact,
    jsx,
    jsxs,
    Component: LazyPanel,
    surface: surfaceObj,
    resetKey: "diff:1",
    onCloseSurface: (s) => {
      // Mimic upstream closeSurface(s) which reads s.kind immediately.
      if (!s || typeof s.kind !== "string") throw new TypeError("Cannot read properties of undefined (reading 'kind')");
      closedSurfaces.push(s);
    },
    extraProp: "ok",
  });
  const BoundaryClass = wrapper.type;
  assert.equal(typeof BoundaryClass, "function");
  assert.equal(typeof BoundaryClass.getDerivedStateFromError, "function");

  const inst = new BoundaryClass(wrapper.props);
  // Healthy render delegates to LazyPanel with forwarded props.
  const okTree = inst.render();
  assert.equal(okTree.type, LazyPanel);
  assert.equal(okTree.props.extraProp, "ok");

  // 1. Simulate lazy chunk failure caught by boundary: Retry is hidden (React permanently caches rejected lazy),
  //    showing Reload app + Close panel.
  const errState = BoundaryClass.getDerivedStateFromError(
    new Error("Failed to fetch dynamically imported module: DiffPanel-old.js"),
  );
  inst.state = { ...inst.state, ...errState };
  const chunkFallbackTree = inst.render();
  assert.equal(chunkFallbackTree.props["data-t3-right-panel-error"], "chunk");

  const chunkCard = chunkFallbackTree.props.children;
  const chunkActions = chunkCard.props.children.find((c) => c?.props?.className === "t3-right-panel-error-actions");
  assert.ok(chunkActions, "Expected error actions row");
  const chunkButtons = chunkActions.props.children.filter(Boolean);
  assert.equal(chunkButtons.length, 2, "Chunk error should show Reload app and Close panel (no ineffective Retry)");
  assert.equal(chunkButtons[0].props.children, "Reload app");
  assert.equal(chunkButtons[1].props.children, "Close panel");

  // Clicking Close invokes onCloseSurface(surface) with the exact surface object.
  chunkButtons[1].props.onClick();
  assert.equal(closedSurfaces.length, 1);
  assert.strictEqual(closedSurfaces[0], surfaceObj);

  // 2. Simulate ordinary runtime render error: Retry IS shown and clears error state.
  inst.state = { ...inst.state, error: new Error("Unexpected render state") };
  const runtimeFallbackTree = inst.render();
  assert.equal(runtimeFallbackTree.props["data-t3-right-panel-error"], "runtime");
  const runtimeActions = runtimeFallbackTree.props.children.props.children.find(
    (c) => c?.props?.className === "t3-right-panel-error-actions",
  );
  const runtimeButtons = runtimeActions.props.children.filter(Boolean);
  assert.equal(runtimeButtons.length, 3, "Runtime error should show Retry, Reload app, and Close panel");
  assert.equal(runtimeButtons[0].props.children, "Retry");
  runtimeButtons[0].props.onClick();
  assert.equal(inst.state.error, null);

  // Changing resetKey resets an active error state.
  inst.state = { ...inst.state, error: new Error("chunk failed") };
  inst.props = { ...inst.props, resetKey: "git:2" };
  inst.componentDidUpdate({ resetKey: "diff:1" });
  assert.equal(inst.state.error, null);
});

test("mo-1bru8n: right panel handles same-origin t3:pin_widget/t3:unpin_widget and echoes pinnedWidgetIds in t3:widget_context", async () => {
  const { createPinnedWidgetStore } = await import("../src/composer-widget-slot.mjs");
  const storageMap = new Map();
  const fakeStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
  };
  const pinnedStore = createPinnedWidgetStore({
    windowImpl: null,
    documentImpl: null,
    storage: fakeStorage,
  });
  const fakeWin = { postMessage() {} };
  const fakeIframe = { contentWindow: fakeWin };

  // 1. Same-origin t3:pin_widget from right panel pins momento-project-tree for chatKey.
  const pinOk = await handleRightPanelMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "momento-project-tree",
        url: "https://momento.dynacom.dev/embed/project-tree",
        title: "Core Projects Tree",
        height: 320,
      },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore,
    },
  );
  assert.equal(pinOk, true);
  assert.deepEqual(
    pinnedStore.getForChat("hq0:inbox").map((w) => ({ id: w.widgetId, url: w.url, height: w.height })),
    [{ id: "momento-project-tree", url: "https://momento.dynacom.dev/embed/project-tree", height: 320 }],
  );
  // Isolated to hq0:inbox, not other chats.
  assert.equal(pinnedStore.getForChat("hq0:other").length, 0);

  // 2. Cross-origin URL pin from right panel is rejected.
  const crossOriginRejected = await handleRightPanelMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "evil-widget",
        url: "https://evil.example/embed/phish",
        title: "Evil",
      },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore,
    },
  );
  assert.equal(crossOriginRejected, false);
  assert.equal(pinnedStore.getForChat("hq0:inbox").length, 1);

  // 3. Unpin without explicit id is rejected so a panel cannot wipe unrelated pinned widgets.
  const blankUnpin = await handleRightPanelMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget" },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore,
    },
  );
  assert.equal(blankUnpin, false);
  assert.equal(pinnedStore.getForChat("hq0:inbox").length, 1);

  // 4. buildRightPanelContextMessage includes pinnedWidgetIds.
  const ctx = buildRightPanelContextMessage({
    widgetId: "momento",
    scope: "inbox",
    projectKey: "Org/Repo",
    threadId: "inbox",
    theme: "dark",
    pinnedWidgetIds: ["momento-project-tree"],
  });
  assert.deepEqual(ctx.pinnedWidgetIds, ["momento-project-tree"]);

  // 5. Explicit id unpins cleanly.
  const unpinOk = await handleRightPanelMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "momento-project-tree" },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore,
    },
  );
  assert.equal(unpinOk, true);
  assert.equal(pinnedStore.getForChat("hq0:inbox").length, 0);
});

test("mo-1bru8n R1 security & stability: store listener skips embed-origin frames, right-panel blocks HTML/cross-origin-feed/foreign-unpin, null chatKey snapshot is stable", async () => {
  const storageMap = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
  };
  const listeners = new Map();
  const fakeWindow = {
    location: { origin: "https://t3.dynacom.dev" },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      for (const fn of [...(listeners.get(evt.type) ?? [])]) fn(evt);
    },
  };
  const panelWin = { postMessage() {} };
  const panelIframe = {
    contentWindow: panelWin,
    dataset: { t3ComposerEmbedOrigin: "https://momento.dynacom.dev" },
    getAttribute(name) {
      return name === "data-t3-composer-embed-origin" ? "https://momento.dynacom.dev" : null;
    },
    closest(sel) {
      return sel === "[data-t3-split-chat]" ? { dataset: { t3SplitChat: "hq0:inbox" } } : null;
    },
  };
  const fakeDoc = {
    querySelectorAll(sel) {
      return sel === "iframe" ? [panelIframe] : [];
    },
  };

  // 1. pinnedStore.onMessage ignores real window messages from embed-origin frames (no bypass).
  const store = createPinnedWidgetStore({
    windowImpl: fakeWindow,
    documentImpl: fakeDoc,
    storage,
  });
  store.start();
  store.pin("hq0:inbox", {
    id: "other-origin-widget",
    url: "https://other.example/widget",
    title: "Other",
  });
  store.pin("hq0:inbox", {
    id: "inline-html-widget",
    html: "<div>Keep me</div>",
    title: "Inline",
  });
  fakeWindow.dispatchEvent({
    type: "message",
    source: panelWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      id: "bypass-evil",
      url: "https://evil.example/a",
    },
  });
  fakeWindow.dispatchEvent({
    type: "message",
    source: panelWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:unpin_widget",
    },
  });
  assert.deepEqual(
    store.getForChat("hq0:inbox").map((w) => w.widgetId),
    ["other-origin-widget", "inline-html-widget"],
    "pinnedStore.onMessage must ignore embed-origin frames so right-panel checks cannot be bypassed",
  );
  store.stop();

  // 2. Right-panel handler rejects HTML-only pins, cross-origin attentionFeed, and foreign-origin unpin.
  const htmlPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:pin_widget", id: "rp-html", html: "<div>no</div>" },
    },
    { iframe: panelIframe, expectedOrigin: "https://momento.dynacom.dev", widgetId: "momento", chatKey: "hq0:inbox", pinnedStore: store },
  );
  assert.equal(htmlPin, false, "right-panel must reject HTML-only pin payloads");

  const badFeedPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "rp-bad-feed",
        url: "https://momento.dynacom.dev/embed/project-tree",
        attentionFeed: { id: "evil-feed", url: "https://evil.example/feed" },
      },
    },
    { iframe: panelIframe, expectedOrigin: "https://momento.dynacom.dev", widgetId: "momento", chatKey: "hq0:inbox", pinnedStore: store },
  );
  assert.equal(badFeedPin, false, "right-panel must reject cross-origin attentionFeed");

  const foreignUnpin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "other-origin-widget" },
    },
    { iframe: panelIframe, expectedOrigin: "https://momento.dynacom.dev", widgetId: "momento", chatKey: "hq0:inbox", pinnedStore: store },
  );
  assert.equal(foreignUnpin, false, "right-panel must not unpin widgets from another origin");

  const htmlUnpin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "inline-html-widget" },
    },
    { iframe: panelIframe, expectedOrigin: "https://momento.dynacom.dev", widgetId: "momento", chatKey: "hq0:inbox", pinnedStore: store },
  );
  assert.equal(htmlUnpin, false, "right-panel must not unpin inline HTML widgets");

  // 2b. Right-panel pin must not overwrite a foreign URL widget, an inline HTML widget,
  // a default widget belonging to another origin, or accept string attentionFeed.
  const fakeRuntimeConfigStore = {
    getSnapshot: () => [
      { widgetId: "momento-questions", url: "https://momento.dynacom.dev/embed/pinned-feed" },
      { widgetId: "foreign-default-pill", url: "https://other.example/embed/pill" },
    ],
  };

  const overwriteForeignPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "other-origin-widget",
        url: "https://momento.dynacom.dev/embed/project-tree",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(overwriteForeignPin, false, "right-panel must not pin over a foreign-origin URL widget");
  assert.equal(
    store.getForChat("hq0:inbox").find((w) => w.widgetId === "other-origin-widget")?.origin,
    "https://other.example",
  );

  const overwriteHtmlPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "inline-html-widget",
        url: "https://momento.dynacom.dev/embed/project-tree",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(overwriteHtmlPin, false, "right-panel must not pin over an inline HTML widget");
  assert.equal(
    store.getForChat("hq0:inbox").find((w) => w.widgetId === "inline-html-widget")?.kind,
    "html",
  );

  const overwriteForeignDefault = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "foreign-default-pill",
        url: "https://momento.dynacom.dev/embed/project-tree",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(overwriteForeignDefault, false, "right-panel must not pin over a default widget from another origin");

  // Also test implicit default ID ("pinned-widget") when an HTML widget already holds it.
  store.pin("hq0:inbox", { id: "pinned-widget", html: "<div>default-id-html</div>" });
  const overwriteImplicitDefaultId = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        url: "https://momento.dynacom.dev/embed/project-tree",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(overwriteImplicitDefaultId, false, "right-panel must check implicit pinned-widget ID ownership");

  const stringFeedPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "rp-string-feed",
        url: "https://momento.dynacom.dev/embed/project-tree",
        attentionFeed: "https://momento.dynacom.dev/embed/attention-feed",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(stringFeedPin, false, "right-panel must reject non-object string attentionFeed");

  // 3. RightPanelSurfaceFrame returns a referentially stable snapshot when chatKey is null.
  let pinnedSnap1 = null;
  let pinnedSnap2 = null;
  let snapCalls = 0;
  const mockReact = {
    useRef: (init) => ({ current: init }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useEffect: () => {},
    useSyncExternalStore: (_sub, getSnap) => {
      const a = getSnap();
      const b = getSnap();
      snapCalls += 1;
      if (snapCalls === 2) {
        pinnedSnap1 = a;
        pinnedSnap2 = b;
      }
      return a;
    },
  };
  RightPanelSurfaceFrame({
    React: mockReact,
    jsx: (type, props) => ({ type, props }),
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    panelsLoaded: true,
    chatKey: null,
    pinnedStore: store,
  });
  assert.strictEqual(pinnedSnap1, pinnedSnap2, "getPinnedSnapshot must return a stable reference when chatKey is null");
});
