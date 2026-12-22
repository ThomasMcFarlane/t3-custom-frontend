import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  linkedSegments,
  parseThreadKey,
  placeChat,
  removeChat,
  selectChat,
  splitBreadcrumb,
  transposeSplit,
} from "../src/chat-splits.mjs";
import {
  createTrialPendingAtom,
  pendingThreadGroups,
  prioritizeTrialQuestion,
  trialQuestionKey,
} from "../src/pending-requests.js";
import { trialOrderProviders } from "../src/provider-order.js";
import {
  CustomGroupCreator,
  appendCustomGroupContextMenu,
  applyManualThreadOrder,
  applyOrchestratorDisplayTitle,
  assignThreadToCustomGroup,
  closeRenameCustomGroup,
  closeSectionMenu,
  compactCardLayout,
  compactSectionsKey,
  createCustomGroup,
  createFooterNewGroupButton,
  customGroupEmptyRow,
  customGroupThreadRow,
  customGroupsKey,
  customHeaderKey,
  customSectionId,
  deleteCustomGroup,
  everythingRows,
  formatOrchestratorDisplayTitle,
  getCustomGroupForThread,
  getEffectiveSectionOrder,
  getSidebarState,
  getThreadOrderForSection,
  inboxTopRow,
  isGroupPinned,
  isInboxThread,
  isOrchestratorThread,
  isSectionCompact,
  isSubagentThread,
  moveSection,
  openRenameCustomGroup,
  orchestratorCardLayout,
  orchestratorChildRow,
  orchestratorChildrenGroup,
  orchestratorGroupsKey,
  orchestratorParentRow,
  orderSidebarSections,
  partitionSidebarThreads,
  pinnedGroupsKey,
  pinnedSection,
  reloadSidebarState,
  renameCustomGroup,
  reorderThreadInSection,
  revealStuckHeader,
  sectionDragType,
  sectionDragWrap,
  sectionIds,
  sectionMenuPopoverStyle,
  setNativeThreadDropHandler,
  setSectionCompact,
  sortThreadsOrchestratorFirst,
  threadDragType,
  threadDragWrap,
  threadOrderKey,
  toggleCustomGroupExpanded,
  toggleGroupPin,
  toggleOrchestratorGroup,
  toggleSection,
  toggleSectionCompact,
  toggleSectionMenu,
  unassignThreadFromCustomGroup,
} from "../src/sidebar-sections.js";

test("parseThreadKey parses valid keys and rejects malformed keys", () => {
  assert.deepEqual(parseThreadKey("env1:thread-42"), {
    environmentId: "env1",
    threadId: "thread-42",
  });
  assert.deepEqual(parseThreadKey("env1:a:b"), {
    environmentId: "env1",
    threadId: "a:b",
  });
  assert.equal(parseThreadKey(""), null);
  assert.equal(parseThreadKey(":thread"), null);
  assert.equal(parseThreadKey("env:"), null);
  assert.equal(parseThreadKey("no-colon"), null);
  assert.equal(parseThreadKey(null), null);
});

test("placeChat, selectChat, and removeChat manage split trees", () => {
  const leafA = { tabs: ["e:a"], selected: "e:a" };
  const split = placeChat(leafA, "e:b", "e:a", "right");
  assert.equal(split.axis, "x");
  assert.equal(split.ratio, 0.5);
  assert.deepEqual(split.first, leafA);
  assert.deepEqual(split.second, { tabs: ["e:b"], selected: "e:b" });

  const replaced = placeChat(leafA, "e:b", "e:a", "centre");
  assert.deepEqual(replaced, { tabs: ["e:b"], selected: "e:b" });

  const afterRemove = removeChat(split, "e:b");
  assert.deepEqual(afterRemove, leafA);

  const selected = selectChat({ tabs: ["e:a", "e:b"], selected: "e:a" }, "e:b");
  assert.equal(selected.selected, "e:b");
});

test("transposeSplit swaps aligned 2x2 grids", () => {
  const grid = {
    axis: "x",
    ratio: 0.5,
    first: { axis: "y", ratio: 0.4, first: { tabs: ["e:1"], selected: "e:1" }, second: { tabs: ["e:2"], selected: "e:2" } },
    second: { axis: "y", ratio: 0.4, first: { tabs: ["e:3"], selected: "e:3" }, second: { tabs: ["e:4"], selected: "e:4" } },
  };
  const transposed = transposeSplit(grid, []);
  assert.equal(transposed.axis, "y");
  assert.equal(transposed.ratio, 0.4);
  assert.equal(transposed.first.axis, "x");
  assert.deepEqual(transposed.first.first.tabs, ["e:1"]);
  assert.deepEqual(transposed.first.second.tabs, ["e:3"]);
  assert.deepEqual(transposed.second.first.tabs, ["e:2"]);
  assert.deepEqual(transposed.second.second.tabs, ["e:4"]);
});

test("linkedSegments groups collinear touching divider segments", () => {
  const s1 = { axis: "x", line: 50, span: [0, 50] };
  const s2 = { axis: "x", line: 50, span: [50, 100] };
  const s3 = { axis: "y", line: 50, span: [0, 100] };
  const group = linkedSegments([s1, s2, s3], s1);
  assert.deepEqual(group, [s1, s2]);
});

test("trialOrderProviders sorts by saved order and appends unknown providers", () => {
  const providers = [
    { instanceId: "c" },
    { instanceId: "a" },
    { instanceId: "b" },
    { instanceId: "d" },
  ];
  const ordered = trialOrderProviders(providers, ["b", "a"]);
  assert.deepEqual(ordered.map((p) => p.instanceId), ["b", "a", "c", "d"]);
  assert.strictEqual(trialOrderProviders(providers, []), providers);
});

test("pendingThreadGroups groups requests per thread preserving newest-first order", () => {
  const reqs = [
    { threadKey: "e:1", ref: { environmentId: "e", threadId: "1" }, title: "One", id: "r2" },
    { threadKey: "e:2", ref: { environmentId: "e", threadId: "2" }, title: "Two", id: "r3" },
    { threadKey: "e:1", ref: { environmentId: "e", threadId: "1" }, title: "One", id: "r1" },
  ];
  const groups = pendingThreadGroups(reqs);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].requests.map((r) => r.id), ["r2", "r1"]);
  assert.deepEqual(groups[1].requests.map((r) => r.id), ["r3"]);
});

test("prioritizeTrialQuestion moves targeted question first", () => {
  const questions = [{ requestId: "q1" }, { requestId: "q2" }, { requestId: "q3" }];
  const prioritized = prioritizeTrialQuestion(questions, { kind: "question", id: "q2" });
  assert.deepEqual(prioritized.map((q) => q.requestId), ["q2", "q1", "q3"]);
  assert.equal(trialQuestionKey({ environmentId: "e", threadId: "t" }, "q2"), '["e","t","q2"]');
});

test("sidebar-sections filters collapsed rows and orders sticky headers", () => {
  const items = [
    { kind: "thread", section: "pinned", key: "e:p1" },
    { kind: "thread", section: "active", key: "e:a1" },
    { kind: "thread", section: "active", key: "e:a2" },
    { kind: "marker", marker: "working-header" },
    { kind: "thread", section: "working", key: "e:w1" },
  ];
  const collapsed = pinnedSection(items, "PH", false, "EH", false, "e:a2");
  assert.deepEqual(
    collapsed.map((x) => (x.kind === "trial-header" ? x.element : x.key ?? x.marker)),
    ["PH", "EH", "e:a2", "working-header", "e:w1"],
  );

  assert.equal(everythingRows(items, true, "e:a1").length, items.length);

  const fakeReact = {
    cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
  };
  const header = (key) => ({ key, props: { className: "base mx-0.5 mt-auto" } });
  const row = (key) => ({ key, props: {} });
  const ordered = orderSidebarSections(
    fakeReact,
    [
      header("everything-else-header"),
      row("r1"),
      header("working-shelf-header"),
      row("r3"),
      header("trial-pending-header"),
      row("r2"),
    ],
    ["pending", "everything", "working"],
  );
  assert.equal(ordered[0].key, "trial-pending-header");
  assert.doesNotMatch(ordered[0].props.className, /\bmx-0\.5\b/);
  assert.doesNotMatch(ordered[0].props.className, /\bmt-auto\b/);
  assert.match(ordered[0].props.className, /\bt3-section-header\b/);
  assert.match(ordered[0].props.className, /\bt3-section-sticky\b/);
  assert.match(ordered[0].props.className, /\bt3-sticky-top-0\b/);
  assert.doesNotMatch(ordered[0].props.className, /t3-sticky-bottom/);
  assert.equal(ordered[0].props.style["--t3-sticky-top-index"], 0);
  assert.equal(ordered[0].props.style["--t3-sticky-bottom-index"], undefined);

  assert.equal(ordered[2].key, "everything-else-header");
  assert.match(ordered[2].props.className, /\bt3-section-header\b/);
  assert.doesNotMatch(ordered[2].props.className, /\bmt-auto\b/);
  assert.doesNotMatch(ordered[2].props.className, /\bt3-section-sticky\b/);
  assert.doesNotMatch(ordered[2].props.className, /t3-sticky-top-/);
  assert.doesNotMatch(ordered[2].props.className, /t3-sticky-bottom/);
  assert.equal(ordered[2].props.style, undefined);

  // The section immediately following "everything" must not get mt-auto or sticky classes.
  assert.equal(ordered[4].key, "working-shelf-header");
  assert.match(ordered[4].props.className, /\bt3-section-header\b/);
  assert.doesNotMatch(ordered[4].props.className, /\bmt-auto\b/);
  assert.doesNotMatch(ordered[4].props.className, /\bt3-section-sticky\b/);
  assert.doesNotMatch(ordered[4].props.className, /t3-sticky-top-/);
  assert.doesNotMatch(ordered[4].props.className, /t3-sticky-bottom/);
  assert.equal(ordered[4].props.style, undefined);
  assert.ok(sectionIds.includes("pending"));
});

function withMemoryStorage(fn) {
  const store = new Map();
  const prev = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
      clear: () => store.clear(),
    },
  });
  reloadSidebarState();
  try {
    return fn(store);
  } finally {
    if (prev) Object.defineProperty(globalThis, "localStorage", prev);
    else delete globalThis.localStorage;
    reloadSidebarState();
  }
}

