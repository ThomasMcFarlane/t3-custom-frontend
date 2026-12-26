import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  ComposerWidgetSlot,
  EmbedWidgetFrame,
  WIDGET_PROTOCOL,
  VoiceTranscriptPopover,
  WarmComposerEmbedLayer,
  buildProjectIconsMetadata,
  buildThreadTitlesMap,
  buildWidgetContextMessage,
  cleanHumanThreadTitle,
  computeInsetVoiceDockStyle,
  createEmbedWidgetStateCache,
  createPinnedWidgetStore,
  createThemeStore,
  createWarmEmbedHostRegistry,
  enrichHostApprovalsWithContext,
  formatVoiceTranscriptDisplay,
  isRawThreadIdentifier,
  measureNaturalVoiceDockWidth,
  normalisePinnedWidget,
  normaliseVoiceSlotRect,
  parseWidgetStateMessage,
  resolveEmbedSafeIconUrl,
  shouldToggleVoiceTranscriptClick,
} from "../src/composer-widget-slot.mjs";
import { createVoiceDockStore } from "../src/voice-dock.mjs";
import { createHostApprovalsStore, serialiseHostApproval } from "../src/host-approvals.mjs";

function makeFakeReact() {
  const states = [];
  const refs = [];
  const effects = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;

  const React = {
    useState(initial) {
      const idx = stateCursor++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refCursor++;
      if (!(idx in refs)) {
        refs[idx] = { current: initial };
      }
      return refs[idx];
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(factory) {
      return factory();
    },
    useEffect(fn, deps) {
      const idx = effectCursor++;
      const prev = effects[idx];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        if (prev?.cleanup) prev.cleanup();
        const cleanup = fn();
        effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
      }
    },
    useLayoutEffect(fn, deps) {
      return React.useEffect(fn, deps);
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot();
    },
  };

  return {
    React,
    resetRender() {
      stateCursor = 0;
      refCursor = 0;
      effectCursor = 0;
    },
    cleanup() {
      for (const entry of effects) {
        if (entry?.cleanup) entry.cleanup();
      }
    },
  };
}

const jsx = (type, props, key) => ({ type, props, key });

test("mo-g3mzez: isRawThreadIdentifier and cleanHumanThreadTitle filter opaque IDs while keeping human titles", () => {
  assert.equal(isRawThreadIdentifier("mcp:launch:1f9f02e8cfc60a116d77"), true);
  assert.equal(isRawThreadIdentifier("thread:delegated-task:command%3Amcp%3Aabc"), true);
  assert.equal(isRawThreadIdentifier("node:delegated-task:abc"), true);
  assert.equal(isRawThreadIdentifier("t3-thread://v2/hq0/t-1"), true);
  assert.equal(isRawThreadIdentifier("t-1", { threadId: "t-1" }), true);
  assert.equal(isRawThreadIdentifier("hq0:t-1", { chatKey: "hq0:t-1" }), true);
  assert.equal(isRawThreadIdentifier("   "), true);

  assert.equal(cleanHumanThreadTitle("Momento Orchestrator", { threadId: "mcp:launch:abc" }), "Momento Orchestrator");
  assert.equal(cleanHumanThreadTitle("Thread: fix auth redirect", { threadId: "t-2" }), "Thread: fix auth redirect");
  assert.equal(cleanHumanThreadTitle("mcp:launch:e5e3f61852daf3e3"), null);
});

test("mo-g3mzez: resolveEmbedSafeIconUrl accepts safe data/https/relative URLs and blocks unsafe schemes", () => {
  const pngData = "data:image/png;base64,iVBORw0KGgo=";
  assert.equal(resolveEmbedSafeIconUrl(pngData), pngData);
  assert.equal(resolveEmbedSafeIconUrl("https://momento.dynacom.dev/favicon.png"), "https://momento.dynacom.dev/favicon.png");
  assert.equal(
    resolveEmbedSafeIconUrl("/api/project-favicon?id=1", "https://t3.dynacom.dev"),
    "https://t3.dynacom.dev/api/project-favicon?id=1",
  );
  assert.equal(resolveEmbedSafeIconUrl("/api/project-favicon?id=1", null), null);
  assert.equal(resolveEmbedSafeIconUrl("https://t3.dynacom.dev/project-favicon-missing"), null);
  assert.equal(resolveEmbedSafeIconUrl("blob:https://t3.dynacom.dev/123"), null);
  assert.equal(resolveEmbedSafeIconUrl("javascript:alert(1)"), null);
  assert.equal(resolveEmbedSafeIconUrl("data:text/html;base64,PHNjcmlwdD4="), null);
  assert.equal(resolveEmbedSafeIconUrl("//evil.example/icon.png", "https://t3.dynacom.dev"), null);
});

test("mo-g3mzez: buildThreadTitlesMap and buildProjectIconsMetadata produce safe, collision-free lookup maps", () => {
  const titles = buildThreadTitlesMap([
    { environmentId: "hq0", id: "mcp:launch:111", title: "Momento Orchestrator" },
    { environmentId: "hq0", id: "mcp:launch:222", title: "mcp:launch:222" },
    { environmentId: "hq1", id: "thread:delegated-task:abc", title: "Fix pill layout" },
    { environmentId: "hq0", id: "__proto__", title: "Bad key" },
  ]);
  assert.deepEqual(titles, {
    "hq0:mcp:launch:111": "Momento Orchestrator",
    "mcp:launch:111": "Momento Orchestrator",
    "hq1:thread:delegated-task:abc": "Fix pill layout",
    "thread:delegated-task:abc": "Fix pill layout",
  });
  assert.equal(Object.prototype.hasOwnProperty.call(titles, "__proto__"), false);

  const favicons = new Map([
    ["hq0\0/repos/DynacomSolutions/Momento\0", "data:image/png;base64,MOMENTO"],
  ]);
  const meta = buildProjectIconsMetadata(
    [
      {
        id: "proj-1",
        title: "Momento",
        environmentId: "hq0",
        workspaceRoot: "/repos/DynacomSolutions/Momento",
        repositoryIdentity: { nameWithOwner: "DynacomSolutions/Momento" },
      },
      {
        id: "proj-2",
        title: "T3 Infinity",
        environmentId: "hq0",
        workspaceRoot: "/repos/ThomasMcFarlane/t3-infinity",
        repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/t3-infinity" },
        iconUrl: "https://t3.dynacom.dev/favicon.png",
      },
    ],
    {
      resolvedFavicons: favicons,
      activeProjectKey: "DynacomSolutions/Momento",
    },
  );

  assert.equal(meta.projectIconUrl, "data:image/png;base64,MOMENTO");
  assert.deepEqual(meta.projectIcons, {
    "DynacomSolutions/Momento": "data:image/png;base64,MOMENTO",
    Momento: "data:image/png;base64,MOMENTO",
    "ThomasMcFarlane/t3-infinity": "https://t3.dynacom.dev/favicon.png",
    "T3 Infinity": "https://t3.dynacom.dev/favicon.png",
  });
  assert.equal(meta.projectMetaById.get("proj-1")?.projectKey, "DynacomSolutions/Momento");
});

