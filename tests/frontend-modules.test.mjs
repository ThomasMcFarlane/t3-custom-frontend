import assert from "node:assert/strict";
import test from "node:test";

import {
  linkedSegments,
  parseThreadKey,
  placeChat,
  removeChat,
  selectChat,
  transposeSplit,
} from "../src/chat-splits.mjs";
import {
  pendingThreadGroups,
  prioritizeTrialQuestion,
  trialQuestionKey,
} from "../src/pending-requests.js";
import { trialOrderProviders } from "../src/provider-order.js";
import {
  everythingRows,
  orderSidebarSections,
  pinnedSection,
  sectionIds,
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
    [header("everything-else-header"), row("r1"), header("trial-pending-header"), row("r2")],
    ["pending", "everything"],
  );
  assert.equal(ordered[0].key, "trial-pending-header");
  assert.doesNotMatch(ordered[0].props.className, /\bmx-0\.5\b/);
  assert.doesNotMatch(ordered[0].props.className, /\bmt-auto\b/);
  assert.match(ordered[0].props.className, /t3-section-sticky/);
  assert.match(ordered[0].props.className, /t3-sticky-top-0/);
  assert.match(ordered[0].props.className, /t3-sticky-bottom-1/);
  assert.equal(ordered[2].key, "everything-else-header");
  assert.ok(sectionIds.includes("pending"));
});