test("pinned groups stay sticky at top, persist in localStorage, and reorder within partitions", () => {
  withMemoryStorage((store) => {
    assert.equal(toggleGroupPin("pending"), false);
    assert.equal(toggleGroupPin("pinned"), false);

    assert.equal(toggleGroupPin("working"), true);
    assert.equal(toggleGroupPin("snoozed"), true);
    assert.equal(isGroupPinned("working"), true);
    assert.deepEqual(JSON.parse(store.get(pinnedGroupsKey)), ["working", "snoozed"]);

    // Reload from localStorage and verify effective section ordering.
    reloadSidebarState();
    const state = getSidebarState();
    const effective = getEffectiveSectionOrder(state.order, state.pinnedGroups, state.customGroups.groups);
    assert.deepEqual(effective.slice(0, 4), ["pending", "pinned", "working", "snoozed"]);

    // Reorder within pinned partition works.
    moveSection("snoozed", "working", false);
    const afterPinnedMove = getEffectiveSectionOrder(
      getSidebarState().order,
      getSidebarState().pinnedGroups,
      getSidebarState().customGroups.groups,
    );
    assert.deepEqual(afterPinnedMove.slice(0, 4), ["pending", "pinned", "snoozed", "working"]);

    // Cross-partition move (unpinned into pinned) is ignored.
    const orderBefore = [...getSidebarState().order];
    moveSection("everything", "working", false);
    assert.deepEqual(getSidebarState().order, orderBefore);

    // Locked top sections cannot be moved.
    moveSection("pending", "everything", true);
    assert.deepEqual(getSidebarState().order, orderBefore);

    // Sticky custom properties scale cleanly beyond hardcoded 0..6 caps (10+ headers).
    const custom = [];
    for (let i = 0; i < 6; i++) {
      const g = createCustomGroup(`Group ${i}`);
      toggleGroupPin(customSectionId(g.id));
      custom.push(g);
    }
    const fakeReact = {
      cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
    };
    const header = (key) => ({ key, props: { className: "base" } });
    const elements = [
      header("trial-pending-header"),
      header("trial-pinned-header"),
      header("orchestrator-shelf-header"),
      header("everything-else-header"),
      header("working-shelf-header"),
      header("snoozed-shelf-header"),
      header("settled-shelf-header"),
      ...custom.map((g) => header(customHeaderKey(g.id))),
    ];
    const current = getSidebarState();
    const ordered = orderSidebarSections(
      fakeReact,
      elements,
      current.order,
      current.pinnedGroups,
      current.customGroups.groups,
    );
    assert.equal(ordered.length, 13);
    assert.equal(ordered[0].key, "trial-pending-header");
    assert.equal(ordered[1].key, "trial-pinned-header");
    assert.equal(ordered[2].props["data-t3-section-pinned"], "true");

    // Locked top sections (0..1) and pinned groups (2..9) are top-sticky with sequential indices.
    for (let i = 0; i < 10; i++) {
      assert.match(ordered[i].props.className, /\bt3-section-sticky\b/);
      assert.match(ordered[i].props.className, new RegExp(`\\bt3-sticky-top-${i}\\b`));
      assert.doesNotMatch(ordered[i].props.className, /t3-sticky-bottom/);
      assert.doesNotMatch(ordered[i].props.className, /\bmt-auto\b/);
      assert.equal(ordered[i].props.style["--t3-sticky-top-index"], i);
      assert.equal(ordered[i].props.style["--t3-sticky-bottom-index"], undefined);
      if (i >= 2) {
        assert.equal(ordered[i].props["data-t3-section-pinned"], "true");
        assert.match(ordered[i].props.className, /\bt3-section-pinned\b/);
      }
    }

    // Unpinned groups (10..12) flow normally without top/bottom stickiness or mt-auto gaps.
    for (let i = 10; i < 13; i++) {
      assert.match(ordered[i].props.className, /\bt3-section-header\b/);
      assert.doesNotMatch(ordered[i].props.className, /\bt3-section-sticky\b/);
      assert.doesNotMatch(ordered[i].props.className, /t3-sticky-top-/);
      assert.doesNotMatch(ordered[i].props.className, /t3-sticky-bottom/);
      assert.doesNotMatch(ordered[i].props.className, /\bmt-auto\b/);
      assert.equal(ordered[i].props.style, undefined);
      assert.equal(ordered[i].props["data-t3-section-pinned"], undefined);
    }
  });
});

test("custom groups support CRUD, localStorage persistence, and thread drag-and-drop override", () => {
  withMemoryStorage((store) => {
    assert.notEqual(sectionDragType, threadDragType);
    const created = createCustomGroup("Urgent Ops");
    assert.ok(created && created.id);
    assert.equal(created.name, "Urgent Ops");
    assert.equal(created.expanded, true);

    assert.equal(renameCustomGroup(created.id, "Incident Room"), true);
    assert.equal(toggleCustomGroupExpanded(created.id), true);
    assert.equal(getSidebarState().customGroups.groups[0].expanded, false);
    assert.equal(toggleCustomGroupExpanded(created.id), true);

    // Simulate dragging a thread onto the custom group header.
    const jsx = (type, props, key) => ({ type, props, key });
    const dragData = new Map();
    const makeDataTransfer = () => ({
      types: [...dragData.keys()],
      setData: (type, value) => dragData.set(type, value),
      getData: (type) => dragData.get(type) ?? "",
      effectAllowed: "",
      dropEffect: "",
    });
    const threadEl = threadDragWrap(jsx, "e1:t-42", "row");
    threadEl.props.onDragStart({ dataTransfer: makeDataTransfer() });
    assert.equal(dragData.get(threadDragType), "e1:t-42");

    const groupHeaderWrap = sectionDragWrap(jsx, customSectionId(created.id), "hdr");
    let prevented = false;
    groupHeaderWrap.props.onDrop({
      dataTransfer: makeDataTransfer(),
      preventDefault: () => { prevented = true; },
    });
    assert.equal(prevented, true);
    assert.equal(getSidebarState().customGroups.assignments["e1:t-42"], created.id);

    // Persisted in localStorage and survives reload.
    const saved = JSON.parse(store.get(customGroupsKey));
    assert.equal(saved.groups[0].name, "Incident Room");
    assert.equal(saved.assignments["e1:t-42"], created.id);
    reloadSidebarState();
    assert.equal(getSidebarState().customGroups.assignments["e1:t-42"], created.id);

    // Empty body drop target assigns another thread.
    const emptyRow = customGroupEmptyRow(jsx, created.id);
    dragData.clear();
    dragData.set(threadDragType, "e1:t-99");
    emptyRow.props.onDrop({
      dataTransfer: makeDataTransfer(),
      preventDefault: () => {},
    });
    assert.equal(getSidebarState().customGroups.assignments["e1:t-99"], created.id);

    // Custom group thread row has NO inline X unassign button (identical styling to native rows).
    const customRow = customGroupThreadRow(jsx, "e1:t-42", "child", created.id);
    assert.equal(Array.isArray(customRow.props.children.props.children), false);
    assert.equal(customRow.props.children.props.children.props.className, "t3-custom-thread-main");

    // Right-click context menu appends "Remove from <group name>" for threads in a custom group.
    const baseMenu = [{ id: "pin", label: "Pin" }];
    const withRemove = appendCustomGroupContextMenu(baseMenu, "e1:t-42");
    assert.equal(withRemove.length, 2);
    assert.deepEqual(withRemove[1], {
      id: "trial:unassign-custom-group",
      label: "Remove from Incident Room",
    });
    assert.strictEqual(appendCustomGroupContextMenu(baseMenu, "e1:unassigned"), baseMenu);
    assert.equal(getCustomGroupForThread("e1:t-42")?.name, "Incident Room");

    // Unassigning via context menu action removes override back to default.
    assert.equal(unassignThreadFromCustomGroup("e1:t-42"), true);
    assert.equal(getSidebarState().customGroups.assignments["e1:t-42"], undefined);

    // Deleting custom group removes group, remaining assignments, and pin state.
    toggleGroupPin(customSectionId(created.id));
    assert.equal(deleteCustomGroup(created.id), true);
    assert.equal(getSidebarState().customGroups.groups.length, 0);
    assert.deepEqual(getSidebarState().customGroups.assignments, {});
    assert.equal(isGroupPinned(customSectionId(created.id)), false);
  });
});

test("priority invariants keep pending > custom groups > pinned > orchestrator hierarchy and sort orchestrators first", () => {
  const mk = (id, title, { projectId = "p1", updatedAt = 1000, lineage = null } = {}) => ({
    environmentId: "e1",
    id,
    title,
    projectId,
    updatedAt,
    archivedAt: null,
    settledOverride: null,
    lineage,
  });

  const pendingOrch = mk("t-pend-orch", "Alpha Orchestrator", { updatedAt: 5000 });
  const pinnedOrch = mk("t-pin-orch", "Beta Orchestrator", { updatedAt: 1000 });
  const pinnedRegularNew = mk("t-pin-new", "Pinned Newer", { updatedAt: 9000 });
  const pinnedRegularOld = mk("t-pin-old", "Pinned Older", { updatedAt: 2000 });

  const customOrch = mk("t-cust-orch", "Gamma Orchestrator", { projectId: "p-gamma", updatedAt: 1000 });
  const customTaskNew = mk("t-cust-new", "Custom New", { projectId: "p-alpha", updatedAt: 8000 });
  const customTaskOld = mk("t-cust-old", "Custom Old", { projectId: "p-alpha", updatedAt: 3000 });

  const projOrch = mk("t-orch-1", "ProjectA Orchestrator", { projectId: "p-alpha", updatedAt: 4000 });
  const projChildOld = mk("t-child-old", "Child Old", { projectId: "p-alpha", updatedAt: 2000 });
  const projChildNew = mk("t-child-new", "Child New", { projectId: "p-alpha", updatedAt: 7000 });
  const lineageChild = mk("t-child-lin", "Lineage Child", {
    projectId: "p-other",
    updatedAt: 6000,
    lineage: { parentThreadId: "t-orch-1" },
  });
  const standaloneNew = mk("t-free-new", "Free New", { projectId: "p-solo", updatedAt: 5500 });
  const standaloneOld = mk("t-free-old", "Free Old", { projectId: "p-solo", updatedAt: 1500 });

  const result = partitionSidebarThreads({
    pinned: [pendingOrch, pinnedRegularOld, pinnedRegularNew, pinnedOrch],
    active: [
      customTaskOld,
      customTaskNew,
      customOrch,
      projChildOld,
      projOrch,
      projChildNew,
      lineageChild,
      standaloneOld,
      standaloneNew,
    ],
    working: [],
    connectedEnvironmentIds: ["e1"],
    pendingKeys: new Set(["e1:t-pend-orch"]),
    customGroups: {
      groups: [{ id: "g1", name: "Focus", expanded: true }],
      assignments: {
        // Pending threads must NOT be pulled into custom group (Pending urgency always wins).
        "e1:t-pend-orch": "g1",
        // Pinned and regular threads assigned to a custom group move into that custom group.
        "e1:t-pin-new": "g1",
        "e1:t-cust-orch": "g1",
        "e1:t-cust-new": "g1",
        "e1:t-cust-old": "g1",
      },
    },
    orchestratorExpanded: {},
    routeKey: null,
  });

  // Pending is excluded from pinned, custom, orchestrators, and active;
  // custom-assigned pinned thread moved into g1.
  assert.deepEqual(
    result.pinned.map((t) => t.id),
    ["t-pin-orch", "t-pin-old"],
  );
  // Custom group has orchestrator first, then date descending (including assigned pinned thread), excluding pending.
  assert.deepEqual(
    result.customGroupThreads.get("g1").map((e) => e.thread.id),
    ["t-cust-orch", "t-pin-new", "t-cust-new", "t-cust-old"],
  );
  // Orchestrator hierarchy nests same-project & lineage children in date desc order,
  // excluding custom-group-assigned threads of that project.
  assert.equal(result.orchestratorGroups.length, 1);
  assert.equal(result.orchestratorGroups[0].thread.id, "t-orch-1");
  assert.deepEqual(
    result.orchestratorGroups[0].children.map((c) => c.thread.id),
    ["t-child-new", "t-child-lin", "t-child-old"],
  );
  // Remaining active holds only ungrouped standalone threads in date desc order.
  assert.deepEqual(
    result.active.map((t) => t.id),
    ["t-free-new", "t-free-old"],
  );
});

