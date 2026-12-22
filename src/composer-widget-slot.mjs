import { isHostIframeWindow } from "./momento-bridge.mjs";
import { findIframeElement } from "./t3-composer-bridge.mjs";

export const WIDGET_PROTOCOL = "t3.widget.v1";
export const CONFIG_ENDPOINT = "/t3-custom-config.json";
export const MIN_WIDGET_HEIGHT = 28;
export const DEFAULT_EMBED_HEIGHT = 40;
export const DEFAULT_PINNED_HEIGHT = 160;

const EMPTY_LIST = Object.freeze([]);
const SAFE_ICON_URL_PATTERN = /^(?:https?:\/\/|data:image\/(?:png|svg\+xml|webp|x-icon|vnd\.microsoft\.icon);base64,)/i;

export function normaliseComposerEmbeds(raw) {
  let list = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return EMPTY_LIST;
    try {
      list = JSON.parse(trimmed);
    } catch {
      return EMPTY_LIST;
    }
  }
  if (!Array.isArray(list)) return EMPTY_LIST;
  const seen = new Set();
  const embeds = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const rawUrl = typeof item.url === "string" ? item.url.trim() : "";
    if (!id || !rawUrl || seen.has(id)) continue;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      seen.add(id);
      embeds.push(Object.freeze({ id, url: parsed.href, origin: parsed.origin }));
    } catch {
      continue;
    }
  }
  return embeds.length > 0 ? Object.freeze(embeds) : EMPTY_LIST;
}

export function deriveProjectKey(projectKey, workspacePath) {
  if (typeof projectKey === "string" && projectKey.trim()) {
    return projectKey.trim();
  }
  if (typeof workspacePath !== "string" || !workspacePath.trim()) return null;
  const normalised = workspacePath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const worktreeMatch = normalised.match(/\/\.worktrees\/([^/]+)\/[^/]+\/([^/]+)(?:\/|$)/);
  if (worktreeMatch) {
    return `${worktreeMatch[1]}/${worktreeMatch[2]}`;
  }
  const repoMatch = normalised.match(/\/repositories\/([^/.][^/]*)\/([^/]+?)(?:\.git)?(?:\/|$)/);
  if (repoMatch) {
    return `${repoMatch[1]}/${repoMatch[2]}`;
  }
  return null;
}

export function buildEmbedUrl(baseUrl, {
  chatKey = "",
  threadId = "",
  workspacePath = "",
  projectKey = "",
  projectName = "",
  threadTitle = "",
  theme = "dark",
} = {}) {
  const parsed = new URL(baseUrl);
  const project = projectKey || projectName || "";
  parsed.searchParams.set("chat_key", chatKey ?? "");
  parsed.searchParams.set("thread_id", threadId ?? "");
  parsed.searchParams.set("workspace", workspacePath ?? "");
  parsed.searchParams.set("project", project);
  parsed.searchParams.set("title", threadTitle ?? "");
  parsed.searchParams.set("theme", theme === "light" ? "light" : "dark");
  return parsed.href;
}

export function buildWidgetContextMessage({
  chatKey = null,
  threadId = null,
  environmentId = null,
  workspacePath = null,
  projectKey = null,
  projectName = null,
  threadTitle = null,
  theme = "dark",
  expanded = false,
} = {}) {
  return {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_context",
    chatKey: chatKey ?? null,
    threadId: threadId ?? null,
    environmentId: environmentId ?? null,
    workspacePath: workspacePath ?? null,
    projectKey: projectKey ?? null,
    projectName: projectName ?? null,
    threadTitle: threadTitle ?? null,
    theme: theme === "light" ? "light" : "dark",
    expanded: Boolean(expanded),
  };
}