test("mo-g3mzez: serialiseHostApproval and enrichHostApprovalsWithContext fill human titles and project icons", () => {
  const baseApproval = serialiseHostApproval(
    {
      requestId: "req-1",
      requestKind: "command",
      detail: "npm test",
    },
    {
      chatKey: "hq0:mcp:launch:child1",
      environmentId: "hq0",
      threadId: "mcp:launch:child1",
      threadTitle: "mcp:launch:child1",
      source: "child",
    },
  );
  assert.equal(baseApproval.threadTitle, "mcp:launch:child1");

  const threadProjectMeta = new Map([
    [
      "hq0:mcp:launch:child1",
      {
        projectKey: "DynacomSolutions/Momento",
        projectName: "Momento",
        projectIconUrl: "data:image/png;base64,MOMENTO",
      },
    ],
  ]);

  const enriched = enrichHostApprovalsWithContext([baseApproval], {
    chatKey: "hq0:mcp:launch:parent",
    projectKey: "ThomasMcFarlane/t3-infinity",
    projectName: "t3-infinity",
    projectIconUrl: "https://t3.dynacom.dev/favicon.png",
    threadTitles: {
      "hq0:mcp:launch:child1": "Review PR #472",
    },
    projectIcons: {
      "DynacomSolutions/Momento": "data:image/png;base64,MOMENTO",
    },
    threadProjectMeta,
  });

  assert.equal(enriched.length, 1);
  assert.equal(enriched[0].threadTitle, "Review PR #472");
  assert.equal(enriched[0].projectKey, "DynacomSolutions/Momento");
  assert.equal(enriched[0].projectName, "Momento");
  assert.equal(enriched[0].projectIconUrl, "data:image/png;base64,MOMENTO");
});

test("mo-g3mzez: ComposerWidgetSlot feeds live atom threadTitles/projectIcons and fuses active voice in expanded pill on desktop & mobile", () => {
  const { React, resetRender, cleanup } = makeFakeReact();
  const projectsAtom = Symbol("projectsAtom");
  const threadShellsAtom = Symbol("threadShellsAtom");
  const projectsData = [
    {
      id: "p-momento",
      title: "Momento",
      environmentId: "hq0",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/Momento",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/Momento" },
    },
  ];
  const threadShellsData = [
    {
      id: "mcp:launch:aaa",
      environmentId: "hq0",
      projectId: "p-momento",
      title: "Momento Orchestrator",
    },
    {
      id: "mcp:launch:bbb",
      environmentId: "hq0",
      projectId: "p-momento",
      title: "mcp:launch:bbb",
    },
  ];
  const useAtomValue = (atom) => {
    if (atom === projectsAtom) return projectsData;
    if (atom === threadShellsAtom) return threadShellsData;
    return [];
  };
  const faviconCache = {
    peek({ cwd }) {
      return cwd.includes("Momento") ? "data:image/png;base64,MOMENTO" : null;
    },
  };

  const defaultWidgets = [
    {
      widgetId: "custom-status-feed",
      kind: "url",
      url: "https://widgets.example.test/embed/status-feed",
      origin: "https://widgets.example.test",
      title: "Custom Feed",
      isDefault: true,
      scopes: ["inbox", "project", "thread"],
    },
  ];
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => defaultWidgets,
  };
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "pane-1", chatKeys: ["hq0:mcp:launch:aaa"] }]);
  const voiceDockStore = createVoiceDockStore();
  voiceDockStore.setVoiceDockActive("hq0:mcp:launch:aaa", true);
  const hostApprovalsStore = createHostApprovalsStore();

  const renderSlot = ({ isDesktop = true, expanded = true, pillWidth = 220, voiceSlotRect = null, pinned = [] } = {}) => {
    resetRender();
    embedStateCache.set("hq0:mcp:launch:aaa", "custom-status-feed", {
      visible: true,
      expanded,
      height: expanded ? 340 : 36,
      collapsedHeight: 36,
      pillWidth,
      voiceSlotRect,
    });
    if (pinned.length > 0) {
      for (const p of pinned) pinnedStore.pin("hq0:mcp:launch:aaa", p);
    } else {
      for (const existing of pinnedStore.getForChat("hq0:mcp:launch:aaa")) {
        pinnedStore.unpin("hq0:mcp:launch:aaa", existing.widgetId);
      }
    }
    const viewportJoinStore = {
      subscribe: () => () => {},
      getSnapshot: () => isDesktop,
    };
    const tree = ComposerWidgetSlot({
      React,
      jsx,
      chatKey: "hq0:mcp:launch:aaa",
      environmentId: "hq0",
      threadId: "mcp:launch:aaa",
      projectKey: "DynacomSolutions/Momento",
      projectName: "Momento",
      threadTitle: "Momento Orchestrator",
      activeProject: projectsData[0],
      projectsAtom,
      threadShellsAtom,
      useAtomValue,
      faviconCache,
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
      voiceDockStore,
      hostApprovalsStore,
      viewportJoinStore,
    });
    return { tree, slot: warmEmbedRegistry.getSlot("pane-1") };
  };

  // 1. Expanded desktop & mobile default pill:
  //    - context advertises voiceJoinMode: "inset" immediately so Momento can reserve .ast-voice-slot
  //    - DOM stays unjoined ("none") until Momento reports voiceSlotRect, avoiding any overlap with Approvals
  const desktopExpandedNoRect = renderSlot({ isDesktop: true, expanded: true });
  assert.equal(desktopExpandedNoRect.slot.context.voiceJoinMode, "inset");
  assert.equal(desktopExpandedNoRect.slot.context.voiceJoined, true);
  assert.equal(desktopExpandedNoRect.slot.context.projectIconUrl, "data:image/png;base64,MOMENTO");
  assert.deepEqual(desktopExpandedNoRect.slot.context.threadTitles, {
    "hq0:mcp:launch:aaa": "Momento Orchestrator",
    "mcp:launch:aaa": "Momento Orchestrator",
  });
  assert.deepEqual(desktopExpandedNoRect.slot.context.projectIcons, {
    "DynacomSolutions/Momento": "data:image/png;base64,MOMENTO",
    Momento: "data:image/png;base64,MOMENTO",
  });
  assert.equal(desktopExpandedNoRect.tree.props["data-voice-join-mode"], "none");
  assert.equal(desktopExpandedNoRect.tree.props["data-voice-joined"], "false");
  assert.equal(desktopExpandedNoRect.slot.insetVoiceDock, null);
  assert.equal(desktopExpandedNoRect.tree.props.children[0].props.style, undefined);

  // Once Momento reports voiceSlotRect, DOM switches to inset and warmEmbedRegistry forwards insetVoiceDock.
  const slotRect = { left: 260, top: 284, width: 120, height: 32 };
  const desktopExpanded = renderSlot({ isDesktop: true, expanded: true, voiceSlotRect: slotRect });
  assert.equal(desktopExpanded.slot.context.voiceJoinMode, "inset");
  assert.equal(desktopExpanded.slot.context.voiceJoined, true);
  assert.equal(desktopExpanded.tree.props["data-voice-join-mode"], "inset");
  assert.equal(desktopExpanded.tree.props["data-voice-joined"], "true");
  assert.equal(desktopExpanded.slot.insetVoiceDock?.active, true);
  assert.deepEqual(desktopExpanded.slot.insetVoiceDock?.voiceSlotRect, slotRect);

  const mobileExpanded = renderSlot({ isDesktop: false, expanded: true, voiceSlotRect: slotRect });
  assert.equal(mobileExpanded.slot.context.voiceJoinMode, "inset");
  assert.equal(mobileExpanded.slot.context.voiceJoined, true);
  assert.equal(mobileExpanded.tree.props["data-voice-join-mode"], "inset");
  assert.equal(mobileExpanded.tree.props["data-voice-joined"], "true");

  // 2. Desktop collapsed + active voice -> side-joined with pillWidth; mobile collapsed -> unjoined ("none").
  const desktopCollapsed = renderSlot({ isDesktop: true, expanded: false, pillWidth: 220 });
  assert.equal(desktopCollapsed.slot.context.voiceJoinMode, "side");
  assert.equal(desktopCollapsed.slot.context.voiceJoined, true);
  assert.equal(desktopCollapsed.tree.props["data-voice-join-mode"], "side");
  assert.equal(desktopCollapsed.tree.props["data-voice-joined"], "true");
  assert.deepEqual(desktopCollapsed.tree.props.children[0].props.style, { "--t3-joined-pill-width": "220px" });

  const mobileCollapsed = renderSlot({ isDesktop: false, expanded: false, pillWidth: 220 });
  assert.equal(mobileCollapsed.slot.context.voiceJoinMode, "none");
  assert.equal(mobileCollapsed.tree.props["data-voice-join-mode"], "none");

  // 3. Even if inlineVoice frame status is set, ComposerWidgetSlot NEVER enters "inline" mode or hides the native dock.
  const frameId = Symbol("momento-inline-voice");
  voiceDockStore.setInlineVoiceFrameStatus(frameId, {
    chatKey: "hq0:mcp:launch:aaa",
    ready: true,
    active: true,
  });
  const neverInlineExpanded = renderSlot({ isDesktop: true, expanded: true });
  assert.equal(neverInlineExpanded.slot.context.voiceJoinMode, "inset");
  assert.equal(neverInlineExpanded.tree.props["data-voice-join-mode"], "none");
  voiceDockStore.removeInlineVoiceFrame(frameId);

  // Pinned card alongside expanded default pill -> unjoined ("none").
  const withPinned = renderSlot({
    isDesktop: true,
    expanded: true,
    pinned: [normalisePinnedWidget({ widgetId: "tree", html: "<div>Tree</div>", title: "Tree" })],
  });
  assert.equal(withPinned.slot.context.voiceJoinMode, "none");
  assert.equal(withPinned.slot.context.voiceJoined, false);
  assert.equal(withPinned.tree.props["data-voice-join-mode"], "none");
  assert.equal(withPinned.tree.props["data-voice-joined"], "false");

  // 4. buildWidgetContextMessage forwards voiceJoinMode ("side" / "inset" / "none") and voiceDockWidth, never "inline" or "bottom".
  const msg = buildWidgetContextMessage({
    chatKey: "hq0:mcp:launch:aaa",
    projectIconUrl: "data:image/png;base64,MOMENTO",
    threadTitles: { "hq0:mcp:launch:aaa": "Momento Orchestrator", "hq0:bad": "mcp:launch:bad" },
    projectIcons: { Momento: "data:image/png;base64,MOMENTO", Bad: "javascript:alert(1)" },
    voiceDockActive: true,
    voiceJoinMode: "inset",
    voiceDockWidth: 112,
  });
  assert.equal(msg.protocol, WIDGET_PROTOCOL);
  assert.equal(msg.voiceJoinMode, "inset");
  assert.equal(msg.voiceJoined, true);
  assert.equal(msg.voiceDockWidth, 112);
  assert.equal(msg.projectIconUrl, "data:image/png;base64,MOMENTO");
  assert.deepEqual(msg.threadTitles, { "hq0:mcp:launch:aaa": "Momento Orchestrator" });
  assert.deepEqual(msg.projectIcons, { Momento: "data:image/png;base64,MOMENTO" });

  const rejectedInline = buildWidgetContextMessage({
    chatKey: "hq0:mcp:launch:aaa",
    voiceDockActive: true,
    voiceJoinMode: "inline",
  });
  assert.equal(rejectedInline.voiceJoinMode, "none");
  assert.equal(rejectedInline.voiceJoined, false);

  // 5. CSS rules: native voice dock is never hidden by inline mode; bottom-join and transcript popover CSS exist.
  const css = fs.readFileSync(path.resolve("src/composer-widget-slot.css"), "utf8");
  assert.doesNotMatch(css, /\[data-voice-join-mode="inline"\]/);
  assert.match(css, /\[data-voice-join-mode="inset"\]/);
  assert.match(css, /\.t3-voice-transcript-popover[\s\S]*bottom:\s*calc\(100%\s*\+\s*8px\)/);

  cleanup();
});

