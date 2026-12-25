import assert from "node:assert/strict";
import test from "node:test";

import {
  findSplitChatKeyForElement,
  findSplitFocusPane,
  findSplitScopedSelector,
  isInSplitFocusScope,
} from "../src/chat-splits.mjs";
import {
  EmbedWidgetFrame,
  WIDGET_PROTOCOL,
  WarmComposerEmbedLayer,
  createEmbedWidgetStateCache,
  createThemeStore,
  createWarmEmbedHostRegistry,
  handleEmbedWidgetMessage,
  isIframeFocusedInContainer,
} from "../src/composer-widget-slot.mjs";

function makeElement(attrs = {}, children = []) {
  const el = {
    attrs: { ...attrs },
    dataset: {},
    children: [],
    parentElement: null,
    isConnected: true,
    focused: false,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name);
    },
    matches(selector) {
      return selector.split(",").some((part) => {
        const trimmed = part.trim();
        const attrMatches = [...trimmed.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
        if (attrMatches.length === 0) return false;
        return attrMatches.every(([, attr, val]) => {
          if (!Object.prototype.hasOwnProperty.call(this.attrs, attr)) return false;
          return val === undefined || this.attrs[attr] === val;
        });
      });
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
    focus() {
      this.focused = true;
    },
  };
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      el.dataset[camel] = v;
    }
  }
  for (const child of children) {
    child.parentElement = el;
    el.children.push(child);
  }
  return el;
}

function makeSplitDom({ activePane = "env:pane-2", transientRoute = false } = {}) {
  const sidebarArea = makeElement({ "data-workspace-area": "sidebar" });

  const pane1Toggle = makeElement({ "data-right-panel-toggle": "true", "data-id": "toggle-1" });
  const pane1Panel = makeElement({ "data-workspace-area": "panel", "data-id": "panel-1" });
  const pane1Composer = makeElement({ "data-workspace-area": "composer", "data-id": "composer-1" });
  const pane1Details = makeElement({ "data-workspace-area": "details", "data-id": "details-1" });
  const pane1 = makeElement(
    {
      "data-t3-split-chat": "env:pane-1",
      ...(!transientRoute && activePane === "env:pane-1" ? { "data-split-active": "true" } : {}),
    },
    [pane1Toggle, pane1Panel, pane1Composer, pane1Details],
  );

  const pane2Toggle = makeElement({ "data-right-panel-toggle": "true", "data-id": "toggle-2" });
  const pane2Panel = makeElement({ "data-workspace-area": "panel", "data-id": "panel-2" });
  const pane2Composer = makeElement({ "data-workspace-area": "composer", "data-id": "composer-2" });
  const pane2Details = makeElement({ "data-workspace-area": "details", "data-id": "details-2" });
  const pane2 = makeElement(
    {
      "data-t3-split-chat": "env:pane-2",
      ...(!transientRoute && activePane === "env:pane-2" ? { "data-split-active": "true" } : {}),
    },
    [pane2Toggle, pane2Panel, pane2Composer, pane2Details],
  );

  const chrome1 = makeElement({
    "data-t3-split-pane": "env:pane-1",
    ...(activePane === "env:pane-1" ? { "data-t3-split-focused": "true" } : {}),
  });
  const chrome2 = makeElement({
    "data-t3-split-pane": "env:pane-2",
    ...(activePane === "env:pane-2" ? { "data-t3-split-focused": "true" } : {}),
  });

  const warmIframe2 = makeElement({ "data-id": "warm-iframe-2" });
  const warmPane2 = makeElement(
    { "data-t3-warm-embed-pane": "second", "data-t3-warm-embed-chat": "env:pane-2" },
    [warmIframe2],
  );

  const workspace = makeElement(
    {
      ...(!transientRoute && activePane ? { "data-t3-split-active": activePane } : {}),
    },
    [sidebarArea, pane1, chrome1, pane2, chrome2, warmPane2],
  );

  return {
    doc: workspace,
    sidebarArea,
    pane1,
    pane1Toggle,
    pane1Panel,
    pane1Composer,
    pane1Details,
    pane2,
    pane2Toggle,
    pane2Panel,
    pane2Composer,
    pane2Details,
    warmPane2,
    warmIframe2,
  };
}

