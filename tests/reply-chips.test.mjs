import assert from "node:assert/strict";
import test from "node:test";

import {
  AssistantReplyBlocks,
  EXCERPT_HIGHLIGHT_NAME,
  REPLY_CHIP_CLASS,
  collectTimelineWidgetDirectives,
  extractWidgetDirectives,
  findQuoteRangeInElement,
  parseReplyBlocks,
  parseReplyMarkerLine,
  pulseReplyHighlight,
  resolveReplyTarget,
  scrollToAndHighlightReply,
  unwrapBacktickedLinks,
} from "../src/reply-chips.mjs";
import { createPinnedWidgetStore } from "../src/composer-widget-slot.mjs";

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

  // Exact ID match without quote uses the user message preview
  assert.deepEqual(resolveReplyTarget({ id: "u-1", quote: null }, timeline, "a-2"), {
    messageId: "u-1",
    rowIndex: 0,
    previewText: "Check the staging deploy status",
    quote: null,
    resolved: true,
  });

  // ID after assistant message is excluded when assistantMessageId is known
  assert.deepEqual(resolveReplyTarget({ id: "u-4", quote: "later fallback" }, timeline, "a-2"), {
    messageId: "u-4",
    rowIndex: -1,
    previewText: "later fallback",
    quote: "later fallback",
    resolved: false,
  });

  // Unknown assistantMessageId searches all user messages
  assert.deepEqual(resolveReplyTarget({ id: "u-4", quote: null }, timeline, "a-missing"), {
    messageId: "u-4",
    rowIndex: 5,
    previewText: "Later message after a-2 about staging deploy",
    quote: null,
    resolved: true,
  });

  // Quote match: newest-first, case-insensitive, whitespace-normalized; keeps exact quoted excerpt on chip
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "  staging   DEPLOY " }, timeline, "a-2"), {
    messageId: "u-2",
    rowIndex: 2,
    previewText: "staging   DEPLOY",
    quote: "staging   DEPLOY",
    resolved: true,
  });

  // Quote matching only u-1 with collapsed newline
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "staging deploy status" }, timeline, "a-2"), {
    messageId: "u-1",
    rowIndex: 0,
    previewText: "staging deploy status",
    quote: "staging deploy status",
    resolved: true,
  });

  // ID is authoritative even when quote matches another message; chip still shows exact quoted excerpt
  assert.deepEqual(resolveReplyTarget({ id: "u-3", quote: "staging deploy" }, timeline, "a-2"), {
    messageId: "u-3",
    rowIndex: 3,
    previewText: "staging deploy",
    quote: "staging deploy",
    resolved: true,
  });

  // Unresolved ID+quote uses quote as fallback label; unresolved quote-only keeps quote
  assert.deepEqual(resolveReplyTarget({ id: "u-old", quote: "Truncated question" }, timeline, "a-2"), {
    messageId: "u-old",
    rowIndex: -1,
    previewText: "Truncated question",
    quote: "Truncated question",
    resolved: false,
  });
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "Not in history" }, timeline, "a-2"), {
    messageId: null,
    rowIndex: -1,
    previewText: "Not in history",
    quote: "Not in history",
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

function makeFakeDomTextElement(textParts) {
  const attrs = new Map();
  const childNodes = textParts.map((text) => ({ nodeType: 3, nodeValue: text }));
  const ownerDocument = {
    createRange() {
      return {
        startContainer: null,
        startOffset: 0,
        endContainer: null,
        endOffset: 0,
        setStart(node, offset) {
          this.startContainer = node;
          this.startOffset = offset;
        },
        setEnd(node, offset) {
          this.endContainer = node;
          this.endOffset = offset;
        },
      };
    },
  };
  return {
    attrs,
    childNodes,
    element: {
      nodeType: 1,
      offsetWidth: 100,
      ownerDocument,
      childNodes,
      setAttribute(name, value) {
        attrs.set(name, value);
      },
      removeAttribute(name) {
        attrs.delete(name);
      },
    },
  };
}

test("pulseReplyHighlight highlights matched DOM excerpt via CSS.highlights and falls back when unmatched", async () => {
  const highlightsMap = new Map();
  class FakeHighlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }

  const originalCSS = globalThis.CSS;
  const originalHighlight = globalThis.Highlight;
  globalThis.CSS = {
    ...(originalCSS ?? {}),
    highlights: highlightsMap,
  };
  globalThis.Highlight = FakeHighlight;

  try {
    const { attrs, childNodes, element } = makeFakeDomTextElement([
      "1) Check Alpha deploy\n2) Review ",
      "Beta   PR #9",
      "\n3) Triage Gamma alerts",
    ]);

    // Sub-part match across normalized whitespace highlights via CSS.highlights, not full-message attr
    const range = findQuoteRangeInElement(element, "Review Beta PR #9");
    assert.ok(range);
    assert.equal(range.startContainer, childNodes[0]);
    assert.equal(range.startOffset, "1) Check Alpha deploy\n2) ".length);
    assert.equal(range.endContainer, childNodes[1]);
    assert.equal(range.endOffset, "Beta   PR #9".length);

    pulseReplyHighlight(element, 25, "Review Beta PR #9");
    assert.equal(attrs.has("data-trial-reply-highlight"), false);
    const active = highlightsMap.get(EXCERPT_HIGHLIGHT_NAME);
    assert.ok(active instanceof FakeHighlight);
    assert.equal(active.ranges.length, 1);
    assert.equal(active.ranges[0].startContainer, childNodes[0]);
    assert.equal(active.ranges[0].endContainer, childNodes[1]);

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(highlightsMap.has(EXCERPT_HIGHLIGHT_NAME), false);

    // Unmatched excerpt falls back to full-message highlight attribute
    pulseReplyHighlight(element, 25, "non-existent excerpt");
    assert.equal(highlightsMap.has(EXCERPT_HIGHLIGHT_NAME), false);
    assert.equal(attrs.get("data-trial-reply-highlight"), "true");

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(attrs.has("data-trial-reply-highlight"), false);
  } finally {
    globalThis.CSS = originalCSS;
    globalThis.Highlight = originalHighlight;
  }
});

