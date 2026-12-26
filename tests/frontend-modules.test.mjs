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
  CATEGORY_ICON_IDS,
  ICON_SHAPES,
} from "../src/group-icons.mjs";
import {
  BUILTIN_SECTION_ICONS,
  BUILTIN_SECTION_IDS,
  BUILTIN_SECTION_LABELS,
  CUSTOM_GROUP_ICONS,
  CustomGroupCreator,
  GROUP_ICON_CATEGORIES,
  ORCHESTRATORS_GROUP_ID,
  ORCHESTRATORS_SECTION_ID,
  appendCustomGroupContextMenu,
  autoSeedOrchestratorThreads,
  buildPendingDisplayGroups,
  createFooterSectionVisibilityButton,
  getHiddenWhenEmptyBuiltInSections,
  getVisibleCustomGroupEntries,
  hideWhenEmptyKey,
  isBuiltInSectionId,
  isForkThread,
  sectionVisibilityMenuItems,
  setHideSectionWhenEmpty,
  setKeepPendingInGroup,
  shouldHideSectionWhenEmpty,
  shouldKeepPendingInGroup,
  shouldShowNeedsInputIndicator,
  toggleHideSectionWhenEmpty,
  toggleKeepPendingInGroup,
  toggleSectionVisibilityMenu,
  searchGroupIcons,
  getSectionForThread,
  notifySidebarUserAction,
  resolveActiveHighlightKey,
  applyManualThreadOrder,
  applyOrchestratorDisplayTitle,
  assignThreadToCustomGroup,
  assignThreadsToCustomGroup,
  bulkThreadDragType,
  clearThreadSelection,
  closeIconPickerForCustomGroup,
  closeRenameCustomGroup,
  closeSectionMenu,
  compactCardLayout,
  compactSectionsKey,
  createCustomGroup,
  createFooterNewGroupButton,
  customGroupEmptyRow,
  customGroupIconsKey,
  customGroupThreadRow,
  customGroupsKey,
  customHeaderKey,
  customSectionId,
  deleteCustomGroup,
  deselectThreadKey,
  enterMultiSelectMode,
  everythingRows,
  executeBulkContextMenuAction,
  exitMultiSelectMode,
  formatOrchestratorDisplayTitle,
  freezeSidebarPendingGroups,
  getCustomGroupForThread,
  getEffectiveSectionOrder,
  getGroupIconId,
  getPinnedThreadsForSection,
  getQualifyingSidebarSections,
  getSelectedThreadCount,
  getSelectedThreadKeys,
  getSidebarState,
  getThreadOrderForSection,
  handleMultiSelectKeyDown,
  hideOrchestratorSuffixKey,
  inboxTopRow,
  inboxTrayIcon,
  isGroupPinned,
  isInboxThread,
  isMultiSelectMode,
  isNestedChildShelf,
  isOrchestratorThread,
  isSectionCompact,
  isSidebarHoverFrozen,
  isSubagentThread,
  isThreadPinnedInGroup,
  isThreadSelected,
  legacyOrchestratorExpandedKey,
  moveSection,
  multiSelectToolbarRow,
  nestedChildCardLayout,
  openIconPickerForCustomGroup,
  openRenameCustomGroup,
  orchestratorCardLayout,
  orchestratorChildRow,
  orchestratorChildrenGroup,
  orchestratorGroupsKey,
  orchestratorParentRow,
  orderSidebarSections,
  pruneSelectedThreadKeys,
  buildProjectLookup,
  createOrchestratorProjectMatcher,
  extractWorkspaceBasename,
  getNormalizedProjectIdentity,
  getNormalizedProjectKeys,
  matchOrchestratorByProject,
  normaliseProjectName,
  partitionSidebarThreads,
  performBulkThreadDropIntoSection,
  pinThreadInGroup,
  pinThreadsInGroups,
  pinnedGroupsKey,
  pinnedSection,
  pinnedThreadsKey,
  reloadSidebarState,
  renameCustomGroup,
  renderOrchestratorTree,
  shouldSuppressSubagentPending,
  reorderThreadInSection,
  resolveThreadSectionByOrder,
  revealStuckHeader,
  sectionDragType,
  sectionDragWrap,
  sectionHeaderLabel,
  sectionIconSvg,
  sectionIds,
  sectionMenuPopoverStyle,
  selectThreadKey,
  setCustomGroupIcon,
  setNativeThreadDropHandler,
  setSectionCompact,
  setSidebarHoverFrozen,
  setHideOrchestratorSuffix,
  shouldHideOrchestratorSuffix,
  sortThreadsOrchestratorFirst,
  subagentToggleRow,
  threadSelectionCheckbox,
  toggleThreadSelected,
  unassignThreadsFromCustomGroup,
  unpinThreadsInGroups,
  subagentsExpandedKey,
  threadDragType,
  threadDragWrap,
  threadOrderKey,
  toggleCustomGroupExpanded,
  toggleGroupPin,
  toggleOrchestratorGroup,
  toggleSection,
  toggleSectionCompact,
  toggleSubagentsExpanded,
  toggleHideOrchestratorSuffix,
  toggleSectionMenu,
  toggleSectionSortMenu,
  toggleThreadPinInGroup,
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
    ["EH", "e:a2", "working-header", "e:w1"],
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
    [],
  );
  // No group is pinned by default: all headers get flow-sticky beneath 0 pinned headers.
  assert.equal(ordered[0].key, "trial-pending-header");
  assert.doesNotMatch(ordered[0].props.className, /\bmx-0\.5\b/);
  assert.doesNotMatch(ordered[0].props.className, /\bmt-auto\b/);
  assert.match(ordered[0].props.className, /\bt3-section-header\b/);
  assert.match(ordered[0].props.className, /\bt3-section-flow-sticky\b/);
  assert.doesNotMatch(ordered[0].props.className, /\bt3-section-pinned\b/);
  assert.doesNotMatch(ordered[0].props.className, /t3-sticky-bottom/);
  assert.equal(ordered[0].props.style["--t3-pinned-header-count"], 0);
  assert.equal(ordered[0].props.style["--t3-sticky-top-index"], undefined);

  assert.equal(ordered[2].key, "everything-else-header");
  assert.match(ordered[2].props.className, /\bt3-section-header\b/);
  assert.match(ordered[2].props.className, /\bt3-section-flow-sticky\b/);
  assert.doesNotMatch(ordered[2].props.className, /\bmt-auto\b/);
  assert.doesNotMatch(ordered[2].props.className, /\bt3-section-pinned\b/);
  assert.equal(ordered[2].props.style["--t3-pinned-header-count"], 0);

  // The section immediately following "everything" must not get mt-auto or pinned classes.
  assert.equal(ordered[4].key, "working-shelf-header");
  assert.match(ordered[4].props.className, /\bt3-section-header\b/);
  assert.match(ordered[4].props.className, /\bt3-section-flow-sticky\b/);
  assert.doesNotMatch(ordered[4].props.className, /\bmt-auto\b/);
  assert.doesNotMatch(ordered[4].props.className, /\bt3-section-pinned\b/);
  assert.equal(ordered[4].props.style["--t3-pinned-header-count"], 0);
  assert.ok(sectionIds.includes("pending"));
  assert.equal(sectionIds.includes("pinned"), false);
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
    // Unified model: pending CAN be pinned and moved; legacy "pinned" section is removed.
    assert.equal(toggleGroupPin("pending"), true);
    assert.equal(toggleGroupPin("pinned"), false);

    assert.equal(toggleGroupPin("working"), true);
    assert.equal(toggleGroupPin("snoozed"), true);
    assert.equal(isGroupPinned("pending"), true);
    assert.equal(isGroupPinned("working"), true);
    assert.deepEqual(JSON.parse(store.get(pinnedGroupsKey)), ["pending", "working", "snoozed"]);

    // Reload from localStorage and verify effective section ordering.
    reloadSidebarState();
    const state = getSidebarState();
    const effective = getEffectiveSectionOrder(state.order, state.pinnedGroups, state.customGroups.groups);
    assert.deepEqual(effective.slice(0, 3), ["pending", "working", "snoozed"]);

    // Reorder within pinned partition works (including moving pending).
    moveSection("snoozed", "pending", false);
    const afterPinnedMove = getEffectiveSectionOrder(
      getSidebarState().order,
      getSidebarState().pinnedGroups,
      getSidebarState().customGroups.groups,
    );
    assert.deepEqual(afterPinnedMove.slice(0, 3), ["snoozed", "pending", "working"]);

    // Cross-partition move (unpinned into pinned) is ignored.
    const orderBefore = [...getSidebarState().order];
    moveSection("everything", "working", false);
    assert.deepEqual(getSidebarState().order, orderBefore);

    // Sticky custom properties scale cleanly beyond hardcoded caps (9+ pinned headers)
    // and non-pinned headers stick beneath the pinned stack.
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
    assert.equal(ordered.length, 12);
    // 9 pinned groups (snoozed, pending, working, 6 custom) + 3 unpinned (orchestrators, everything, settled).
    assert.equal(ordered[0].key, "snoozed-shelf-header");
    assert.equal(ordered[1].key, "trial-pending-header");
    assert.equal(ordered[2].key, "working-shelf-header");

    for (let i = 0; i < 9; i++) {
      assert.match(ordered[i].props.className, /\bt3-section-sticky\b/);
      assert.match(ordered[i].props.className, /\bt3-section-pinned\b/);
      assert.match(ordered[i].props.className, new RegExp(`\\bt3-sticky-top-${i}\\b`));
      assert.doesNotMatch(ordered[i].props.className, /t3-sticky-bottom/);
      assert.doesNotMatch(ordered[i].props.className, /\bmt-auto\b/);
      assert.equal(ordered[i].props.style["--t3-sticky-top-index"], i);
      assert.equal(ordered[i].props.style["--t3-pinned-header-count"], 9);
      assert.equal(ordered[i].props["data-t3-section-pinned"], "true");
    }

    // Unpinned groups (9..11) use flow-sticky directly beneath the 9 pinned headers.
    for (let i = 9; i < 12; i++) {
      assert.match(ordered[i].props.className, /\bt3-section-header\b/);
      assert.match(ordered[i].props.className, /\bt3-section-flow-sticky\b/);
      assert.doesNotMatch(ordered[i].props.className, /\bt3-section-pinned\b/);
      assert.doesNotMatch(ordered[i].props.className, /t3-sticky-top-/);
      assert.doesNotMatch(ordered[i].props.className, /t3-sticky-bottom/);
      assert.doesNotMatch(ordered[i].props.className, /\bmt-auto\b/);
      assert.equal(ordered[i].props.style["--t3-pinned-header-count"], 9);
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
    assert.equal(getSidebarState().customGroups.groups.find((g) => g.id === created.id).expanded, false);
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
    assert.equal(saved.groups.find((g) => g.id === created.id).name, "Incident Room");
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

    // Right-click context menu prepends "Pin in group" (replacing native "Pin") and appends "Move to group" + "Remove from <group name>" + "Select".
    const baseMenu = [{ id: "pin", label: "Pin" }, { id: "rename", label: "Rename" }];
    const withRemove = appendCustomGroupContextMenu(baseMenu, "e1:t-42", { sectionId: customSectionId(created.id) });
    assert.deepEqual(withRemove.map((i) => i.id), ["trial:pin-in-group", "rename", "trial:move-to-group", "trial:unassign-custom-group", "trial:select"]);
    assert.equal(withRemove[0].label, "Pin in group");
    assert.deepEqual(withRemove[3], {
      id: "trial:unassign-custom-group",
      label: "Remove from Incident Room",
    });
    const unassignedMenu = appendCustomGroupContextMenu(baseMenu, "e1:unassigned", { sectionId: "everything" });
    assert.deepEqual(unassignedMenu.map((i) => i.id), ["trial:pin-in-group", "rename", "trial:move-to-group", "trial:select"]);
    assert.equal(getCustomGroupForThread("e1:t-42")?.name, "Incident Room");

    // Unassigning via context menu action removes override back to default.
    assert.equal(unassignThreadFromCustomGroup("e1:t-42"), true);
    assert.equal(getSidebarState().customGroups.assignments["e1:t-42"], undefined);

    // Deleting custom group removes group, remaining assignments, and pin state.
    toggleGroupPin(customSectionId(created.id));
    assert.equal(deleteCustomGroup(created.id), true);
    assert.equal(getSidebarState().customGroups.groups.some((g) => g.id === created.id), false);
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

  // Default Pinned section is removed: previously upstream-pinned threads fold into their
  // normal groups (orchestrators / active / custom), while Pending stays excluded.
  assert.deepEqual(result.pinned, []);
  // Custom group has orchestrator first, then date descending (including assigned pinned thread), excluding pending.
  assert.deepEqual(
    result.customGroupThreads.get("g1").map((e) => e.thread.id),
    ["t-cust-orch", "t-pin-new", "t-cust-new", "t-cust-old"],
  );
  // Orchestrator hierarchy indexes both projOrch and folded pinnedOrch (Beta Orchestrator)
  // in orchestratorGroupsByKey, nesting same-project & lineage children in date desc order.
  const projOrchGrp = result.orchestratorGroupsByKey.get("e1:t-orch-1");
  const pinOrchGrp = result.orchestratorGroupsByKey.get("e1:t-pin-orch");
  assert.ok(projOrchGrp && pinOrchGrp);
  assert.deepEqual(
    projOrchGrp.children.map((c) => c.thread.id),
    ["t-child-new", "t-child-lin", "t-child-old"],
  );
  // Remaining active holds ungrouped threads (orchestrators sorted first, then date desc).
  assert.deepEqual(
    result.active.map((t) => t.id),
    ["t-orch-1", "t-pin-orch", "t-free-new", "t-free-old"],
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

    const defaultOrch = defaultPartitioned.orchestratorGroupsByKey.get(orchKey);
    assert.ok(defaultOrch);
    assert.equal(defaultOrch.expanded, false);
    assert.equal(defaultOrch.children.length, 2);
    // Active chat stays visible even when the orchestrator is collapsed by default.
    assert.deepEqual(
      defaultOrch.visibleChildren.map((c) => c.key),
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
    id: "thread:delegated-task:sub-cross",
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
    lineage: { parentThreadId: "orch-other", kind: "subagent" },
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
    id: "thread:delegated-task:sub-offline",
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
    routeKey: "eu3:thread:delegated-task:sub-cross",
  });

  const group = collapsed.orchestratorGroupsByKey.get("hq0:orch-1");
  assert.ok(group);
  assert.equal(group.expanded, false);
  // Active unsettled direct subagents + project child sorted by date desc;
  // archived, settled, pending, and disconnected subagents excluded; grandchild nests under sub-same.
  assert.deepEqual(
    group.children.map((c) => ({ key: c.key, isSubagent: Boolean(c.isSubagent) })),
    [
      { key: "hq0:sub-same", isSubagent: true },
      { key: "eu3:thread:delegated-task:sub-cross", isSubagent: true },
      { key: "hq0:proj-child-1", isSubagent: false },
    ],
  );
  // Grandchild nests recursively under its direct parent sub-same.
  assert.deepEqual(group.children[0].children.map((c) => c.key), ["hq0:sub-grandchild"]);
  // Only the active route subagent is revealed while collapsed.
  assert.deepEqual(
    group.visibleChildren.map((c) => c.key),
    ["eu3:thread:delegated-task:sub-cross"],
  );

  // When explicitly expanded, permanent/project children are immediately visible while
  // worker subthreads stay behind "Show more" until subagentsExpanded is toggled.
  const expanded = partitionSidebarThreads({
    active: [orch, projectChild],
    allThreads,
    connectedEnvironmentIds: ["hq0", "eu3"],
    pendingKeys: new Set(["hq0:sub-pending"]),
    orchestratorExpanded: { "hq0:orch-1": true },
    subagentsExpanded: {},
    routeKey: null,
  });
  const expandedGrp = expanded.orchestratorGroupsByKey.get("hq0:orch-1");
  assert.equal(expandedGrp.expanded, true);
  assert.deepEqual(
    expandedGrp.visibleChildren.map((c) => c.key),
    ["hq0:proj-child-1"],
  );
  assert.equal(expandedGrp.hasSubagentToggle, true);
  assert.equal(expandedGrp.hiddenSubagentCount, 2);

  // When "Show more" is toggled (subagentsExpanded), worker subthreads become visible too.
  const expandedWithWorkers = partitionSidebarThreads({
    active: [orch, projectChild],
    allThreads,
    connectedEnvironmentIds: ["hq0", "eu3"],
    pendingKeys: new Set(["hq0:sub-pending"]),
    orchestratorExpanded: { "hq0:orch-1": true },
    subagentsExpanded: { "hq0:orch-1": true },
    routeKey: null,
  });
  const expandedWithWorkersGrp = expandedWithWorkers.orchestratorGroupsByKey.get("hq0:orch-1");
  assert.deepEqual(
    expandedWithWorkersGrp.visibleChildren.map((c) => c.key),
    ["hq0:proj-child-1", "hq0:sub-same", "eu3:thread:delegated-task:sub-cross"],
  );
  assert.equal(expandedWithWorkersGrp.subagentsExpanded, true);
  assert.equal(expandedWithWorkersGrp.hasSubagentToggle, true);

  // Subagent child row keeps data-t3-subagent attribute and tree indentation, with NO "sub" badge.
  const jsx = (type, props, key) => ({ type, props, key });
  const subRow = orchestratorChildRow(jsx, "hq0:orch-1", "hq0:sub-same", "native-row", { isSubagent: true });
  assert.equal(subRow.props["data-t3-subagent"], "true");
  assert.match(subRow.props.className, /t3-orchestrator-subagent/);
  assert.equal(subRow.props.children.props.children, "native-row");
  assert.doesNotMatch(JSON.stringify(subRow), /t3-subagent-badge|"children":"sub"/);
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

  const multiHopOrch = result.orchestratorGroupsByKey.get("scoped::e1::orch-1");
  assert.ok(multiHopOrch);
  assert.equal(multiHopOrch.key, "scoped::e1::orch-1");
  // Multi-hop lineage now nests grandchild recursively under child-1!
  assert.deepEqual(
    multiHopOrch.children.map((c) => c.key),
    ["scoped::e1::child-1"],
  );
  assert.deepEqual(
    multiHopOrch.children[0].children.map((c) => c.key),
    ["scoped::e1::grandchild-1"],
  );
  assert.deepEqual(
    result.active.map((t) => t.id),
    ["orch-1", "solo-1"],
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
      { props: { children: ["ThomasMcFarlane/t3-infinity", "Thread A"] } },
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
            worktreePath: "/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/task/t3-infinity",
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

  const orchGrp = result.orchestratorGroupsByKey.get("hq0:orch-1");
  assert.ok(orchGrp);
  assert.deepEqual(
    orchGrp.children.map((c) => ({ key: c.key, isSubagent: Boolean(c.isSubagent) })),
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

  // Default Pinned section is removed: pinnedOrch folds into active and nests its children.
  assert.deepEqual(result.pinned, []);
  assert.deepEqual(result.active.map((t) => t.id), ["o-pin"]);

  // All 3 orchestrators are indexed in orchestratorGroupsByKey with their children.
  const pinGrp = result.orchestratorGroupsByKey.get("e1:o-pin");
  assert.ok(pinGrp);
  assert.deepEqual(pinGrp.children.map((c) => c.thread.id), ["c-mo-pin", "s-mo-1", "c-mo-1"]);
  // Worker subagent s-mo-1 is hidden behind Show more by default until subagentsExpanded is toggled.
  assert.deepEqual(pinGrp.visibleChildren.map((c) => c.thread.id), ["c-mo-pin", "c-mo-1"]);
  assert.equal(pinGrp.hasSubagentToggle, true);

  const custGrp = result.orchestratorGroupsByKey.get("e1:o-cust");
  assert.ok(custGrp);
  assert.deepEqual(custGrp.children.map((c) => c.thread.id), ["c-cl-1"]);

  const pendGrp = result.orchestratorGroupsByKey.get("e1:o-pend");
  assert.ok(pendGrp);
  assert.deepEqual(pendGrp.children.map((c) => c.thread.id), ["c-au-1"]);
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
    for (const id of ["pending", "everything", "active", "working", "snoozed", "settled"]) {
      assert.equal(isSectionCompact(id), false, `expected ${id} to default to non-compact`);
    }
    assert.strictEqual(compactCardLayout, orchestratorCardLayout);

    // Toggling orchestrators off persists false under custom:orchestrators and survives reload.
    assert.equal(toggleSectionCompact("orchestrators"), false);
    assert.equal(isSectionCompact("orchestrators"), false);
    assert.equal(JSON.parse(store.get(compactSectionsKey))["custom:orchestrators"], false);

    // Toggling built-in sections on persists and normalises "active" -> "everything".
    assert.equal(toggleSectionCompact("pending"), true);
    assert.equal(toggleSectionCompact("active"), true);
    assert.equal(isSectionCompact("everything"), true);
    assert.equal(isSectionCompact("active"), true);
    assert.equal(setSectionCompact("working", true), true);
    assert.equal(toggleSectionCompact("snoozed"), true);
    assert.equal(toggleSectionCompact("settled"), true);

    reloadSidebarState();
    assert.equal(isSectionCompact("orchestrators"), false);
    assert.equal(isSectionCompact("pending"), true);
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
    // children[2] is the icon picker field; children[3] is the Compact mode label.
    const iconField = form.props.children[2];
    assert.equal(iconField.props.className, "t3-icon-picker-section");
    const compactLabel = form.props.children[3];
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

    // Select a custom icon ("rocket"), fill group name, and check Compact mode, then submit.
    const findNode = (node, pred) => {
      if (!node || typeof node !== "object") return null;
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findNode(item, pred);
          if (hit) return hit;
        }
        return null;
      }
      if (pred(node)) return node;
      return findNode(node.props?.children, pred);
    };
    const rocketBtn = findNode(iconField, (n) => n.props?.["data-t3-icon-option"] === "rocket");
    assert.ok(rocketBtn, "expected rocket icon choice in picker");
    rocketBtn.props.onClick();
    nameInput.props.onChange({ target: { value: "Release Train" } });
    checkbox.props.onChange({ target: { checked: true } });
    tree = render();
    form = tree.props.children.props.children.props.children;
    assert.equal(form.props.children[3].props.children[0].props.checked, true);

    form.props.onSubmit({ preventDefault: () => {} });

    const created = getSidebarState().customGroups.groups.find((g) => g.name === "Release Train");
    assert.ok(created, "expected custom group to be created");
    const secId = customSectionId(created.id);
    assert.equal(isSectionCompact(secId), true);
    assert.equal(getGroupIconId(secId), "rocket");
    assert.equal(JSON.parse(store.get(compactSectionsKey))[secId], true);
    assert.equal(JSON.parse(store.get(customGroupIconsKey))[created.id], "rocket");
    // Modal state resets after submit.
    assert.equal(states[0], false);
    assert.equal(states[1], "");
    assert.equal(states[2], false);
    assert.equal(states[3], "folder");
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
      const [inputLevelBtn, sortBtn, menuBtn] = actions.props.children;
      assert.equal(inputLevelBtn.type, "button");
      assert.equal(inputLevelBtn.props["data-t3-section-input-level-btn"], id);
      assert.equal(inputLevelBtn.props["aria-pressed"], false);
      assert.match(inputLevelBtn.props.className, /\bt3-section-input-level-btn\b/);
      assert.equal(sortBtn.type, "button");
      assert.equal(sortBtn.props["data-t3-section-sort"], id);
      assert.equal(sortBtn.props["aria-haspopup"], "menu");
      assert.equal(sortBtn.props["aria-expanded"], false);
      assert.match(sortBtn.props.className, /\bt3-section-sort-btn\b/);
      // Icon matches upstream Lucide list-filter icon next to search.
      assert.equal(sortBtn.props.children.type, "svg");
      assert.deepEqual(
        sortBtn.props.children.props.children.map((p) => p.props.d),
        ["M2 5h20", "M6 12h12", "M9 19h6"],
      );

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

    // Popover style clamps cleanly on 360px mobile viewport without horizontal overflow (options and sort).
    const mobileStyle = sectionMenuPopoverStyle(
      { top: 40, right: 358, bottom: 72, left: 336 },
      { width: 360, height: 640 },
    );
    const mobileLeft = parseInt(mobileStyle.left, 10);
    assert.ok(mobileLeft >= 8 && mobileLeft + 204 <= 352, `unexpected mobile left ${mobileLeft}`);

    const mobileSortStyle = sectionMenuPopoverStyle(
      { top: 40, right: 334, bottom: 72, left: 312 },
      { width: 360, height: 640 },
      "sort",
    );
    const mobileSortLeft = parseInt(mobileSortStyle.left, 10);
    assert.ok(mobileSortLeft >= 8 && mobileSortLeft + 168 <= 352, `unexpected mobile sort left ${mobileSortLeft}`);

    // Verify sort button click handler opens sort popover, sets aria-expanded, and re-click closes it.
    const wrap = sectionDragWrap(jsx, "everything", "hdr");
    const [, sortBtn] = wrap.props.children[1].props.children;
    let sortStopped = false;
    let sortBlurred = false;
    sortBtn.props.onClick({
      stopPropagation: () => { sortStopped = true; },
      currentTarget: {
        blur: () => { sortBlurred = true; },
        getBoundingClientRect: () => ({ top: 40, right: 216, bottom: 72, left: 194 }),
      },
    });
    assert.equal(sortStopped, true);
    assert.equal(sortBlurred, true);
    assert.equal(getSidebarState().openMenu?.id, "everything");
    assert.equal(getSidebarState().openMenu?.kind, "sort");
    const wrapOpen = sectionDragWrap(jsx, "everything", "hdr");
    const [, sortBtnOpen, menuBtnOpen] = wrapOpen.props.children[1].props.children;
    assert.equal(sortBtnOpen.props["aria-expanded"], true);
    assert.equal(menuBtnOpen.props["aria-expanded"], false);
    toggleSectionSortMenu("everything");
    assert.equal(getSidebarState().openMenu, null);

    // Verify CSS places .t3-section-sort-popover override after .t3-section-menu-popover at 168px.
    const cssSrc = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");
    const baseIdx = cssSrc.indexOf(".t3-section-menu-popover {");
    const sortIdx = cssSrc.indexOf(".t3-section-menu-popover.t3-section-sort-popover {");
    assert.ok(baseIdx >= 0 && sortIdx > baseIdx, "sort popover rule must come after base popover rule");
    assert.match(cssSrc, /\.t3-section-menu-popover\.t3-section-sort-popover\s*\{[^}]*width:\s*168px;/);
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

    // 1. Unified model: built-in section ("pending") has Pin + Compact + Hide 'Orchestrator' suffix + Hide when empty (no Keep pending / Rename / Delete).
    toggleSectionMenu("pending", { top: 20, right: 220, bottom: 52, left: 198 });
    let tree = render();
    let popover = tree.props.children;
    assert.equal(popover.props["data-t3-section-menu-popover"], "pending");
    let menuActions = popover.props.children.map((el) => el.props["data-t3-menu-action"]).filter(Boolean);
    assert.deepEqual(menuActions, ["pin", "compact", "hide-orchestrator-suffix", "input-display-level", "hide-when-empty"]);

    // 2. Standard "Orchestrators" group ("custom:orchestrators") has the full custom group menu (with Keep pending in group, no Hide when empty).
    toggleSectionMenu("orchestrators", { top: 80, right: 220, bottom: 112, left: 198 });
    tree = render();
    popover = tree.props.children;
    menuActions = popover.props.children.map((el) => el.props["data-t3-menu-action"]).filter(Boolean);
    assert.deepEqual(menuActions, ["pin", "compact", "hide-orchestrator-suffix", "input-display-level", "keep-pending-in-group", "change-icon", "rename", "delete"]);
    // Clicking Compact toggles orchestrators compact off and closes menu.
    const orchCompactItem = popover.props.children.find((el) => el.props["data-t3-menu-action"] === "compact");
    assert.equal(orchCompactItem.props["aria-checked"], true);
    orchCompactItem.props.onClick({ stopPropagation: () => {} });
    assert.equal(isSectionCompact("orchestrators"), false);
    assert.equal(getSidebarState().openMenu, null);

    // 3. Custom group menu has Pin + Compact + Hide 'Orchestrator' suffix + Keep pending in group + Change icon + Rename + Delete (Sort is in its own hover icon).
    toggleSectionMenu(customSec, { top: 120, right: 220, bottom: 152, left: 198 });
    tree = render();
    popover = tree.props.children;
    menuActions = popover.props.children.map((el) => el.props["data-t3-menu-action"]).filter(Boolean);
    assert.deepEqual(menuActions, ["pin", "compact", "hide-orchestrator-suffix", "input-display-level", "keep-pending-in-group", "change-icon", "rename", "delete"]);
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
    assert.equal(getSidebarState().customGroups.groups.find((g) => g.id === grp.id).name, "Bravo Ops");

    // Verify persistence across reload.
    assert.equal(JSON.parse(store.get(customGroupsKey)).groups.find((g) => g.id === grp.id).name, "Bravo Ops");
    reloadSidebarState();
    assert.equal(getSidebarState().customGroups.groups.find((g) => g.id === grp.id).name, "Bravo Ops");

    // Cleanup helpers work cleanly.
    openRenameCustomGroup(grp.id);
    closeRenameCustomGroup();
    assert.equal(getSidebarState().renamingGroupId, null);
    closeSectionMenu();
  });
});

