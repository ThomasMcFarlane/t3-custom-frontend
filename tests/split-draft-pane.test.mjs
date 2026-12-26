import assert from "node:assert/strict";
import test from "node:test";

import {
  createSplitWorkspace,
  handleSplitNavigate,
  isDraftKey,
  parseDraftKey,
  parsePaneKey,
  parseThreadKey,
  placeChat,
  resolveSplitEventKey,
  routeKeyForTarget,
  sanitizeLayoutForStorage,
  splitBreadcrumb,
} from "../src/chat-splits.mjs";
import {
  isHostDraftChatKey,
  parseChatKey,
  parseThreadTarget,
} from "../src/t3-composer-bridge.mjs";
import {
  resolveHostThreadId,
} from "../src/momento-bridge.mjs";

const STORAGE_KEY = "t3code:hosted-chat-splits:v1";

function createTestHarness() {
  const listeners = new Map();
  const storage = new Map();

  const win = {
    location: { pathname: "/" },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return;
      for (const fn of [...set]) fn(event);
    },
  };

  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, String(value)); },
    removeItem: (key) => { storage.delete(key); },
    _map: storage,
  };

  const prevWindow = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const prevLocation = globalThis.location;
  globalThis.window = win;
  globalThis.localStorage = localStorage;
  globalThis.location = win.location;

  let isRendering = false;
  let needsRerender = false;
  let currentFiber = null;
  let hookIndex = 0;
  let rootFiber = null;
  let rootElement = null;
  let pendingEffects = [];
  let pendingLayoutEffects = [];

  function jsx(type, props, key = null) {
    return { type, props: props ?? {}, key };
  }

  function sameKey(a, b) {
    return a.type === b.type && (a.key ?? null) === (b.key ?? null);
  }

  function flattenChildren(children) {
    const out = [];
    const walk = (item) => {
      if (item == null || item === false || item === true) return;
      if (Array.isArray(item)) {
        for (const c of item) walk(c);
        return;
      }
      out.push(item);
    };
    walk(children);
    return out;
  }

  function unmountFiber(fiber) {
    if (!fiber) return;
    for (const child of fiber.children ?? []) unmountFiber(child);
    for (const hook of fiber.hooks ?? []) {
      if (hook?.cleanup) {
        hook.cleanup();
        hook.cleanup = null;
      }
      if (hook?.unsubscribe) {
        hook.unsubscribe();
        hook.unsubscribe = null;
      }
    }
  }

  function renderElement(element, prevFiber) {
    if (element == null || element === false || element === true) {
      if (prevFiber) unmountFiber(prevFiber);
      return null;
    }
    if (typeof element !== "object") {
      if (prevFiber) unmountFiber(prevFiber);
      return { type: "#text", text: String(element), props: {}, key: null, hooks: [], children: [] };
    }
    const reusable = prevFiber && sameKey(prevFiber, element) ? prevFiber : null;
    if (prevFiber && !reusable) unmountFiber(prevFiber);

    const fiber = reusable ?? {
      type: element.type,
      key: element.key ?? null,
      props: element.props,
      hooks: [],
      children: [],
      output: null,
    };
    fiber.props = element.props;

    if (typeof element.type === "function") {
      const prevFiberCtx = currentFiber;
      const prevHookIndex = hookIndex;
      currentFiber = fiber;
      hookIndex = 0;
      const rendered = element.type(element.props);
      currentFiber = prevFiberCtx;
      hookIndex = prevHookIndex;
      const nextChildren = flattenChildren(rendered);
      fiber.children = reconcileChildren(fiber.children, nextChildren);
      fiber.output = rendered;
      return fiber;
    }

    const nextChildren = flattenChildren(element.props?.children);
    fiber.children = reconcileChildren(fiber.children, nextChildren);
    return fiber;
  }

  function reconcileChildren(prevChildren, nextElements) {
    const nextFibers = [];
    const prevByKey = new Map();
    const used = new Set();

    prevChildren.forEach((child, idx) => {
      if (child && child.key != null) prevByKey.set(child.key, { child, idx });
    });

    for (let i = 0; i < nextElements.length; i++) {
      const el = nextElements[i];
      if (el == null || el === false || el === true) {
        nextFibers.push(null);
        continue;
      }
      let match = null;
      if (typeof el === "object" && el.key != null && prevByKey.has(el.key)) {
        const entry = prevByKey.get(el.key);
        if (!used.has(entry.idx)) {
          match = entry.child;
          used.add(entry.idx);
        }
      } else if (i < prevChildren.length && !used.has(i) && prevChildren[i]?.key == null) {
        match = prevChildren[i];
        used.add(i);
      }
      nextFibers.push(renderElement(el, match));
    }

    prevChildren.forEach((child, idx) => {
      if (!used.has(idx)) unmountFiber(child);
    });

    return nextFibers;
  }

  function flushEffects(list) {
    for (const hook of list) {
      if (!hook.dirty) continue;
      hook.dirty = false;
      hook.cleanup?.();
      hook.cleanup = typeof hook.fn === "function" ? hook.fn() : null;
    }
  }

  function flushRender() {
    if (isRendering) {
      needsRerender = true;
      return;
    }
    isRendering = true;
    try {
      for (let pass = 0; pass < 8; pass++) {
        needsRerender = false;
        pendingEffects = [];
        pendingLayoutEffects = [];
        rootFiber = renderElement(rootElement, rootFiber);
        const layout = pendingLayoutEffects;
        const effects = pendingEffects;
        flushEffects(layout);
        flushEffects(effects);
        if (!needsRerender && pendingEffects.length === 0 && pendingLayoutEffects.length === 0) break;
      }
    } finally {
      isRendering = false;
    }
  }

  const React = {
    use: () => null,
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
    useRef(initial) {
      const fiber = currentFiber;
      const i = hookIndex++;
      if (i >= fiber.hooks.length) fiber.hooks.push({ kind: "ref", current: initial });
      return fiber.hooks[i];
    },
    useState(initial) {
      const fiber = currentFiber;
      const i = hookIndex++;
      if (i >= fiber.hooks.length) {
        const value = typeof initial === "function" ? initial() : initial;
        fiber.hooks.push({ kind: "state", value });
      }
      const hook = fiber.hooks[i];
      const setState = (next) => {
        const nextVal = typeof next === "function" ? next(hook.value) : next;
        if (!Object.is(nextVal, hook.value)) {
          hook.value = nextVal;
          flushRender();
        }
      };
      return [hook.value, setState];
    },
    useEffect(fn, deps) {
      const fiber = currentFiber;
      const i = hookIndex++;
      const prev = fiber.hooks[i];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (!prev) {
        const hook = { kind: "effect", fn, deps, cleanup: null, dirty: true };
        fiber.hooks.push(hook);
        pendingEffects.push(hook);
      } else if (changed) {
        prev.fn = fn;
        prev.deps = deps;
        prev.dirty = true;
        pendingEffects.push(prev);
      }
    },
    useLayoutEffect(fn, deps) {
      const fiber = currentFiber;
      const i = hookIndex++;
      const prev = fiber.hooks[i];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (!prev) {
        const hook = { kind: "layoutEffect", fn, deps, cleanup: null, dirty: true };
        fiber.hooks.push(hook);
        pendingLayoutEffects.push(hook);
      } else if (changed) {
        prev.fn = fn;
        prev.deps = deps;
        prev.dirty = true;
        pendingLayoutEffects.push(prev);
      }
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const fiber = currentFiber;
      const i = hookIndex++;
      const snap = getSnapshot();
      if (i >= fiber.hooks.length) {
        const hook = { kind: "syncStore", subscribe, value: snap, unsubscribe: null };
        hook.unsubscribe = subscribe(() => flushRender());
        fiber.hooks.push(hook);
      } else {
        fiber.hooks[i].value = snap;
      }
      return snap;
    },
  };

  function collectFibers(predicate, fiber = rootFiber, out = []) {
    if (!fiber) return out;
    if (predicate(fiber)) out.push(fiber);
    for (const child of fiber.children ?? []) collectFibers(predicate, child, out);
    return out;
  }

  return {
    React,
    jsx,
    win,
    localStorage,
    render(el) {
      rootElement = el;
      flushRender();
    },
    findAll(predicate) {
      return collectFibers(predicate);
    },
    cleanup() {
      unmountFiber(rootFiber);
      rootFiber = null;
      globalThis.window = prevWindow;
      globalThis.localStorage = prevStorage;
      globalThis.location = prevLocation;
    },
  };
}

