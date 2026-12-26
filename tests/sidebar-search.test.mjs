import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  buildVisibleSearchNavThreads,
  classifySidebarSearchMatches,
  collectNestedChildKeys,
  filterSearchCandidatePool,
  formatSearchExtraToggleLabel,
  isSearchArchivedThread,
  isSearchSettledThread,
  isSearchSubthread,
  renderSidebarSearchFooter,
} from "../src/sidebar-search.mjs";
import {
  isForkThread,
  isOrchestratorThread,
  isSubagentThread,
  orderSidebarSections,
} from "../src/sidebar-sections.js";

test("mo-vjkx3m: thread classification helpers detect archived, settled, and all subthread shapes", () => {
  assert.equal(isSearchArchivedThread({ archivedAt: 1700000000 }), true);
  assert.equal(isSearchArchivedThread({ archivedAt: null }), false);

  assert.equal(isSearchSettledThread({ settledOverride: "settled" }, "hq0:t1"), true);
  assert.equal(isSearchSettledThread({}, "hq0:t1", new Set(["hq0:t1"])), true);
  assert.equal(isSearchSettledThread({}, "hq0:t1", new Set(["hq0:t2"])), false);

  assert.equal(isSearchSubthread({ lineage: { parentThreadId: "p1" } }), true);
  assert.equal(isSearchSubthread({ lineage: { relationshipToParent: "subagent" } }), true);
  assert.equal(isSearchSubthread({ lineage: { kind: "delegate_task" } }), true);
  assert.equal(isSearchSubthread({ delegatedFrom: "hq0:p1" }), true);
  assert.equal(isSearchSubthread({ delegatedFrom: { threadId: "p1" } }), true);
  assert.equal(isSearchSubthread({ source: { delegatedFrom: { parentThreadId: "p1" } } }), true);
  assert.equal(isSearchSubthread({ id: "t1", title: "Top level" }), false);
});

test("mo-vjkx3m: classifySidebarSearchMatches keeps only active top-level threads in default view and partitions settled, subthreads, and archived", () => {
  const activeTop = { environmentId: "hq0", id: "t-active", title: "Auth refactor" };
  const activeViaContent = { environmentId: "hq0", id: "t-content", title: "Sidebar polish" };
  const settledThread = { environmentId: "hq0", id: "t-settled", title: "Auth cleanup", settledOverride: "settled" };
  const settledBySet = { environmentId: "hq0", id: "t-settled-set", title: "Auth migration" };
  const subthread = {
    environmentId: "hq0",
    id: "t-sub",
    title: "Auth subagent worker",
    lineage: { parentThreadId: "t-active" },
  };
  const archivedThread = {
    environmentId: "hq0",
    id: "t-arch",
    title: "Auth legacy",
    archivedAt: 1700000000,
    settledOverride: "settled",
  };
  const unrelated = { environmentId: "hq0", id: "t-other", title: "Billing UI" };

  const result = classifySidebarSearchMatches({
    query: "auth",
    matchedThreads: [activeTop, settledThread],
    allThreads: [activeTop, activeViaContent, settledThread, settledBySet, subthread, archivedThread, unrelated],
    settledKeys: new Set(["hq0:t-settled-set"]),
    contentMatchKeys: new Set(["hq0:t-content"]),
    getKey: (t) => `${t.environmentId}:${t.id}`,
    getContentKey: (t) => `${t.environmentId}:${t.id}`,
  });

  assert.deepEqual(
    result.activeTopLevel.map((x) => x.key),
    ["hq0:t-active", "hq0:t-content"],
  );
  assert.equal(result.activeTopLevelKeys.has("hq0:t-active"), true);
  assert.equal(result.activeTopLevelKeys.has("hq0:t-content"), true);
  assert.equal(result.activeTopLevelKeys.has("hq0:t-settled"), false);
  assert.equal(result.activeTopLevelKeys.has("hq0:t-settled-set"), false);
  assert.equal(result.activeTopLevelKeys.has("hq0:t-sub"), false);
  assert.equal(result.activeTopLevelKeys.has("hq0:t-arch"), false);

  assert.deepEqual(
    result.settled.map((x) => x.key),
    ["hq0:t-settled", "hq0:t-settled-set"],
  );
  assert.deepEqual(
    result.subthreads.map((x) => x.key),
    ["hq0:t-sub"],
  );
  assert.deepEqual(
    result.archived.map((x) => x.key),
    ["hq0:t-arch"],
  );
  assert.equal(result.extraCount, 4);
  assert.equal(result.totalCount, 6);
});

