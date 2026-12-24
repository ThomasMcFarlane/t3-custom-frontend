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

  // 1. Desktop expanded + active voice -> bottom-joined + full metadata.
  const desktopExpanded = renderSlot({ isDesktop: true, expanded: true });
  assert.equal(desktopExpanded.slot.context.voiceJoinMode, "bottom");
  assert.equal(desktopExpanded.slot.context.voiceJoined, true);
  assert.equal(desktopExpanded.slot.context.projectIconUrl, "data:image/png;base64,MOMENTO");
  assert.deepEqual(desktopExpanded.slot.context.threadTitles, {
    "hq0:mcp:launch:aaa": "Momento Orchestrator",
    "mcp:launch:aaa": "Momento Orchestrator",
  });
  assert.deepEqual(desktopExpanded.slot.context.projectIcons, {
    "DynacomSolutions/Momento": "data:image/png;base64,MOMENTO",
    Momento: "data:image/png;base64,MOMENTO",
  });
  assert.equal(desktopExpanded.tree.props["data-voice-join-mode"], "bottom");
  assert.equal(desktopExpanded.tree.props["data-voice-joined"], "true");
  assert.equal(desktopExpanded.tree.props.children[0].props.style, undefined);

  // 2. Mobile expanded + active voice -> ALSO bottom-joined inside expanded pill!
  const mobileExpanded = renderSlot({ isDesktop: false, expanded: true });
  assert.equal(mobileExpanded.slot.context.voiceJoinMode, "bottom");
  assert.equal(mobileExpanded.slot.context.voiceJoined, true);
  assert.equal(mobileExpanded.tree.props["data-voice-join-mode"], "bottom");
  assert.equal(mobileExpanded.tree.props["data-voice-joined"], "true");

  // 3. Desktop collapsed + active voice -> side-joined with pillWidth.
  const desktopCollapsed = renderSlot({ isDesktop: true, expanded: false, pillWidth: 220 });
  assert.equal(desktopCollapsed.slot.context.voiceJoinMode, "side");
  assert.equal(desktopCollapsed.slot.context.voiceJoined, true);
  assert.equal(desktopCollapsed.tree.props["data-voice-join-mode"], "side");
  assert.equal(desktopCollapsed.tree.props["data-voice-joined"], "true");
  assert.deepEqual(desktopCollapsed.tree.props.children[0].props.style, { "--t3-joined-pill-width": "220px" });

  // 4. Expanded + pinned widget -> unjoined ("none") so pinned card is never overlapped.
  const expandedWithPinned = renderSlot({
    isDesktop: true,
    expanded: true,
    pinned: [normalisePinnedWidget({ widgetId: "tree", html: "<div>Tree</div>", title: "Tree" })],
  });
  assert.equal(expandedWithPinned.slot.context.voiceJoinMode, "none");
  assert.equal(expandedWithPinned.slot.context.voiceJoined, false);
  assert.equal(expandedWithPinned.tree.props["data-voice-join-mode"], "none");
  assert.equal(expandedWithPinned.tree.props["data-voice-joined"], "false");

  // 5. buildWidgetContextMessage forwards voiceJoinMode, projectIconUrl, threadTitles, projectIcons.
  const msg = buildWidgetContextMessage({
    chatKey: "hq0:mcp:launch:aaa",
    projectIconUrl: "data:image/png;base64,MOMENTO",
    threadTitles: { "hq0:mcp:launch:aaa": "Momento Orchestrator", "hq0:bad": "mcp:launch:bad" },
    projectIcons: { Momento: "data:image/png;base64,MOMENTO", Bad: "javascript:alert(1)" },
    voiceDockActive: true,
    voiceJoinMode: "bottom",
  });
  assert.equal(msg.protocol, WIDGET_PROTOCOL);
  assert.equal(msg.voiceJoinMode, "bottom");
  assert.equal(msg.voiceJoined, true);
  assert.equal(msg.projectIconUrl, "data:image/png;base64,MOMENTO");
  assert.deepEqual(msg.threadTitles, { "hq0:mcp:launch:aaa": "Momento Orchestrator" });
  assert.deepEqual(msg.projectIcons, { Momento: "data:image/png;base64,MOMENTO" });

  // 6. CSS rules: bottom join fuses with 0 gap and rounded bottom corners, preserved on mobile.
  const css = fs.readFileSync(path.resolve("src/composer-widget-slot.css"), "utf8");
  assert.match(css, /\[data-voice-dock-active="true"\]\[data-voice-join-mode="bottom"\][\s\S]*gap:\s*0;/);
  assert.match(css, /\[data-voice-join-mode="bottom"\][\s\S]*border-radius:\s*0 0 14px 14px;/);
  assert.match(css, /@media \(max-width: 480px\)[\s\S]*:not\(\[data-voice-join-mode="bottom"\]\)/);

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