function makeWorkspace(harness, { savedLayout = null, navigateCalls = [] } = {}) {
  if (savedLayout) {
    harness.localStorage.setItem(STORAGE_KEY, JSON.stringify(savedLayout));
  }
  const SidebarInset = (props) => harness.jsx("main", props);
  const ComposerContext = ({ children }) => children;
  const ThreadRouteView = ({ target, background, split }) =>
    harness.jsx("div", {
      "data-thread-view": target?.kind === "draft" ? `draft:${target.draftId}` : `${target.threadRef.environmentId}:${target.threadRef.threadId}`,
      "data-target-kind": target?.kind,
      "data-background": String(Boolean(background)),
      "data-split-inactive": String(Boolean(split?.inactive)),
      "data-split-hidden": String(Boolean(split?.hidden)),
    });

  const SplitWorkspace = createSplitWorkspace({
    React: harness.React,
    jsx: harness.jsx,
    SidebarInset,
    ThreadRouteView,
    useNavigate: () => (opts) => { navigateCalls.push(opts); },
    ComposerContext,
    warmEmbedRegistry: {
      syncPanes() {},
      flushPaneMapping() {},
      subscribe: () => () => {},
      getSnapshot: () => ({ hosts: [] }),
    },
    runtimeConfigStore: {
      load() {},
      subscribe: () => () => {},
      getSnapshot: () => ({ loaded: true, defaultWidgets: [], attentionFeeds: [] }),
    },
    themeStore: {
      subscribe: () => () => {},
      getSnapshot: () => ({ resolvedTheme: "dark" }),
    },
    embedStateCache: {
      subscribe: () => () => {},
      getSnapshot: () => null,
      get: () => null,
    },
  });
  return SplitWorkspace;
}

