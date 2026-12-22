import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createMomentoBar,
  createStickyWidgetRegistry,
  resolveChatMomentoProject,
} from "../src/momento-bar.mjs";
import { normaliseSnapshot } from "../src/momento-live.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src");

function createMiniReact() {
  let stateSlots = [];
  let effectCallbacks = [];
  let slotIndex = 0;

  const React = {
    useState(initial) {
      const idx = slotIndex++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        stateSlots[idx] = typeof next === "function" ? next(stateSlots[idx]) : next;
      };
      return [stateSlots[idx], setState];
    },
    useEffect(fn) {
      effectCallbacks.push(fn);
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot();
    },
  };

  function jsx(type, props, key) {
    return { type, props: props ?? {}, key: key ?? null };
  }

  function render(Component, props = {}) {
    slotIndex = 0;
    effectCallbacks = [];
    const tree = Component(props);
    return {
      tree,
      runEffects() {
        const cleanups = [];
        for (const fn of effectCallbacks) {
          const cleanup = fn();
          if (typeof cleanup === "function") cleanups.push(cleanup);
        }
        return () => {
          for (const cleanup of cleanups) cleanup();
        };
      },
    };
  }

  function reset() {
    stateSlots = [];
    effectCallbacks = [];
    slotIndex = 0;
  }

  return { React, jsx, render, reset };
}

function collectByClass(node, className, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) collectByClass(child, className, out);
    return out;
  }
  if (typeof node.type === "function") {
    return collectByClass(node.type(node.props ?? {}), className, out);
  }
  const cls = typeof node.props?.className === "string" ? node.props.className.split(/\s+/) : [];
  if (cls.includes(className)) out.push(node);
  collectByClass(node.props?.children, className, out);
  return out;
}

function createFakeMultiProjectStore({
  knownProjects = ["org/alpha", "org/beta"],
  knownProjectsLoaded = true,
  snapshotsByProject = {},
  connectionState = "connected",
} = {}) {
  const listeners = new Set();
  const projectListeners = new Map();
  const acquiredProjects = new Map();
  let streamStarts = 0;
  let streamStops = 0;

  const state = {
    baseUrl: "https://momento.example.test",
    project: null,
    projectMode: "auto",
    detectedProject: null,
    knownProjects,
    authMode: "auto",
    configured: true,
    expanded: false,
    connectionState,
    lastEventId: null,
    lastEvent: null,
    lastError: null,
    snapshot: normaliseSnapshot(null, null),
    projectIcons: {},
    pendingAction: null,
    lastActionMessage: null,
  };

  return {
    get stats() {
      return { streamStarts, streamStops, acquiredProjects: new Map(acquiredProjects) };
    },
    getSnapshot: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start() {
      streamStarts += 1;
    },
    stop() {
      streamStops += 1;
    },
    acquireStream() {
      streamStarts += 1;
      return () => {
        streamStops += 1;
      };
    },
    acquireProject(projectKey) {
      acquiredProjects.set(projectKey, (acquiredProjects.get(projectKey) ?? 0) + 1);
      return () => {
        const next = Math.max(0, (acquiredProjects.get(projectKey) ?? 0) - 1);
        if (next === 0) acquiredProjects.delete(projectKey);
        else acquiredProjects.set(projectKey, next);
      };
    },
    subscribeProject(projectKey, fn) {
      let set = projectListeners.get(projectKey);
      if (!set) {
        set = new Set();
        projectListeners.set(projectKey, set);
      }
      set.add(fn);
      return () => set.delete(fn);
    },
    getProjectSnapshot(projectKey) {
      const snap = snapshotsByProject[projectKey] ?? normaliseSnapshot(null, projectKey);
      return { project: projectKey, snapshot: snap, loaded: true, lastError: null };
    },
    isKnownProjectsLoaded: () => knownProjectsLoaded,
    setExpanded(expanded) {
      state.expanded = Boolean(expanded);
    },
  };
}

test("chat-splits.mjs no longer mounts MomentoBar below .t3-split-root", () => {
  const source = readFileSync(join(srcDir, "chat-splits.mjs"), "utf8");
  assert.equal(source.includes('jsx(MomentoBar, {}, "momento-bar")'), false);
  assert.equal(source.includes("export function renderChatMomentoBar"), true);
});