test("AssistantReplyBlocks renders per-excerpt chips for multi-part replies to one user message and highlights each sub-part independently", async () => {
  const multiPartText =
    "Can you check Alpha deploy, review Beta PR #9, and triage Gamma alerts?";
  const timeline = [
    { kind: "message", message: { id: "u-multi", role: "user", text: multiPartText } },
    { kind: "message", message: { id: "a-multi", role: "assistant", text: "" } },
  ];

  const { attrs, childNodes, element } = makeFakeDomTextElement([multiPartText]);
  const fakeRoot = {
    querySelector(selector) {
      return selector === '[data-message-id="u-multi"][data-message-role="user"]' ? element : null;
    },
  };

  const scrollCalls = [];
  const listRef = {
    current: {
      scrollToIndex: (opts) => scrollCalls.push(opts),
      getScrollableNode: () => fakeRoot,
    },
  };

  const highlightsMap = new Map();
  class FakeHighlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }

  const originalCSS = globalThis.CSS;
  const originalHighlight = globalThis.Highlight;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCaf = globalThis.cancelAnimationFrame;
  const queuedFrames = [];

  globalThis.CSS = {
    ...(originalCSS ?? {}),
    highlights: highlightsMap,
  };
  globalThis.Highlight = FakeHighlight;
  globalThis.requestAnimationFrame = (cb) => {
    queuedFrames.push(cb);
    return queuedFrames.length;
  };
  globalThis.cancelAnimationFrame = () => {};

  try {
    const tree = AssistantReplyBlocks({
      text: [
        '[[reply:"Alpha deploy"]]',
        "Alpha is green.",
        '[[reply:id=u-multi "Beta PR #9"]]',
        "Beta PR #9 is ready.",
        "[[reply:id=u-multi]]",
        "All three items checked.",
      ].join("\n"),
      messageId: "a-multi",
      timelineEntries: timeline,
      listRef,
      renderMarkdown: (md) => ({ type: "ChatMarkdown", props: { text: md } }),
    });

    assert.equal(tree.props.children.length, 3);
    const chipAlpha = tree.props.children[0].props.children[0];
    const chipBeta = tree.props.children[1].props.children[0];
    const chipFull = tree.props.children[2].props.children[0];

    // Excerpt chips display their exact quoted excerpts; ID-only chip displays full message preview
    assert.equal(chipAlpha.props.children.props.children[1].props.children, "Alpha deploy");
    assert.equal(chipBeta.props.children.props.children[1].props.children, "Beta PR #9");
    assert.equal(chipFull.props.children.props.children[1].props.children, multiPartText);

    // Click chip 1 -> highlights "Alpha deploy"
    chipAlpha.props.onClick({ stopPropagation() {} });
    queuedFrames.shift()();
    const alphaHighlight = highlightsMap.get(EXCERPT_HIGHLIGHT_NAME);
    assert.ok(alphaHighlight);
    assert.equal(
      childNodes[0].nodeValue.slice(
        alphaHighlight.ranges[0].startOffset,
        alphaHighlight.ranges[0].endOffset,
      ),
      "Alpha deploy",
    );
    assert.equal(attrs.has("data-trial-reply-highlight"), false);

    // Click chip 2 -> replaces highlight with "Beta PR #9"
    chipBeta.props.onClick({ stopPropagation() {} });
    queuedFrames.shift()();
    const betaHighlight = highlightsMap.get(EXCERPT_HIGHLIGHT_NAME);
    assert.ok(betaHighlight);
    assert.equal(
      childNodes[0].nodeValue.slice(
        betaHighlight.ranges[0].startOffset,
        betaHighlight.ranges[0].endOffset,
      ),
      "Beta PR #9",
    );

    // Click chip 3 (ID-only, no quote) -> clears excerpt highlight and pulses full message
    chipFull.props.onClick({ stopPropagation() {} });
    queuedFrames.shift()();
    assert.equal(highlightsMap.has(EXCERPT_HIGHLIGHT_NAME), false);
    assert.equal(attrs.get("data-trial-reply-highlight"), "true");
    assert.equal(scrollCalls.length, 3);
  } finally {
    globalThis.CSS = originalCSS;
    globalThis.Highlight = originalHighlight;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
  }
});