test("mo-n20adp: findSplitFocusPane resolves explicit chatKey, pane element, warm embed iframe, active pane, and transient focused chrome", () => {
  const dom = makeSplitDom({ activePane: "env:pane-2" });
  assert.equal(findSplitFocusPane(dom.doc), dom.pane2);
  assert.equal(findSplitFocusPane(dom.doc, "env:pane-2"), dom.pane2);
  assert.equal(findSplitFocusPane(dom.doc, "env:pane-1"), dom.pane1);
  assert.equal(findSplitFocusPane(dom.doc, dom.pane2Composer), dom.pane2);
  assert.equal(findSplitFocusPane(dom.doc, dom.warmIframe2), dom.pane2);

  // During 1-frame route transitions, data-split-active is transiently absent
  // while data-t3-split-focused remains set on the focused pane chrome.
  const transientDom = makeSplitDom({ activePane: "env:pane-2", transientRoute: true });
  assert.equal(findSplitFocusPane(transientDom.doc), transientDom.pane2);

  // Single non-split view has no split panes; returns null so global queries work normally.
  const singleDoc = makeElement({}, [makeElement({ "data-workspace-area": "composer" })]);
  assert.equal(findSplitFocusPane(singleDoc), null);
});

test("mo-n20adp: isInSplitFocusScope blocks inactive top-left pane while keeping target pane and global shell areas", () => {
  const dom = makeSplitDom({ activePane: "env:pane-2" });
  const scope = findSplitFocusPane(dom.doc, "env:pane-2");

  // Top-left pane areas must be excluded when pane-2 is focused.
  assert.equal(isInSplitFocusScope(dom.pane1Panel, scope), false);
  assert.equal(isInSplitFocusScope(dom.pane1Composer, scope), false);
  assert.equal(isInSplitFocusScope(dom.pane1Details, scope), false);

  // Target pane areas and global shell areas (sidebar outside any split pane) are allowed.
  assert.equal(isInSplitFocusScope(dom.pane2Panel, scope), true);
  assert.equal(isInSplitFocusScope(dom.pane2Composer, scope), true);
  assert.equal(isInSplitFocusScope(dom.pane2Details, scope), true);
  assert.equal(isInSplitFocusScope(dom.sidebarArea, scope), true);

  // Simulated IB workspace area query: even though pane1Panel comes first in DOM order,
  // filtering with isInSplitFocusScope picks pane2Panel and never pane1Panel.
  const visibleAreas = dom.doc
    .querySelectorAll("[data-workspace-area]")
    .filter((el) => isInSplitFocusScope(el, scope));
  assert.equal(
    visibleAreas.find((el) => el.dataset.workspaceArea === "panel"),
    dom.pane2Panel,
  );
  assert.equal(
    visibleAreas.find((el) => el.dataset.workspaceArea === "composer"),
    dom.pane2Composer,
  );
  assert.equal(
    visibleAreas.find((el) => el.dataset.workspaceArea === "details"),
    dom.pane2Details,
  );
  assert.equal(
    visibleAreas.find((el) => el.dataset.workspaceArea === "sidebar"),
    dom.sidebarArea,
  );
});

test("mo-n20adp: findSplitScopedSelector resolves pane-2 right-panel toggle even after panel element detaches", () => {
  const dom = makeSplitDom({ activePane: "env:pane-2" });
  // Connected panel inside pane-2 resolves pane-2's toggle (not pane-1's first-in-DOM toggle).
  assert.equal(
    findSplitScopedSelector(dom.doc, "[data-right-panel-toggle]", dom.pane2Panel),
    dom.pane2Toggle,
  );

  // Detached panel (queueMicrotask after React unmount) falls back to active pane-2, still not pane-1.
  const detachedPanel = makeElement({ "data-workspace-area": "panel" });
  detachedPanel.isConnected = false;
  assert.equal(
    findSplitScopedSelector(dom.doc, "[data-right-panel-toggle]", detachedPanel),
    dom.pane2Toggle,
  );
});