test("expand/collapse works reliably on Pending, Pinned, and custom groups without revealStuckHeader intercepting un-scrolled clicks", () => {
  withMemoryStorage(() => {
    // Pending & Everything expand/collapse state toggles and persists across reload.
    assert.equal(getSidebarState().expanded.pending, true);
    assert.equal(getSidebarState().expanded.everything, true);
    toggleSection("pending");
    toggleSection("everything");
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.everything, false);
    reloadSidebarState();
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.everything, false);
    toggleSection("pending");
    toggleSection("everything");
    assert.equal(getSidebarState().expanded.pending, true);
    assert.equal(getSidebarState().expanded.everything, true);

    // Custom group expand/collapse toggles and persists.
    const grp = createCustomGroup("Focus");
    toggleSection(customSectionId(grp.id));
    assert.equal(getSidebarState().customGroups.groups.find((g) => g.id === grp.id).expanded, false);
    toggleSection(customSectionId(grp.id));
    assert.equal(getSidebarState().customGroups.groups.find((g) => g.id === grp.id).expanded, true);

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

    // Enable compact mode on "working", keep "everything" non-compact.
    setSectionCompact("working", true);
    setSectionCompact("everything", false);

    const header = (key) => ({ key, props: { className: "base" } });
    const nativeRow = (key, title) => ({
      key,
      props: { sortableId: key, thread: { title } },
    });

    const ordered = orderSidebarSections(
      fakeReact,
      [
        header("working-shelf-header"),
        nativeRow("e1:wrk-1", "Working Full Title"),
        header("everything-else-header"),
        nativeRow("e1:act-1", "Active Full Title"),
      ],
      ["working", "everything"],
      [],
      [],
      getSidebarState().compactSections,
    );

    assert.equal(ordered[0].props["data-t3-section-compact"], "true");
    assert.match(ordered[1].props.className, /\bt3-compact-row\b/);
    assert.equal(ordered[1].props["data-t3-compact"], "true");
    assert.equal(ordered[1].props.title, "Working Full Title");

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
        { key: "everything-else-header", props: { className: "base" } },
        { key: "e1:p-1", props: { sortableId: "e1:p-1", thread: pinnedThread } },
        { key: "working-shelf-header", props: { className: "base" } },
        { key: "e1:w-1", props: { sortableId: "e1:w-1", thread: workingThread } },
      ],
      getSidebarState().order,
      getSidebarState().pinnedGroups,
      getSidebarState().customGroups.groups,
    );

    const activeRow = ordered.find((el) => el.key === "e1:p-1");
    const workingRow = ordered.find((el) => el.key === "e1:w-1");
    assert.equal(activeRow.props.draggable, true);
    assert.equal(activeRow.props["data-t3-thread-section"], "everything");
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

    // Drag active thread onto custom group empty body.
    harness.data.clear();
    activeRow.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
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

      // Drop onto Everything header -> unassigns + invokes native everything handler.
      harness.data.clear();
      const row2 = customGroupThreadRow(jsx, "e1:t-2", "child", group.id);
      row2.props.children.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
      const everythingHeader = sectionDragWrap(jsx, "everything", "Everything else");
      const everythingTarget = harness.makeTarget();
      everythingHeader.props.onDrop({
        dataTransfer: harness.makeDataTransfer(),
        currentTarget: everythingTarget,
        preventDefault: () => {},
      });
      assert.equal(getSidebarState().customGroups.assignments["e1:t-2"], undefined);
      assert.deepEqual(nativeCalls.at(-1), {
        threadKey: "e1:t-2",
        targetSection: "everything",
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

    // Also reorder inside native Everything section via orderSidebarSections-wrapped rows.
    const everythingOrdered = orderSidebarSections(
      fakeReact,
      [
        { key: "everything-else-header", props: { className: "base" } },
        { key: "e1:p1", props: { sortableId: "e1:p1", thread: { environmentId: "e1", id: "p1", title: "P1", updatedAt: 3000 } } },
        { key: "e1:p2", props: { sortableId: "e1:p2", thread: { environmentId: "e1", id: "p2", title: "P2", updatedAt: 2000 } } },
        { key: "e1:p3", props: { sortableId: "e1:p3", thread: { environmentId: "e1", id: "p3", title: "P3", updatedAt: 1000 } } },
      ],
      getSidebarState().order,
      getSidebarState().pinnedGroups,
      getSidebarState().customGroups.groups,
    );
    const p1Row = everythingOrdered.find((el) => el.key === "e1:p1");
    const p3Row = everythingOrdered.find((el) => el.key === "e1:p3");
    harness.data.clear();
    p1Row.props.onDragStart({ dataTransfer: harness.makeDataTransfer() });
    p3Row.props.onDrop({
      dataTransfer: harness.makeDataTransfer(),
      currentTarget: harness.makeTarget({ top: 200, height: 40 }),
      clientY: 230, // below midpoint -> after p3
      preventDefault: () => {},
    });
    assert.deepEqual(getThreadOrderForSection("everything"), ["e1:p2", "e1:p3", "e1:p1"]);

    // Reload from localStorage and verify partitionSidebarThreads respects saved orders.
    reloadSidebarState();
    const state = getSidebarState();
    assert.deepEqual(getThreadOrderForSection(customSecId), ["e1:c3", "e1:c1", "e1:c2"]);
    assert.deepEqual(getThreadOrderForSection("everything"), ["e1:p2", "e1:p3", "e1:p1"]);

    const partitioned = partitionSidebarThreads({
      active: [
        { environmentId: "e1", id: "p1", title: "P1", updatedAt: 3000 },
        { environmentId: "e1", id: "p2", title: "P2", updatedAt: 2000 },
        { environmentId: "e1", id: "p3", title: "P3", updatedAt: 1000 },
        { environmentId: "e1", id: "c1", title: "C1", updatedAt: 3000 },
        { environmentId: "e1", id: "c2", title: "C2", updatedAt: 2000 },
        { environmentId: "e1", id: "c3", title: "C3", updatedAt: 1000 },
      ],
      customGroups: state.customGroups,
      threadOrder: state.threadOrder,
    });
    assert.deepEqual(partitioned.active.map((t) => t.id), ["p2", "p3", "p1"]);
    assert.deepEqual(partitioned.customGroupThreads.get(group.id).map((e) => e.thread.id), ["c3", "c1", "c2"]);

    // Deleting the custom group cleans up its threadOrder entry while preserving Everything order.
    assert.equal(deleteCustomGroup(group.id), true);
    assert.deepEqual(getThreadOrderForSection(customSecId), []);
    assert.equal(JSON.parse(store.get(threadOrderKey))[customSecId], undefined);
    assert.deepEqual(JSON.parse(store.get(threadOrderKey)).everything, ["e1:p2", "e1:p3", "e1:p1"]);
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
  const match = src.match(/\(0,Z\.useEffect\)\(\(\)=>\{[\s\S]*?return \(\)=>\{setNativeThreadDropHandler\(null\);setSidebarHoverFrozen\(false\);\};\s*\}\);/);
  assert.ok(match, "setNativeThreadDropHandler must be registered inside an unconditional Z.useEffect");
  assert.match(match[0], /if\(!Zt\)\{setNativeThreadDropHandler\(null\);setSidebarHoverFrozen\(false\);return;\}/);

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

test("mo-mwk1xe req 2: per-group Pin in group / Unpin in group, intra-pinned drag reorder, and pin indicator", () => {
  withMemoryStorage((store) => {
    const jsx = (type, props, key) => ({ type, props, key });
    const grp = createCustomGroup("Priority");
    const customSecId = customSectionId(grp.id);
    assignThreadToCustomGroup("e1:t1", grp.id);
    assignThreadToCustomGroup("e1:t2", grp.id);
    assignThreadToCustomGroup("e1:t3", grp.id);
    assignThreadToCustomGroup("e1:t4", grp.id);

    // Pin t3 then t1 inside Priority group; newest pin prepends to top -> [t1, t3].
    assert.equal(toggleThreadPinInGroup(customSecId, "e1:t3"), true);
    assert.equal(toggleThreadPinInGroup(customSecId, "e1:t1"), true);
    assert.equal(isThreadPinnedInGroup(customSecId, "e1:t3"), true);
    assert.equal(isThreadPinnedInGroup(customSecId, "e1:t1"), true);
    assert.equal(isThreadPinnedInGroup(customSecId, "e1:t2"), false);
    assert.deepEqual(getPinnedThreadsForSection(customSecId), ["e1:t1", "e1:t3"]);
    assert.deepEqual(JSON.parse(store.get(pinnedThreadsKey))[customSecId], ["e1:t1", "e1:t3"]);

    // Context menu shows "Unpin in group" for pinned thread and "Pin in group" for unpinned thread.
    const baseMenu = [{ id: "pin", label: "Pin" }, { id: "rename", label: "Rename" }];
    const pinnedMenu = appendCustomGroupContextMenu(baseMenu, "e1:t3", { sectionId: customSecId });
    assert.equal(pinnedMenu[0].id, "trial:unpin-in-group");
    assert.equal(pinnedMenu[0].label, "Unpin in group");
    const unpinnedMenu = appendCustomGroupContextMenu(baseMenu, "e1:t2", { sectionId: customSecId });
    assert.equal(unpinnedMenu[0].label, "Pin in group");

    // Partition places pinned threads [t1, t3] above unpinned [t2, t4].
    const mk = (id, updatedAt) => ({ environmentId: "e1", id, title: `Thread ${id}`, updatedAt, archivedAt: null });
    const part1 = partitionSidebarThreads({
      active: [mk("t1", 1000), mk("t2", 4000), mk("t3", 2000), mk("t4", 3000)],
      customGroups: getSidebarState().customGroups,
      threadOrder: getSidebarState().threadOrder,
      pinnedThreads: getSidebarState().pinnedThreads,
    });
    assert.deepEqual(
      part1.customGroupThreads.get(grp.id).map((e) => e.thread.id),
      ["t1", "t3", "t2", "t4"],
    );

    // Intra-pinned drag reorder swaps pinned threads [t3, t1] without affecting unpinned partition.
    assert.equal(
      reorderThreadInSection(customSecId, "e1:t3", "e1:t1", false, ["e1:t1", "e1:t3", "e1:t2", "e1:t4"]),
      true,
    );
    assert.deepEqual(getPinnedThreadsForSection(customSecId), ["e1:t3", "e1:t1"]);

    // Cross-boundary drag (unpinned t2 onto pinned t3) is blocked so partitions stay separate.
    assert.equal(
      reorderThreadInSection(customSecId, "e1:t2", "e1:t3", false, ["e1:t3", "e1:t1", "e1:t2", "e1:t4"]),
      false,
    );

    // Reload from localStorage and verify pinned order persists.
    reloadSidebarState();
    assert.deepEqual(getPinnedThreadsForSection(customSecId), ["e1:t3", "e1:t1"]);

    // Pinned row renders subtle .t3-thread-pin-indicator SVG.
    const pinnedRow = customGroupThreadRow(jsx, "e1:t1", "child", grp.id, { pinnedInGroup: true });
    assert.equal(pinnedRow.props["data-t3-thread-pinned"], "true");
    assert.match(pinnedRow.props.className, /\bt3-thread-pinned\b/);
    const rowChildren = pinnedRow.props.children.props.children;
    assert.ok(Array.isArray(rowChildren));
    assert.equal(rowChildren[0].props.className, "t3-custom-thread-main");
    assert.equal(rowChildren[1].props.className, "t3-thread-pin-indicator");

    // Unpinning removes from pinned list; deleting group cleans up pinnedThreads entry.
    assert.equal(toggleThreadPinInGroup(customSecId, "e1:t3"), false);
    assert.deepEqual(getPinnedThreadsForSection(customSecId), ["e1:t1"]);
    assert.equal(deleteCustomGroup(grp.id), true);
    assert.equal(JSON.parse(store.get(pinnedThreadsKey))[customSecId], undefined);
  });
});

test("mo-mwk1xe req 3: per-group Hide 'Orchestrator' suffix toggle defaults, persistence, and rendering", () => {
  withMemoryStorage((store) => {
    // Default ON for orchestrators, OFF for all other built-in and custom groups.
    assert.equal(shouldHideOrchestratorSuffix("orchestrators"), true);
    for (const id of ["pending", "everything", "working", "snoozed", "settled"]) {
      assert.equal(shouldHideOrchestratorSuffix(id), false, `expected ${id} default false`);
    }

    const grp = createCustomGroup("Ops");
    const customSecId = customSectionId(grp.id);
    assert.equal(shouldHideOrchestratorSuffix(customSecId), false);

    // Toggle ON for custom group and OFF for orchestrators, verify persistence.
    assert.equal(toggleHideOrchestratorSuffix(customSecId), true);
    assert.equal(toggleHideOrchestratorSuffix("orchestrators"), false);
    assert.equal(setHideOrchestratorSuffix("working", true), true);
    assert.deepEqual(JSON.parse(store.get(hideOrchestratorSuffixKey)), {
      [customSecId]: true,
      "custom:orchestrators": false,
      working: true,
    });

    reloadSidebarState();
    assert.equal(shouldHideOrchestratorSuffix(customSecId), true);
    assert.equal(shouldHideOrchestratorSuffix("orchestrators"), false);
    assert.equal(shouldHideOrchestratorSuffix("working"), true);

    // applyOrchestratorDisplayTitle strips suffix when enabled and preserves full title when disabled.
    const fakeReact = {
      cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
    };
    const thread = { environmentId: "e1", id: "o1", title: "Billing Orchestrator" };
    const row = { props: { thread, onStartRename: () => {} } };
    const hidden = applyOrchestratorDisplayTitle(fakeReact, row, thread, true);
    assert.equal(hidden.props.thread.title, "Billing");
    assert.equal(hidden.props.trialHideOrchestratorSuffix, true);
    const shown = applyOrchestratorDisplayTitle(fakeReact, row, thread, false);
    assert.equal(shown.props.thread.title, "Billing Orchestrator");
    assert.equal(Boolean(shown.props.trialHideOrchestratorSuffix), false);

    // Cleanup on custom group delete.
    deleteCustomGroup(grp.id);
    assert.equal(JSON.parse(store.get(hideOrchestratorSuffixKey))[customSecId], undefined);
  });
});

test("mo-mwk1xe req 4 & 5: grey line-art group icons, custom icon picker, and Inbox polish", () => {
  withMemoryStorage((store) => {
    const jsx = (type, props, key) => ({ type, props, key });

    // Every built-in section has a dedicated crisp grey line-art SVG icon.
    for (const id of sectionIds) {
      assert.ok(BUILTIN_SECTION_ICONS[id], `missing built-in icon for ${id}`);
      const icon = sectionIconSvg(jsx, id);
      assert.equal(icon.type, "svg");
      assert.equal(icon.props.fill, "none");
      assert.equal(icon.props.stroke, "currentColor");
      assert.equal(icon.props.strokeWidth, 1.75);
      assert.equal(icon.props.className, "t3-section-icon");

      const labeled = sectionHeaderLabel(jsx, id, "Label");
      assert.equal(labeled.props.className, "t3-section-label-inner");
      assert.equal(labeled.props.children[0].type, "svg");
    }

    // Massive searchable line-art icon pack (1,700+ Lucide + custom Minecraft icons) persists per group.
    assert.ok(CUSTOM_GROUP_ICONS.length > 1700, `expected >1700 icons, got ${CUSTOM_GROUP_ICONS.length}`);
    const grp = createCustomGroup("Deploy", { icon: "flame" });
    const grpSecId = customSectionId(grp.id);
    assert.equal(getGroupIconId(grpSecId), "flame");
    assert.equal(JSON.parse(store.get(customGroupIconsKey))[grp.id], "flame");
    assert.equal(setCustomGroupIcon(grp.id, "shield"), true);
    reloadSidebarState();
    assert.equal(getGroupIconId(grpSecId), "shield");

    // "Change icon" modal opens via openIconPickerForCustomGroup and closes cleanly.
    openIconPickerForCustomGroup(grp.id);
    assert.equal(getSidebarState().iconPickerGroupId, grp.id);
    closeIconPickerForCustomGroup();
    assert.equal(getSidebarState().iconPickerGroupId, null);

    // Deleting custom group cleans up its icon entry.
    deleteCustomGroup(grp.id);
    assert.equal(JSON.parse(store.get(customGroupIconsKey))[grp.id], undefined);

    // Req 5: Inbox dedicated tray SVG icon + no Pin/Unpin in context menu.
    const tray = inboxTrayIcon(jsx);
    assert.equal(tray.type, "svg");
    assert.equal(tray.props.className, "t3-inbox-icon");
    assert.equal(tray.props.stroke, "currentColor");
    assert.equal(tray.props.fill, "none");

    const inboxMenu = appendCustomGroupContextMenu(
      [{ id: "pin", label: "Pin" }, { id: "unpin", label: "Unpin" }, { id: "rename", label: "Rename" }],
      "e1:inbox",
      { isInbox: true, sectionId: "inbox" },
    );
    assert.deepEqual(inboxMenu.map((i) => i.id), ["rename"]);
  });
});

test("mo-mwk1xe req 6 & 7: 4+ pinned groups including Snoozed stack cleanly with non-pinned Orchestrators below, and footer right-anchor CSS", () => {
  withMemoryStorage(() => {
    const priority = createCustomGroup("Priority");
    const prioritySec = customSectionId(priority.id);

    // Pin 4 groups: Pending, custom Priority, Snoozed, Settled, and move Priority after Pending.
    toggleGroupPin("pending");
    toggleGroupPin(prioritySec);
    toggleGroupPin("snoozed");
    toggleGroupPin("settled");
    moveSection(prioritySec, "pending", true);

    const fakeReact = {
      cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
    };
    const header = (key) => ({ key, props: { className: "base" } });
    const row = (key) => ({ key, props: {} });
    const inboxRow = { key: "trial-inbox-row", props: { className: "t3-inbox-row" } };

    const state = getSidebarState();
    const ordered = orderSidebarSections(
      fakeReact,
      [
        inboxRow,
        header("orchestrator-shelf-header"),
        row("o1"),
        header("everything-else-header"),
        row("e1"),
        header("trial-pending-header"),
        row("p1"),
        header(customHeaderKey(priority.id)),
        row("c1"),
        header("snoozed-shelf-header"),
        row("sn1"),
        header("settled-shelf-header"),
        row("st1"),
      ],
      state.order,
      state.pinnedGroups,
      state.customGroups.groups,
    );

    const headersOnly = ordered.filter((el) => String(el.key).includes("header"));
    assert.deepEqual(
      headersOnly.map((h) => h.key),
      [
        "trial-pending-header",
        customHeaderKey(priority.id),
        "snoozed-shelf-header",
        "settled-shelf-header",
        "orchestrator-shelf-header",
        "everything-else-header",
      ],
    );

    // First 4 pinned headers have deterministic cumulative indices 0, 1, 2, 3 and pinned count 4.
    for (let i = 0; i < 4; i++) {
      assert.match(headersOnly[i].props.className, /\bt3-section-pinned\b/);
      assert.equal(headersOnly[i].props.style["--t3-sticky-top-index"], i);
      assert.equal(headersOnly[i].props.style["--t3-pinned-header-count"], 4);
      assert.equal(headersOnly[i].props.style["--t3-inbox-offset"], "var(--t3-inbox-height, 2.25rem)");
    }

    // Non-pinned Orchestrators and Everything stick directly beneath the 4 pinned headers.
    for (let i = 4; i < 6; i++) {
      assert.match(headersOnly[i].props.className, /\bt3-section-flow-sticky\b/);
      assert.doesNotMatch(headersOnly[i].props.className, /\bt3-section-pinned\b/);
      assert.equal(headersOnly[i].props.style["--t3-pinned-header-count"], 4);
      assert.equal(headersOnly[i].props.style["--t3-inbox-offset"], "var(--t3-inbox-height, 2.25rem)");
    }

    // CSS guarantees pinned z-index >= 21 > flow-sticky z-index 10, and footer right-anchors Create group.
    const css = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");
    assert.match(css, /\.t3-section-pinned\s*\{[^}]*z-index:\s*calc\(20 \+ var\(--t3-pinned-header-count, 0\) - var\(--t3-sticky-top-index, 0\)\);/);
    assert.match(css, /\.t3-section-flow-sticky\s*\{[^}]*top:\s*calc\(var\(--t3-inbox-offset, 0px\) \+ var\(--t3-multiselect-offset, 0px\) \+ var\(--t3-pinned-header-count, 0\) \* var\(--t3-section-header-h, 2rem\)\);[^}]*z-index:\s*10;/);
    assert.match(css, /\.t3-footer-new-group-item\s*\{[^}]*order:\s*999;[^}]*margin-left:\s*auto;/);
    assert.match(css, /:has\(\[data-sidebar-update\], \[data-host-pressure\]\)\s*>\s*\.t3-footer-new-group-item\s*\{[^}]*margin-left:\s*0;/);
  });
});

test("mo-mwk1xe req 8: strict partition priority keeps working orchestrators and custom-group threads out of Working (incl. reconnects)", () => {
  withMemoryStorage(() => {
    const mk = (id, title, extra = {}) => ({
      environmentId: extra.environmentId ?? "hq0",
      id,
      title,
      projectId: extra.projectId ?? "p1",
      updatedAt: extra.updatedAt ?? 5000,
      archivedAt: null,
      settledOverride: null,
      ...extra,
    });

    const grp = createCustomGroup("Focus");
    assignThreadToCustomGroup("hq0:cust-work-reg", grp.id);
    assignThreadToCustomGroup("hq0:cust-work-orch", grp.id);
    assignThreadToCustomGroup("hq0:cust-pend", grp.id);

    const inboxWorking = mk("inbox-1", "Inbox", { updatedAt: 9000 });
    const workingOrch = mk("orch-work", "Frontend Orchestrator", { projectId: "p-fe", updatedAt: 8000 });
    const customWorkingReg = mk("cust-work-reg", "Deploy checklist", { projectId: "p-ops", updatedAt: 7000 });
    const customWorkingOrch = mk("cust-work-orch", "Cluster Orchestrator", { projectId: "p-cl", updatedAt: 7500 });
    const customPending = mk("cust-pend", "Needs approval", { projectId: "p-ops", updatedAt: 8500 });
    const pendingOrch = mk("orch-pend", "Billing Orchestrator", { projectId: "p-bill", updatedAt: 8600 });
    const regularWorking = mk("reg-work", "Standalone worker", { projectId: "p-solo", updatedAt: 6000 });

    // Auto-seed orchestrators into the standard "Orchestrators" group once.
    autoSeedOrchestratorThreads([workingOrch, customWorkingOrch, pendingOrch]);

    const part = partitionSidebarThreads({
      working: [
        inboxWorking,
        workingOrch,
        customWorkingReg,
        customWorkingOrch,
        customPending,
        pendingOrch,
        regularWorking,
      ],
      connectedEnvironmentIds: ["hq0"],
      pendingKeys: new Set(["hq0:cust-pend", "hq0:orch-pend"]),
      customGroups: getSidebarState().customGroups,
    });

    // 1. Inbox stays permanent top, excluded from Working.
    assert.equal(part.inboxKey, "hq0:inbox-1");
    // 2. Working orchestrator stays in standard Orchestrators group (preserving section: "working" for native indicator), NEVER Working.
    assert.deepEqual(
      part.customGroupThreads.get("orchestrators").map((e) => ({ id: e.thread.id, section: e.section })),
      [{ id: "orch-work", section: "working" }],
    );
    // 3. Working custom-group threads (regular + orchestrator) stay in Custom Group, NEVER Working.
    assert.deepEqual(
      part.customGroupThreads.get(grp.id).map((e) => ({ id: e.thread.id, section: e.section })),
      [
        { id: "cust-work-orch", section: "working" },
        { id: "cust-work-reg", section: "working" },
      ],
    );
    // 4. Only standalone regularWorking remains in Working; Pending overrides customPending & pendingOrch.
    assert.deepEqual(part.working.map((t) => t.id), ["reg-work"]);

    // 5. Snapshot reconnect regression: even if connectedEnvironmentIds briefly drops "hq0"
    //    AND the working orchestrator stub transiently has an empty title, it MUST stay in
    //    Orchestrators and NEVER jump into Working.
    const reconnectStub = mk("orch-work", "", { projectId: "p-fe", updatedAt: 8001 });
    const duringReconnect = partitionSidebarThreads({
      working: [reconnectStub, regularWorking],
      connectedEnvironmentIds: [],
      customGroups: getSidebarState().customGroups,
    });
    assert.deepEqual(duringReconnect.customGroupThreads.get("orchestrators").map((e) => e.thread.id), ["orch-work"]);
    assert.deepEqual(duringReconnect.working.map((t) => t.id), ["reg-work"]);
  });
});

test("hover-freeze holds row order and section membership while hovered, allows explicit actions, and flushes on leave", () => {
  withMemoryStorage(() => {
    const mk = (id, title, extra = {}) => ({
      id,
      environmentId: "hq0",
      title,
      updatedAt: 1000,
      status: "idle",
      ...extra,
    });
    const tA = mk("a", "Alpha", { updatedAt: 3000 });
    const tB = mk("b", "Beta", { updatedAt: 2000 });
    const tC = mk("c", "Gamma", { updatedAt: 1000 });

    // Initial non-hovered partition: Active = [a, b, c], Working = []
    const initial = partitionSidebarThreads({
      active: [tA, tB, tC],
      working: [],
      connectedEnvironmentIds: ["hq0"],
    });
    assert.deepEqual(initial.active.map((t) => t.id), ["a", "b", "c"]);
    assert.deepEqual(initial.working.map((t) => t.id), []);

    // Pointer enters sidebar -> hover-freeze engages.
    setSidebarHoverFrozen(true);
    assert.equal(isSidebarHoverFrozen(), true);

    // Background update: tC starts working (moves to working) and tB updates timestamp above tA.
    const tBUpdated = mk("b", "Beta", { updatedAt: 5000, status: "idle" });
    const tCWorking = mk("c", "Gamma", { updatedAt: 6000, status: "working" });
    const whileHovered = partitionSidebarThreads({
      active: [tBUpdated, tA],
      working: [tCWorking],
      connectedEnvironmentIds: ["hq0"],
    });
    // Order & section membership stay frozen as [a, b, c] in Active and [] in Working.
    assert.deepEqual(whileHovered.active.map((t) => t.id), ["a", "b", "c"]);
    assert.deepEqual(whileHovered.working.map((t) => t.id), []);
    // Live thread object (e.g. working status indicator) still updates in place!
    assert.equal(whileHovered.active[2].status, "working");
    assert.equal(whileHovered.active[1].updatedAt, 5000);

    // Pending groups also freeze while hovered.
    const p1 = { ref: { environmentId: "hq0", threadId: "p1" } };
    const p2 = { ref: { environmentId: "hq0", threadId: "p2" } };
    const getPKey = (g) => `${g.ref.environmentId}:${g.ref.threadId}`;
    // First call while hovered captures initial pending snapshot [p1]
    assert.deepEqual(freezeSidebarPendingGroups([p1], getPKey).map(getPKey), ["hq0:p1"]);
    // Background pending arrival [p2, p1] stays frozen as [p1]
    assert.deepEqual(freezeSidebarPendingGroups([p2, p1], getPKey).map(getPKey), ["hq0:p1"]);

    // Explicit user action while hovered (e.g. pinning a thread in group or assigning to custom group)
    // MUST apply immediately!
    const grp = createCustomGroup("PinnedWork");
    assignThreadToCustomGroup("hq0:a", grp.id);
    const afterUserAction = partitionSidebarThreads({
      active: [tBUpdated, tA],
      working: [tCWorking],
      connectedEnvironmentIds: ["hq0"],
      customGroups: getSidebarState().customGroups,
    });
    assert.deepEqual(afterUserAction.customGroupThreads.get(grp.id).map((e) => e.thread.id), ["a"]);
    assert.deepEqual(afterUserAction.active.map((t) => t.id), ["b"]);
    assert.deepEqual(afterUserAction.working.map((t) => t.id), ["c"]);

    // Subsequent background update while still hovered freezes again at the new post-action layout.
    const tDNew = mk("d", "Delta", { updatedAt: 9000 });
    const afterSecondBg = partitionSidebarThreads({
      active: [tDNew, tBUpdated, tA],
      working: [tCWorking],
      connectedEnvironmentIds: ["hq0"],
      customGroups: getSidebarState().customGroups,
    });
    assert.deepEqual(afterSecondBg.active.map((t) => t.id), ["b"]);

    // Pointer leaves sidebar -> hoverFlushNonce increments and queued updates flush cleanly.
    const nonceBefore = getSidebarState().hoverFlushNonce;
    setSidebarHoverFrozen(false);
    assert.equal(isSidebarHoverFrozen(), false);
    assert.equal(getSidebarState().hoverFlushNonce, nonceBefore + 1);

    const flushed = partitionSidebarThreads({
      active: [tDNew, tBUpdated, tA],
      working: [tCWorking],
      connectedEnvironmentIds: ["hq0"],
      customGroups: getSidebarState().customGroups,
    });
    assert.deepEqual(flushed.active.map((t) => t.id), ["d", "b"]);
    assert.deepEqual(freezeSidebarPendingGroups([p2, p1], getPKey).map(getPKey), ["hq0:p2", "hq0:p1"]);
  });
});

test("mo-mwk1xe req 11: cross-env delegatedFrom nesting, mcp:launch vs delegate_task classification, and recursive Show more / Show less", () => {
  withMemoryStorage(() => {
    const kinettaOrch = {
      environmentId: "hq0",
      id: "orch-kinetta",
      title: "Kinetta Orchestrator",
      projectId: "uuid-hq0-kinetta",
      updatedAt: 9000,
    };
    // Cross-env permanent child thread on hq with DIFFERENT projectId UUID and delegatedFrom -> hq0:orch-kinetta.
    const copyrightMedia = {
      environmentId: "hq",
      id: "mcp:launch:copyright-media",
      title: "Copyright Media Sourcing",
      projectId: "uuid-hq-different",
      updatedAt: 8500,
      delegatedFrom: { environmentId: "hq0", threadId: "orch-kinetta" },
      lineage: { parentEnvironmentId: "hq0", parentThreadId: "orch-kinetta", relationshipToParent: null },
    };
    // Direct delegate_task worker under Kinetta Orchestrator
    const directWorker = {
      environmentId: "hq0",
      id: "thread:delegated-task:w1",
      title: "Index assets worker",
      projectId: "uuid-hq0-kinetta",
      updatedAt: 8200,
      delegatedFrom: { environmentId: "hq0", threadId: "orch-kinetta" },
    };
    // Depth-2 delegate_task worker under Copyright Media Sourcing (cross-env parent!)
    const nestedWorker = {
      environmentId: "hq",
      id: "thread:delegated-task:w2",
      title: "Scrape license worker",
      projectId: "uuid-hq-different",
      updatedAt: 8100,
      lineage: { parentEnvironmentId: "hq", parentThreadId: "mcp:launch:copyright-media", relationshipToParent: "subagent" },
    };
    // Depth-3 delegate_task worker under nestedWorker
    const deepWorker = {
      environmentId: "hq",
      id: "thread:delegated-task:w3",
      title: "Deep check worker",
      projectId: "uuid-hq-different",
      updatedAt: 8050,
      delegatedFrom: { environmentId: "hq", threadId: "thread:delegated-task:w2" },
    };

    // Classification: mcp:launch: with delegatedFrom is NOT a worker subthread; delegate_task IS.
    assert.equal(isSubagentThread(copyrightMedia), false);
    assert.equal(isSubagentThread(directWorker), true);
    assert.equal(isSubagentThread(nestedWorker), true);
    assert.equal(isSubagentThread(deepWorker), true);

    const allThreads = [kinettaOrch, copyrightMedia, directWorker, nestedWorker, deepWorker];

    // Step 1: Parent chevron expanded, Show more NOT toggled anywhere.
    const part1 = partitionSidebarThreads({
      active: [kinettaOrch, copyrightMedia],
      allThreads,
      connectedEnvironmentIds: ["hq0", "hq"],
      orchestratorExpanded: { "hq0:orch-kinetta": true },
      subagentsExpanded: getSidebarState().subagentsExpanded,
      routeKey: null,
    });

    // Cross-env Copyright Media Sourcing nests under Kinetta Orchestrator, NOT Everything else!
    assert.deepEqual(part1.active.map((t) => t.id), ["orch-kinetta"]);
    const kGroup = part1.orchestratorGroupsByKey.get("hq0:orch-kinetta");
    assert.ok(kGroup);
    // Permanent child visible immediately; direct worker hidden behind Show more.
    assert.deepEqual(kGroup.visibleChildren.map((c) => c.key), ["hq:mcp:launch:copyright-media"]);
    assert.equal(kGroup.hasSubagentToggle, true);
    assert.equal(kGroup.subagentsExpanded, false);

    // Depth-2 under Copyright Media Sourcing: its worker is also hidden behind Show more!
    const cmsNode = kGroup.visibleChildren[0];
    assert.deepEqual(cmsNode.visibleChildren, []);
    assert.equal(cmsNode.hasSubagentToggle, true);
    assert.equal(cmsNode.subagentsExpanded, false);

    // Render tree and verify exact copy "Show more" (no "threads" word) at both depths.
    const jsx = (type, props, key) => ({ type, props, key });
    const tree1 = renderOrchestratorTree(jsx, kGroup.key, kGroup, (child) => `row:${child.key}`);
    const tree1Json = JSON.stringify(tree1);
    assert.match(tree1Json, /"Show more"/);
    assert.doesNotMatch(tree1Json, /Show more threads|Show less threads/i);
    assert.doesNotMatch(tree1Json, /"Show less"/);

    // Step 2: Toggle Show more on Kinetta Orchestrator AND on Copyright Media Sourcing AND on nestedWorker.
    toggleSubagentsExpanded("hq0:orch-kinetta");
    toggleSubagentsExpanded("hq:mcp:launch:copyright-media");
    toggleSubagentsExpanded("hq:thread:delegated-task:w2");

    const part2 = partitionSidebarThreads({
      active: [kinettaOrch, copyrightMedia],
      allThreads,
      connectedEnvironmentIds: ["hq0", "hq"],
      orchestratorExpanded: { "hq0:orch-kinetta": true },
      subagentsExpanded: getSidebarState().subagentsExpanded,
      routeKey: null,
    });
    const kGroup2 = part2.orchestratorGroupsByKey.get("hq0:orch-kinetta");
    assert.deepEqual(
      kGroup2.visibleChildren.map((c) => c.key),
      ["hq:mcp:launch:copyright-media", "hq0:thread:delegated-task:w1"],
    );
    assert.equal(kGroup2.subagentsExpanded, true);
    const cmsNode2 = kGroup2.visibleChildren[0];
    assert.deepEqual(cmsNode2.visibleChildren.map((c) => c.key), ["hq:thread:delegated-task:w2"]);
    assert.equal(cmsNode2.subagentsExpanded, true);
    const w2Node = cmsNode2.visibleChildren[0];
    assert.deepEqual(w2Node.visibleChildren.map((c) => c.key), ["hq:thread:delegated-task:w3"]);
    assert.equal(w2Node.subagentsExpanded, true);

    // Rendered tree now shows "Show less" and zero "Show more".
    const tree2 = renderOrchestratorTree(jsx, kGroup2.key, kGroup2, (child) => `row:${child.key}`);
    const tree2Json = JSON.stringify(tree2);
    assert.match(tree2Json, /"Show less"/);
    assert.doesNotMatch(tree2Json, /"Show more"/);
    assert.ok(localStorage.getItem(subagentsExpandedKey));
  });
});

test("mo-mwk1xe req 12: nested child rows omit project icon while parent rows keep it", () => {
  // Parent card layout keeps projectIcon in top; nested child layout omits it.
  assert.equal(orchestratorCardLayout.top.some((slot) => slot.id === "projectIcon"), true);
  assert.equal(nestedChildCardLayout.top.some((slot) => slot.id === "projectIcon"), false);
  assert.equal(nestedChildCardLayout.hidden.some((slot) => slot.id === "projectIcon"), true);

  // Nested child shelf prefixes are detected so xY omits projectIcon in both compact and normal modes.
  assert.equal(isNestedChildShelf("orch-child:hq0:orch-1"), true);
  assert.equal(isNestedChildShelf("pending-child:hq0:orch-1"), true);
  assert.equal(isNestedChildShelf("custom-child:grp-1:hq0:orch-1"), true);
  assert.equal(isNestedChildShelf("orchestrators"), false);
  assert.equal(isNestedChildShelf("inbox"), false);
  assert.equal(isNestedChildShelf(false), false);
});

test("mo-mwk1xe req 13: active nested subthread gets full active highlight and ancestor parents get subtle ancestor highlight", () => {
  withMemoryStorage(() => {
    const orch = { environmentId: "hq0", id: "orch-1", title: "Alpha Orchestrator", projectId: "p1", updatedAt: 5000 };
    const permChild = {
      environmentId: "hq",
      id: "mcp:launch:task-1",
      title: "Build Task",
      projectId: "p2",
      updatedAt: 4500,
      delegatedFrom: { environmentId: "hq0", threadId: "orch-1" },
    };
    const deepWorker = {
      environmentId: "hq",
      id: "thread:delegated-task:w-active",
      title: "Active Worker",
      projectId: "p2",
      updatedAt: 4600,
      delegatedFrom: { environmentId: "hq", threadId: "mcp:launch:task-1" },
    };

    const part = partitionSidebarThreads({
      active: [orch, permChild],
      allThreads: [orch, permChild, deepWorker],
      connectedEnvironmentIds: ["hq0", "hq"],
      orchestratorExpanded: { "hq0:orch-1": true },
      subagentsExpanded: { "hq:mcp:launch:task-1": true },
      routeKey: "hq:thread:delegated-task:w-active",
    });

    const grp = part.orchestratorGroupsByKey.get("hq0:orch-1");
    assert.equal(grp.isActive, false);
    assert.equal(grp.hasActiveDescendant, true);

    const childNode = grp.visibleChildren[0];
    assert.equal(childNode.isActive, false);
    assert.equal(childNode.hasActiveDescendant, true);

    const workerNode = childNode.visibleChildren[0];
    assert.equal(workerNode.isActive, true);
    assert.equal(workerNode.hasActiveDescendant, false);

    // Verify rendered parent row and recursive child tree carry exact data attributes.
    const jsx = (type, props, key) => ({ type, props, key });
    const parentEl = orchestratorParentRow(jsx, grp.key, "orch-row", {
      expanded: grp.expanded,
      childCount: grp.children.length,
      isActive: grp.isActive,
      hasActiveDescendant: grp.hasActiveDescendant,
    });
    assert.equal(parentEl.props["data-t3-active"], undefined);
    assert.equal(parentEl.props["data-t3-active-ancestor"], "true");

    const treeEl = renderOrchestratorTree(jsx, grp.key, grp, (c) => `row:${c.key}`);
    const branchItems = treeEl.props.children.props.children;
    const permChildEl = branchItems[0];
    assert.equal(permChildEl.props["data-t3-active"], undefined);
    assert.equal(permChildEl.props["data-t3-active-ancestor"], "true");

    const nestedBranchEl = branchItems[1];
    const activeWorkerEl = nestedBranchEl.props.children.props.children[0];
    assert.equal(activeWorkerEl.props["data-t3-active"], "true");
    assert.equal(activeWorkerEl.props["data-active"], "true");
    assert.equal(activeWorkerEl.props["data-t3-active-ancestor"], undefined);
  });
});

test("PR #25 review fixes (mo-mwk1xe) - unmount resets hoverFrozen to false", () => {
  setSidebarHoverFrozen(true);
  assert.equal(isSidebarHoverFrozen(), true);
  // Simulate !Zt / useEffect cleanup path in build-assets.py.
  setSidebarHoverFrozen(false);
  assert.equal(isSidebarHoverFrozen(), false);
});

test("PR #25 review fixes (mo-mwk1xe) - notifySidebarUserAction immediately reflects section moves while hovered", () => {
  setSidebarHoverFrozen(false);
  const t1 = { environmentId: "e1", id: "t1", title: "Task 1", updatedAt: "2026-01-01T00:00:00Z" };
  const getKey = (t) => `${t.environmentId}:${t.id}`;

  const initial = partitionSidebarThreads({
    pinned: [],
    active: [t1],
    working: [],
    snoozed: [],
    settled: [],
    allThreads: [t1],
    connectedEnvironmentIds: ["e1"],
    isSnoozed: () => false,
    pendingKeys: new Set(),
    getKey,
  });
  assert.equal(initial.active.map(getKey).includes("e1:t1"), true);
  assert.equal(initial.settled.map(getKey).includes("e1:t1"), false);

  setSidebarHoverFrozen(true);
  try {
    // Without notifySidebarUserAction(), hover-freeze keeps t1 in active.
    const frozen = partitionSidebarThreads({
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [t1],
      allThreads: [t1],
      connectedEnvironmentIds: ["e1"],
      isSnoozed: () => false,
      pendingKeys: new Set(),
      getKey,
    });
    assert.equal(frozen.active.map(getKey).includes("e1:t1"), true);
    assert.equal(frozen.settled.map(getKey).includes("e1:t1"), false);

    // Explicit native row action calls notifySidebarUserAction() first.
    notifySidebarUserAction();
    const afterAction = partitionSidebarThreads({
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [t1],
      allThreads: [t1],
      connectedEnvironmentIds: ["e1"],
      isSnoozed: () => false,
      pendingKeys: new Set(),
      getKey,
    });
    assert.equal(afterAction.active.map(getKey).includes("e1:t1"), false);
    assert.equal(afterAction.settled.map(getKey).includes("e1:t1"), true);
  } finally {
    setSidebarHoverFrozen(false);
  }
});

