import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildMomentoStripModel,
  createMomentoBar,
  createStickyWidgetRegistry,
  formatEtaTooltip,
  formatRelativeEta,
  resolveChatMomentoProject,
} from "../src/momento-bar.mjs";
import { normaliseSnapshot } from "../src/momento-live.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src");

function createMiniReact() {
  const fiberStates = new Map();
  let currentPath = "root";
  let currentSlot = 0;
  let effectCallbacks = [];

  const React = {
    useState(initial) {
      const key = `${currentPath}#${currentSlot++}`;
      if (!fiberStates.has(key)) {
        fiberStates.set(key, typeof initial === "function" ? initial() : initial);
      }
      const setState = (next) => {
        const prev = fiberStates.get(key);
        fiberStates.set(key, typeof next === "function" ? next(prev) : next);
      };
      return [fiberStates.get(key), setState];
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

  function resolveTree(node, path) {
    if (node === null || node === undefined || typeof node !== "object") return node;
    if (Array.isArray(node)) {
      return node.map((child, idx) => resolveTree(child, `${path}[${child?.key ?? idx}]`));
    }
    if (typeof node.type === "function") {
      const prevPath = currentPath;
      const prevSlot = currentSlot;
      currentPath = `${path}/${node.type.name || "fn"}:${node.key ?? ""}`;
      currentSlot = 0;
      const rendered = node.type(node.props ?? {});
      const resolved = resolveTree(rendered, currentPath);
      currentPath = prevPath;
      currentSlot = prevSlot;
      return resolved;
    }
    if (node.props && "children" in node.props) {
      return {
        ...node,
        props: {
          ...node.props,
          children: resolveTree(node.props.children, `${path}/${node.type}:${node.key ?? ""}`),
        },
      };
    }
    return node;
  }

  function render(Component, props = {}) {
    effectCallbacks = [];
    const tree = resolveTree(jsx(Component, props, "root"), "root");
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
    fiberStates.clear();
    effectCallbacks = [];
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

function collectText(node, out = []) {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out);
    return out;
  }
  if (typeof node === "object") {
    if (typeof node.type === "function") {
      return collectText(node.type(node.props ?? {}), out);
    }
    collectText(node.props?.children, out);
  }
  return out;
}

function createFakeMultiProjectStore({
  knownProjects = ["org/alpha", "org/beta"],
  knownProjectsLoaded = true,
  snapshotsByProject = {},
  connectionState = "connected",
  mutateSpy = null,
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
    configured: connectionState !== "unconfigured",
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
    async mutate(payload) {
      if (typeof mutateSpy === "function") return mutateSpy(payload);
      return { ok: true };
    },
  };
}

test("chat-splits.mjs no longer mounts MomentoBar below .t3-split-root", () => {
  const source = readFileSync(join(srcDir, "chat-splits.mjs"), "utf8");
  assert.equal(source.includes('jsx(MomentoBar, {}, "momento-bar")'), false);
  assert.equal(source.includes("export function renderChatMomentoBar"), true);
});

test("momento-bar.mjs has zero config, settings, token, or dashboard counter UI", () => {
  const source = readFileSync(join(srcDir, "momento-bar.mjs"), "utf8");
  for (const forbidden of [
    "Advanced",
    "Momento URL",
    "Widget token",
    "Disconnect",
    "t3-momento-config",
    "t3-sticky-badge",
    "t3-sticky-drawer",
  ]) {
    assert.equal(source.includes(forbidden), false, `momento-bar.mjs must not contain ${forbidden}`);
  }
});

test("momento-bar.css enforces overflow safety and 360px mobile layout", () => {
  const css = readFileSync(join(srcDir, "momento-bar.css"), "utf8");
  assert.equal(css.includes("min-width: 0"), true);
  assert.equal(css.includes("overflow-x: clip"), true);
  assert.equal(css.includes("max-height:"), true);
  assert.equal(css.includes("@media (max-width: 640px)"), true);
});

test("MomentoBar renders null for unmatched chats and unreachable or auth-failed states", () => {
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

  // Hidden on auth_error / unconfigured / disconnected even if project matches
  for (const connectionState of ["auth_error", "unconfigured", "disconnected"]) {
    const failedStore = createFakeMultiProjectStore({
      knownProjects: ["org/alpha"],
      knownProjectsLoaded: true,
      connectionState,
    });
    const env = createMiniReact();
    const FailedBar = createMomentoBar({ React: env.React, jsx: env.jsx, store: failedStore, registry });
    const out = env.render(FailedBar, {
      chatKey: "hq0:thread-alpha",
      chatContext: { workspaceRoot: "/repos/org/alpha", projectName: "alpha" },
    });
    assert.equal(out.tree, null, `expected null for connectionState=${connectionState}`);
  }
});

test("Independent split panes render their own Momento task-feed headers and tasks simultaneously", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const snapAlpha = normaliseSnapshot(
    {
      project: "org/alpha",
      summary: { active_worker_count: 2, stale_count: 0, blocked_on_owner_count: 0, ready_todo_count: 1 },
      workers: [],
      issues: [
        {
          id: "mo-alp001",
          title: "Mount Momento bar per chat",
          status: "in_progress",
          eta_at: new Date(now + 15 * 60_000).toISOString(),
          description: "Docked above composer.",
        },
        {
          id: "mo-alp002",
          title: "Completed cleanup",
          status: "done",
        },
      ],
    },
    "org/alpha",
  );
  const snapBeta = normaliseSnapshot(
    {
      project: "org/beta",
      summary: { active_worker_count: 1, stale_count: 0, blocked_on_owner_count: 1, ready_todo_count: 1 },
      workers: [],
      issues: [
        {
          id: "mo-bet001",
          title: "Confirm deployment window",
          status: "blocked_on_owner",
          eta_at: new Date(now - 5 * 60_000).toISOString(),
          notes: "Waiting on owner sign-off.",
        },
        {
          id: "mo-bet002",
          title: "Add smoke test",
          status: "todo",
        },
      ],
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

  // Collapsed by default: single-line header with project name and active count, no task rows yet
  assert.equal(collectByClass(paneA.tree, "mo-project-name")[0].props.children, "org/alpha");
  assert.equal(collectByClass(paneB.tree, "mo-project-name")[0].props.children, "org/beta");
  assert.equal(collectByClass(paneA.tree, "mo-count")[0].props.children, "1 active");
  assert.equal(collectByClass(paneB.tree, "mo-count")[0].props.children, "2 active");
  assert.equal(collectByClass(paneA.tree, "mo-tasks").length, 0);
  assert.equal(collectByClass(paneB.tree, "mo-tasks").length, 0);

  // Click header on both panes to expand independently
  collectByClass(paneA.tree, "mo-project-header")[0].props.onClick();
  collectByClass(paneB.tree, "mo-project-header")[0].props.onClick();

  const expandedA = envA.render(BarA, {
    chatKey: "hq0:t-alpha",
    chatContext: { workspaceRoot: "/repos/org/alpha", projectName: "alpha" },
  });
  const expandedB = envB.render(BarB, {
    chatKey: "hq0:t-beta",
    chatContext: { workspaceRoot: "/repos/org/beta", projectName: "beta" },
  });

  const idsA = collectByClass(expandedA.tree, "mo-id").map((n) => n.props.children);
  const idsB = collectByClass(expandedB.tree, "mo-id").map((n) => n.props.children);
  assert.deepEqual(idsA, ["mo-alp001", "mo-alp002"]);
  assert.deepEqual(idsB, ["mo-bet001", "mo-bet002"]);

  const labelsA = collectByClass(expandedA.tree, "mo-task-label").map((n) => n.props.children);
  const labelsB = collectByClass(expandedB.tree, "mo-task-label").map((n) => n.props.children);
  assert.deepEqual(labelsA, ["Mount Momento bar per chat", "Completed cleanup"]);
  assert.deepEqual(labelsB, ["Confirm deployment window", "Add smoke test"]);

  const chipsA = collectByClass(expandedA.tree, "mo-chip").map((n) => collectText(n).join(""));
  const chipsB = collectByClass(expandedB.tree, "mo-chip").map((n) => collectText(n).join(""));
  assert.deepEqual(chipsA, ["in_progress", "done"]);
  assert.deepEqual(chipsB, ["blocked_on_owner", "todo"]);

  // ETA sits to the left of the status pill inside .mo-meta and carries an ICT/UK tooltip
  const metaA = collectByClass(expandedA.tree, "mo-meta")[0];
  const metaChildrenA = (Array.isArray(metaA.props.children) ? metaA.props.children : [metaA.props.children]).filter(Boolean);
  assert.equal(metaChildrenA[0].props.className.includes("mo-eta"), true);
  assert.equal(metaChildrenA[0].props.title.includes("ICT"), true);
  assert.equal(metaChildrenA[1].props.className.includes("mo-chip"), true);

  // Clicking a task row expands Level 3 detail with notes and inline Answer form for blocked_on_owner
  const rowToggleB = collectByClass(expandedB.tree, "mo-task-summary")[0];
  rowToggleB.props.onClick();

  const detailExpandedB = envB.render(BarB, {
    chatKey: "hq0:t-beta",
    chatContext: { workspaceRoot: "/repos/org/beta", projectName: "beta" },
  });
  const detailTextB = collectText(collectByClass(detailExpandedB.tree, "mo-detail")[0]).join(" ");
  assert.equal(detailTextB.includes("Waiting on owner sign-off."), true);
  assert.equal(collectByClass(detailExpandedB.tree, "mo-inline-form").length, 1);

  assert.equal(store.stats.acquiredProjects.get("org/alpha"), 1);
  assert.equal(store.stats.acquiredProjects.get("org/beta"), 1);

  cleanupA();
  cleanupB();
  assert.equal(store.stats.acquiredProjects.size, 0);
});

test("formatRelativeEta and formatEtaTooltip render live relative ETAs with ICT and UK times", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  assert.equal(formatRelativeEta("2026-12-22T12:14:00Z", now), "in 14m");
  assert.equal(formatRelativeEta("2026-12-22T11:57:00Z", now), "overdue 3m");
  assert.equal(formatRelativeEta("2026-12-22T12:00:15Z", now), "in <1m");
  assert.equal(formatRelativeEta("2026-12-22T14:30:00Z", now), "in 2h 30m");
  assert.equal(formatRelativeEta(null, now), null);

  // 2026-12-22T12:00:00Z is 19:00 ICT and 12:00 GMT (winter UK)
  const tooltip = formatEtaTooltip("2026-12-22T12:00:00Z", now);
  assert.equal(tooltip.includes("19:00 ICT"), true);
  assert.equal(tooltip.includes("12:00 GMT"), true);

  // Across midnight: 2026-12-22T18:30:00Z is 23 Dec 01:30 ICT and 22 Dec 18:30 GMT
  const midnightTooltip = formatEtaTooltip("2026-12-22T18:30:00Z", now);
  assert.equal(midnightTooltip.includes("23 Dec"), true);
  assert.equal(midnightTooltip.includes("22 Dec"), true);
  assert.equal(midnightTooltip.includes("01:30 ICT"), true);
  assert.equal(midnightTooltip.includes("18:30 GMT"), true);
});

test("buildMomentoStripModel computes active task counts and board URLs", () => {
  const model = buildMomentoStripModel({
    baseUrl: "https://momento.example.test",
    connectionState: "connected",
    project: "org/alpha",
    snapshot: {
      issues: [
        { ref: "mo-1", status: "in_progress" },
        { ref: "mo-2", status: "todo" },
        { ref: "mo-3", status: "done" },
        { ref: "mo-4", status: "cancelled" },
      ],
    },
  });
  assert.equal(model.activeTaskCount, 2);
  assert.equal(model.totalTaskCount, 4);
  assert.equal(model.boardUrl, "https://momento.example.test/p/org%2Falpha/board");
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