export function parseWidgetStateMessage(data, prev = null) {
  if (!data || typeof data !== "object") return null;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:widget_state") return null;

  const base = prev ?? {
    visible: false,
    height: DEFAULT_EMBED_HEIGHT,
    expanded: false,
    title: null,
    badge: null,
    iconUrl: null,
  };

  const visible = typeof data.visible === "boolean" ? data.visible : base.visible;
  let expanded = base.expanded;
  if (typeof data.expanded === "boolean") {
    expanded = data.expanded;
  } else if (typeof data.collapsed === "boolean") {
    expanded = !data.collapsed;
  }

  let height = base.height;
  if (data.height !== undefined && data.height !== null) {
    const numeric = Number(data.height);
    if (Number.isFinite(numeric) && numeric > 0) {
      height = Math.max(MIN_WIDGET_HEIGHT, Math.round(numeric));
    }
  }

  const title = typeof data.title === "string"
    ? (data.title.trim() || null)
    : data.title === null ? null : base.title;
  const badge = typeof data.badge === "string"
    ? (data.badge.trim() || null)
    : data.badge === null ? null : base.badge;
  let iconUrl = base.iconUrl;
  if (data.iconUrl === null) {
    iconUrl = null;
  } else if (typeof data.iconUrl === "string") {
    const trimmed = data.iconUrl.trim();
    iconUrl = trimmed && SAFE_ICON_URL_PATTERN.test(trimmed) ? trimmed : null;
  }

  if (
    visible === base.visible &&
    height === base.height &&
    expanded === base.expanded &&
    title === base.title &&
    badge === base.badge &&
    iconUrl === base.iconUrl
  ) {
    return base;
  }

  return { visible, height, expanded, title, badge, iconUrl };
}

export function createEmbedConfigStore({
  fetchImpl = globalThis.fetch,
  endpoint = CONFIG_ENDPOINT,
  initialConfig = globalThis.__t3CustomConfig ?? null,
} = {}) {
  let embeds = normaliseComposerEmbeds(initialConfig?.composerEmbeds);
  let loaded = Boolean(initialConfig && "composerEmbeds" in initialConfig);
  let inFlight = null;
  const listeners = new Set();

  function notify() {
    for (const listener of listeners) listener();
  }

  function setEmbeds(nextRaw) {
    const next = normaliseComposerEmbeds(nextRaw);
    if (
      next.length === embeds.length &&
      next.every((item, idx) => item.id === embeds[idx].id && item.url === embeds[idx].url)
    ) {
      return embeds;
    }
    embeds = next;
    notify();
    return embeds;
  }

  async function load() {
    if (loaded) return embeds;
    if (inFlight) return inFlight;
    if (typeof fetchImpl !== "function") {
      loaded = true;
      return embeds;
    }
    inFlight = (async () => {
      try {
        const response = await fetchImpl(endpoint, {
          method: "GET",
          headers: { Accept: "application/json" },
        });
        if (response?.ok) {
          const data = await response.json();
          setEmbeds(data?.composerEmbeds);
        }
      } catch {
        // Leave embeds empty when config endpoint is unavailable.
      } finally {
        loaded = true;
        inFlight = null;
      }
      return embeds;
    })();
    return inFlight;
  }

  function subscribe(listener) {
    listeners.add(listener);
    if (!loaded && !inFlight) {
      void load();
    }
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot() {
    return embeds;
  }

  return { subscribe, getSnapshot, load, setEmbeds };
}

export function detectDocumentTheme(
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
) {
  const root = documentImpl?.documentElement ?? null;
  if (root) {
    const dataTheme = typeof root.getAttribute === "function" ? root.getAttribute("data-theme") : null;
    if (dataTheme === "light" || dataTheme === "dark") return dataTheme;
    if (root.classList?.contains?.("dark")) return "dark";
    if (root.classList?.contains?.("light")) return "light";
  }
  if (typeof windowImpl?.matchMedia === "function") {
    try {
      return windowImpl.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch {
      // Ignore matchMedia errors in restricted runtimes.
    }
  }
  return "dark";
}

export function createThemeStore({
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
} = {}) {
  let theme = detectDocumentTheme(documentImpl, windowImpl);
  const listeners = new Set();
  let observer = null;
  let mediaQuery = null;

  function sync() {
    const next = detectDocumentTheme(documentImpl, windowImpl);
    if (next === theme) return;
    theme = next;
    for (const listener of listeners) listener();
  }

  function attach() {
    if (observer || mediaQuery) return;
    const root = documentImpl?.documentElement ?? null;
    const ObserverCtor = windowImpl?.MutationObserver ?? globalThis.MutationObserver;
    if (root && typeof ObserverCtor === "function") {
      observer = new ObserverCtor(sync);
      observer.observe(root, { attributes: true, attributeFilter: ["class", "data-theme", "data-theme-id"] });
    }
    if (typeof windowImpl?.matchMedia === "function") {
      try {
        mediaQuery = windowImpl.matchMedia("(prefers-color-scheme: dark)");
        mediaQuery.addEventListener?.("change", sync);
      } catch {
        mediaQuery = null;
      }
    }
  }

  function detach() {
    observer?.disconnect?.();
    observer = null;
    mediaQuery?.removeEventListener?.("change", sync);
    mediaQuery = null;
  }

  function subscribe(listener) {
    if (listeners.size === 0) attach();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) detach();
    };
  }

  function getSnapshot() {
    return theme;
  }

  return { subscribe, getSnapshot, sync };
}

