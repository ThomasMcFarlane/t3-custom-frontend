import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function installMemoryLocalStorage() {
  const store = new Map();
  const storage = {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  return storage;
}

const storage = installMemoryLocalStorage();

const {
  sectionInputLevelKey,
  DEFAULT_INPUT_DISPLAY_LEVEL,
  INPUT_DISPLAY_LEVELS,
  customSectionId,
  createCustomGroup,
  deleteCustomGroup,
  getSectionInputLevel,
  isSectionTopLevelInputOnly,
  setSectionInputLevel,
  toggleSectionInputLevel,
  reloadSidebarState,
  partitionSidebarThreads,
  shouldSuppressSubagentPending,
  sectionMenuItems,
  sectionDragWrap,
  getSidebarState,
} = await import("../src/sidebar-sections.js");

function makeJsx() {
  return function jsx(type, props = {}, key = undefined) {
    return { type, props, key };
  };
}

function findNodes(node, predicate, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) findNodes(item, predicate, out);
    return out;
  }
  if (typeof node === "object") {
    if (predicate(node)) out.push(node);
    const children = node.props?.children;
    if (children !== undefined) findNodes(children, predicate, out);
  }
  return out;
}

function makeThread({
  id,
  env = "hq0",
  title = id,
  projectId = "proj-1",
  updatedAt = 1000,
  delegatedFrom = undefined,
  lineage = undefined,
  isSubagent = false,
  settledAt = null,
} = {}) {
  return {
    id,
    environmentId: env,
    title,
    projectId,
    updatedAt,
    createdAt: updatedAt,
    settledAt,
    ...(delegatedFrom ? { delegatedFrom } : {}),
    ...(lineage ? { lineage } : {}),
    ...(isSubagent ? { isSubagent: true, source: { kind: "subagent" } } : {}),
  };
}

test("sectionInputLevels defaults to subthreads and persists per group", () => {
  storage.clear();
  reloadSidebarState();

  assert.deepEqual(INPUT_DISPLAY_LEVELS, ["subthreads", "top-level"]);
  assert.equal(DEFAULT_INPUT_DISPLAY_LEVEL, "subthreads");
  assert.equal(getSectionInputLevel("pending"), "subthreads");
  assert.equal(getSectionInputLevel("custom:alpha"), "subthreads");
  assert.equal(isSectionTopLevelInputOnly("pending"), false);

  assert.equal(setSectionInputLevel("pending", "top-level"), "top-level");
  assert.equal(getSectionInputLevel("pending"), "top-level");
  assert.equal(isSectionTopLevelInputOnly("pending"), true);
  assert.equal(getSectionInputLevel("custom:alpha"), "subthreads");

  // Persists across reloadSidebarState()
  const raw = JSON.parse(storage.getItem(sectionInputLevelKey));
  assert.equal(raw.pending, "top-level");

  reloadSidebarState();
  assert.equal(getSectionInputLevel("pending"), "top-level");
  assert.equal(getSectionInputLevel("custom:alpha"), "subthreads");

  // Toggle flips back and forth
  assert.equal(toggleSectionInputLevel("pending"), "subthreads");
  assert.equal(toggleSectionInputLevel("custom:alpha"), "top-level");
  assert.equal(getSectionInputLevel("pending"), "subthreads");
  assert.equal(getSectionInputLevel("custom:alpha"), "top-level");

  // Section id aliases normalise consistently
  setSectionInputLevel("orchestrators", "top-level");
  assert.equal(getSectionInputLevel("custom:orchestrators"), "top-level");
  setSectionInputLevel("active", "top-level");
  assert.equal(getSectionInputLevel("everything"), "top-level");
});

test("sectionInputLevels falls back safely on corrupted storage values", () => {
  storage.clear();
  storage.setItem(sectionInputLevelKey, "{not-valid-json");
  reloadSidebarState();
  assert.equal(getSectionInputLevel("pending"), "subthreads");
  assert.deepEqual(getSidebarState().sectionInputLevels, {});

  storage.setItem(sectionInputLevelKey, JSON.stringify(["top-level"]));
  reloadSidebarState();
  assert.equal(getSectionInputLevel("pending"), "subthreads");
  assert.deepEqual(getSidebarState().sectionInputLevels, {});

  storage.setItem(
    sectionInputLevelKey,
    JSON.stringify({
      pending: "bogus-level",
      working: "top-level",
      pinned: "top-level",
      everything: 42,
      "custom:beta": null,
    }),
  );
  reloadSidebarState();
  assert.equal(getSectionInputLevel("pending"), "subthreads");
  assert.equal(getSectionInputLevel("working"), "top-level");
  assert.equal(getSectionInputLevel("everything"), "subthreads");
  assert.equal(getSectionInputLevel("custom:beta"), "subthreads");
  assert.equal("pinned" in getSidebarState().sectionInputLevels, false);
});