test("orchestrator hierarchy detects suffix, persists expand/collapse, and preserves active chat visibility", () => {
  assert.equal(isOrchestratorThread({ title: "Billing Orchestrator" }), true);
  assert.equal(isOrchestratorThread({ title: "billing orchestrator" }), true);
  assert.equal(isOrchestratorThread({ title: "Orchestrator helper" }), false);
  assert.equal(isOrchestratorThread({ title: "Regular thread" }), false);

  const sorted = sortThreadsOrchestratorFirst([
    { title: "Newest regular", updatedAt: 9000 },
    { title: "Oldest regular", createdAt: 1000 },
    { title: "Core Orchestrator", updatedAt: 500 },
  ]);
  assert.deepEqual(
    sorted.map((t) => t.title),
    ["Core Orchestrator", "Newest regular", "Oldest regular"],
  );

  withMemoryStorage((store) => {
    const orchKey = "e1:o1";
    // Orchestrator groups are collapsed by default.
    const defaultPartitioned = partitionSidebarThreads({
      active: [
        { environmentId: "e1", id: "o1", title: "Core Orchestrator", projectId: "p1", updatedAt: 3000, archivedAt: null },
        { environmentId: "e1", id: "c1", title: "Child 1", projectId: "p1", updatedAt: 2000, archivedAt: null },
        { environmentId: "e1", id: "c2", title: "Child 2", projectId: "p1", updatedAt: 1000, archivedAt: null },
      ],
      connectedEnvironmentIds: ["e1"],
      orchestratorExpanded: getSidebarState().orchestratorExpanded,
      routeKey: "e1:c2",
    });

    assert.equal(defaultPartitioned.orchestratorGroups[0].expanded, false);
    assert.equal(defaultPartitioned.orchestratorGroups[0].children.length, 2);
    // Active chat stays visible even when the orchestrator is collapsed by default.
    assert.deepEqual(
      defaultPartitioned.orchestratorGroups[0].visibleChildren.map((c) => c.key),
      ["e1:c2"],
    );

    // First toggle expands from default collapsed -> true, second collapses -> false.
    assert.equal(toggleOrchestratorGroup(orchKey), true);
    assert.deepEqual(JSON.parse(store.get(orchestratorGroupsKey)), { "e1:o1": true });
    assert.equal(toggleOrchestratorGroup(orchKey), false);
    assert.deepEqual(JSON.parse(store.get(orchestratorGroupsKey)), { "e1:o1": false });

    // Parent row with >0 children renders chevron-only toggle (no count badge) and descriptive aria-label.
    const jsx = (type, props, key) => ({ type, props, key });
    const parentEl = orchestratorParentRow(jsx, orchKey, "native-row", {
      expanded: false,
      childCount: 2,
    });
    assert.equal(parentEl.props["data-t3-has-children"], "true");
    assert.match(parentEl.props.className, /\bt3-orchestrator-has-children\b/);
    const dragChildren = parentEl.props.children.props.children;
    assert.ok(Array.isArray(dragChildren));
    const toggleBtn = dragChildren[0];
    assert.equal(toggleBtn.type, "button");
    assert.equal(toggleBtn.props.className, "t3-orchestrator-toggle");
    assert.equal(toggleBtn.props["aria-expanded"], false);
    assert.equal(toggleBtn.props["aria-label"], "Expand 2 child threads");
    // Chevron inline SVG only: points right (0deg) when collapsed and rotates down (90deg) when expanded.
    const chevSvg = toggleBtn.props.children;
    assert.equal(chevSvg.type, "svg");
    assert.equal(chevSvg.props.className, "t3-orchestrator-chevron");
    assert.equal(chevSvg.props["data-expanded"], "false");
    assert.equal(chevSvg.props.children.type, "path");
    assert.equal(chevSvg.props.children.props.d, "M6 4l4 4-4 4");
    let blurred = false;
    toggleBtn.props.onClick({
      stopPropagation: () => {},
      currentTarget: { blur: () => { blurred = true; } },
    });
    assert.equal(blurred, true);
    assert.equal(getSidebarState().orchestratorExpanded[orchKey], true);

    // Expanded state marks chevron as expanded (rotated 90deg to point down).
    const expandedParentEl = orchestratorParentRow(jsx, orchKey, "native-row", {
      expanded: true,
      childCount: 2,
      originalTitle: "Core Orchestrator",
    });
    const expandedChev = expandedParentEl.props.children.props.children[0].props.children;
    assert.equal(expandedChev.type, "svg");
    assert.equal(expandedChev.props["data-expanded"], "true");
    assert.match(expandedChev.props.className, /\bt3-orchestrator-chevron-expanded\b/);
    assert.equal(expandedParentEl.props.children.props.children[1].props.title, "Core Orchestrator");

    // Parent row with 0 children renders NO chevron/toggle button at all.
    const emptyParentEl = orchestratorParentRow(jsx, "e1:o-empty", "native-row", {
      expanded: false,
      childCount: 0,
    });
    assert.equal(emptyParentEl.props["data-t3-has-children"], "false");
    assert.doesNotMatch(emptyParentEl.props.className, /\bt3-orchestrator-has-children\b/);
    const emptyMain = emptyParentEl.props.children.props.children;
    assert.equal(Array.isArray(emptyMain), false);
    assert.equal(emptyMain.type, "div");
    assert.equal(emptyMain.props.className, "t3-orchestrator-main");

    // Expanded children render inside an indented tree branch container.
    assert.equal(orchestratorChildrenGroup(jsx, orchKey, []), null);
    const childRowEl = orchestratorChildRow(jsx, orchKey, "e1:c1", "child-native-row");
    const branchEl = orchestratorChildrenGroup(jsx, orchKey, [childRowEl]);
    assert.equal(branchEl.type, "li");
    assert.equal(branchEl.props["data-t3-orchestrator-branch"], orchKey);
    assert.match(branchEl.props.className, /\bt3-orchestrator-branch\b/);
    const treeList = branchEl.props.children;
    assert.equal(treeList.type, "ul");
    assert.equal(treeList.props.className, "t3-orchestrator-tree");
    assert.equal(treeList.props.role, "group");
    assert.deepEqual(treeList.props.children, [childRowEl]);

    // Single-line orchestrator card layout shows only projectIcon + title on top, no model/branch lines.
    assert.deepEqual(
      orchestratorCardLayout.top.map((t) => t.id),
      ["projectIcon", "title"],
    );
    assert.deepEqual(orchestratorCardLayout.middle, []);
    assert.deepEqual(orchestratorCardLayout.bottom, []);
    assert.deepEqual(
      orchestratorCardLayout.hidden.map((t) => t.id),
      ["time"],
    );
  });
});

test("partitionSidebarThreads nests active unsettled delegate_task subagents one level deep and enforces Pending priority", () => {
  const orch = {
    environmentId: "hq0",
    id: "orch-1",
    title: "Frontend Orchestrator",
    projectId: "p-fe",
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
  };
  const projectChild = {
    environmentId: "hq0",
    id: "proj-child-1",
    title: "Regular Project Thread",
    projectId: "p-fe",
    updatedAt: 4000,
    archivedAt: null,
    settledOverride: null,
  };
  const sameEnvSubagent = {
    environmentId: "hq0",
    id: "sub-same",
    title: "Implement sidebar subagents",
    projectId: "p-other",
    updatedAt: 7000,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "orch-1", kind: "subagent" },
  };
  const crossEnvSubagent = {
    environmentId: "eu3",
    id: "sub-cross",
    title: "Cross-env build worker",
    projectId: "p-remote",
    updatedAt: 6000,
    archivedAt: null,
    settledOverride: null,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-1" },
  };
  const archivedSubagent = {
    environmentId: "hq0",
    id: "sub-archived",
    title: "Archived subagent",
    updatedAt: 9000,
    archivedAt: "2026-12-22T10:00:00Z",
    settledOverride: null,
    lineage: { parentThreadId: "orch-1", kind: "subagent" },
  };
  const sourceArchivedSubagent = {
    environmentId: "hq0",
    id: "sub-src-archived",
    title: "Source-archived subagent",
    updatedAt: 8500,
    source: { archivedAt: "2026-12-22T10:00:00Z", lineage: { parentThreadId: "orch-1" } },
  };
  const settledSubagent = {
    environmentId: "hq0",
    id: "sub-settled",
    title: "Settled subagent",
    updatedAt: 8000,
    archivedAt: null,
    settledOverride: "settled",
    lineage: { parentThreadId: "orch-1", kind: "subagent" },
  };
  const pendingSubagent = {
    environmentId: "hq0",
    id: "sub-pending",
    title: "Subagent needing input",
    updatedAt: 9500,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "orch-1", kind: "subagent" },
  };
  const grandchildSubagent = {
    environmentId: "hq0",
    id: "sub-grandchild",
    title: "Nested grandchild subagent",
    updatedAt: 7500,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "sub-same", kind: "subagent" },
  };
  const disconnectedSubagent = {
    environmentId: "offline-env",
    id: "sub-offline",
    title: "Offline subagent",
    updatedAt: 7200,
    archivedAt: null,
    settledOverride: null,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-1" },
  };

  assert.equal(isSubagentThread(sameEnvSubagent), true);
  assert.equal(isSubagentThread(crossEnvSubagent), true);
  assert.equal(isSubagentThread(projectChild), false);

  const allThreads = [
    orch,
    projectChild,
    sameEnvSubagent,
    crossEnvSubagent,
    archivedSubagent,
    sourceArchivedSubagent,
    settledSubagent,
    pendingSubagent,
    grandchildSubagent,
    disconnectedSubagent,
  ];

  // Default collapsed: only the open subagent (matching routeKey) is revealed in visibleChildren.
  const collapsed = partitionSidebarThreads({
    active: [orch, projectChild],
    allThreads,
    connectedEnvironmentIds: ["hq0", "eu3"],
    pendingKeys: new Set(["hq0:sub-pending"]),
    orchestratorExpanded: {},
    routeKey: "eu3:sub-cross",
  });

  assert.equal(collapsed.orchestratorGroups.length, 1);
  const group = collapsed.orchestratorGroups[0];
  assert.equal(group.expanded, false);
  // Active unsettled direct subagents + project child sorted by date desc;
  // archived, settled, pending, grandchild, and disconnected subagents excluded.
  assert.deepEqual(
    group.children.map((c) => ({ key: c.key, isSubagent: Boolean(c.isSubagent) })),
    [
      { key: "hq0:sub-same", isSubagent: true },
      { key: "eu3:sub-cross", isSubagent: true },
      { key: "hq0:proj-child-1", isSubagent: false },
    ],
  );
  // Only the active route subagent is revealed while collapsed.
  assert.deepEqual(
    group.visibleChildren.map((c) => c.key),
    ["eu3:sub-cross"],
  );

  // When explicitly expanded, all children and active subagents are visible.
  const expanded = partitionSidebarThreads({
    active: [orch, projectChild],
    allThreads,
    connectedEnvironmentIds: ["hq0", "eu3"],
    pendingKeys: new Set(["hq0:sub-pending"]),
    orchestratorExpanded: { "hq0:orch-1": true },
    routeKey: null,
  });
  assert.equal(expanded.orchestratorGroups[0].expanded, true);
  assert.deepEqual(
    expanded.orchestratorGroups[0].visibleChildren.map((c) => c.key),
    ["hq0:sub-same", "eu3:sub-cross", "hq0:proj-child-1"],
  );

  // Subagent child row renders the subagent badge and data attribute.
  const jsx = (type, props, key) => ({ type, props, key });
  const subRow = orchestratorChildRow(jsx, "hq0:orch-1", "hq0:sub-same", "native-row", { isSubagent: true });
  assert.equal(subRow.props["data-t3-subagent"], "true");
  assert.match(subRow.props.className, /t3-orchestrator-subagent/);
  assert.equal(subRow.props.children.props.children[0].props.className, "t3-subagent-badge");
  const regularRow = orchestratorChildRow(jsx, "hq0:orch-1", "hq0:proj-child-1", "native-row");
  assert.equal(regularRow.props["data-t3-subagent"], undefined);
});