test("mo-vjkx3m: multi-token query matches across project title, environment label, and branch", () => {
  const t1 = { environmentId: "hq1", id: "t1", title: "Fix login", branch: "thomas/fix/oauth" };
  const res = classifySidebarSearchMatches({
    query: "momento hq1 oauth",
    matchedThreads: [],
    allThreads: [t1],
    getProjectTitle: () => "Momento",
    getEnvironmentLabel: () => "hq1",
  });
  assert.equal(res.activeTopLevel.length, 1);
  assert.equal(res.activeTopLevel[0].key, "hq1:t1");

  const empty = classifySidebarSearchMatches({ query: "   ", allThreads: [t1] });
  assert.equal(empty.totalCount, 0);
});

test("mo-vjkx3m: formatSearchExtraToggleLabel formats single-category, mixed, and expanded labels", () => {
  assert.deepEqual(formatSearchExtraToggleLabel({}), { label: "", breakdown: "" });
  assert.deepEqual(
    formatSearchExtraToggleLabel({ expanded: false, settledCount: 3 }),
    { label: "View settled threads (3)", breakdown: "" },
  );
  assert.deepEqual(
    formatSearchExtraToggleLabel({ expanded: false, subthreadCount: 2 }),
    { label: "View subthreads (2)", breakdown: "" },
  );
  assert.deepEqual(
    formatSearchExtraToggleLabel({ expanded: false, archivedCount: 1 }),
    { label: "View archived threads (1)", breakdown: "" },
  );
  assert.deepEqual(
    formatSearchExtraToggleLabel({ expanded: false, settledCount: 2, subthreadCount: 1, archivedCount: 1 }),
    { label: "View all threads (4)", breakdown: "2 settled · 1 subthread · 1 archived" },
  );
  assert.deepEqual(
    formatSearchExtraToggleLabel({ expanded: true, settledCount: 2, subthreadCount: 1 }),
    { label: "Show active threads only", breakdown: "2 settled · 1 subthread" },
  );
});