test("setSectionInputLevel preserves concurrent storage writes for other groups", () => {
  storage.clear();
  reloadSidebarState();

  // Simulate another window writing custom:other directly to localStorage
  storage.setItem(sectionInputLevelKey, JSON.stringify({ "custom:other": "top-level" }));
  setSectionInputLevel("pending", "top-level");

  const stored = JSON.parse(storage.getItem(sectionInputLevelKey));
  assert.equal(stored["custom:other"], "top-level");
  assert.equal(stored.pending, "top-level");
});

test("partitionSidebarThreads: collapsed orchestrator respects top-level vs subthreads", () => {
  const orch = makeThread({ id: "orch-1", title: "Platform Orchestrator", updatedAt: 300 });
  const child = makeThread({
    id: "child-1",
    title: "Worker Task",
    updatedAt: 200,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-1" },
  });
  const pendingKeys = new Set(["hq0:child-1"]);

  // Default: subthreads mode surfaces the pending child
  const subResult = partitionSidebarThreads({
    active: [orch, child],
    allThreads: [orch, child],
    pendingKeys,
    orchestratorExpanded: { "hq0:orch-1": false },
    sectionInputLevels: { pending: "subthreads" },
  });
  const subGroup = subResult.orchestratorGroupsByKey.get("hq0:orch-1");
  assert.ok(subGroup, "orchestrator group should exist in Pending");
  assert.equal(subGroup.section, "pending");
  assert.equal(subGroup.hasPendingDescendant, true);
  assert.deepEqual(subGroup.visibleChildren.map((c) => c.key), ["hq0:child-1"]);
  assert.equal(shouldSuppressSubagentPending(subGroup, pendingKeys), true);

  // Top-level mode hides the collapsed pending child and keeps rollup on orchestrator
  const topResult = partitionSidebarThreads({
    active: [orch, child],
    allThreads: [orch, child],
    pendingKeys,
    orchestratorExpanded: { "hq0:orch-1": false },
    sectionInputLevels: { pending: "top-level" },
  });
  const topGroup = topResult.orchestratorGroupsByKey.get("hq0:orch-1");
  assert.ok(topGroup, "orchestrator group should exist in Pending");
  assert.equal(topGroup.section, "pending");
  assert.equal(topGroup.hasPendingDescendant, true);
  assert.deepEqual(topGroup.visibleChildren, []);
  assert.equal(shouldSuppressSubagentPending(topGroup, pendingKeys), false);
});

test("partitionSidebarThreads: nested delegated subthreads roll up cleanly", () => {
  const orch = makeThread({ id: "orch-nested", title: "Release Orchestrator", updatedAt: 500 });
  const child = makeThread({
    id: "child-mid",
    title: "Mid Coordinator",
    updatedAt: 400,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-nested" },
  });
  const grandchild = makeThread({
    id: "grand-1",
    title: "Deep Worker",
    updatedAt: 300,
    delegatedFrom: { environmentId: "hq0", threadId: "child-mid" },
  });
  const pendingKeys = new Set(["hq0:grand-1"]);

  const subRes = partitionSidebarThreads({
    active: [orch, child, grandchild],
    allThreads: [orch, child, grandchild],
    pendingKeys,
    orchestratorExpanded: { "hq0:orch-nested": false },
    sectionInputLevels: { pending: "subthreads" },
  });
  const subOrch = subRes.orchestratorGroupsByKey.get("hq0:orch-nested");
  assert.equal(subOrch.hasPendingDescendant, true);
  assert.deepEqual(subOrch.visibleChildren.map((c) => c.key), ["hq0:child-mid"]);
  assert.equal(subOrch.visibleChildren[0].hasPendingDescendant, true);
  assert.deepEqual(subOrch.visibleChildren[0].visibleChildren.map((c) => c.key), ["hq0:grand-1"]);

  const topRes = partitionSidebarThreads({
    active: [orch, child, grandchild],
    allThreads: [orch, child, grandchild],
    pendingKeys,
    orchestratorExpanded: { "hq0:orch-nested": false },
    sectionInputLevels: { pending: "top-level" },
  });
  const topOrch = topRes.orchestratorGroupsByKey.get("hq0:orch-nested");
  assert.equal(topOrch.hasPendingDescendant, true);
  assert.deepEqual(topOrch.visibleChildren, []);
});