test("partitionSidebarThreads resolves multi-hop lineage with custom getKey", () => {
  const orch = {
    environmentId: "e1",
    id: "orch-1",
    title: "Deploy Orchestrator",
    projectId: "p-orch",
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
  };
  const child = {
    environmentId: "e1",
    id: "child-1",
    title: "Build Child",
    projectId: "p-other-a",
    updatedAt: 4000,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "orch-1" },
  };
  const grandchild = {
    environmentId: "e1",
    id: "grandchild-1",
    title: "Lint Grandchild",
    projectId: "p-other-b",
    updatedAt: 6000,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "child-1" },
  };
  const unrelated = {
    environmentId: "e1",
    id: "solo-1",
    title: "Unrelated Thread",
    projectId: "p-solo",
    updatedAt: 3000,
    archivedAt: null,
    settledOverride: null,
  };

  const result = partitionSidebarThreads({
    active: [child, grandchild, orch, unrelated],
    connectedEnvironmentIds: ["e1"],
    getKey: (thread) => `scoped::${thread.environmentId}::${thread.id}`,
  });

  assert.equal(result.orchestratorGroups.length, 1);
  assert.equal(result.orchestratorGroups[0].key, "scoped::e1::orch-1");
  assert.deepEqual(
    result.orchestratorGroups[0].children.map((c) => c.key),
    ["scoped::e1::grandchild-1", "scoped::e1::child-1"],
  );
  assert.deepEqual(
    result.active.map((t) => t.id),
    ["solo-1"],
  );
});

test("splitBreadcrumb and createTrialPendingAtom defer metadata dispatchEvent to microtasks and coalesce", async () => {
  const prevWindow = globalThis.window;
  const dispatched = [];
  globalThis.window = {
    dispatchEvent(event) {
      dispatched.push(event.type);
      return true;
    },
  };

  try {
    const fakeReact = {
      isValidElement: (el) => Boolean(el && typeof el === "object" && "props" in el),
      Children: {
        toArray: (children) => (Array.isArray(children) ? children : children == null ? [] : [children]),
      },
      cloneElement: (el, _props, ...children) => ({ ...el, props: { ...el.props, children } }),
    };
    const fakeJsx = (type, props, key) => ({ type, props, key });

    splitBreadcrumb(
      fakeReact,
      fakeJsx,
      { props: { children: ["ThomasMcFarlane/t3-custom-frontend", "Thread A"] } },
      "env1:thread-a",
    );
    splitBreadcrumb(
      fakeReact,
      fakeJsx,
      { props: { children: ["DynacomSolutions/momento", "Thread B"] } },
      "env1:thread-b",
    );

    // splitBreadcrumb does not dispatch metadata events during or after render.
    assert.deepEqual(dispatched, []);
    await Promise.resolve();
    assert.deepEqual(dispatched, []);

    dispatched.length = 0;

    // createTrialPendingAtom atom getter must also defer t3-thread-metadata out of render.
    const fakeAtom = (initialOrRead) =>
      typeof initialOrRead === "function"
        ? { read: initialOrRead }
        : { value: initialOrRead };
    const fakeRegistry = { set() {} };
    const shellsAtom = { id: "shells" };
    const connectedIdsAtom = { id: "connected" };
    const detailAtom = () => ({ id: "detail" });
    const knownIdsAtom = { id: "known" };
    const pendingAtom = createTrialPendingAtom(
      fakeAtom,
      fakeRegistry,
      shellsAtom,
      connectedIdsAtom,
      detailAtom,
      knownIdsAtom,
    );

    const get = (target) => {
      if (target === connectedIdsAtom) return ["env1"];
      if (target === knownIdsAtom) return ["env1"];
      if (target === shellsAtom) {
        return [
          {
            environmentId: "env1",
            id: "thread-meta-1",
            title: "Momento Orchestrator",
            workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/momento",
          },
          {
            environmentId: "env1",
            id: "thread-meta-2",
            title: "Frontend task",
            worktreePath: "/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/task/t3-custom-frontend",
          },
        ];
      }
      if (target && "value" in target) return target.value;
      return null;
    };

    pendingAtom.read(get);
    assert.deepEqual(dispatched, []);
    await Promise.resolve();
    assert.deepEqual(dispatched, ["t3-thread-metadata"]);
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test("partitionSidebarThreads excludes naturally-settled threads and non-subagent forks from allThreads", () => {
  const orch = {
    environmentId: "hq0",
    id: "orch-1",
    title: "Frontend Orchestrator",
    projectId: "p-fe",
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
  };
  const activeSubagent = {
    environmentId: "hq0",
    id: "sub-active",
    title: "Active subagent",
    projectId: "p-other",
    updatedAt: 7000,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "orch-1", kind: "subagent" },
  };
  const naturallySettledSubagent = {
    environmentId: "hq0",
    id: "sub-naturally-settled",
    title: "Naturally settled subagent",
    projectId: "p-other",
    updatedAt: 8000,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "orch-1", kind: "subagent" },
  };
  const naturallySettledFork = {
    environmentId: "hq0",
    id: "fork-naturally-settled",
    title: "Naturally settled fork",
    projectId: "p-other",
    updatedAt: 8500,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "orch-1", kind: "fork" },
  };
  const nonSubagentFork = {
    environmentId: "hq0",
    id: "fork-active",
    title: "Forked thread",
    projectId: "p-other",
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "orch-1", kind: "fork" },
  };

  assert.equal(isSubagentThread(nonSubagentFork), false);
  assert.equal(isSubagentThread(naturallySettledFork), false);
  assert.equal(isSubagentThread(activeSubagent), true);

  const result = partitionSidebarThreads({
    active: [orch],
    settled: [naturallySettledSubagent, naturallySettledFork],
    allThreads: [
      orch,
      activeSubagent,
      naturallySettledSubagent,
      naturallySettledFork,
      nonSubagentFork,
    ],
    connectedEnvironmentIds: ["hq0"],
    orchestratorExpanded: { "hq0:orch-1": true },
    routeKey: null,
  });

  assert.equal(result.orchestratorGroups.length, 1);
  assert.deepEqual(
    result.orchestratorGroups[0].children.map((c) => ({ key: c.key, isSubagent: Boolean(c.isSubagent) })),
    [{ key: "hq0:sub-active", isSubagent: true }],
  );
  assert.equal(result.claimedKeys.has("hq0:sub-naturally-settled"), false);
  assert.equal(result.claimedKeys.has("hq0:fork-naturally-settled"), false);
  assert.equal(result.claimedKeys.has("hq0:fork-active"), false);
});

