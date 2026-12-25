import test from "node:test";
import assert from "node:assert/strict";

import {
  collectDraftThreadKeys,
  everythingRows,
  getVisibleCustomGroupEntries,
  mergeDraftVisibleThreads,
  orderSidebarSections,
  partitionSidebarThreads,
} from "../src/sidebar-sections.js";

function makeThread(id, extra = {}) {
  return {
    id,
    environmentId: "hq0",
    projectId: "proj-1",
    title: `Thread ${id}`,
    updatedAt: "2026-12-25T05:00:00.000Z",
    ...extra,
  };
}

test("mo-wixls0: collectDraftThreadKeys resolves thread keys, draft thread keys, and promoted keys while ignoring blank drafts", () => {
  const keys = collectDraftThreadKeys(
    {
      draftsByThreadKey: {
        "hq0:t-1": { prompt: "Unsent message" },
        "hq0:t-blank": { prompt: "   \n  " },
        "draft-local-1": { prompt: "Promoted draft" },
      },
      draftThreadsByThreadKey: {
        "draft-local-1": {
          environmentId: "hq0",
          threadId: "t-draft-1",
          promotedTo: { environmentId: "hq0", threadId: "t-promoted-1" },
        },
      },
    },
    (draft) => Boolean(draft && /\S/.test(draft.prompt ?? "")),
    (envId, threadId) => `${envId}:${threadId}`,
  );
  assert.equal(keys.has("hq0:t-1"), true);
  assert.equal(keys.has("hq0:t-blank"), false);
  assert.equal(keys.has("draft-local-1"), true);
  assert.equal(keys.has("hq0:t-draft-1"), true);
  assert.equal(keys.has("hq0:t-promoted-1"), true);
});

test("mo-wixls0: collapsed Everything else, custom groups, shelves, and orchestrators keep threads with unsent drafts visible", () => {
  const draftKeys = new Set(["hq0:t-draft", "hq0:t-sub-draft"]);

  // 1. Collapsed "Everything else" keeps thread with draft even when not open.
  const items = [
    { kind: "thread", key: "hq0:t-normal", section: "active" },
    { kind: "thread", key: "hq0:t-draft", section: "active" },
    { kind: "marker", marker: "working-header" },
    { kind: "thread", key: "hq0:t-work", section: "working" },
  ];
  const collapsedEverything = everythingRows(items, false, "hq0:t-other", { draftKeys });
  assert.deepEqual(
    collapsedEverything.map((i) => i.key ?? i.marker),
    ["hq0:t-draft", "working-header", "hq0:t-work"],
  );

  // 2. Collapsed custom group keeps thread with draft (and orchestrator with draft descendant).
  const orchGroupsByKey = new Map([
    ["hq0:orch-1", { hasActiveDescendant: false, hasDraftDescendant: true }],
    ["hq0:orch-2", { hasActiveDescendant: false, hasDraftDescendant: false }],
  ]);
  const customEntries = [
    { key: "hq0:t-hidden", thread: makeThread("t-hidden"), section: "active" },
    { key: "hq0:t-draft", thread: makeThread("t-draft"), section: "active" },
    { key: "hq0:orch-1", thread: makeThread("orch-1", { title: "Alpha Orchestrator" }), section: "active" },
    { key: "hq0:orch-2", thread: makeThread("orch-2", { title: "Beta Orchestrator" }), section: "active" },
  ];
  const visibleCustom = getVisibleCustomGroupEntries(
    customEntries,
    { id: "cg-1", expanded: false, keepPendingInGroup: false },
    { routeKey: "hq0:t-other", orchestratorGroupsByKey: orchGroupsByKey, draftKeys },
  );
  assert.deepEqual(
    visibleCustom.map((e) => e.key),
    ["hq0:t-draft", "hq0:orch-1"],
  );

  // 3. Collapsed Working / Snoozed / Settled shelves keep threads with drafts in original order.
  const settledAll = [makeThread("t-s1"), makeThread("t-draft"), makeThread("t-s2")];
  const mergedSettled = mergeDraftVisibleThreads([], settledAll, {
    draftKeys,
    getKey: (t) => `${t.environmentId}:${t.id}`,
  });
  assert.deepEqual(mergedSettled.map((t) => t.id), ["t-draft"]);

  // 4. Collapsed orchestrator and collapsed subagent group surface child with draft.
  const orchThread = makeThread("orch-main", { title: "Main Orchestrator" });
  const normalChild = makeThread("child-1", {
    title: "Worker 1",
    lineage: { parentThreadId: "orch-main", parentEnvironmentId: "hq0" },
  });
  const subagentDraftChild = makeThread("t-sub-draft", {
    title: "Subagent Draft",
    lineage: { parentThreadId: "orch-main", parentEnvironmentId: "hq0", relation: "subagent" },
    delegatedFrom: { environmentId: "hq0", threadId: "orch-main" },
  });
  const partitioned = partitionSidebarThreads({
    active: [orchThread, normalChild, subagentDraftChild],
    allThreads: [orchThread, normalChild, subagentDraftChild],
    orchestratorExpanded: { "hq0:orch-main": false },
    subagentsExpanded: { "hq0:orch-main": false },
    routeKey: "hq0:t-other",
    draftKeys,
  });
  const orchGroup = partitioned.orchestratorGroupsByKey.get("hq0:orch-main");
  assert.ok(orchGroup);
  assert.equal(orchGroup.hasDraftDescendant, true);
  assert.deepEqual(orchGroup.visibleChildren.map((c) => c.key), ["hq0:t-sub-draft"]);

  // 5. Collapsed "Everything else" keeps the orchestrator parent when a nested child has a draft.
  const everythingWithOrch = everythingRows(
    [
      { kind: "thread", key: "hq0:orch-main", section: "active" },
      { kind: "thread", key: "hq0:t-normal", section: "active" },
    ],
    false,
    "hq0:t-other",
    { draftKeys, orchestratorGroupsByKey: partitioned.orchestratorGroupsByKey },
  );
  assert.deepEqual(everythingWithOrch.map((i) => i.key), ["hq0:orch-main"]);
});