test("PR #25 review fixes (mo-mwk1xe) - nested child rows return null section and omit Pin in group from context menu", () => {
  setSidebarHoverFrozen(false);
  const orch = {
    environmentId: "e1",
    id: "orch-1",
    title: "Project Orchestrator",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const child = {
    environmentId: "e1",
    id: "child-1",
    title: "Child Task",
    lineage: { parentThreadId: "orch-1" },
    updatedAt: "2026-01-01T00:01:00Z",
  };
  const getKey = (t) => `${t.environmentId}:${t.id}`;
  partitionSidebarThreads({
    pinned: [],
    active: [orch, child],
    working: [],
    snoozed: [],
    settled: [],
    allThreads: [orch, child],
    connectedEnvironmentIds: ["e1"],
    isSnoozed: () => false,
    pendingKeys: new Set(),
    orchestratorExpanded: { "e1:orch-1": true },
    getKey,
  });
  assert.equal(getSectionForThread("e1:orch-1"), "everything");
  assert.equal(getSectionForThread("e1:child-1"), null);

  const baseMenu = [{ id: "settle", label: "Settle" }];
  const childMenu = appendCustomGroupContextMenu(baseMenu, "e1:child-1");
  assert.equal(childMenu.some((i) => i.id === "trial:pin-in-group" || i.id === "trial:unpin-in-group"), false);
  assert.equal(childMenu.some((i) => i.id === "settle"), true);
});

test("PR #25 review fixes (mo-mwk1xe) - partitionSidebarThreads is idempotent across double-invocation under hover-freeze", () => {
  setSidebarHoverFrozen(false);
  const t1 = { environmentId: "e1", id: "t1", title: "Task 1", updatedAt: "2026-01-01T00:00:00Z" };
  const t2 = { environmentId: "e1", id: "t2", title: "Task 2", updatedAt: "2026-01-01T00:01:00Z" };
  const getKey = (t) => `${t.environmentId}:${t.id}`;
  const args = {
    pinned: [],
    active: [t1],
    working: [t2],
    snoozed: [],
    settled: [],
    allThreads: [t1, t2],
    connectedEnvironmentIds: ["e1"],
    isSnoozed: () => false,
    pendingKeys: new Set(),
    getKey,
  };
  partitionSidebarThreads(args);
  setSidebarHoverFrozen(true);
  try {
    const movedArgs = { ...args, active: [], working: [], settled: [t1, t2] };
    const first = partitionSidebarThreads(movedArgs);
    const second = partitionSidebarThreads(movedArgs);
    assert.deepEqual(first.active.map(getKey), second.active.map(getKey));
    assert.deepEqual(first.working.map(getKey), second.working.map(getKey));
    assert.deepEqual(first.settled.map(getKey), second.settled.map(getKey));
  } finally {
    setSidebarHoverFrozen(false);
  }
});

test("mo-kxzlvr: Show more / Show less CSS aligns with sibling row text and nested chevrons stay hover-only", () => {
  const css = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");
  const toggleRowMatch = css.match(/\.t3-subagent-toggle-row\s*\{([^}]+)\}/);
  assert.ok(toggleRowMatch, "expected .t3-subagent-toggle-row rule");
  assert.match(toggleRowMatch[1], /var\(--sidebar-row-content-inset,\s*0\.625rem\)/);
  assert.match(toggleRowMatch[1], /min-width:\s*0/);
  assert.match(toggleRowMatch[1], /overflow-x:\s*clip/);

  const toggleBtnMatch = css.match(/\.t3-subagent-toggle-btn\s*\{([^}]+)\}/);
  assert.ok(toggleBtnMatch, "expected .t3-subagent-toggle-btn rule");
  assert.match(toggleBtnMatch[1], /margin-left:\s*-4px/);
  assert.match(toggleBtnMatch[1], /padding:\s*1px\s+4px/);

  assert.match(css, /\.t3-orchestrator-child:hover\s+\.t3-orchestrator-toggle/);
  assert.match(css, /\.t3-orchestrator-child:has\(:focus-visible\)\s+\.t3-orchestrator-toggle/);
});

test("mo-kxzlvr: cross-env mcp:launch child in allThreads (absent from active) nests directly under parent orchestrator", () => {
  const kinettaOrch = {
    environmentId: "hq0",
    id: "orch-kinetta",
    title: "Kinetta Orchestrator",
    projectId: "uuid-hq0-kinetta",
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
  };
  // Mirrors upstream 0.1.17 threadShell filtered out of active by delegatedUnderParentAtom.
  const copyrightMedia = {
    environmentId: "hq",
    id: "mcp:launch:3c66daaa6d026ed0701f566ba39104437f82e295aa86579c3fa6a894b13afbcf",
    title: "Copyright Media Sourcing",
    projectId: "uuid-hq-media",
    updatedAt: 8500,
    archivedAt: null,
    settledOverride: null,
    delegatedFrom: {
      environmentId: "hq0",
      threadId: "orch-kinetta",
      title: "Kinetta Orchestrator",
    },
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: "mcp:launch:3c66daaa6d026ed0701f566ba39104437f82e295aa86579c3fa6a894b13afbcf",
    },
  };
  const settledCrossEnvChild = {
    environmentId: "hq",
    id: "mcp:launch:settled-child",
    title: "Settled Media Task",
    projectId: "uuid-hq-media",
    updatedAt: 8400,
    archivedAt: null,
    settledOverride: "settled",
    delegatedFrom: {
      environmentId: "hq0",
      threadId: "orch-kinetta",
      title: "Kinetta Orchestrator",
    },
  };
  const sideChatChild = {
    environmentId: "hq0",
    id: "side-chat-1",
    title: "Side chat",
    projectId: "uuid-hq0-kinetta",
    updatedAt: 8300,
    archivedAt: null,
    settledOverride: null,
    lineage: {
      parentThreadId: "orch-kinetta",
      relationshipToParent: null,
      rootThreadId: "orch-kinetta",
      sideChat: true,
    },
  };
  const delegateWorker = {
    environmentId: "hq",
    id: "thread:delegated-task:w-kinetta",
    title: "License check worker",
    projectId: "uuid-hq-media",
    updatedAt: 8200,
    archivedAt: null,
    settledOverride: null,
    delegatedFrom: {
      environmentId: "hq0",
      threadId: "orch-kinetta",
      title: "Kinetta Orchestrator",
    },
    lineage: {
      parentThreadId: null,
      relationshipToParent: "subagent",
      rootThreadId: "thread:delegated-task:w-kinetta",
    },
  };

  // Note: copyrightMedia is NOT in active; it is ONLY in allThreads (even duplicated once to verify deduplication).
  const result = partitionSidebarThreads({
    active: [kinettaOrch],
    settled: [settledCrossEnvChild],
    allThreads: [kinettaOrch, copyrightMedia, copyrightMedia, settledCrossEnvChild, sideChatChild, delegateWorker],
    connectedEnvironmentIds: ["hq0", "hq"],
    orchestratorExpanded: { "hq0:orch-kinetta": true },
    subagentsExpanded: {},
    routeKey: null,
  });

  const group = result.orchestratorGroupsByKey.get("hq0:orch-kinetta");
  assert.ok(group);
  assert.deepEqual(
    group.children.map((c) => ({ key: c.key, isSubagent: c.isSubagent })),
    [
      {
        key: "hq:mcp:launch:3c66daaa6d026ed0701f566ba39104437f82e295aa86579c3fa6a894b13afbcf",
        isSubagent: false,
      },
      {
        key: "hq:thread:delegated-task:w-kinetta",
        isSubagent: true,
      },
    ],
  );
  // Cross-env mcp:launch child shows directly under expanded chevron; delegate_task worker stays behind Show more.
  assert.deepEqual(
    group.visibleChildren.map((c) => c.key),
    ["hq:mcp:launch:3c66daaa6d026ed0701f566ba39104437f82e295aa86579c3fa6a894b13afbcf"],
  );
  assert.equal(group.hasSubagentToggle, true);
  assert.equal(group.hiddenSubagentCount, 1);
  assert.equal(result.claimedKeys.has("hq:mcp:launch:settled-child"), false);
  assert.equal(result.claimedKeys.has("hq0:side-chat-1"), false);
});

test("mo-kxzlvr: 3-level recursive expand/collapse chevrons toggle subtrees at every depth and blur on click", () => {
  withMemoryStorage(() => {
    const cfOrch = {
      environmentId: "hq0",
      id: "orch-cf",
      title: "Contract Finder Orchestrator",
      projectId: "p-cf",
      updatedAt: 9000,
    };
    const level1 = {
      environmentId: "hq0",
      id: "cf-level-1",
      title: "Tender Discovery",
      projectId: "p-cf",
      updatedAt: 8500,
      delegatedFrom: { environmentId: "hq0", threadId: "orch-cf", title: "Contract Finder Orchestrator" },
    };
    const level2 = {
      environmentId: "hq0",
      id: "cf-level-2",
      title: "Portal Scraper",
      projectId: "p-cf",
      updatedAt: 8400,
      delegatedFrom: { environmentId: "hq0", threadId: "cf-level-1", title: "Tender Discovery" },
    };
    const level2Worker = {
      environmentId: "hq0",
      id: "thread:delegated-task:cf-w2",
      title: "Discovery worker",
      projectId: "p-cf",
      updatedAt: 8350,
      delegatedFrom: { environmentId: "hq0", threadId: "cf-level-1", title: "Tender Discovery" },
    };
    const level3 = {
      environmentId: "hq0",
      id: "cf-level-3",
      title: "PDF Parser",
      projectId: "p-cf",
      updatedAt: 8300,
      delegatedFrom: { environmentId: "hq0", threadId: "cf-level-2", title: "Portal Scraper" },
    };
    const level3Worker = {
      environmentId: "hq0",
      id: "thread:delegated-task:cf-w3",
      title: "OCR worker",
      projectId: "p-cf",
      updatedAt: 8250,
      delegatedFrom: { environmentId: "hq0", threadId: "cf-level-2", title: "Portal Scraper" },
    };

    const allThreads = [cfOrch, level1, level2, level2Worker, level3, level3Worker];

    const findNodes = (node, pred, out = []) => {
      if (!node || typeof node !== "object") return out;
      if (Array.isArray(node)) {
        for (const item of node) findNodes(item, pred, out);
        return out;
      }
      if (pred(node)) out.push(node);
      if (node.props && "children" in node.props) findNodes(node.props.children, pred, out);
      return out;
    };

    // Expand root orchestrator; nested levels 1 and 2 default to expanded with their own chevrons.
    toggleOrchestratorGroup("hq0:orch-cf");
    const runPartition = (routeKey = null) => partitionSidebarThreads({
      active: [cfOrch],
      allThreads,
      connectedEnvironmentIds: ["hq0"],
      orchestratorExpanded: getSidebarState().orchestratorExpanded,
      subagentsExpanded: getSidebarState().subagentsExpanded,
      routeKey,
    });

    const jsx = (type, props, key) => ({ type, props, key });

    const partOpen = runPartition();
    const rootOpen = partOpen.orchestratorGroupsByKey.get("hq0:orch-cf");
    assert.deepEqual(rootOpen.visibleChildren.map((c) => c.key), ["hq0:cf-level-1"]);
    assert.deepEqual(rootOpen.visibleChildren[0].visibleChildren.map((c) => c.key), ["hq0:cf-level-2"]);
    assert.deepEqual(rootOpen.visibleChildren[0].visibleChildren[0].visibleChildren.map((c) => c.key), ["hq0:cf-level-3"]);
    assert.equal(rootOpen.visibleChildren[0].hasSubagentToggle, true);
    assert.equal(rootOpen.visibleChildren[0].visibleChildren[0].hasSubagentToggle, true);

    const treeOpen = renderOrchestratorTree(jsx, rootOpen.key, rootOpen, (child) => `row:${child.key}`, { compact: true });
    const level2Rows = findNodes(treeOpen, (n) => n.type === "li" && n.props?.["data-t3-orchestrator-key"] === "hq0:cf-level-2");
    assert.equal(level2Rows.length, 1);
    assert.equal(level2Rows[0].props["data-t3-has-children"], "true");
    assert.equal(level2Rows[0].props["data-t3-orchestrator-expanded"], "true");

    const level2Chevrons = findNodes(level2Rows[0], (n) => n.type === "button" && n.props?.className === "t3-orchestrator-toggle");
    assert.equal(level2Chevrons.length, 1);
    assert.equal(level2Chevrons[0].props["aria-expanded"], true);
    assert.equal(level2Chevrons[0].props.children.props["data-expanded"], "true");
    // No count text rendered inside the chevron button (SVG only).
    assert.equal(level2Chevrons[0].props.children.type, "svg");

    // Click level 2 chevron: must stopPropagation, blur target, and collapse level 3.
    let blurred = false;
    let stopped = false;
    level2Chevrons[0].props.onClick({
      stopPropagation() { stopped = true; },
      currentTarget: { blur() { blurred = true; } },
    });
    assert.equal(stopped, true);
    assert.equal(blurred, true);
    assert.equal(getSidebarState().orchestratorExpanded["hq0:cf-level-2"], false);

    const partCollapsed = runPartition();
    const collapsedRoot = partCollapsed.orchestratorGroupsByKey.get("hq0:orch-cf");
    const l2Collapsed = collapsedRoot.visibleChildren[0].visibleChildren[0];
    assert.equal(l2Collapsed.expanded, false);
    assert.deepEqual(l2Collapsed.visibleChildren, []);
    assert.equal(l2Collapsed.hasSubagentToggle, false);

    // Active route inside collapsed level 2 still reveals level 3 cleanly.
    const partActiveRoute = runPartition("hq0:cf-level-3");
    const l2WithActive = partActiveRoute.orchestratorGroupsByKey.get("hq0:orch-cf").visibleChildren[0].visibleChildren[0];
    assert.equal(l2WithActive.expanded, false);
    assert.deepEqual(l2WithActive.visibleChildren.map((c) => c.key), ["hq0:cf-level-3"]);

    // Click level 2 chevron again to re-expand level 3.
    const treeCollapsed = renderOrchestratorTree(jsx, collapsedRoot.key, collapsedRoot, (child) => `row:${child.key}`, { compact: true });
    const l2ChevronCollapsed = findNodes(
      findNodes(treeCollapsed, (n) => n.type === "li" && n.props?.["data-t3-orchestrator-key"] === "hq0:cf-level-2")[0],
      (n) => n.type === "button" && n.props?.className === "t3-orchestrator-toggle",
    )[0];
    assert.equal(l2ChevronCollapsed.props["aria-expanded"], false);
    l2ChevronCollapsed.props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } });
    assert.equal(getSidebarState().orchestratorExpanded["hq0:cf-level-2"], true);

    const partReopened = runPartition();
    const l2Reopened = partReopened.orchestratorGroupsByKey.get("hq0:orch-cf").visibleChildren[0].visibleChildren[0];
    assert.equal(l2Reopened.expanded, true);
    assert.deepEqual(l2Reopened.visibleChildren.map((c) => c.key), ["hq0:cf-level-3"]);
    assert.equal(l2Reopened.hasSubagentToggle, true);
  });
});

test("mo-2x0tyc: level-1 chevron aligns over project icon in compact and non-compact modes; nested chevrons sit inside the row", () => {
  const css = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");

  // Shared .t3-orchestrator-toggle rule: inside-row left >= 0 aligned over the 16px project icon,
  // and top anchored to Row 1 (not 50% of multi-line non-compact card height).
  const toggleMatch = css.match(/^\.t3-orchestrator-toggle\s*\{([^}]+)\}/m);
  assert.ok(toggleMatch, "expected .t3-orchestrator-toggle rule");
  const toggleBody = toggleMatch[1];
  assert.match(toggleBody, /left:\s*calc\(var\(--sidebar-row-content-inset,\s*0\.625rem\)\s*-\s*3px\)/);
  assert.doesNotMatch(toggleBody, /left:\s*-/);
  assert.match(toggleBody, /top:\s*calc\(0\.125rem\s*\+\s*var\(--sidebar-content-inset,\s*0\.5rem\)\s*\+\s*0\.625rem\)/);
  assert.doesNotMatch(toggleBody, /top:\s*50%/);
  assert.match(toggleBody, /width:\s*22px/);
  assert.match(toggleBody, /height:\s*22px/);
  // Opaque row-matched surface so project icon / nested title text never bleeds through.
  assert.match(toggleBody, /background-color:\s*var\(--sidebar,/);
  assert.match(toggleBody, /background-image:\s*linear-gradient\(/);

  // Nested chevrons must NOT be placed in the negative left indentation gutter,
  // and .t3-orchestrator-child keeps overflow-x: clip without an overflow: visible hack.
  assert.doesNotMatch(css, /\.t3-orchestrator-child[^{]*\.t3-orchestrator-toggle\s*\{[^}]*left:\s*-/);
  assert.doesNotMatch(css, /\.t3-orchestrator-child\.t3-orchestrator-has-children\s*\{[^}]*overflow:\s*visible/);

  // Both compact and non-compact modes render .t3-orchestrator-toggle inside level-1 and nested rows.
  const jsx = (type, props, key) => ({ type, props, key });
  const findNodes = (node, predicate, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) findNodes(item, predicate, out);
      return out;
    }
    if (predicate(node)) out.push(node);
    if (node.props?.children) findNodes(node.props.children, predicate, out);
    return out;
  };

  for (const compact of [false, true]) {
    const parentEl = orchestratorParentRow(jsx, "hq0:l1", jsx("div", { "data-testid": "sidebar-row-card" }), {
      expanded: true,
      childCount: 1,
      compact,
    });
    assert.equal(parentEl.props["data-t3-compact"], compact ? "true" : "false");
    assert.equal(parentEl.props.className.includes("t3-compact-row"), compact);
    const parentToggle = findNodes(parentEl, (n) => n.type === "button" && n.props?.className === "t3-orchestrator-toggle");
    assert.equal(parentToggle.length, 1);

    const childEl = orchestratorChildRow(jsx, "hq0:l1", "hq0:l2", jsx("div", { "data-testid": "sidebar-row-card" }), {
      expanded: true,
      childCount: 1,
      compact,
    });
    assert.equal(childEl.props["data-t3-compact"], compact ? "true" : "false");
    assert.equal(childEl.props.className.includes("t3-compact-row"), compact);
    const childToggle = findNodes(childEl, (n) => n.type === "button" && n.props?.className === "t3-orchestrator-toggle");
    assert.equal(childToggle.length, 1);
  }
});

test("mo-dxs5wk: resolveThreadSectionByOrder and getQualifyingSidebarSections follow rendered vertical order generically", () => {
  assert.equal(
    resolveThreadSectionByOrder(
      getQualifyingSidebarSections({ isPending: true, customGroupId: "grp-a", isActive: true }),
      ["custom:grp-a", "pending", "orchestrators", "everything", "working", "snoozed", "settled"],
    ),
    "custom:grp-a",
  );
  assert.equal(
    resolveThreadSectionByOrder(
      getQualifyingSidebarSections({ isPending: true, customGroupId: "grp-a", isActive: true }),
      ["pending", "custom:grp-a", "orchestrators", "everything", "working", "snoozed", "settled"],
    ),
    "pending",
  );
  // Settled and snoozed remain exclusive even when also assigned or pending.
  assert.deepEqual(
    [...getQualifyingSidebarSections({ isSettled: true, isPending: true, customGroupId: "grp-a", isWorking: true })],
    ["settled"],
  );
  assert.deepEqual(
    [...getQualifyingSidebarSections({ isSnoozed: true, isPending: true, customGroupId: "grp-a", isActive: true })],
    ["snoozed"],
  );
});

test("mo-dxs5wk: custom group ABOVE Pending keeps needs_input threads in custom group (native + widget_attention), while Pending ABOVE custom group surfaces them", () => {
  const mk = (id, title, extra = {}) => ({
    environmentId: "hq0",
    id,
    title,
    projectId: "proj-1",
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  const nativePendingInGroup = mk("t-native-pending", "Billing review", {
    hasPendingUserInput: true,
    updatedAt: 9000,
  });
  const widgetPendingInGroup = mk("t-widget-pending", "Deploy approval widget", {
    updatedAt: 8000,
  });
  const ungroupedPending = mk("t-ungrouped-pending", "Standalone question", {
    hasPendingApprovals: true,
    updatedAt: 7000,
  });

  const customGroups = {
    groups: [{ id: "top-grp", name: "Focus", expanded: true }],
    assignments: {
      "hq0:t-native-pending": "top-grp",
      "hq0:t-widget-pending": "top-grp",
    },
  };
  const pendingKeys = new Set([
    "hq0:t-native-pending",
    "hq0:t-widget-pending",
    "hq0:t-ungrouped-pending",
  ]);

  // Case A: custom:top-grp placed ABOVE pending.
  const customAbovePending = partitionSidebarThreads({
    active: [nativePendingInGroup, widgetPendingInGroup, ungroupedPending],
    allThreads: [nativePendingInGroup, widgetPendingInGroup, ungroupedPending],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys,
    customGroups,
    sectionOrder: ["custom:top-grp", "pending", "orchestrators", "everything", "working", "snoozed", "settled"],
  });
  assert.deepEqual(
    customAbovePending.customGroupThreads.get("top-grp").map((e) => e.thread.id),
    ["t-native-pending", "t-widget-pending"],
  );
  assert.deepEqual([...customAbovePending.pendingKeys], ["hq0:t-ungrouped-pending"]);

  // If ALL pending threads live in a higher-placed custom group, Pending has 0 items.
  const allPendingAbove = partitionSidebarThreads({
    active: [nativePendingInGroup, widgetPendingInGroup],
    allThreads: [nativePendingInGroup, widgetPendingInGroup],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:t-native-pending", "hq0:t-widget-pending"]),
    customGroups,
    sectionOrder: ["custom:top-grp", "pending", "orchestrators", "everything", "working", "snoozed", "settled"],
  });
  assert.equal(allPendingAbove.pendingKeys.size, 0);
  assert.deepEqual(
    allPendingAbove.customGroupThreads.get("top-grp").map((e) => e.thread.id),
    ["t-native-pending", "t-widget-pending"],
  );

  // Case B: pending placed ABOVE custom:top-grp -> pending threads surface into Pending.
  const pendingAboveCustom = partitionSidebarThreads({
    active: [nativePendingInGroup, widgetPendingInGroup, ungroupedPending],
    allThreads: [nativePendingInGroup, widgetPendingInGroup, ungroupedPending],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys,
    customGroups,
    sectionOrder: ["pending", "custom:top-grp", "orchestrators", "everything", "working", "snoozed", "settled"],
  });
  assert.deepEqual(pendingAboveCustom.customGroupThreads.get("top-grp"), []);
  assert.deepEqual(
    [...pendingAboveCustom.pendingKeys].sort(),
    ["hq0:t-native-pending", "hq0:t-ungrouped-pending", "hq0:t-widget-pending"],
  );
});

test("mo-dxs5wk: Orchestrators vs Pending, Working vs Orchestrators/custom groups, pinned section precedence, and Inbox/Settled/Snoozed invariants", () => {
  const mk = (id, title, extra = {}) => ({
    environmentId: "hq0",
    id,
    title,
    projectId: "proj-x",
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  const inbox = mk("t-inbox", "Inbox", { updatedAt: 9999 });
  const orchPending = mk("t-orch-pend", "Infra Orchestrator", { projectId: "proj-infra", updatedAt: 8000 });
  const orchWorking = mk("t-orch-work", "Platform Orchestrator", { projectId: "proj-plat", updatedAt: 7500 });
  const workerInCustom = mk("t-work-custom", "Build worker", { projectId: "proj-solo", updatedAt: 7000 });
  const settledAssigned = mk("t-settled", "Done task", { settledOverride: "settled", updatedAt: 6000 });
  const snoozedAssigned = mk("t-snoozed", "Later task", { updatedAt: 5500 });

  const customGroups = {
    groups: [
      { id: "orchestrators", name: "Orchestrators", expanded: true },
      { id: "g-ops", name: "Ops", expanded: true },
    ],
    assignments: {
      "hq0:t-orch-pend": "orchestrators",
      "hq0:t-orch-work": "orchestrators",
      "hq0:t-work-custom": "g-ops",
      "hq0:t-settled": "g-ops",
      "hq0:t-snoozed": "g-ops",
      "hq0:t-inbox": "g-ops",
    },
  };

  // 1. Orchestrators ABOVE Pending -> pending orchestrator stays in Orchestrators.
  const orchAbovePending = partitionSidebarThreads({
    active: [inbox, orchPending],
    working: [orchWorking, workerInCustom],
    snoozed: [snoozedAssigned],
    settled: [settledAssigned],
    allThreads: [inbox, orchPending, orchWorking, workerInCustom, snoozedAssigned, settledAssigned],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:t-inbox", "hq0:t-orch-pend", "hq0:t-settled", "hq0:t-snoozed"]),
    customGroups,
    sectionOrder: ["custom:orchestrators", "pending", "custom:g-ops", "working", "everything", "snoozed", "settled"],
  });
  assert.equal(orchAbovePending.inboxKey, "hq0:t-inbox");
  assert.deepEqual(
    orchAbovePending.customGroupThreads.get("orchestrators").map((e) => e.thread.id),
    ["t-orch-pend", "t-orch-work"],
  );
  assert.equal(orchAbovePending.pendingKeys.has("hq0:t-orch-pend"), false);
  assert.equal(orchAbovePending.pendingKeys.has("hq0:t-inbox"), false);
  // Custom group is above Working -> workerInCustom stays in custom group.
  assert.deepEqual(orchAbovePending.customGroupThreads.get("g-ops").map((e) => e.thread.id), ["t-work-custom"]);
  assert.deepEqual(orchAbovePending.working, []);
  // Settled and Snoozed stay strictly in Settled / Snoozed (never reappear in custom group or Pending).
  assert.deepEqual(orchAbovePending.settled.map((t) => t.id), ["t-settled"]);
  assert.deepEqual(orchAbovePending.snoozed.map((t) => t.id), ["t-snoozed"]);

  // 2. Pending ABOVE Orchestrators -> pending orchestrator surfaces into Pending.
  const pendingAboveOrch = partitionSidebarThreads({
    active: [orchPending],
    working: [orchWorking],
    allThreads: [orchPending, orchWorking],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:t-orch-pend"]),
    customGroups,
    sectionOrder: ["pending", "custom:orchestrators", "working", "everything", "snoozed", "settled"],
  });
  assert.equal(pendingAboveOrch.pendingKeys.has("hq0:t-orch-pend"), true);
  assert.deepEqual(pendingAboveOrch.customGroupThreads.get("orchestrators").map((e) => e.thread.id), ["t-orch-work"]);

  // 3. Working ABOVE Orchestrators and custom groups -> working threads surface into Working.
  const workingAboveAll = partitionSidebarThreads({
    active: [orchPending],
    working: [orchWorking, workerInCustom],
    allThreads: [orchPending, orchWorking, workerInCustom],
    connectedEnvironmentIds: ["hq0"],
    customGroups,
    sectionOrder: ["working", "custom:orchestrators", "custom:g-ops", "pending", "everything", "snoozed", "settled"],
  });
  assert.deepEqual(
    workingAboveAll.working.map((t) => t.id),
    ["t-orch-work", "t-work-custom"],
  );
  assert.deepEqual(workingAboveAll.customGroupThreads.get("orchestrators").map((e) => e.thread.id), ["t-orch-pend"]);
  assert.deepEqual(workingAboveAll.customGroupThreads.get("g-ops"), []);

  // 4. Pinned (sticky) section precedence: custom:g-ops is lower in raw order,
  //    but pinning it renders it ABOVE Pending, so its pending thread stays in custom:g-ops.
  const pinnedCustomWins = partitionSidebarThreads({
    active: [workerInCustom],
    allThreads: [workerInCustom],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:t-work-custom"]),
    customGroups,
    sectionOrder: ["pending", "orchestrators", "custom:g-ops", "everything", "working", "snoozed", "settled"],
    pinnedGroups: ["custom:g-ops"],
  });
  assert.deepEqual(pinnedCustomWins.customGroupThreads.get("g-ops").map((e) => e.thread.id), ["t-work-custom"]);
  assert.equal(pinnedCustomWins.pendingKeys.size, 0);
});

test("CustomGroupCreator portals overlays to document.body, updates icon from ... menu, persists across reload, and closes on Escape/backdrop", () => {
  withMemoryStorage(() => {
    const prevDocument = globalThis.document;
    const keydownListeners = new Set();
    const fakeBody = { nodeName: "BODY" };
    globalThis.document = {
      body: fakeBody,
      documentElement: fakeBody,
      addEventListener(type, fn) {
        if (type === "keydown") keydownListeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === "keydown") keydownListeners.delete(fn);
      },
      querySelector() {
        return null;
      },
    };
    try {
      const states = [];
      let stateIdx = 0;
      const cleanups = [];
      const fakeReact = {
        useState(init) {
          const i = stateIdx++;
          if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
          return [states[i], (val) => { states[i] = typeof val === "function" ? val(states[i]) : val; }];
        },
        useRef(init) {
          return { current: init };
        },
        useEffect(fn) {
          const cleanup = fn();
          if (typeof cleanup === "function") cleanups.push(cleanup);
        },
      };
      const jsx = (type, props, key) => ({ type, props, key });
      const portalCalls = [];
      const fakeCreatePortal = (node, target) => {
        portalCalls.push({ node, target });
        return { $$portal: true, node, target };
      };
      const render = () => {
        while (cleanups.length) cleanups.pop()();
        stateIdx = 0;
        portalCalls.length = 0;
        return CustomGroupCreator({ React: fakeReact, jsx, createPortal: fakeCreatePortal });
      };
      const findNodes = (node, predicate, out = []) => {
        if (!node || typeof node !== "object") return out;
        if (Array.isArray(node)) {
          for (const item of node) findNodes(item, predicate, out);
          return out;
        }
        if (predicate(node)) out.push(node);
        if (node.props?.children) findNodes(node.props.children, predicate, out);
        return out;
      };

      const grp = createCustomGroup("Ops", { icon: "folder" });
      const secId = customSectionId(grp.id);
      assert.equal(getGroupIconId(secId), "folder");

      // 1. Open custom group ... menu and verify it portals to document.body.
      toggleSectionMenu(secId, { top: 100, right: 240, bottom: 132, left: 218 });
      let tree = render();
      assert.equal(portalCalls.length, 1);
      assert.equal(portalCalls[0].target, fakeBody);
      assert.equal(tree.props.children.$$portal, true);
      const changeIconBtn = findNodes(
        portalCalls[0].node,
        (n) => n.props?.["data-t3-menu-action"] === "change-icon",
      )[0];
      assert.ok(changeIconBtn, "Change icon menu item must exist for custom group");

      // 2. Click "Change icon" -> closes menu and opens portaled 16-icon picker modal.
      let stopped = false;
      changeIconBtn.props.onClick({ stopPropagation() { stopped = true; } });
      assert.equal(stopped, true);
      assert.equal(getSidebarState().openMenu, null);
      assert.equal(getSidebarState().iconPickerGroupId, grp.id);

      tree = render();
      assert.equal(portalCalls.length, 1);
      assert.equal(portalCalls[0].target, fakeBody);
      const modalBackdrop = portalCalls[0].node;
      assert.equal(modalBackdrop.props["data-t3-icon-group-modal"], "true");
      const iconButtons = findNodes(modalBackdrop, (n) => typeof n.props?.["data-t3-icon-option"] === "string");
      assert.ok(iconButtons.length >= 16, `expected >=16 initial icon buttons, got ${iconButtons.length}`);

      // 3. Click "rocket" icon -> updates group icon immediately, closes modal, persists across reload.
      const rocketBtn = iconButtons.find((b) => b.props["data-t3-icon-option"] === "rocket");
      assert.ok(rocketBtn);
      rocketBtn.props.onClick({ stopPropagation() {} });
      assert.equal(getSidebarState().iconPickerGroupId, null);
      assert.equal(getGroupIconId(secId), "rocket");
      const headerLabel = sectionHeaderLabel(jsx, secId, grp.name);
      assert.equal(headerLabel.props.children[0].props["data-t3-icon-id"], "rocket");

      reloadSidebarState();
      assert.equal(getGroupIconId(secId), "rocket");

      // 4. Re-open icon picker and verify Escape closes it cleanly.
      openIconPickerForCustomGroup(grp.id);
      render();
      assert.equal(getSidebarState().iconPickerGroupId, grp.id);
      for (const listener of [...keydownListeners]) {
        listener({ key: "Escape", preventDefault() {}, stopPropagation() {} });
      }
      assert.equal(getSidebarState().iconPickerGroupId, null);

      // 5. Re-open icon picker and verify clicking backdrop closes it cleanly.
      openIconPickerForCustomGroup(grp.id);
      render();
      const backdropTarget = {};
      portalCalls[0].node.props.onClick({
        target: backdropTarget,
        currentTarget: backdropTarget,
        stopPropagation() {},
      });
      assert.equal(getSidebarState().iconPickerGroupId, null);

      // 6. Open New group creator modal, pick "sparkles" icon, submit, and verify persistence.
      states[0] = true; // creating = true
      render();
      assert.equal(portalCalls.length, 1);
      assert.equal(portalCalls[0].target, fakeBody);
      assert.equal(portalCalls[0].node.props["data-t3-create-group-modal"], "true");
      const creatorIcons = findNodes(portalCalls[0].node, (n) => typeof n.props?.["data-t3-icon-option"] === "string");
      assert.ok(creatorIcons.length >= 16);
      const sparklesBtn = creatorIcons.find((b) => b.props["data-t3-icon-option"] === "sparkles");
      sparklesBtn.props.onClick({ stopPropagation() {} });
      const nameInput = findNodes(portalCalls[0].node, (n) => n.type === "input" && n.props?.type === "text")[0];
      nameInput.props.onChange({ target: { value: "Design" } });
      render();
      const form = findNodes(portalCalls[0].node, (n) => n.type === "form")[0];
      form.props.onSubmit({ preventDefault() {} });
      const created = getSidebarState().customGroups.groups.find((g) => g.name === "Design");
      assert.ok(created);
      assert.equal(getGroupIconId(customSectionId(created.id)), "sparkles");
      reloadSidebarState();
      assert.equal(getGroupIconId(customSectionId(created.id)), "sparkles");

      // 7. Escape closes New group creator even when focus is not in text input.
      states[0] = true;
      render();
      for (const listener of [...keydownListeners]) {
        listener({ key: "Escape", preventDefault() {}, stopPropagation() {} });
      }
      assert.equal(states[0], false);
      while (cleanups.length) cleanups.pop()();
    } finally {
      globalThis.document = prevDocument;
    }
  });
});

test("mo-ycin82: normalized project identity handles differing workspaceRoot paths, case differences, orchestrator title, and projectId fallback", () => {
  assert.equal(normaliseProjectName("  Kinetta.git  "), "kinetta");
  assert.equal(normaliseProjectName("No project"), null);
  assert.equal(
    extractWorkspaceBasename("/home/Storage/Projects/repositories/DynacomSolutions/Kinetta/"),
    "kinetta",
  );
  assert.equal(extractWorkspaceBasename("/home/thomas/kinetta"), "kinetta");

  const projects = [
    {
      id: "uuid-hq0-kin",
      environmentId: "hq0",
      title: "Kinetta",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/Kinetta",
    },
    {
      id: "uuid-hq-kin",
      environmentId: "hq",
      name: "KINETTA",
      workspaceRoot: "/home/thomas/Kinetta",
    },
    {
      id: "uuid-eu2-kin",
      environmentId: "eu2",
      title: "",
      workspaceRoot: "/srv/repos/kinetta.git",
    },
    {
      id: "uuid-scratch",
      environmentId: "hq0",
      title: "No project",
      isScratch: true,
    },
  ];

  const tHq0 = { environmentId: "hq0", id: "t1", title: "Kinetta Orchestrator", projectId: "uuid-hq0-kin" };
  const tHq = { environmentId: "hq", id: "t2", title: "GPU pipeline fix", projectId: "uuid-hq-kin" };
  const tEu2 = { environmentId: "eu2", id: "t3", title: "Docs sync", projectId: "uuid-eu2-kin" };
  const tUnknown = { environmentId: "hq0", id: "t4", title: "Legacy task", projectId: "proj-legacy-only" };
  const tScratch = { environmentId: "hq0", id: "t5", title: "Quick note", projectId: "uuid-scratch" };
  const tOrchNoMeta = { environmentId: "hq0", id: "t6", title: "Kinetta Orchestrator", projectId: "uuid-unlisted" };

  assert.equal(getNormalizedProjectIdentity(tHq0, projects), "kinetta");
  assert.equal(getNormalizedProjectIdentity(tHq, projects), "kinetta");
  assert.equal(getNormalizedProjectIdentity(tEu2, projects), "kinetta");
  assert.equal(getNormalizedProjectIdentity(tUnknown, projects), "proj-legacy-only");
  assert.equal(getNormalizedProjectIdentity(tScratch, projects), "uuid-scratch");
  assert.equal(getNormalizedProjectIdentity(tOrchNoMeta, projects), "kinetta");

  // Works with Map and plain-object project collections as well as arrays.
  const projectMap = new Map(projects.map((p) => [`${p.environmentId}:${p.id}`, p]));
  const projectObj = Object.fromEntries(projects.map((p) => [`${p.environmentId}:${p.id}`, p]));
  assert.equal(getNormalizedProjectIdentity(tHq, projectMap), "kinetta");
  assert.equal(getNormalizedProjectIdentity(tEu2, projectObj), "kinetta");

  // Direct matcher matches cross-node thread to `<Project> Orchestrator` even when orchestrator lacks project metadata.
  const matched = matchOrchestratorByProject(tHq, [tOrchNoMeta], projects);
  assert.equal(matched?.id, "t6");
  // Never matches an orchestrator under another orchestrator.
  assert.equal(matchOrchestratorByProject(tHq0, [tOrchNoMeta], projects), null);
});

test("mo-ycin82: cross-node active top-level project threads nest under their project Orchestrator across linked nodes", () => {
  const projects = [
    {
      id: "proj-hq0-kinetta",
      environmentId: "hq0",
      title: "Kinetta",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/Kinetta",
    },
    {
      id: "proj-hq-kinetta",
      environmentId: "hq",
      title: "Kinetta",
      workspaceRoot: "/home/thomas/Kinetta",
    },
    {
      id: "proj-hq-other",
      environmentId: "hq",
      title: "UnrelatedRepo",
      workspaceRoot: "/home/thomas/UnrelatedRepo",
    },
  ];

  const kinettaOrchHq0 = {
    environmentId: "hq0",
    id: "orch-kin-hq0",
    title: "Kinetta Orchestrator",
    projectId: "proj-hq0-kinetta",
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: null },
  };
  const kinettaTaskHq = {
    environmentId: "hq",
    id: "task-kin-hq-1",
    title: "Train stereo depth model",
    projectId: "proj-hq-kinetta",
    updatedAt: 8500,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: null },
  };
  const kinettaSubHq = {
    environmentId: "hq",
    id: "thread:delegated-task:sub-1",
    title: "Benchmark loader",
    projectId: "proj-hq-kinetta",
    updatedAt: 8400,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: "task-kin-hq-1", parentEnvironmentId: "hq", relationshipToParent: "subagent" },
  };
  const unrelatedHq = {
    environmentId: "hq",
    id: "task-other-hq",
    title: "Other project work",
    projectId: "proj-hq-other",
    updatedAt: 8000,
    archivedAt: null,
    settledOverride: null,
    lineage: { parentThreadId: null },
  };

  const result = partitionSidebarThreads({
    active: [kinettaOrchHq0, kinettaTaskHq, unrelatedHq],
    allThreads: [kinettaOrchHq0, kinettaTaskHq, kinettaSubHq, unrelatedHq],
    projects,
    connectedEnvironmentIds: ["hq0", "hq"],
    orchestratorExpanded: { "hq0:orch-kin-hq0": true },
    subagentsExpanded: { "hq:task-kin-hq-1": true },
  });

  const kinGroup = result.orchestratorGroupsByKey.get("hq0:orch-kin-hq0");
  assert.ok(kinGroup);
  // Top-level Kinetta thread on hq is nested directly under Kinetta Orchestrator on hq0.
  assert.deepEqual(
    kinGroup.children.map((c) => c.key),
    ["hq:task-kin-hq-1"],
  );
  // Subagent of the hq thread nests cleanly underneath the hq thread.
  assert.deepEqual(
    kinGroup.children[0].children.map((c) => c.key),
    ["hq:thread:delegated-task:sub-1"],
  );
  // Nested hq thread is removed from "Everything else", while unassigned orchestrator + unrelated hq thread remain.
  assert.deepEqual(
    result.active.map((t) => `${t.environmentId}:${t.id}`),
    ["hq0:orch-kin-hq0", "hq:task-other-hq"],
  );
});

