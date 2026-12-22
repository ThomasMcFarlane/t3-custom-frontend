import assert from "node:assert/strict";
import test from "node:test";

import {
  AssistantReplyBlocks,
  REPLY_CHIP_CLASS,
  parseReplyBlocks,
  parseReplyMarkerLine,
  pulseReplyHighlight,
  resolveReplyTarget,
  scrollToAndHighlightReply,
} from "../src/reply-chips.mjs";

function makeTimeline() {
  return [
    { kind: "message", message: { id: "u-1", role: "user", text: "Check   the   staging\ndeploy status" } },
    { kind: "message", message: { id: "a-1", role: "assistant", text: "Checking now." } },
    { kind: "message", message: { id: "u-2", role: "user", text: "Also check the STAGING deploy logs" } },
    { kind: "message", message: { id: "u-3", role: "user", text: "Should we defer cleanup?" } },
    { kind: "message", message: { id: "a-2", role: "assistant", text: "Answering both." } },
    { kind: "message", message: { id: "u-4", role: "user", text: "Later message after a-2 about staging deploy" } },
  ];
}

test("parseReplyMarkerLine parses id, quote, and id+quote forms", () => {
  assert.deepEqual(parseReplyMarkerLine("[[reply:id=msg-42]]"), {
    id: "msg-42",
    quote: null,
  });
  assert.deepEqual(parseReplyMarkerLine('  [[reply:"deploy status"]]  '), {
    id: null,
    quote: "deploy status",
  });
  assert.deepEqual(parseReplyMarkerLine('[[reply:id=msg-42 "quoted \\"text\\""]]'), {
    id: "msg-42",
    quote: 'quoted "text"',
  });
  assert.equal(parseReplyMarkerLine('[[reply:""]]'), null);
  assert.equal(parseReplyMarkerLine("inline [[reply:id=msg-42]] text"), null);
  assert.equal(parseReplyMarkerLine("[[reply:id=msg-42"), null);
});

test("parseReplyBlocks splits single and multi-block assistant responses and strips marker lines", () => {
  const plain = "Plain response without markers.";
  assert.deepEqual(parseReplyBlocks(plain), [{ reply: null, markdown: plain }]);

  const single = '[[reply:id=u-1]]\nAll services are green.';
  assert.deepEqual(parseReplyBlocks(single), [
    { reply: { id: "u-1", quote: null }, markdown: "All services are green." },
  ]);

  const multi = [
    "Quick summary first.",
    "",
    '[[reply:id=u-2 "staging deploy logs"]]',
    "Logs look clean.",
    "",
    '[[reply:"defer cleanup"]]',
    "Yes, logged as deferred.",
  ].join("\r\n");

  assert.deepEqual(parseReplyBlocks(multi), [
    { reply: null, markdown: "Quick summary first." },
    { reply: { id: "u-2", quote: "staging deploy logs" }, markdown: "Logs look clean." },
    { reply: { id: null, quote: "defer cleanup" }, markdown: "Yes, logged as deferred." },
  ]);
});

test("parseReplyBlocks ignores markers inside backtick and tilde fenced code blocks", () => {
  const md = [
    "Example syntax:",
    "```markdown",
    '[[reply:id=u-1]]',
    '[[reply:"inside backticks"]]',
    "```",
    "~~~text",
    '[[reply:id=u-2 "inside tildes"]]',
    "~~~",
    '[[reply:id=u-3]]',
    "Real reply after fences.",
  ].join("\n");

  const blocks = parseReplyBlocks(md);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].reply, null);
  assert.match(blocks[0].markdown, /\[\[reply:id=u-1\]\]/);
  assert.match(blocks[0].markdown, /\[\[reply:"inside backticks"\]\]/);
  assert.match(blocks[0].markdown, /\[\[reply:id=u-2 "inside tildes"\]\]/);
  assert.deepEqual(blocks[1], {
    reply: { id: "u-3", quote: null },
    markdown: "Real reply after fences.",
  });
});

test("parseReplyBlocks does not treat a single-line inline code span as an unclosed fence", () => {
  const md = [
    "```foo```",
    '[[reply:id=u-1]]',
    "Still parsed after inline code span.",
  ].join("\n");

  assert.deepEqual(parseReplyBlocks(md), [
    { reply: null, markdown: "```foo```" },
    { reply: { id: "u-1", quote: null }, markdown: "Still parsed after inline code span." },
  ]);
});