test("partitionSidebarThreads: multiple custom groups keep independent input-level settings", () => {
  const orchA = makeThread({ id: "orch-a", title: "Alpha Orchestrator", projectId: "proj-a", updatedAt: 500 });
  const childA = makeThread({
    id: "child-a",
    title: "Alpha Worker",
    projectId: "proj-a",
    updatedAt: 400,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-a" },
  });
  const orchB = makeThread({ id: "orch-b", title: "Beta Orchestrator", projectId: "proj-b", updatedAt: 500 });
  const childB = makeThread({
    id: "child-b",
    title: "Beta Worker",
    projectId: "proj-b",
    updatedAt: 400,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-b" },
  });

  const customGroups = {
    groups: [
      { id: "alpha", name: "Alpha", expanded: true, icon: "folder", keepPendingInGroup: true },
      { id: "beta", name: "Beta", expanded: true, icon: "folder", keepPendingInGroup: true },
    ],
    assignments: {
      "hq0:orch-a": "alpha",
      "hq0:orch-b": "beta",
    },
  };
  const pendingKeys = new Set(["hq0:child-a", "hq0:child-b"]);

  const result = partitionSidebarThreads({
    active: [orchA, childA, orchB, childB],
    allThreads: [orchA, childA, orchB, childB],
    pendingKeys,
    customGroups,
    sectionOrder: ["pending", customSectionId("alpha"), customSectionId("beta"), "everything", "working", "snoozed", "settled"],
    orchestratorExpanded: { "hq0:orch-a": false, "hq0:orch-b": false },
    sectionInputLevels: {
      [customSectionId("alpha")]: "top-level",
      [customSectionId("beta")]: "subthreads",
    },
  });

  const grpA = result.orchestratorGroupsByKey.get("hq0:orch-a");
  const grpB = result.orchestratorGroupsByKey.get("hq0:orch-b");

  assert.equal(grpA.hasPendingDescendant, true);
  assert.deepEqual(grpA.visibleChildren, [], "alpha (top-level) must hide collapsed pending child");
  assert.equal(grpB.hasPendingDescendant, true);
  assert.deepEqual(grpB.visibleChildren.map((c) => c.key), ["hq0:child-b"], "beta (subthreads) must surface pending child");

  const alphaEntries = result.customGroupThreads.get("alpha");
  assert.equal(alphaEntries[0].key, "hq0:orch-a");
  assert.equal(alphaEntries[0].isPending, true);
});

test("partitionSidebarThreads: active route thread and draft remain visible in top-level mode", () => {
  const orch = makeThread({ id: "orch-r", title: "Route Orchestrator", updatedAt: 500 });
  const pendingChild = makeThread({
    id: "child-p",
    title: "Pending Child",
    updatedAt: 400,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-r" },
  });
  const routeChild = makeThread({
    id: "child-route",
    title: "Active Route Child",
    updatedAt: 350,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-r" },
  });
  const draftChild = makeThread({
    id: "child-draft",
    title: "Draft Child",
    updatedAt: 300,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-r" },
  });

  const result = partitionSidebarThreads({
    active: [orch, pendingChild, routeChild, draftChild],
    allThreads: [orch, pendingChild, routeChild, draftChild],
    pendingKeys: new Set(["hq0:child-p"]),
    draftKeys: new Set(["hq0:child-draft"]),
    routeKey: "hq0:child-route",
    orchestratorExpanded: { "hq0:orch-r": false },
    sectionInputLevels: { pending: "top-level" },
  });

  const grp = result.orchestratorGroupsByKey.get("hq0:orch-r");
  assert.deepEqual(
    grp.visibleChildren.map((c) => c.key).sort(),
    ["hq0:child-draft", "hq0:child-route"],
  );
});