function resolveOwningChatKey(source, documentImpl) {
  const frame = findIframeElement(source, documentImpl);
  const directPane = frame?.closest?.("[data-t3-split-chat]") ?? null;
  const directKey = directPane?.dataset?.t3SplitChat
    ?? (typeof directPane?.getAttribute === "function" ? directPane.getAttribute("data-t3-split-chat") : null);
  if (typeof directKey === "string" && directKey.trim()) return directKey.trim();

  const activePane = documentImpl?.querySelector?.("[data-t3-split-chat][data-split-active]") ?? null;
  const activePaneKey = activePane?.dataset?.t3SplitChat
    ?? (typeof activePane?.getAttribute === "function" ? activePane.getAttribute("data-t3-split-chat") : null);
  if (typeof activePaneKey === "string" && activePaneKey.trim()) return activePaneKey.trim();

  const workspace = documentImpl?.querySelector?.("[data-t3-split-active]") ?? null;
  const activeKey = workspace?.dataset?.t3SplitActive
    ?? (typeof workspace?.getAttribute === "function" ? workspace.getAttribute("data-t3-split-active") : null);
  return typeof activeKey === "string" && activeKey.trim() ? activeKey.trim() : null;
}

export function createPinnedWidgetStore({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  isTrustedFrame = (source, event) => isHostIframeWindow(source, documentImpl, event, windowImpl),
} = {}) {
  const widgetsByChat = new Map();
  const listeners = new Set();
  let listening = false;

  function notify() {
    for (const listener of listeners) listener();
  }

  function getForChat(chatKey) {
    if (!chatKey) return EMPTY_LIST;
    return widgetsByChat.get(chatKey) ?? EMPTY_LIST;
  }

  function pin(chatKey, rawWidget) {
    if (!chatKey || !rawWidget || typeof rawWidget !== "object") return false;
    if (typeof rawWidget.html !== "string" || rawWidget.html.trim().length === 0) return false;

    const id = typeof rawWidget.id === "string" && rawWidget.id.trim()
      ? rawWidget.id.trim()
      : "pinned-widget";
    const title = typeof rawWidget.title === "string" && rawWidget.title.trim()
      ? rawWidget.title.trim()
      : "Pinned widget";
    const numericHeight = Number(rawWidget.height);
    const height = Number.isFinite(numericHeight) && numericHeight > 0
      ? Math.max(MIN_WIDGET_HEIGHT, Math.round(numericHeight))
      : DEFAULT_PINNED_HEIGHT;
    const collapsed = typeof rawWidget.collapsed === "boolean"
      ? rawWidget.collapsed
      : typeof rawWidget.expanded === "boolean"
        ? !rawWidget.expanded
        : false;

    const nextItem = Object.freeze({ id, title, html: rawWidget.html, height, collapsed });
    const current = widgetsByChat.get(chatKey) ?? EMPTY_LIST;
    const existingIndex = current.findIndex((item) => item.id === id);
    const nextList = existingIndex >= 0
      ? current.map((item, idx) => (idx === existingIndex ? nextItem : item))
      : [...current, nextItem];
    widgetsByChat.set(chatKey, Object.freeze(nextList));
    notify();
    return true;
  }

  function unpin(chatKey, id = null) {
    if (!chatKey) return false;
    const current = widgetsByChat.get(chatKey);
    if (!current || current.length === 0) return false;

    if (!id) {
      widgetsByChat.delete(chatKey);
      notify();
      return true;
    }

    const nextList = current.filter((item) => item.id !== id);
    if (nextList.length === current.length) return false;
    if (nextList.length === 0) {
      widgetsByChat.delete(chatKey);
    } else {
      widgetsByChat.set(chatKey, Object.freeze(nextList));
    }
    notify();
    return true;
  }

  function toggleCollapsed(chatKey, id) {
    if (!chatKey || !id) return false;
    const current = widgetsByChat.get(chatKey);
    if (!current || current.length === 0) return false;
    let changed = false;
    const nextList = current.map((item) => {
      if (item.id !== id) return item;
      changed = true;
      return Object.freeze({ ...item, collapsed: !item.collapsed });
    });
    if (!changed) return false;
    widgetsByChat.set(chatKey, Object.freeze(nextList));
    notify();
    return true;
  }

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object") return;
    if (data.protocol !== WIDGET_PROTOCOL) return;
    if (data.type !== "t3:pin_widget" && data.type !== "t3:unpin_widget") return;

    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isTrustedFrame(source, event)) return;

    const chatKey = resolveOwningChatKey(source, documentImpl);
    if (!chatKey) return;

    if (data.type === "t3:pin_widget") {
      pin(chatKey, data);
      return;
    }

    const targetId = typeof data.id === "string" && data.id.trim() ? data.id.trim() : null;
    unpin(chatKey, targetId);
  }

  function start() {
    if (listening) return;
    listening = true;
    windowImpl?.addEventListener?.("message", onMessage);
  }

  function stop() {
    if (!listening) return;
    listening = false;
    windowImpl?.removeEventListener?.("message", onMessage);
  }

  function subscribe(listener) {
    if (listeners.size === 0) start();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stop();
    };
  }

  return { subscribe, getForChat, pin, unpin, toggleCollapsed, onMessage, start, stop };
}

