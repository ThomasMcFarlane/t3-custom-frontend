import assert from "node:assert/strict";
import test from "node:test";

import {
  COLLAPSED_HEADER_TOGGLE_BUTTON_CLASS,
  COLLAPSED_SNIPPET_LINK_CLASS,
  classifySafeHref,
  handleCollapsedLinkClick,
  parseInlineMarkdownLinks,
  renderCollapsedHeaderRow,
  renderCollapsedSummaryChildren,
  unescapeMarkdownUrl,
} from "../src/collapsed-snippet-links.mjs";
import { setHostOpenThreadHandler } from "../src/t3-composer-bridge.mjs";

const fakeJsxRuntime = {
  jsx(type, props, key) {
    return { type, props, key };
  },
  jsxs(type, props, key) {
    return { type, props, key };
  },
};

function collectElements(node, ancestors = [], out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, ancestors, out);
    }
    return out;
  }
  if (typeof node.type === "string" || typeof node.type === "function") {
    out.push({ node, ancestors });
    const nextAncestors = [...ancestors, node.type];
    if (node.props && node.props.children !== undefined) {
      collectElements(node.props.children, nextAncestors, out);
    }
  }
  return out;
}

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

test("classifySafeHref and parseInlineMarkdownLinks unescape Markdown URL escapes and normalize via parsedUrl.href", () => {
  assert.equal(unescapeMarkdownUrl("https://example.com/foo\\_bar"), "https://example.com/foo_bar");
  assert.equal(unescapeMarkdownUrl("https://example.com/a\\)b"), "https://example.com/a)b");

  // foo\_bar
  const underscoreTokens = parseInlineMarkdownLinks("See [Doc](https://example.com/foo\\_bar)");
  assert.deepEqual(underscoreTokens, [
    { type: "text", text: "See " },
    {
      type: "link",
      label: "Doc",
      href: "https://example.com/foo_bar",
      kind: "external",
    },
  ]);

  // Escaped \) and \( inside destination
  const parenTokens = parseInlineMarkdownLinks("See [Fn](https://example.com/fn\\(1\\))");
  assert.deepEqual(parenTokens, [
    { type: "text", text: "See " },
    {
      type: "link",
      label: "Fn",
      href: "https://example.com/fn(1)",
      kind: "external",
    },
  ]);

  // https://good.com\@evil.com is unescaped and normalized via parsedUrl.href (no raw backslash)
  const atEscape = classifySafeHref("https://good.com\\@evil.com");
  assert.equal(atEscape.ok, true);
  assert.equal(atEscape.kind, "external");
  assert.equal(atEscape.href, new URL("https://good.com@evil.com").href);
  assert.equal(atEscape.href.includes("\\"), false);

  const atEscapeTokens = parseInlineMarkdownLinks("Check [Host](https://good.com\\@evil.com)");
  assert.equal(atEscapeTokens[1]?.type, "link");
  assert.equal(atEscapeTokens[1]?.href, new URL("https://good.com@evil.com").href);
  assert.equal(atEscapeTokens[1]?.href.includes("\\"), false);
});

test("handleCollapsedLinkClick never sends t3-thread:// to openExternal and falls back cleanly when openExternal returns false", async () => {
  // 1. t3-thread:// with no openThread handler must NEVER call openExternal
  const externalCalls = [];
  let threadStopped = false;
  let threadPrevented = false;
  const threadResult = handleCollapsedLinkClick(
    {
      stopPropagation() { threadStopped = true; },
      preventDefault() { threadPrevented = true; },
    },
    {
      type: "link",
      label: "Orphan thread",
      href: "t3-thread://v2/hq1/thread-missing",
      kind: "thread",
      threadTarget: { environmentId: "hq1", threadId: "thread-missing" },
    },
    {
      openThread: null,
      openExternal: (url) => {
        externalCalls.push(url);
        return true;
      },
    },
  );
  assert.equal(threadResult, false);
  assert.equal(threadStopped, true);
  assert.equal(threadPrevented, true);
  assert.deepEqual(externalCalls, []);

  // 2. External link when openExternal returns false synchronously -> falls back to window.open
  const windowOpens = [];
  let syncStopped = false;
  let syncPrevented = false;
  const syncResult = handleCollapsedLinkClick(
    {
      stopPropagation() { syncStopped = true; },
      preventDefault() { syncPrevented = true; },
    },
    {
      type: "link",
      label: "Docs",
      href: "https://example.com/docs",
      kind: "external",
    },
    {
      openExternal: () => false,
      windowOpen: (url, target, features) => windowOpens.push({ url, target, features }),
    },
  );
  assert.equal(syncResult, true);
  assert.equal(syncStopped, true);
  assert.equal(syncPrevented, true);
  assert.deepEqual(windowOpens, [
    { url: "https://example.com/docs", target: "_blank", features: "noopener,noreferrer" },
  ]);

  // 3. External link when openExternal returns false and no window.open exists -> allow default anchor navigation
  let defaultPrevented = false;
  const noWinResult = handleCollapsedLinkClick(
    {
      stopPropagation() {},
      preventDefault() { defaultPrevented = true; },
    },
    {
      type: "link",
      label: "Docs",
      href: "https://example.com/docs",
      kind: "external",
    },
    {
      openExternal: () => false,
      windowOpen: null,
    },
  );
  assert.equal(noWinResult, false);
  assert.equal(defaultPrevented, false);

  // 4. External link when openExternal resolves to false asynchronously -> falls back to window.open
  const asyncWindowOpens = [];
  let asyncPrevented = false;
  const asyncResult = handleCollapsedLinkClick(
    {
      stopPropagation() {},
      preventDefault() { asyncPrevented = true; },
    },
    {
      type: "link",
      label: "AsyncDocs",
      href: "https://example.com/async",
      kind: "external",
    },
    {
      openExternal: () => Promise.resolve(false),
      windowOpen: (url, target, features) => asyncWindowOpens.push({ url, target, features }),
    },
  );
  assert.equal(asyncResult, true);
  assert.equal(asyncPrevented, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asyncWindowOpens, [
    { url: "https://example.com/async", target: "_blank", features: "noopener,noreferrer" },
  ]);
});