test("extractWidgetDirectives strips pin/unpin directives outside code blocks and validates URL schemes", () => {
  const md = [
    "Pinned the status panel above the composer.",
    '[[pin-widget:id="status-feed" url="https://widgets.example.com/embed/feed" title="Tasks" height=48]]',
    "Inline example stays untouched: `[[pin-widget:id=\"code\" url=\"https://widgets.example.com/code\"]]`",
    "```markdown",
    '[[pin-widget:id="fenced" url="https://widgets.example.com/fenced"]]',
    "```",
    '[[pin-widget:id="xss" url="javascript:alert(1)"]]',
    '[[unpin-widget:id="old-widget"]]',
  ].join("\n");

  const result = extractWidgetDirectives(md, { messageId: "msg-1" });
  assert.equal(result.stripped, true);
  assert.equal(result.directives.length, 2);
  assert.deepEqual(result.directives[0], {
    key: "msg-1:0:pin:status-feed",
    action: "pin",
    payload: {
      widgetId: "status-feed",
      url: "https://widgets.example.com/embed/feed",
      title: "Tasks",
      height: 48,
    },
  });
  assert.deepEqual(result.directives[1], {
    key: "msg-1:1:unpin:old-widget",
    action: "unpin",
    payload: { widgetId: "old-widget" },
  });

  // Raw directives outside code blocks are stripped; code examples remain intact.
  assert.doesNotMatch(result.text, /status-feed/);
  assert.doesNotMatch(result.text, /old-widget/);
  assert.doesNotMatch(result.text, /javascript:alert/);
  assert.match(result.text, /`\[\[pin-widget:id="code"/);
  assert.match(result.text, /\[\[pin-widget:id="fenced"/);
});

test("extractWidgetDirectives suppresses incomplete trailing directive while streaming", () => {
  const partial = 'Working on it.\n[[pin-widget:id="feed" url="https://widgets.example.com/';
  const streaming = extractWidgetDirectives(partial, { isStreaming: true, messageId: "msg-s" });
  assert.equal(streaming.text, "Working on it.");
  assert.deepEqual(streaming.directives, []);

  const settled = extractWidgetDirectives(partial, { isStreaming: false, messageId: "msg-s" });
  assert.equal(settled.text, partial);
  assert.deepEqual(settled.directives, []);
});

test("AssistantReplyBlocks strips directives from markdown and applies chronological directives to pinnedStore", async () => {
  const store = createPinnedWidgetStore({ storage: null, windowImpl: null, documentImpl: null });
  const timeline = [
    {
      kind: "message",
      message: {
        id: "a-1",
        role: "assistant",
        text: 'First update.\n[[pin-widget:id="feed" url="https://widgets.example.com/feed" title="Feed"]]',
      },
    },
    {
      kind: "message",
      message: {
        id: "a-2",
        role: "assistant",
        text: 'Second update.\n[[pin-widget:id="feed" url="https://widgets.example.com/feed?v=2" title="Feed v2"]]',
      },
    },
  ];

  const collected = collectTimelineWidgetDirectives(timeline);
  assert.equal(collected.length, 2);

  let renderedMarkdown = null;
  AssistantReplyBlocks({
    jsx: (type, props) => ({ type, props }),
    text: timeline[1].message.text,
    messageId: "a-2",
    isStreaming: false,
    timelineEntries: timeline,
    chatKey: "env-1:thread-9",
    pinnedStore: store,
    renderMarkdown: (md) => {
      renderedMarkdown = md;
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });

  assert.equal(renderedMarkdown, "Second update.");
  await new Promise((resolve) => queueMicrotask(resolve));

  const pinned = store.getForChat("env-1:thread-9");
  assert.equal(pinned.length, 1);
  assert.equal(pinned[0].widgetId, "feed");
  assert.equal(pinned[0].url, "https://widgets.example.com/feed?v=2");
  assert.equal(pinned[0].title, "Feed v2");

  // User unpins; re-rendering does not re-pin.
  store.unpin("env-1:thread-9", "feed");
  AssistantReplyBlocks({
    jsx: (type, props) => ({ type, props }),
    text: timeline[1].message.text,
    messageId: "a-2",
    isStreaming: false,
    timelineEntries: timeline,
    chatKey: "env-1:thread-9",
    pinnedStore: store,
    renderMarkdown: (md) => ({ type: "ChatMarkdown", props: { text: md } }),
  });
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.equal(store.getForChat("env-1:thread-9").length, 0);
});

test("unwrapBacktickedLinks unwraps valid t3-thread:// and https:// inline backticked links", () => {
  const clusterUrl = "t3-thread://v2/f3837a5f-1d84-4e86-83e2-67f505c42446/mcp:launch:12f96e2b-3c4d-5e6f-7a8b-9c0d1e2f3a4b";
  const hoardUrl = "t3-thread://v2/f3837a5f-1d84-4e86-83e2-67f505c42446/thread%3Adelegated-task%3Acommand%3Amcp%3Aabc";
  const prUrl = "https://github.com/ThomasMcFarlane/t3-infinity/pull/110";

  assert.equal(
    unwrapBacktickedLinks(`\`[.cluster Orchestrator](${clusterUrl})\``),
    `[.cluster Orchestrator](${clusterUrl})`,
  );
  assert.equal(
    unwrapBacktickedLinks(`Check \`[HoardDB Orchestrator](${hoardUrl})\` and \`[PR #110](${prUrl})\`.`),
    `Check [HoardDB Orchestrator](${hoardUrl}) and [PR #110](${prUrl}).`,
  );

  // Trimmed whitespace inside single backticks
  assert.equal(
    unwrapBacktickedLinks(`\` [PR #110](${prUrl}) \``),
    `[PR #110](${prUrl})`,
  );

  // Nested/escaped brackets, balanced parens in URL, optional title
  assert.equal(
    unwrapBacktickedLinks("`[[v2] Report \\[final\\]](https://en.wikipedia.org/wiki/Foo_(bar))`"),
    "[[v2] Report \\[final\\]](https://en.wikipedia.org/wiki/Foo_(bar))",
  );
  assert.equal(
    unwrapBacktickedLinks('`[Docs](https://example.com/docs "Documentation")`'),
    '[Docs](https://example.com/docs "Documentation")',
  );

  // Lists, tables, blockquotes, and CRLF line endings
  const structured = [
    `- \`[PR #110](${prUrl})\``,
    `> \`[.cluster Orchestrator](${clusterUrl})\``,
    `| \`[PR #110](${prUrl})\` | ok |`,
  ].join("\r\n");
  assert.equal(
    unwrapBacktickedLinks(structured),
    [
      `- [PR #110](${prUrl})`,
      `> [.cluster Orchestrator](${clusterUrl})`,
      `| [PR #110](${prUrl}) | ok |`,
    ].join("\r\n"),
  );
});

