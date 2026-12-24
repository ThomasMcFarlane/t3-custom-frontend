import test from "node:test";
import assert from "node:assert/strict";

import {
  classifySidebarSearchMatches,
  formatSearchExtraToggleLabel,
  isSearchArchivedThread,
  isSearchSettledThread,
  isSearchSubthread,
  renderSidebarSearchFooter,
} from "../src/sidebar-search.mjs";
import { orderSidebarSections } from "../src/sidebar-sections.js";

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