test("mo-en2spx: draft key helpers distinguish drafts from server thread keys", () => {
  assert.equal(isDraftKey("draft:abc-123"), true);
  assert.equal(isDraftKey("draft:"), false);
  assert.equal(isDraftKey("hq0:thread-1"), false);

  assert.deepEqual(parseDraftKey("draft:abc-123"), { draftId: "abc-123" });
  assert.equal(parseDraftKey("hq0:thread-1"), null);

  assert.equal(parseThreadKey("draft:abc-123"), null);
  assert.deepEqual(parseThreadKey("hq0:thread-1"), { environmentId: "hq0", threadId: "thread-1" });

  assert.deepEqual(parsePaneKey("draft:abc-123"), { kind: "draft", draftId: "abc-123" });
  assert.deepEqual(parsePaneKey("hq0:thread-1"), {
    kind: "server",
    threadRef: { environmentId: "hq0", threadId: "thread-1" },
  });
  assert.equal(parsePaneKey("invalid"), null);

  assert.equal(routeKeyForTarget({ kind: "draft", draftId: "d1" }), "draft:d1");
  assert.equal(
    routeKeyForTarget({ kind: "server", threadRef: { environmentId: "hq0", threadId: "t1" } }),
    "hq0:t1",
  );
  assert.equal(routeKeyForTarget(null), null);
});

test("mo-en2spx: sanitizeLayoutForStorage strips ephemeral draft panes without losing server panes", () => {
  const twoPane = {
    tree: {
      axis: "x",
      ratio: 0.4,
      first: { tabs: ["hq0:pane-A"], selected: "hq0:pane-A" },
      second: { tabs: ["draft:d1"], selected: "draft:d1" },
    },
    active: "draft:d1",
    maximised: true,
  };
  assert.deepEqual(sanitizeLayoutForStorage(twoPane), {
    tree: { tabs: ["hq0:pane-A"], selected: "hq0:pane-A" },
    active: "hq0:pane-A",
    maximised: false,
  });

  const onlyDraft = {
    tree: { tabs: ["draft:d1"], selected: "draft:d1" },
    active: "draft:d1",
    maximised: false,
  };
  assert.deepEqual(sanitizeLayoutForStorage(onlyDraft), {
    tree: null,
    active: null,
    maximised: false,
  });
});