test("mo-vjkx3m: renderSidebarSearchFooter renders empty state, toggle button, and separate collapsible extra sections", () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

  // 1. No matches at all
  const emptyNodes = renderSidebarSearchFooter(jsx, jsx, { activeCount: 0 });
  assert.equal(emptyNodes.length, 1);
  assert.equal(emptyNodes[0].props["data-t3-search-empty"], "true");
  assert.equal(emptyNodes[0].props.children, "No threads found");

  const pendingNodes = renderSidebarSearchFooter(jsx, jsx, { activeCount: 0, isPending: true });
  assert.equal(pendingNodes[0].props.children, "Searching thread messages…");

  // 2. Zero active matches, collapsed extra matches
  let toggled = 0;
  const collapsedNodes = renderSidebarSearchFooter(jsx, jsx, {
    activeCount: 0,
    settled: [{ thread: { id: "s1" }, key: "hq0:s1" }],
    subthreads: [{ thread: { id: "sub1" }, key: "hq0:sub1" }],
    showExtra: false,
    onToggleShowExtra: () => { toggled += 1; },
  });
  assert.equal(collapsedNodes.length, 2);
  assert.equal(collapsedNodes[0].props["data-t3-search-no-active"], "true");
  const toggleBtn = collapsedNodes[1].props.children;
  assert.equal(toggleBtn.props["aria-expanded"], false);
  // Ensure React 19 key safety: key must not be inside props.
  for (const child of toggleBtn.props.children.filter(Boolean)) {
    assert.equal("key" in child.props, false, "span key must be passed as 3rd jsx argument, not inside props");
  }
  toggleBtn.props.onClick();
  assert.equal(toggled, 1);

  // 3. Expanded extra sections with per-section collapse support
  const collapsedSections = new Set(["search-subthreads"]);
  const toggledSections = [];
  const expandedNodes = renderSidebarSearchFooter(jsx, jsx, {
    activeCount: 1,
    settled: [{ thread: { id: "s1" }, key: "hq0:s1" }],
    subthreads: [{ thread: { id: "sub1" }, key: "hq0:sub1" }],
    archived: [],
    showExtra: true,
    isSectionExpanded: (id) => !collapsedSections.has(id),
    onToggleSection: (id) => toggledSections.push(id),
    renderHeader: (id, key, label, count, exp, onTog) =>
      jsx("li", { "data-t3-search-footer": "true", id, label, count, exp, onTog }, key),
    renderSettledRow: (th, key) => jsx("li", { kind: "settled", threadId: th.id }, `row:${key}`),
    renderSubthreadRow: (th, key) => jsx("li", { kind: "subthread", threadId: th.id }, `row:${key}`),
    renderArchivedRow: (th, key) => jsx("li", { kind: "archived", threadId: th.id }, `row:${key}`),
  });

  // Toggle row + Settled header + Settled row + Subthreads header (collapsed, so no row) — Archived omitted
  assert.equal(expandedNodes.length, 4);
  assert.equal(expandedNodes[0].key, "t3-search-extra-toggle");
  assert.equal(expandedNodes[1].key, "t3-search-settled-header");
  assert.equal(expandedNodes[1].props.label, "Settled");
  assert.equal(expandedNodes[1].props.count, 1);
  assert.equal(expandedNodes[2].key, "row:hq0:s1");
  assert.equal(expandedNodes[3].key, "t3-search-subthreads-header");
  assert.equal(expandedNodes[3].props.exp, false);
  expandedNodes[3].props.onTog();
  assert.deepEqual(toggledSections, ["search-subthreads"]);
});

test("mo-vjkx3m: orderSidebarSections places search footer and expanded extra sections cleanly in trail", () => {
  const el = (key, props = {}) => ({ type: "li", key, props });
  const fakeReact = {
    cloneElement: (node, extraProps) => ({ ...node, props: { ...(node.props ?? {}), ...extraProps } }),
  };

  const children = [
    el("everything-else-header", { "data-t3-section-count": 1 }),
    el("row:active-1"),
    el("t3-search-extra-toggle", { "data-t3-search-footer": "true" }),
    el("t3-search-settled-header", { "data-t3-search-footer": "true" }),
    el("row:settled-1"),
    el("working-shelf-header", { "data-t3-section-count": 1 }),
    el("row:working-1"),
  ];

  // Note: when search footer is appended after all active sections, everything from
  // data-t3-search-footer onward lands in trail after active sections.
  const ordered = orderSidebarSections(
    fakeReact,
    [
      children[0],
      children[1],
      children[5],
      children[6],
      children[2],
      children[3],
      children[4],
    ],
    ["working", "everything"],
    [],
    [],
    {},
    {},
    {},
  );

  const keys = ordered.map((n) => n.key);
  assert.deepEqual(keys, [
    "working-shelf-header",
    "row:working-1",
    "everything-else-header",
    "row:active-1",
    "t3-search-extra-toggle",
    "t3-search-settled-header",
    "row:settled-1",
  ]);
});