test("mo-n20adp: WarmComposerEmbedLayer wires onPointerDownCapture and onFocusCapture to activate its owning pane", () => {
  let activated = 0;
  const fakeReact = {
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial }),
    useSyncExternalStore: (_sub, getSnap) => getSnap(),
  };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [
      {
        widgetId: "momento-feed",
        kind: "url",
        title: "Momento",
        url: "https://momento.example.test/embed/pinned-feed",
        height: 44,
      },
    ],
  };
  const themeStore = createThemeStore();
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();

  const tree = WarmComposerEmbedLayer({
    React: fakeReact,
    jsx: (type, props, key) => ({ type, props, key }),
    paneId: "second",
    chatKey: "env:pane-2",
    paneVisible: true,
    modalOpen: false,
    box: { x: 50, y: 0, width: 50, height: 100 },
    onActivate: () => {
      activated += 1;
    },
    warmEmbedRegistry,
    runtimeConfigStore,
    themeStore,
    embedStateCache,
  });

  assert.equal(tree.type, "div");
  assert.equal(tree.props["data-t3-warm-embed-chat"], "env:pane-2");
  assert.equal(typeof tree.props.onPointerDownCapture, "function");
  assert.equal(typeof tree.props.onFocusCapture, "function");

  tree.props.onPointerDownCapture();
  tree.props.onFocusCapture();
  assert.equal(activated, 2);
});

test("mo-myngw2: findSplitChatKeyForElement and isIframeFocusedInContainer identify split-pane iframes accurately", () => {
  const dom = makeSplitDom({ activePane: "env:pane-1" });
  assert.equal(findSplitChatKeyForElement(dom.pane2Composer), "env:pane-2");
  assert.equal(findSplitChatKeyForElement(dom.warmIframe2), "env:pane-2");
  assert.equal(findSplitChatKeyForElement(dom.sidebarArea), null);

  const iframe = { tagName: "IFRAME", isConnected: true };
  const button = { tagName: "BUTTON", isConnected: true };
  const otherIframe = { tagName: "IFRAME", isConnected: true };
  const disconnectedIframe = { tagName: "IFRAME", isConnected: false };
  const container = {
    contains: (el) => el === iframe || el === button || el === disconnectedIframe,
  };

  assert.equal(isIframeFocusedInContainer(container, { activeElement: iframe }), true);
  assert.equal(isIframeFocusedInContainer(container, { activeElement: button }), false);
  assert.equal(isIframeFocusedInContainer(container, { activeElement: otherIframe }), false);
  assert.equal(isIframeFocusedInContainer(container, { activeElement: disconnectedIframe }), false);
  assert.equal(isIframeFocusedInContainer(container, { activeElement: null }), false);
});

test("mo-myngw2: WarmComposerEmbedLayer activates its pane on window blur/focus when its iframe receives focus", async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
  };
  const iframeB = { tagName: "IFRAME", isConnected: true };
  const iframeA = { tagName: "IFRAME", isConnected: true };
  const layerEl = {
    contains: (el) => el === iframeB,
  };
  const fakeDoc = { activeElement: null };
  globalThis.window = fakeWindow;
  globalThis.document = fakeDoc;

  const cleanups = [];
  let activated = 0;
  try {
    const refs = [];
    const fakeReact = {
      useCallback: (fn) => fn,
      useEffect: (fn) => {
        const cleanup = fn();
        if (typeof cleanup === "function") cleanups.push(cleanup);
      },
      useRef: (initial) => {
        const ref = { current: initial };
        refs.push(ref);
        return ref;
      },
      useSyncExternalStore: (_sub, getSnap) => getSnap(),
    };
    const runtimeConfigStore = {
      subscribe: () => () => {},
      getSnapshot: () => [
        {
          widgetId: "momento-feed",
          kind: "url",
          title: "Momento",
          url: "https://momento.example.test/embed/pinned-feed",
          height: 44,
        },
      ],
    };

    const tree = WarmComposerEmbedLayer({
      React: fakeReact,
      jsx: (type, props, key) => ({ type, props, key }),
      paneId: "second",
      chatKey: "env:pane-2",
      paneVisible: true,
      modalOpen: false,
      box: { x: 50, y: 0, width: 50, height: 100 },
      onActivate: () => {
        activated += 1;
      },
      warmEmbedRegistry: createWarmEmbedHostRegistry(),
      runtimeConfigStore,
      themeStore: createThemeStore(),
      embedStateCache: createEmbedWidgetStateCache(),
    });
    // Attach the simulated DOM container to layerRef (first ref in WarmComposerEmbedLayer).
    tree.props.ref.current = layerEl;

    // Clicking pane-1's iframe does not activate pane-2.
    fakeDoc.activeElement = iframeA;
    fakeWindow.dispatch("blur");
    assert.equal(activated, 0);

    // Clicking pane-2's iframe synchronously updates activeElement on window blur -> activates pane-2.
    fakeDoc.activeElement = iframeB;
    fakeWindow.dispatch("blur");
    assert.equal(activated, 1);

    // Deferred activeElement update (browser updates activeElement on next macrotask after blur).
    fakeDoc.activeElement = null;
    fakeWindow.dispatch("blur");
    fakeDoc.activeElement = iframeB;
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(activated, 2);

    // Alt-tabbing back directly into pane-2's iframe triggers window focus with activeElement = iframeB.
    fakeDoc.activeElement = iframeB;
    fakeWindow.dispatch("focus");
    assert.equal(activated, 3);

    for (const cleanup of cleanups) cleanup();
    fakeWindow.dispatch("blur");
    assert.equal(activated, 3, "cleanup removes window listeners");
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});