test("mo-wixls0: orderSidebarSections never hides a hideWhenEmpty built-in section that has a visible draft row", () => {
  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } };
    },
    cloneElement(el, extra) {
      return { ...el, props: { ...(el.props ?? {}), ...(extra ?? {}) } };
    },
  };
  const header = { key: "settled-shelf-header", props: { count: 0 } };
  const draftRow = { key: "hq0:t-draft", props: { "data-t3-thread-key": "hq0:t-draft" } };
  const ordered = orderSidebarSections(
    fakeReact,
    [header, draftRow],
    ["settled"],
    [],
    [],
    {},
    {},
    { settled: true },
  );
  assert.ok(ordered.some((el) => el?.key === "settled-shelf-header"));
  assert.ok(ordered.some((el) => el?.key === "hq0:t-draft"));
});

test("mo-wixls0 R1: hideWhenEmpty hides empty Everything else with upstream pinned/active markers but keeps it when a drafted thread or project folder is visible", () => {
  const fakeReact = {
    cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
  };
  const header = { key: "everything-else-header", props: { "data-t3-section-count": 0 } };
  const pinnedHeader = { key: "pinned-header", props: { marker: "pinned-header" } };
  const pinnedDivider = { key: "pinned-divider", props: { marker: "pinned-divider" } };
  const activePlaceholder = { key: "active-placeholder", props: { marker: "active-placeholder" } };

  // Empty "Everything else" with only upstream marker rows must be hidden when hideWhenEmpty is on.
  const emptyOrdered = orderSidebarSections(
    fakeReact,
    [header, pinnedHeader, pinnedDivider, activePlaceholder],
    ["everything"],
    [],
    [],
    {},
    {},
    { everything: true },
  );
  assert.equal(emptyOrdered.some((el) => el?.key === "everything-else-header"), false);

  // With a drafted thread row surfaced, header stays visible.
  const draftRow = { key: "hq0:t-draft", props: { "data-t3-thread-key": "hq0:t-draft" } };
  const withDraft = orderSidebarSections(
    fakeReact,
    [header, pinnedHeader, pinnedDivider, activePlaceholder, draftRow],
    ["everything"],
    [],
    [],
    {},
    {},
    { everything: true },
  );
  assert.equal(withDraft.some((el) => el?.key === "everything-else-header"), true);

  // In project-folder mode, a project-folder row keeps the header visible.
  const folderRow = { key: "project-folder:hq0:/repo", props: {} };
  const withFolder = orderSidebarSections(
    fakeReact,
    [header, pinnedHeader, pinnedDivider, folderRow],
    ["everything"],
    [],
    [],
    {},
    {},
    { everything: true },
  );
  assert.equal(withFolder.some((el) => el?.key === "everything-else-header"), true);
});