test("mo-vjkx3m R1: forks and delegated orchestrators stay top-level; nested children and subagents classify as subthreads", () => {
  const delegatedOrch = {
    environmentId: "hq0",
    id: "t-orch",
    title: "Zebra Orchestrator",
    delegatedFrom: { threadId: "inbox" },
  };
  const forkThread = {
    environmentId: "hq0",
    id: "t-fork",
    title: "Zebra fork",
    lineage: { parentThreadId: "t-orch", relationshipToParent: "fork" },
  };
  const delegatedTaskSub = {
    environmentId: "hq0",
    id: "thread:delegated-task:abc",
    title: "Zebra delegated worker",
  };
  const flagSubagent = {
    environmentId: "hq0",
    id: "t-subflag",
    title: "Zebra flag subagent",
    isSubagent: true,
  };
  const sameProjectNested = {
    environmentId: "hq0",
    id: "t-nested",
    title: "Zebra same project no parent",
  };

  const orchGroups = new Map([
    [
      "hq0:other-orch",
      {
        key: "hq0:other-orch",
        children: [{ key: "hq0:t-nested", thread: sameProjectNested, children: [] }],
      },
    ],
  ]);
  const nestedChildKeys = collectNestedChildKeys(orchGroups);
  assert.equal(nestedChildKeys.has("hq0:t-nested"), true);

  const res = classifySidebarSearchMatches({
    query: "zebra",
    allThreads: [delegatedOrch, forkThread, delegatedTaskSub, flagSubagent, sameProjectNested],
    nestedChildKeys,
    isOrchestrator: isOrchestratorThread,
    isFork: isForkThread,
    isSubagent: isSubagentThread,
    getKey: (t) => `${t.environmentId}:${t.id}`,
  });

  assert.deepEqual(
    res.activeTopLevel.map((x) => x.key),
    ["hq0:t-orch", "hq0:t-fork"],
  );
  assert.deepEqual(
    res.subthreads.map((x) => x.key),
    ["hq0:thread:delegated-task:abc", "hq0:t-subflag", "hq0:t-nested"],
  );
});

test("mo-vjkx3m R1: buildVisibleSearchNavThreads exposes only visible rows in displayed order", () => {
  const activeA = { environmentId: "hq0", id: "a", title: "Alpha" };
  const activeB = { environmentId: "hq0", id: "b", title: "Beta" };
  const settledS = { environmentId: "hq0", id: "s", title: "Settled zebra" };

  // When only settled matches exist and showExtra is false, nav list is empty (Enter cannot open hidden settled thread).
  const hiddenOnly = buildVisibleSearchNavThreads({
    sectionOrder: ["pending", "everything"],
    sectionThreadsById: new Map(),
    showExtra: false,
    settled: [{ thread: settledS, key: "hq0:s" }],
  });
  assert.equal(hiddenOnly.threads.length, 0);

  // When showExtra is true and working is ordered before everything, order matches displayed sections.
  const secMap = new Map([
    ["everything", [activeA]],
    ["working", [activeB]],
  ]);
  const visible = buildVisibleSearchNavThreads({
    sectionOrder: ["working", "everything"],
    sectionThreadsById: secMap,
    showExtra: true,
    settled: [{ thread: settledS, key: "hq0:s" }],
    isSectionExpanded: (id) => id !== "everything",
  });
  assert.deepEqual(
    visible.threads.map((t) => t.id),
    ["b", "s"],
  );
  assert.equal(visible.keyToIndex.get("hq0:b"), 0);
  assert.equal(visible.keyToIndex.get("hq0:s"), 1);
  assert.equal(visible.keyToIndex.has("hq0:a"), false);
});