test("mo-myngw2: handleEmbedWidgetMessage invokes onUserInteract only for user-initiated actions", () => {
  const origin = "https://momento.example.test";
  const iframeWindow = { postMessage() {} };
  const interactions = [];
  const baseOpts = {
    iframeWindow,
    widgetOrigin: origin,
    widgetId: "momento-feed",
    chatKey: "env:pane-2",
    isDefault: true,
    allowVoice: true,
    allowHostApprovals: true,
    allowRightPanel: true,
    openRightPanel: () => true,
    hostApprovalsStore: { submitApprovalDecision: () => ({ ok: true }) },
    voiceDockStore: {
      handleVoiceTargetMessage: () => true,
      handleVoiceRequestMessage: () => ({ handled: true }),
    },
    onUserInteract: (kind) => interactions.push(kind),
  };

  const send = (payload) => handleEmbedWidgetMessage(
    { source: iframeWindow, origin, data: { protocol: WIDGET_PROTOCOL, ...payload } },
    baseOpts,
  );

  // Background / non-interactive messages must NOT activate the pane.
  send({ type: "t3:widget_ready" });
  send({ type: "t3:widget_attention", state: "needs_input" });
  send({ type: "t3:voice_target", active: false });
  assert.deepEqual(interactions, []);

  // User-initiated messages MUST invoke onUserInteract.
  send({ type: "t3:approval_decision", requestId: "req-1", decision: "accept" });
  send({ type: "t3:open_right_panel", requestId: "rp-1", path: "/embed/panel" });
  send({ type: "t3:voice_target", active: true });
  send({ type: "t3:voice_request", action: "start" });
  assert.deepEqual(interactions, [
    "approval_decision",
    "open_right_panel",
    "voice_target",
    "voice_request",
  ]);
});

test("mo-myngw2: EmbedWidgetFrame triggers onUserInteract on live expanded toggle, never on hydration or badge updates", () => {
  const origWindow = globalThis.window;
  const listeners = new Set();
  globalThis.window = {
    addEventListener(type, fn) {
      if (type === "message") listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "message") listeners.delete(fn);
    },
  };

  const cleanups = [];
  const interactions = [];
  try {
    const iframeWindow = { postMessage() {} };
    const stateSlots = [];
    let stateIdx = 0;
    const refs = [];
    let refIdx = 0;
    const fakeReact = {
      useCallback: (fn) => fn,
      useEffect: (fn) => {
        const cleanup = fn();
        if (typeof cleanup === "function") cleanups.push(cleanup);
      },
      useRef: (initial) => {
        if (!refs[refIdx]) refs[refIdx] = { current: initial };
        return refs[refIdx++];
      },
      useState: (initial) => {
        const idx = stateIdx++;
        if (!(idx in stateSlots)) {
          stateSlots[idx] = typeof initial === "function" ? initial() : initial;
        }
        return [
          stateSlots[idx],
          (next) => {
            stateSlots[idx] = typeof next === "function" ? next(stateSlots[idx]) : next;
          },
        ];
      },
    };
    const widget = {
      widgetId: "momento-feed",
      kind: "url",
      title: "Momento",
      url: "https://momento.example.test/embed/pinned-feed",
      origin: "https://momento.example.test",
      height: 44,
      isDefault: true,
    };
    const embedStateCache = createEmbedWidgetStateCache();
    const tree = EmbedWidgetFrame({
      React: fakeReact,
      jsx: (type, props, key) => ({ type, props, key }),
      widget,
      context: { chatKey: "env:pane-2", threadId: "pane-2", environmentId: "env", theme: "dark" },
      onVisibilityChange: () => {},
      onUnpin: null,
      openThread: () => ({ ok: true }),
      onUserInteract: (kind) => interactions.push(kind),
      embedStateCache,
      forceHidden: false,
      suspendContext: false,
    });
    // Wire iframe ref so event.source === iframeRef.current.contentWindow matches.
    const iframeNode = tree.props.children[0];
    iframeNode.props.ref({ contentWindow: iframeWindow });

    const emit = (payload) => {
      for (const fn of [...listeners]) {
        fn({
          source: iframeWindow,
          origin: widget.origin,
          data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", chatKey: "env:pane-2", ...payload },
        });
      }
    };

    // 1. Initial hydration (visible: false -> true, collapsed) must NOT trigger onUserInteract.
    emit({ visible: true, expanded: false, height: 44 });
    assert.deepEqual(interactions, []);

    // 2. Background badge/height update while collapsed must NOT trigger onUserInteract.
    emit({ visible: true, expanded: false, height: 46, badge: "2" });
    assert.deepEqual(interactions, []);

    // 3. User clicks pill to expand (expanded: false -> true) MUST trigger onUserInteract.
    emit({ visible: true, expanded: true, height: 320 });
    assert.deepEqual(interactions, ["widget_state_toggle"]);

    // 4. Background height update while expanded must NOT trigger onUserInteract.
    emit({ visible: true, expanded: true, height: 360 });
    assert.deepEqual(interactions, ["widget_state_toggle"]);

    // 5. User clicks pill header to collapse (expanded: true -> false) MUST trigger onUserInteract.
    emit({ visible: true, expanded: false, height: 44 });
    assert.deepEqual(interactions, ["widget_state_toggle", "widget_state_toggle"]);

    for (const cleanup of cleanups) cleanup();
  } finally {
    globalThis.window = origWindow;
  }
});