test("mo-en2spx: placeChat allows dragging/placing a draft pane", () => {
  const tree = {
    axis: "x",
    ratio: 0.5,
    first: { tabs: ["hq0:A"], selected: "hq0:A" },
    second: { tabs: ["hq0:B"], selected: "hq0:B" },
  };
  const next = placeChat(tree, "draft:d1", "hq0:B", "right");
  assert.equal(next.axis, "x");
  assert.equal(next.second.axis, "x");
  assert.deepEqual(next.second.second, { tabs: ["draft:d1"], selected: "draft:d1" });
});

test("mo-en2spx: opening a draft in a 2-pane split keeps sibling pane mounted and scopes draft to active pane", () => {
  const harness = createTestHarness();
  try {
    const navigateCalls = [];
    const SplitWorkspace = makeWorkspace(harness, {
      navigateCalls,
      savedLayout: {
        tree: {
          axis: "x",
          ratio: 0.5,
          first: { tabs: ["hq0:A"], selected: "hq0:A" },
          second: { tabs: ["hq0:B"], selected: "hq0:B" },
        },
        active: "hq0:B",
        maximised: false,
      },
    });

    const fallbackEl = harness.jsx("div", { "data-fallback": "true" });
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "draft", draftId: "new-draft-1" },
      modalOpen: false,
      fallback: fallbackEl,
    }));

    // Workspace must remain visible (not replaced by fallback).
    const workspace = harness.findAll((f) => f.props?.className === "t3-split-workspace surface-grain")[0];
    assert.ok(workspace, "SplitWorkspace must remain mounted");
    assert.equal(workspace.props.hidden, false);
    assert.equal(workspace.props["data-t3-split-active"], "draft:new-draft-1");
    assert.equal(harness.findAll((f) => f.props?.["data-fallback"] === "true").length, 0);

    // Both sibling server pane A and active draft pane must be mounted.
    // In Chat-splits tests, assert on the rendered section elements inside Chat.
  const panes = harness.findAll((f) => f.type === "section" && f.props?.className === "t3-split-chat");
    assert.equal(panes.length, 2);
    const paneKeys = panes.map((p) => p.props["data-t3-split-chat"]);
    assert.deepEqual(paneKeys, ["hq0:A", "draft:new-draft-1"]);
    assert.equal(panes[0].props["data-split-active"], undefined);
    assert.equal(panes[1].props["data-split-active"], true);

    // ThreadRouteView for the draft receives { kind: "draft", draftId }.
    const views = harness.findAll((f) => f.props?.["data-thread-view"]);
    assert.deepEqual(
      views.map((v) => ({ key: v.props["data-thread-view"], kind: v.props["data-target-kind"] })),
      [
        { key: "hq0:A", kind: "server" },
        { key: "draft:new-draft-1", kind: "draft" },
      ],
    );

    // S2: opening a draft in B must keep the last saved server layout [A, B] intact.
    const persisted = JSON.parse(harness.localStorage.getItem(STORAGE_KEY));
    assert.equal(JSON.stringify(persisted).includes("draft:"), false);
    assert.deepEqual(persisted, {
      tree: {
        axis: "x",
        ratio: 0.5,
        first: { tabs: ["hq0:A"], selected: "hq0:A" },
        second: { tabs: ["hq0:B"], selected: "hq0:B" },
      },
      active: "hq0:B",
      maximised: false,
    });
  } finally {
    harness.cleanup();
  }
});

