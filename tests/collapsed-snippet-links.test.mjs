import assert from "node:assert/strict";
import test from "node:test";

import {
  COLLAPSED_SNIPPET_LINK_CLASS,
  classifySafeHref,
  handleCollapsedLinkClick,
  parseInlineMarkdownLinks,
  renderCollapsedSummaryChildren,
} from "../src/collapsed-snippet-links.mjs";
import { setHostOpenThreadHandler } from "../src/t3-composer-bridge.mjs";

const fakeJsxRuntime = {
  jsx(type, props, key) {
    return { type, props, key };
  },
};

test("classifySafeHref accepts http, https, and valid t3-thread://v2 URLs and rejects unsafe schemes", () => {
  assert.deepEqual(classifySafeHref("https://example.com/pr/42?tab=files#diff"), {
    ok: true,
    kind: "external",
    href: "https://example.com/pr/42?tab=files#diff",
  });
  assert.deepEqual(classifySafeHref("http://localhost:8080/status"), {
    ok: true,
    kind: "external",
    href: "http://localhost:8080/status",
  });
  assert.deepEqual(classifySafeHref("t3-thread://v2/hq0/mcp:launch:abc123"), {
    ok: true,
    kind: "thread",
    href: "t3-thread://v2/hq0/mcp:launch:abc123",
    threadTarget: {
      environmentId: "hq0",
      threadId: "mcp:launch:abc123",
    },
  });
  assert.deepEqual(
    classifySafeHref("t3-thread://v2/hq1/thread:delegated-task:command%3Amcp%3Aabc"),
    {
      ok: true,
      kind: "thread",
      href: "t3-thread://v2/hq1/thread:delegated-task:command%3Amcp%3Aabc",
      threadTarget: {
        environmentId: "hq1",
        threadId: "thread:delegated-task:command%3Amcp%3Aabc",
      },
    },
  );

  for (const unsafe of [
    "",
    "   ",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "DATA:text/plain;base64,SGVsbG8=",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "blob:https://example.com/uuid",
    "mailto:test@example.com",
    "//example.com/protocol-relative",
    "t3-thread://v1/hq0/thread-1",
    "t3-thread://v2/../thread-1",
    "t3-thread://v2/hq0/",
    "https://",
    "https://example.com/has space",
    "https://example.com/\x00null",
  ]) {
    const result = classifySafeHref(unsafe);
    assert.equal(result.ok, false, `Expected ${JSON.stringify(unsafe)} to be rejected`);
  }
});

test("parseInlineMarkdownLinks handles external links, t3-thread links, mixed text, balanced parens, and punctuation", () => {
  assert.deepEqual(
    parseInlineMarkdownLinks("Merged [PR #42](https://github.com/org/repo/pull/42) from [Worker](t3-thread://v2/hq0/t-1)."),
    [
      { type: "text", text: "Merged " },
      {
        type: "link",
        label: "PR #42",
        href: "https://github.com/org/repo/pull/42",
        kind: "external",
      },
      { type: "text", text: " from " },
      {
        type: "link",
        label: "Worker",
        href: "t3-thread://v2/hq0/t-1",
        kind: "thread",
        threadTarget: { environmentId: "hq0", threadId: "t-1" },
      },
      { type: "text", text: "." },
    ],
  );

  assert.deepEqual(
    parseInlineMarkdownLinks("See ([Markdown](https://en.wikipedia.org/wiki/Markdown_(markup))), [[P1] Task](https://example.com/1 \"Title\"), and [Doc](<https://example.com/a(b)>)."),
    [
      { type: "text", text: "See (" },
      {
        type: "link",
        label: "Markdown",
        href: "https://en.wikipedia.org/wiki/Markdown_(markup)",
        kind: "external",
      },
      { type: "text", text: "), " },
      {
        type: "link",
        label: "[P1] Task",
        href: "https://example.com/1",
        kind: "external",
      },
      { type: "text", text: ", and " },
      {
        type: "link",
        label: "Doc",
        href: "https://example.com/a(b)",
        kind: "external",
      },
      { type: "text", text: "." },
    ],
  );
});

test("parseInlineMarkdownLinks rejects unsafe schemes, preserves inline code spans and images, and leaves plain text untouched", () => {
  const unsafeInput = "Bad [xss](javascript:alert(1)) and [data](data:text/html,<svg/onload=alert(1)>) stay plain.";
  assert.deepEqual(parseInlineMarkdownLinks(unsafeInput), [
    { type: "text", text: unsafeInput },
  ]);

  const codeInput = "Example `[label](https://example.com)` and live [Docs](https://example.com/docs)";
  assert.deepEqual(parseInlineMarkdownLinks(codeInput), [
    { type: "text", text: "Example `[label](https://example.com)` and live " },
    { type: "link", label: "Docs", href: "https://example.com/docs", kind: "external" },
  ]);

  const imageInput = "Screenshot ![shot](https://example.com/a.png) ready";
  assert.deepEqual(parseInlineMarkdownLinks(imageInput), [
    { type: "text", text: imageInput },
  ]);

  const escapedInput = "Escaped \\[label](https://example.com) stays plain";
  assert.deepEqual(parseInlineMarkdownLinks(escapedInput), [
    { type: "text", text: escapedInput },
  ]);

  const plain = "Build green and deployed to staging.";
  assert.deepEqual(parseInlineMarkdownLinks(plain), [{ type: "text", text: plain }]);
  assert.equal(renderCollapsedSummaryChildren(fakeJsxRuntime, plain), plain);
  assert.equal(renderCollapsedSummaryChildren(fakeJsxRuntime, unsafeInput), unsafeInput);
});