test("mo-ycin82: multiple orchestrators prefer same-environment orchestrator first, deterministic fallback across nodes, and never nest orchestrators under each other", () => {
  const projects = [
    { id: "p-hq0", environmentId: "hq0", title: "Kinetta", workspaceRoot: "/repos/Kinetta" },
    { id: "p-hq", environmentId: "hq", title: "Kinetta", workspaceRoot: "/home/thomas/Kinetta" },
    { id: "p-eu2", environmentId: "eu2", title: "kinetta", workspaceRoot: "/srv/kinetta" },
  ];

  const orchHq0 = {
    environmentId: "hq0",
    id: "orch-hq0",
    title: "Kinetta Orchestrator",
    projectId: "p-hq0",
    updatedAt: 9500,
    archivedAt: null,
    settledOverride: null,
  };
  const orchHq = {
    environmentId: "hq",
    id: "orch-hq",
    title: "Kinetta Orchestrator",
    projectId: "p-hq",
    updatedAt: 8500,
    archivedAt: null,
    settledOverride: null,
  };
  const taskHq = {
    environmentId: "hq",
    id: "task-hq",
    title: "Local GPU task",
    projectId: "p-hq",
    updatedAt: 8200,
    archivedAt: null,
    settledOverride: null,
  };
  const taskHq0 = {
    environmentId: "hq0",
    id: "task-hq0",
    title: "Control plane task",
    projectId: "p-hq0",
    updatedAt: 8100,
    archivedAt: null,
    settledOverride: null,
  };
  const taskEu2 = {
    environmentId: "eu2",
    id: "task-eu2",
    title: "Remote EU2 task",
    projectId: "p-eu2",
    updatedAt: 8000,
    archivedAt: null,
    settledOverride: null,
  };

  const result = partitionSidebarThreads({
    active: [orchHq0, orchHq, taskHq, taskHq0, taskEu2],
    allThreads: [orchHq0, orchHq, taskHq, taskHq0, taskEu2],
    projects,
    connectedEnvironmentIds: ["hq0", "hq", "eu2"],
  });

  // Both orchestrators stay top-level (never nested under each other).
  assert.deepEqual(
    result.active.map((t) => `${t.environmentId}:${t.id}`),
    ["hq0:orch-hq0", "hq:orch-hq"],
  );
  // hq task prefers same-environment hq orchestrator.
  assert.deepEqual(
    result.orchestratorGroupsByKey.get("hq:orch-hq").children.map((c) => c.key),
    ["hq:task-hq"],
  );
  // hq0 task matches hq0 orchestrator, and eu2 task deterministically falls back to primary (newest) orchestrator on hq0.
  assert.deepEqual(
    result.orchestratorGroupsByKey.get("hq0:orch-hq0").children.map((c) => c.key),
    ["hq0:task-hq0", "eu2:task-eu2"],
  );
});