test("mo-en2spx: switching focus between sibling server pane and draft pane preserves both panes", () => {
  const harness = createTestHarness();
  try {
    const navigateCalls = [];
    const SplitWorkspace = makeWorkspace(harness, {
      navigateCalls,
      savedLayout: {
        tree: {
          axis: "x",
          ratio: 0.5,
          first: { tabs: ["hq0:A"], selected: "hq0:A" },
          second: { tabs: ["hq0:B"], selected: "hq0:B" },
        },
        active: "hq0:B",
        maximised: false,
      },
    });

    // Open draft in active pane B.
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "draft", draftId: "draft-switch" },
      modalOpen: false,
      fallback: null,
    }));

    // Click sibling pane A.
    const paneA = harness.findAll((f) => f.props?.["data-t3-split-chat"] === "hq0:A")[0];
    assert.ok(paneA);
    paneA.props.onPointerDownCapture();

    assert.deepEqual(navigateCalls.at(-1), {
      to: "/$environmentId/$threadId",
      params: { environmentId: "hq0", threadId: "A" },
      replace: true,
    });

    // Re-render with router now at A: draft pane must still stay mounted.
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "server", threadRef: { environmentId: "hq0", threadId: "A" } },
      modalOpen: false,
      fallback: null,
    }));
    const panesAtA = harness.findAll((f) => f.props?.className === "t3-split-chat");
    assert.deepEqual(panesAtA.map((p) => p.props["data-t3-split-chat"]), ["hq0:A", "draft:draft-switch"]);
    assert.equal(panesAtA[0].props["data-split-active"], true);
    assert.equal(panesAtA[1].props["data-split-active"], undefined);

    // Click back to draft pane.
    const paneDraft = panesAtA[1];
    paneDraft.props.onPointerDownCapture();
    assert.deepEqual(navigateCalls.at(-1), {
      to: "/draft/$draftId",
      params: { draftId: "draft-switch" },
      replace: true,
    });
  } finally {
    harness.cleanup();
  }
});

test("mo-en2spx: promoting a draft pane to a server thread replaces the draft slot in-place", () => {
  const harness = createTestHarness();
  try {
    const SplitWorkspace = makeWorkspace(harness, {
      savedLayout: {
        tree: {
          axis: "x",
          ratio: 0.35,
          first: { tabs: ["hq0:A"], selected: "hq0:A" },
          second: { tabs: ["hq0:B"], selected: "hq0:B" },
        },
        active: "hq0:B",
        maximised: false,
      },
    });

    // Step 1: open draft in pane B.
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "draft", draftId: "promo-1" },
      modalOpen: false,
      fallback: null,
    }));

    // Step 2: upstream promotes draft -> server thread hq0:new-thread-99.
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "server", threadRef: { environmentId: "hq0", threadId: "new-thread-99" } },
      modalOpen: false,
      fallback: null,
    }));

    // In Chat-splits tests, assert on the rendered section elements inside Chat.
  const panes = harness.findAll((f) => f.type === "section" && f.props?.className === "t3-split-chat");
    assert.deepEqual(
      panes.map((p) => p.props["data-t3-split-chat"]),
      ["hq0:A", "hq0:new-thread-99"],
    );
    assert.equal(panes[0].props.style.width, "35%");
    assert.equal(panes[1].props.style.width, "65%");
    assert.equal(panes[1].props["data-split-active"], true);

    // Persisted layout now stores both server panes cleanly.
    const persisted = JSON.parse(harness.localStorage.getItem(STORAGE_KEY));
    assert.deepEqual(persisted, {
      tree: {
        axis: "x",
        ratio: 0.35,
        first: { tabs: ["hq0:A"], selected: "hq0:A" },
        second: { tabs: ["hq0:new-thread-99"], selected: "hq0:new-thread-99" },
      },
      active: "hq0:new-thread-99",
      maximised: false,
    });
  } finally {
    harness.cleanup();
  }
});

test("mo-en2spx: closing a draft pane returns focus to sibling server pane", () => {
  const harness = createTestHarness();
  try {
    const navigateCalls = [];
    const SplitWorkspace = makeWorkspace(harness, {
      navigateCalls,
      savedLayout: {
        tree: {
          axis: "x",
          ratio: 0.5,
          first: { tabs: ["hq0:A"], selected: "hq0:A" },
          second: { tabs: ["hq0:B"], selected: "hq0:B" },
        },
        active: "hq0:B",
        maximised: false,
      },
    });

    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "draft", draftId: "close-me" },
      modalOpen: false,
      fallback: null,
    }));

    harness.win.dispatchEvent({
      type: "t3-split-pane-command",
      detail: { action: "close", key: "draft:close-me" },
    });

    assert.deepEqual(navigateCalls.at(-1), {
      to: "/$environmentId/$threadId",
      params: { environmentId: "hq0", threadId: "A" },
      replace: true,
    });

    // In Chat-splits tests, assert on the rendered section elements inside Chat.
  const panes = harness.findAll((f) => f.type === "section" && f.props?.className === "t3-split-chat");
    assert.deepEqual(panes.map((p) => p.props["data-t3-split-chat"]), ["hq0:A"]);
    const persisted = JSON.parse(harness.localStorage.getItem(STORAGE_KEY));
    assert.deepEqual(persisted, {
      tree: { tabs: ["hq0:A"], selected: "hq0:A" },
      active: "hq0:A",
      maximised: false,
    });
  } finally {
    harness.cleanup();
  }
});