let sharedConfigStore = null;
export function getEmbedConfigStore() {
  if (!sharedConfigStore) sharedConfigStore = createEmbedConfigStore();
  return sharedConfigStore;
}

let sharedThemeStore = null;
export function getThemeStore() {
  if (!sharedThemeStore) sharedThemeStore = createThemeStore();
  return sharedThemeStore;
}

let sharedPinnedStore = null;
export function getPinnedWidgetStore() {
  if (!sharedPinnedStore) sharedPinnedStore = createPinnedWidgetStore();
  return sharedPinnedStore;
}

function EmbedWidgetFrame({
  React,
  jsx,
  embed,
  context,
  onVisibilityChange,
}) {
  const { useCallback, useEffect, useRef, useState } = React;
  const iframeRef = useRef(null);
  const [state, setState] = useState(() => ({
    visible: false,
    height: DEFAULT_EMBED_HEIGHT,
    expanded: false,
    title: null,
    badge: null,
    iconUrl: null,
  }));
  const [initialSrc] = useState(() => buildEmbedUrl(embed.url, context));

  const contextPayload = buildWidgetContextMessage({
    ...context,
    expanded: state.expanded,
  });
  const latestPayloadRef = useRef(contextPayload);
  latestPayloadRef.current = contextPayload;

  const postContext = useCallback(() => {
    const target = iframeRef.current?.contentWindow;
    if (!target || target.closed || typeof target.postMessage !== "function") return;
    try {
      target.postMessage(latestPayloadRef.current, embed.origin);
    } catch {
      // Ignore postMessage errors during iframe teardown.
    }
  }, [embed.origin]);

  useEffect(() => {
    postContext();
  }, [
    postContext,
    context.chatKey,
    context.threadId,
    context.environmentId,
    context.workspacePath,
    context.projectKey,
    context.projectName,
    context.threadTitle,
    context.theme,
    state.expanded,
  ]);

  useEffect(() => {
    onVisibilityChange(embed.id, state.visible);
    return () => onVisibilityChange(embed.id, false);
  }, [embed.id, state.visible, onVisibilityChange]);

  useEffect(() => {
    const onMessage = (event) => {
      const target = iframeRef.current?.contentWindow;
      if (!target || event.source !== target) return;
      if (event.origin !== embed.origin) return;
      const data = event.data;
      if (!data || typeof data !== "object" || data.protocol !== WIDGET_PROTOCOL) return;

      if (data.type === "t3:widget_ready") {
        postContext();
        return;
      }

      if (data.type === "t3:widget_state") {
        setState((prev) => parseWidgetStateMessage(data, prev) ?? prev);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embed.origin, postContext]);

  return jsx("div", {
    className: "t3-composer-embed-item",
    "data-t3-composer-embed-id": embed.id,
    "data-visible": state.visible ? "true" : "false",
    style: state.visible ? undefined : { display: "none" },
    children: jsx("iframe", {
      ref: iframeRef,
      className: "t3-composer-embed-frame",
      src: initialSrc,
      title: state.title ?? embed.id,
      referrerPolicy: "no-referrer",
      "data-t3-composer-embed": embed.id,
      "data-t3-composer-embed-origin": embed.origin,
      onLoad: postContext,
      style: { height: `${Math.max(MIN_WIDGET_HEIGHT, state.height)}px` },
    }),
  });
}

function PinnedWidgetCard({ React, jsx, widget, onToggle, onUnpin }) {
  return jsx("div", {
    className: "t3-composer-pinned-card",
    "data-t3-pinned-widget": widget.id,
    "data-collapsed": widget.collapsed ? "true" : "false",
    children: [
      jsx("div", {
        className: "t3-composer-pinned-header",
        children: [
          jsx("button", {
            type: "button",
            className: "t3-composer-pinned-toggle",
            "aria-expanded": !widget.collapsed,
            title: widget.collapsed ? "Expand pinned widget" : "Collapse pinned widget",
            onClick: onToggle,
            children: [
              jsx("span", {
                className: "t3-composer-pinned-chevron",
                "aria-hidden": true,
                children: widget.collapsed ? "▸" : "▾",
              }, "chevron"),
              jsx("span", {
                className: "t3-composer-pinned-title",
                children: widget.title,
              }, "title"),
            ],
          }, "toggle"),
          jsx("button", {
            type: "button",
            className: "t3-composer-pinned-unpin",
            title: "Unpin widget",
            "aria-label": `Unpin ${widget.title}`,
            onClick: onUnpin,
            children: "×",
          }, "unpin"),
        ],
      }, "header"),
      !widget.collapsed && jsx("iframe", {
        className: "t3-composer-pinned-frame",
        sandbox: "allow-scripts",
        referrerPolicy: "no-referrer",
        title: widget.title,
        srcDoc: widget.html,
        style: { height: `${Math.max(MIN_WIDGET_HEIGHT, widget.height)}px` },
      }, "frame"),
    ],
  });
}

export function ComposerWidgetSlot({
  React,
  jsx,
  chatKey = null,
  environmentId = null,
  threadId = null,
  workspacePath = null,
  projectKey = null,
  projectName = null,
  threadTitle = null,
  configStore = getEmbedConfigStore(),
  themeStore = getThemeStore(),
  pinnedStore = getPinnedWidgetStore(),
}) {
  const { useCallback, useState, useSyncExternalStore } = React;

  const subscribeConfig = useCallback((listener) => configStore.subscribe(listener), [configStore]);
  const getConfigSnapshot = useCallback(() => configStore.getSnapshot(), [configStore]);
  const embeds = useSyncExternalStore(subscribeConfig, getConfigSnapshot, getConfigSnapshot);

  const subscribeTheme = useCallback((listener) => themeStore.subscribe(listener), [themeStore]);
  const getThemeSnapshot = useCallback(() => themeStore.getSnapshot(), [themeStore]);
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot);

  const subscribePinned = useCallback((listener) => pinnedStore.subscribe(listener), [pinnedStore]);
  const getPinnedSnapshot = useCallback(() => pinnedStore.getForChat(chatKey), [pinnedStore, chatKey]);
  const pinnedWidgets = useSyncExternalStore(subscribePinned, getPinnedSnapshot, getPinnedSnapshot);

  const [visibleEmbeds, setVisibleEmbeds] = useState(() => ({}));
  const handleVisibilityChange = useCallback((id, visible) => {
    setVisibleEmbeds((prev) => {
      const current = Boolean(prev[id]);
      if (current === Boolean(visible)) return prev;
      return { ...prev, [id]: Boolean(visible) };
    });
  }, []);

  if (embeds.length === 0 && pinnedWidgets.length === 0) {
    return null;
  }

  const resolvedProjectKey = deriveProjectKey(projectKey, workspacePath);
  const context = {
    chatKey,
    threadId,
    environmentId,
    workspacePath,
    projectKey: resolvedProjectKey,
    projectName,
    threadTitle,
    theme,
  };

  const hasVisibleEmbed = embeds.some((embed) => visibleEmbeds[embed.id]);
  const hasVisible = hasVisibleEmbed || pinnedWidgets.length > 0;

  return jsx("div", {
    className: "t3-composer-widget-slot",
    "data-t3-composer-widget-slot": "true",
    "data-has-visible": hasVisible ? "true" : "false",
    children: [
      ...embeds.map((embed) =>
        jsx(EmbedWidgetFrame, {
          React,
          jsx,
          embed,
          context,
          onVisibilityChange: handleVisibilityChange,
        }, `embed:${embed.id}`)),
      ...pinnedWidgets.map((widget) =>
        jsx(PinnedWidgetCard, {
          React,
          jsx,
          widget,
          onToggle: () => pinnedStore.toggleCollapsed(chatKey, widget.id),
          onUnpin: () => pinnedStore.unpin(chatKey, widget.id),
        }, `pinned:${widget.id}`)),
    ],
  });
}