test("renderCollapsedHeaderRow renders <div> with sibling <button> and never nests <a> inside <button>", () => {
  let toggles = 0;
  const summaryChildren = renderCollapsedSummaryChildren(
    fakeJsxRuntime,
    "Review [PR #68](https://github.com/ThomasMcFarlane/t3-infinity/pull/68) and [Thread](t3-thread://v2/hq1/t-9)",
    { openExternal: () => true, openThread: () => true },
  );
  const summarySpan = fakeJsxRuntime.jsx("span", {
    className: "min-w-0 flex-1 truncate",
    children: summaryChildren,
  });
  const row = renderCollapsedHeaderRow(fakeJsxRuntime, {
    expanded: false,
    onToggle: () => { toggles += 1; },
    label: "Worker",
    icon: fakeJsxRuntime.jsx("svg", { className: "size-4" }),
    labelNode: fakeJsxRuntime.jsx("span", { children: "Worker" }),
    summaryNode: summarySpan,
    chevron: fakeJsxRuntime.jsx("svg", { className: "size-3.5" }),
    className: "flex w-full min-w-0 items-center gap-1.5 rounded-2xl px-3 py-2 text-left text-sm",
  });

  assert.equal(row.type, "div");
  assert.equal(row.props["data-scroll-anchor-ignore"], true);
  assert.ok(row.props.className.includes("flex w-full min-w-0 items-center gap-1.5"));
  assert.ok(row.props.className.includes("cursor-pointer"));

  const elements = collectElements(row);
  const anchors = elements.filter((entry) => entry.node.type === "a");
  const buttons = elements.filter((entry) => entry.node.type === "button");
  assert.equal(anchors.length, 2);
  assert.equal(buttons.length, 1);
  for (const anchor of anchors) {
    assert.equal(
      anchor.ancestors.includes("button"),
      false,
      "Rendered <a> must never have a <button> ancestor",
    );
  }
  assert.equal(buttons[0].node.props.type, "button");
  assert.equal(buttons[0].node.props["aria-expanded"], false);
  assert.equal(buttons[0].node.props["aria-label"], "Expand Worker");
  assert.equal(buttons[0].node.props.className, COLLAPSED_HEADER_TOGGLE_BUTTON_CLASS);

  // Clicking toggle button stops propagation and toggles once
  let btnStopped = false;
  buttons[0].node.props.onClick({ stopPropagation() { btnStopped = true; } });
  assert.equal(btnStopped, true);
  assert.equal(toggles, 1);

  // Clicking non-link summary space toggles collapse
  row.props.onClick({ target: { closest: () => null } });
  assert.equal(toggles, 2);

  // Clicking a link target does NOT toggle collapse
  row.props.onClick({ target: { closest: (sel) => (sel.includes("a") ? {} : null) } });
  assert.equal(toggles, 2);
});

test("parseInlineMarkdownLinks scales strictly linearly on 64 KB backtick runs and 64 KB repeated brackets", () => {
  // 1. 64 KB of increasing backtick runs (previously O(n^1.5))
  const backtickParts = [];
  let backtickLen = 0;
  let run = 1;
  while (backtickLen < 65536) {
    const chunk = "`".repeat(run) + "a";
    backtickParts.push(chunk);
    backtickLen += chunk.length;
    run += 1;
  }
  const backtickInput = backtickParts.join("") + " [ok](https://example.com/ok)";
  const t0 = performance.now();
  const backtickTokens = parseInlineMarkdownLinks(backtickInput);
  const backtickMs = performance.now() - t0;
  assert.ok(backtickMs < 100, `Expected 64 KB backtick parse <100ms, took ${backtickMs.toFixed(2)}ms`);
  assert.equal(backtickTokens.at(-1)?.type, "link");
  assert.equal(backtickTokens.at(-1)?.href, "https://example.com/ok");

  // 2. 64 KB of repeated '[' characters
  const bracketInput = "[".repeat(65536) + "x](https://example.com/x)";
  const t1 = performance.now();
  const bracketTokens = parseInlineMarkdownLinks(bracketInput);
  const bracketMs = performance.now() - t1;
  assert.ok(bracketMs < 100, `Expected 64 KB repeated '[' parse <100ms, took ${bracketMs.toFixed(2)}ms`);
  assert.equal(bracketTokens.at(-1)?.type, "link");
  assert.equal(bracketTokens.at(-1)?.label, "x");
  assert.equal(bracketTokens.at(-1)?.href, "https://example.com/x");

  // 3. 64 KB of repeated invalid '[...[ ](invalid)' groups
  const repeatedInvalid = ("[".repeat(250) + "](invalid)").repeat(260) + "[end](https://example.com/end)";
  const t2 = performance.now();
  const repeatedTokens = parseInlineMarkdownLinks(repeatedInvalid);
  const repeatedMs = performance.now() - t2;
  assert.ok(repeatedMs < 100, `Expected 64 KB repeated invalid brackets <100ms, took ${repeatedMs.toFixed(2)}ms`);
  assert.equal(repeatedTokens.at(-1)?.type, "link");
  assert.equal(repeatedTokens.at(-1)?.href, "https://example.com/end");
});