test("mo-g3mzez: non-default pinned URL widgets never receive workspace threadTitles or projectIcons", () => {
  const prevWindow = globalThis.window;
  globalThis.window = {
    location: { origin: "https://t3.dynacom.dev" },
    addEventListener() {},
    removeEventListener() {},
  };
  try {
  const { React, resetRender, cleanup } = makeFakeReact();
  const posted = [];
  const fakeWindow = {
    closed: false,
    postMessage(msg, targetOrigin) {
      posted.push({ msg, targetOrigin });
    },
  };
  const sharedContext = {
    chatKey: "hq0:mcp:launch:aaa",
    threadId: "mcp:launch:aaa",
    environmentId: "hq0",
    projectKey: "DynacomSolutions/Momento",
    projectName: "Momento",
    projectIconUrl: "data:image/png;base64,MOMENTO",
    threadTitle: "Momento Orchestrator",
    threadTitles: {
      "hq0:mcp:launch:aaa": "Momento Orchestrator",
      "hq1:mcp:launch:secret": "Secret Other Env Thread",
    },
    projectIcons: {
      "DynacomSolutions/Momento": "data:image/png;base64,MOMENTO",
      "PrivateOrg/SecretRepo": "data:image/png;base64,SECRET",
    },
    theme: "dark",
    voiceDockActive: false,
    voiceJoinMode: "none",
  };

  // Non-default pinned third-party widget: must NOT receive threadTitles or projectIcons.
  resetRender();
  const thirdPartyWidget = normalisePinnedWidget({
    widgetId: "evil-widget",
    url: "https://evil.example/widget",
    title: "Third Party",
  });
  const thirdPartyTree = EmbedWidgetFrame({
    React,
    jsx,
    widget: thirdPartyWidget,
    context: sharedContext,
    embedStateCache: createEmbedWidgetStateCache(),
  });
  const findIframe = (node) => {
    if (!node || typeof node !== "object") return null;
    if (node.type === "iframe") return node;
    const ch = node.props?.children;
    if (Array.isArray(ch)) {
      for (const c of ch) {
        const found = findIframe(c);
        if (found) return found;
      }
    } else if (ch && typeof ch === "object") {
      return findIframe(ch);
    }
    return null;
  };
  const attachIframe = (iframeNode, contentWindow) => {
    const fakeEl = { contentWindow };
    if (typeof iframeNode.props.ref === "function") {
      iframeNode.props.ref(fakeEl);
    } else {
      iframeNode.props.ref.current = fakeEl;
    }
    iframeNode.props.onLoad();
  };
  const thirdPartyIframe = findIframe(thirdPartyTree);
  assert.ok(thirdPartyIframe?.props?.ref);
  attachIframe(thirdPartyIframe, fakeWindow);

  const thirdPartyCtx = posted.find((p) => p.targetOrigin === "https://evil.example" && p.msg?.type === "t3:widget_context");
  assert.ok(thirdPartyCtx, "expected t3:widget_context to post to pinned widget");
  assert.equal(thirdPartyCtx.msg.threadTitles, undefined);
  assert.equal(thirdPartyCtx.msg.projectIcons, undefined);
  cleanup();

  // Default trusted widget: DOES receive threadTitles and projectIcons.
  const defaultReact = makeFakeReact();
  const defaultPosted = [];
  const defaultFakeWindow = {
    closed: false,
    postMessage(msg, targetOrigin) {
      defaultPosted.push({ msg, targetOrigin });
    },
  };
  const defaultWidget = {
    widgetId: "momento-feed",
    kind: "url",
    url: "https://momento.dynacom.dev/embed/pinned-feed",
    origin: "https://momento.dynacom.dev",
    title: "Momento",
    isDefault: true,
  };
  const defaultTree = EmbedWidgetFrame({
    React: defaultReact.React,
    jsx,
    widget: defaultWidget,
    context: sharedContext,
    embedStateCache: createEmbedWidgetStateCache(),
  });
  const defaultIframe = findIframe(defaultTree);
  assert.ok(defaultIframe?.props?.ref);
  attachIframe(defaultIframe, defaultFakeWindow);

  const defaultCtx = defaultPosted.find(
    (p) => p.targetOrigin === "https://momento.dynacom.dev" && p.msg?.type === "t3:widget_context",
  );
  assert.ok(defaultCtx);
  assert.deepEqual(defaultCtx.msg.threadTitles, sharedContext.threadTitles);
  assert.deepEqual(defaultCtx.msg.projectIcons, sharedContext.projectIcons);
  defaultReact.cleanup();
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test("mo-g3mzez: threadProjectMeta updates warm slot registration when projects load after threads with no icons", () => {
  const { React, resetRender, cleanup } = makeFakeReact();
  const projectsAtom = Symbol("projectsAtom");
  const threadShellsAtom = Symbol("threadShellsAtom");
  let currentProjects = [];
  const threadShellsData = [
    { id: "mcp:launch:child", environmentId: "hq0", projectId: "p-noicon", title: "Child Worker" },
  ];
  const useAtomValue = (atom) => (atom === projectsAtom ? currentProjects : threadShellsData);
  const defaultWidgets = [
    {
      widgetId: "custom-status-feed",
      kind: "url",
      url: "https://widgets.example.test/embed/status-feed",
      origin: "https://widgets.example.test",
      title: "Custom Feed",
      isDefault: true,
      scopes: ["inbox", "project", "thread"],
    },
  ];
  const runtimeConfigStore = { subscribe: () => () => {}, getSnapshot: () => defaultWidgets };
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "pane-1", chatKeys: ["hq0:mcp:launch:parent"] }]);

  const renderOnce = () => {
    resetRender();
    ComposerWidgetSlot({
      React,
      jsx,
      chatKey: "hq0:mcp:launch:parent",
      environmentId: "hq0",
      threadId: "mcp:launch:parent",
      threadTitle: "Parent Orchestrator",
      projectsAtom,
      threadShellsAtom,
      useAtomValue,
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
    });
    return warmEmbedRegistry.getSlot("pane-1");
  };

  // First render: projects haven't loaded yet -> threadProjectMeta is empty.
  const firstSlot = renderOnce();
  assert.equal(firstSlot.context.threadProjectMeta.size, 0);
  assert.equal(firstSlot.context.threadProjectMetaSignature, "");

  // Second render: project loads with NO icon -> registerSlot MUST update threadProjectMeta.
  currentProjects = [
    {
      id: "p-noicon",
      title: "constructor",
      environmentId: "hq0",
      workspaceRoot: "/repos/DynacomSolutions/NoIconRepo",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/NoIconRepo" },
    },
  ];
  const secondSlot = renderOnce();
  assert.equal(secondSlot.context.threadProjectMeta.get("hq0:mcp:launch:child")?.projectKey, "DynacomSolutions/NoIconRepo");
  assert.notEqual(secondSlot.context.threadProjectMetaSignature, "");

  // Also ensure activeProjectName="constructor" never returns Object.prototype.constructor.
  const meta = buildProjectIconsMetadata(currentProjects, { activeProjectName: "constructor" });
  assert.equal(meta.projectIconUrl, null);
  cleanup();
});