test("chat-splits.css removes tree guide lines, uses focus-visible, adds section spacing, and styles Inbox + footer New group", () => {
  const css = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");

  // 3. No vertical border-left or horizontal ::before tree guide lines; indentation depth only.
  const treeBlock = css.match(/\.t3-orchestrator-tree\s*\{([^}]*)\}/);
  assert.ok(treeBlock, "expected .t3-orchestrator-tree rule");
  assert.match(treeBlock[1], /padding:\s*0\s+0\s+0\s+18px;/);
  assert.doesNotMatch(treeBlock[1], /border-left\s*:/);

  const childBodies = [...css.matchAll(/\.t3-orchestrator-child\s*\{([^}]*)\}/g)]
    .map((m) => m[1])
    .join("\n");
  assert.ok(childBodies.length > 0, "expected .t3-orchestrator-child rule");
  assert.match(childBodies, /overflow-x:\s*clip;/);
  assert.doesNotMatch(css, /\.t3-orchestrator-child::before/);

  // 2. Chevron rotation: right (0deg) collapsed, down (90deg) expanded.
  assert.match(css, /\.t3-orchestrator-chevron\s*\{[^}]*transform:\s*rotate\(0deg\)/);
  assert.match(css, /\.t3-orchestrator-chevron\[data-expanded="true"\][\s\S]*?transform:\s*rotate\(90deg\)/);

  // 6. Never use :focus-within to trap hover controls or chevron after click; use :focus-visible.
  assert.doesNotMatch(css, /\.t3-orchestrator-row:focus-within/);
  assert.doesNotMatch(css, /\.t3-custom-thread-row:focus-within/);
  assert.doesNotMatch(css, /\.t3-section-drag:focus-within/);
  assert.doesNotMatch(css, /\.t3-compact-row:focus-within/);
  assert.match(css, /\.t3-orchestrator-row:has\(:focus-visible\)\s+\.t3-orchestrator-toggle/);
  assert.match(css, /\.t3-section-drag:has\(:focus-visible\)\s+\.t3-section-actions/);

  // 4. Permanent sticky Inbox row at top (native compact row, no custom blue dot).
  assert.match(css, /\.t3-inbox-row\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;/);
  assert.doesNotMatch(css, /\.t3-inbox-status-dot/);
  assert.doesNotMatch(css, /\.t3-custom-thread-unassign/);

  // 7. Section header breathing room above non-first sections + three-dot menu popover.
  assert.match(css, /\.t3-section-header\s*\{[^}]*margin-top:\s*12px;/);
  assert.match(css, /\.t3-section-header\.t3-section-first\s*\{[^}]*margin-top:\s*2px;/);
  assert.match(css, /\.t3-section-menu-popover\s*\{[^}]*position:\s*fixed;/);
  assert.match(css, /\.t3-section-menu-item-danger\s*\{/);

  // 8. Footer icon-only New group button right-aligned + modal compact option.
  assert.match(css, /\.t3-footer-new-group-item\s*\{[^}]*margin-left:\s*auto;/);
  assert.match(css, /\.t3-footer-new-group-btn\s*\{/);
  assert.doesNotMatch(css, /\.t3-custom-group-add-btn\s*\{/);
  assert.match(css, /\.t3-custom-group-compact-option\s*\{/);

  // Status icon / dot preservation on compact rows (shared by compact sections and orchestrator rows).
  assert.match(
    css,
    /\.t3-compact-row\s+\.group\\\/sidebar-status-slot\s*>\s*:first-child\s*>\s*span\s*>\s*span:not\(\.rounded-full\)/,
  );
  assert.match(
    css,
    /\.t3-compact-row\s+\.group\\\/sidebar-status-slot\s*>\s*:first-child\s*>\s*button\s*>\s*span:not\(\.rounded-full\)/,
  );
  assert.doesNotMatch(
    css,
    /\.group\\\/sidebar-status-slot\s*>\s*:first-child\s*>\s*span\s*>\s*span\s*\{/,
  );
  assert.match(
    css,
    /\.t3-compact-row\s+\.group\\\/sidebar-status-slot\s*>\s*:first-child\s+svg\s*\{/,
  );
});

test("orchestrators in Pinned, Custom Groups, and Pending nest children without duplicating elevated threads", () => {
  const mk = (id, title, extra = {}) => ({
    environmentId: "e1",
    id,
    title,
    projectId: extra.projectId ?? "p1",
    updatedAt: extra.updatedAt ?? 1000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  const pinnedOrch = mk("o-pin", "Momento Orchestrator", { projectId: "p-mo", updatedAt: 5000 });
  const pinnedOrchChild = mk("c-mo-1", "Momento task", { projectId: "p-mo", updatedAt: 4000 });
  const pinnedOrchSub = mk("s-mo-1", "Momento subagent", {
    projectId: "p-other",
    updatedAt: 4500,
    lineage: { parentThreadId: "o-pin", kind: "subagent" },
  });
  const elevatedPinnedChild = mk("c-mo-pin", "Pinned Momento task", { projectId: "p-mo", updatedAt: 6000 });

  const customOrch = mk("o-cust", ".cluster Orchestrator", { projectId: "p-cl", updatedAt: 3000 });
  const customOrchChild = mk("c-cl-1", "Cluster task", { projectId: "p-cl", updatedAt: 2500 });

  const pendingOrch = mk("o-pend", "Auth Orchestrator", { projectId: "p-au", updatedAt: 7000 });
  const pendingOrchChild = mk("c-au-1", "Auth task", { projectId: "p-au", updatedAt: 6500 });

  const result = partitionSidebarThreads({
    pinned: [pinnedOrch, elevatedPinnedChild],
    active: [pinnedOrchChild, customOrch, customOrchChild, pendingOrch, pendingOrchChild],
    allThreads: [pinnedOrch, pinnedOrchChild, pinnedOrchSub, elevatedPinnedChild, customOrch, customOrchChild, pendingOrch, pendingOrchChild],
    connectedEnvironmentIds: ["e1"],
    pendingKeys: new Set(["e1:o-pend"]),
    customGroups: {
      groups: [{ id: "g1", name: "Ops", expanded: true }],
      assignments: { "e1:o-cust": "g1" },
    },
    orchestratorExpanded: { "e1:o-pin": true, "e1:o-cust": true, "e1:o-pend": true },
    routeKey: null,
  });

  // None of these 3 elevated orchestrators appear in the Orchestrators shelf.
  assert.equal(result.orchestratorGroups.length, 0);

  // All 3 are indexed in orchestratorGroupsByKey with their non-elevated children.
  const pinGrp = result.orchestratorGroupsByKey.get("e1:o-pin");
  assert.ok(pinGrp);
  assert.deepEqual(pinGrp.children.map((c) => c.thread.id), ["s-mo-1", "c-mo-1"]);
  assert.deepEqual(pinGrp.visibleChildren.map((c) => c.thread.id), ["s-mo-1", "c-mo-1"]);

  // Elevated pinned child stays in Pinned and is NOT duplicated under pinnedOrch.
  assert.deepEqual(result.pinned.map((t) => t.id), ["o-pin", "c-mo-pin"]);

  const custGrp = result.orchestratorGroupsByKey.get("e1:o-cust");
  assert.ok(custGrp);
  assert.deepEqual(custGrp.children.map((c) => c.thread.id), ["c-cl-1"]);

  const pendGrp = result.orchestratorGroupsByKey.get("e1:o-pend");
  assert.ok(pendGrp);
  assert.deepEqual(pendGrp.children.map((c) => c.thread.id), ["c-au-1"]);

  // Nested children are claimed so they do not duplicate in active.
  assert.deepEqual(result.active, []);
});

test("permanent top Inbox row is extracted, deduplicated across all sections, and pinned above headers", () => {
  const inbox = {
    environmentId: "e1",
    id: "t-inbox",
    title: "  Inbox  ",
    projectId: "p1",
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
  };
  const regular = {
    environmentId: "e1",
    id: "t-reg",
    title: "Regular thread",
    projectId: "p1",
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
  };

  assert.equal(isInboxThread(inbox), true);
  assert.equal(isInboxThread({ title: "inbox" }), true);
  assert.equal(isInboxThread({ title: "Inbox helper" }), false);

  const result = partitionSidebarThreads({
    pinned: [inbox],
    active: [inbox, regular],
    working: [inbox],
    snoozed: [inbox],
    settled: [inbox],
    allThreads: [inbox, regular],
    connectedEnvironmentIds: ["e1"],
    pendingKeys: new Set(["e1:t-inbox"]),
    customGroups: {
      groups: [{ id: "g1", name: "Work", expanded: true }],
      assignments: { "e1:t-inbox": "g1" },
    },
  });

  assert.equal(result.inboxKey, "e1:t-inbox");
  assert.equal(result.inboxThread.id, "t-inbox");
  assert.deepEqual(result.pinned, []);
  assert.deepEqual(result.customGroupThreads.get("g1"), []);
  assert.deepEqual(result.active.map((t) => t.id), ["t-reg"]);
  assert.deepEqual(result.working, []);
  assert.deepEqual(result.snoozed, []);
  assert.deepEqual(result.settled, []);

  // inboxTopRow wraps the native compact thread row directly (no custom status dot).
  const jsx = (type, props, key) => ({ type, props, key });
  const nativeInboxRow = { type: "NativeRow", props: { thread: inbox, layout: orchestratorCardLayout } };
  const rowEl = inboxTopRow(jsx, inbox, {
    key: "e1:t-inbox",
    row: nativeInboxRow,
  });
  assert.equal(rowEl.key, "trial-inbox-row");
  assert.equal(rowEl.props["data-t3-inbox-row"], "true");
  assert.equal(rowEl.props["data-t3-compact"], "true");
  assert.match(rowEl.props.className, /\bt3-inbox-row\b/);
  assert.match(rowEl.props.className, /\bt3-compact-row\b/);
  assert.equal(rowEl.props.children.props.className, "t3-inbox-main");
  assert.strictEqual(rowEl.props.children.props.children, nativeInboxRow);

  // orderSidebarSections pins inbox row first and offsets sticky headers below it.
  const fakeReact = {
    cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
  };
  const header = (key) => ({ key, props: { className: "base" } });
  const ordered = orderSidebarSections(
    fakeReact,
    [header("everything-else-header"), rowEl, header("trial-pending-header")],
    ["pending", "everything"],
  );
  assert.equal(ordered[0].key, "trial-inbox-row");
  assert.equal(ordered[1].key, "trial-pending-header");
  assert.match(ordered[1].props.className, /\bt3-section-first\b/);
  assert.equal(ordered[1].props.style["--t3-inbox-offset"], "var(--t3-inbox-height, 2.25rem)");
  assert.equal(ordered[2].key, "everything-else-header");
  assert.doesNotMatch(ordered[2].props.className, /\bt3-section-first\b/);
});

test("formatOrchestratorDisplayTitle and applyOrchestratorDisplayTitle strip suffix visually while keeping full rename title", () => {
  assert.equal(formatOrchestratorDisplayTitle("Momento Orchestrator"), "Momento");
  assert.equal(formatOrchestratorDisplayTitle(".cluster orchestrator"), ".cluster");
  assert.equal(formatOrchestratorDisplayTitle("Orchestrator"), "Orchestrator");
  assert.equal(formatOrchestratorDisplayTitle("Regular Thread"), "Regular Thread");

  const fakeReact = {
    cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
  };
  let renamedWith = null;
  const thread = { environmentId: "e1", id: "o1", title: "Momento Orchestrator" };
  const row = {
    props: {
      thread,
      onStartRename: (_ref, title) => { renamedWith = title; },
    },
  };
  const patched = applyOrchestratorDisplayTitle(fakeReact, row, thread);
  assert.equal(patched.props.thread.title, "Momento");
  assert.equal(thread.title, "Momento Orchestrator");
  patched.props.onStartRename({ id: "o1" }, "Momento");
  assert.equal(renamedWith, "Momento Orchestrator");
});

test("createFooterNewGroupButton builds an icon-only right-aligned footer button", () => {
  const createdElements = [];
  const fakeDoc = {
    createElement(tag) {
      const el = {
        tag,
        className: "",
        attrs: {},
        children: [],
        listeners: {},
        setAttribute(k, v) { this.attrs[k] = v; },
        appendChild(c) { this.children.push(c); },
        addEventListener(ev, fn) { this.listeners[ev] = fn; },
        blur() { this.blurred = true; },
      };
      createdElements.push(el);
      return el;
    },
    createElementNS(_ns, tag) {
      return this.createElement(tag);
    },
  };
  let clicked = false;
  const item = createFooterNewGroupButton(fakeDoc, () => { clicked = true; });
  assert.equal(item.tag, "li");
  assert.match(item.className, /t3-footer-new-group-item/);
  const btn = item.children[0];
  assert.equal(btn.tag, "button");
  assert.equal(btn.title, "New group");
  assert.equal(btn.attrs["aria-label"], "New group");
  assert.equal(btn.children.length, 1);
  assert.equal(btn.children[0].tag, "svg");
  btn.listeners.click({ stopPropagation: () => {} });
  assert.equal(clicked, true);
  assert.equal(btn.blurred, true);
});

test("per-group compact mode defaults, localStorage persistence, and custom group creation/deletion", () => {
  withMemoryStorage((store) => {
    // Sensible defaults: orchestrators is compact by default; all other sections default to false.
    assert.equal(isSectionCompact("orchestrators"), true);
    for (const id of ["pending", "pinned", "everything", "active", "working", "snoozed", "settled"]) {
      assert.equal(isSectionCompact(id), false, `expected ${id} to default to non-compact`);
    }
    assert.strictEqual(compactCardLayout, orchestratorCardLayout);

    // Toggling orchestrators off persists false and survives reload.
    assert.equal(toggleSectionCompact("orchestrators"), false);
    assert.equal(isSectionCompact("orchestrators"), false);
    assert.equal(JSON.parse(store.get(compactSectionsKey)).orchestrators, false);

    // Toggling built-in sections on persists and normalises "active" -> "everything".
    assert.equal(toggleSectionCompact("pending"), true);
    assert.equal(toggleSectionCompact("pinned"), true);
    assert.equal(toggleSectionCompact("active"), true);
    assert.equal(isSectionCompact("everything"), true);
    assert.equal(isSectionCompact("active"), true);
    assert.equal(setSectionCompact("working", true), true);
    assert.equal(toggleSectionCompact("snoozed"), true);
    assert.equal(toggleSectionCompact("settled"), true);

    reloadSidebarState();
    assert.equal(isSectionCompact("orchestrators"), false);
    assert.equal(isSectionCompact("pending"), true);
    assert.equal(isSectionCompact("pinned"), true);
    assert.equal(isSectionCompact("everything"), true);
    assert.equal(isSectionCompact("working"), true);
    assert.equal(isSectionCompact("snoozed"), true);
    assert.equal(isSectionCompact("settled"), true);

    // Custom group created with compact: true persists immediately on creation.
    const compactGroup = createCustomGroup("Ops Compact", { compact: true });
    const normalGroup = createCustomGroup("Ops Normal");
    const compactSecId = customSectionId(compactGroup.id);
    const normalSecId = customSectionId(normalGroup.id);
    assert.equal(isSectionCompact(compactSecId), true);
    assert.equal(isSectionCompact(normalSecId), false);
    assert.equal(JSON.parse(store.get(compactSectionsKey))[compactSecId], true);

    reloadSidebarState();
    assert.equal(isSectionCompact(compactSecId), true);
    assert.equal(isSectionCompact(normalSecId), false);

    // Toggling custom group compact mode updates and persists.
    assert.equal(toggleSectionCompact(normalSecId), true);
    assert.equal(isSectionCompact(normalSecId), true);
    assert.equal(toggleSectionCompact(compactSecId), false);
    assert.equal(isSectionCompact(compactSecId), false);

    // Deleting a custom group cleans up its compact entry from localStorage.
    assert.equal(deleteCustomGroup(compactGroup.id), true);
    assert.equal(JSON.parse(store.get(compactSectionsKey))[compactSecId], undefined);
  });
});

test("CustomGroupCreator modal includes Compact mode checkbox and persists initial setting on submit", () => {
  withMemoryStorage((store) => {
    const states = [];
    let stateIdx = 0;
    const fakeReact = {
      useState(init) {
        const idx = stateIdx++;
        if (states.length <= idx) states.push(init);
        return [states[idx], (val) => { states[idx] = typeof val === "function" ? val(states[idx]) : val; }];
      },
      useRef: (init) => ({ current: init }),
      useEffect: () => {},
    };
    const jsx = (type, props, key) => ({ type, props, key });

    // Open modal (creating = true, draft = "", compact = false).
    states[0] = true;
    const render = () => {
      stateIdx = 0;
      return CustomGroupCreator({ React: fakeReact, jsx });
    };

    let tree = render();
    let form = tree.props.children.props.children.props.children;
    const nameInput = form.props.children[1];
    const compactLabel = form.props.children[2];
    assert.equal(compactLabel.type, "label");
    assert.equal(compactLabel.props.className, "t3-custom-group-compact-option");
    const checkbox = compactLabel.props.children[0];
    assert.equal(checkbox.type, "input");
    assert.equal(checkbox.props.type, "checkbox");
    assert.equal(checkbox.props["data-t3-custom-group-compact"], "true");
    assert.equal(checkbox.props.checked, false);
    const textWrap = compactLabel.props.children[1];
    assert.equal(textWrap.props.children[0].props.children, "Compact mode");
    assert.match(textWrap.props.children[1].props.children, /Single-line rows/);

    // Fill group name and check Compact mode, then submit.
    nameInput.props.onChange({ target: { value: "Release Train" } });
    checkbox.props.onChange({ target: { checked: true } });
    tree = render();
    form = tree.props.children.props.children.props.children;
    assert.equal(form.props.children[2].props.children[0].props.checked, true);

    form.props.onSubmit({ preventDefault: () => {} });

    const created = getSidebarState().customGroups.groups.find((g) => g.name === "Release Train");
    assert.ok(created, "expected custom group to be created");
    const secId = customSectionId(created.id);
    assert.equal(isSectionCompact(secId), true);
    assert.equal(JSON.parse(store.get(compactSectionsKey))[secId], true);
    // Modal state resets after submit.
    assert.equal(states[0], false);
    assert.equal(states[1], "");
    assert.equal(states[2], false);
  });
});

test("sectionDragWrap renders hover three-dot menu button with no star icon across ALL sections", () => {
  withMemoryStorage(() => {
    const jsx = (type, props, key) => ({ type, props, key });
    const grp = createCustomGroup("Triage");
    const allIds = [...sectionIds, customSectionId(grp.id)];

    for (const id of allIds) {
      const wrap = sectionDragWrap(jsx, id, "hdr");
      const actions = wrap.props.children[1];
      assert.ok(actions, `expected action wrapper for section ${id}`);
      const menuBtn = actions.props.children;
      assert.equal(menuBtn.type, "button");
      assert.equal(menuBtn.props["data-t3-section-menu"], id);
      assert.equal(menuBtn.props["aria-haspopup"], "menu");
      assert.equal(menuBtn.props["aria-expanded"], false);
      assert.match(menuBtn.props.className, /\bt3-section-menu-btn\b/);
      // Icon is three-dot SVG, never a star icon.
      assert.equal(menuBtn.props.children.type, "svg");
      assert.equal(menuBtn.props.children.props.children.length, 3);

      // Clicking opens section menu, stops propagation, and blurs trigger.
      let stopped = false;
      let blurred = false;
      menuBtn.props.onClick({
        stopPropagation: () => { stopped = true; },
        currentTarget: {
          blur: () => { blurred = true; },
          getBoundingClientRect: () => ({ top: 40, right: 240, bottom: 72, left: 218 }),
        },
      });
      assert.equal(stopped, true);
      assert.equal(blurred, true);
      assert.equal(getSidebarState().openMenu?.id, id);

      // Re-clicking closes the menu.
      toggleSectionMenu(id);
      assert.equal(getSidebarState().openMenu, null);
    }

    // Popover style clamps cleanly on 360px mobile viewport without horizontal overflow.
    const mobileStyle = sectionMenuPopoverStyle(
      { top: 40, right: 358, bottom: 72, left: 336 },
      { width: 360, height: 640 },
    );
    const mobileLeft = parseInt(mobileStyle.left, 10);
    assert.ok(mobileLeft >= 8 && mobileLeft + 176 <= 352, `unexpected mobile left ${mobileLeft}`);
  });
});

test("section three-dot menu popover renders Pin/Compact/Rename/Delete and Rename modal persists without window.prompt", () => {
  // Verify zero window.prompt / window.confirm calls remain in sidebar-sections.js.
  const src = readFileSync(new URL("../src/sidebar-sections.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\bprompt\s*\(/);
  assert.doesNotMatch(src, /\bconfirm\s*\(/);

  withMemoryStorage((store) => {
    const states = [];
    let stateIdx = 0;
    const fakeReact = {
      useState(init) {
        const idx = stateIdx++;
        if (states.length <= idx) states.push(init);
        return [states[idx], (val) => { states[idx] = typeof val === "function" ? val(states[idx]) : val; }];
      },
      useRef: (init) => ({ current: init }),
      useEffect: () => {},
    };
    const jsx = (type, props, key) => ({ type, props, key });
    const render = () => {
      stateIdx = 0;
      return CustomGroupCreator({ React: fakeReact, jsx });
    };

    const grp = createCustomGroup("Alpha Ops");
    const customSec = customSectionId(grp.id);

    // 1. Locked section ("pending") menu has Compact mode only (no Pin/Rename/Delete).
    toggleSectionMenu("pending", { top: 20, right: 220, bottom: 52, left: 198 });
    let tree = render();
    let popover = tree.props.children;
    assert.equal(popover.props["data-t3-section-menu-popover"], "pending");
    let menuActions = popover.props.children.map((el) => el.props["data-t3-menu-action"]).filter(Boolean);
    assert.deepEqual(menuActions, ["compact"]);

    // 2. Built-in pinnable section ("orchestrators") menu has Pin + Compact (no Rename/Delete).
    toggleSectionMenu("orchestrators", { top: 80, right: 220, bottom: 112, left: 198 });
    tree = render();
    popover = tree.props.children;
    menuActions = popover.props.children.map((el) => el.props["data-t3-menu-action"]).filter(Boolean);
    assert.deepEqual(menuActions, ["pin", "compact"]);
    // Clicking Compact toggles orchestrators compact off and closes menu.
    const orchCompactItem = popover.props.children.find((el) => el.props["data-t3-menu-action"] === "compact");
    assert.equal(orchCompactItem.props["aria-checked"], true);
    orchCompactItem.props.onClick({ stopPropagation: () => {} });
    assert.equal(isSectionCompact("orchestrators"), false);
    assert.equal(getSidebarState().openMenu, null);

    // 3. Custom group menu has Pin + Compact + Rename + Delete (destructive).
    toggleSectionMenu(customSec, { top: 120, right: 220, bottom: 152, left: 198 });
    tree = render();
    popover = tree.props.children;
    menuActions = popover.props.children.map((el) => el.props["data-t3-menu-action"]).filter(Boolean);
    assert.deepEqual(menuActions, ["pin", "compact", "rename", "delete"]);
    const deleteItem = popover.props.children.find((el) => el.props["data-t3-menu-action"] === "delete");
    assert.match(deleteItem.props.className, /\bt3-section-menu-item-danger\b/);

    // Clicking Rename closes menu and opens in-DOM Rename modal.
    const renameItem = popover.props.children.find((el) => el.props["data-t3-menu-action"] === "rename");
    renameItem.props.onClick({ stopPropagation: () => {} });
    assert.equal(getSidebarState().openMenu, null);
    assert.equal(getSidebarState().renamingGroupId, grp.id);

    tree = render();
    const renameBackdrop = tree.props.children;
    assert.equal(renameBackdrop.props["data-t3-rename-group-modal"], "true");
    const renameForm = renameBackdrop.props.children.props.children;
    const renameInput = renameForm.props.children[1];
    assert.equal(renameInput.props["data-t3-rename-group-input"], "true");

    // Type new name and submit.
    renameInput.props.onChange({ target: { value: "Bravo Ops" } });
    tree = render();
    tree.props.children.props.children.props.children.props.onSubmit({ preventDefault: () => {} });
    assert.equal(getSidebarState().renamingGroupId, null);
    assert.equal(getSidebarState().customGroups.groups[0].name, "Bravo Ops");

    // Verify persistence across reload.
    assert.equal(JSON.parse(store.get(customGroupsKey)).groups[0].name, "Bravo Ops");
    reloadSidebarState();
    assert.equal(getSidebarState().customGroups.groups[0].name, "Bravo Ops");

    // Cleanup helpers work cleanly.
    openRenameCustomGroup(grp.id);
    closeRenameCustomGroup();
    assert.equal(getSidebarState().renamingGroupId, null);
    closeSectionMenu();
  });
});

test("expand/collapse works reliably on Pending, Pinned, and custom groups without revealStuckHeader intercepting un-scrolled clicks", () => {
  withMemoryStorage(() => {
    // Pending & Pinned expand/collapse state toggles and persists across reload.
    assert.equal(getSidebarState().expanded.pending, true);
    assert.equal(getSidebarState().expanded.pinned, true);
    toggleSection("pending");
    toggleSection("pinned");
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.pinned, false);
    reloadSidebarState();
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.pinned, false);
    toggleSection("pending");
    toggleSection("pinned");
    assert.equal(getSidebarState().expanded.pending, true);
    assert.equal(getSidebarState().expanded.pinned, true);

    // Custom group expand/collapse toggles and persists.
    const grp = createCustomGroup("Focus");
    toggleSection(customSectionId(grp.id));
    assert.equal(getSidebarState().customGroups.groups[0].expanded, false);
    toggleSection(customSectionId(grp.id));
    assert.equal(getSidebarState().customGroups.groups[0].expanded, true);

    // Regression test: revealStuckHeader must NOT intercept clicks when scroller is at top (scrollTop === 0)
    // even when header has margin-top: 12px (which makes flowTop differ from previous.bottom + 1).
    const prevGetComputedStyle = globalThis.getComputedStyle;
    globalThis.getComputedStyle = (node) => node.style ?? { overflowY: "visible", marginTop: "0px", rowGap: "0px" };
    try {
      let scrolledBy = null;
      const scroller = {
        scrollTop: 0,
        style: { overflowY: "auto" },
        parentElement: null,
        scrollBy: (opts) => { scrolledBy = opts; },
      };
      const list = {
        style: { overflowY: "visible", rowGap: "0px" },
        parentElement: scroller,
        getBoundingClientRect: () => ({ top: 40, bottom: 400 }),
      };
      const prevRow = { getBoundingClientRect: () => ({ top: 72, bottom: 100 }) };
      const pinnedHeaderLi = {
        classList: { contains: (c) => c === "t3-section-sticky" },
        style: { overflowY: "visible", marginTop: "12px" },
        parentElement: list,
        previousElementSibling: prevRow,
        getBoundingClientRect: () => ({ top: 112, bottom: 144 }),
      };
      const dragDiv = { closest: () => pinnedHeaderLi };

      let prevented = false;
      let stopped = false;
      revealStuckHeader({
        target: { closest: () => null },
        currentTarget: dragDiv,
        preventDefault: () => { prevented = true; },
        stopPropagation: () => { stopped = true; },
      });
      assert.equal(prevented, false, "un-scrolled sticky header click must not be intercepted");
      assert.equal(stopped, false);
      assert.equal(scrolledBy, null);

      // Even when scrolled slightly, a header sitting at its natural margin-top position is NOT stuck.
      scroller.scrollTop = 20;
      revealStuckHeader({
        target: { closest: () => null },
        currentTarget: dragDiv,
        preventDefault: () => { prevented = true; },
        stopPropagation: () => { stopped = true; },
      });
      assert.equal(prevented, false);

      // When genuinely scrolled past (header is stuck at top: 36 while its flow position is -80), it DOES scroll back.
      scroller.scrollTop = 200;
      prevRow.getBoundingClientRect = () => ({ top: -120, bottom: -92 });
      pinnedHeaderLi.getBoundingClientRect = () => ({ top: 36, bottom: 68 });
      revealStuckHeader({
        target: { closest: () => null },
        currentTarget: dragDiv,
        preventDefault: () => { prevented = true; },
        stopPropagation: () => { stopped = true; },
      });
      assert.equal(prevented, true);
      assert.equal(stopped, true);
      assert.ok(scrolledBy && scrolledBy.top < -4);
    } finally {
      if (prevGetComputedStyle === undefined) delete globalThis.getComputedStyle;
      else globalThis.getComputedStyle = prevGetComputedStyle;
    }
  });
});

test("compact row rendering applies .t3-compact-row and preserves full title tooltip across native, custom, and orchestrator rows", () => {
  withMemoryStorage(() => {
    const jsx = (type, props, key) => ({ type, props, key });
    const fakeReact = {
      cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
      createElement: (type, props, ...children) => ({ type, props, children }),
    };

    // Enable compact mode on "pinned", keep "everything" non-compact.
    setSectionCompact("pinned", true);
    setSectionCompact("everything", false);

    const header = (key) => ({ key, props: { className: "base" } });
    const nativeRow = (key, title) => ({
      key,
      props: { sortableId: key, thread: { title } },
    });

    const ordered = orderSidebarSections(
      fakeReact,
      [
        header("trial-pinned-header"),
        nativeRow("e1:pin-1", "Pinned Full Title"),
        header("everything-else-header"),
        nativeRow("e1:act-1", "Active Full Title"),
      ],
      ["pinned", "everything"],
      [],
      [],
      getSidebarState().compactSections,
    );

    assert.equal(ordered[0].props["data-t3-section-compact"], "true");
    assert.match(ordered[1].props.className, /\bt3-compact-row\b/);
    assert.equal(ordered[1].props["data-t3-compact"], "true");
    assert.equal(ordered[1].props.title, "Pinned Full Title");

    assert.equal(ordered[2].props["data-t3-section-compact"], "false");
    assert.doesNotMatch(ordered[3].props.className, /\bt3-compact-row\b/);
    assert.equal(ordered[3].props["data-t3-compact"], "false");
    assert.equal(ordered[3].props.title, undefined);

    // Custom group thread row respects compact flag and preserves full title tooltip.
    const compactCustomRow = customGroupThreadRow(jsx, "e1:c1", "child", "g1", {
      compact: true,
      originalTitle: "Full Custom Thread Title",
    });
    assert.match(compactCustomRow.props.className, /\bt3-compact-row\b/);
    assert.equal(compactCustomRow.props["data-t3-compact"], "true");
    assert.equal(compactCustomRow.props.children.props.children.props.title, "Full Custom Thread Title");

    const normalCustomRow = customGroupThreadRow(jsx, "e1:c2", "child", "g1", { compact: false });
    assert.doesNotMatch(normalCustomRow.props.className, /\bt3-compact-row\b/);
    assert.equal(normalCustomRow.props["data-t3-compact"], "false");

    // Orchestrator parent and child rows toggle .t3-compact-row based on compact option.
    const compactOrch = orchestratorParentRow(jsx, "e1:o1", "child", {
      expanded: false,
      childCount: 1,
      originalTitle: "Billing Orchestrator",
      compact: true,
    });
    assert.match(compactOrch.props.className, /\bt3-compact-row\b/);
    assert.equal(compactOrch.props["data-t3-compact"], "true");

    const expandedNormalOrch = orchestratorParentRow(jsx, "e1:o1", "child", {
      expanded: false,
      childCount: 1,
      originalTitle: "Billing Orchestrator",
      compact: false,
    });
    assert.doesNotMatch(expandedNormalOrch.props.className, /\bt3-compact-row\b/);
    assert.equal(expandedNormalOrch.props["data-t3-compact"], "false");

    const compactChild = orchestratorChildRow(jsx, "e1:o1", "e1:ch1", "child", {
      compact: true,
      originalTitle: "Child Task Full Title",
    });
    assert.match(compactChild.props.className, /\bt3-compact-row\b/);
    assert.equal(compactChild.props["data-t3-compact"], "true");
    assert.equal(compactChild.props.title, "Child Task Full Title");
  });
});

function makeDragHarness() {
  const data = new Map();
  return {
    data,
    makeDataTransfer({ restrictGetData = false } = {}) {
      return {
        get types() {
          return [...data.keys()];
        },
        setData: (type, value) => data.set(type, value),
        getData: (type) => (restrictGetData ? "" : (data.get(type) ?? "")),
        effectAllowed: "",
        dropEffect: "",
      };
    },
    makeTarget({ top = 100, height = 40 } = {}) {
      const attrs = new Map();
      const dataset = new Proxy({}, {
        get: (_, prop) => attrs.get(String(prop)),
        set: (_, prop, val) => {
          attrs.set(String(prop), String(val));
          return true;
        },
      });
      return {
        dataset,
        getBoundingClientRect: () => ({ top, bottom: top + height, height, left: 0, right: 200, width: 200 }),
        contains: () => false,
        removeAttribute: (name) => {
          if (name === "data-t3-thread-drop") attrs.delete("t3ThreadDrop");
          if (name === "data-t3-section-drop") attrs.delete("t3SectionDrop");
        },
      };
    },
  };
}

test("Working and Pinned threads drag cleanly into custom groups and appear in the custom group", () => {
  withMemoryStorage(() => {
    const jsx = (type, props, key) => ({ type, props, key });
    const fakeReact = {
      createElement: (type, props, ...children) => ({
        type,
        key: props?.key,
        props: { ...props, children: children.length === 1 ? children[0] : children },
      }),
      cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
    };

    const group = createCustomGroup("Focus");
    const customSecId = customSectionId(group.id);
    const workingThread = { environmentId: "e1", id: "w-1", title: "Working Build", updatedAt: 5000 };
    const pinnedThread = { environmentId: "e1", id: "p-1", title: "Pinned Spec", updatedAt: 4000 };
    const inboxThread = { environmentId: "e1", id: "inbox-1", title: "Inbox", updatedAt: 9000 };
    const pendingThread = { environmentId: "e1", id: "pend-1", title: "Pending Approval", updatedAt: 8000 };

    const ordered = orderSidebarSections(
      fakeReact,
      [
        { key: "trial-pinned-header", props: { className: "base" } },
        { key: "e1:p-1", props: { sortableId: "e1:p-1", thread: pinnedThread } },
        { key: "working-shelf-header", props: { className: "base" } },
        { key: "e1:w-1", props: { sortableId: "e1:w-1", thread: workingThread } },
      ],
      getSidebarState().order,
      getSidebarState().pinnedGroups,
      getSidebarState().customGroups.groups,
    );

    const pinnedRow = ordered.find((el) => el.key === "e1:p-1");
    const workingRow = ordered.find((el) => el.key === "e1:w-1");
    assert.equal(pinnedRow.props.draggable, true);
    assert.equal(pinnedRow.props["data-t3-thread-section"], "pinned");
    assert.equal(workingRow.props.draggable, true);
    assert.equal(workingRow.props["data-t3-thread-section"], "working");

    // Drag Working thread onto custom group header (with Electron/Chromium dragover getData restriction).
    const harness = makeDragHarness();
    workingRow.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
    assert.equal(harness.data.get(threadDragType), "e1:w-1");

    const customHeader = sectionDragWrap(jsx, customSecId, "Focus");
    const hdrTarget = harness.makeTarget();
    let dragOverPrevented = false;
    customHeader.props.onDragOver({
      dataTransfer: harness.makeDataTransfer({ restrictGetData: true }),
      currentTarget: hdrTarget,
      preventDefault: () => { dragOverPrevented = true; },
    });
    assert.equal(dragOverPrevented, true);
    assert.equal(hdrTarget.dataset.t3ThreadDrop, "into");

    let dropPrevented = false;
    customHeader.props.onDrop({
      dataTransfer: harness.makeDataTransfer(),
      currentTarget: hdrTarget,
      preventDefault: () => { dropPrevented = true; },
    });
    assert.equal(dropPrevented, true);
    assert.equal(getSidebarState().customGroups.assignments["e1:w-1"], group.id);

    // Drag Pinned thread onto custom group empty body.
    harness.data.clear();
    pinnedRow.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
    const emptyBody = customGroupEmptyRow(jsx, group.id);
    const bodyTarget = harness.makeTarget();
    emptyBody.props.onDragOver({
      dataTransfer: harness.makeDataTransfer({ restrictGetData: true }),
      currentTarget: bodyTarget,
      preventDefault: () => {},
    });
    assert.equal(bodyTarget.dataset.t3ThreadDrop, "into");
    emptyBody.props.onDrop({
      dataTransfer: harness.makeDataTransfer(),
      currentTarget: bodyTarget,
      preventDefault: () => {},
    });
    assert.equal(getSidebarState().customGroups.assignments["e1:p-1"], group.id);

    // partitionSidebarThreads places both Working and Pinned threads into the custom group
    // while keeping Inbox at top and Pending in Pending.
    const partitioned = partitionSidebarThreads({
      pinned: [pinnedThread, inboxThread],
      active: [pendingThread],
      working: [workingThread],
      pendingKeys: new Set(["e1:pend-1"]),
      customGroups: getSidebarState().customGroups,
      threadOrder: getSidebarState().threadOrder,
    });
    assert.equal(partitioned.inboxKey, "e1:inbox-1");
    assert.deepEqual(partitioned.pinned, []);
    assert.deepEqual(partitioned.working, []);
    assert.deepEqual(
      partitioned.customGroupThreads.get(group.id).map((e) => e.key),
      ["e1:w-1", "e1:p-1"],
    );
  });
});

test("dragging a thread out of a custom group onto any built-in section unassigns it and invokes native actions", () => {
  withMemoryStorage(() => {
    const jsx = (type, props, key) => ({ type, props, key });
    const group = createCustomGroup("Triage");
    assignThreadToCustomGroup("e1:t-1", group.id);
    assignThreadToCustomGroup("e1:t-2", group.id);
    assignThreadToCustomGroup("e1:t-3", group.id);

    const nativeCalls = [];
    setNativeThreadDropHandler((threadKey, targetSection, sourceSection) => {
      nativeCalls.push({ threadKey, targetSection, sourceSection });
    });

    try {
      const harness = makeDragHarness();

      // Drop onto Settled header -> unassigns from custom group + invokes native settle.
      const row1 = customGroupThreadRow(jsx, "e1:t-1", "child", group.id);
      row1.props.children.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
      const settledHeader = sectionDragWrap(jsx, "settled", "Settled");
      const settledTarget = harness.makeTarget();
      settledHeader.props.onDragOver({
        dataTransfer: harness.makeDataTransfer({ restrictGetData: true }),
        currentTarget: settledTarget,
        preventDefault: () => {},
      });
      assert.equal(settledTarget.dataset.t3ThreadDrop, "into");
      settledHeader.props.onDrop({
        dataTransfer: harness.makeDataTransfer(),
        currentTarget: settledTarget,
        preventDefault: () => {},
      });
      assert.equal(getSidebarState().customGroups.assignments["e1:t-1"], undefined);
      assert.deepEqual(nativeCalls.at(-1), {
        threadKey: "e1:t-1",
        targetSection: "settled",
        sourceSection: customSectionId(group.id),
      });

      // Drop onto Pinned header -> unassigns + invokes native pin.
      harness.data.clear();
      const row2 = customGroupThreadRow(jsx, "e1:t-2", "child", group.id);
      row2.props.children.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
      const pinnedHeader = sectionDragWrap(jsx, "pinned", "Pinned");
      const pinnedTarget = harness.makeTarget();
      pinnedHeader.props.onDrop({
        dataTransfer: harness.makeDataTransfer(),
        currentTarget: pinnedTarget,
        preventDefault: () => {},
      });
      assert.equal(getSidebarState().customGroups.assignments["e1:t-2"], undefined);
      assert.deepEqual(nativeCalls.at(-1), {
        threadKey: "e1:t-2",
        targetSection: "pinned",
        sourceSection: customSectionId(group.id),
      });

      // Drop onto Working header -> unassigns cleanly.
      harness.data.clear();
      const row3 = customGroupThreadRow(jsx, "e1:t-3", "child", group.id);
      row3.props.children.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
      const workingHeader = sectionDragWrap(jsx, "working", "Working");
      workingHeader.props.onDrop({
        dataTransfer: harness.makeDataTransfer(),
        currentTarget: harness.makeTarget(),
        preventDefault: () => {},
      });
      assert.equal(getSidebarState().customGroups.assignments["e1:t-3"], undefined);
      assert.deepEqual(nativeCalls.at(-1), {
        threadKey: "e1:t-3",
        targetSection: "working",
        sourceSection: customSectionId(group.id),
      });
    } finally {
      setNativeThreadDropHandler(null);
    }
  });
});

test("intra-group drag-to-sort shows before/after indicators, persists in localStorage, and cleans up on group delete", () => {
  withMemoryStorage((store) => {
    const jsx = (type, props, key) => ({ type, props, key });
    const fakeReact = {
      createElement: (type, props, ...children) => ({
        type,
        key: props?.key,
        props: { ...props, children: children.length === 1 ? children[0] : children },
      }),
      cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
    };

    const group = createCustomGroup("Sprint");
    const customSecId = customSectionId(group.id);
    assignThreadToCustomGroup("e1:c1", group.id);
    assignThreadToCustomGroup("e1:c2", group.id);
    assignThreadToCustomGroup("e1:c3", group.id);

    const rowKeys = ["e1:c1", "e1:c2", "e1:c3"];
    const c1 = customGroupThreadRow(jsx, "e1:c1", "c1", group.id, { sectionRowKeys: rowKeys });
    const c3 = customGroupThreadRow(jsx, "e1:c3", "c3", group.id, { sectionRowKeys: rowKeys });

    const harness = makeDragHarness();
    // Drag c3 above c1 (clientY above midpoint of [100, 140]).
    c3.props.children.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
    const c1Target = harness.makeTarget({ top: 100, height: 40 });
    c1.props.onDragOver({
      dataTransfer: harness.makeDataTransfer({ restrictGetData: true }),
      currentTarget: c1Target,
      clientY: 110,
      preventDefault: () => {},
    });
    assert.equal(c1Target.dataset.t3ThreadDrop, "before");

    // Hover below midpoint -> switches to "after".
    c1.props.onDragOver({
      dataTransfer: harness.makeDataTransfer({ restrictGetData: true }),
      currentTarget: c1Target,
      clientY: 130,
      preventDefault: () => {},
    });
    assert.equal(c1Target.dataset.t3ThreadDrop, "after");

    // Drop above midpoint -> c3 moves before c1.
    c1.props.onDrop({
      dataTransfer: harness.makeDataTransfer(),
      currentTarget: c1Target,
      clientY: 110,
      preventDefault: () => {},
    });
    assert.deepEqual(getThreadOrderForSection(customSecId), ["e1:c3", "e1:c1", "e1:c2"]);
    assert.deepEqual(JSON.parse(store.get(threadOrderKey))[customSecId], ["e1:c3", "e1:c1", "e1:c2"]);

    // Also reorder inside native Pinned section via orderSidebarSections-wrapped rows.
    const pinnedOrdered = orderSidebarSections(
      fakeReact,
      [
        { key: "trial-pinned-header", props: { className: "base" } },
        { key: "e1:p1", props: { sortableId: "e1:p1", thread: { environmentId: "e1", id: "p1", title: "P1", updatedAt: 3000 } } },
        { key: "e1:p2", props: { sortableId: "e1:p2", thread: { environmentId: "e1", id: "p2", title: "P2", updatedAt: 2000 } } },
        { key: "e1:p3", props: { sortableId: "e1:p3", thread: { environmentId: "e1", id: "p3", title: "P3", updatedAt: 1000 } } },
      ],
      getSidebarState().order,
      getSidebarState().pinnedGroups,
      getSidebarState().customGroups.groups,
    );
    const p1Row = pinnedOrdered.find((el) => el.key === "e1:p1");
    const p3Row = pinnedOrdered.find((el) => el.key === "e1:p3");
    harness.data.clear();
    p1Row.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
    p3Row.props.onDrop({
      dataTransfer: harness.makeDataTransfer(),
      currentTarget: harness.makeTarget({ top: 200, height: 40 }),
      clientY: 230, // below midpoint -> after p3
      preventDefault: () => {},
    });
    assert.deepEqual(getThreadOrderForSection("pinned"), ["e1:p2", "e1:p3", "e1:p1"]);

    // Reload from localStorage and verify partitionSidebarThreads respects saved orders.
    reloadSidebarState();
    const state = getSidebarState();
    assert.deepEqual(getThreadOrderForSection(customSecId), ["e1:c3", "e1:c1", "e1:c2"]);
    assert.deepEqual(getThreadOrderForSection("pinned"), ["e1:p2", "e1:p3", "e1:p1"]);

    const partitioned = partitionSidebarThreads({
      pinned: [
        { environmentId: "e1", id: "p1", title: "P1", updatedAt: 3000 },
        { environmentId: "e1", id: "p2", title: "P2", updatedAt: 2000 },
        { environmentId: "e1", id: "p3", title: "P3", updatedAt: 1000 },
      ],
      active: [
        { environmentId: "e1", id: "c1", title: "C1", updatedAt: 3000 },
        { environmentId: "e1", id: "c2", title: "C2", updatedAt: 2000 },
        { environmentId: "e1", id: "c3", title: "C3", updatedAt: 1000 },
      ],
      customGroups: state.customGroups,
      threadOrder: state.threadOrder,
    });
    assert.deepEqual(partitioned.pinned.map((t) => t.id), ["p2", "p3", "p1"]);
    assert.deepEqual(partitioned.customGroupThreads.get(group.id).map((e) => e.thread.id), ["c3", "c1", "c2"]);

    // Deleting the custom group cleans up its threadOrder entry while preserving Pinned order.
    assert.equal(deleteCustomGroup(group.id), true);
    assert.deepEqual(getThreadOrderForSection(customSecId), []);
    assert.equal(JSON.parse(store.get(threadOrderKey))[customSecId], undefined);
    assert.deepEqual(JSON.parse(store.get(threadOrderKey)).pinned, ["e1:p2", "e1:p3", "e1:p1"]);
  });
});

test("section header drag and thread drag stay isolated via distinct MIME types and in-memory state", () => {
  withMemoryStorage(() => {
    const jsx = (type, props, key) => ({ type, props, key });
    const group = createCustomGroup("Alpha");
    const customSecId = customSectionId(group.id);
    assignThreadToCustomGroup("e1:t1", group.id);
    assignThreadToCustomGroup("e1:t2", group.id);

    const harness = makeDragHarness();

    // Start a SECTION drag (working header) and hover/drop over a thread row -> ignored.
    const workingHeader = sectionDragWrap(jsx, "working", "Working");
    workingHeader.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
    assert.equal(harness.data.get(sectionDragType), "working");

    const row = customGroupThreadRow(jsx, "e1:t1", "t1", group.id, { sectionRowKeys: ["e1:t1", "e1:t2"] });
    const rowTarget = harness.makeTarget();
    let rowDragOverPrevented = false;
    row.props.onDragOver({
      dataTransfer: harness.makeDataTransfer({ restrictGetData: true }),
      currentTarget: rowTarget,
      clientY: 110,
      preventDefault: () => { rowDragOverPrevented = true; },
    });
    assert.equal(rowDragOverPrevented, false);
    assert.equal(rowTarget.dataset.t3ThreadDrop, undefined);
    row.props.onDrop({
      dataTransfer: harness.makeDataTransfer(),
      currentTarget: rowTarget,
      clientY: 110,
      preventDefault: () => {},
    });
    assert.deepEqual(getThreadOrderForSection(customSecId), []);
    workingHeader.props.onDragEnd();

    // Start a THREAD drag and hover over a section header -> sets t3ThreadDrop="into", NOT t3SectionDrop.
    harness.data.clear();
    const orderBefore = [...getSidebarState().order];
    row.props.children.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
    const customHeader = sectionDragWrap(jsx, customSecId, "Alpha");
    const hdrTarget = harness.makeTarget();
    customHeader.props.onDragOver({
      dataTransfer: harness.makeDataTransfer({ restrictGetData: true }),
      currentTarget: hdrTarget,
      clientY: 130,
      preventDefault: () => {},
    });
    assert.equal(hdrTarget.dataset.t3ThreadDrop, "into");
    assert.equal(hdrTarget.dataset.t3SectionDrop, undefined);
    assert.deepEqual(getSidebarState().order, orderBefore);
    row.props.children.props.onDragEnd();

    // Helpers export sanity check.
    assert.deepEqual(
      applyManualThreadOrder([{ key: "a" }, { key: "b" }, { key: "c" }], ["c", "a"]).map((x) => x.key),
      ["c", "a", "b"],
    );
    assert.equal(reorderThreadInSection("pinned", "e1:x", "e1:y", true, ["e1:x", "e1:y"]), true);
  });
});

test("assignThreadToCustomGroup prunes stale threadOrder from previous custom group", () => {
  withMemoryStorage(() => {
    const groupA = createCustomGroup("Alpha");
    const groupB = createCustomGroup("Beta");
    const secA = customSectionId(groupA.id);
    const secB = customSectionId(groupB.id);

    assignThreadToCustomGroup("e1:t1", groupA.id);
    assignThreadToCustomGroup("e1:t2", groupA.id);
    reorderThreadInSection(secA, "e1:t2", "e1:t1", false, ["e1:t1", "e1:t2"]);
    assert.deepEqual(getThreadOrderForSection(secA), ["e1:t2", "e1:t1"]);

    // Reassigning within the same group keeps its order intact.
    assignThreadToCustomGroup("e1:t2", groupA.id);
    assert.deepEqual(getThreadOrderForSection(secA), ["e1:t2", "e1:t1"]);

    // Moving t2 from group A to group B prunes t2 from custom:A's threadOrder.
    assignThreadToCustomGroup("e1:t2", groupB.id);
    assert.equal(getSidebarState().customGroups.assignments["e1:t2"], groupB.id);
    assert.deepEqual(getThreadOrderForSection(secA), ["e1:t1"]);
    assert.deepEqual(getThreadOrderForSection(secB), []);

    // Moving the last ordered thread out removes the empty custom:A entry completely.
    assignThreadToCustomGroup("e1:t1", groupB.id);
    assert.equal(getSidebarState().threadOrder[secA], undefined);
  });
});

test("native drop handler unpins a pinned thread dragged from a custom group onto working", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/build-assets.py"),
    "utf8",
  );
  // Extract the registered drop handler body from build-assets.py and execute it directly.
  const match = src.match(/\(0,Z\.useEffect\)\(\(\)=>\{[\s\S]*?return \(\)=>setNativeThreadDropHandler\(null\);\s*\}\);/);
  assert.ok(match, "setNativeThreadDropHandler must be registered inside an unconditional Z.useEffect");
  assert.match(match[0], /if\(!Zt\)\{setNativeThreadDropHandler\(null\);return;\}/);

  const handlerMatch = match[0].match(/setNativeThreadDropHandler\((\(threadKey,targetSec\)=>\{[\s\S]*?\})\);\s*return \(\)=>/);
  assert.ok(handlerMatch, "expected drop handler arrow function inside useEffect");

  const calls = [];
  const thread = {
    environmentId: "e1",
    id: "t-pinned-working",
    pinnedAt: 12345,
    settledOverride: "settled",
  };
  const fn = new Function(
    "trialThreadByKey",
    "Nd",
    "Xa",
    "Ja",
    "ia",
    "ma",
    "ga",
    "Ph",
    "er",
    `return (${handlerMatch[1]});`,
  );
  const dropHandler = fn(
    new Map([["e1:t-pinned-working", thread]]),
    (env, id) => ({ env, id }),
    (ref) => calls.push(["unpin", ref]),
    (ref) => calls.push(["pin", ref]),
    (ref) => calls.push(["settle", ref]),
    (ref) => calls.push(["unsettle", ref]),
    (ref) => calls.push(["wake", ref]),
    () => true,
    99999,
  );

  dropHandler("e1:t-pinned-working", "working");
  assert.deepEqual(calls, [
    ["unpin", { env: "e1", id: "t-pinned-working" }],
    ["unsettle", { env: "e1", id: "t-pinned-working" }],
    ["wake", { env: "e1", id: "t-pinned-working" }],
  ]);
});