test("mo-myngw2 R1: WarmComposerEmbedLayer blocks delayed widget_state collapse and delayed send_message when focus has moved back to Pane A", () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const fakeWindow = {
    addEventListener() {},
    removeEventListener() {},
  };
  const iframeB = { tagName: "IFRAME", isConnected: true };
  const composerA = { tagName: "TEXTAREA", isConnected: true };
  const layerEl = {
    contains: (el) => el === iframeB,
  };
  const fakeDoc = { activeElement: composerA };
  globalThis.window = fakeWindow;
  globalThis.document = fakeDoc;

  let activated = 0;
  try {
    const fakeReact = {
      useCallback: (fn) => fn,
      useEffect: () => {},
      useRef: (initial) => ({ current: initial }),
      useSyncExternalStore: (_sub, getSnap) => getSnap(),
    };
    const runtimeConfigStore = {
      subscribe: () => () => {},
      getSnapshot: () => [
        {
          widgetId: "momento-feed",
          kind: "url",
          title: "Momento",
          url: "https://momento.example.test/embed/pinned-feed",
          height: 44,
        },
      ],
    };

    const tree = WarmComposerEmbedLayer({
      React: fakeReact,
      jsx: (type, props, key) => ({ type, props, key }),
      paneId: "second",
      chatKey: "env:pane-2",
      paneVisible: true,
      modalOpen: false,
      box: { x: 50, y: 0, width: 50, height: 100 },
      onActivate: () => {
        activated += 1;
      },
      warmEmbedRegistry: createWarmEmbedHostRegistry(),
      runtimeConfigStore,
      themeStore: createThemeStore(),
      embedStateCache: createEmbedWidgetStateCache(),
    });
    tree.props.ref.current = layerEl;
    const overlayItem = tree.props.children[0];
    const onUserInteract = overlayItem.props.onUserInteract;
    assert.equal(typeof onUserInteract, "function");

    // 1. Late collapse (e.g. 220ms after user clicked back to Pane A composer) must NOT steal active pane.
    fakeDoc.activeElement = composerA;
    onUserInteract("widget_state_toggle");
    assert.equal(activated, 0, "delayed collapse must not steal active pane when focus is in Pane A");

    // 2. Late send_message (API response after user returned to Pane A composer) must NOT steal active pane.
    onUserInteract("t3:send_message");
    assert.equal(activated, 0, "delayed send_message must not steal active pane when focus is in Pane A");

    // 3. When Pane B's iframe actually holds focus (e.g. direct iframe-A -> iframe-B click), activation succeeds.
    fakeDoc.activeElement = iframeB;
    onUserInteract("widget_state_toggle");
    onUserInteract("approval_decision");
    assert.equal(activated, 2, "focused Pane B iframe interactions still activate Pane B");
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});