test("partitionSidebarThreads: settled child with open question rolls up to top-level parent", () => {
  const orch = makeThread({ id: "orch-s", title: "Support Orchestrator", updatedAt: 500 });
  const settledChild = makeThread({
    id: "child-s",
    title: "Settled Child With Question",
    updatedAt: 400,
    settledAt: 450,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-s" },
  });

  const topRes = partitionSidebarThreads({
    active: [orch],
    settled: [settledChild],
    allThreads: [orch, settledChild],
    pendingKeys: new Set(["hq0:child-s"]),
    openQuestionKeys: new Set(["hq0:child-s"]),
    orchestratorExpanded: { "hq0:orch-s": false },
    sectionInputLevels: { pending: "top-level" },
  });
  const topGrp = topRes.orchestratorGroupsByKey.get("hq0:orch-s");
  assert.equal(topGrp.hasPendingDescendant, true);
  assert.deepEqual(topGrp.visibleChildren, []);

  const subRes = partitionSidebarThreads({
    active: [orch],
    settled: [settledChild],
    allThreads: [orch, settledChild],
    pendingKeys: new Set(["hq0:child-s"]),
    openQuestionKeys: new Set(["hq0:child-s"]),
    orchestratorExpanded: { "hq0:orch-s": false },
    sectionInputLevels: { pending: "subthreads" },
  });
  const subGrp = subRes.orchestratorGroupsByKey.get("hq0:orch-s");
  assert.equal(subGrp.hasPendingDescendant, true);
  assert.deepEqual(subGrp.visibleChildren.map((c) => c.key), ["hq0:child-s"]);
});

test("section options menu and sectionDragWrap expose accessible input-level toggle", () => {
  storage.clear();
  reloadSidebarState();
  const jsx = makeJsx();

  for (const sectionId of ["pending", "everything", "working", "snoozed", "settled", "custom:orchestrators"]) {
    const items = sectionMenuItems(jsx, sectionId);
    const toggleItem = findNodes(items, (n) => n.props?.["data-t3-menu-action"] === "input-display-level")[0];
    assert.ok(toggleItem, `${sectionId} options menu must include input-display-level toggle`);
    assert.equal(toggleItem.props.role, "menuitemcheckbox");
    assert.equal(toggleItem.props["aria-checked"], false);
    assert.equal(toggleItem.props["data-t3-input-level"], "subthreads");

    toggleItem.props.onClick({ stopPropagation() {} });
    assert.equal(getSectionInputLevel(sectionId), "top-level");

    const updatedItems = sectionMenuItems(jsx, sectionId);
    const updatedItem = findNodes(updatedItems, (n) => n.props?.["data-t3-menu-action"] === "input-display-level")[0];
    assert.equal(updatedItem.props["aria-checked"], true);
    assert.equal(updatedItem.props["data-t3-input-level"], "top-level");

    const wrapped = sectionDragWrap(jsx, sectionId, jsx("div", {}, "child"));
    assert.equal(wrapped.props["data-t3-section-input-level"], "top-level");
  }
});

test("build-assets.py and patch-pending.py wire sectionInputLevels for both 0.1.17 and 0.1.19", () => {
  const buildAssets = readFileSync(new URL("../src/build-assets.py", import.meta.url), "utf8");
  const patchPending = readFileSync(new URL("../src/patch-pending.py", import.meta.url), "utf8");

  assert.match(patchPending, /isSectionTopLevelInputOnly/);
  assert.equal(
    (buildAssets.match(/sectionInputLevels:\s*trialSections\.sectionInputLevels/g) ?? []).length,
    2,
    "both 0.1.17 and 0.1.19 must pass sectionInputLevels to partitionSidebarThreads",
  );
  assert.equal(
    (buildAssets.match(/JSON\.stringify\(trialSections\.sectionInputLevels\)/g) ?? []).length,
    2,
    "both 0.1.17 and 0.1.19 memo keys must include sectionInputLevels",
  );
  assert.equal(
    (buildAssets.match(/forceTopLevelNeedsInput=/g) ?? []).length,
    2,
    "both 0.1.17 and 0.1.19 must compute forceTopLevelNeedsInput for top-level mode",
  );
});