test("unwrapBacktickedLinks preserves code blocks, multi-backtick spans, surrounding text, templates, and unsafe schemes", () => {
  const validThread = "t3-thread://v2/env-1/thread-123";
  const validHttps = "https://github.com/ThomasMcFarlane/t3-infinity/pull/110";

  const unchangedCases = [
    // Fenced code blocks (backtick, tilde, indented, blockquote)
    ["```markdown", `\`[Title](${validThread})\``, "```"].join("\n"),
    ["~~~md", `\`[PR](${validHttps})\``, "~~~"].join("\n"),
    ["  ```", `\`[PR](${validHttps})\``, "  ```"].join("\n"),
    ["> ```", `> \`[PR](${validHttps})\``, "> ```"].join("\n"),
    // HTML <pre> blocks (multi-line and single-line)
    ["<pre><code>", `\`[PR](${validHttps})\``, "</code></pre>"].join("\n"),
    `<pre><code>\`[PR](${validHttps})\`</code></pre>`,
    // Multi-backtick inline spans
    `\`\` \`[Title](${validThread})\` \`\``,
    `\`\`\` \`[PR](${validHttps})\` \`\`\``,
    // Surrounding text inside backticks
    `\`foo [Title](${validThread}) bar\``,
    `\`[PR](${validHttps}) extra\``,
    // Escaped opening backtick
    `\\\`[PR](${validHttps})\``,
    // Template / placeholder examples
    "`[Title](t3-thread://...)`",
    "`[label](https://...)`",
    "`[Title](t3-thread://v2/<env>/<id>)`",
    "`[Doc](https://example.com/{id})`",
    "`[Doc](https://example.com/a…b)`",
    "`[Doc](https://url)`",
    "`[Bad](t3-thread://mcp/123)`",
    // Unsafe / non-https schemes
    "`[XSS](javascript:alert(1))`",
    "`[Data](data:text/html,hi)`",
    "`[File](file:///etc/passwd)`",
    "`[Insecure](http://example.com/path)`",
    "`[VB](vbscript:msgbox(1))`",
    // Non-links and empty labels
    "`const x = 1`",
    "`[](https://example.com)`",
    "`[   ](https://example.com)`",
    "`[unclosed](https://example.com`",
  ];

  for (const sample of unchangedCases) {
    assert.equal(unwrapBacktickedLinks(sample), sample, `Should stay untouched: ${sample}`);
  }
});