test("renderCollapsedSummaryChildren renders safe clickable anchor elements and stops collapse propagation", () => {
  const summary = "Done: [PR #65](https://github.com/ThomasMcFarlane/t3-infinity/pull/65) in [Inbox](t3-thread://v2/hq1/thread-9)";
  const openedThreads = [];
  const openedExternals = [];
  const nodes = renderCollapsedSummaryChildren(fakeJsxRuntime, summary, {
    openThread: (target) => openedThreads.push(target),
    openExternal: (url) => openedExternals.push(url),
  });

  assert.ok(Array.isArray(nodes));
  assert.equal(nodes.length, 4);
  assert.equal(nodes[0], "Done: ");
  assert.equal(nodes[1].type, "a");
  assert.equal(nodes[1].props.href, "https://github.com/ThomasMcFarlane/t3-infinity/pull/65");
  assert.equal(nodes[1].props.target, "_blank");
  assert.equal(nodes[1].props.rel, "noopener noreferrer");
  assert.equal(nodes[1].props.className, COLLAPSED_SNIPPET_LINK_CLASS);
  assert.equal(nodes[1].props["data-collapsed-snippet-link"], "external");
  assert.equal(nodes[1].props.children, "PR #65");

  assert.equal(nodes[2], " in ");
  assert.equal(nodes[3].type, "a");
  assert.equal(nodes[3].props.href, "t3-thread://v2/hq1/thread-9");
  assert.equal(nodes[3].props.target, undefined);
  assert.equal(nodes[3].props.rel, undefined);
  assert.equal(nodes[3].props["data-collapsed-snippet-link"], "thread");
  assert.equal(nodes[3].props.children, "Inbox");

  // External link click stops propagation and uses openExternal when provided
  let extStopped = false;
  let extPrevented = false;
  nodes[1].props.onClick({
    stopPropagation() { extStopped = true; },
    preventDefault() { extPrevented = true; },
  });
  assert.equal(extStopped, true);
  assert.equal(extPrevented, true);
  assert.deepEqual(openedExternals, ["https://github.com/ThomasMcFarlane/t3-infinity/pull/65"]);

  // Thread link click stops propagation, prevents default navigation, and invokes openThread
  let threadStopped = false;
  let threadPrevented = false;
  nodes[3].props.onClick({
    stopPropagation() { threadStopped = true; },
    preventDefault() { threadPrevented = true; },
  });
  assert.equal(threadStopped, true);
  assert.equal(threadPrevented, true);
  assert.deepEqual(openedThreads, [{ environmentId: "hq1", threadId: "thread-9" }]);
});

test("handleCollapsedLinkClick uses registered host openThread handler and leaves browser external links native when no openExternal exists", () => {
  const hostCalls = [];
  const dispose = setHostOpenThreadHandler((target) => {
    hostCalls.push(target);
    return { ok: true };
  });
  try {
    let stopped = false;
    let prevented = false;
    const handled = handleCollapsedLinkClick(
      {
        stopPropagation() { stopped = true; },
        preventDefault() { prevented = true; },
      },
      {
        type: "link",
        label: "Child",
        href: "t3-thread://v2/hq0/t-42",
        kind: "thread",
        threadTarget: { environmentId: "hq0", threadId: "t-42" },
      },
    );
    assert.equal(handled, true);
    assert.equal(stopped, true);
    assert.equal(prevented, true);
    assert.deepEqual(hostCalls, [{ environmentId: "hq0", threadId: "t-42" }]);
  } finally {
    dispose();
  }

  // Without desktopBridge/openExternal, external link only stops propagation so browser opens target="_blank"
  let extStopped = false;
  let extPrevented = false;
  const handledExt = handleCollapsedLinkClick(
    {
      stopPropagation() { extStopped = true; },
      preventDefault() { extPrevented = true; },
    },
    {
      type: "link",
      label: "Site",
      href: "https://example.com",
      kind: "external",
    },
    { openExternal: null },
  );
  assert.equal(handledExt, false);
  assert.equal(extStopped, true);
  assert.equal(extPrevented, false);
});

test("parseInlineMarkdownLinks handles pathological repeated brackets quickly without backtracking", () => {
  const start = performance.now();
  const pathological = "[".repeat(4000) + "x](https://example.com)";
  const tokens = parseInlineMarkdownLinks(pathological);
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 200, `Expected linear-time parse (<200ms), took ${elapsedMs}ms`);
  assert.equal(tokens.at(-1)?.type, "link");
  assert.equal(tokens.at(-1)?.label, "x");
});
