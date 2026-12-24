import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  ComposerWidgetSlot,
  EmbedWidgetFrame,
  WIDGET_PROTOCOL,
  buildProjectIconsMetadata,
  buildThreadTitlesMap,
  buildWidgetContextMessage,
  cleanHumanThreadTitle,
  createEmbedWidgetStateCache,
  createPinnedWidgetStore,
  createThemeStore,
  createWarmEmbedHostRegistry,
  enrichHostApprovalsWithContext,
  isRawThreadIdentifier,
  normalisePinnedWidget,
  resolveEmbedSafeIconUrl,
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
      widgetId: "momento-feed",
      kind: "url",
      url: "https://momento.dynacom.dev/embed/pinned-feed",
      origin: "https://momento.dynacom.dev",
      title: "Momento",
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

  const renderSlot = ({ isDesktop = true, expanded = true, pillWidth = 220, pinned = [] } = {}) => {
    resetRender();
    embedStateCache.set("hq0:mcp:launch:aaa", "momento-feed", {
      visible: true,
      expanded,
      height: expanded ? 340 : 36,
      collapsedHeight: 36,
      pillWidth,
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

  // 1. Legacy embed (inlineVoice not advertised): expanded desktop & mobile -> unjoined ("none", no bottom bar).
  const legacyDesktopExpanded = renderSlot({ isDesktop: true, expanded: true });
  assert.equal(legacyDesktopExpanded.slot.context.voiceJoinMode, "none");
  assert.equal(legacyDesktopExpanded.slot.context.voiceJoined, false);
  assert.equal(legacyDesktopExpanded.slot.context.projectIconUrl, "data:image/png;base64,MOMENTO");
  assert.deepEqual(legacyDesktopExpanded.slot.context.threadTitles, {
    "hq0:mcp:launch:aaa": "Momento Orchestrator",
    "mcp:launch:aaa": "Momento Orchestrator",
  });
  assert.deepEqual(legacyDesktopExpanded.slot.context.projectIcons, {
    "DynacomSolutions/Momento": "data:image/png;base64,MOMENTO",
    Momento: "data:image/png;base64,MOMENTO",
  });
  assert.equal(legacyDesktopExpanded.tree.props["data-voice-join-mode"], "none");
  assert.equal(legacyDesktopExpanded.tree.props["data-voice-joined"], "false");
  assert.equal(legacyDesktopExpanded.tree.props.children[0].props.style, undefined);

  // 2. Legacy embed: desktop collapsed + active voice -> side-joined with pillWidth.
  const desktopCollapsed = renderSlot({ isDesktop: true, expanded: false, pillWidth: 220 });
  assert.equal(desktopCollapsed.slot.context.voiceJoinMode, "side");
  assert.equal(desktopCollapsed.slot.context.voiceJoined, true);
  assert.equal(desktopCollapsed.tree.props["data-voice-join-mode"], "side");
  assert.equal(desktopCollapsed.tree.props["data-voice-joined"], "true");
  assert.deepEqual(desktopCollapsed.tree.props.children[0].props.style, { "--t3-joined-pill-width": "220px" });

  // 3. Inline-voice-capable default pill: voiceJoinMode === "inline" in expanded AND collapsed, desktop AND mobile,
  //    even when a pinned widget is also present below the pill.
  const frameId = Symbol("momento-inline-voice");
  voiceDockStore.setInlineVoiceFrameStatus(frameId, {
    chatKey: "hq0:mcp:launch:aaa",
    ready: true,
    active: true,
  });

  const inlineDesktopExpanded = renderSlot({ isDesktop: true, expanded: true });
  assert.equal(inlineDesktopExpanded.slot.context.voiceJoinMode, "inline");
  assert.equal(inlineDesktopExpanded.slot.context.voiceJoined, true);
  assert.equal(inlineDesktopExpanded.tree.props["data-voice-join-mode"], "inline");
  assert.equal(inlineDesktopExpanded.tree.props["data-voice-joined"], "true");

  const inlineMobileExpanded = renderSlot({ isDesktop: false, expanded: true });
  assert.equal(inlineMobileExpanded.slot.context.voiceJoinMode, "inline");
  assert.equal(inlineMobileExpanded.slot.context.voiceJoined, true);
  assert.equal(inlineMobileExpanded.tree.props["data-voice-join-mode"], "inline");
  assert.equal(inlineMobileExpanded.tree.props["data-voice-joined"], "true");

  const inlineMobileCollapsed = renderSlot({ isDesktop: false, expanded: false });
  assert.equal(inlineMobileCollapsed.slot.context.voiceJoinMode, "inline");
  assert.equal(inlineMobileCollapsed.tree.props["data-voice-join-mode"], "inline");

  const inlineWithPinned = renderSlot({
    isDesktop: true,
    expanded: true,
    pinned: [normalisePinnedWidget({ widgetId: "tree", html: "<div>Tree</div>", title: "Tree" })],
  });
  assert.equal(inlineWithPinned.slot.context.voiceJoinMode, "inline");
  assert.equal(inlineWithPinned.tree.props["data-voice-join-mode"], "inline");

  // Removing inline capability falls back cleanly to unjoined/side.
  voiceDockStore.removeInlineVoiceFrame(frameId);
  const fallbackWithPinned = renderSlot({
    isDesktop: true,
    expanded: true,
    pinned: [normalisePinnedWidget({ widgetId: "tree", html: "<div>Tree</div>", title: "Tree" })],
  });
  assert.equal(fallbackWithPinned.slot.context.voiceJoinMode, "none");
  assert.equal(fallbackWithPinned.slot.context.voiceJoined, false);
  assert.equal(fallbackWithPinned.tree.props["data-voice-join-mode"], "none");
  assert.equal(fallbackWithPinned.tree.props["data-voice-joined"], "false");

  // 4. buildWidgetContextMessage forwards voiceJoinMode ("inline" / "side" / "none"), never "bottom".
  const msg = buildWidgetContextMessage({
    chatKey: "hq0:mcp:launch:aaa",
    projectIconUrl: "data:image/png;base64,MOMENTO",
    threadTitles: { "hq0:mcp:launch:aaa": "Momento Orchestrator", "hq0:bad": "mcp:launch:bad" },
    projectIcons: { Momento: "data:image/png;base64,MOMENTO", Bad: "javascript:alert(1)" },
    voiceDockActive: true,
    voiceJoinMode: "inline",
  });
  assert.equal(msg.protocol, WIDGET_PROTOCOL);
  assert.equal(msg.voiceJoinMode, "inline");
  assert.equal(msg.voiceJoined, true);
  assert.equal(msg.projectIconUrl, "data:image/png;base64,MOMENTO");
  assert.deepEqual(msg.threadTitles, { "hq0:mcp:launch:aaa": "Momento Orchestrator" });
  assert.deepEqual(msg.projectIcons, { Momento: "data:image/png;base64,MOMENTO" });

  const rejectedBottom = buildWidgetContextMessage({
    chatKey: "hq0:mcp:launch:aaa",
    voiceDockActive: true,
    voiceJoinMode: "bottom",
  });
  assert.equal(rejectedBottom.voiceJoinMode, "none");
  assert.equal(rejectedBottom.voiceJoined, false);

  // 5. CSS rules: inline mode hides external voice dock on desktop & mobile, and bottom-join CSS is gone.
  const css = fs.readFileSync(path.resolve("src/composer-widget-slot.css"), "utf8");
  assert.match(css, /\[data-voice-join-mode="inline"\][\s\S]*\.t3-composer-voice-dock[\s\S]*display:\s*none;/);
  assert.doesNotMatch(css, /data-voice-join-mode="bottom"/);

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
      widgetId: "momento-feed",
      kind: "url",
      url: "https://momento.dynacom.dev/embed/pinned-feed",
      origin: "https://momento.dynacom.dev",
      title: "Momento",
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

test("mo-g3mzez: EmbedWidgetFrame inlineVoice capability handshake, t3:host_voice_status live push, t3:voice_action security, and reload reset", () => {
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
    const { React, resetRender, cleanup } = makeFakeReact();
    const voiceDockStore = createVoiceDockStore();
    const hostApprovalsStore = createHostApprovalsStore();
    const embedStateCache = createEmbedWidgetStateCache();
    const chatKey = "hq0:mcp:launch:voice-inline";
    const calls = [];
    let currentPhase = "recording";
    voiceDockStore.registerVoiceController(chatKey, {
      getPhase: () => currentPhase,
      start: () => calls.push("start"),
      stop: () => calls.push("stop"),
      cancel: () => calls.push("cancel"),
      skipPostProcessing: () => calls.push("skip_post_processing"),
      cancelDownload: () => calls.push("cancel_download"),
    });
    voiceDockStore.setVoiceDockActive(chatKey, true);
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "recording", transcript: "Hello inline", level: 0.42, elapsedMs: 1200 },
      available: true,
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
      threadId: "mcp:launch:voice-inline",
      environmentId: "hq0",
      theme: "dark",
      voiceDockActive: true,
      voiceJoinMode: "inline",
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

    let tree = renderFrame();
    let iframeNode = findIframe(tree);
    iframeNode.props.ref({ contentWindow: fakeIframeWindow });
    iframeNode.props.onLoad();

    // Before t3:widget_ready with inlineVoice, inlineVoiceActive must be false and no t3:host_voice_status sent.
    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), false);
    assert.equal(posted.some((p) => p.msg?.type === "t3:host_voice_status"), false);

    // Report visible: true and advertise capabilities: { inlineVoice: true }.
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
    tree = renderFrame();
    iframeNode = findIframe(tree);

    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), true);
    const ctxIdx = posted.findIndex((p) => p.msg?.type === "t3:widget_context");
    const voiceIdx = posted.findIndex((p) => p.msg?.type === "t3:host_voice_status");
    assert.ok(ctxIdx >= 0 && voiceIdx > ctxIdx, "t3:host_voice_status must be posted after t3:widget_context");
    assert.equal(posted[voiceIdx].targetOrigin, "https://momento.dynacom.dev");
    assert.equal(posted[voiceIdx].msg.active, true);
    assert.equal(posted[voiceIdx].msg.phase, "recording");
    assert.equal(posted[voiceIdx].msg.transcript, "Hello inline");
    assert.equal(posted[voiceIdx].msg.level, 0.42);
    assert.equal(posted[voiceIdx].msg.elapsedMs, 1200);
    assert.equal(posted[voiceIdx].msg.actions.stop, true);
    assert.equal(posted[voiceIdx].msg.actions.cancel, true);

    // Live setVoiceStatus updates push t3:host_voice_status WITHOUT firing voiceDockStore.subscribe.
    let slotNotifyCount = 0;
    const unsubSlot = voiceDockStore.subscribe(() => {
      slotNotifyCount += 1;
    });
    posted.length = 0;
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "post-processing", transcript: "Hello inline world" },
      available: true,
    });
    unsubSlot();
    assert.equal(slotNotifyCount, 0, "setVoiceStatus must not trigger slot re-renders");
    const liveMsg = posted.find((p) => p.msg?.type === "t3:host_voice_status");
    assert.ok(liveMsg);
    assert.equal(liveMsg.msg.phase, "post-processing");
    assert.equal(liveMsg.msg.transcript, "Hello inline world");
    assert.equal(liveMsg.msg.actions.skipPostProcessing, true);

    // Verified t3:voice_action messages dispatch to the controller.
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:voice_action", chatKey, action: "stop" },
    });
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:voice_action", chatKey, action: "skip_post_processing" },
    });
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:voice_action", chatKey, action: "cancel_download" },
    });
    // Wrong origin and mismatched chatKey must be ignored.
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://evil.example",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:voice_action", chatKey, action: "cancel" },
    });
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:voice_action", chatKey: "hq0:other", action: "cancel" },
    });
    assert.deepEqual(calls, ["stop", "skip_post_processing", "cancel_download"]);

    // Iframe reload resets inlineVoice capability until the reloaded page sends t3:widget_ready again.
    iframeNode.props.onLoad();
    tree = renderFrame();
    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), false);

    // Unmount cleans up inline frame registration.
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready", supportsInlineVoice: true },
    });
    renderFrame();
    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), true);
    cleanup();
    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), false);
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test("mo-g3mzez R1 fixes: upstream shapes (retry, recordingStartedAt, updateVoiceActivity, download {downloaded,total}, errorAction=settings, tail truncation, inlineVoice action gate)", () => {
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
    const voiceDockStore = createVoiceDockStore({ now: () => fakeNow });
    const hostApprovalsStore = createHostApprovalsStore();
    const embedStateCache = createEmbedWidgetStateCache();
    const { React, resetRender, cleanup } = makeFakeReact();
    const chatKey = "hq0:mcp:launch:r1-upstream";
    const ownerKey = "owner-r1";
    const calls = [];
    voiceDockStore.registerVoiceController(chatKey, {
      ownerKey,
      getPhase: () => "recording",
      start: () => calls.push("start"),
      stop: () => calls.push("stop"),
      cancel: () => calls.push("cancel"),
    });
    voiceDockStore.setVoiceDockActive(chatKey, true);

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
      threadId: "mcp:launch:r1-upstream",
      environmentId: "hq0",
      theme: "dark",
      voiceDockActive: true,
      voiceJoinMode: "inline",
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

    // Minor: t3:voice_action must be rejected before inlineVoice capability is advertised.
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:voice_action", chatKey, action: "stop" },
    });
    assert.deepEqual(calls, []);

    // Advertise visible + inlineVoice capability.
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", chatKey, visible: true, expanded: true, height: 320 },
    });
    dispatchMessage({
      source: fakeIframeWindow,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready", capabilities: { inlineVoice: true } },
    });
    renderFrame();
    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), true);

    // F1: Retryable upstream error preserves actions.retry === true and errorCode on the posted message.
    posted.length = 0;
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "error", error: "Network failed", errorCode: "transcription-failed", errorAction: null },
      download: null,
      available: true,
    });
    const errMsg = posted.find((p) => p.msg?.type === "t3:host_voice_status")?.msg;
    assert.ok(errMsg);
    assert.equal(errMsg.phase, "error");
    assert.equal(errMsg.errorCode, "transcription-failed");
    assert.equal(errMsg.actions.retry, true);

    // F5: errorAction === "settings" disables inline mode and notifies slot listeners so native Settings button shows.
    let slotNotified = 0;
    const unsubSlot = voiceDockStore.subscribe(() => {
      slotNotified += 1;
    });
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "error", error: "Mic denied", errorCode: "permission-denied", errorAction: "settings" },
      download: null,
      available: false,
    });
    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), false);
    assert.equal(slotNotified, 1);

    // Recovering from settings error to recording re-enables inline mode.
    posted.length = 0;
    fakeNow = 12_500;
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "recording" },
      download: null,
      available: true,
      recordingStartedAt: 10_000,
    });
    unsubSlot();
    assert.equal(voiceDockStore.isInlineVoiceActive(chatKey), true);
    assert.equal(slotNotified, 2);

    // F2: Upstream recordingStartedAt + live updateVoiceActivity (level & preview transcript) push live updates.
    const recMsg = posted.find((p) => p.msg?.type === "t3:host_voice_status")?.msg;
    assert.equal(recMsg.recordingStartedAt, 10_000);
    assert.equal(recMsg.elapsedMs, 2_500);

    posted.length = 0;
    fakeNow = 13_100;
    const longPrefix = "a".repeat(2050);
    voiceDockStore.updateVoiceActivity(ownerKey, { level: 0.72, transcript: `${longPrefix}newest words` });
    const actMsg = posted.find((p) => p.msg?.type === "t3:host_voice_status")?.msg;
    assert.ok(actMsg);
    assert.equal(actMsg.level, 0.72);
    assert.equal(actMsg.elapsedMs, 3_100);
    assert.ok(actMsg.transcript.startsWith("…"), "long transcript should keep the newest tail");
    assert.ok(actMsg.transcript.endsWith("newest words"));
    assert.equal(actMsg.transcript.length, 2000);

    // F4: Upstream download shape { downloaded, total } computes progress and handles total=0 safely.
    posted.length = 0;
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "idle" },
      download: { downloaded: 250, total: 1000 },
      available: false,
    });
    const dlMsg = posted.find((p) => p.msg?.type === "t3:host_voice_status")?.msg;
    assert.equal(dlMsg.active, true);
    assert.equal(dlMsg.download.progress, 0.25);
    assert.equal(dlMsg.actions.cancelDownload, true);

    posted.length = 0;
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "idle" },
      download: { downloaded: 0, total: 0 },
      available: false,
    });
    const zeroDlMsg = posted.find((p) => p.msg?.type === "t3:host_voice_status")?.msg;
    assert.equal(zeroDlMsg.download.progress, null);

    // R2-F1: Upstream SpeechStreamText { committed, tentative } objects extract cleanly in
    // updateVoiceActivity, serialiseHostVoiceStatus, and routeTranscript.
    posted.length = 0;
    voiceDockStore.setVoiceStatus(chatKey, {
      active: true,
      state: { phase: "recording", preview: { committed: "First ", tentative: "draft" } },
      download: null,
      available: true,
      recordingStartedAt: 10_000,
    });
    assert.equal(voiceDockStore.getVoiceStatus(chatKey).transcript, "First draft");

    posted.length = 0;
    voiceDockStore.updateVoiceActivity(ownerKey, {
      transcript: { committed: "Deploy ", tentative: "now" },
    });
    const streamMsg = posted.find((p) => p.msg?.type === "t3:host_voice_status")?.msg;
    assert.ok(streamMsg);
    assert.equal(streamMsg.transcript, "Deploy now");

    // Empty { committed: "", tentative: "" } clears live transcript cleanly.
    posted.length = 0;
    voiceDockStore.updateVoiceActivity(ownerKey, {
      transcript: { committed: "", tentative: "" },
    });
    const clearedMsg = posted.find((p) => p.msg?.type === "t3:host_voice_status")?.msg;
    assert.ok(clearedMsg);
    assert.equal(clearedMsg.transcript, null);

    // Interim SpeechStreamText routes to a bound iframe target via routeTranscript.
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