test("unwrapBacktickedLinks handles B1/B2/B3/N2 review regressions", () => {
  const prUrl = "https://github.com/ThomasMcFarlane/t3-infinity/pull/113";
  const imgUrl = "https://ok.com/a.png";

  // B1: list-marker fences open properly and protect inner content without flipping state on close
  const orderedFence = [
    "1. ```md",
    `   \`[PR](${prUrl})\``,
    "   ```",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(orderedFence),
    [
      "1. ```md",
      `   \`[PR](${prUrl})\``,
      "   ```",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  const bulletFence = [
    "- ```sh",
    `  echo \`[PR](${prUrl})\``,
    "  ```",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(bulletFence),
    [
      "- ```sh",
      `  echo \`[PR](${prUrl})\``,
      "  ```",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  for (const prefix of ["* ", "+ ", "1) "]) {
    const fenced = [
      `${prefix}\`\`\`md`,
      `  \`[PR](${prUrl})\``,
      "  ```",
      `After \`[PR](${prUrl})\`.`,
    ].join("\n");
    assert.equal(
      unwrapBacktickedLinks(fenced),
      [
        `${prefix}\`\`\`md`,
        `  \`[PR](${prUrl})\``,
        "  ```",
        `After [PR](${prUrl}).`,
      ].join("\n"),
    );
  }

  // B1: blockquote depth must match when closing a fence
  const depthZeroFence = [
    "```md",
    "> ```",
    `\`[PR](${prUrl})\``,
    "```",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(depthZeroFence),
    [
      "```md",
      "> ```",
      `\`[PR](${prUrl})\``,
      "```",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  const depthOneFence = [
    "> ```md",
    "> > ```",
    `> \`[PR](${prUrl})\``,
    "> ```",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(depthOneFence),
    [
      "> ```md",
      "> > ```",
      `> \`[PR](${prUrl})\``,
      "> ```",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  // B1: multi-line multi-backtick spans inside a paragraph
  const multiLineDoubleTick = [
    "Start ``code",
    `with \`[PR](${prUrl})\` inside`,
    `end\`\` and \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(multiLineDoubleTick),
    [
      "Start ``code",
      `with \`[PR](${prUrl})\` inside`,
      `end\`\` and [PR](${prUrl}).`,
    ].join("\n"),
  );

  // Unclosed multi-backtick span follows CommonMark: literal `` when unmatched, stops at blank line boundary
  const unclosedDoubleTick = [
    "Start ``unclosed",
    `\`[PR](${prUrl})\``,
    "",
    `Next paragraph \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(unclosedDoubleTick),
    [
      "Start ``unclosed",
      `[PR](${prUrl})`,
      "",
      `Next paragraph [PR](${prUrl}).`,
    ].join("\n"),
  );

  // B1: 4-space and tab indented code blocks after a blank line
  const indentedCode = [
    "Intro paragraph.",
    "",
    `    \`[PR](${prUrl})\``,
    `\t\`[PR](${prUrl})\``,
    "",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(indentedCode),
    [
      "Intro paragraph.",
      "",
      `    \`[PR](${prUrl})\``,
      `\t\`[PR](${prUrl})\``,
      "",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  // Indented continuation of a paragraph (no blank line) still unwraps
  const paraContinuation = [
    "Intro paragraph",
    `    \`[PR](${prUrl})\``,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(paraContinuation),
    [
      "Intro paragraph",
      `    [PR](${prUrl})`,
    ].join("\n"),
  );

  // 2-space indented list continuation paragraph after blank line still unwraps
  const listContinuation = [
    "- item 1",
    "",
    `  \`[PR](${prUrl})\``,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(listContinuation),
    [
      "- item 1",
      "",
      `  [PR](${prUrl})`,
    ].join("\n"),
  );

  // B2: inline `<pre>` mention must not disable unwrapping for the rest of the message
  const inlinePreMention = `I fixed \`<pre>\` handling.\n\nSee \`[PR](${prUrl})\`.`;
  assert.equal(
    unwrapBacktickedLinks(inlinePreMention),
    `I fixed \`<pre>\` handling.\n\nSee [PR](${prUrl}).`,
  );

  // Leading-space <pre> block (<=3 spaces) still blocks unwrapping until </pre>
  const leadingSpacePre = [
    "   <pre>",
    `\`[PR](${prUrl})\``,
    "   </pre>",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(leadingSpacePre),
    [
      "   <pre>",
      `\`[PR](${prUrl})\``,
      "   </pre>",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  // B3: unsafe labels containing `](`, `![`, or `<`, and opening backtick after unescaped `!`
  const b3Unchanged = [
    `\`[![p](http://tracker.example/x.png)](${prUrl})\``,
    `\`[[a](javascript:alert(1))](${prUrl})\``,
    `\`[<img src=x onerror=alert(1)>](${prUrl})\``,
    `Look!\`[x](${imgUrl})\``,
    `Look!\\\\!\`[x](${imgUrl})\``,
  ];
  for (const sample of b3Unchanged) {
    assert.equal(unwrapBacktickedLinks(sample), sample, `Should stay untouched: ${sample}`);
  }
  assert.equal(
    unwrapBacktickedLinks(`Look!\\!\`[x](${imgUrl})\``),
    `Look!\\![x](${imgUrl})`,
  );

  // N2: backslash at end of a code span must not escape its closing backtick
  assert.equal(
    unwrapBacktickedLinks(`\`C:\\\` and \`[x](${prUrl})\``),
    `\`C:\\\` and [x](${prUrl})`,
  );
  assert.equal(
    unwrapBacktickedLinks(`\`C:\\\\\` and \`[x](${prUrl})\``),
    `\`C:\\\\\` and [x](${prUrl})`,
  );
  // Escaped opening backtick still stays untouched; double-backslash before opener unwraps
  assert.equal(
    unwrapBacktickedLinks(`\\\`[PR](${prUrl})\``),
    `\\\`[PR](${prUrl})\``,
  );
  assert.equal(
    unwrapBacktickedLinks(`\\\\\`[PR](${prUrl})\``),
    `\\\\[PR](${prUrl})`,
  );
});

test("unwrapBacktickedLinks skips spans containing newlines (R2-B1)", () => {
  const unchangedCases = [
    "See `\n[x](https://ok.com/a)` now.\nNext line.",
    "See `[x](https://ok.com/a)\n` now.\nNext line.",
    "`\n[x](https://ok.com/a)`",
    "See `\r\n[x](https://ok.com/a)` now.\r\nNext line.",
  ];

  for (const sample of unchangedCases) {
    assert.equal(unwrapBacktickedLinks(sample), sample, `Should stay untouched: ${JSON.stringify(sample)}`);
  }
});

test("unwrapBacktickedLinks handles large adversarial inputs in linear time", () => {
  const adversarial = [
    "`".repeat(100_000),
    "[".repeat(50_000) + "](".repeat(25_000),
    "`` `".repeat(15_000),
  ];

  for (const input of adversarial) {
    const start = performance.now();
    const out = unwrapBacktickedLinks(input);
    const elapsedMs = performance.now() - start;
    assert.equal(typeof out, "string");
    assert.ok(elapsedMs < 250, `Expected linear-time execution (<250ms), got ${elapsedMs.toFixed(1)}ms`);
  }
});

test("AssistantReplyBlocks unwraps backticked links before renderMarkdown in single and reply-chip blocks", () => {
  const threadUrl = "t3-thread://v2/env-1/mcp:launch:12f96e2b-3c4d-5e6f-7a8b-9c0d1e2f3a4b";
  const prUrl = "https://github.com/ThomasMcFarlane/t3-infinity/pull/110";

  // Single block (no reply marker)
  let singleRendered = null;
  AssistantReplyBlocks({
    jsx: (type, props) => ({ type, props }),
    text: `See \`[.cluster Orchestrator](${threadUrl})\` and \`[PR #110](${prUrl})\`.`,
    messageId: "a-1",
    renderMarkdown: (md) => {
      singleRendered = md;
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });
  assert.equal(singleRendered, `See [.cluster Orchestrator](${threadUrl}) and [PR #110](${prUrl}).`);

  // Multi-block with reply marker: reply chip quote matching stays untouched, markdown body unwraps
  const renderedBlocks = [];
  AssistantReplyBlocks({
    jsx: (type, props) => ({ type, props }),
    text: `[[reply:id=u-1]]\nFixed in \`[PR #110](${prUrl})\`.\n\`\`\`\n\`[keep](${prUrl})\`\n\`\`\``,
    messageId: "a-2",
    timelineEntries: [{ kind: "message", message: { id: "u-1", role: "user", text: "Fix links" } }],
    renderMarkdown: (md) => {
      renderedBlocks.push(md);
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });
  assert.deepEqual(renderedBlocks, [
    `Fixed in [PR #110](${prUrl}).\n\`\`\`\n\`[keep](${prUrl})\`\n\`\`\``,
  ]);
});