test("mo-en2spx: single-pane draft renders inside SplitWorkspace and preserves prior saved server layout", () => {
  const harness = createTestHarness();
  try {
    const prior = {
      tree: { tabs: ["hq0:solo"], selected: "hq0:solo" },
      active: "hq0:solo",
      maximised: false,
    };
    const SplitWorkspace = makeWorkspace(harness, { savedLayout: prior });

    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "draft", draftId: "single-draft" },
      modalOpen: false,
      fallback: harness.jsx("div", { "data-fallback": "true" }),
    }));

    // In Chat-splits tests, assert on the rendered section elements inside Chat.
  const panes = harness.findAll((f) => f.type === "section" && f.props?.className === "t3-split-chat");
    assert.deepEqual(panes.map((p) => p.props["data-t3-split-chat"]), ["draft:single-draft"]);
    assert.equal(panes[0].props["data-split-active"], true);
    assert.equal(harness.findAll((f) => f.props?.["data-fallback"] === "true").length, 0);

    // Must not overwrite saved server layout with an empty tree when only a draft is open.
    assert.deepEqual(JSON.parse(harness.localStorage.getItem(STORAGE_KEY)), prior);
  } finally {
    harness.cleanup();
  }
});

test("mo-en2spx R1 B1: handleSplitNavigate renders promoted Navigate, suppresses inactive, and closes unknown draft pane", () => {
  const harness = createTestHarness();
  try {
    const promotedNav = harness.jsx("Navigate", { to: "/$environmentId/$threadId", replace: true });
    const homeNav = harness.jsx("Navigate", { to: "/", replace: true });

    // Promoted draft renders Navigate when active, suppressed when inactive
    assert.equal(
      handleSplitNavigate(harness.React, harness.jsx, promotedNav, "draft:d1", false),
      promotedNav,
    );
    assert.equal(
      handleSplitNavigate(harness.React, harness.jsx, promotedNav, "draft:d1", true),
      null,
    );

    // Inactive unknown/missing draft must NOT navigate or close
    assert.equal(
      handleSplitNavigate(harness.React, harness.jsx, homeNav, "draft:missing", true),
      null,
    );

    // Active unknown/missing draft dispatches close command for its pane instead of navigating to "/"
    const commands = [];
    harness.win.addEventListener("t3-split-pane-command", (ev) => commands.push(ev.detail));
    const closeEl = handleSplitNavigate(harness.React, harness.jsx, homeNav, "draft:missing", false);
    assert.ok(closeEl && typeof closeEl.type === "function", "Expected CloseMissingDraftPane element");
    harness.render(closeEl);
    assert.deepEqual(commands, [{ action: "close", key: "draft:missing" }]);
  } finally {
    harness.cleanup();
  }
});

test("mo-en2spx R1 B2: splitBreadcrumb prepends pane controls for draft panes too", () => {
  const React = {
    isValidElement: (el) => Boolean(el && typeof el === "object" && el.props),
    Children: {
      toArray: (c) => (c == null ? [] : Array.isArray(c) ? c : [c]),
    },
    cloneElement: (el, _props, ...children) => ({
      ...el,
      props: { ...el.props, children },
    }),
  };
  const jsx = (type, props, key = null) => ({ type, props: props ?? {}, key });
  const baseEl = jsx("div", { className: "breadcrumb", children: [jsx("span", { children: "New thread" })] });

  const draftBreadcrumb = splitBreadcrumb(React, jsx, baseEl, "draft:d-ctrl-1");
  assert.notEqual(draftBreadcrumb, baseEl);
  assert.equal(draftBreadcrumb.props.children[0].props.className, "t3-split-breadcrumb-controls");
  assert.equal(draftBreadcrumb.props.children[0].props.children.props.chatKey, "draft:d-ctrl-1");

  const invalidBreadcrumb = splitBreadcrumb(React, jsx, baseEl, "draft:");
  assert.equal(invalidBreadcrumb, baseEl);
});