test("parseReplyBlocks suppresses incomplete trailing [[reply: lines only while streaming outside fences", () => {
  const partial = 'Answer body\n[[reply:"partial quote';
  assert.deepEqual(parseReplyBlocks(partial, { isStreaming: true }), [
    { reply: null, markdown: "Answer body" },
  ]);
  assert.deepEqual(parseReplyBlocks(partial, { isStreaming: false }), [
    { reply: null, markdown: partial },
  ]);

  const partialInFence = "```md\n[[reply:id=in-progress";
  assert.deepEqual(parseReplyBlocks(partialInFence, { isStreaming: true }), [
    { reply: null, markdown: partialInFence },
  ]);
});

test("resolveReplyTarget resolves exact ID, newest-first normalized quote, and respects prior-only boundary", () => {
  const timeline = makeTimeline();

  // Exact ID match
  assert.deepEqual(resolveReplyTarget({ id: "u-1", quote: null }, timeline, "a-2"), {
    messageId: "u-1",
    rowIndex: 0,
    previewText: "Check the staging deploy status",
    resolved: true,
  });

  // ID after assistant message is excluded when assistantMessageId is known
  assert.deepEqual(resolveReplyTarget({ id: "u-4", quote: "later fallback" }, timeline, "a-2"), {
    messageId: "u-4",
    rowIndex: -1,
    previewText: "later fallback",
    resolved: false,
  });

  // Unknown assistantMessageId searches all user messages
  assert.deepEqual(resolveReplyTarget({ id: "u-4", quote: null }, timeline, "a-missing"), {
    messageId: "u-4",
    rowIndex: 5,
    previewText: "Later message after a-2 about staging deploy",
    resolved: true,
  });

  // Quote match: newest-first, case-insensitive, whitespace-normalized
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "  staging   DEPLOY " }, timeline, "a-2"), {
    messageId: "u-2",
    rowIndex: 2,
    previewText: "Also check the STAGING deploy logs",
    resolved: true,
  });

  // Quote matching only u-1 with collapsed newline
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "staging deploy status" }, timeline, "a-2"), {
    messageId: "u-1",
    rowIndex: 0,
    previewText: "Check the staging deploy status",
    resolved: true,
  });

  // ID is authoritative even when quote matches another message
  assert.deepEqual(resolveReplyTarget({ id: "u-3", quote: "staging deploy" }, timeline, "a-2"), {
    messageId: "u-3",
    rowIndex: 3,
    previewText: "Should we defer cleanup?",
    resolved: true,
  });

  // Unresolved ID+quote uses quote as fallback label; unresolved quote-only keeps quote
  assert.deepEqual(resolveReplyTarget({ id: "u-old", quote: "Truncated question" }, timeline, "a-2"), {
    messageId: "u-old",
    rowIndex: -1,
    previewText: "Truncated question",
    resolved: false,
  });
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "Not in history" }, timeline, "a-2"), {
    messageId: null,
    rowIndex: -1,
    previewText: "Not in history",
    resolved: false,
  });
});