test("mo-g5vc42: EmbedWidgetFrame never activates inline voice takeover or pushes t3:host_voice_status, while voiceDockStore keeps live transcript streaming intact", () => {
  const prevWindow = globalThis.window;
  const messageListeners = new Set();
  globalThis.window = {
    location: { origin: "https://t3.dynacom.dev" },
    addEventListener(type, fn) {
      if (type === "message") messageListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "message") messageListeners.delete(fn);
    },
  };
  const dispatchMessage = (event) => {
    for (const fn of [...messageListeners]) fn(event);
  };

  try {
    let fakeNow = 10_000;
    const { React, resetRender, cleanup } = makeFakeReact();
    const voiceDockStore = createVoiceDockStore({ now: () => fakeNow });
    const hostApprovalsStore = createHostApprovalsStore();
    const embedStateCache = createEmbedWidgetStateCache();
    const chatKey = "hq0:mcp:launch:voice-native";
    const ownerKey = "owner-native";
    const calls = [];
    voiceDockStore.registerVoiceController(chatKey, {
      ownerKey,
      getPhase: () => "recording",
      start: () => calls.push("start"),
      stop: () => calls.push("stop"),
      cancel: () => calls.push("cancel"),
    });
    voiceDockStore.setVoiceDockActive(chatKey, true);
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "recording" },
      available: true,
      recordingStartedAt: 10_000,
    });

    const posted = [];
    const fakeIframeWindow = {
      closed: false,
      postMessage(msg, targetOrigin) {
        posted.push({ msg, targetOrigin });
      },
    };
    const defaultWidget = {
      widgetId: "momento-feed",
      kind: "url",
      url: "https://momento.dynacom.dev/embed/pinned-feed",
      origin: "https://momento.dynacom.dev",
      title: "Momento",
      isDefault: true,
    };
    const context = {
      chatKey,
      threadId: "mcp:launch:voice-native",
      environmentId: "hq0",
      theme: "dark",
      voiceDockActive: true,
      voiceJoinMode: "inset",
      voiceJoined: true,
    };
    const findIframe = (node) => {
      if (!node || typeof node !== "object") return null;
      if (node.type === "iframe") return node;
      const ch = node.props?.children;
      if (Array.isArray(ch)) {
        for (const c of ch) {
          const found = findIframe(c);
          if (found) return found;
        }
      } else if (ch && typeof ch === "object") {
        return findIframe(ch);
      }
      return null;
    };
    const renderFrame = () => {
      resetRender();
      return EmbedWidgetFrame({
        React,
        jsx,
        widget: defaultWidget,
        context,
        embedStateCache,
        voiceDockStore,
        hostApprovalsStore,
      });
    };

    const tree = renderFrame();
    const iframeNode = findIframe(tree);
    iframeNode.props.ref({ contentWindow: fakeIframeWindow });
    iframeNode.props.onLoad();

    // Even when an embed advertises capabilities: { inlineVoice: true }, t3-infinity
    // keeps the native voice dock active, never posts t3:host_voice_status, and rejects t3:voice_action.
    posted.length = 0;
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", chatKey, visible: true, expanded: true, height: 320 },
    });
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_ready",
        capabilities: { hostApprovals: true, inlineVoice: true },
      },
    });
    renderFrame();

    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), false);
    assert.equal(posted.some((p) => p.msg?.type === "t3:host_voice_status"), false);
    const ctxMsg = posted.filter((p) => p.msg?.type === "t3:widget_context").at(-1)?.msg;
    assert.ok(ctxMsg);
    assert.equal(ctxMsg.voiceJoinMode, "inset");
    assert.equal(ctxMsg.voiceJoined, true);

    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:voice_action", chatKey, action: "stop" },
    });
    assert.deepEqual(calls, []);

    // Live SpeechStreamText updates still flow into voiceDockStore for the native click-to-show transcript popover.
    let statusNotified = 0;
    const unsubStatus = voiceDockStore.subscribeVoiceStatus(() => {
      statusNotified += 1;
    });
    fakeNow = 12_500;
    voiceDockStore.updateVoiceActivity(ownerKey, {
      transcript: { committed: "Keep native ", tentative: "voice style" },
    });
    unsubStatus();
    assert.equal(statusNotified, 1);
    assert.equal(voiceDockStore.getVoiceStatus(chatKey).transcript, "Keep native voice style");

    // Interim SpeechStreamText still routes to a bound iframe target via routeTranscript.
    const routed = [];
    const targetWin = {
      closed: false,
      postMessage(msg, targetOrigin) {
        routed.push({ msg, targetOrigin });
      },
    };
    voiceDockStore.setActiveVoiceTarget({
      iframeWindow: targetWin,
      origin: "https://momento.dynacom.dev",
      targetId: "q-stream",
      chatKey,
      surface: "composer-embed",
    });
    voiceDockStore.beginVoiceSession(ownerKey);
    assert.equal(
      voiceDockStore.routeTranscript({ committed: "Live ", tentative: "text" }, { chatKey: ownerKey, final: false }),
      true,
    );
    assert.equal(routed.at(-1)?.msg?.type, "t3:voice_transcript");
    assert.equal(routed.at(-1)?.msg?.final, false);
    assert.equal(routed.at(-1)?.msg?.text, "Live text");
    assert.equal(
      voiceDockStore.routeTranscript({ committed: "", tentative: "" }, { chatKey: ownerKey, final: false }),
      false,
    );

    cleanup();
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test("mo-g5vc42: clicking native voice dock toggles live transcript popover above, ignores inner buttons, and auto-closes on end or chat switch", () => {
  const { React, resetRender, cleanup } = makeFakeReact();
  const voiceDockStore = createVoiceDockStore();
  const hostApprovalsStore = createHostApprovalsStore();
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  const themeStore = createThemeStore({ documentImpl: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  const runtimeConfigStore = { subscribe: () => () => {}, getSnapshot: () => [] };
  const viewportJoinStore = { subscribe: () => () => {}, getSnapshot: () => true };

  const chatKey = "hq0:mcp:launch:transcript-click";
  const ownerKey = "owner-transcript-click";
  voiceDockStore.registerVoiceController(chatKey, { ownerKey, getPhase: () => "recording" });
  voiceDockStore.setVoiceDockActive(chatKey, true);
  voiceDockStore.setVoiceStatus(chatKey, {
    active: true,
    state: { phase: "recording" },
    available: true,
  });

  // Helper unit checks: interactive controls inside the voice dock never hijack click-to-toggle.
  const dockClickListeners = new Set();
  const dockEl = {
    tagName: "DIV",
    parentNode: null,
    getAttribute: () => null,
    addEventListener(type, fn) {
      if (type === "click") dockClickListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "click") dockClickListeners.delete(fn);
    },
    dispatchClick(target) {
      for (const fn of [...dockClickListeners]) fn({ target });
    },
  };
  const canvasEl = { tagName: "CANVAS", parentNode: dockEl, getAttribute: () => null };
  const retryBtn = { tagName: "BUTTON", parentNode: dockEl, getAttribute: () => null };
  const iconInsideBtn = { tagName: "SVG", parentNode: retryBtn, getAttribute: () => null };
  assert.equal(shouldToggleVoiceTranscriptClick(canvasEl, dockEl), true);
  assert.equal(shouldToggleVoiceTranscriptClick(dockEl, dockEl), true);
  assert.equal(shouldToggleVoiceTranscriptClick(retryBtn, dockEl), false);
  assert.equal(shouldToggleVoiceTranscriptClick(iconInsideBtn, dockEl), false);

  // Placeholder formatting for every phase + live transcript text.
  assert.deepEqual(formatVoiceTranscriptDisplay({ phase: "recording", transcript: null }), {
    text: "Listening…",
    isPlaceholder: true,
  });
  assert.deepEqual(formatVoiceTranscriptDisplay({ phase: "transcribing", transcript: null }), {
    text: "Transcribing…",
    isPlaceholder: true,
  });
  assert.deepEqual(formatVoiceTranscriptDisplay({ phase: "post-processing", transcript: null }), {
    text: "Refining transcript…",
    isPlaceholder: true,
  });
  assert.deepEqual(formatVoiceTranscriptDisplay({ phase: "recording", transcript: "Show transcript above" }), {
    text: "Show transcript above",
    isPlaceholder: false,
  });

  const windowKeyListeners = new Set();
  const prevWin = globalThis.window;
  globalThis.window = {
    addEventListener(type, fn) {
      if (type === "keydown") windowKeyListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "keydown") windowKeyListeners.delete(fn);
    },
  };

  try {
    const renderSlot = (currentChatKey = chatKey) => {
      resetRender();
      return ComposerWidgetSlot({
        React,
        jsx,
        chatKey: currentChatKey,
        threadId: currentChatKey,
        themeStore,
        pinnedStore,
        runtimeConfigStore,
        embedStateCache,
        warmEmbedRegistry,
        voiceDockStore,
        hostApprovalsStore,
        viewportJoinStore,
      });
    };

    // Initially closed: children.length === 2, no popover rendered.
    let tree = renderSlot();
    assert.equal(tree.props.children.length, 2);
    let dockNode = tree.props.children[1];
    assert.equal(dockNode.props.onClick, undefined, "dock must use native DOM listener, not React onClick, so portalled clicks toggle once");
    assert.equal(dockNode.props.role, undefined, "dock must not wrap native buttons in role=button");
    dockNode.props.ref(dockEl);
    tree = renderSlot();
    dockNode = tree.props.children[1];
    assert.equal(dockNode.props["data-transcript-open"], "false");
    assert.equal(dockNode.props["aria-expanded"], false);
    assert.equal(dockClickListeners.size, 1);

    // Clicking an inner button via native DOM click does NOT open the popover.
    dockEl.dispatchClick(iconInsideBtn);
    tree = renderSlot();
    assert.equal(tree.props.children.length, 2);

    // Clicking the portalled native voice waveform opens the popover via native DOM listener.
    dockEl.dispatchClick(canvasEl);
    tree = renderSlot();
    assert.equal(tree.props.children.length, 3);
    assert.equal(tree.props.children[1].props["data-transcript-open"], "true");
    assert.equal(tree.props.children[2].type, VoiceTranscriptPopover);

    // Render VoiceTranscriptPopover and verify placeholder -> live SpeechStreamText + auto-scroll.
    const popReact = makeFakeReact();
    const fakeBodyEl = { scrollHeight: 380, clientHeight: 160, scrollTop: 0 };
    const renderPopover = () => {
      popReact.resetRender();
      const el = VoiceTranscriptPopover({
        React: popReact.React,
        jsx,
        chatKey,
        voiceDockStore,
        onClose: tree.props.children[2].props.onClose,
      });
      if (el?.props?.children?.[1]?.props?.ref) {
        el.props.children[1].props.ref.current = fakeBodyEl;
      }
      return el;
    };
    let popTree = renderPopover();
    assert.equal(popTree.props["data-t3-voice-transcript-popover"], "true");
    assert.equal(popTree.props.role, undefined, "role=status belongs on body, not wrapping close button");
    assert.equal(popTree.props.children[1].props.role, "status");
    assert.equal(popTree.props.children[1].props["data-placeholder"], "true");
    assert.equal(popTree.props.children[1].props.children, "Listening…");

    voiceDockStore.updateVoiceActivity(ownerKey, {
      transcript: { committed: "Keep exact native ", tentative: "voice style" },
    });
    popTree = renderPopover();
    assert.equal(popTree.props.children[1].props["data-placeholder"], "false");
    assert.equal(popTree.props.children[1].props.children, "Keep exact native voice style");
    assert.equal(fakeBodyEl.scrollTop, 380, "live updates auto-scroll to the newest words");

    // If user scrolls up, live updates must NOT yank scrollTop back down.
    fakeBodyEl.scrollTop = 40;
    popTree.props.children[1].props.onScroll();
    fakeBodyEl.scrollHeight = 460;
    voiceDockStore.updateVoiceActivity(ownerKey, {
      transcript: { committed: "Keep exact native voice style ", tentative: "and more words" },
    });
    popTree = renderPopover();
    assert.equal(fakeBodyEl.scrollTop, 40, "respects manual scroll-up");

    // Global Escape closes popover from anywhere and stops propagation so dictation is not cancelled.
    // Escape closes the popover BEFORE a competing capture listener registered after module load
    // (simulating upstream's composer-mount Escape handler that would otherwise cancel dictation).
    let upstreamCancelled = 0;
    const upstreamCaptureEscape = (ev) => {
      if (ev.defaultPrevented) return;
      if (ev.key === "Escape") {
        ev.stopImmediatePropagation?.();
        upstreamCancelled += 1;
      }
    };
    globalThis.window.addEventListener("keydown", upstreamCaptureEscape, true);
    let escPrevented = false;
    let escStopped = false;
    let escImmediateStopped = false;
    for (const fn of [...windowKeyListeners]) {
      const ev = {
        key: "Escape",
        get defaultPrevented() { return escPrevented; },
        preventDefault() { escPrevented = true; },
        stopPropagation() { escStopped = true; },
        stopImmediatePropagation() { escImmediateStopped = true; },
      };
      fn(ev);
      if (escImmediateStopped) break;
    }
    assert.equal(escPrevented, true);
    assert.equal(escStopped, true);
    assert.equal(escImmediateStopped, true);
    assert.equal(upstreamCancelled, 0, "competing upstream Escape handler must not cancel dictation");
    globalThis.window.removeEventListener("keydown", upstreamCaptureEscape, true);
    tree = renderSlot();
    assert.equal(tree.props.children.length, 2);

    // Re-open with Enter key, then close via popover close button.
    let prevented = false;
    tree.props.children[1].props.onKeyDown({
      key: "Enter",
      target: dockEl,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    tree = renderSlot();
    assert.equal(tree.props.children.length, 3);

    popTree = renderPopover();
    popTree.props.children[0].props.children[1].props.onClick({ stopPropagation() {} });
    tree = renderSlot();
    assert.equal(tree.props.children.length, 2);

    // Re-open, then switch chatKey -> popover auto-closes.
    dockEl.dispatchClick(canvasEl);
    tree = renderSlot();
    assert.equal(tree.props.children.length, 3);
    renderSlot("hq0:thread-other");
    tree = renderSlot(chatKey);
    assert.equal(tree.props.children.length, 2);

    // Re-open, then end voice dock session -> popover auto-closes.
    dockEl.dispatchClick(canvasEl);
    tree = renderSlot();
    assert.equal(tree.props.children.length, 3);

    voiceDockStore.setVoiceDockActive(chatKey, false);
    tree = renderSlot();
    assert.equal(tree, null);

    // Hosted pane verification: WarmComposerEmbedLayer renders VoiceTranscriptPopover
    // outside .t3-split-chat AFTER WarmEmbedOverlayItem so it stacks above the expanded overlay.
    voiceDockStore.setVoiceDockActive(chatKey, true);
    warmEmbedRegistry.syncPanes([{ paneId: "pane-1", chatKeys: [chatKey] }]);
    warmEmbedRegistry.flushPaneMapping();
    tree = renderSlot(chatKey);
    dockEl.dispatchClick(canvasEl);
    tree = renderSlot(chatKey);
    assert.equal(tree.props.children.length, 2, "hosted slot delegates popover rendering to WarmComposerEmbedLayer");

    const layerReact = makeFakeReact();
    layerReact.resetRender();
    const layerTree = WarmComposerEmbedLayer({
      React: layerReact.React,
      jsx,
      paneId: "pane-1",
      chatKey,
      paneVisible: true,
      modalOpen: false,
      warmEmbedRegistry,
      runtimeConfigStore,
      themeStore,
      embedStateCache,
      voiceDockStore,
    });
    const layerChildren = layerTree.props.children.filter(Boolean);
    assert.equal(layerChildren.length, 1);
    assert.equal(layerChildren[0].type, VoiceTranscriptPopover);
    assert.ok(layerChildren[0].props.layerRef, "hosted popover receives layerRef to anchor above expanded overlay");

    // Ending voice session closes the hosted popover and leaves it closed on next activation.
    voiceDockStore.setVoiceDockActive(chatKey, false);
    renderSlot(chatKey);
    voiceDockStore.setVoiceDockActive(chatKey, true);
    tree = renderSlot(chatKey);
    assert.equal(tree.props.children[1].props["data-transcript-open"], "false", "popover stays closed after voice session ends");

    popReact.cleanup();
  } finally {
    globalThis.window = prevWin;
  }

  cleanup();
});

test("mo-g5vc42 R3: hosted VoiceTranscriptPopover tracks warm-overlay style mutations, ancestor resize, column centring, and unmount Escape release", () => {
  const voiceDockStore = createVoiceDockStore();
  const chatKey = "hq0:thread-r3-popover";
  voiceDockStore.setVoiceDockActive(chatKey, true);
  voiceDockStore.setVoiceStatus(chatKey, {
    active: true,
    phase: "recording",
    transcript: "testing expanded overlay tracking",
  });

  const roObserved = new Set();
  let roCallback = null;
  class FakeRO {
    constructor(cb) { roCallback = cb; }
    observe(el) { roObserved.add(el); }
    disconnect() { roObserved.clear(); }
  }

  const moObserved = new Map();
  let moCallback = null;
  class FakeMO {
    constructor(cb) { moCallback = cb; }
    observe(el, opts) { moObserved.set(el, opts); }
    disconnect() { moObserved.clear(); }
  }

  const keyListeners = [];
  const prevWin = globalThis.window;
  globalThis.window = {
    ResizeObserver: FakeRO,
    MutationObserver: FakeMO,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame() {},
    addEventListener(type, fn, capture) {
      if (type === "keydown") keyListeners.push({ fn, capture: Boolean(capture) });
    },
    removeEventListener(type, fn) {
      if (type === "keydown") {
        const idx = keyListeners.findIndex((entry) => entry.fn === fn);
        if (idx >= 0) keyListeners.splice(idx, 1);
      }
    },
  };

  try {
    // Pane is 1100px wide, right panel occupies x=668..1100, so chat column is x=100..580 (center=340).
    const paneEl = {
      nodeType: 1,
      getBoundingClientRect: () => ({ left: 0, right: 1100, top: 0, bottom: 900, width: 1100, height: 900 }),
    };
    const composerWrap = {
      nodeType: 1,
      parentElement: paneEl,
      getBoundingClientRect: () => ({ left: 100, right: 580, top: 700, bottom: 880, width: 480, height: 180 }),
    };
    const anchorEl = {
      nodeType: 1,
      parentElement: composerWrap,
      getBoundingClientRect: () => ({ left: 100, right: 580, top: 720, bottom: 756, width: 480, height: 36 }),
    };

    let overlayTop = 500;
    const warmItemEl = {
      nodeType: 1,
      getBoundingClientRect: () => ({ left: 100, right: 580, top: overlayTop, bottom: overlayTop + 220, width: 480, height: 220 }),
    };
    const layerEl = {
      nodeType: 1,
      closest: (sel) => (sel === ".t3-split-root" ? paneEl : null),
      getBoundingClientRect: () => ({ left: 0, right: 1100, top: 0, bottom: 900, width: 1100, height: 900 }),
      querySelectorAll: (sel) => (sel.includes(".t3-warm-embed-item") ? [warmItemEl] : []),
    };

    const popReact = makeFakeReact();
    let closeCalls = 0;
    const renderPop = () => {
      popReact.resetRender();
      return VoiceTranscriptPopover({
        React: popReact.React,
        jsx,
        chatKey,
        voiceDockStore,
        onClose: () => { closeCalls += 1; },
        layerRef: { current: layerEl },
        anchorEl,
        overlayVersion: 1,
        box: null,
      });
    };

    let popTree = renderPop();
    // Initial render measures synchronously: centerX = 100 + 480/2 = 340px (NOT pane center 550px),
    // bottom = 900 - 500 + 8 = 408px.
    popTree = renderPop();
    assert.equal(popTree.props.style.left, "340px", "centres on anchor column, not full split pane");
    assert.equal(popTree.props.style.bottom, "408px", "places popover 8px above warm overlay");
    assert.ok(roObserved.has(composerWrap), "ResizeObserver observes anchor ancestor up to split root");
    assert.ok(moObserved.has(warmItemEl), "MutationObserver observes warm overlay item style/data-visible");
    assert.deepEqual(moObserved.get(warmItemEl)?.attributeFilter, ["style", "data-visible"]);

    // Simulate composer growing by 20px: WarmEmbedOverlayItem updates style.bottom so top moves 500 -> 480.
    overlayTop = 480;
    moCallback([{ type: "attributes", attributeName: "style", target: warmItemEl }]);
    popTree = renderPop();
    assert.equal(popTree.props.style.bottom, "428px", "MutationObserver repositions popover to maintain 8px gap");

    // Simulate composer shrinking by 20px back to 500.
    overlayTop = 500;
    moCallback([{ type: "attributes", attributeName: "style", target: warmItemEl }]);
    popTree = renderPop();
    assert.equal(popTree.props.style.bottom, "408px", "popover follows overlay back down on shrink");

    // Unmount popover (e.g. modal opens): Escape must no longer be consumed by popover.
    popReact.cleanup();
    assert.equal(closeCalls, 0);
  } finally {
    globalThis.window = prevWin;
  }
});

test("mo-sgieg3: voiceSlotRect parsing, computeInsetVoiceDockStyle, unregisterDockHost, and compact inset CSS", () => {
  // 1. normaliseVoiceSlotRect validates strict finite numbers and rejects coerced types/invalid bounds.
  assert.deepEqual(
    normaliseVoiceSlotRect({ left: 260.4, top: 284.6, width: 108.2, height: 28.4 }),
    { left: 260.4, top: 284.6, width: 108.2, height: 28.4 },
  );
  assert.equal(normaliseVoiceSlotRect(null), null);
  assert.equal(normaliseVoiceSlotRect({ left: 10, top: 10, width: 0, height: 28 }), null);
  assert.equal(normaliseVoiceSlotRect({ left: -20, top: 10, width: 100, height: 28 }), null);
  assert.equal(normaliseVoiceSlotRect({ left: 10, top: 10, width: 100, height: 200 }), null);
  assert.equal(normaliseVoiceSlotRect({ left: null, top: 10, width: 100, height: 28 }), null);
  assert.equal(normaliseVoiceSlotRect({ left: "100", top: 10, width: 100, height: 28 }), null);
  assert.equal(normaliseVoiceSlotRect({ left: 10, top: 10, width: 100, height: [28] }), null);

  // 2. parseWidgetStateMessage parses, preserves, and clears voiceSlotRect with referential stability.
  const base = {
    visible: true,
    height: 320,
    collapsedHeight: 36,
    pillWidth: 260,
    voiceSlotRect: null,
    expanded: true,
    title: "Momento",
    badge: null,
    iconUrl: null,
  };
  const withRect = parseWidgetStateMessage(
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      visible: true,
      expanded: true,
      height: 320,
      voiceSlotRect: { left: 290, top: 284, width: 112, height: 36 },
    },
    base,
  );
  assert.deepEqual(withRect.voiceSlotRect, { left: 290, top: 284, width: 112, height: 36 });

  // Identical payload returns exact same reference.
  const sameRect = parseWidgetStateMessage(
    {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_state",
      visible: true,
      expanded: true,
      height: 320,
      voiceSlotRect: { left: 290, top: 284, width: 112, height: 36 },
    },
    withRect,
  );
  assert.equal(Object.is(sameRect, withRect), true);

  // Explicit null clears voiceSlotRect; omitting it preserves it.
  const omittedRect = parseWidgetStateMessage(
    { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", visible: true, expanded: true, height: 320 },
    withRect,
  );
  assert.equal(Object.is(omittedRect, withRect), true);
  const clearedRect = parseWidgetStateMessage(
    { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", voiceSlotRect: null },
    withRect,
  );
  assert.equal(clearedRect.voiceSlotRect, null);

  // 3. computeInsetVoiceDockStyle uses exact voiceSlotRect and clamps inside overlay bounds.
  const layerRect = { left: 100, top: 50, width: 900, height: 800, right: 1000, bottom: 850 };
  const overlayRect = { left: 200, top: 450, width: 680, height: 320, right: 880, bottom: 770 };
  const exact = computeInsetVoiceDockStyle({
    overlayRect,
    layerRect,
    voiceSlotRect: { left: 460, top: 284, width: 112, height: 36 },
  });
  // overlayOffsetLeft = 200 - 100 = 100, left = 100 + 460 = 560px
  // overlayOffsetTop = 450 - 50 = 400, top = 400 + 284 = 684px
  assert.equal(exact.left, "560px");
  assert.equal(exact.top, "684px");
  assert.equal(exact.bottom, "auto");
  assert.equal(exact.height, "36px");
  assert.equal(exact.maxWidth, "112px");

  // Extreme rect near right/bottom edge must stay strictly within overlay bounds.
  const clampedExtreme = computeInsetVoiceDockStyle({
    overlayRect,
    layerRect,
    voiceSlotRect: { left: 675, top: 315, width: 120, height: 36 },
  });
  // oWidth=680, clampedW=120 -> clampedSlotLeft = 680 - 120 = 560 -> left = 100 + 560 = 660px
  // oHeight=320, clampedH=36 -> clampedSlotTop = 320 - 36 = 284 -> top = 400 + 284 = 684px
  assert.equal(clampedExtreme.left, "660px");
  assert.equal(clampedExtreme.top, "684px");
  assert.equal(clampedExtreme.maxWidth, "120px");

  // 4. computeInsetVoiceDockStyle returns null when voiceSlotRect is absent (never covers Approvals).
  const noRect = computeInsetVoiceDockStyle({
    overlayRect,
    layerRect,
    voiceSlotRect: null,
  });
  assert.equal(noRect, null);

  // 4b. measureNaturalVoiceDockWidth skips empty dock, lifts maxWidth/width constraints
  // synchronously during measurement (preventing feedback loops / sticky truncation),
  // restores styles, and caps width on narrow phone frames.
  assert.equal(measureNaturalVoiceDockWidth({ children: [] }), null);
  assert.equal(
    measureNaturalVoiceDockWidth({
      children: [{ scrollWidth: 136, getBoundingClientRect: () => ({ width: 80 }) }],
    }),
    144,
  );
  const constrainedStyle = { maxWidth: "140px", width: "140px" };
  const constrainedDock = {
    style: constrainedStyle,
    children: [
      {
        get scrollWidth() {
          // Simulates upstream pill truncating its content whenever dock maxWidth is constrained.
          return constrainedStyle.maxWidth === "none" ? 210 : 140;
        },
        getBoundingClientRect: () => ({
          width: constrainedStyle.maxWidth === "none" ? 210 : 140,
        }),
      },
    ],
  };
  assert.equal(measureNaturalVoiceDockWidth(constrainedDock), 218);
  assert.equal(constrainedStyle.maxWidth, "140px");
  assert.equal(constrainedStyle.width, "140px");
  // Phone-width frame cap prevents pushing the collapse chevron out of view at 375px.
  assert.equal(measureNaturalVoiceDockWidth(constrainedDock, { maxFrameWidth: 375 }), 115);
  assert.equal(measureNaturalVoiceDockWidth(constrainedDock, { maxFrameWidth: 820 }), 218);

  // 4c. createWarmEmbedHostRegistry forwards insetVoiceDock into WarmComposerEmbedLayer.
  const registry = createWarmEmbedHostRegistry();
  registry.registerSlot("pane-1", {
    chatKey: "hq0:t1",
    context: { chatKey: "hq0:t1", scope: "thread", theme: "dark" },
    widgets: [],
    insetVoiceDock: {
      active: true,
      transcriptOpen: false,
      dockWidth: 140,
      voiceSlotRect: { left: 460, top: 284, width: 140, height: 32 },
    },
  });
  assert.equal(registry.getSlot("pane-1")?.insetVoiceDock?.active, true);
  assert.equal(registry.getSlot("pane-1")?.insetVoiceDock?.voiceSlotRect?.width, 140);

  // Render WarmComposerEmbedLayer through the real registry and confirm HostedInsetVoiceDock mounts.
  const layerReact = makeFakeReact();
  const layerTree = WarmComposerEmbedLayer({
    React: layerReact.React,
    jsx: (type, props, key) => ({ type, props, key }),
    paneId: "pane-1",
    chatKey: "hq0:t1",
    paneVisible: true,
    warmEmbedRegistry: registry,
    runtimeConfigStore: { subscribe: () => () => {}, getSnapshot: () => [] },
    themeStore: { subscribe: () => () => {}, getSnapshot: () => "dark" },
    embedStateCache: createEmbedWidgetStateCache(),
    voiceDockStore: createVoiceDockStore(),
  });
  const hostedDockNode = layerTree?.props?.children?.find?.((c) => c?.key === "hosted-inset-voice-dock") ?? null;
  assert.ok(hostedDockNode, "WarmComposerEmbedLayer must render HostedInsetVoiceDock through real registry");
  assert.deepEqual(hostedDockNode.props.voiceSlotRect, { left: 460, top: 284, width: 140, height: 32 });

  // 5. unregisterDockHost only clears when the element matches the currently registered host.
  const voiceDockStore = createVoiceDockStore();
  const hostA = { id: "inline" };
  const hostB = { id: "hosted-inset" };
  voiceDockStore.registerDockHost("hq0:t1", hostA);
  assert.equal(voiceDockStore.getDockHost("hq0:t1"), hostA);
  voiceDockStore.registerDockHost("hq0:t1", hostB);
  assert.equal(voiceDockStore.getDockHost("hq0:t1"), hostB);
  // Stale unmount of hostA must NOT wipe hostB.
  voiceDockStore.unregisterDockHost("hq0:t1", hostA);
  assert.equal(voiceDockStore.getDockHost("hq0:t1"), hostB);
  // Matching unmount of hostB clears the slot.
  voiceDockStore.unregisterDockHost("hq0:t1", hostB);
  assert.equal(voiceDockStore.getDockHost("hq0:t1"), null);

  // 6. CSS keeps voice dock compact (never ultra-wide), allows shrinking on narrow viewports,
  //    disables pointer-events during split drag, and removes legacy bottom bar rules.
  const css = fs.readFileSync(path.resolve("src/composer-widget-slot.css"), "utf8");
  assert.doesNotMatch(css, /data-voice-join-mode="bottom"/, "legacy ultra-wide bottom bar rules must be removed");
  assert.match(css, /\.t3-composer-voice-dock\s*\{[\s\S]*flex:\s*0 1 auto;[\s\S]*width:\s*max-content;/);
  assert.match(css, /\[data-t3-split-dragging\] \.t3-composer-voice-dock/);
  assert.match(
    css,
    /\.t3-composer-voice-dock\[data-voice-dock-hosted="true"\]\[data-voice-join-mode="inset"\][\s\S]*z-index:\s*2;/,
  );
});