test("mo-vjkx3m R1: patched onThreadClick/onThreadActivate use Gi and TJ.getState().remember (never .add)", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/build-assets.py"),
    "utf8",
  );
  assert.equal(src.includes("TJ.getState().add("), false, "TJ store has remember(), not add()");
  assert.match(src, /onThreadClick:\(\.\.\.x\)=>\{[\s\S]*?Gi\(t\);return;[\s\S]*?TJ\.getState\(\)\.remember\(Ke\)[\s\S]*?onThreadActivate:/);
  assert.match(src, /onThreadActivate:\(\.\.\.x\)=>\{[\s\S]*?if\(Yt\)\{Gi\(t\);return;\}/);

  // Extract and execute the REAL patched onThreadClick/onThreadActivate expressions from build-assets.py.
  const clickExprMatch = src.match(/'onThreadClick:(\(\.\.\.x\)=>\{[\s\S]*?\}),'/);
  assert.ok(clickExprMatch, "expected patched onThreadClick expression in build-assets.py");
  const activateExprMatch = src.match(/'onThreadActivate:(\(\.\.\.x\)=>\{[\s\S]*?\}),'/);
  assert.ok(activateExprMatch, "expected patched onThreadActivate expression in build-assets.py");

  const remembered = [];
  const giCalls = [];
  const eaCalls = [];
  const iiCalls = [];
  const TJ = {
    getState: () => ({
      queries: [],
      remember: (q) => remembered.push(q),
      clear: () => {},
    }),
  };
  const thread = { environmentId: "hq0", id: "t-1", title: "Zebra" };
  const buildHandler = (expr) =>
    new Function(
      "inTrialShelf",
      "isMultiSelectMode",
      "toggleThreadSelected",
      "i",
      "trialAllPendingKeys",
      "selectPendingThread",
      "Yt",
      "Gi",
      "t",
      "TJ",
      "Ke",
      "ea",
      "Ii",
      `return (${expr});`,
    )(
      false,
      () => false,
      () => {},
      "hq0:t-1",
      new Set(),
      () => {},
      true,
      (th) => {
        TJ.getState().remember("zebra");
        giCalls.push(th);
      },
      thread,
      TJ,
      "zebra",
      (...args) => eaCalls.push(args),
      (...args) => iiCalls.push(args),
    );

  const onThreadClick = buildHandler(clickExprMatch[1]);
  const onThreadActivate = buildHandler(activateExprMatch[1]);

  onThreadClick({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false });
  assert.equal(giCalls.length, 1);
  assert.deepEqual(remembered, ["zebra"]);
  onThreadClick({ metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
  assert.equal(eaCalls.length, 1);
  assert.deepEqual(remembered, ["zebra", "zebra"]);
  onThreadActivate();
  assert.equal(giCalls.length, 2);
  assert.equal(iiCalls.length, 0);

  // Verify BOTH slim and card <li> returns in xY (0.1.17 and 0.1.19 branches)
  // receive search ARIA/highlight props, and nested child rows are excluded to
  // prevent duplicate DOM IDs.
  const searchOptionMatches = src.match(/id:e\.trialSearchOptionId,role:e\.trialSearchOptionId\?`option`:void 0/g) ?? [];
  assert.ok(
    searchOptionMatches.length === 2 || searchOptionMatches.length === 4,
    `both slim and card <li> returns must wire trialSearchOptionId (found ${searchOptionMatches.length})`,
  );
  assert.match(src, /!isNestedChildShelf\(inTrialShelf\)&&trialSearchNav\.keyToIndex\.has\(i\)/);
});

test("mo-vjkx3m R2/R3: filterSearchCandidatePool keeps delegated, subagent, and archived threads while respecting project scope and upstream exclusions", () => {
  const delegatedOrch = { environmentId: "hq0", projectId: "p1", id: "t1", title: "Zebra Orchestrator", delegatedFrom: { threadId: "inbox" } };
  const subagent = { environmentId: "hq0", projectId: "p1", id: "thread:delegated-task:1", title: "Zebra subagent" };
  const archivedP1 = { environmentId: "hq0", projectId: "p1", id: "t-arch-1", title: "Zebra archived 1", archivedAt: 1700000000 };
  const archivedP2 = { environmentId: "hq0", projectId: "p2", id: "t-arch-2", title: "Zebra archived 2", archivedAt: 1700000001 };
  const sideChat = { environmentId: "hq0", projectId: "p1", id: "t-side", title: "Zebra side", lineage: { sideChat: true } };
  const workflowNull = {
    environmentId: "hq0",
    projectId: "p1",
    id: "t-wf-null",
    title: "Zebra workflow null",
    lineage: { parentThreadId: "t1", relationshipToParent: null, rootThreadId: "t1", workflowStep: true },
  };
  const workflowSubagent = {
    environmentId: "hq0",
    projectId: "p1",
    id: "t-wf-sub",
    title: "Zebra workflow subagent",
    lineage: { parentThreadId: "t1", relationshipToParent: "subagent", rootThreadId: "t1", workflowStep: true },
  };
  const departed = { environmentId: "hq0", projectId: "p1", id: "t-dep", title: "Zebra departed", handoff: { state: "departed" } };

  const all = [delegatedOrch, subagent, archivedP1, archivedP2, sideChat, workflowNull, workflowSubagent, departed];

  // Unscoped (En === null): keeps delegated orchestrator, subagent, and BOTH archived threads; drops side/workflowStep/departed.
  const unscoped = filterSearchCandidatePool(all, { scopedProjectKeys: null });
  assert.deepEqual(
    unscoped.map((t) => t.id),
    ["t1", "thread:delegated-task:1", "t-arch-1", "t-arch-2"],
  );

  // Scoped to hq0:p1: excludes archivedP2.
  const scoped = filterSearchCandidatePool(all, { scopedProjectKeys: new Set(["hq0:p1"]) });
  assert.deepEqual(
    scoped.map((t) => t.id),
    ["t1", "thread:delegated-task:1", "t-arch-1"],
  );

  // R3-S1 / R4: search option rows scope scroll-margin-top to #sidebar-thread-search-results
  // and orderSidebarSections exposes stickyStyle so the <ul> inherits the live sticky stack vars.
  const css = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");
  assert.match(css, /#sidebar-thread-search-results\s+li\[role="option"\]\s*\{[^}]*scroll-margin-top:/s);
  const buildAssetsSrc = readFileSync(new URL("../src/build-assets.py", import.meta.url), "utf8");
  assert.match(buildAssetsSrc, /style:Et===null\?trialOrdered\.stickyStyle:\{\.\.\.trialOrdered\.stickyStyle,"--sidebar-drag-reach":`\$\{Et\.reach\}px`\},children:trialOrdered/);

  const fakeReact = {
    cloneElement: (el, extra) => ({ ...el, props: { ...el.props, ...extra } }),
    createElement: (type, props) => ({ type, props }),
  };
  const header = (key) => ({ key, type: "li", props: { className: "h-8" } });
  const row = (key) => ({ key, type: "li", props: {} });
  const inbox = { key: "trial-inbox-row", type: "li", props: { "data-t3-inbox-row": "true", className: "t3-inbox-row" } };
  const orderedWithPinsAndInbox = orderSidebarSections(
    fakeReact,
    [inbox, header("trial-pending-header"), row("r1"), header("custom-group-header:g1"), row("r2"), header("everything-else-header"), row("r3")],
    ["pending", "custom:g1", "everything"],
    ["pending", "custom:g1"],
    [{ id: "g1", name: "Group 1" }],
  );
  assert.deepEqual(orderedWithPinsAndInbox.stickyStyle, {
    "--t3-pinned-header-count": 2,
    "--t3-inbox-offset": "var(--t3-inbox-height, 2.25rem)",
    "--t3-multiselect-offset": "0px",
  });
  const orderedPlain = orderSidebarSections(
    fakeReact,
    [header("everything-else-header"), row("r3")],
    ["everything"],
    [],
    [],
  );
  assert.deepEqual(orderedPlain.stickyStyle, {
    "--t3-pinned-header-count": 0,
    "--t3-inbox-offset": "0px",
    "--t3-multiselect-offset": "0px",
  });
});