test("MomentoBar renders null for a chat with no matching Momento project", () => {
  const { React, jsx, render } = createMiniReact();
  const store = createFakeMultiProjectStore({
    knownProjects: ["org/alpha", "org/beta"],
    knownProjectsLoaded: true,
  });
  const registry = createStickyWidgetRegistry();
  const Bar = createMomentoBar({ React, jsx, store, registry });

  // Unmatched repo / Inbox / projectless chat
  const unmatched = render(Bar, {
    chatKey: "hq0:thread-inbox",
    chatContext: {
      projectName: "scratch-notes",
      workspaceRoot: "/home/user/scratch-notes",
      threadTitle: "Quick question",
    },
  });
  assert.equal(unmatched.tree, null);

  // Completely empty context (Inbox chat)
  const empty = render(Bar, {
    chatKey: "hq0:thread-empty",
    chatContext: {},
  });
  assert.equal(empty.tree, null);
});

test("Independent split panes render their own Momento projects simultaneously", () => {
  const snapAlpha = normaliseSnapshot(
    {
      project: "org/alpha",
      summary: {
        active_worker_count: 2,
        stale_count: 1,
        blocked_on_owner_count: 0,
        ready_todo_count: 4,
      },
      workers: [],
      issues: [],
    },
    "org/alpha",
  );
  const snapBeta = normaliseSnapshot(
    {
      project: "org/beta",
      summary: {
        active_worker_count: 5,
        stale_count: 0,
        blocked_on_owner_count: 3,
        ready_todo_count: 7,
      },
      workers: [],
      issues: [],
    },
    "org/beta",
  );

  const store = createFakeMultiProjectStore({
    knownProjects: ["org/alpha", "org/beta"],
    knownProjectsLoaded: true,
    snapshotsByProject: {
      "org/alpha": snapAlpha,
      "org/beta": snapBeta,
    },
  });

  const envA = createMiniReact();
  const envB = createMiniReact();
  const registry = createStickyWidgetRegistry();
  const BarA = createMomentoBar({ React: envA.React, jsx: envA.jsx, store, registry });
  const BarB = createMomentoBar({ React: envB.React, jsx: envB.jsx, store, registry });

  const paneA = envA.render(BarA, {
    chatKey: "hq0:t-alpha",
    chatContext: { workspaceRoot: "/repos/org/alpha", projectName: "alpha" },
  });
  const paneB = envB.render(BarB, {
    chatKey: "hq0:t-beta",
    chatContext: { workspaceRoot: "/repos/org/beta", projectName: "beta" },
  });

  const cleanupA = paneA.runEffects();
  const cleanupB = paneB.runEffects();

  assert.equal(paneA.tree.props["data-momento-project"], "org/alpha");
  assert.equal(paneB.tree.props["data-momento-project"], "org/beta");
  assert.equal(paneA.tree.props.className.includes("t3-momento-bar--chat"), true);
  assert.equal(paneB.tree.props.className.includes("t3-momento-bar--chat"), true);

  const scopeA = collectByClass(paneA.tree, "t3-sticky-scope")[0];
  const scopeB = collectByClass(paneB.tree, "t3-sticky-scope")[0];
  assert.equal(scopeA.props.children, "org/alpha");
  assert.equal(scopeB.props.children, "org/beta");

  const countsA = collectByClass(paneA.tree, "t3-sticky-badge-count").map((n) => n.props.children);
  const countsB = collectByClass(paneB.tree, "t3-sticky-badge-count").map((n) => n.props.children);
  assert.deepEqual(countsA, ["2", "1", "0", "4"]);
  assert.deepEqual(countsB, ["5", "0", "3", "7"]);

  assert.equal(store.stats.acquiredProjects.get("org/alpha"), 1);
  assert.equal(store.stats.acquiredProjects.get("org/beta"), 1);

  cleanupA();
  cleanupB();
  assert.equal(store.stats.acquiredProjects.size, 0);
});

test("resolveChatMomentoProject returns null for missing context and resolves tracked repos", () => {
  const store = createFakeMultiProjectStore({
    knownProjects: ["ThomasMcFarlane/t3-custom-frontend", "DynacomSolutions/momento"],
    knownProjectsLoaded: true,
  });
  const state = store.getSnapshot();

  assert.equal(resolveChatMomentoProject(null, store, state), null);
  assert.equal(
    resolveChatMomentoProject({ workspaceRoot: "/tmp/random-untracked" }, store, state),
    null,
  );
  assert.equal(
    resolveChatMomentoProject(
      { workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-custom-frontend" },
      store,
      state,
    ),
    "ThomasMcFarlane/t3-custom-frontend",
  );
  assert.equal(
    resolveChatMomentoProject({ projectName: "momento" }, store, state),
    "DynacomSolutions/momento",
  );
});