test("mo-ycin82: preserves mo-dxs5wk section-order precedence and never nests Inbox, Settled, Snoozed, or higher-ranked threads", () => {
  const projects = [
    { id: "p-hq0", environmentId: "hq0", title: "Kinetta", workspaceRoot: "/repos/Kinetta" },
    { id: "p-hq", environmentId: "hq", title: "Kinetta", workspaceRoot: "/home/thomas/Kinetta" },
  ];

  const mk = (env, id, title, extra = {}) => ({
    environmentId: env,
    id,
    title,
    projectId: env === "hq0" ? "p-hq0" : "p-hq",
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  const inbox = mk("hq", "t-inbox", "Inbox", { updatedAt: 9999 });
  const orch = mk("hq0", "orch-kin", "Kinetta Orchestrator", { updatedAt: 9000 });
  const pendingTask = mk("hq", "t-pending", "Needs approval", { updatedAt: 8800 });
  const customTask = mk("hq", "t-custom", "Pinned to custom", { updatedAt: 8700 });
  const workingTask = mk("hq", "t-working", "Actively compiling", { updatedAt: 8600 });
  const activeTask = mk("hq", "t-active", "Active Kinetta task", { updatedAt: 8500 });
  const snoozedTask = mk("hq", "t-snoozed", "Snoozed Kinetta task", { updatedAt: 8400 });
  const settledTask = mk("hq", "t-settled", "Settled Kinetta task", { settledOverride: "settled", updatedAt: 8300 });

  const customGroups = {
    groups: [
      { id: "orchestrators", name: "Orchestrators", expanded: true },
      { id: "vip", name: "VIP", expanded: true },
    ],
    assignments: {
      "hq0:orch-kin": "orchestrators",
      "hq:t-custom": "vip",
    },
  };

  // Case A: Pending, custom:vip, and Working are ALL ranked ABOVE Orchestrators.
  const higherSectionsWin = partitionSidebarThreads({
    active: [inbox, orch, pendingTask, customTask, activeTask],
    working: [workingTask],
    snoozed: [snoozedTask],
    settled: [settledTask],
    allThreads: [inbox, orch, pendingTask, customTask, workingTask, activeTask, snoozedTask, settledTask],
    projects,
    connectedEnvironmentIds: ["hq0", "hq"],
    pendingKeys: new Set(["hq:t-pending"]),
    customGroups,
    sectionOrder: ["pending", "custom:vip", "working", "orchestrators", "everything", "snoozed", "settled"],
  });

  assert.equal(higherSectionsWin.inboxKey, "hq:t-inbox");
  assert.equal(higherSectionsWin.pendingKeys.has("hq:t-pending"), true);
  assert.deepEqual(higherSectionsWin.customGroupThreads.get("vip").map((e) => e.key), ["hq:t-custom"]);
  assert.deepEqual(higherSectionsWin.working.map((t) => `${t.environmentId}:${t.id}`), ["hq:t-working"]);
  assert.deepEqual(higherSectionsWin.snoozed.map((t) => `${t.environmentId}:${t.id}`), ["hq:t-snoozed"]);
  assert.deepEqual(higherSectionsWin.settled.map((t) => `${t.environmentId}:${t.id}`), ["hq:t-settled"]);
  // Only the lower-ranked active thread nests under Kinetta Orchestrator.
  assert.deepEqual(
    higherSectionsWin.orchestratorGroupsByKey.get("hq0:orch-kin").children.map((c) => c.key),
    ["hq:t-active"],
  );
  assert.deepEqual(higherSectionsWin.active, []);

  // Case B: Orchestrators ranked ABOVE Working -> workingTask nests under Kinetta Orchestrator,
  // while Pending / custom:vip (still above) and Inbox / Snoozed / Settled stay out.
  const orchAboveWorking = partitionSidebarThreads({
    active: [inbox, orch, pendingTask, customTask, activeTask],
    working: [workingTask],
    snoozed: [snoozedTask],
    settled: [settledTask],
    allThreads: [inbox, orch, pendingTask, customTask, workingTask, activeTask, snoozedTask, settledTask],
    projects,
    connectedEnvironmentIds: ["hq0", "hq"],
    pendingKeys: new Set(["hq:t-pending"]),
    customGroups,
    sectionOrder: ["pending", "custom:vip", "orchestrators", "everything", "working", "snoozed", "settled"],
  });

  assert.deepEqual(
    orchAboveWorking.orchestratorGroupsByKey.get("hq0:orch-kin").children.map((c) => c.key),
    ["hq:t-working", "hq:t-active"],
  );
  assert.deepEqual(orchAboveWorking.working, []);
  assert.equal(orchAboveWorking.pendingKeys.has("hq:t-pending"), true);
  assert.deepEqual(orchAboveWorking.customGroupThreads.get("vip").map((e) => e.key), ["hq:t-custom"]);
  assert.deepEqual(orchAboveWorking.snoozed.map((t) => `${t.environmentId}:${t.id}`), ["hq:t-snoozed"]);
  assert.deepEqual(orchAboveWorking.settled.map((t) => `${t.environmentId}:${t.id}`), ["hq:t-settled"]);
});

test("mo-2x5t33: parent orchestrator + direct child (parentThreadId/subagent) both in Pending nest without flat duplicate", () => {
  const mk = (env, id, title, extra = {}) => ({
    environmentId: env,
    id,
    title,
    projectId: extra.projectId ?? "proj-bts",
    updatedAt: extra.updatedAt ?? 1000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  const parentOrch = mk("hq0", "orch-bts", "BeyondTheSkyline Orchestrator", {
    projectId: "proj-bts",
    updatedAt: 9000,
  });
  const directPendingSub = mk("hq0", "thread:delegated-task:bts-token", "wire BTS update token", {
    projectId: "proj-other",
    updatedAt: 8500,
    lineage: { parentThreadId: "orch-bts", kind: "subagent" },
  });
  const directPendingRegular = mk("hq0", "child-regular", "verify BTS staging deploy", {
    projectId: "proj-other",
    updatedAt: 8000,
    lineage: { parentThreadId: "orch-bts" },
  });

  // Collapsed by default: children stay nested under parentOrch, NOT flat in pendingKeys.
  const collapsed = partitionSidebarThreads({
    active: [parentOrch, directPendingRegular],
    allThreads: [parentOrch, directPendingSub, directPendingRegular],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set([
      "hq0:orch-bts",
      "hq0:thread:delegated-task:bts-token",
      "hq0:child-regular",
    ]),
    orchestratorExpanded: {},
    routeKey: null,
  });

  assert.deepEqual([...collapsed.pendingKeys], ["hq0:orch-bts"]);
  const grpCollapsed = collapsed.orchestratorGroupsByKey.get("hq0:orch-bts");
  assert.ok(grpCollapsed);
  assert.equal(grpCollapsed.section, "pending");
  assert.equal(grpCollapsed.expanded, false);
  assert.deepEqual(
    grpCollapsed.children.map((c) => ({ key: c.key, isPending: c.isPending, isSubagent: c.isSubagent })),
    [
      { key: "hq0:thread:delegated-task:bts-token", isPending: true, isSubagent: true },
      { key: "hq0:child-regular", isPending: true, isSubagent: false },
    ],
  );
  // Pending children stay immediately visible even while the parent orchestrator is collapsed
  // so needs-input subthreads are never hidden behind a closed disclosure arrow (mo-0z1ohm).
  assert.deepEqual(
    grpCollapsed.visibleChildren.map((c) => c.key),
    ["hq0:thread:delegated-task:bts-token", "hq0:child-regular"],
  );
  assert.deepEqual(collapsed.active, []);

  // Expanded: BOTH regular pending child AND pending subagent are immediately visible
  // without hiding the needs-input subagent behind "Show more".
  const expanded = partitionSidebarThreads({
    active: [parentOrch, directPendingRegular],
    allThreads: [parentOrch, directPendingSub, directPendingRegular],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set([
      "hq0:orch-bts",
      "hq0:thread:delegated-task:bts-token",
      "hq0:child-regular",
    ]),
    orchestratorExpanded: { "hq0:orch-bts": true },
    subagentsExpanded: {},
    routeKey: null,
  });

  assert.deepEqual([...expanded.pendingKeys], ["hq0:orch-bts"]);
  const grpExpanded = expanded.orchestratorGroupsByKey.get("hq0:orch-bts");
  assert.equal(grpExpanded.expanded, true);
  assert.deepEqual(
    grpExpanded.visibleChildren.map((c) => c.key),
    ["hq0:child-regular", "hq0:thread:delegated-task:bts-token"],
  );
  assert.equal(grpExpanded.hiddenSubagentCount, 0);

  // Rendered tree preserves parent-child structure and pending-child shelf prefix.
  const jsx = (type, props, key) => ({ type, props, key });
  const parentEl = orchestratorParentRow(
    jsx,
    "hq0:orch-bts",
    { type: "Row", props: { id: "orch-bts" } },
    {
      expanded: grpExpanded.expanded,
      childCount: grpExpanded.children.length,
      originalTitle: parentOrch.title,
      sectionId: "pending",
      compact: false,
    },
  );
  assert.equal(parentEl.props["data-t3-thread-section"], "pending");
  assert.equal(parentEl.props["data-t3-has-children"], "true");
  const treeEl = renderOrchestratorTree(
    jsx,
    "hq0:orch-bts",
    grpExpanded,
    (child, pKey) => ({ type: "Row", props: { id: child.thread.id, shelf: `pending-child:${pKey}` } }),
    { compact: false },
  );
  assert.ok(treeEl);
  assert.equal(treeEl.props["data-t3-orchestrator-branch"], "hq0:orch-bts");
  assert.equal(treeEl.props.children.props.children.length, 2);
});

test("mo-2x5t33: parent orchestrator + same-project/cross-node child both in Pending nest via mo-ycin82 without flat duplicate", () => {
  const projects = [
    { environmentId: "hq0", id: "p-hq0-bts", title: "BeyondTheSkyline", workspaceRoot: "/srv/BeyondTheSkyline" },
    { environmentId: "eu2", id: "p-eu2-bts", title: "BeyondTheSkyline", workspaceRoot: "/home/dev/beyondtheskyline" },
  ];
  const parentOrch = {
    environmentId: "hq0",
    id: "orch-bts",
    title: "BeyondTheSkyline Orchestrator",
    projectId: "p-hq0-bts",
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
  };
  const sameNodeChild = {
    environmentId: "hq0",
    id: "bts-same-node",
    title: "BTS billing migration",
    projectId: "p-hq0-bts",
    updatedAt: 8500,
    archivedAt: null,
    settledOverride: null,
  };
  const crossNodeChild = {
    environmentId: "eu2",
    id: "bts-cross-node",
    title: "BTS edge cache fix",
    projectId: "p-eu2-bts",
    updatedAt: 8000,
    archivedAt: null,
    settledOverride: null,
  };

  const result = partitionSidebarThreads({
    active: [parentOrch, sameNodeChild, crossNodeChild],
    allThreads: [parentOrch, sameNodeChild, crossNodeChild],
    projects,
    connectedEnvironmentIds: ["hq0", "eu2"],
    pendingKeys: new Set(["hq0:orch-bts", "hq0:bts-same-node", "eu2:bts-cross-node"]),
    orchestratorExpanded: { "hq0:orch-bts": true },
  });

  // Only the orchestrator stays top-level in Pending; both project children nest underneath.
  assert.deepEqual([...result.pendingKeys], ["hq0:orch-bts"]);
  const grp = result.orchestratorGroupsByKey.get("hq0:orch-bts");
  assert.ok(grp);
  assert.deepEqual(
    grp.children.map((c) => c.key),
    ["hq0:bts-same-node", "eu2:bts-cross-node"],
  );
  assert.deepEqual(
    grp.visibleChildren.map((c) => c.key),
    ["hq0:bts-same-node", "eu2:bts-cross-node"],
  );
  assert.deepEqual(result.active, []);
});

test("mo-2x5t33: 3-level hierarchy in Pending (orchestrator -> worker -> sub-worker and non-orchestrator parent -> child -> grandchild) preserves depth with zero duplicates", () => {
  const mk = (id, title, extra = {}) => ({
    environmentId: "hq0",
    id,
    title,
    projectId: extra.projectId ?? "proj-bts",
    updatedAt: extra.updatedAt ?? 1000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  // Case A: Orchestrator -> Worker -> Sub-worker all in Pending.
  const orch = mk("orch-bts", "BeyondTheSkyline Orchestrator", { updatedAt: 9000 });
  const worker = mk("worker-1", "wire BTS update token", {
    updatedAt: 8500,
    lineage: { parentThreadId: "orch-bts" },
  });
  const subWorker = mk("thread:delegated-task:sub-1", "rotate staging secret", {
    projectId: "proj-other",
    updatedAt: 8000,
    lineage: { parentThreadId: "worker-1", kind: "subagent" },
  });

  const allThreePending = partitionSidebarThreads({
    active: [orch, worker],
    allThreads: [orch, worker, subWorker],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:orch-bts", "hq0:worker-1", "hq0:thread:delegated-task:sub-1"]),
    orchestratorExpanded: { "hq0:orch-bts": true },
  });

  assert.deepEqual([...allThreePending.pendingKeys], ["hq0:orch-bts"]);
  const orchGrp = allThreePending.orchestratorGroupsByKey.get("hq0:orch-bts");
  assert.ok(orchGrp);
  assert.deepEqual(orchGrp.children.map((c) => c.key), ["hq0:worker-1"]);
  assert.deepEqual(orchGrp.children[0].children.map((c) => c.key), ["hq0:thread:delegated-task:sub-1"]);
  assert.deepEqual(orchGrp.visibleChildren.map((c) => c.key), ["hq0:worker-1"]);
  assert.deepEqual(orchGrp.visibleChildren[0].visibleChildren.map((c) => c.key), ["hq0:thread:delegated-task:sub-1"]);

  // Case B: Orchestrator (Pending) -> Worker (NOT Pending, active) -> Sub-worker (Pending).
  const mixedPending = partitionSidebarThreads({
    active: [orch, worker],
    allThreads: [orch, worker, subWorker],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:orch-bts", "hq0:thread:delegated-task:sub-1"]),
    orchestratorExpanded: { "hq0:orch-bts": true },
  });

  assert.deepEqual([...mixedPending.pendingKeys], ["hq0:orch-bts"]);
  const mixedGrp = mixedPending.orchestratorGroupsByKey.get("hq0:orch-bts");
  assert.deepEqual(mixedGrp.children.map((c) => c.key), ["hq0:worker-1"]);
  assert.equal(mixedGrp.children[0].hasPendingDescendant, true);
  assert.deepEqual(mixedGrp.children[0].children.map((c) => c.key), ["hq0:thread:delegated-task:sub-1"]);
  assert.deepEqual(mixedGrp.visibleChildren[0].visibleChildren.map((c) => c.key), ["hq0:thread:delegated-task:sub-1"]);

  // Case C: Non-orchestrator parent -> child -> grandchild all in Pending.
  const regularParent = mk("reg-parent", "Fix login flow", { projectId: "proj-auth", updatedAt: 7000 });
  const regularChild = mk("reg-child", "Update OAuth callback", {
    projectId: "proj-auth",
    updatedAt: 6500,
    lineage: { parentThreadId: "reg-parent" },
  });
  const regularGrandchild = mk("thread:delegated-task:reg-grand", "Add PKCE test", {
    projectId: "proj-auth",
    updatedAt: 6000,
    lineage: { parentThreadId: "reg-child", kind: "subagent" },
  });

  const nonOrchPending = partitionSidebarThreads({
    active: [regularParent, regularChild],
    allThreads: [regularParent, regularChild, regularGrandchild],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:reg-parent", "hq0:reg-child", "hq0:thread:delegated-task:reg-grand"]),
    orchestratorExpanded: { "hq0:reg-parent": true },
  });

  assert.deepEqual([...nonOrchPending.pendingKeys], ["hq0:reg-parent"]);
  const regGrp = nonOrchPending.orchestratorGroupsByKey.get("hq0:reg-parent");
  assert.ok(regGrp);
  assert.deepEqual(regGrp.children.map((c) => c.key), ["hq0:reg-child"]);
  assert.deepEqual(regGrp.children[0].children.map((c) => c.key), ["hq0:thread:delegated-task:reg-grand"]);
});

test("mo-2x5t33: pending child whose parent is NOT in Pending always surfaces cleanly in Pending while preserving mo-dxs5wk section order", () => {
  const mk = (id, title, extra = {}) => ({
    environmentId: "hq0",
    id,
    title,
    projectId: extra.projectId ?? "proj-bts",
    updatedAt: extra.updatedAt ?? 1000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  const parentOrch = mk("orch-bts", "BeyondTheSkyline Orchestrator", { updatedAt: 9000 });
  const pendingChild = mk("child-pending", "wire BTS update token", {
    updatedAt: 8500,
    lineage: { parentThreadId: "orch-bts" },
  });
  const activeChild = mk("child-active", "BTS docs cleanup", {
    updatedAt: 8000,
    lineage: { parentThreadId: "orch-bts" },
  });

  // Case A (mo-0z1ohm): Parent is in Orchestrators (ranked strictly lower than Pending) ->
  // pendingChild pulls parentOrch up into Pending and nests underneath it (immediately visible
  // even while collapsed), removing parentOrch from the lower Orchestrators shelf.
  const parentLower = partitionSidebarThreads({
    active: [parentOrch, pendingChild, activeChild],
    allThreads: [parentOrch, pendingChild, activeChild],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:child-pending"]),
    sectionOrder: ["pending", "orchestrators", "everything", "working", "snoozed", "settled"],
  });

  assert.deepEqual([...parentLower.pendingKeys], ["hq0:orch-bts"]);
  assert.deepEqual(parentLower.orchestratorGroups.map((g) => g.key), []);
  const promotedGrp = parentLower.orchestratorGroupsByKey.get("hq0:orch-bts");
  assert.ok(promotedGrp);
  assert.equal(promotedGrp.section, "pending");
  assert.deepEqual(
    promotedGrp.children.map((c) => ({ key: c.key, isPending: c.isPending })),
    [
      { key: "hq0:child-pending", isPending: true },
      { key: "hq0:child-active", isPending: false },
    ],
  );
  assert.deepEqual(
    promotedGrp.visibleChildren.map((c) => c.key),
    ["hq0:child-pending"],
  );

  // Case B: Parent is in a higher-ranked custom group (custom:vip ABOVE Pending) and NOT in Pending ->
  // pendingChild is NOT lost behind collapsed parentOrch in custom:vip; it stays visible in Pending.
  const parentHigher = partitionSidebarThreads({
    active: [parentOrch, pendingChild, activeChild],
    allThreads: [parentOrch, pendingChild, activeChild],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:child-pending"]),
    customGroups: {
      groups: [{ id: "vip", name: "VIP", expanded: true }],
      assignments: { "hq0:orch-bts": "vip" },
    },
    sectionOrder: ["custom:vip", "pending", "orchestrators", "everything", "working", "snoozed", "settled"],
    orchestratorExpanded: {},
  });

  assert.deepEqual([...parentHigher.pendingKeys], ["hq0:child-pending"]);
  assert.deepEqual(parentHigher.customGroupThreads.get("vip").map((e) => e.key), ["hq0:orch-bts"]);
  assert.deepEqual(
    parentHigher.orchestratorGroupsByKey.get("hq0:orch-bts").children.map((c) => c.key),
    ["hq0:child-active"],
  );

  // Case C: mo-dxs5wk intact when parentOrch is pending AND Orchestrators is ABOVE Pending ->
  // parentOrch stays in Orchestrators, pendingChild stays visible in Pending.
  const orchAbovePending = partitionSidebarThreads({
    active: [parentOrch, pendingChild, activeChild],
    allThreads: [parentOrch, pendingChild, activeChild],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:orch-bts", "hq0:child-pending"]),
    customGroups: {
      groups: [{ id: "orchestrators", name: "Orchestrators", expanded: true }],
      assignments: { "hq0:orch-bts": "orchestrators" },
    },
    sectionOrder: ["custom:orchestrators", "pending", "everything", "working", "snoozed", "settled"],
  });

  assert.deepEqual(orchAbovePending.customGroupThreads.get("orchestrators").map((e) => e.key), ["hq0:orch-bts"]);
  assert.deepEqual([...orchAbovePending.pendingKeys], ["hq0:child-pending"]);
});

test("mo-0z1ohm: pending subthread pulls parent orchestrator into Pending, maps display groups, and highlights only the selected subthread", () => {
  const mk = (env, id, title, extra = {}) => ({
    environmentId: env,
    id,
    title,
    projectId: extra.projectId ?? "proj-bts",
    updatedAt: extra.updatedAt ?? 1000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  const parentOrch = mk("hq0", "orch-bts", "BeyondTheSkyline Orchestrator", { updatedAt: 9000 });
  const midWorker = mk("hq0", "thread:delegated-task:bts-mid", "BTS HoardDB worker", {
    updatedAt: 8700,
    lineage: { parentThreadId: "orch-bts", kind: "subagent" },
  });
  const pendingLeaf = mk("hq0", "thread:delegated-task:bts-leaf", "wire BTS update token", {
    updatedAt: 8500,
    lineage: { parentThreadId: "thread:delegated-task:bts-mid", kind: "subagent" },
  });
  const otherOrch = mk("hq0", "orch-other", "Other Orchestrator", {
    projectId: "proj-other",
    updatedAt: 8000,
  });

  // 3-level chain (orch -> intermediate worker in allThreads -> pending leaf):
  // selecting pendingLeaf sets routeKey = pendingLeaf (Vt) while upstream nn = parentOrch.
  const part = partitionSidebarThreads({
    active: [parentOrch, otherOrch],
    allThreads: [parentOrch, midWorker, pendingLeaf, otherOrch],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:thread:delegated-task:bts-leaf"]),
    customGroups: {
      groups: [{ id: "orchestrators", name: "Orchestrators", expanded: true }],
      assignments: { "hq0:orch-bts": "orchestrators", "hq0:orch-other": "orchestrators" },
    },
    sectionOrder: ["pending", "custom:orchestrators", "everything", "working", "snoozed", "settled"],
    orchestratorExpanded: {},
    routeKey: "hq0:thread:delegated-task:bts-leaf",
  });

  // parentOrch is pulled up into Pending and removed from Orchestrators; otherOrch stays in Orchestrators.
  assert.deepEqual([...part.pendingKeys], ["hq0:orch-bts"]);
  assert.deepEqual(part.customGroupThreads.get("orchestrators").map((e) => e.key), ["hq0:orch-other"]);

  const pendingOrchGrp = part.orchestratorGroupsByKey.get("hq0:orch-bts");
  assert.ok(pendingOrchGrp);
  assert.equal(pendingOrchGrp.section, "pending");
  assert.equal(pendingOrchGrp.isActive, false);
  assert.equal(pendingOrchGrp.hasActiveDescendant, true);
  assert.deepEqual(pendingOrchGrp.visibleChildren.map((c) => c.key), ["hq0:thread:delegated-task:bts-mid"]);
  assert.equal(pendingOrchGrp.visibleChildren[0].isPending, false);
  assert.equal(pendingOrchGrp.visibleChildren[0].hasPendingDescendant, true);
  assert.equal(pendingOrchGrp.visibleChildren[0].isActive, false);
  assert.equal(pendingOrchGrp.visibleChildren[0].hasActiveDescendant, true);
  assert.deepEqual(
    pendingOrchGrp.visibleChildren[0].visibleChildren.map((c) => c.key),
    ["hq0:thread:delegated-task:bts-leaf"],
  );
  assert.equal(pendingOrchGrp.visibleChildren[0].visibleChildren[0].isPending, true);
  assert.equal(pendingOrchGrp.visibleChildren[0].visibleChildren[0].isActive, true);

  // buildPendingDisplayGroups maps the child's pending request up to the promoted parent root.
  const rawPendingGroups = [
    {
      ref: { environmentId: "hq0", threadId: "thread:delegated-task:bts-leaf" },
      latestAt: 9500,
      requests: [{ id: "req-1" }],
    },
  ];
  const displayGroups = buildPendingDisplayGroups(
    rawPendingGroups,
    part.pendingKeys,
    part.orchestratorGroupsByKey,
  );
  assert.deepEqual(
    displayGroups.map((g) => ({ ref: g.ref, latestAt: g.latestAt, count: g.requests.length })),
    [{ ref: { environmentId: "hq0", threadId: "orch-bts" }, latestAt: 9500, count: 1 }],
  );

  // resolveActiveHighlightKey highlights the selected subthread (Vt), NEVER jumping to parentOrch (nn).
  assert.equal(
    resolveActiveHighlightKey("hq0:thread:delegated-task:bts-leaf", "hq0:orch-bts", part),
    "hq0:thread:delegated-task:bts-leaf",
  );
  // Falls back to nn only when Vt is not rendered anywhere in the sidebar.
  assert.equal(
    resolveActiveHighlightKey("hq0:archived-hidden-sub", "hq0:orch-other", part),
    "hq0:orch-other",
  );
});

test("mo-0z1ohm review fixes: orchestrator parent safety, buildPendingDisplayGroups title/createdAt, circular lineage, boundaries, and hover-freeze", () => {
  const mk = (env, id, title, extra = {}) => ({
    environmentId: env,
    id,
    title,
    projectId: extra.projectId ?? "proj-a",
    updatedAt: extra.updatedAt ?? 1000,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });

  // 1. Pending orchestrator whose lineage parent is another orchestrator must NOT vanish the parent.
  const parentOrch = mk("hq0", "orch-parent", "Parent Orchestrator", { updatedAt: 9000 });
  const childOrch = mk("hq0", "orch-child", "Child Orchestrator", {
    updatedAt: 8800,
    lineage: { parentThreadId: "orch-parent" },
  });
  const orchOfOrch = partitionSidebarThreads({
    active: [parentOrch, childOrch],
    allThreads: [parentOrch, childOrch],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:orch-child"]),
    customGroups: {
      groups: [{ id: "orchestrators", name: "Orchestrators", expanded: true }],
      assignments: { "hq0:orch-parent": "orchestrators", "hq0:orch-child": "orchestrators" },
    },
    sectionOrder: ["pending", "custom:orchestrators", "everything", "working", "snoozed", "settled"],
  });
  assert.deepEqual([...orchOfOrch.pendingKeys], ["hq0:orch-child"]);
  assert.deepEqual(orchOfOrch.customGroupThreads.get("orchestrators").map((e) => e.key), ["hq0:orch-parent"]);

  // 2. buildPendingDisplayGroups preserves group.title, sorts by requests[].createdAt,
  //    and excludes pending rows placed in higher sections above Pending.
  const fallbackGroups = pendingThreadGroups([
    { threadKey: "hq0:unknown-old", id: "r1", ref: { environmentId: "hq0", threadId: "unknown-old" }, title: "Older Fallback", createdAt: 1000 },
    { threadKey: "hq0:unknown-new", id: "r2", ref: { environmentId: "hq0", threadId: "unknown-new" }, title: "Newer Fallback", createdAt: 3000 },
    { threadKey: "hq0:vip-thread", id: "r3", ref: { environmentId: "hq0", threadId: "vip-thread" }, title: "VIP Higher", createdAt: 5000 },
  ]);
  const display = buildPendingDisplayGroups(
    fallbackGroups,
    new Set(["hq0:unknown-old", "hq0:unknown-new"]),
    new Map(),
  );
  assert.deepEqual(
    display.map((g) => ({ id: g.ref.threadId, title: g.title, latestAt: g.latestAt })),
    [
      { id: "unknown-new", title: "Newer Fallback", latestAt: 3000 },
      { id: "unknown-old", title: "Older Fallback", latestAt: 1000 },
    ],
  );

  // 3. Circular lineage (A <-> B) does not loop or vanish B from the sidebar.
  const cycA = mk("hq0", "cyc-a", "Cycle A", { lineage: { parentThreadId: "cyc-b" } });
  const cycB = mk("hq0", "cyc-b", "Cycle B", { lineage: { parentThreadId: "cyc-a" } });
  const cycPart = partitionSidebarThreads({
    active: [cycA, cycB],
    allThreads: [cycA, cycB],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(["hq0:cyc-a"]),
    sectionOrder: ["pending", "orchestrators", "everything", "working", "snoozed", "settled"],
  });
  assert.deepEqual([...cycPart.pendingKeys], ["hq0:cyc-a"]);
  assert.deepEqual(cycPart.active.map((t) => t.id), ["cyc-b"]);

  // 4. Ancestor boundaries: Inbox, Settled, Snoozed, Archived, Disconnected parents are NOT promoted.
  const inbox = mk("hq0", "inbox-1", "Inbox", { updatedAt: 9900 });
  const settledP = mk("hq0", "p-settled", "Settled Parent", { settledOverride: "settled" });
  const snoozedP = mk("hq0", "p-snoozed", "Snoozed Parent", { snoozed: true });
  const archivedP = mk("hq0", "p-archived", "Archived Parent", { archivedAt: "2026-12-23T00:00:00Z" });
  const offlineP = mk("offline", "p-offline", "Offline Parent");
  const cInbox = mk("hq0", "c-inbox", "Inbox child", { lineage: { parentThreadId: "inbox-1" } });
  const cSettled = mk("hq0", "c-settled", "Settled child", { lineage: { parentThreadId: "p-settled" } });
  const cSnoozed = mk("hq0", "c-snoozed", "Snoozed child", { lineage: { parentThreadId: "p-snoozed" } });
  const cArchived = mk("hq0", "c-archived", "Archived child", { lineage: { parentThreadId: "p-archived" } });
  const cOffline = mk("hq0", "c-offline", "Offline child", {
    delegatedFrom: { environmentId: "offline", threadId: "p-offline" },
  });
  const boundPart = partitionSidebarThreads({
    active: [inbox, cInbox, cSettled, cSnoozed, cArchived, cOffline],
    snoozed: [snoozedP],
    settled: [settledP],
    allThreads: [inbox, settledP, snoozedP, archivedP, offlineP, cInbox, cSettled, cSnoozed, cArchived, cOffline],
    connectedEnvironmentIds: ["hq0"],
    isSnoozed: (t) => Boolean(t.snoozed),
    pendingKeys: new Set(["hq0:c-inbox", "hq0:c-settled", "hq0:c-snoozed", "hq0:c-archived", "hq0:c-offline"]),
    sectionOrder: ["pending", "orchestrators", "everything", "working", "snoozed", "settled"],
  });
  assert.equal(boundPart.inboxKey, "hq0:inbox-1");
  assert.deepEqual(
    [...boundPart.pendingKeys].sort(),
    ["hq0:c-archived", "hq0:c-inbox", "hq0:c-offline", "hq0:c-settled", "hq0:c-snoozed"],
  );

  // 5. Hover-frozen partition preserves renderedThreadKeys with custom getKey for resolveActiveHighlightKey.
  const customGetKey = (t) => `k|${t.environmentId}|${t.id}`;
  const hzOrch = mk("hq0", "hz-orch", "Freeze Orchestrator", { updatedAt: 9000 });
  const hzChild = mk("hq0", "hz-child", "Freeze Pending Child", {
    updatedAt: 8500,
    lineage: { parentThreadId: "hz-orch", kind: "subagent" },
  });
  try {
    notifySidebarUserAction();
    const first = partitionSidebarThreads({
      active: [hzOrch],
      allThreads: [hzOrch, hzChild],
      connectedEnvironmentIds: ["hq0"],
      pendingKeys: new Set(["k|hq0|hz-child"]),
      routeKey: "k|hq0|hz-child",
      getKey: customGetKey,
    });
    setSidebarHoverFrozen(true);
    const frozen = partitionSidebarThreads({
      active: [hzOrch],
      allThreads: [hzOrch, hzChild],
      connectedEnvironmentIds: ["hq0"],
      pendingKeys: new Set(["k|hq0|hz-child"]),
      routeKey: "k|hq0|hz-child",
      getKey: customGetKey,
    });
    assert.equal(first.renderedThreadKeys.has("k|hq0|hz-child"), true);
    assert.equal(frozen.renderedThreadKeys.has("k|hq0|hz-child"), true);
    assert.equal(
      resolveActiveHighlightKey("k|hq0|hz-child", "k|hq0|hz-orch", frozen),
      "k|hq0|hz-child",
    );
  } finally {
    setSidebarHoverFrozen(false);
    notifySidebarUserAction();
  }
});

test("mo-i2ozli: per-group sort modes persist and sort by status, alphabetical, and custom order", async () => {
  const mod = await import("../src/sidebar-sections.js");
  const {
    sectionSortModesKey,
    DEFAULT_SORT_MODE,
    normaliseSectionSortModes,
    getSectionSortMode,
    setSectionSortMode,
    getThreadStatusBucket,
    applySectionSortMode,
    reorderThreadInSection,
    getSidebarState,
    createCustomGroup,
    customSectionId,
    toggleSectionMenu,
    CustomGroupCreator,
    partitionSidebarThreads,
  } = mod;

  assert.equal(DEFAULT_SORT_MODE, "custom");

  withMemoryStorage((storage) => {
    const grp = createCustomGroup("Sort Lab");
    const customSec = customSectionId(grp.id);

    // Persistence of per-group sortMode across all groups
    assert.equal(getSectionSortMode("everything"), "custom");
    assert.equal(setSectionSortMode("everything", "alphabetical"), true);
    assert.equal(setSectionSortMode("working", "status"), true);
    assert.equal(setSectionSortMode(customSec, "status"), true);
    assert.equal(setSectionSortMode("everything", "invalid-mode"), false);

    const saved = JSON.parse(globalThis.localStorage.getItem(sectionSortModesKey));
    assert.deepEqual(saved, {
      everything: "alphabetical",
      working: "status",
      [customSec]: "status",
    });

    const normalised = normaliseSectionSortModes(
      { everything: "alphabetical", bad: "status", working: "nope", [customSec]: "status" },
      [{ id: grp.id, name: "Sort Lab" }],
    );
    assert.deepEqual(normalised, { everything: "alphabetical", [customSec]: "status" });

    // Alphabetical sorting (case-insensitive + deterministic tie-break by key)
    const alphaItems = [
      { key: "env:b", title: "beta" },
      { key: "env:a2", title: "Alpha" },
      { key: "env:a1", title: "alpha" },
      { key: "env:z", title: "Zeta" },
    ];
    const alphaSorted = applySectionSortMode(alphaItems, "everything", {
      sectionSortModes: { everything: "alphabetical" },
      pinnedThreads: {},
      threadOrder: {},
      getKey: (item) => item.key,
      getThread: (item) => item,
    });
    assert.deepEqual(alphaSorted.map((i) => i.key), ["env:a1", "env:a2", "env:b", "env:z"]);

    // Status sorting priority: input required (0) > failed (1) > working (2) > done (3)
    // Secondary sort: newest status change first.
    const statusMap = new Map();
    const tDoneOld = { key: "env:done-old", title: "Done old", status: "idle", updatedAt: "2026-01-01T10:00:00Z" };
    const tDoneNew = { key: "env:done-new", title: "Done new", status: "idle", updatedAt: "2026-01-01T12:00:00Z" };
    const tWorkOld = { key: "env:work-old", title: "Work old", latestRun: { status: "running", updatedAt: "2026-01-01T10:00:00Z" } };
    const tWorkNew = { key: "env:work-new", title: "Work new", activeRunId: "r-1", statusChangedAt: "2026-01-01T13:00:00Z" };
    const tFail = { key: "env:fail", title: "Fail", latestRun: { status: "failed", updatedAt: "2026-01-01T09:00:00Z" } };
    const tInput = { key: "env:input", title: "Input", hasPendingUserInput: true, updatedAt: "2026-01-01T08:00:00Z" };
    const pendingSet = new Set(["env:input"]);

    assert.equal(getThreadStatusBucket(tInput, tInput.key, pendingSet), 0);
    assert.equal(getThreadStatusBucket(tFail, tFail.key, pendingSet), 1);
    assert.equal(getThreadStatusBucket(tWorkNew, tWorkNew.key, pendingSet), 2);
    assert.equal(getThreadStatusBucket(tDoneNew, tDoneNew.key, pendingSet), 3);

    const statusSorted = applySectionSortMode(
      [tDoneOld, tWorkOld, tFail, tDoneNew, tInput, tWorkNew],
      "working",
      {
        sectionSortModes: { working: "status" },
        pinnedThreads: {},
        threadOrder: {},
        pendingKeys: pendingSet,
        getKey: (item) => item.key,
        getThread: (item) => item,
        statusChangedMap: statusMap,
      },
    );
    assert.deepEqual(
      statusSorted.map((i) => i.key),
      ["env:input", "env:fail", "env:work-new", "env:work-old", "env:done-new", "env:done-old"],
    );

    // Custom sort mode with drag-and-drop reorder persistence
    assert.equal(setSectionSortMode("everything", "custom"), true);
    assert.equal(
      reorderThreadInSection("everything", "env:z", "env:a1", false, ["env:a1", "env:b", "env:z"]),
      true,
    );
    const customSorted = applySectionSortMode(
      [{ key: "env:a1", title: "Alpha" }, { key: "env:b", title: "Beta" }, { key: "env:z", title: "Zeta" }],
      "everything",
      {
        sectionSortModes: getSidebarState().sectionSortModes,
        pinnedThreads: {},
        threadOrder: getSidebarState().threadOrder,
        getKey: (item) => item.key,
        getThread: (item) => item,
      },
    );
    assert.deepEqual(customSorted.map((i) => i.key), ["env:z", "env:a1", "env:b"]);

    // partitionSidebarThreads applies sectionSortModes to "everything"
    const partitioned = partitionSidebarThreads({
      active: [
        { environmentId: "env", id: "t-z", title: "Zebra" },
        { environmentId: "env", id: "t-a", title: "Apple" },
      ],
      allThreads: [
        { environmentId: "env", id: "t-z", title: "Zebra" },
        { environmentId: "env", id: "t-a", title: "Apple" },
      ],
      sectionSortModes: { everything: "alphabetical" },
    });
    assert.deepEqual(partitioned.active.map((t) => t.id), ["t-a", "t-z"]);

    // Hover sort icon opens dedicated Sort by popover, and triple-dot options menu omits sort items (mo-ag3m7e)
    let stateIdx = 0;
    const states = [];
    const fakeReact = {
      useState(init) {
        const idx = stateIdx++;
        if (!(idx in states)) states[idx] = typeof init === "function" ? init() : init;
        return [states[idx], (val) => { states[idx] = typeof val === "function" ? val(states[idx]) : val; }];
      },
      useEffect() {},
      useRef(init) { return { current: init }; },
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
    };
    const jsx = (type, props, key) => ({ type, props, key });
    // Triple-dot options menu must NOT contain sort items.
    toggleSectionMenu("everything", { top: 40, right: 220, bottom: 72, left: 198 });
    stateIdx = 0;
    const optionsTree = CustomGroupCreator({ React: fakeReact, jsx });
    const optionsPopover = optionsTree.props.children;
    assert.equal(optionsPopover.props["data-t3-section-menu-kind"], "options");
    assert.equal(
      optionsPopover.props.children.some((el) => String(el.props["data-t3-menu-action"] || "").startsWith("sort-")),
      false,
    );

    // Switching directly to sort popover on same section switches kind cleanly.
    toggleSectionSortMenu("everything", { top: 40, right: 196, bottom: 72, left: 174 });
    assert.equal(getSidebarState().openMenu?.id, "everything");
    assert.equal(getSidebarState().openMenu?.kind, "sort");
    stateIdx = 0;
    const tree = CustomGroupCreator({ React: fakeReact, jsx });
    const popover = tree.props.children;
    assert.equal(popover.props["data-t3-section-menu-kind"], "sort");
    const sortAlphaBtn = popover.props.children.find((el) => el.props["data-t3-menu-action"] === "sort-alphabetical");
    const sortCustomBtn = popover.props.children.find((el) => el.props["data-t3-menu-action"] === "sort-custom");
    assert.equal(sortCustomBtn.props["aria-checked"], true);
    assert.equal(sortAlphaBtn.props["aria-checked"], false);
    sortAlphaBtn.props.onClick({ stopPropagation: () => {} });
    assert.equal(getSectionSortMode("everything"), "alphabetical");
    assert.equal(getSidebarState().openMenu, null);

    // Dragging a thread while in alphabetical or status mode switches the group to custom and keeps the dragged order
    assert.equal(reorderThreadInSection("everything", "env:b", "env:a1", false, ["env:a1", "env:b", "env:z"]), true);
    assert.equal(getSectionSortMode("everything"), "custom");
    const afterDragFromAlpha = applySectionSortMode(
      [{ key: "env:a1", title: "Alpha" }, { key: "env:b", title: "Beta" }, { key: "env:z", title: "Zeta" }],
      "everything",
      {
        sectionSortModes: getSidebarState().sectionSortModes,
        pinnedThreads: {},
        threadOrder: getSidebarState().threadOrder,
        getKey: (item) => item.key,
        getThread: (item) => item,
      },
    );
    assert.deepEqual(afterDragFromAlpha.map((i) => i.key), ["env:b", "env:a1", "env:z"]);

    setSectionSortMode("everything", "status");
    assert.equal(getSectionSortMode("everything"), "status");
    assert.equal(reorderThreadInSection("everything", "env:z", "env:b", false, ["env:b", "env:a1", "env:z"]), true);
    assert.equal(getSectionSortMode("everything"), "custom");
  });
});

test("mo-4skbyp: pending subthread omits left yellow dot and project icon while preserving pending semantics for right-side shield", () => {
  const jsx = (type, props, key) => ({ type, props, key });
  const node = {
    visibleChildren: [
      {
        key: "hq0:sub-pending-key",
        isSubagent: true,
        isPending: false,
        hasPendingDescendant: false,
        thread: { title: "Pending via pendingKeys" },
        children: [],
      },
      {
        key: "hq0:sub-pending-count",
        isSubagent: true,
        isPending: false,
        hasPendingDescendant: false,
        thread: { title: "Pending via count", pendingRequestCount: 2 },
        children: [],
      },
      {
        key: "hq0:sub-pending-flag",
        isSubagent: true,
        isPending: false,
        hasPendingDescendant: false,
        thread: { title: "Pending via flag", hasPending: true },
        children: [],
      },
      {
        key: "hq0:sub-working",
        isSubagent: true,
        isPending: false,
        hasPendingDescendant: false,
        thread: { title: "Working subthread", status: "working" },
        children: [],
      },
      {
        key: "hq0:sub-idle",
        isSubagent: true,
        isPending: false,
        hasPendingDescendant: false,
        thread: { title: "Idle subthread", status: "idle" },
        children: [],
      },
    ],
    hasSubagentToggle: false,
  };

  const tree = renderOrchestratorTree(
    jsx,
    "hq0:orch-1",
    node,
    (child) => `row:${child.key}`,
    { pendingKeys: new Set(["hq0:sub-pending-key"]) },
  );
  const items = tree.props.children.props.children;
  assert.equal(items.length, 5);

  // Pending subthreads keep data-t3-pending semantics without rendering a left yellow dot.
  for (const idx of [0, 1, 2]) {
    const el = items[idx];
    assert.equal(el.props["data-t3-pending"], "true");
    assert.match(el.props.className, /\bt3-pending-row\b/);
    assert.equal(el.props.children.props.children, `row:${node.visibleChildren[idx].key}`);
  }

  // Non-pending subthreads (working / idle) are unaffected.
  for (const idx of [3, 4]) {
    const el = items[idx];
    assert.equal(el.props["data-t3-pending"], undefined);
    assert.doesNotMatch(el.props.className, /\bt3-pending-row\b/);
    assert.equal(el.props.children.props.children, `row:${node.visibleChildren[idx].key}`);
  }

  // Verify shouldSuppressSubagentPending only suppresses when a pending descendant is visible:
  // 1. Collapsed parent (no visibleChildren) keeps its shield.
  assert.equal(
    shouldSuppressSubagentPending(
      { key: "hq0:orch", children: [{ key: "hq0:c1", isPending: true }], visibleChildren: [] },
      new Set(["hq0:c1"]),
    ),
    false,
  );
  // 2. Expanded parent with only an idle visible child (pending child behind "Show more") keeps its shield.
  assert.equal(
    shouldSuppressSubagentPending(
      {
        key: "hq0:orch",
        children: [
          { key: "hq0:idle", isPending: false, hasPendingDescendant: false, thread: { title: "Idle" }, visibleChildren: [] },
          { key: "hq0:hidden-pending", isPending: true, hasPendingDescendant: false, thread: { title: "Hidden pending" }, visibleChildren: [] },
        ],
        visibleChildren: [
          { key: "hq0:idle", isPending: false, hasPendingDescendant: false, thread: { title: "Idle" }, visibleChildren: [] },
        ],
      },
      new Set(["hq0:hidden-pending"]),
    ),
    false,
  );
  // 3. Expanded parent with a directly pending visible child suppresses its own shield.
  assert.equal(
    shouldSuppressSubagentPending(
      {
        key: "hq0:orch",
        visibleChildren: [
          { key: "hq0:c-approvals", isPending: false, thread: { hasPendingApprovals: true }, visibleChildren: [] },
        ],
      },
      new Set(),
    ),
    true,
  );
  // 4. Depth-2 nested tree: orch -> A (visible, expanded) -> B (visible, pending).
  //    Both orch and A suppress their inherited shield so only B displays the right-side shield.
  const depth2B = { key: "hq0:b", isPending: true, hasPendingDescendant: false, thread: { hasPendingUserInput: true }, visibleChildren: [] };
  const depth2A = { key: "hq0:a", isPending: false, hasPendingDescendant: true, thread: { pendingSubagentRequest: { id: "r1" } }, children: [depth2B], visibleChildren: [depth2B] };
  const depth2Orch = { key: "hq0:orch", isPending: false, hasPendingDescendant: true, thread: { pendingSubagentRequest: { id: "r1" } }, children: [depth2A], visibleChildren: [depth2A] };
  assert.equal(shouldSuppressSubagentPending(depth2B, new Set(["hq0:b"])), false);
  assert.equal(shouldSuppressSubagentPending(depth2A, new Set(["hq0:b"])), true);
  assert.equal(shouldSuppressSubagentPending(depth2Orch, new Set(["hq0:b"])), true);

  // 5. Depth-2 with A collapsed: A keeps its shield, orch suppresses to avoid duplicate.
  const collapsedA = { key: "hq0:a", isPending: false, hasPendingDescendant: true, thread: { pendingSubagentRequest: { id: "r1" } }, children: [depth2B], visibleChildren: [] };
  const collapsedOrch = { key: "hq0:orch", isPending: false, hasPendingDescendant: true, thread: { pendingSubagentRequest: { id: "r1" } }, children: [collapsedA], visibleChildren: [collapsedA] };
  assert.equal(shouldSuppressSubagentPending(collapsedA, new Set(["hq0:b"])), false);
  assert.equal(shouldSuppressSubagentPending(collapsedOrch, new Set(["hq0:b"])), true);

  // Verify build-assets.py wires shouldSuppressSubagentPending for both parents and nested children,
  // omits sub-item project icon in slim mode, and displays right-side approval/input shield on sub-items.
  const buildAssetsSrc = readFileSync(new URL("../src/build-assets.py", import.meta.url), "utf8");
  assert.match(buildAssetsSrc, /trialSuppressSubagentPending&&x\.pendingSubagentRequest/);
  assert.match(buildAssetsSrc, /shouldSuppressSubagentPending\(child,trialAllPendingKeys\)/);
  assert.match(buildAssetsSrc, /f=o\|\|e\.trialRowIcon===null\?null:/);
  assert.match(buildAssetsSrc, /e\.trialRowIcon===null&&Ee&&\(Ee\.icon===`approval`\|\|Ee\.icon===`input`\|\|Ee\.icon===`action`\)/);
  const cssSrc = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");
  assert.doesNotMatch(cssSrc, /\.t3-pending-indicator/);
});

test("mo-7cd6z7: Move to group submenu, Orchestrators standard group auto-seed once, and massive searchable line-art icon picker", () => {
  withMemoryStorage(() => {
    // 1. Orchestrators is seeded ONCE as a normal standard custom group (custom:orchestrators).
    const initialGroups = getSidebarState().customGroups.groups;
    assert.equal(initialGroups.some((g) => g.id === ORCHESTRATORS_GROUP_ID && g.name === "Orchestrators"), true);
    assert.equal(ORCHESTRATORS_SECTION_ID, "custom:orchestrators");

    const orch1 = { environmentId: "hq0", id: "o1", title: "Alpha Orchestrator", updatedAt: 5000, archivedAt: null, settledOverride: null };
    const orch2 = { environmentId: "hq0", id: "o2", title: "Beta Orchestrator", updatedAt: 4000, archivedAt: null, settledOverride: null };
    const regular = { environmentId: "hq0", id: "r1", title: "Regular Task", updatedAt: 3000, archivedAt: null, settledOverride: null };

    // First run seeds existing orchestrators into Orchestrators once; ignores regular threads.
    assert.equal(autoSeedOrchestratorThreads([orch1, regular]), true);
    assert.equal(getSidebarState().customGroups.assignments["hq0:o1"], ORCHESTRATORS_GROUP_ID);
    assert.equal(getSidebarState().customGroups.assignments["hq0:r1"], undefined);

    // Moving an orchestrator out to another group or Everything else is respected permanently.
    const games = createCustomGroup("Games", { icon: "minecraft-creeper" });
    assert.equal(assignThreadToCustomGroup("hq0:o1", games.id), true);
    assert.equal(getSidebarState().customGroups.assignments["hq0:o1"], games.id);
    // Re-running autoSeedOrchestratorThreads does NOT force o1 back, and DOES seed newly created o2 once.
    assert.equal(autoSeedOrchestratorThreads([orch1, orch2, regular]), true);
    assert.equal(getSidebarState().customGroups.assignments["hq0:o1"], games.id);
    assert.equal(getSidebarState().customGroups.assignments["hq0:o2"], ORCHESTRATORS_GROUP_ID);

    // Removing o2 from Orchestrators back to Everything else is also respected permanently across reload.
    assert.equal(unassignThreadFromCustomGroup("hq0:o2"), true);
    reloadSidebarState();
    assert.equal(autoSeedOrchestratorThreads([orch1, orch2, regular]), false);
    assert.equal(getSidebarState().customGroups.assignments["hq0:o2"], undefined);

    // Moving a regular thread INTO Orchestrators works just like any standard group.
    assert.equal(assignThreadToCustomGroup("hq0:r1", ORCHESTRATORS_GROUP_ID), true);
    assert.equal(getSidebarState().customGroups.assignments["hq0:r1"], ORCHESTRATORS_GROUP_ID);

    // 2. Right-click "Move to group" context menu submenu:
    //    - Filters out upstream group/groups/ungroup and pin/unpin.
    //    - Marks current group with ✓ and disabled: true.
    //    - Includes "Everything else (remove from group)" when already in a group.
    const baseItems = [
      { id: "pin", label: "Pin" },
      { id: "group", label: "Add to group…" },
      { id: "groups", label: "Move to group" },
      { id: "ungroup", label: "Remove from group" },
      { id: "rename", label: "Rename" },
    ];
    const menuInGames = appendCustomGroupContextMenu(baseItems, "hq0:o1", { sectionId: customSectionId(games.id) });
    assert.equal(menuInGames.some((i) => i.id === "group" || i.id === "groups" || i.id === "ungroup"), false);
    const moveSub = menuInGames.find((i) => i.id === "trial:move-to-group");
    assert.ok(moveSub && Array.isArray(moveSub.children));
    assert.equal(moveSub.label, "Move to group");
    const gamesChoice = moveSub.children.find((c) => c.id === `trial:move-to-group:${games.id}`);
    assert.equal(gamesChoice.disabled, true);
    assert.match(gamesChoice.label, /✓ Games/);
    const orchChoice = moveSub.children.find((c) => c.id === `trial:move-to-group:${ORCHESTRATORS_GROUP_ID}`);
    assert.equal(orchChoice.disabled, false);
    assert.equal(orchChoice.label, "Orchestrators");
    assert.ok(moveSub.children.some((c) => c.id === "trial:unassign-custom-group"));

    // Inbox never gets "Move to group".
    const inboxMenu = appendCustomGroupContextMenu(baseItems, "hq0:inbox", { isInbox: true });
    assert.equal(inboxMenu.some((i) => i.id === "trial:move-to-group"), false);

    // Deleting Orchestrators group stays deleted after reload (never re-seeded).
    assert.equal(deleteCustomGroup(ORCHESTRATORS_GROUP_ID), true);
    reloadSidebarState();
    assert.equal(getSidebarState().customGroups.groups.some((g) => g.id === ORCHESTRATORS_GROUP_ID), false);
    assert.equal(autoSeedOrchestratorThreads([orch1, orch2]), false);

    // 3. Massive searchable line-art icon pack (1,700+ Lucide + custom Minecraft line-art icons).
    assert.ok(CUSTOM_GROUP_ICONS.length > 1700);
    assert.ok(GROUP_ICON_CATEGORIES.length >= 8);
    const mcHits = searchGroupIcons("minecraft", "all", 20);
    const mcIds = mcHits.map((i) => i.id);
    for (const id of ["minecraft-creeper", "minecraft-pickaxe", "minecraft-block", "minecraft-sword", "minecraft-chest"]) {
      assert.ok(mcIds.includes(id), `expected Minecraft icon ${id} in search results`);
    }
    assert.ok(searchGroupIcons("video", "all", 20).length > 0);
    assert.ok(searchGroupIcons("server", "all", 20).length > 0);
    assert.ok(searchGroupIcons("", "games", 40).length > 0);
    assert.ok(searchGroupIcons("", "ai", 40).length > 0);
    assert.equal(getGroupIconId(customSectionId(games.id)), "minecraft-creeper");

    // Verify patch-pending.py passes (c, x.value.slice(20)) in correct argument order.
    const patchPendingSrc = readFileSync(new URL("../src/patch-pending.py", import.meta.url), "utf8");
    assert.match(patchPendingSrc, /assignThreadToCustomGroup\(c,x\.value\.slice\(20\)\)/);
  });
});

test("mo-7cd6z7 R1 regression 1: appendCustomGroupContextMenu recursively filters Organize submenu and drops/flattens 0- or 1-item Organize", () => {
  withMemoryStorage(() => {
    // 0 surviving items inside Organize -> drop Organize completely.
    const onlyBlockedOrganize = [
      {
        id: "organize",
        label: "Organize",
        children: [
          { id: "pin", label: "Pin" },
          { id: "group", label: "Add to group" },
          { id: "groups", label: "Move to group" },
          { id: "ungroup", label: "Remove from group" },
        ],
      },
      { id: "delete", label: "Delete" },
    ];
    const res0 = appendCustomGroupContextMenu(onlyBlockedOrganize, "hq0:t1", { sectionId: "everything" });
    assert.equal(res0.some((i) => i.id === "organize"), false);
    assert.equal(res0.some((i) => i.id === "delete"), true);

    // 1 surviving item inside Organize -> flatten that item to top level.
    const oneSurvivingOrganize = [
      {
        id: "organize",
        label: "Organize",
        children: [
          { id: "unpin", label: "Unpin" },
          { id: "group", label: "Add to group" },
          { id: "rename", label: "Rename" },
        ],
      },
    ];
    const res1 = appendCustomGroupContextMenu(oneSurvivingOrganize, "hq0:t1", { sectionId: "everything" });
    assert.equal(res1.some((i) => i.id === "organize"), false);
    assert.equal(res1.some((i) => i.id === "rename"), true);

    // 2 surviving items inside Organize -> keep Organize with only surviving children.
    const twoSurvivingOrganize = [
      {
        id: "organize",
        label: "Organize",
        children: [
          { id: "group", label: "Add to group" },
          { id: "rename", label: "Rename" },
          { id: "archive", label: "Archive" },
        ],
      },
    ];
    const res2 = appendCustomGroupContextMenu(twoSurvivingOrganize, "hq0:t1", { sectionId: "everything" });
    const org = res2.find((i) => i.id === "organize");
    assert.ok(org);
    assert.deepEqual(org.children.map((c) => c.id), ["rename", "archive"]);
  });
});

test("mo-7cd6z7 R1 regression 2: autoSeedOrchestratorThreads re-reads localStorage so other windows' groups and assignments are preserved", () => {
  withMemoryStorage((store) => {
    // Window A has only the initial Orchestrators group in memory.
    assert.deepEqual(getSidebarState().customGroups.groups.map((g) => g.id), [ORCHESTRATORS_GROUP_ID]);

    // Window B creates a "Games" group and assigns hq0:t-game -> games directly in localStorage.
    const storedByOtherWindow = {
      groups: [
        { id: ORCHESTRATORS_GROUP_ID, name: "Orchestrators", expanded: true, icon: "network" },
        { id: "grp-other-win", name: "Games", expanded: true, icon: "minecraft-creeper" },
      ],
      assignments: {
        "hq0:t-game": "grp-other-win",
      },
    };
    store.set(customGroupsKey, JSON.stringify(storedByOtherWindow));

    // Window A now seeds a newly seen orchestrator without reloading state first.
    const newOrch = { environmentId: "hq0", id: "o-new", title: "Gamma Orchestrator", updatedAt: 5000, archivedAt: null, settledOverride: null };
    assert.equal(autoSeedOrchestratorThreads([newOrch]), true);

    const persisted = JSON.parse(store.get(customGroupsKey));
    assert.equal(persisted.groups.some((g) => g.id === "grp-other-win" && g.name === "Games"), true);
    assert.equal(persisted.assignments["hq0:t-game"], "grp-other-win");
    assert.equal(persisted.assignments["hq0:o-new"], ORCHESTRATORS_GROUP_ID);
  });
});

test("mo-7cd6z7 R1 regression 3: assigning or removing a snoozed/settled orchestrator marks it seen so waking never forces it back into Orchestrators", () => {
  withMemoryStorage(() => {
    const games = createCustomGroup("Games", { icon: "gamepad-2" });
    const snoozedOrch = { environmentId: "hq0", id: "o-snoozed", title: "Snoozed Orchestrator", updatedAt: 5000, archivedAt: null, settledOverride: null };
    const settledOrch = { environmentId: "hq0", id: "o-settled", title: "Settled Orchestrator", updatedAt: 4000, archivedAt: null, settledOverride: "settled" };

    // While snoozed/settled, auto-seed skips them and does not mark them seen.
    assert.equal(autoSeedOrchestratorThreads([snoozedOrch, settledOrch], { isSnoozed: (t) => t.id === "o-snoozed" }), false);

    // User manually assigns snoozedOrch to Orchestrators then removes it while still snoozed.
    assert.equal(assignThreadToCustomGroup("hq0:o-snoozed", ORCHESTRATORS_GROUP_ID), true);
    assert.equal(unassignThreadFromCustomGroup("hq0:o-snoozed"), true);

    // User manually assigns settledOrch to Games while settled.
    assert.equal(assignThreadToCustomGroup("hq0:o-settled", games.id), true);

    // Now both wake up (no longer snoozed/settled): autoSeed must NOT force either back into Orchestrators.
    const awakeSettled = { ...settledOrch, settledOverride: null };
    assert.equal(autoSeedOrchestratorThreads([snoozedOrch, awakeSettled]), false);
    assert.equal(getSidebarState().customGroups.assignments["hq0:o-snoozed"], undefined);
    assert.equal(getSidebarState().customGroups.assignments["hq0:o-settled"], games.id);
  });
});

test("mo-7cd6z7 R1 regression 4: seeding Orchestrators preserves legacy t3code:sidebar:orchestrator-expanded=false", () => {
  withMemoryStorage((store) => {
    store.clear();
    store.set(legacyOrchestratorExpandedKey, JSON.stringify(false));
    reloadSidebarState();
    const orchGroup = getSidebarState().customGroups.groups.find((g) => g.id === ORCHESTRATORS_GROUP_ID);
    assert.ok(orchGroup);
    assert.equal(orchGroup.expanded, false);
  });
});

test("mo-7cd6z7 R1 regression 5: pressing Escape in icon picker or New group modal resets icon search, category, and limit state", () => {
  withMemoryStorage(() => {
    const prevDocument = globalThis.document;
    const keydownListeners = new Set();
    const fakeBody = { nodeName: "BODY" };
    globalThis.document = {
      body: fakeBody,
      documentElement: fakeBody,
      addEventListener(type, fn) {
        if (type === "keydown") keydownListeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === "keydown") keydownListeners.delete(fn);
      },
      querySelector() {
        return null;
      },
    };
    try {
      const states = [];
      let stateIdx = 0;
      const cleanups = [];
      const fakeReact = {
        useState(init) {
          const i = stateIdx++;
          if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
          return [states[i], (val) => { states[i] = typeof val === "function" ? val(states[i]) : val; }];
        },
        useRef(init) {
          return { current: init };
        },
        useEffect(fn) {
          const cleanup = fn();
          if (typeof cleanup === "function") cleanups.push(cleanup);
        },
      };
      const jsx = (type, props, key) => ({ type, props, key });
      const portalCalls = [];
      const fakeCreatePortal = (node, target) => {
        portalCalls.push({ node, target });
        return { $$portal: true, node, target };
      };
      const render = () => {
        while (cleanups.length) cleanups.pop()();
        stateIdx = 0;
        portalCalls.length = 0;
        return CustomGroupCreator({ React: fakeReact, jsx, createPortal: fakeCreatePortal });
      };
      const findNodes = (node, predicate, out = []) => {
        if (!node || typeof node !== "object") return out;
        if (Array.isArray(node)) {
          for (const item of node) findNodes(item, predicate, out);
          return out;
        }
        if (predicate(node)) out.push(node);
        if (node.props?.children) findNodes(node.props.children, predicate, out);
        return out;
      };

      const grp = createCustomGroup("Ops", { icon: "folder" });

      // 1. Open icon picker modal, change search query and category, then press Escape.
      openIconPickerForCustomGroup(grp.id);
      render();
      const searchInput1 = findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-search"] === "true")[0];
      const gamesCat1 = findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-category"] === "games")[0];
      assert.ok(searchInput1 && gamesCat1);
      searchInput1.props.onChange({ target: { value: "minecraft" } });
      gamesCat1.props.onClick({ stopPropagation() {} });
      render();
      assert.equal(findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-search"] === "true")[0].props.value, "minecraft");

      for (const listener of [...keydownListeners]) {
        listener({ key: "Escape", preventDefault() {}, stopPropagation() {} });
      }
      assert.equal(getSidebarState().iconPickerGroupId, null);

      // Reopen icon picker -> search query and category must be reset to "" and "popular".
      openIconPickerForCustomGroup(grp.id);
      render();
      const searchInput2 = findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-search"] === "true")[0];
      const popularCat2 = findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-category"] === "popular")[0];
      assert.equal(searchInput2.props.value, "");
      assert.match(popularCat2.props.className, /t3-icon-picker-cat-btn-active/);
      closeIconPickerForCustomGroup();

      // 2. Open New group modal, change draft, search query, and category, then press Escape.
      states[0] = true;
      render();
      const createSearch1 = findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-search"] === "true")[0];
      const createAiCat1 = findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-category"] === "ai")[0];
      const nameInput1 = findNodes(portalCalls[0].node, (n) => n.props?.className === "t3-custom-group-input")[0];
      assert.ok(createSearch1 && createAiCat1 && nameInput1);
      nameInput1.props.onChange({ target: { value: "Temp Group" } });
      createSearch1.props.onChange({ target: { value: "brain" } });
      createAiCat1.props.onClick({ stopPropagation() {} });
      render();
      for (const listener of [...keydownListeners]) {
        listener({ key: "Escape", preventDefault() {}, stopPropagation() {} });
      }
      assert.equal(states[0], false);

      // Reopen New group modal -> draft, search query, and category must all be reset.
      states[0] = true;
      render();
      const createSearch2 = findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-search"] === "true")[0];
      const createPopularCat2 = findNodes(portalCalls[0].node, (n) => n.props?.["data-t3-icon-category"] === "popular")[0];
      const nameInput2 = findNodes(portalCalls[0].node, (n) => n.props?.className === "t3-custom-group-input")[0];
      assert.equal(nameInput2.props.value, "");
      assert.equal(createSearch2.props.value, "");
      assert.match(createPopularCat2.props.className, /t3-icon-picker-cat-btn-active/);
    } finally {
      globalThis.document = prevDocument;
    }
  });
});

test("mo-7cd6z7 R1 minor cleanups: all category icon IDs exist in ICON_SHAPES and context-menu move clears built-in section pin", () => {
  for (const [cat, ids] of Object.entries(CATEGORY_ICON_IDS)) {
    for (const id of ids) {
      assert.ok(id in ICON_SHAPES, `Category ${cat} references missing icon ID: ${id}`);
    }
  }
  withMemoryStorage(() => {
    const games = createCustomGroup("Games", { icon: "gamepad-2" });
    assert.equal(pinThreadInGroup("everything", "hq0:t-pin"), true);
    assert.equal(isThreadPinnedInGroup("everything", "hq0:t-pin"), true);
    assert.equal(assignThreadToCustomGroup("hq0:t-pin", games.id), true);
    assert.equal(isThreadPinnedInGroup("everything", "hq0:t-pin"), false);
  });
});

test("mo-o57gki: entering/exiting multi-select mode, toggling checkboxes, Clear button, and Esc key", () => {
  withMemoryStorage(() => {
    const jsx = (type, props, key) => ({ type, props, key });

    // Inactive by default.
    assert.equal(isMultiSelectMode(), false);
    assert.deepEqual(getSelectedThreadKeys(), []);
    assert.equal(getSelectedThreadCount(), 0);

    // Enter multi-select mode with first thread selected.
    assert.equal(enterMultiSelectMode("hq0:t1"), true);
    assert.equal(isMultiSelectMode(), true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t1"]);
    assert.equal(isThreadSelected("hq0:t1"), true);
    assert.equal(isThreadSelected("hq0:t2"), false);

    // Clicking checkbox on another thread toggles it into selection without bubbling.
    let stopped = false;
    let prevented = false;
    const cb2 = threadSelectionCheckbox(jsx, "hq0:t2", isThreadSelected("hq0:t2"));
    assert.ok(cb2);
    assert.equal(cb2.props["aria-checked"], false);
    cb2.props.onClick({
      stopPropagation() { stopped = true; },
      preventDefault() { prevented = true; },
    });
    assert.equal(stopped, true);
    assert.equal(prevented, true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t1", "hq0:t2"]);
    assert.equal(getSelectedThreadCount(), 2);

    // Checked checkbox renders checkmark svg and aria-checked=true.
    const cb2Checked = threadSelectionCheckbox(jsx, "hq0:t2", isThreadSelected("hq0:t2"));
    assert.equal(cb2Checked.props["aria-checked"], true);
    assert.match(cb2Checked.props.className, /t3-thread-select-checkbox-checked/);

    // Toolbar shows "2 selected" and Clear button exits multi-select mode.
    const toolbar = multiSelectToolbarRow(jsx, getSelectedThreadCount());
    assert.ok(toolbar);
    assert.equal(toolbar.props["data-t3-multi-select-toolbar"], "true");
    assert.equal(toolbar.props.children[0].props.children, "2 selected");
    const clearBtn = toolbar.props.children[1];
    clearBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
    assert.equal(isMultiSelectMode(), false);
    assert.deepEqual(getSelectedThreadKeys(), []);

    // Deselecting the last selected thread auto-exits multi-select mode.
    enterMultiSelectMode("hq0:t1");
    selectThreadKey("hq0:t2");
    assert.equal(deselectThreadKey("hq0:t1"), true);
    assert.equal(isMultiSelectMode(), true);
    assert.equal(deselectThreadKey("hq0:t2"), true);
    assert.equal(isMultiSelectMode(), false);

    // Esc key exits multi-select mode via handleMultiSelectKeyDown (unless inside an input or menu).
    enterMultiSelectMode("hq0:t3");
    let escPrevented = false;
    assert.equal(handleMultiSelectKeyDown({
      key: "Escape",
      target: { tagName: "INPUT" },
      preventDefault() { escPrevented = true; },
    }), false);
    assert.equal(isMultiSelectMode(), true);
    assert.equal(handleMultiSelectKeyDown({
      key: "Escape",
      target: { tagName: "DIV" },
      preventDefault() { escPrevented = true; },
    }), true);
    assert.equal(escPrevented, true);
    assert.equal(isMultiSelectMode(), false);

    // toggleThreadSelected works for toggling in and out.
    enterMultiSelectMode("hq0:t4");
    assert.equal(toggleThreadSelected("hq0:t5"), true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t4", "hq0:t5"]);
    assert.equal(toggleThreadSelected("hq0:t5"), false);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t4"]);
    assert.equal(clearThreadSelection(), true);
    assert.equal(isMultiSelectMode(), false);
  });
});

test("mo-o57gki: multi-select UI injects sticky toolbar, row checkboxes, and leaves normal mode unchanged", () => {
  withMemoryStorage(() => {
    const jsx = (type, props, key) => ({ type, props, key });
    const fakeReact = {
      cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
      createElement: (type, props, ...children) => ({
        type,
        props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children },
        key: props?.key ?? null,
      }),
    };

    const header = (key) => ({ key, props: { className: "base" } });
    const row = (key) => ({ key, props: {} });
    const inboxRow = { key: "trial-inbox-row", props: { className: "t3-inbox-row" } };

    // When multi-select mode is inactive: no toolbar, --t3-multiselect-offset is 0px, no checkbox on rows.
    const stateOff = getSidebarState();
    const orderedOff = orderSidebarSections(
      fakeReact,
      [inboxRow, header("everything-else-header"), row("e1")],
      stateOff.order,
      stateOff.pinnedGroups,
      stateOff.customGroups.groups,
    );
    assert.equal(orderedOff.some((el) => el?.key === "t3-multi-select-toolbar"), false);
    const hdrOff = orderedOff.find((el) => el?.key === "everything-else-header");
    assert.equal(hdrOff.props.style["--t3-multiselect-offset"], "0px");
    const wrappedOff = threadDragWrap(jsx, "hq0:t1", "row-child", { sectionId: "everything" });
    assert.equal(wrappedOff.props["data-t3-thread-selected"], undefined);
    assert.equal(Array.isArray(wrappedOff.props.children), false);

    // When multi-select mode is active: sticky toolbar inserted after Inbox, --t3-multiselect-offset set, rows get checkboxes.
    enterMultiSelectMode("hq0:t1");
    const stateOn = getSidebarState();
    const orderedOn = orderSidebarSections(
      fakeReact,
      [inboxRow, header("everything-else-header"), row("e1")],
      stateOn.order,
      stateOn.pinnedGroups,
      stateOn.customGroups.groups,
    );
    assert.equal(orderedOn[0].key, "trial-inbox-row");
    assert.equal(orderedOn[1].key, "t3-multi-select-toolbar");
    const hdrOn = orderedOn.find((el) => el?.key === "everything-else-header");
    assert.equal(hdrOn.props.style["--t3-multiselect-offset"], "var(--t3-multiselect-height, 2rem)");

    const wrappedSelected = threadDragWrap(jsx, "hq0:t1", "row-child", { sectionId: "everything" });
    assert.equal(wrappedSelected.props["data-t3-thread-selected"], "true");
    assert.match(wrappedSelected.props.className, /t3-thread-selectable/);
    assert.match(wrappedSelected.props.className, /t3-thread-selected/);
    assert.equal(Array.isArray(wrappedSelected.props.children), true);
    assert.equal(wrappedSelected.props.children[0].props["data-t3-thread-select-checkbox"], "hq0:t1");

    const wrappedUnselected = threadDragWrap(jsx, "hq0:t2", "row-child", { sectionId: "everything" });
    assert.equal(wrappedUnselected.props["data-t3-thread-selected"], "false");
    assert.match(wrappedUnselected.props.className, /t3-thread-selectable/);
    assert.doesNotMatch(wrappedUnselected.props.className, /t3-thread-selected/);
    assert.equal(wrappedUnselected.props.children[0].props["data-t3-thread-select-checkbox"], "hq0:t2");

    // Inbox row never renders a selection checkbox.
    const inboxWrapped = threadDragWrap(jsx, "hq0:inbox", "inbox-child", { sectionId: "inbox" });
    assert.equal(Array.isArray(inboxWrapped.props.children), false);

    exitMultiSelectMode();
  });
});

test("mo-o57gki: bulk drag-and-drop moves all selected threads into a custom group or out to Everything else", () => {
  withMemoryStorage(() => {
    const jsx = (type, props, key) => ({ type, props, key });
    const grp = createCustomGroup("Ops");
    const grpSec = customSectionId(grp.id);

    const makeDragTransfer = () => {
      const data = new Map();
      return {
        effectAllowed: "",
        dropEffect: "",
        get types() { return [...data.keys()]; },
        setData(k, v) { data.set(k, String(v)); },
        getData(k) { return data.get(k) ?? ""; },
        setDragImage() {},
      };
    };

    // Enter multi-select with 3 selected threads.
    enterMultiSelectMode("hq0:t1");
    selectThreadKey("hq0:t2");
    selectThreadKey("hq0:t3");

    // Start drag on a selected thread -> carries all 3 keys via bulkThreadDragType.
    const dt = makeDragTransfer();
    const rowEl = threadDragWrap(jsx, "hq0:t2", "child", { sectionId: "everything" });
    const dragStartTarget = { dataset: {} };
    rowEl.props.onDragStart({
      dataTransfer: dt,
      currentTarget: dragStartTarget,
      stopPropagation() {},
    });
    assert.deepEqual(JSON.parse(dt.getData(bulkThreadDragType)), ["hq0:t1", "hq0:t2", "hq0:t3"]);

    // Drop onto custom group header -> all 3 threads assigned to Ops in one operation.
    const headerNode = sectionDragWrap(jsx, grpSec, "Ops header", { pinned: false, customGroupId: grp.id });
    const headerTarget = { dataset: {} };
    headerNode.props.onDragOver({
      dataTransfer: dt,
      currentTarget: headerTarget,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(headerTarget.dataset.t3ThreadDrop, "into");
    assert.equal(headerTarget.dataset.t3ThreadDropCount, "3");
    headerNode.props.onDrop({
      dataTransfer: dt,
      currentTarget: headerTarget,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(getSidebarState().customGroups.assignments["hq0:t1"], grp.id);
    assert.equal(getSidebarState().customGroups.assignments["hq0:t2"], grp.id);
    assert.equal(getSidebarState().customGroups.assignments["hq0:t3"], grp.id);

    // Drop all 3 threads out to "everything" -> unassigns all 3 and invokes native drop handler per thread.
    const nativeDrops = [];
    setNativeThreadDropHandler((key, sectionId) => nativeDrops.push({ key, sectionId }));
    try {
      const evHeader = sectionDragWrap(jsx, "everything", "Everything else", { pinned: false });
      const evTarget = { dataset: {} };
      evHeader.props.onDrop({
        dataTransfer: dt,
        currentTarget: evTarget,
        preventDefault() {},
        stopPropagation() {},
      });
      assert.equal(getSidebarState().customGroups.assignments["hq0:t1"], undefined);
      assert.equal(getSidebarState().customGroups.assignments["hq0:t2"], undefined);
      assert.equal(getSidebarState().customGroups.assignments["hq0:t3"], undefined);
      assert.deepEqual(nativeDrops, [
        { key: "hq0:t1", sectionId: "everything" },
        { key: "hq0:t2", sectionId: "everything" },
        { key: "hq0:t3", sectionId: "everything" },
      ]);
    } finally {
      setNativeThreadDropHandler(null);
    }

    // Dragging an UNSELECTED thread while in multi-select mode drags only that single thread.
    const dtSingle = makeDragTransfer();
    const unselectedRow = threadDragWrap(jsx, "hq0:t-solo", "child", { sectionId: "everything" });
    unselectedRow.props.onDragStart({
      dataTransfer: dtSingle,
      currentTarget: { dataset: {} },
      stopPropagation() {},
    });
    assert.equal(dtSingle.getData(bulkThreadDragType), "");
    unselectedRow.props.onDragEnd();
    assert.equal(performBulkThreadDropIntoSection(["hq0:t-solo"], grpSec), true);
    assert.equal(getSidebarState().customGroups.assignments["hq0:t-solo"], grp.id);
    assert.equal(getSidebarState().customGroups.assignments["hq0:t1"], undefined);

    // Bulk drop into empty custom group row also works.
    const grp2 = createCustomGroup("Staging");
    const dtBulk2 = makeDragTransfer();
    rowEl.props.onDragStart({
      dataTransfer: dtBulk2,
      currentTarget: { dataset: {} },
      stopPropagation() {},
    });
    const emptyRow = customGroupEmptyRow(jsx, grp2.id);
    emptyRow.props.onDrop({
      dataTransfer: dtBulk2,
      currentTarget: { dataset: {} },
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(getSidebarState().customGroups.assignments["hq0:t1"], grp2.id);
    assert.equal(getSidebarState().customGroups.assignments["hq0:t2"], grp2.id);
    assert.equal(getSidebarState().customGroups.assignments["hq0:t3"], grp2.id);

    exitMultiSelectMode();
  });
});

test("mo-o57gki: bulk right-click context menu items and executeBulkContextMenuAction", async () => {
  const prevStorage = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  reloadSidebarState();
  try {
    const ops = createCustomGroup("Ops");
    const opsSec = customSectionId(ops.id);
    moveSection(opsSec, "pending", true);
    const baseMenu = [
      { id: "pin", label: "Pin" },
      { id: "rename", label: "Rename" },
      { id: "snooze", label: "Snooze", children: [{ id: "snooze:1h", label: "For 1 hour" }] },
      { id: "settle", label: "Settle" },
      { id: "archive", label: "Archive" },
    ];

    // 1. Inactive mode: single-thread menu gets "Select" appended; Inbox does NOT.
    const singleMenu = appendCustomGroupContextMenu(baseMenu, "hq0:t1", { sectionId: "everything" });
    assert.equal(singleMenu[singleMenu.length - 1].id, "trial:select");
    assert.equal(singleMenu[singleMenu.length - 1].label, "Select");
    const inboxMenu = appendCustomGroupContextMenu(baseMenu, "hq0:inbox", { sectionId: "inbox" });
    assert.equal(inboxMenu.some((i) => i.id === "trial:select"), false);

    // 2. Clicking "trial:select" via executeBulkContextMenuAction enters multi-select mode.
    assert.equal(await executeBulkContextMenuAction("trial:select", { threadKey: "hq0:t1" }), true);
    assert.equal(isMultiSelectMode(), true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t1"]);

    // 3. Right-clicking an unselected thread while in multi-select mode offers "Select" + "Clear selection (1)" + single-thread items.
    const unselectedMenu = appendCustomGroupContextMenu(baseMenu, "hq0:t2", { sectionId: "everything" });
    assert.equal(unselectedMenu[0].id, "trial:select");
    assert.equal(unselectedMenu[1].id, "trial:clear-selection");
    assert.equal(unselectedMenu[1].label, "Clear selection (1)");
    assert.equal(unselectedMenu.some((i) => i.id === "rename"), true);

    // Select t2 as well.
    assert.equal(await executeBulkContextMenuAction("trial:select", { threadKey: "hq0:t2" }), true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t1", "hq0:t2"]);

    // 4. Right-clicking a selected thread shows bulk actions for all 2 selected threads.
    const bulkMenu = appendCustomGroupContextMenu(baseMenu, "hq0:t1", { sectionId: "everything" });
    const bulkIds = bulkMenu.map((i) => i.id);
    assert.ok(bulkIds.includes("trial:deselect"));
    assert.ok(bulkIds.includes("trial:clear-selection"));
    assert.ok(bulkIds.includes("trial:bulk-pin-in-group"));
    assert.ok(bulkIds.includes("trial:bulk-move-to-group"));
    assert.ok(bulkIds.includes("trial:bulk-snooze"));
    assert.ok(bulkIds.includes("trial:bulk-settle"));
    assert.ok(bulkIds.includes("trial:bulk-archive"));
    assert.equal(bulkMenu.find((i) => i.id === "trial:bulk-pin-in-group").label, "Pin in group (2)");
    assert.equal(bulkMenu.find((i) => i.id === "trial:bulk-move-to-group").label, "Move to group (2)");
    assert.equal(bulkMenu.find((i) => i.id === "trial:bulk-archive").label, "Archive (2)");

    // 5. Execute bulk Move to group -> assigns both threads to Ops.
    assert.equal(
      await executeBulkContextMenuAction(`trial:bulk-move-to-group:${ops.id}`, { threadKey: "hq0:t1" }),
      true,
    );
    assert.equal(getSidebarState().customGroups.assignments["hq0:t1"], ops.id);
    assert.equal(getSidebarState().customGroups.assignments["hq0:t2"], ops.id);
    assert.equal(isMultiSelectMode(), true);

    // 6. Execute bulk Pin in group -> pins both in Ops, then menu switches to Unpin in group (2).
    assert.equal(
      await executeBulkContextMenuAction("trial:bulk-pin-in-group", { threadKey: "hq0:t1" }),
      true,
    );
    assert.equal(isThreadPinnedInGroup(opsSec, "hq0:t1"), true);
    assert.equal(isThreadPinnedInGroup(opsSec, "hq0:t2"), true);
    const pinnedBulkMenu = appendCustomGroupContextMenu(baseMenu, "hq0:t1", { sectionId: opsSec });
    assert.equal(pinnedBulkMenu.some((i) => i.id === "trial:bulk-unpin-in-group"), true);

    // Unpin both.
    assert.equal(
      await executeBulkContextMenuAction("trial:bulk-unpin-in-group", { threadKey: "hq0:t1" }),
      true,
    );
    assert.equal(isThreadPinnedInGroup(opsSec, "hq0:t1"), false);
    assert.equal(isThreadPinnedInGroup(opsSec, "hq0:t2"), false);

    // 7. Execute bulk Remove from group -> unassigns both.
    assert.equal(
      await executeBulkContextMenuAction("trial:bulk-unassign-custom-group", { threadKey: "hq0:t1" }),
      true,
    );
    assert.equal(getSidebarState().customGroups.assignments["hq0:t1"], undefined);
    assert.equal(getSidebarState().customGroups.assignments["hq0:t2"], undefined);

    // 8. Execute bulk Snooze -> calls onSnooze for both and auto-exits multi-select mode.
    const snoozedCalls = [];
    const resolveRef = (k) => ({ environmentId: k.split(":")[0], threadId: k.split(":")[1] });
    assert.equal(
      await executeBulkContextMenuAction("trial:bulk-snooze:1h", {
        threadKey: "hq0:t1",
        resolveRef,
        resolveSnoozeUntil: () => 999999,
        onSnooze: async (ref, until) => { snoozedCalls.push({ ref, until }); },
      }),
      true,
    );
    assert.deepEqual(snoozedCalls, [
      { ref: { environmentId: "hq0", threadId: "t1" }, until: 999999 },
      { ref: { environmentId: "hq0", threadId: "t2" }, until: 999999 },
    ]);
    assert.equal(isMultiSelectMode(), false);

    // 9. Execute bulk Settle -> calls onSettle for both and auto-exits multi-select mode.
    enterMultiSelectMode("hq0:t1");
    selectThreadKey("hq0:t2");
    const settledCalls = [];
    assert.equal(
      await executeBulkContextMenuAction("trial:bulk-settle", {
        threadKey: "hq0:t1",
        resolveRef,
        onSettle: async (ref) => { settledCalls.push(ref); },
      }),
      true,
    );
    assert.deepEqual(settledCalls, [
      { environmentId: "hq0", threadId: "t1" },
      { environmentId: "hq0", threadId: "t2" },
    ]);
    assert.equal(isMultiSelectMode(), false);

    // 10. Execute bulk Archive -> respects confirmArchive=false (cancels without archiving or exiting) and confirmArchive=true (archives all & exits).
    enterMultiSelectMode("hq0:t1");
    selectThreadKey("hq0:t2");
    const archivedCalls = [];
    assert.equal(
      await executeBulkContextMenuAction("trial:bulk-archive", {
        threadKey: "hq0:t1",
        resolveRef,
        confirmArchive: () => false,
        onArchive: async (ref) => { archivedCalls.push(ref); },
      }),
      true,
    );
    assert.deepEqual(archivedCalls, []);
    assert.equal(isMultiSelectMode(), true);

    assert.equal(
      await executeBulkContextMenuAction("trial:bulk-archive", {
        threadKey: "hq0:t1",
        resolveRef,
        confirmArchive: (n) => n === 2,
        onArchive: async (ref) => { archivedCalls.push(ref); },
      }),
      true,
    );
    assert.deepEqual(archivedCalls, [
      { environmentId: "hq0", threadId: "t1" },
      { environmentId: "hq0", threadId: "t2" },
    ]);
    assert.equal(isMultiSelectMode(), false);

    // 11. Single-thread actions return false from executeBulkContextMenuAction so native/single handlers still run.
    assert.equal(await executeBulkContextMenuAction("trial:pin-in-group", { threadKey: "hq0:t1" }), false);
    assert.equal(await executeBulkContextMenuAction("rename", { threadKey: "hq0:t1" }), false);

    // Direct bulk helper checks.
    assignThreadsToCustomGroup(["hq0:a", "hq0:b"], ops.id);
    assert.equal(pinThreadsInGroups(["hq0:a", "hq0:b"]), true);
    assert.equal(unpinThreadsInGroups(["hq0:a", "hq0:b"]), true);
    assert.equal(unassignThreadsFromCustomGroup(["hq0:a", "hq0:b"]), true);
  } finally {
    globalThis.localStorage = prevStorage;
    reloadSidebarState();
  }
});

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
}

test("mo-o57gki R1: failed bulk archives keep failed threads selected and report errors", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryStorage();
  reloadSidebarState();
  try {
    const resolveRef = (key) => {
      const [environmentId, threadId] = key.split(":");
      return { environmentId, threadId };
    };

    // 1. Mixed success, upstream Failure tag, and thrown error: only failed threads stay selected.
    enterMultiSelectMode("hq0:t1");
    selectThreadKey("hq0:t2");
    selectThreadKey("hq0:t3");
    const reportedErrors = [];
    const res = await executeBulkContextMenuAction("trial:bulk-archive", {
      threadKey: "hq0:t1",
      resolveRef,
      onArchive: async (ref) => {
        if (ref.threadId === "t1") return { _tag: "Success" };
        if (ref.threadId === "t2") return { _tag: "Failure", error: "Permission denied" };
        throw new Error("Network timeout");
      },
      onError: (info) => reportedErrors.push(info),
    });
    assert.equal(res, true);
    assert.equal(isMultiSelectMode(), true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t2", "hq0:t3"]);
    assert.equal(reportedErrors.length, 1);
    assert.deepEqual(reportedErrors[0].failedKeys, ["hq0:t2", "hq0:t3"]);
    assert.equal(reportedErrors[0].firstError, "Permission denied");

    // 2. Wrapper { ok: false } also keeps failed thread selected; { ok: true } clears it.
    reportedErrors.length = 0;
    await executeBulkContextMenuAction("trial:bulk-archive", {
      threadKey: "hq0:t2",
      resolveRef,
      onArchive: async (ref) => (
        ref.threadId === "t2" ? { ok: true } : { ok: false, error: "Still failing" }
      ),
      onError: (info) => reportedErrors.push(info),
    });
    assert.equal(isMultiSelectMode(), true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t3"]);
    assert.equal(reportedErrors[0].firstError, "Still failing");
  } finally {
    globalThis.localStorage = prevStorage;
    reloadSidebarState();
  }
});

test("mo-o57gki R1: running threads disable and block bulk archive", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryStorage();
  reloadSidebarState();
  try {
    const baseItems = [
      { id: "settle", label: "Settle" },
      { id: "archive", label: "Archive", disabled: false },
    ];
    enterMultiSelectMode("hq0:idle1");
    selectThreadKey("hq0:running1");

    // Menu disables bulk archive when any selected thread is running.
    const runningSet = new Set(["hq0:running1"]);
    const menuWithRunning = appendCustomGroupContextMenu(baseItems, "hq0:idle1", {
      isThreadRunning: (key) => runningSet.has(key),
    });
    assert.equal(menuWithRunning.find((i) => i.id === "trial:bulk-archive")?.disabled, true);

    // Menu enables bulk archive when no selected thread is running.
    const menuAllIdle = appendCustomGroupContextMenu(baseItems, "hq0:idle1", {
      isThreadRunning: () => false,
    });
    assert.equal(menuAllIdle.find((i) => i.id === "trial:bulk-archive")?.disabled, false);

    // Handler guard refuses to prompt or archive when any selected thread is running.
    let confirmed = false;
    let archived = false;
    const errors = [];
    const handled = await executeBulkContextMenuAction("trial:bulk-archive", {
      threadKey: "hq0:idle1",
      isThreadRunning: (key) => runningSet.has(key),
      confirmArchive: () => { confirmed = true; return true; },
      onArchive: async () => { archived = true; },
      onError: (info) => errors.push(info),
    });
    assert.equal(handled, true);
    assert.equal(confirmed, false);
    assert.equal(archived, false);
    assert.equal(isMultiSelectMode(), true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:idle1", "hq0:running1"]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].reason, "running");
  } finally {
    globalThis.localStorage = prevStorage;
    reloadSidebarState();
  }
});

test("mo-o57gki R1: bulk lifecycle actions enforce canMutate permission check and pass batch co-keys", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryStorage();
  reloadSidebarState();
  try {
    const ops = createCustomGroup("Ops");
    enterMultiSelectMode("hq0:allowed");
    selectThreadKey("eu2:readonly");

    const permissionChecks = [];
    const denyMixed = (keys, meta) => {
      permissionChecks.push({ keys, ...meta });
      return false;
    };

    // 1. All five server/lifecycle bulk actions are blocked by canMutate without mutating or prompting.
    let mutated = false;
    let prompted = false;
    for (const [actionId, expectedTriage] of [
      ["trial:bulk-snooze:1h", true],
      ["trial:bulk-unsnooze", true],
      ["trial:bulk-settle", true],
      ["trial:bulk-unsettle", true],
      ["trial:bulk-archive", false],
    ]) {
      permissionChecks.length = 0;
      const handled = await executeBulkContextMenuAction(actionId, {
        threadKey: "hq0:allowed",
        canMutate: denyMixed,
        resolveSnoozeUntil: async () => { prompted = true; return "2026-12-25T00:00:00Z"; },
        confirmArchive: async () => { prompted = true; return true; },
        onBulkSnooze: async () => { mutated = true; },
        onUnsnooze: () => { mutated = true; },
        onBulkSettle: async () => { mutated = true; },
        onUnsettle: () => { mutated = true; },
        onArchive: async () => { mutated = true; },
      });
      assert.equal(handled, true);
      assert.equal(permissionChecks.length, 1);
      assert.deepEqual(permissionChecks[0].keys, ["hq0:allowed", "eu2:readonly"]);
      assert.equal(permissionChecks[0].isTriage, expectedTriage);
      assert.equal(mutated, false);
      assert.equal(prompted, false);
      assert.equal(isMultiSelectMode(), true);
    }

    // 2. Local-only trial: bulk actions bypass canMutate.
    permissionChecks.length = 0;
    assert.equal(
      await executeBulkContextMenuAction(`trial:bulk-move-to-group:${ops.id}`, {
        threadKey: "hq0:allowed",
        canMutate: denyMixed,
      }),
      true,
    );
    assert.equal(permissionChecks.length, 0);

    // 3. Batch settle and snooze invoke onBulkSettle/onBulkSnooze or pass coSettlingKeys/coSnoozingKeys.
    exitMultiSelectMode();
    const bulkSettled = [];
    enterMultiSelectMode("hq0:a");
    selectThreadKey("hq0:b");
    await executeBulkContextMenuAction("trial:bulk-settle", {
      threadKey: "hq0:a",
      canMutate: () => true,
      onBulkSettle: (keys) => bulkSettled.push(...keys),
    });
    assert.deepEqual(bulkSettled, ["hq0:a", "hq0:b"]);
    assert.equal(isMultiSelectMode(), false);

    const coSnoozeSets = [];
    enterMultiSelectMode("hq0:a");
    selectThreadKey("hq0:b");
    await executeBulkContextMenuAction("trial:bulk-snooze:1h", {
      threadKey: "hq0:a",
      canMutate: () => true,
      resolveSnoozeUntil: async () => "2026-12-25T00:00:00Z",
      onSnooze: (_ref, _until, opts) => coSnoozeSets.push([...opts.coSnoozingKeys]),
    });
    assert.deepEqual(coSnoozeSets, [["hq0:a", "hq0:b"], ["hq0:a", "hq0:b"]]);
    assert.equal(isMultiSelectMode(), false);
  } finally {
    globalThis.localStorage = prevStorage;
    reloadSidebarState();
  }
});

test("mo-o57gki R1: stale selection pruning and Escape with open dialog/popover", () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryStorage();
  reloadSidebarState();
  try {
    // 1. Prune disappeared/archived threads from selection.
    enterMultiSelectMode("hq0:t1");
    selectThreadKey("hq0:t2");
    selectThreadKey("hq0:t3");

    // No-op when all selected keys are still live.
    assert.equal(pruneSelectedThreadKeys(new Set(["hq0:t1", "hq0:t2", "hq0:t3", "hq0:t4"])), false);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t1", "hq0:t2", "hq0:t3"]);

    // Pruning a deleted/archived thread shrinks selection and updates count.
    assert.equal(
      pruneSelectedThreadKeys([
        { environmentId: "hq0", id: "t1" },
        { environmentId: "hq0", id: "t2", archivedAt: "2026-12-24T00:00:00Z" },
      ]),
      true,
    );
    assert.equal(isMultiSelectMode(), true);
    assert.deepEqual(getSelectedThreadKeys(), ["hq0:t1"]);
    assert.equal(getSelectedThreadCount(), 1);

    // Pruning the last remaining thread auto-exits multi-select mode.
    assert.equal(pruneSelectedThreadKeys(new Set(["hq0:other"])), true);
    assert.equal(isMultiSelectMode(), false);
    assert.deepEqual(getSelectedThreadKeys(), []);

    // 2. Escape does not exit multi-select when defaultPrevented or when a dialog/menu/popup is open.
    enterMultiSelectMode("hq0:t1");
    let prevented = false;
    assert.equal(
      handleMultiSelectKeyDown({
        key: "Escape",
        defaultPrevented: true,
        target: { tagName: "DIV" },
        preventDefault: () => { prevented = true; },
      }),
      false,
    );
    assert.equal(isMultiSelectMode(), true);
    assert.equal(prevented, false);

    assert.equal(
      handleMultiSelectKeyDown({
        key: "Escape",
        defaultPrevented: false,
        target: {
          tagName: "DIV",
          ownerDocument: {
            querySelector: (sel) => (sel.includes('[role="dialog"]') ? { role: "dialog" } : null),
          },
        },
        preventDefault: () => { prevented = true; },
      }),
      false,
    );
    assert.equal(isMultiSelectMode(), true);
    assert.equal(prevented, false);

    // Escape exits multi-select cleanly when no dialog/menu/popover is open.
    assert.equal(
      handleMultiSelectKeyDown({
        key: "Escape",
        defaultPrevented: false,
        target: {
          tagName: "DIV",
          ownerDocument: { querySelector: () => null },
        },
        preventDefault: () => { prevented = true; },
      }),
      true,
    );
    assert.equal(isMultiSelectMode(), false);
    assert.equal(prevented, true);
  } finally {
    globalThis.localStorage = prevStorage;
    reloadSidebarState();
  }
});

test("mo-hvsm24: keepPendingInGroup pins pending items to top of custom group, excludes them from top-level Pending, keeps them visible when collapsed, and persists across reload", () => {
  withMemoryStorage((store) => {
    const ops = createCustomGroup("Ops");
    const opsSec = customSectionId(ops.id);
    moveSection(opsSec, "pending", true);

    // Default is false.
    assert.equal(shouldKeepPendingInGroup(ops.id), false);
    assert.equal(shouldKeepPendingInGroup(opsSec), false);
    assert.equal(shouldKeepPendingInGroup("pending"), false);

    const tNormal = { environmentId: "hq0", id: "t-normal", title: "Normal thread", updatedAt: "2026-12-24T01:00:00Z" };
    const tPinned = { environmentId: "hq0", id: "t-pinned", title: "Pinned thread", updatedAt: "2026-12-24T02:00:00Z" };
    const tPending = { environmentId: "hq0", id: "t-pending", title: "Needs approval", updatedAt: "2026-12-24T00:30:00Z" };
    const tOtherPending = { environmentId: "hq0", id: "t-other-pending", title: "Other pending", updatedAt: "2026-12-24T00:45:00Z" };
    const kNormal = "hq0:t-normal";
    const kPinned = "hq0:t-pinned";
    const kPending = "hq0:t-pending";
    const kOtherPending = "hq0:t-other-pending";

    assignThreadToCustomGroup(kNormal, ops.id);
    assignThreadToCustomGroup(kPinned, ops.id);
    assignThreadToCustomGroup(kPending, ops.id);
    pinThreadInGroup(opsSec, kPinned);

    const rawPending = new Set([kPending, kOtherPending]);
    const rawPendingGroups = [
      { ref: { environmentId: "hq0", threadId: "t-pending" }, title: "Needs approval", latestAt: 200, requests: [{ id: "r1" }] },
      { ref: { environmentId: "hq0", threadId: "t-other-pending" }, title: "Other pending", latestAt: 100, requests: [{ id: "r2" }] },
    ];

    // 1. With keepPendingInGroup = false (default), tPending moves to top-level Pending.
    let s = getSidebarState();
    let part = partitionSidebarThreads({
      active: [tNormal, tPinned, tPending, tOtherPending],
      allThreads: [tNormal, tPinned, tPending, tOtherPending],
      pendingKeys: rawPending,
      customGroups: s.customGroups,
      sectionOrder: s.order,
      pinnedGroups: s.pinnedGroups,
      pinnedThreads: s.pinnedThreads,
      threadOrder: s.threadOrder,
      sectionSortModes: s.sectionSortModes,
    });
    assert.equal(part.pendingKeys.has(kPending), true);
    assert.equal(part.pendingKeys.has(kOtherPending), true);
    assert.deepEqual(
      (part.customGroupThreads.get(ops.id) ?? []).map((e) => e.key),
      [kPinned, kNormal],
    );
    let displayPending = buildPendingDisplayGroups(rawPendingGroups, part.pendingKeys, part.orchestratorGroupsByKey);
    assert.deepEqual(displayPending.map((g) => g.ref.threadId), ["t-pending", "t-other-pending"]);

    // 2. Enable keepPendingInGroup on Ops: tPending leaves top-level Pending and pins ABOVE tPinned in Ops.
    assert.equal(toggleKeepPendingInGroup(opsSec), true);
    assert.equal(shouldKeepPendingInGroup(ops.id), true);

    s = getSidebarState();
    part = partitionSidebarThreads({
      active: [tNormal, tPinned, tPending, tOtherPending],
      allThreads: [tNormal, tPinned, tPending, tOtherPending],
      pendingKeys: rawPending,
      customGroups: s.customGroups,
      sectionOrder: s.order,
      pinnedGroups: s.pinnedGroups,
      pinnedThreads: s.pinnedThreads,
      threadOrder: s.threadOrder,
      sectionSortModes: s.sectionSortModes,
    });
    assert.equal(part.pendingKeys.has(kPending), false, "pending thread must not appear in top-level Pending");
    assert.equal(part.pendingKeys.has(kOtherPending), true, "unassigned pending thread stays in top-level Pending");
    const opsEntries = part.customGroupThreads.get(ops.id) ?? [];
    assert.deepEqual(
      opsEntries.map((e) => e.key),
      [kPending, kPinned, kNormal],
      "pending item must be pinned to the very top of its custom group above pinned/normal threads",
    );
    assert.equal(opsEntries[0].isPending, true);
    displayPending = buildPendingDisplayGroups(rawPendingGroups, part.pendingKeys, part.orchestratorGroupsByKey);
    assert.deepEqual(displayPending.map((g) => g.ref.threadId), ["t-other-pending"]);

    // 3. Collapse Ops: non-pending threads hide while pending item stays visible beneath collapsed header.
    toggleCustomGroupExpanded(ops.id);
    s = getSidebarState();
    const collapsedOps = s.customGroups.groups.find((g) => g.id === ops.id);
    assert.equal(collapsedOps.expanded, false);
    const visibleWhenCollapsed = getVisibleCustomGroupEntries(opsEntries, collapsedOps, {
      routeKey: null,
      orchestratorGroupsByKey: part.orchestratorGroupsByKey,
      pendingKeys: rawPending,
    });
    assert.deepEqual(visibleWhenCollapsed.map((e) => e.key), [kPending]);

    // 4. Pending row uses native pending styling (no custom yellow Pending pill or yellow background).
    const jsx = (type, props, key) => ({ type, props, key });
    const rowEl = customGroupThreadRow(jsx, kPending, jsx("span", { children: "Needs approval" }, "c"), ops.id, {
      isPending: true,
    });
    assert.equal(rowEl.props["data-t3-pending-in-group"], "true");
    assert.doesNotMatch(rowEl.props.className, /t3-thread-pending-in-group/);
    const dragWrap = rowEl.props.children;
    assert.equal(dragWrap.props["data-t3-pending-in-group"], "true");
    const dragChildren = Array.isArray(dragWrap.props.children) ? dragWrap.props.children : [dragWrap.props.children];
    const badge = dragChildren.find((el) => el?.props?.["data-t3-pending-badge"] === "true");
    assert.equal(badge, undefined, "pending row in custom group must NOT render custom Pending pill badge");

    // 5. Persistence across reload and safe storage merging with autoSeedOrchestratorThreads.
    reloadSidebarState();
    assert.equal(shouldKeepPendingInGroup(ops.id), true);
    autoSeedOrchestratorThreads([
      { environmentId: "hq0", id: "orch-new", title: "Platform Orchestrator", updatedAt: "2026-12-24T03:00:00Z" },
    ]);
    assert.equal(shouldKeepPendingInGroup(ops.id), true, "autoSeedOrchestratorThreads must preserve keepPendingInGroup");

    // 6. Disabling keepPendingInGroup restores top-level Pending placement.
    assert.equal(setKeepPendingInGroup(ops.id, false), false);
    s = getSidebarState();
    part = partitionSidebarThreads({
      active: [tNormal, tPinned, tPending, tOtherPending],
      allThreads: [tNormal, tPinned, tPending, tOtherPending],
      pendingKeys: rawPending,
      customGroups: s.customGroups,
      sectionOrder: s.order,
      pinnedGroups: s.pinnedGroups,
      pinnedThreads: s.pinnedThreads,
      threadOrder: s.threadOrder,
      sectionSortModes: s.sectionSortModes,
    });
    assert.equal(part.pendingKeys.has(kPending), true);
    assert.deepEqual((part.customGroupThreads.get(ops.id) ?? []).map((e) => e.key), [kPinned, kNormal]);

    // Verify stored JSON preserves boolean cleanly.
    const persisted = JSON.parse(store.get(customGroupsKey));
    const persistedOps = persisted.groups.find((g) => g.id === ops.id);
    assert.equal(persistedOps.keepPendingInGroup, false);
  });
});

test("mo-hvsm24: orchestrator with pending subagent stays in keepPendingInGroup custom group and remains visible when collapsed", () => {
  withMemoryStorage(() => {
    const team = createCustomGroup("Team", { keepPendingInGroup: true });
    moveSection(customSectionId(team.id), "pending", true);
    assert.equal(shouldKeepPendingInGroup(team.id), true);

    const orch = {
      environmentId: "hq0",
      id: "orch-1",
      title: "Release Orchestrator",
      updatedAt: "2026-12-24T01:00:00Z",
    };
    const sub = {
      environmentId: "hq0",
      id: "sub-1",
      title: "Build worker",
      updatedAt: "2026-12-24T02:00:00Z",
      delegatedFrom: { environmentId: "hq0", threadId: "orch-1" },
    };
    const other = {
      environmentId: "hq0",
      id: "other-1",
      title: "Idle thread",
      updatedAt: "2026-12-24T03:00:00Z",
    };
    assignThreadToCustomGroup("hq0:orch-1", team.id);
    assignThreadToCustomGroup("hq0:other-1", team.id);
    toggleCustomGroupExpanded(team.id);

    const s = getSidebarState();
    const rawPending = new Set(["hq0:sub-1"]);
    const part = partitionSidebarThreads({
      active: [orch, other],
      allThreads: [orch, sub, other],
      pendingKeys: rawPending,
      customGroups: s.customGroups,
      sectionOrder: s.order,
      pinnedGroups: s.pinnedGroups,
      pinnedThreads: s.pinnedThreads,
      threadOrder: s.threadOrder,
      sectionSortModes: s.sectionSortModes,
    });

    // Neither the orchestrator nor its pending subagent should appear in top-level Pending.
    assert.equal(part.pendingKeys.has("hq0:orch-1"), false);
    assert.equal(part.pendingKeys.has("hq0:sub-1"), false);
    const teamEntries = part.customGroupThreads.get(team.id) ?? [];
    assert.deepEqual(teamEntries.map((e) => e.key), ["hq0:orch-1", "hq0:other-1"]);
    assert.equal(part.orchestratorGroupsByKey.get("hq0:orch-1")?.hasPendingDescendant, true);

    const collapsedTeam = s.customGroups.groups.find((g) => g.id === team.id);
    const visible = getVisibleCustomGroupEntries(teamEntries, collapsedTeam, {
      routeKey: null,
      orchestratorGroupsByKey: part.orchestratorGroupsByKey,
      pendingKeys: rawPending,
    });
    assert.deepEqual(visible.map((e) => e.key), ["hq0:orch-1"]);
  });
});

test("mo-9w06bw: hideWhenEmpty hides empty built-in sections, restores immediately when items arrive, persists across reload, and is never offered on custom groups", () => {
  withMemoryStorage((store) => {
    const custom = createCustomGroup("Sprint");
    const customSec = customSectionId(custom.id);

    // 1. Built-in classification & custom group rejection.
    for (const id of BUILTIN_SECTION_IDS) {
      assert.equal(isBuiltInSectionId(id), true);
      assert.equal(shouldHideSectionWhenEmpty(id), false);
    }
    assert.equal(isBuiltInSectionId(customSec), false);
    assert.equal(isBuiltInSectionId(ORCHESTRATORS_SECTION_ID), false);
    assert.equal(setHideSectionWhenEmpty(customSec, true), false);
    assert.equal(setHideSectionWhenEmpty(ORCHESTRATORS_SECTION_ID, true), false);
    assert.equal(shouldHideSectionWhenEmpty(customSec), false);
    assert.equal(shouldHideSectionWhenEmpty(ORCHESTRATORS_SECTION_ID), false);

    // 2. Enable hideWhenEmpty on Pending and Settled; verify persistence and safe merging.
    assert.equal(toggleHideSectionWhenEmpty("pending"), true);
    assert.equal(setHideSectionWhenEmpty("settled", true), true);
    assert.deepEqual(getHiddenWhenEmptyBuiltInSections(), ["pending", "settled"]);
    assert.deepEqual(JSON.parse(store.get(hideWhenEmptyKey)), { pending: true, settled: true });

    // Inject corrupted/custom-group keys into storage and reload: only valid built-in booleans survive.
    store.set(
      hideWhenEmptyKey,
      JSON.stringify({ pending: true, settled: true, [customSec]: true, "custom:orchestrators": true, working: "yes" }),
    );
    reloadSidebarState();
    assert.equal(shouldHideSectionWhenEmpty("pending"), true);
    assert.equal(shouldHideSectionWhenEmpty("settled"), true);
    assert.equal(shouldHideSectionWhenEmpty("working"), false);
    assert.equal(shouldHideSectionWhenEmpty(customSec), false);

    // 3. orderSidebarSections hides empty built-in sections (header + placeholder), preserves non-empty collapsed sections,
    //    never hides empty custom groups, and exposes the hidden-sections management control.
    const fakeReact = {
      createElement: (type, props, ...children) => ({
        type,
        props: { ...props, ...(children.length > 0 ? { children: children.length === 1 ? children[0] : children } : {}) },
        key: props?.key,
      }),
      cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
    };
    const header = (key, count) => ({ key, props: { className: "base", "data-t3-section-count": count } });
    const axHeader = (key, count) => ({ key, props: { className: "base", count } });
    const row = (key, extra = {}) => ({ key, props: extra });
    const s = getSidebarState();

    // Pending (0 items, hidden), Everything (1 item, visible), Settled (0 items + placeholder, hidden), Sprint custom (0 items, still visible).
    const orderedEmpty = orderSidebarSections(
      fakeReact,
      [
        header("trial-pending-header", 0),
        header(customHeaderKey(custom.id), 0),
        row(`custom-empty:${custom.id}`),
        header("everything-else-header", 1),
        row("e1"),
        axHeader("settled-shelf-header", 0),
        row("settled-placeholder", { marker: "settled-placeholder" }),
      ],
      s.order,
      s.pinnedGroups,
      s.customGroups.groups,
      s.compactSections,
      s.pinnedThreads,
      s.hideWhenEmpty,
    );
    const keysEmpty = orderedEmpty.map((el) => el.key);
    assert.equal(keysEmpty.includes("trial-pending-header"), false, "empty Pending must be hidden");
    assert.equal(keysEmpty.includes("settled-shelf-header"), false, "empty Settled must be hidden");
    assert.equal(keysEmpty.includes("settled-placeholder"), false, "empty Settled placeholder must be hidden");
    assert.equal(keysEmpty.includes(customHeaderKey(custom.id)), true, "empty custom group must remain visible");
    assert.equal(keysEmpty.includes("everything-else-header"), true);
    assert.equal(
      orderedEmpty.some((el) => el.key === "t3-hidden-sections-control"),
      false,
      "hidden sections must NOT render an inline Manage strip (managed via bottom-left eye icon only)",
    );

    // 4. As soon as Pending receives >= 1 item (even if collapsed with 0 rendered rows), it reappears immediately.
    const orderedWithPending = orderSidebarSections(
      fakeReact,
      [
        header("trial-pending-header", 1),
        header(customHeaderKey(custom.id), 0),
        header("everything-else-header", 1),
        row("e1"),
        axHeader("settled-shelf-header", 0),
        row("settled-placeholder", { marker: "settled-placeholder" }),
      ],
      s.order,
      s.pinnedGroups,
      s.customGroups.groups,
      s.compactSections,
      s.pinnedThreads,
      s.hideWhenEmpty,
    );
    assert.equal(orderedWithPending.some((el) => el.key === "trial-pending-header"), true);
    assert.equal(orderedWithPending.some((el) => el.key === "settled-shelf-header"), false);
    assert.equal(
      orderedWithPending.some((el) => el.key === "t3-hidden-sections-control"),
      false,
      "inline hidden-sections strip must remain absent",
    );

    // 5. Visibility menu remains reachable even while sections are empty/hidden and lists ONLY built-in sections.
    toggleSectionVisibilityMenu({ top: 700, right: 220, bottom: 732, left: 188 });
    assert.equal(getSidebarState().openMenu?.kind, "visibility");
    const jsx = (type, props, key) => ({ type, props, key });
    const visItems = sectionVisibilityMenuItems(jsx, getSidebarState().hideWhenEmpty);
    const visSectionIds = visItems
      .map((el) => el?.props?.["data-t3-visibility-section"])
      .filter(Boolean);
    assert.deepEqual(visSectionIds, [...BUILTIN_SECTION_IDS]);
    assert.equal(visSectionIds.includes(customSec), false);

    // Clicking Pending in the visibility menu disables hideWhenEmpty for Pending.
    const pendingVisBtn = visItems.find((el) => el?.props?.["data-t3-visibility-section"] === "pending");
    assert.equal(pendingVisBtn.props["aria-checked"], true);
    pendingVisBtn.props.onClick({ stopPropagation: () => {} });
    assert.equal(shouldHideSectionWhenEmpty("pending"), false);
    assert.equal(BUILTIN_SECTION_LABELS.pending, "Pending");
    closeSectionMenu();

    // Footer visibility button constructs cleanly with accessible attributes.
    const createdNodes = [];
    const makeEl = (tag) => {
      const attrs = new Map();
      const el = {
        tag,
        className: "",
        title: "",
        type: "",
        children: [],
        listeners: {},
        setAttribute: (k, v) => attrs.set(k, v),
        getAttribute: (k) => attrs.get(k) ?? null,
        appendChild: (c) => { el.children.push(c); return c; },
        addEventListener: (ev, fn) => { el.listeners[ev] = fn; },
        blur: () => {},
        getBoundingClientRect: () => ({ top: 10, right: 20, bottom: 30, left: 0 }),
      };
      createdNodes.push(el);
      return el;
    };
    let clickedRect = null;
    const fakeDoc = { createElement: makeEl, createElementNS: (_ns, tag) => makeEl(tag) };
    const visLi = createFooterSectionVisibilityButton(fakeDoc, (rect) => { clickedRect = rect; }, 1);
    assert.equal(visLi.getAttribute("data-t3-footer-section-visibility"), "true");
    const visBtn = visLi.children[0];
    assert.equal(visBtn.getAttribute("data-t3-section-visibility-btn"), "true");
    assert.equal(visBtn.getAttribute("data-t3-hidden-rule-count"), "1");
    visBtn.listeners.click({ stopPropagation: () => {} });
    assert.deepEqual(clickedRect, { top: 10, right: 20, bottom: 30, left: 0 });
  });
});

test("mo-hvsm24 R1 regression 1: setKeepPendingInGroup and setHideSectionWhenEmpty re-read localStorage so concurrent writes from another window are preserved", () => {
  withMemoryStorage((store) => {
    // Window A creates group "Ops" and enables hideWhenEmpty on "pending".
    const ops = createCustomGroup("Ops");
    assert.equal(setHideSectionWhenEmpty("pending", true), true);

    // Window B concurrently creates a new group "Games", assigns a thread to it,
    // and enables hideWhenEmpty on "settled" directly in localStorage.
    const storedCustom = JSON.parse(store.get(customGroupsKey));
    storedCustom.groups.push({
      id: "grp-win-b",
      name: "Games",
      expanded: true,
      icon: "gamepad-2",
      keepPendingInGroup: false,
    });
    storedCustom.assignments["hq0:t-win-b"] = "grp-win-b";
    store.set(customGroupsKey, JSON.stringify(storedCustom));
    store.set(hideWhenEmptyKey, JSON.stringify({ pending: true, settled: true }));

    // Window A toggles keepPendingInGroup on Ops and hideWhenEmpty on working WITHOUT reloading first.
    assert.equal(setKeepPendingInGroup(ops.id, true), true);
    assert.equal(setHideSectionWhenEmpty("working", true), true);

    // Both Window B's group + assignment and Window B's hidden-section toggle MUST be preserved.
    const persistedCustom = JSON.parse(store.get(customGroupsKey));
    assert.equal(persistedCustom.groups.some((g) => g.id === "grp-win-b" && g.name === "Games"), true);
    assert.equal(persistedCustom.assignments["hq0:t-win-b"], "grp-win-b");
    const persistedOps = persistedCustom.groups.find((g) => g.id === ops.id);
    assert.equal(persistedOps?.keepPendingInGroup, true);

    const persistedHide = JSON.parse(store.get(hideWhenEmptyKey));
    assert.deepEqual(persistedHide, { pending: true, settled: true, working: true });
  });
});

test("mo-hvsm24 R1 regression 2: pending orchestrator stays visible in collapsed keepPendingInGroup group while pointer hovers over sidebar", () => {
  withMemoryStorage(() => {
    setSidebarHoverFrozen(false);
    try {
      const team = createCustomGroup("Team", { keepPendingInGroup: true });
      const directOrch = {
        environmentId: "hq0",
        id: "orch-direct-pending",
        title: "Alpha Orchestrator",
        updatedAt: "2026-12-24T01:00:00Z",
      };
      const parentOrch = {
        environmentId: "hq0",
        id: "orch-parent-pending",
        title: "Beta Orchestrator",
        updatedAt: "2026-12-24T02:00:00Z",
      };
      const pendingSub = {
        environmentId: "hq0",
        id: "sub-pending",
        title: "Beta worker",
        updatedAt: "2026-12-24T03:00:00Z",
        delegatedFrom: { environmentId: "hq0", threadId: "orch-parent-pending" },
      };
      const idleThread = {
        environmentId: "hq0",
        id: "idle-1",
        title: "Idle thread",
        updatedAt: "2026-12-24T04:00:00Z",
      };
      assignThreadToCustomGroup("hq0:orch-direct-pending", team.id);
      assignThreadToCustomGroup("hq0:orch-parent-pending", team.id);
      assignThreadToCustomGroup("hq0:idle-1", team.id);
      toggleCustomGroupExpanded(team.id);

      const s = getSidebarState();
      const collapsedTeam = s.customGroups.groups.find((g) => g.id === team.id);
      assert.equal(collapsedTeam?.expanded, false);
      const rawPending = new Set(["hq0:orch-direct-pending", "hq0:sub-pending"]);
      const partitionArgs = {
        active: [directOrch, parentOrch, idleThread],
        allThreads: [directOrch, parentOrch, pendingSub, idleThread],
        pendingKeys: rawPending,
        customGroups: s.customGroups,
        sectionOrder: s.order,
        pinnedGroups: s.pinnedGroups,
        pinnedThreads: s.pinnedThreads,
        threadOrder: s.threadOrder,
        sectionSortModes: s.sectionSortModes,
      };

      // Initial non-hovered partition captures snapshot.
      const beforeHover = partitionSidebarThreads(partitionArgs);
      assert.equal(beforeHover.orchestratorGroupsByKey.get("hq0:orch-direct-pending")?.isPending, true);
      assert.equal(beforeHover.orchestratorGroupsByKey.get("hq0:orch-parent-pending")?.hasPendingDescendant, true);

      // Pointer hovers over sidebar -> reconstructFrozenPartition runs.
      setSidebarHoverFrozen(true);
      const duringHover = partitionSidebarThreads(partitionArgs);
      assert.equal(duringHover.orchestratorGroupsByKey.get("hq0:orch-direct-pending")?.isPending, true);
      assert.equal(duringHover.orchestratorGroupsByKey.get("hq0:orch-parent-pending")?.hasPendingDescendant, true);

      // Even when passing placedPendingKeys (top-level Pending, which excludes kept items),
      // both pending orchestrators must remain visible beneath the collapsed group header.
      const visibleDuringHover = getVisibleCustomGroupEntries(
        duringHover.customGroupThreads.get(team.id) ?? [],
        collapsedTeam,
        {
          routeKey: null,
          orchestratorGroupsByKey: duringHover.orchestratorGroupsByKey,
          pendingKeys: duringHover.pendingKeys,
        },
      );
      assert.deepEqual(
        visibleDuringHover.map((e) => e.key).sort(),
        ["hq0:orch-direct-pending", "hq0:orch-parent-pending"],
      );
    } finally {
      setSidebarHoverFrozen(false);
    }
  });
});

test("mo-hvsm24 R1 regression 3: orchestrator with pending child stays in keepPendingInGroup custom group even when group is at bottom of section order", () => {
  withMemoryStorage(() => {
    // Create custom group without moving it above Everything else or Pending.
    // Newly created custom groups sit below Everything else by default.
    const bottomGroup = createCustomGroup("Bottom Ops", { keepPendingInGroup: true });
    const secId = customSectionId(bottomGroup.id);
    const sBefore = getSidebarState();
    assert.ok(
      sBefore.order.indexOf(secId) > sBefore.order.indexOf("everything"),
      "expected new custom group to sit after Everything else in default section order",
    );

    const orch = {
      environmentId: "hq0",
      id: "orch-bottom",
      title: "Deploy Orchestrator",
      updatedAt: "2026-12-24T01:00:00Z",
    };
    const sub = {
      environmentId: "hq0",
      id: "sub-bottom",
      title: "Deploy worker",
      updatedAt: "2026-12-24T02:00:00Z",
      delegatedFrom: { environmentId: "hq0", threadId: "orch-bottom" },
    };
    const normal = {
      environmentId: "hq0",
      id: "normal-bottom",
      title: "Regular thread",
      updatedAt: "2026-12-24T03:00:00Z",
    };
    assignThreadToCustomGroup("hq0:orch-bottom", bottomGroup.id);
    assignThreadToCustomGroup("hq0:normal-bottom", bottomGroup.id);

    const s = getSidebarState();
    const part = partitionSidebarThreads({
      active: [orch, normal],
      allThreads: [orch, sub, normal],
      pendingKeys: new Set(["hq0:sub-bottom"]),
      customGroups: s.customGroups,
      sectionOrder: s.order,
      pinnedGroups: s.pinnedGroups,
      pinnedThreads: s.pinnedThreads,
      threadOrder: s.threadOrder,
      sectionSortModes: s.sectionSortModes,
    });

    assert.equal(part.pendingKeys.has("hq0:orch-bottom"), false, "orchestrator must not move to top-level Pending");
    assert.equal(part.pendingKeys.has("hq0:sub-bottom"), false, "pending child must nest under its orchestrator");
    const entries = part.customGroupThreads.get(bottomGroup.id) ?? [];
    assert.equal(entries[0]?.key, "hq0:orch-bottom", "orchestrator with pending child must pin to top of Bottom Ops");
    assert.equal(entries[0]?.isPending, true);
    assert.equal(part.orchestratorGroupsByKey.get("hq0:orch-bottom")?.hasPendingDescendant, true);

    // Collapsing the bottom group keeps the orchestrator visible.
    toggleCustomGroupExpanded(bottomGroup.id);
    const collapsed = getSidebarState().customGroups.groups.find((g) => g.id === bottomGroup.id);
    const visible = getVisibleCustomGroupEntries(entries, collapsed, {
      routeKey: null,
      orchestratorGroupsByKey: part.orchestratorGroupsByKey,
      pendingKeys: part.pendingKeys,
    });
    assert.deepEqual(visible.map((e) => e.key), ["hq0:orch-bottom"]);
  });
});

test("mo-8w8tx4: keepPendingInGroup inherits to subthreads of regular and orchestrator parents, including project-matched children and grandchildren", () => {
  withMemoryStorage(() => {
    const games = createCustomGroup("Games", { keepPendingInGroup: true });
    // Keep Games below Pending to prove inheritance beats top-level Pending regardless of order.
    moveSection(customSectionId(games.id), "everything", true);

    const aftermath = {
      environmentId: "hq0",
      id: "aftermath-main",
      title: "Aftermath",
      projectId: "proj-aftermath",
      updatedAt: "2026-12-24T01:00:00Z",
    };
    const aftermathSub = {
      environmentId: "hq0",
      id: "aftermath-sub",
      title: "Aftermath shader fix",
      projectId: "proj-aftermath",
      updatedAt: "2026-12-24T02:00:00Z",
      lineage: { parentThreadId: "aftermath-main", parentEnvironmentId: "hq0" },
    };
    const aftermathMid = {
      environmentId: "hq0",
      id: "aftermath-mid",
      title: "Aftermath build",
      projectId: "proj-aftermath",
      updatedAt: "2026-12-24T02:30:00Z",
      delegatedFrom: { environmentId: "hq0", threadId: "aftermath-main" },
    };
    const aftermathGrand = {
      environmentId: "hq0",
      id: "aftermath-grand",
      title: "Aftermath review",
      projectId: "proj-aftermath",
      updatedAt: "2026-12-24T03:00:00Z",
      delegatedFrom: { environmentId: "hq0", threadId: "aftermath-mid" },
    };

    const studioOrch = {
      environmentId: "hq0",
      id: "studio-orch",
      title: "Studio Orchestrator",
      projectId: "proj-studio",
      updatedAt: "2026-12-24T01:30:00Z",
    };
    const studioProjectChild = {
      environmentId: "hq0",
      id: "studio-task",
      title: "Studio asset import",
      projectId: "proj-studio",
      updatedAt: "2026-12-24T02:45:00Z",
    };

    assignThreadToCustomGroup("hq0:aftermath-main", games.id);
    assignThreadToCustomGroup("hq0:studio-orch", games.id);

    const projects = [
      { id: "proj-aftermath", environmentId: "hq0", title: "Aftermath", workspaceRoot: "/repos/Aftermath" },
      { id: "proj-studio", environmentId: "hq0", title: "Studio", workspaceRoot: "/repos/Studio" },
    ];
    const s = getSidebarState();
    const rawPending = new Set(["hq0:aftermath-sub", "hq0:aftermath-grand", "hq0:studio-task"]);
    const part = partitionSidebarThreads({
      active: [aftermath, aftermathSub, aftermathMid, aftermathGrand, studioOrch, studioProjectChild],
      allThreads: [aftermath, aftermathSub, aftermathMid, aftermathGrand, studioOrch, studioProjectChild],
      projects,
      pendingKeys: rawPending,
      customGroups: s.customGroups,
      sectionOrder: s.order,
      pinnedGroups: s.pinnedGroups,
      pinnedThreads: s.pinnedThreads,
      threadOrder: s.threadOrder,
      sectionSortModes: s.sectionSortModes,
    });

    // None of the subthreads or their parents should be pulled into top-level Pending.
    assert.equal(part.pendingKeys.has("hq0:aftermath-main"), false);
    assert.equal(part.pendingKeys.has("hq0:aftermath-sub"), false, "direct subthread of non-orchestrator parent must inherit keepPendingInGroup");
    assert.equal(part.pendingKeys.has("hq0:aftermath-grand"), false, "grandchild subthread must inherit keepPendingInGroup");
    assert.equal(part.pendingKeys.has("hq0:studio-orch"), false);
    assert.equal(part.pendingKeys.has("hq0:studio-task"), false, "project-matched pending child of orchestrator in keepPendingInGroup group must stay in group");

    const gamesEntries = part.customGroupThreads.get(games.id) ?? [];
    assert.deepEqual(
      new Set(gamesEntries.map((e) => e.key)),
      new Set(["hq0:aftermath-main", "hq0:studio-orch"]),
    );

    const aftermathGrp = part.orchestratorGroupsByKey.get("hq0:aftermath-main");
    assert.ok(aftermathGrp, "non-orchestrator parent with nested pending children must get a tree group");
    assert.equal(aftermathGrp.hasPendingDescendant, true);
    assert.equal(aftermathGrp.children.some((c) => c.key === "hq0:aftermath-sub"), true);

    const studioGrp = part.orchestratorGroupsByKey.get("hq0:studio-orch");
    assert.ok(studioGrp);
    assert.equal(studioGrp.hasPendingDescendant, true);
    assert.equal(studioGrp.children.some((c) => c.key === "hq0:studio-task"), true);

    // No custom yellow Pending pill on orchestratorParentRow either.
    const jsx = (type, props, key) => ({ type, props, key });
    const orchRow = orchestratorParentRow(jsx, "hq0:studio-orch", jsx("span", { children: "Studio" }, "c"), {
      customGroupId: games.id,
      isPending: true,
    });
    assert.doesNotMatch(orchRow.props.className, /t3-thread-pending-in-group/);
    const wrapChildren = Array.isArray(orchRow.props.children.props.children)
      ? orchRow.props.children.props.children
      : [orchRow.props.children.props.children];
    assert.equal(wrapChildren.some((el) => el?.props?.["data-t3-pending-badge"] === "true"), false);
  });
});

test("mo-8w8tx4 R1: keepPendingInGroup respects other custom groups, excludes scratch, preserves real parent lineage, and leaves non-pending forks visible", () => {
  withMemoryStorage(() => {
    const games = createCustomGroup("Games", { keepPendingInGroup: true });
    const work = createCustomGroup("Work");
    const altGames = createCustomGroup("Alt Games", { keepPendingInGroup: true });
    moveSection(customSectionId(games.id), "pending", true);
    moveSection(customSectionId(work.id), customSectionId(games.id), true);
    moveSection(customSectionId(altGames.id), customSectionId(work.id), true);

    const projects = [
      { id: "proj-aftermath", environmentId: "hq0", title: "Aftermath", workspaceRoot: "/repos/Aftermath" },
      { id: "proj-scratch", environmentId: "hq0", title: "Scratch", workspaceRoot: "/repos/Scratch", isScratch: true },
      { id: "proj-orch-tie", environmentId: "hq0", title: "OrchTie", workspaceRoot: "/repos/OrchTie" },
      { id: "proj-tie", environmentId: "hq0", title: "Tie", workspaceRoot: "/repos/Tie" },
    ];

    const mk = (id, title, extra = {}) => ({
      environmentId: "hq0",
      id,
      title,
      projectId: "proj-aftermath",
      updatedAt: "2026-12-24T01:00:00Z",
      ...extra,
    });

    // 1. Thread explicitly assigned to Work must NOT be pulled into Games (even with Games orchestrator or Games parent).
    const gamesOrch = mk("games-orch", "Aftermath Orchestrator");
    const workAssignedPending = mk("work-pend", "Work assigned task");
    const gamesRegParent = mk("games-reg", "Games regular parent", { projectId: "proj-regular" });
    const workChildOfGames = mk("work-child", "Work child of Games", {
      projectId: "proj-regular",
      lineage: { parentThreadId: "games-reg", parentEnvironmentId: "hq0" },
    });
    assignThreadToCustomGroup("hq0:games-orch", games.id);
    assignThreadToCustomGroup("hq0:work-pend", work.id);
    assignThreadToCustomGroup("hq0:games-reg", games.id);
    assignThreadToCustomGroup("hq0:work-child", work.id);

    // 2. Scratch orchestrator in Games must NOT pull unrelated pending scratch threads into Games.
    const scratchOrch = mk("scratch-orch", "Scratch Orchestrator", { projectId: "proj-scratch" });
    const scratchPending = mk("scratch-pend", "Unrelated scratch task", { projectId: "proj-scratch" });
    assignThreadToCustomGroup("hq0:scratch-orch", games.id);

    // 3. Real parent lineage overrides same-project match:
    //    - child of unassigned orchestrator stays nested under that orchestrator in Pending
    //    - child of parent in Work stays in Pending (not flat in Games)
    //    - child of pending sibling parent nests under that sibling parent in Games (not flat)
    const tieGamesAnchor = mk("tie-games", "Tie anchor in Games", { projectId: "proj-tie" });
    const tieAltAnchor = mk("tie-alt", "Tie anchor in Alt", { projectId: "proj-tie" });
    assignThreadToCustomGroup("hq0:tie-games", games.id);
    assignThreadToCustomGroup("hq0:tie-alt", altGames.id);

    const orchTieGamesAnchor = mk("orch-tie-games", "OrchTie anchor in Games", { projectId: "proj-orch-tie" });
    assignThreadToCustomGroup("hq0:orch-tie-games", games.id);
    const unassignedOrch = mk("unassigned-orch", "OrchTie Orchestrator", { projectId: "proj-orch-tie" });
    const childOfUnassignedOrch = mk("child-unassigned-orch", "Child of unassigned orch", {
      projectId: "proj-orch-tie",
      lineage: { parentThreadId: "unassigned-orch", parentEnvironmentId: "hq0" },
    });
    const workParent = mk("work-parent", "Tie parent in Work", { projectId: "proj-tie" });
    assignThreadToCustomGroup("hq0:work-parent", work.id);
    const childOfWorkParent = mk("child-work-parent", "Child of Work parent", {
      projectId: "proj-tie",
      lineage: { parentThreadId: "work-parent", parentEnvironmentId: "hq0" },
    });
    const pendingSiblingParent = mk("pend-sib-parent", "Pending sibling parent", { projectId: "proj-tie" });
    const pendingSiblingChild = mk("pend-sib-child", "Pending sibling child", {
      projectId: "proj-tie",
      lineage: { parentThreadId: "pend-sib-parent", parentEnvironmentId: "hq0" },
    });

    // 4. Non-pending fork of a regular thread in Games stays visible in Everything else.
    const nonPendingFork = mk("non-pend-fork", "Non-pending fork", {
      projectId: "proj-regular",
      lineage: { parentThreadId: "games-reg", parentEnvironmentId: "hq0" },
    });

    // Put tieAltAnchor BEFORE tieGamesAnchor in input array to verify sidebar group order (Games < Alt Games) wins.
    const all = [
      orchTieGamesAnchor,
      tieAltAnchor,
      tieGamesAnchor,
      gamesOrch,
      workAssignedPending,
      gamesRegParent,
      workChildOfGames,
      scratchOrch,
      scratchPending,
      unassignedOrch,
      childOfUnassignedOrch,
      workParent,
      childOfWorkParent,
      pendingSiblingParent,
      pendingSiblingChild,
      nonPendingFork,
    ];
    const rawPending = new Set([
      "hq0:work-pend",
      "hq0:work-child",
      "hq0:scratch-pend",
      "hq0:child-unassigned-orch",
      "hq0:child-work-parent",
      "hq0:pend-sib-parent",
      "hq0:pend-sib-child",
    ]);
    const s = getSidebarState();
    const part = partitionSidebarThreads({
      active: all,
      allThreads: all,
      projects,
      pendingKeys: rawPending,
      customGroups: s.customGroups,
      sectionOrder: s.order,
      pinnedGroups: s.pinnedGroups,
      pinnedThreads: s.pinnedThreads,
      threadOrder: s.threadOrder,
      sectionSortModes: s.sectionSortModes,
    });

    // Finding 1: Work-assigned pending threads stay in Pending, NOT nested under Games.
    assert.equal(part.pendingKeys.has("hq0:work-pend"), true, "Work-assigned pending thread must remain in Pending");
    assert.equal(part.pendingKeys.has("hq0:work-child"), true, "Work-assigned child of Games parent must remain in Pending");
    assert.equal(
      (part.orchestratorGroupsByKey.get("hq0:games-orch")?.children ?? []).some((c) => c.key === "hq0:work-pend"),
      false,
    );
    assert.equal(
      (part.orchestratorGroupsByKey.get("hq0:games-reg")?.children ?? []).some((c) => c.key === "hq0:work-child"),
      false,
    );

    // Finding 2: Unrelated scratch pending thread stays in Pending, NOT nested under scratch orchestrator in Games.
    assert.equal(part.pendingKeys.has("hq0:scratch-pend"), true, "scratch pending thread must stay in Pending");
    assert.equal(
      (part.orchestratorGroupsByKey.get("hq0:scratch-orch")?.children ?? []).some((c) => c.key === "hq0:scratch-pend"),
      false,
    );

    // Finding 3: Real parent lineage is preserved.
    assert.equal(part.pendingKeys.has("hq0:unassigned-orch"), true, "unassigned orchestrator promotes to Pending with its child");
    assert.equal(
      (part.orchestratorGroupsByKey.get("hq0:unassigned-orch")?.children ?? []).some((c) => c.key === "hq0:child-unassigned-orch"),
      true,
    );
    assert.equal(part.pendingKeys.has("hq0:work-parent"), true, "Work parent promotes to Pending with its pending child");
    assert.equal(
      (part.orchestratorGroupsByKey.get("hq0:work-parent")?.children ?? []).some((c) => c.key === "hq0:child-work-parent"),
      true,
      "child of Work parent nests under its parent in Pending, not flat in Games",
    );
    assert.equal(
      (part.customGroupThreads.get(games.id) ?? []).some((e) => e.key === "hq0:child-work-parent"),
      false,
    );
    // Pending sibling parent inherits Games (earlier in sidebar order than Alt Games), and its pending child nests under it.
    assert.equal(
      (part.customGroupThreads.get(games.id) ?? []).some((e) => e.key === "hq0:pend-sib-parent"),
      true,
      "deterministic sidebar group order picks Games over Alt Games",
    );
    assert.equal(
      (part.customGroupThreads.get(altGames.id) ?? []).some((e) => e.key === "hq0:pend-sib-parent"),
      false,
    );
    assert.equal(
      (part.customGroupThreads.get(games.id) ?? []).some((e) => e.key === "hq0:pend-sib-child"),
      false,
      "pending child of pending sibling parent nests under its parent instead of rendering flat",
    );
    assert.equal(
      (part.orchestratorGroupsByKey.get("hq0:pend-sib-parent")?.children ?? []).some((c) => c.key === "hq0:pend-sib-child"),
      true,
    );

    // Finding 4: Non-pending fork stays in Everything else (active), NOT hidden under games-reg.
    assert.equal(part.active.some((t) => t.id === "non-pend-fork"), true, "non-pending fork must stay visible in Everything else");
    assert.equal(
      (part.orchestratorGroupsByKey.get("hq0:games-reg")?.children ?? []).some((c) => c.key === "hq0:non-pend-fork"),
      false,
    );
  });
});

test("mo-8w8tx4 R2: Pass 3 respects explicit custom-group assignment under keepPendingInGroup orchestrator and non-pending child of pending root never vanishes", () => {
  withMemoryStorage(() => {
    const games = createCustomGroup("Games", { icon: "gamepad", keepPendingInGroup: true });
    const work = createCustomGroup("Work", { icon: "briefcase", keepPendingInGroup: false });

    const gamesOrch = { environmentId: "hq0", id: "games-orch", title: "Aftermath Orchestrator", projectId: "proj-aftermath", updatedAt: 9000 };
    const pendParent = { environmentId: "hq0", id: "par", title: "Aftermath Pending Task", projectId: "proj-aftermath", updatedAt: 8000 };
    const workWorkingKid = {
      environmentId: "hq0",
      id: "kid",
      title: "Work Assigned Working Child",
      projectId: "proj-other-q",
      lineage: { parentThreadId: "par", parentEnvironmentId: "hq0", relationshipToParent: "subagent" },
      updatedAt: 7000,
    };

    // Case C: two pending roots, one with a non-pending non-fork child.
    const pendRootA = { environmentId: "hq0", id: "pend-root-a", title: "Pending Root A", projectId: "proj-other", updatedAt: 6000 };
    const pendRootB = { environmentId: "hq0", id: "pend-root-b", title: "Pending Root B", projectId: "proj-other", updatedAt: 5000 };
    const normalChildOfA = {
      environmentId: "hq0",
      id: "child-of-a",
      title: "Non-Pending Child of A",
      projectId: "proj-other",
      lineage: { parentThreadId: "pend-root-a", parentEnvironmentId: "hq0", relationshipToParent: "subagent" },
      updatedAt: 4000,
    };

    assignThreadToCustomGroup("hq0:games-orch", games.id);
    assignThreadToCustomGroup("hq0:kid", work.id);

    const allThreads = [gamesOrch, pendParent, workWorkingKid, pendRootA, pendRootB, normalChildOfA];
    const s = getSidebarState();
    const part = partitionSidebarThreads({
      active: [gamesOrch, pendParent, pendRootA, pendRootB, normalChildOfA],
      working: [workWorkingKid],
      allThreads,
      projects: [],
      pendingKeys: new Set(["hq0:par", "hq0:pend-root-a", "hq0:pend-root-b"]),
      sectionOrder: ["pending", "working", customSectionId(games.id), customSectionId(work.id), "everything"],
      customGroups: s.customGroups,
      pinnedGroups: s.pinnedGroups,
      pinnedThreads: s.pinnedThreads,
      threadOrder: s.threadOrder,
      sectionSortModes: s.sectionSortModes,
    });

    // Case B: kid (explicitly assigned to Work) must stay in Working, NOT be pulled into Games under games-orch -> par.
    assert.equal(part.working.some((t) => t.id === "kid"), true, "Work-assigned working child must stay in Working");
    const gamesOrchKids = part.orchestratorGroupsByKey.get("hq0:games-orch")?.children ?? [];
    const parInGames = gamesOrchKids.find((c) => c.key === "hq0:par");
    assert.ok(parInGames, "unassigned pending parent nests under games-orch");
    assert.equal((parInGames.children ?? []).some((c) => c.key === "hq0:kid"), false, "kid must NOT nest under Games");

    // Case C: normalChildOfA must appear as a child group under pend-root-a (never vanish from sidebar).
    const pendRootAGroup = part.orchestratorGroupsByKey.get("hq0:pend-root-a");
    assert.ok(pendRootAGroup, "placed pending root with non-pending child must have an orchestrator group");
    assert.equal(
      (pendRootAGroup.children ?? []).some((c) => c.key === "hq0:child-of-a"),
      true,
      "non-pending child of pending root must remain visible under its parent",
    );

    // R3 F1: allThreads-only worker assigned to another group must NOT vanish (stays nested under Games orchestrator).
    const allOnlyWorker = {
      environmentId: "hq0",
      id: "all-only-worker",
      title: "AllThreads-only Worker",
      projectId: "proj-aftermath",
      lineage: { parentThreadId: "games-orch", parentEnvironmentId: "hq0", relationshipToParent: "subagent" },
      updatedAt: 3500,
    };
    const allOnlyGrandkid = {
      environmentId: "hq0",
      id: "all-only-grandkid",
      title: "AllThreads-only Grandchild",
      projectId: "proj-aftermath",
      lineage: { parentThreadId: "all-only-worker", parentEnvironmentId: "hq0", relationshipToParent: "subagent" },
      updatedAt: 3400,
    };
    assignThreadToCustomGroup("hq0:all-only-worker", work.id);
    const s2 = getSidebarState();
    const partF1 = partitionSidebarThreads({
      active: [gamesOrch],
      working: [],
      allThreads: [gamesOrch, allOnlyWorker, allOnlyGrandkid],
      projects: [],
      pendingKeys: new Set(),
      sectionOrder: ["pending", customSectionId(games.id), customSectionId(work.id), "everything"],
      customGroups: s2.customGroups,
      pinnedGroups: s2.pinnedGroups,
      pinnedThreads: s2.pinnedThreads,
      threadOrder: s2.threadOrder,
      sectionSortModes: s2.sectionSortModes,
    });
    const f1Kids = partF1.orchestratorGroupsByKey.get("hq0:games-orch")?.children ?? [];
    const f1WorkerNode = f1Kids.find((c) => c.key === "hq0:all-only-worker");
    assert.ok(f1WorkerNode, "allThreads-only worker assigned to Work must not vanish");
    assert.equal((f1WorkerNode.children ?? []).some((c) => c.key === "hq0:all-only-grandkid"), true, "grandchild of allThreads-only worker stays visible");

    // R3 F2: single pending root with an allThreads-only non-pending child must still build a group so the child is visible.
    const singleRoot = { environmentId: "hq0", id: "single-pend-root", title: "Single Pending Root", projectId: "proj-single", updatedAt: 3000 };
    const singleChild = {
      environmentId: "hq0",
      id: "single-pend-child",
      title: "Single Pending Root Child",
      projectId: "proj-single",
      lineage: { parentThreadId: "single-pend-root", parentEnvironmentId: "hq0", relationshipToParent: "subagent" },
      updatedAt: 2900,
    };
    const partF2 = partitionSidebarThreads({
      active: [singleRoot],
      working: [],
      allThreads: [singleRoot, singleChild],
      projects: [],
      pendingKeys: new Set(["hq0:single-pend-root"]),
      sectionOrder: ["pending", "everything"],
      customGroups: s2.customGroups,
      pinnedGroups: s2.pinnedGroups,
      pinnedThreads: s2.pinnedThreads,
      threadOrder: s2.threadOrder,
      sectionSortModes: s2.sectionSortModes,
    });
    const singleRootGroup = partF2.orchestratorGroupsByKey.get("hq0:single-pend-root");
    assert.ok(singleRootGroup, "single pending root with child must build an orchestrator group");
    assert.equal((singleRootGroup.children ?? []).some((c) => c.key === "hq0:single-pend-child"), true, "child of single pending root must remain visible");

    // R4-F1: single pending root must NOT pull a listed working child out of Working into Pending.
    const singleWorkingChild = {
      environmentId: "hq0",
      id: "single-working-child",
      title: "Running Child of Single Pending Root",
      projectId: "proj-single",
      lineage: { parentThreadId: "single-pend-root", parentEnvironmentId: "hq0", relationshipToParent: "subagent" },
      updatedAt: 2950,
    };
    const partR4F1 = partitionSidebarThreads({
      active: [singleRoot],
      working: [singleWorkingChild],
      allThreads: [singleRoot, singleWorkingChild],
      projects: [],
      pendingKeys: new Set(["hq0:single-pend-root"]),
      sectionOrder: ["pending", "working", "everything"],
      customGroups: s2.customGroups,
      pinnedGroups: s2.pinnedGroups,
      pinnedThreads: s2.pinnedThreads,
      threadOrder: s2.threadOrder,
      sectionSortModes: s2.sectionSortModes,
    });
    assert.equal(
      partR4F1.working.some((t) => `${t.environmentId}:${t.id}` === "hq0:single-working-child"),
      true,
      "listed working child of a single pending root must stay in Working",
    );
    const r4Group = partR4F1.orchestratorGroupsByKey.get("hq0:single-pend-root");
    assert.equal(
      (r4Group?.children ?? []).some((c) => c.key === "hq0:single-working-child"),
      false,
      "listed working child must not be nested under single pending root",
    );
  });
});

test("mo-a0bnxm: cross-node delegated and same-project workers nest under their project orchestrator instead of Everything else", () => {
  // DisplayTap Orchestrator runs on hq1 with hq1's projectId; workers run on hq0 with hq0's projectId.
  const projects = [
    {
      id: "proj-displaytap-hq1",
      environmentId: "hq1",
      name: "DisplayTap",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/DisplayTap",
    },
    {
      id: "proj-displaytap-hq0",
      environmentId: "hq0",
      name: "DisplayTap",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/DisplayTap",
    },
  ];
  const orch = {
    environmentId: "hq1",
    id: "orch-displaytap",
    title: "DisplayTap Orchestrator",
    projectId: "proj-displaytap-hq1",
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
  };
  const crossNodeDelegated = {
    environmentId: "hq0",
    id: "mo-zsirf0",
    title: "Implement mo-zsirf0",
    projectId: "proj-displaytap-hq0",
    delegatedFrom: { environmentId: "hq1", threadId: "orch-displaytap" },
    updatedAt: 8700,
    archivedAt: null,
    settledOverride: null,
  };
  const crossNodeProjectWorker = {
    environmentId: "hq0",
    id: "impl-mo-cfjnsj",
    title: "Implement mo-cfjnsj (18.228)",
    projectId: "proj-displaytap-hq0",
    parentThreadId: null,
    updatedAt: 8500,
    archivedAt: null,
    settledOverride: null,
  };
  const worktreeOnlyWorker = {
    environmentId: "hq0",
    id: "wt-worker",
    title: "Worktree-only DisplayTap task",
    projectId: "proj-unknown-id",
    worktreePath: "/home/Storage/Projects/repositories/.worktrees/DynacomSolutions/mo-task/DisplayTap",
    updatedAt: 8400,
    archivedAt: null,
    settledOverride: null,
  };

  for (const expanded of [false, true]) {
    const customGroups = {
      groups: [{ id: "orchestrators", name: "Orchestrators", expanded }],
      assignments: { "hq1:orch-displaytap": "orchestrators" },
    };
    const result = partitionSidebarThreads({
      active: [orch, crossNodeDelegated, crossNodeProjectWorker, worktreeOnlyWorker],
      working: [],
      allThreads: [orch, crossNodeDelegated, crossNodeProjectWorker, worktreeOnlyWorker],
      projects,
      connectedEnvironmentIds: ["hq0", "hq1"],
      pendingKeys: new Set(),
      customGroups,
      sectionOrder: ["pending", "custom:orchestrators", "working", "everything", "snoozed", "settled"],
    });
    assert.deepEqual(
      result.active.map((t) => t.id),
      [],
      `DisplayTap workers must not fall into Everything else (expanded=${expanded})`,
    );
    assert.deepEqual(
      (result.orchestratorGroupsByKey.get("hq1:orch-displaytap")?.children ?? []).map((c) => c.thread.id).sort(),
      ["impl-mo-cfjnsj", "mo-zsirf0", "wt-worker"],
      `cross-node delegated and project workers must nest under DisplayTap Orchestrator (expanded=${expanded})`,
    );
  }
});

test("mo-6do47f: cross-node delegatedFrom shapes, canonical repo matching with partial metadata, and keepPendingInGroup stability", () => {
  const orch = {
    environmentId: "hq1",
    id: "orch-alpha",
    title: "Alpha Orchestrator",
    projectId: "proj-alpha-hq1",
    updatedAt: 9500,
    archivedAt: null,
    settledOverride: null,
  };
  const projects = [
    {
      id: "proj-alpha-hq1",
      environmentId: "hq1",
      name: "Alpha",
      workspaceRoot: "/home/Storage/Projects/repositories/ExampleOrg/Alpha",
    },
  ];
  // 1. Metadata-nested delegatedFrom object with parentEnvironmentId / parentThreadId.
  const workerMetaObj = {
    environmentId: "hq0",
    id: "mcp:launch:w-meta",
    title: "Meta delegated worker",
    parentThreadId: null,
    metadata: { delegatedFrom: { parentEnvironmentId: "hq1", parentThreadId: "orch-alpha" } },
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
  };
  // 2. Lineage-nested delegatedFrom string "envId:threadId".
  const workerLineageStr = {
    environmentId: "hq0",
    id: "mcp:launch:w-lineage",
    title: "Lineage string worker",
    parentThreadId: null,
    lineage: { delegatedFrom: "hq1:orch-alpha" },
    updatedAt: 8900,
    archivedAt: null,
    settledOverride: null,
  };
  // 3. Inline repo/worktree metadata on remote node with no project entry on hq0.
  const workerRepoOnly = {
    environmentId: "hq0",
    id: "mcp:launch:w-repo",
    title: "Repo-only remote worker",
    projectId: "proj-alpha-hq0",
    parentThreadId: null,
    repo: "ExampleOrg/Alpha.git",
    updatedAt: 8800,
    archivedAt: null,
    settledOverride: null,
  };
  // 4. Remote worker with shell input-required flag but empty raw pendingKeys set.
  const workerPendingFlag = {
    environmentId: "hq0",
    id: "mcp:launch:w-input",
    title: "Input-required remote worker",
    projectId: "proj-alpha-hq0",
    parentThreadId: null,
    delegatedFrom: { environmentId: "hq1", threadId: "orch-alpha" },
    hasPendingUserInput: true,
    updatedAt: 8700,
    archivedAt: null,
    settledOverride: null,
  };

  // Without keepPendingInGroup: non-pending workers nest under Alpha Orchestrator,
  // and pending worker (provided by pendingAtom via pendingKeys) surfaces in Pending (never Everything else).
  const resDefault = partitionSidebarThreads({
    active: [orch, workerMetaObj, workerLineageStr, workerRepoOnly, workerPendingFlag],
    working: [],
    allThreads: [orch, workerMetaObj, workerLineageStr, workerRepoOnly, workerPendingFlag],
    projects,
    connectedEnvironmentIds: ["hq0", "hq1"],
    pendingKeys: new Set(["hq0:mcp:launch:w-input"]),
    customGroups: {
      groups: [{ id: "orchestrators", name: "Orchestrators", expanded: false, keepPendingInGroup: false }],
      assignments: { "hq1:orch-alpha": "orchestrators" },
    },
    sectionOrder: ["pending", "custom:orchestrators", "working", "everything", "snoozed", "settled"],
  });
  assert.deepEqual(resDefault.active.map((t) => t.id), []);
  assert.equal(resDefault.pendingKeys.has("hq1:orch-alpha"), true);
  assert.deepEqual(
    (resDefault.orchestratorGroupsByKey.get("hq1:orch-alpha")?.children ?? []).map((c) => c.thread.id).sort(),
    ["mcp:launch:w-input", "mcp:launch:w-lineage", "mcp:launch:w-meta", "mcp:launch:w-repo"],
  );

  // With keepPendingInGroup: Alpha Orchestrator stays in its custom group and keeps its
  // pending cross-node worker nested underneath it instead of flashing in Everything else.
  const resKeep = partitionSidebarThreads({
    active: [orch, workerMetaObj, workerLineageStr, workerRepoOnly, workerPendingFlag],
    working: [],
    allThreads: [orch, workerMetaObj, workerLineageStr, workerRepoOnly, workerPendingFlag],
    projects,
    connectedEnvironmentIds: ["hq0", "hq1"],
    pendingKeys: new Set(["hq0:mcp:launch:w-input"]),
    customGroups: {
      groups: [{ id: "orchestrators", name: "Orchestrators", expanded: false, keepPendingInGroup: true }],
      assignments: { "hq1:orch-alpha": "orchestrators" },
    },
    sectionOrder: ["pending", "custom:orchestrators", "working", "everything", "snoozed", "settled"],
  });
  assert.deepEqual(resKeep.active.map((t) => t.id), []);
  assert.equal(resKeep.pendingKeys.has("hq0:mcp:launch:w-input"), false);
  assert.deepEqual(
    (resKeep.customGroupThreads.get("orchestrators") ?? []).map((e) => e.key),
    ["hq1:orch-alpha"],
  );
  assert.equal(resKeep.customGroupThreads.get("orchestrators")[0].isPending, true);
  assert.deepEqual(
    (resKeep.orchestratorGroupsByKey.get("hq1:orch-alpha")?.children ?? []).map((c) => c.thread.id).sort(),
    ["mcp:launch:w-input", "mcp:launch:w-lineage", "mcp:launch:w-meta", "mcp:launch:w-repo"],
  );
});

test("mo-6do47f: cross-node pending project worker without delegatedFrom retains keepPendingInGroup via canonical repo name", () => {
  const orch = {
    environmentId: "hq1",
    id: "orch-beta",
    title: "Beta Orchestrator",
    projectId: "proj-beta-hq1",
    updatedAt: 9500,
    archivedAt: null,
    settledOverride: null,
  };
  const projects = [
    {
      id: "proj-beta-hq1",
      environmentId: "hq1",
      name: "Beta",
      workspaceRoot: "/home/Storage/Projects/repositories/ExampleOrg/Beta",
    },
    {
      id: "proj-beta-hq0",
      environmentId: "hq0",
      name: "Beta",
      workspaceRoot: "/home/Storage/Projects/repositories/ExampleOrg/Beta",
    },
  ];
  const remotePendingWorker = {
    environmentId: "hq0",
    id: "mcp:launch:b-1",
    title: "Remote Beta worker",
    projectId: "proj-beta-hq0",
    parentThreadId: null,
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
  };
  const result = partitionSidebarThreads({
    active: [orch, remotePendingWorker],
    working: [],
    allThreads: [orch, remotePendingWorker],
    projects,
    connectedEnvironmentIds: ["hq0", "hq1"],
    pendingKeys: new Set(["hq0:mcp:launch:b-1"]),
    customGroups: {
      groups: [{ id: "orchestrators", name: "Orchestrators", expanded: true, keepPendingInGroup: true }],
      assignments: { "hq1:orch-beta": "orchestrators" },
    },
    sectionOrder: ["pending", "custom:orchestrators", "working", "everything", "snoozed", "settled"],
  });
  assert.deepEqual(result.active.map((t) => t.id), []);
  assert.equal(result.pendingKeys.has("hq0:mcp:launch:b-1"), false);
  assert.equal(result.customGroupThreads.get("orchestrators")[0].key, "hq1:orch-beta");
  assert.equal(result.customGroupThreads.get("orchestrators")[0].isPending, true);
  assert.deepEqual(
    (result.orchestratorGroupsByKey.get("hq1:orch-beta")?.children ?? []).map((c) => c.thread.id),
    ["mcp:launch:b-1"],
  );
});

test("mo-6do47f R1: M1 no vanishing flagged thread, M3 no cross-org nesting, M4 no cwd subfolder hijack, M5 bare mcp:launch parent, metadata fork", () => {
  // M1: Shell with hasPendingApprovals=true but NOT in pendingKeys (e.g. auth_refresh / disconnected / loaded empty projection)
  // must stay visible in active ("Everything else") instead of vanishing.
  const orphanFlagged = {
    environmentId: "hq0",
    id: "mcp:launch:orphan-1",
    title: "Unowned flagged thread",
    projectId: "proj-orphan",
    hasPendingApprovals: true,
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
  };
  const m1Res = partitionSidebarThreads({
    active: [orphanFlagged],
    allThreads: [orphanFlagged],
    projects: [],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(),
  });
  assert.deepEqual(m1Res.active.map((t) => t.id), ["mcp:launch:orphan-1"]);
  assert.equal(m1Res.pendingKeys.has("hq0:mcp:launch:orphan-1"), false);

  // M3: Worker with repo OrgB/api must NEVER nest under OrgA/api Orchestrator.
  const orchOrgA = {
    environmentId: "hq1",
    id: "orch-orga-api",
    title: "api Orchestrator",
    projectId: "proj-orga-api",
    repo: "OrgA/api",
    updatedAt: 9000,
    archivedAt: null,
    settledOverride: null,
  };
  const workerOrgB = {
    environmentId: "hq0",
    id: "mcp:launch:orgb-worker",
    title: "OrgB worker",
    projectId: "proj-orgb-api",
    repo: "OrgB/api",
    updatedAt: 8500,
    archivedAt: null,
    settledOverride: null,
  };
  const m3Res = partitionSidebarThreads({
    active: [orchOrgA, workerOrgB],
    allThreads: [orchOrgA, workerOrgB],
    projects: [
      { id: "proj-orga-api", environmentId: "hq1", name: "api", workspaceRoot: "/home/Storage/Projects/repositories/OrgA/api" },
      { id: "proj-orgb-api", environmentId: "hq0", name: "api", workspaceRoot: "/home/Storage/Projects/repositories/OrgB/api" },
    ],
    connectedEnvironmentIds: ["hq0", "hq1"],
    pendingKeys: new Set(),
  });
  assert.deepEqual(m3Res.active.map((t) => t.id), ["orch-orga-api", "mcp:launch:orgb-worker"]);
  assert.deepEqual(m3Res.orchestratorGroupsByKey.get("hq1:orch-orga-api")?.children ?? [], []);

  // M4: Alpha worker on hq0 with cwd .../Alpha/docs must nest under Alpha Orchestrator on hq1,
  // NOT under an unrelated Docs Orchestrator on hq0.
  const alphaOrch = {
    environmentId: "hq1",
    id: "orch-alpha",
    title: "Alpha Orchestrator",
    projectId: "proj-alpha-hq1",
    updatedAt: 9200,
    archivedAt: null,
    settledOverride: null,
  };
  const docsOrch = {
    environmentId: "hq0",
    id: "orch-docs",
    title: "Docs Orchestrator",
    projectId: "proj-docs-hq0",
    updatedAt: 9100,
    archivedAt: null,
    settledOverride: null,
  };
  const alphaWorkerInDocsCwd = {
    environmentId: "hq0",
    id: "mcp:launch:alpha-docs",
    title: "Edit Alpha docs",
    projectId: "proj-alpha-hq0",
    workspaceRoot: "/home/Storage/Projects/repositories/.worktrees/OrgA/task-1/Alpha",
    cwd: "/home/Storage/Projects/repositories/.worktrees/OrgA/task-1/Alpha/docs",
    updatedAt: 8900,
    archivedAt: null,
    settledOverride: null,
  };
  const m4Res = partitionSidebarThreads({
    active: [alphaOrch, docsOrch, alphaWorkerInDocsCwd],
    allThreads: [alphaOrch, docsOrch, alphaWorkerInDocsCwd],
    projects: [
      { id: "proj-alpha-hq1", environmentId: "hq1", name: "Alpha", workspaceRoot: "/home/Storage/Projects/repositories/OrgA/Alpha" },
      { id: "proj-alpha-hq0", environmentId: "hq0", name: "Alpha", workspaceRoot: "/home/Storage/Projects/repositories/OrgA/Alpha" },
      { id: "proj-docs-hq0", environmentId: "hq0", name: "Docs", workspaceRoot: "/home/Storage/Projects/repositories/OrgA/Docs" },
    ],
    connectedEnvironmentIds: ["hq0", "hq1"],
    pendingKeys: new Set(),
  });
  assert.deepEqual(
    (m4Res.orchestratorGroupsByKey.get("hq1:orch-alpha")?.children ?? []).map((c) => c.thread.id),
    ["mcp:launch:alpha-docs"],
  );
  assert.deepEqual(m4Res.orchestratorGroupsByKey.get("hq0:orch-docs")?.children ?? [], []);

  // M5: Bare mcp:launch:* string in delegatedFrom nests under same-env parent.
  const parentOrch = {
    environmentId: "hq0",
    id: "mcp:launch:aaaa1111",
    title: "Delta Orchestrator",
    projectId: "proj-delta",
    updatedAt: 9500,
    archivedAt: null,
    settledOverride: null,
  };
  const bareDelegatedChild = {
    environmentId: "hq0",
    id: "mcp:launch:child-bare",
    title: "Bare delegated child",
    projectId: "proj-other",
    delegatedFrom: "mcp:launch:aaaa1111",
    updatedAt: 9400,
    archivedAt: null,
    settledOverride: null,
  };
  // Minor: Fork or sideChat declared only in metadata.lineage must NOT be pulled in from allThreads.
  const metadataFork = {
    environmentId: "hq0",
    id: "mcp:launch:fork-meta",
    title: "Metadata fork",
    projectId: "proj-other",
    metadata: { lineage: { parentThreadId: "mcp:launch:aaaa1111", relationshipToParent: "fork" } },
    updatedAt: 9300,
    archivedAt: null,
    settledOverride: null,
  };
  const metadataSideChat = {
    environmentId: "hq0",
    id: "mcp:launch:sidechat-meta",
    title: "Metadata side chat",
    projectId: "proj-other",
    metadata: { lineage: { parentThreadId: "mcp:launch:aaaa1111", sideChat: true } },
    updatedAt: 9250,
    archivedAt: null,
    settledOverride: null,
  };
  assert.equal(isForkThread(metadataFork), true);
  const m5Res = partitionSidebarThreads({
    active: [parentOrch, bareDelegatedChild],
    allThreads: [parentOrch, bareDelegatedChild, metadataFork, metadataSideChat],
    projects: [],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: new Set(),
  });
  assert.deepEqual(
    (m5Res.orchestratorGroupsByKey.get("hq0:mcp:launch:aaaa1111")?.children ?? []).map((c) => c.thread.id),
    ["mcp:launch:child-bare"],
  );
  assert.equal(m5Res.claimedKeys.has("hq0:mcp:launch:fork-meta"), false);
  assert.equal(m5Res.claimedKeys.has("hq0:mcp:launch:sidechat-meta"), false);

  // R2 Must Fix: Same-org, different-repo, same-project-title MUST still nest (and work with keepPendingInGroup).
  // Live example: t3-infinity Orchestrator hosted in ThomasMcFarlane/t3-custom-frontend vs ThomasMcFarlane/t3-infinity worker.
  const r2Projects = [
    {
      environmentId: "hq0",
      id: "proj-custom-fe",
      name: "t3-infinity",
      repositoryIdentity: { owner: "ThomasMcFarlane", name: "t3-custom-frontend" },
    },
    {
      environmentId: "hq1",
      id: "proj-t3-inf",
      name: "t3-infinity",
      repositoryIdentity: { owner: "ThomasMcFarlane", name: "t3-infinity" },
    },
    {
      environmentId: "hq1",
      id: "proj-other-org-inf",
      name: "t3-infinity",
      repositoryIdentity: { canonicalKey: "github.com/OtherOrg/t3-infinity" },
    },
  ];
  const r2Orch = {
    environmentId: "hq0",
    id: "orch-t3-inf",
    title: "t3-infinity Orchestrator",
    projectId: "proj-custom-fe",
    updatedAt: 9900,
    archivedAt: null,
    settledOverride: null,
  };
  const r2SameOrgWorker = {
    environmentId: "hq1",
    id: "mcp:launch:t3inf-same-org",
    title: "Same-org different-repo worker",
    projectId: "proj-t3-inf",
    updatedAt: 9800,
    archivedAt: null,
    settledOverride: null,
  };
  const r2OtherOrgWorker = {
    environmentId: "hq1",
    id: "mcp:launch:t3inf-other-org",
    title: "Other-org canonicalKey worker",
    projectId: "proj-other-org-inf",
    updatedAt: 9700,
    archivedAt: null,
    settledOverride: null,
  };
  const r2Res = partitionSidebarThreads({
    active: [r2Orch, r2SameOrgWorker, r2OtherOrgWorker],
    allThreads: [r2Orch, r2SameOrgWorker, r2OtherOrgWorker],
    projects: r2Projects,
    connectedEnvironmentIds: ["hq0", "hq1"],
    pendingKeys: new Set(),
  });
  assert.deepEqual(
    (r2Res.orchestratorGroupsByKey.get("hq0:orch-t3-inf")?.children ?? []).map((c) => c.thread.id),
    ["mcp:launch:t3inf-same-org"],
  );
  assert.equal(r2Res.active.some((t) => t.id === "mcp:launch:t3inf-other-org"), true);
  assert.equal(r2Res.active.some((t) => t.id === "mcp:launch:t3inf-same-org"), false);

  // R2 keepPendingInGroup: same-org different-repo worker stays in the custom group with its orchestrator.
  const r2KeepRes = partitionSidebarThreads({
    active: [r2Orch, r2SameOrgWorker],
    allThreads: [r2Orch, r2SameOrgWorker],
    projects: r2Projects,
    connectedEnvironmentIds: ["hq0", "hq1"],
    pendingKeys: new Set(["hq1:mcp:launch:t3inf-same-org"]),
    customGroups: {
      groups: [{ id: "g-t3", name: "T3", keepPendingInGroup: true }],
      assignments: { "hq0:orch-t3-inf": "g-t3" },
    },
  });
  assert.equal(r2KeepRes.pendingKeys.has("hq1:mcp:launch:t3inf-same-org"), false);
  assert.deepEqual(
    (r2KeepRes.orchestratorGroupsByKey.get("hq0:orch-t3-inf")?.children ?? []).map((c) => c.thread.id),
    ["mcp:launch:t3inf-same-org"],
  );
});

test("mo-1afsq9: Inbox sidebar row rolls up needing-input badge from any live pending thread", () => {
  const inboxKey = "hq0:inbox-thread";
  const roamoraKey = "hq0:roamora-thread";
  const workerKey = "hq1:worker-approval-thread";

  // No pending questions or approvals anywhere -> neither Inbox nor regular threads show badge.
  assert.equal(shouldShowNeedsInputIndicator(inboxKey, new Set(), { inTrialShelf: "inbox" }), false);
  assert.equal(shouldShowNeedsInputIndicator(roamoraKey, new Set(), { inTrialShelf: false }), false);
  assert.equal(shouldShowNeedsInputIndicator(inboxKey, null, { inTrialShelf: "inbox" }), false);

  // Another live thread (e.g. roamora with open Momento question) is pending ->
  // both roamora AND the pinned Inbox row show the needing-input indicator,
  // while unrelated threads do not.
  const roamoraPending = new Set([roamoraKey]);
  assert.equal(shouldShowNeedsInputIndicator(roamoraKey, roamoraPending, { inTrialShelf: false }), true);
  assert.equal(shouldShowNeedsInputIndicator(inboxKey, roamoraPending, { inTrialShelf: "inbox" }), true);
  assert.equal(shouldShowNeedsInputIndicator(workerKey, roamoraPending, { inTrialShelf: false }), false);
  assert.equal(shouldShowNeedsInputIndicator(inboxKey, roamoraPending, { inTrialShelf: false }), false);

  // Cross-node worker with pending approval also rolls up into Inbox row.
  const crossNodePending = new Set([workerKey]);
  assert.equal(shouldShowNeedsInputIndicator(inboxKey, crossNodePending, { inTrialShelf: "inbox" }), true);
  assert.equal(shouldShowNeedsInputIndicator(inboxKey, [workerKey], { inTrialShelf: "inbox" }), true);

  // Inbox row itself carries data-t3-inbox-needs-input when hasPending is true and omits it when false.
  const jsx = (type, props, key) => ({ type, props, key });
  const inboxThread = { environmentId: "hq0", id: "inbox-thread", title: "Inbox" };
  const rowWithPending = inboxTopRow(jsx, inboxThread, { key: inboxKey, hasPending: true, row: "child" });
  assert.equal(rowWithPending.props["data-t3-inbox-row"], "true");
  assert.equal(rowWithPending.props["data-t3-inbox-needs-input"], "true");

  const rowWithoutPending = inboxTopRow(jsx, inboxThread, { key: inboxKey, hasPending: false, row: "child" });
  assert.equal(rowWithoutPending.props["data-t3-inbox-needs-input"], undefined);

  // Rolling up the badge does NOT duplicate Inbox into Pending or break its pinned top position.
  const roamoraThread = {
    environmentId: "hq0",
    id: "roamora-thread",
    title: "Roamora Orchestrator",
    updatedAt: 5000,
    archivedAt: null,
    settledOverride: null,
  };
  const part = partitionSidebarThreads({
    active: [inboxThread, roamoraThread],
    allThreads: [inboxThread, roamoraThread],
    connectedEnvironmentIds: ["hq0"],
    pendingKeys: roamoraPending,
  });
  assert.equal(part.inboxKey, inboxKey);
  assert.equal(part.pendingKeys.has(inboxKey), false);
  assert.equal(part.pendingKeys.has(roamoraKey), true);
  assert.equal(part.active.some((t) => t.id === "inbox-thread"), false);
});