test("mo-en2spx R1 B3: resolveSplitEventKey scopes draft and server ChatViews while excluding embedded side chats", () => {
  // Draft pane via context (even when upstream ChatView wasn't passed splitPane prop)
  assert.equal(resolveSplitEventKey(false, undefined, { key: "draft:d1" }, "hq0:fallback"), "draft:d1");
  // Explicit string splitPane overrides context
  assert.equal(resolveSplitEventKey(false, "draft:explicit", { key: "draft:d1" }, "hq0:fallback"), "draft:explicit");
  // Boolean splitPane uses context key when available, otherwise fallback key
  assert.equal(resolveSplitEventKey(false, true, { key: "draft:d1" }, "hq0:fallback"), "draft:d1");
  assert.equal(resolveSplitEventKey(false, true, null, "hq0:server-1"), "hq0:server-1");
  // Embedded side chat inside a split pane is excluded
  assert.equal(resolveSplitEventKey(true, true, { key: "draft:d1" }, "hq0:server-1"), null);
  // Non-split ChatView returns null
  assert.equal(resolveSplitEventKey(false, undefined, null, "hq0:server-1"), null);
});

test("mo-en2spx R1 S1: composer bridge and momento bridge reject draft: keys as server thread IDs", () => {
  // t3-composer-bridge
  assert.equal(parseChatKey("draft:abc-123"), null);
  assert.equal(isHostDraftChatKey("draft:abc-123"), true);
  assert.equal(isHostDraftChatKey("hq0:thread-1"), false);
  assert.equal(parseThreadTarget({ environmentId: "draft", threadId: "abc-123" }).ok, false);
  assert.equal(parseThreadTarget({ chatKey: "draft:abc-123" }).ok, false);

  // momento-bridge: owning pane with draft: key must not return draft ID as thread ID
  const draftPane = {
    dataset: { t3SplitChat: "draft:abc-123" },
    getAttribute: (name) => (name === "data-t3-split-chat" ? "draft:abc-123" : null),
  };
  const fakeIframe = {
    closest: (sel) => (sel === "[data-t3-split-chat]" ? draftPane : null),
  };
  const fakeDoc = {
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  assert.equal(
    resolveHostThreadId({
      frame: fakeIframe,
      documentImpl: fakeDoc,
      windowImpl: { location: { pathname: "/draft/abc-123" } },
      getThreadId: () => "draft:abc-123",
    }),
    null,
  );
  // Server pane still resolves cleanly
  const serverPane = {
    dataset: { t3SplitChat: "hq0:real-thread-42" },
    getAttribute: (name) => (name === "data-t3-split-chat" ? "hq0:real-thread-42" : null),
  };
  assert.equal(
    resolveHostThreadId({
      frame: { closest: (sel) => (sel === "[data-t3-split-chat]" ? serverPane : null) },
      documentImpl: fakeDoc,
      windowImpl: { location: { pathname: "/hq0/real-thread-42" } },
    }),
    "real-thread-42",
  );
});

test("mo-en2spx R1 S3: over-long draft ID (>1018 chars) does not crash SplitWorkspace", () => {
  const exactMaxId = "a".repeat(1018); // "draft:" + 1018 = 1024
  const tooLongId = "a".repeat(1019);  // "draft:" + 1019 = 1025

  assert.equal(routeKeyForTarget({ kind: "draft", draftId: exactMaxId }), "draft:" + exactMaxId);
  assert.equal(parsePaneKey("draft:" + exactMaxId)?.draftId, exactMaxId);
  assert.equal(routeKeyForTarget({ kind: "draft", draftId: tooLongId }), null);
  assert.equal(parsePaneKey("draft:" + tooLongId), null);

  const harness = createTestHarness();
  try {
    const SplitWorkspace = makeWorkspace(harness);
    harness.render(harness.jsx(SplitWorkspace, {
      target: { kind: "draft", draftId: tooLongId },
      modalOpen: false,
      fallback: harness.jsx("div", { "data-fallback": "safe" }),
    }));
    assert.equal(harness.findAll((f) => f.props?.["data-fallback"] === "safe").length, 1);
    assert.equal(harness.findAll((f) => f.type === "section" && f.props?.className === "t3-split-chat").length, 0);
  } finally {
    harness.cleanup();
  }
});