test("AssistantReplyBlocks renders resolved clickable chips and disabled unresolved fallback chips", () => {
  const timeline = makeTimeline();
  const renderedMarkdownCalls = [];
  const scrolled = [];
  const fakeListRef = {
    current: {
      scrollToIndex: (opts) => scrolled.push(opts),
      getScrollableNode: () => null,
    },
  };

  // Fast-path when there are no reply markers
  const plainResult = AssistantReplyBlocks({
    text: "No markers here",
    messageId: "a-2",
    timelineEntries: timeline,
    listRef: fakeListRef,
    renderMarkdown: (md) => ({ kind: "md", md }),
  });
  assert.deepEqual(plainResult, { kind: "md", md: "No markers here" });

  // Multi-block with one resolved chip and one unresolved fallback chip
  const tree = AssistantReplyBlocks({
    text: [
      '[[reply:id=u-3]]',
      "Deferred.",
      '[[reply:id=u-truncated "Old truncated prompt"]]',
      "Handled anyway.",
    ].join("\n"),
    messageId: "a-2",
    timelineEntries: timeline,
    listRef: fakeListRef,
    renderMarkdown: (md) => {
      renderedMarkdownCalls.push(md);
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });

  assert.equal(tree.type, "div");
  assert.equal(tree.props["data-trial-reply-blocks"], "true");
  assert.equal(tree.props.children.length, 2);
  assert.deepEqual(renderedMarkdownCalls, ["Deferred.", "Handled anyway."]);

  const resolvedChip = tree.props.children[0].props.children[0];
  assert.equal(resolvedChip.type, "button");
  assert.equal(resolvedChip.props.disabled, false);
  assert.equal(resolvedChip.props["data-trial-reply-resolved"], "true");
  assert.equal(resolvedChip.props["data-trial-reply-target-id"], "u-3");
  assert.ok(resolvedChip.props.className.includes(REPLY_CHIP_CLASS));
  assert.equal(typeof resolvedChip.props.onClick, "function");
  assert.equal("dangerouslySetInnerHTML" in resolvedChip.props, false);

  const unresolvedChip = tree.props.children[1].props.children[0];
  assert.equal(unresolvedChip.type, "button");
  assert.equal(unresolvedChip.props.disabled, true);
  assert.equal(unresolvedChip.props["aria-disabled"], "true");
  assert.equal(unresolvedChip.props["data-trial-reply-resolved"], "false");
  assert.equal(unresolvedChip.props.onClick, undefined);
  assert.equal(unresolvedChip.props.children.props.children[1].props.children, "Old truncated prompt");

  // Triggering click invokes scrollToIndex
  resolvedChip.props.onClick({ stopPropagation() {} });
  assert.deepEqual(scrolled, [{ index: 3, animated: true, viewPosition: 0.3 }]);
});

test("scrollToAndHighlightReply polls requestAnimationFrame until mounted and pulses highlight", async () => {
  const attrs = new Map();
  let scrolledIntoView = null;
  const fakeElement = {
    offsetWidth: 100,
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    scrollIntoView(opts) {
      scrolledIntoView = opts;
    },
  };

  let queries = 0;
  const fakeRoot = {
    querySelector(selector) {
      assert.equal(selector, '[data-message-id="u-2"][data-message-role="user"]');
      queries += 1;
      return queries >= 3 ? fakeElement : null;
    },
  };

  const scrollCalls = [];
  const queuedFrames = [];
  const ok = scrollToAndHighlightReply({
    target: { messageId: "u-2", rowIndex: 2, previewText: "hi", resolved: true },
    listRef: {
      current: {
        scrollToIndex: (opts) => scrollCalls.push(opts),
        getScrollableNode: () => fakeRoot,
      },
    },
    requestFrame: (cb) => queuedFrames.push(cb),
    durationMs: 25,
  });

  assert.equal(ok, true);
  assert.deepEqual(scrollCalls, [{ index: 2, animated: true, viewPosition: 0.3 }]);

  // Simulate 3 animation frames until the virtualized user row mounts
  while (queuedFrames.length > 0) {
    const fn = queuedFrames.shift();
    fn();
  }
  assert.equal(queries, 3);
  assert.equal(attrs.get("data-trial-reply-highlight"), "true");

  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(attrs.has("data-trial-reply-highlight"), false);

  // Unresolved target does nothing
  assert.equal(
    scrollToAndHighlightReply({
      target: { messageId: null, rowIndex: -1, previewText: "missing", resolved: false },
      listRef: null,
    }),
    false,
  );

  // DOM fallback when listRef is unavailable
  const originalDocument = globalThis.document;
  globalThis.document = {
    querySelector: () => fakeElement,
  };
  try {
    const frames2 = [];
    const fallbackOk = scrollToAndHighlightReply({
      target: { messageId: "u-2", rowIndex: 2, previewText: "hi", resolved: true },
      listRef: null,
      requestFrame: (cb) => frames2.push(cb),
      durationMs: 20,
    });
    assert.equal(fallbackOk, true);
    assert.deepEqual(scrolledIntoView, { behavior: "smooth", block: "center" });
    frames2.shift()();
    assert.equal(attrs.get("data-trial-reply-highlight"), "true");
    pulseReplyHighlight(fakeElement, 15);
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(attrs.has("data-trial-reply-highlight"), false);
  } finally {
    globalThis.document = originalDocument;
  }
});

test("scrollToAndHighlightReply falls back to scrollIntoView when scrollToIndex throws", async () => {
  const attrs = new Map();
  const scrollIntoViewCalls = [];
  const fakeElement = {
    offsetWidth: 100,
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    scrollIntoView(opts) {
      scrollIntoViewCalls.push(opts);
    },
  };

  let mounted = false;
  const fakeRoot = {
    querySelector(selector) {
      assert.equal(selector, '[data-message-id="u-2"][data-message-role="user"]');
      return mounted ? fakeElement : null;
    },
  };

  // Case 1: already mounted when scrollToIndex throws -> immediate scrollIntoView
  mounted = true;
  const framesImmediate = [];
  const okImmediate = scrollToAndHighlightReply({
    target: { messageId: "u-2", rowIndex: 2, previewText: "hi", resolved: true },
    listRef: {
      current: {
        scrollToIndex() {
          throw new Error("list not ready");
        },
        getScrollableNode: () => fakeRoot,
      },
    },
    requestFrame: (cb) => framesImmediate.push(cb),
    durationMs: 20,
  });

  assert.equal(okImmediate, true);
  assert.deepEqual(scrollIntoViewCalls, [{ behavior: "smooth", block: "center" }]);
  framesImmediate.shift()();
  assert.equal(attrs.get("data-trial-reply-highlight"), "true");

  // Case 2: not yet mounted when scrollToIndex throws -> poll fallback calls scrollIntoView
  scrollIntoViewCalls.length = 0;
  attrs.clear();
  mounted = false;
  const framesDelayed = [];
  const okDelayed = scrollToAndHighlightReply({
    target: { messageId: "u-2", rowIndex: 2, previewText: "hi", resolved: true },
    listRef: {
      current: {
        scrollToIndex() {
          throw new Error("list not ready");
        },
        getScrollableNode: () => fakeRoot,
      },
    },
    requestFrame: (cb) => framesDelayed.push(cb),
    durationMs: 20,
  });

  assert.equal(okDelayed, true);
  assert.equal(scrollIntoViewCalls.length, 0);
  mounted = true;
  framesDelayed.shift()();
  assert.deepEqual(scrollIntoViewCalls, [{ behavior: "smooth", block: "center" }]);
  assert.equal(attrs.get("data-trial-reply-highlight"), "true");

  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(attrs.has("data-trial-reply-highlight"), false);
});

test("scrollToAndHighlightReply cancels the prior RAF poll on rapid clicks", async () => {
  const attrsA = new Map();
  const attrsB = new Map();
  const makeEl = (attrs) => ({
    offsetWidth: 100,
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
  });
  const elA = makeEl(attrsA);
  const elB = makeEl(attrsB);

  let mountedA = false;
  let mountedB = false;
  const fakeRoot = {
    querySelector(selector) {
      if (selector === '[data-message-id="u-1"][data-message-role="user"]') {
        return mountedA ? elA : null;
      }
      if (selector === '[data-message-id="u-2"][data-message-role="user"]') {
        return mountedB ? elB : null;
      }
      return null;
    },
  };

  let nextId = 1;
  const scheduled = new Map();
  const cancelledIds = [];
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextId++;
    scheduled.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    cancelledIds.push(id);
    scheduled.delete(id);
  };

  try {
    const listRef = {
      current: {
        scrollToIndex() {},
        getScrollableNode: () => fakeRoot,
      },
    };

    // Click 1 starts polling for u-1 (handle 1)
    assert.equal(
      scrollToAndHighlightReply({
        target: { messageId: "u-1", rowIndex: 0, previewText: "first", resolved: true },
        listRef,
        durationMs: 25,
      }),
      true,
    );
    assert.deepEqual([...scheduled.keys()], [1]);

    // Advance one frame while u-1 is still unmounted so it re-queues (handle 2)
    const firstPoll = scheduled.get(1);
    scheduled.delete(1);
    firstPoll();
    assert.deepEqual([...scheduled.keys()], [2]);
    const staleCallback = scheduled.get(2);

    // Rapid click 2 targets u-2 -> must cancel handle 2 and schedule handle 3
    assert.equal(
      scrollToAndHighlightReply({
        target: { messageId: "u-2", rowIndex: 2, previewText: "second", resolved: true },
        listRef,
        durationMs: 25,
      }),
      true,
    );
    assert.deepEqual(cancelledIds, [2]);
    assert.deepEqual([...scheduled.keys()], [3]);

    // Even if u-1 mounts and the stale callback somehow runs, u-1 must not be highlighted
    mountedA = true;
    mountedB = true;
    staleCallback();
    assert.equal(attrsA.has("data-trial-reply-highlight"), false);

    // Running the active poll highlights u-2 only
    const activePoll = scheduled.get(3);
    scheduled.delete(3);
    activePoll();
    assert.equal(attrsA.has("data-trial-reply-highlight"), false);
    assert.equal(attrsB.get("data-trial-reply-highlight"), "true");

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(attrsB.has("data-trial-reply-highlight"), false);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
  }
});