test("shouldSuppressSubagentPending: never hides indicator in top-level mode across nested pending cases (R1 F1)", () => {
  const orch = makeThread({ id: "orch-f1", title: "Alpha Orchestrator", updatedAt: 500 });
  const child = makeThread({
    id: "child-f1",
    title: "Child Worker",
    updatedAt: 400,
    delegatedFrom: { environmentId: "hq0", threadId: "orch-f1" },
  });
  const grand = makeThread({
    id: "grand-f1",
    title: "Grandchild Pending",
    updatedAt: 300,
    delegatedFrom: { environmentId: "hq0", threadId: "child-f1" },
    isSubagent: true,
  });
  const pendingKeys = new Set(["hq0:grand-f1"]);

  // Case A: orchestrator expanded, child collapsed, grandchild pending
  const topCollapsedChild = partitionSidebarThreads({
    active: [orch, child, grand],
    allThreads: [orch, child, grand],
    pendingKeys,
    orchestratorExpanded: { "hq0:orch-f1": true, "hq0:child-f1": false },
    sectionInputLevels: { pending: "top-level" },
  });
  const grpA = topCollapsedChild.orchestratorGroupsByKey.get("hq0:orch-f1");
  assert.equal(grpA.hasPendingDescendant, true);
  assert.equal(shouldSuppressSubagentPending(grpA, pendingKeys), false);

  // Case B: orchestrator collapsed, child is open route thread, grandchild pending
  const topRouteChild = partitionSidebarThreads({
    active: [orch, child, grand],
    allThreads: [orch, child, grand],
    pendingKeys,
    routeKey: "hq0:child-f1",
    orchestratorExpanded: { "hq0:orch-f1": false },
    sectionInputLevels: { pending: "top-level" },
  });
  const grpB = topRouteChild.orchestratorGroupsByKey.get("hq0:orch-f1");
  assert.equal(grpB.hasPendingDescendant, true);
  assert.deepEqual(grpB.visibleChildren.map((c) => c.key), ["hq0:child-f1"]);
  assert.equal(shouldSuppressSubagentPending(grpB, pendingKeys), false);

  // Case C: orchestrator expanded, pending grandchild behind "Show more"
  const extraSubs = Array.from({ length: 6 }, (_, i) => makeThread({
    id: `sub-${i}`,
    title: `Sub ${i}`,
    updatedAt: 490 - i,
    delegatedFrom: { environmentId: "hq0", threadId: "child-f1" },
  }));
  const topShowMore = partitionSidebarThreads({
    active: [orch, child, ...extraSubs, grand],
    allThreads: [orch, child, ...extraSubs, grand],
    pendingKeys,
    orchestratorExpanded: { "hq0:orch-f1": true, "hq0:child-f1": true },
    sectionInputLevels: { pending: "top-level" },
  });
  const grpC = topShowMore.orchestratorGroupsByKey.get("hq0:orch-f1");
  assert.equal(grpC.hasPendingDescendant, true);
  assert.equal(shouldSuppressSubagentPending(grpC, pendingKeys), false);

  // Control: in subthreads mode, pending grandchild IS visible so parent suppresses duplicate indicator
  const subVisible = partitionSidebarThreads({
    active: [orch, child, grand],
    allThreads: [orch, child, grand],
    pendingKeys,
    orchestratorExpanded: { "hq0:orch-f1": true, "hq0:child-f1": false },
    sectionInputLevels: { pending: "subthreads" },
  });
  const grpSub = subVisible.orchestratorGroupsByKey.get("hq0:orch-f1");
  assert.equal(shouldSuppressSubagentPending(grpSub, pendingKeys), true);
});

test("deleteCustomGroup cleans sectionInputLevels and toggleSectionInputLevel flips displayed value (R1 non-blocking)", () => {
  storage.clear();
  reloadSidebarState();
  const group = createCustomGroup("Cleanup Group");
  const secId = customSectionId(group.id);
  setSectionInputLevel(secId, "top-level");
  assert.equal(getSectionInputLevel(secId), "top-level");
  deleteCustomGroup(group.id);
  assert.equal(secId in getSidebarState().sectionInputLevels, false);

  // Simulate another window writing "top-level" while this window's state still displays "subthreads"
  storage.setItem(sectionInputLevelKey, JSON.stringify({ pending: "top-level", working: "top-level" }));
  assert.equal(getSectionInputLevel("pending"), "subthreads");
  const flipped = toggleSectionInputLevel("pending");
  assert.equal(flipped, "top-level");
  // Other group's concurrent write in storage is preserved
  assert.equal(getSectionInputLevel("working"), "top-level");
});

test("chat-splits.css touch media rule keeps all 3 section action buttons visible in top-level mode (R1 F2)", () => {
  const css = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");
  assert.match(
    css,
    /@media\s*\(hover:\s*none\)[\s\S]*\.t3-section-drag\[data-t3-section-input-level="top-level"\]\s*\.t3-section-actions\s*\{[\s\S]*width:\s*70px/,
  );
});
