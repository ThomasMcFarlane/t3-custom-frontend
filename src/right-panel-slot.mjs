import {
  ALLOWED_WIDGET_SCOPES,
  RIGHT_PANELS_STORAGE_KEY,
  RUNTIME_CONFIG_PATH,
  WIDGET_PROTOCOL,
  buildComposerResultMessage,
  claimComposerMessageEvent,
  deliverComposerMessage,
  deriveWidgetScope,
  executeOpenThreadRequest,
  expandWidgetUrlTemplate,
  extractRightPanelsFromPayload,
  getHostOpenThreadHandler,
  getSharedComposerBridge,
  mergeRightPanelLists,
  normaliseRequestId,
  validateRightPanelEntry,
} from "./t3-composer-bridge.mjs";
import { getHostThreadIdResolver } from "./widget-attention.mjs";
import {
  deriveProjectKey,
  parseAllowedWidgetUrl,
  readHostThemeCssVars,
} from "./composer-widget-slot.mjs";

export {
  ALLOWED_WIDGET_SCOPES,
  RIGHT_PANELS_STORAGE_KEY,
  RUNTIME_CONFIG_PATH,
  WIDGET_PROTOCOL,
  extractRightPanelsFromPayload,
  mergeRightPanelLists,
  validateRightPanelEntry,
};

export const RIGHT_PANEL_OPEN_STORAGE_KEY = "t3-infinity.rightPanelOpen";
export const RIGHT_PANEL_ACTIVE_STORAGE_KEY = "t3-infinity.rightPanelActiveId";

export function loadRightPanelsFromGlobals({
  windowImpl = globalThis.window ?? null,
  storageImpl = globalThis.localStorage ?? null,
} = {}) {
  let globalPanels = [];
  const runtimeCfg = windowImpl?.__T3_INFINITY_CONFIG__;
  if (runtimeCfg && typeof runtimeCfg === "object") {
    globalPanels = extractRightPanelsFromPayload(runtimeCfg);
  }

  let localPanels = [];
  if (storageImpl && typeof storageImpl.getItem === "function") {
    try {
      const raw = storageImpl.getItem(RIGHT_PANELS_STORAGE_KEY);
      if (raw) {
        localPanels = extractRightPanelsFromPayload(JSON.parse(raw));
      }
    } catch {
      localPanels = [];
    }
  }

  return mergeRightPanelLists(globalPanels, localPanels);
}

export function filterRightPanelsByScope(panels, scope) {
  if (!Array.isArray(panels)) return Object.freeze([]);
  const effectiveScope = typeof scope === "string" && ALLOWED_WIDGET_SCOPES.includes(scope)
    ? scope
    : "thread";
  return Object.freeze(
    panels.filter((panel) => {
      if (!panel || typeof panel !== "object") return false;
      if (!Array.isArray(panel.scopes) || panel.scopes.length === 0) return true;
      return panel.scopes.includes(effectiveScope);
    }),
  );
}

export function resolveRightPanelUrl(panel, context = {}) {
  if (!panel || typeof panel.url !== "string") return null;
  const hostOrigin = context.origin ?? globalThis.window?.location?.origin ?? "";
  const expanded = expandWidgetUrlTemplate(panel.url, {
    scope: context.scope,
    project: context.projectKey ?? context.project ?? context.projectName ?? "",
    projectKey: context.projectKey ?? context.project ?? "",
    projectName: context.projectName ?? "",
    threadId: context.threadId ?? "",
    environmentId: context.environmentId ?? "",
    chatKey: context.chatKey ?? "",
    theme: context.theme === "light" ? "light" : "dark",
    origin: hostOrigin,
  });
  if (!expanded) return null;
  const parsedAllowed = parseAllowedWidgetUrl(expanded);
  if (!parsedAllowed) return null;
  const cleanOrigin = typeof hostOrigin === "string" && hostOrigin.trim() && hostOrigin !== "null"
    ? hostOrigin.trim()
    : null;
  if (cleanOrigin) {
    try {
      const urlObj = new URL(parsedAllowed.url);
      if (!urlObj.searchParams.has("parentOrigin")) {
        urlObj.searchParams.set("parentOrigin", cleanOrigin);
        return { url: urlObj.href, origin: parsedAllowed.origin };
      }
    } catch {
      // Keep original parsed URL.
    }
  }
  return parsedAllowed;
}

export function buildRightPanelContextMessage({
  widgetId = null,
  scope = "thread",
  projectKey = null,
  threadId = null,
  theme = "dark",
  cssVars = null,
} = {}) {
  const effectiveProject = projectKey ?? null;
  const payload = {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_context",
    widgetId: widgetId ?? null,
    scope: ALLOWED_WIDGET_SCOPES.includes(scope) ? scope : "thread",
    projectKey: effectiveProject,
    project: effectiveProject,
    threadId: threadId ?? null,
    theme: theme === "light" ? "light" : "dark",
    expanded: true,
  };
  if (cssVars && typeof cssVars === "object" && !Array.isArray(cssVars) && Object.keys(cssVars).length > 0) {
    payload.cssVars = cssVars;
  }
  return payload;
}

function postToPanel(targetWindow, origin, payload) {
  if (!targetWindow || typeof targetWindow.postMessage !== "function" || !origin) return;
  try {
    targetWindow.postMessage(payload, origin);
  } catch {
    // Ignore cross-origin post errors during teardown.
  }
}

export async function handleRightPanelMessage(event, {
  iframe = null,
  expectedOrigin = null,
  widgetId = null,
  chatKey = null,
  getContext = null,
  onReady = null,
  onState = null,
  openThreadHandler = undefined,
  resolveThreadId = null,
  composerBridge = null,
  composerDeliver = deliverComposerMessage,
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
} = {}) {
  if (!event || !event.data || typeof event.data !== "object") return false;
  if (event.data.protocol !== WIDGET_PROTOCOL) return false;
  if (!iframe || !iframe.contentWindow || event.source !== iframe.contentWindow) return false;
  if (!expectedOrigin || event.origin !== expectedOrigin) return false;

  const { type } = event.data;
  const sourceWindow = iframe.contentWindow;
  const targetOrigin = expectedOrigin;

  if (type === "t3:widget_ready") {
    if (typeof onReady === "function") onReady(event.data);
    if (typeof getContext === "function") {
      postToPanel(sourceWindow, targetOrigin, getContext());
    }
    return true;
  }

  if (type === "t3:widget_state") {
    if (typeof onState === "function") onState(event.data);
    return true;
  }

  if (type === "t3:open_thread") {
    const resolver = resolveThreadId ?? getHostThreadIdResolver();
    const response = openThreadHandler === undefined
      ? executeOpenThreadRequest(event.data, undefined, { resolveThreadId: resolver })
      : executeOpenThreadRequest(event.data, openThreadHandler, { resolveThreadId: resolver });
    postToPanel(sourceWindow, targetOrigin, response);
    return true;
  }

  if (
    type === "t3:composer_submit" ||
    type === "t3:send_message" ||
    type === "t3:draft_message"
  ) {
    if (!claimComposerMessageEvent(event)) return true;
    const requestId = normaliseRequestId(event.data.requestId);
    const action = type === "t3:draft_message" ? "draft" : "send";
    let result;
    try {
      result = await composerDeliver({
        action,
        source: sourceWindow,
        data: event.data,
        owningChatKey: chatKey,
        composerBridge: composerBridge ?? getSharedComposerBridge(),
        documentImpl,
        windowImpl,
        openThread: openThreadHandler === undefined ? getHostOpenThreadHandler() : openThreadHandler,
        resolveThreadId: resolveThreadId ?? getHostThreadIdResolver(),
      });
    } catch (err) {
      result = { ok: false, error: err?.message || "Delivery failed" };
    }
    postToPanel(
      sourceWindow,
      targetOrigin,
      buildComposerResultMessage({
        protocol: WIDGET_PROTOCOL,
        requestId,
        result,
      }),
    );
    return true;
  }

  return false;
}

function readStoredBool(key, fallback = false) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // Ignore storage errors.
  }
  return fallback;
}

function writeStoredValue(key, value) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Ignore storage errors.
  }
}

export function RightPanelHost({
  React,
  jsx,
  chatKey = null,
  environmentId = null,
  threadId = null,
  workspacePath = null,
  projectKey = null,
  projectName = null,
  threadTitle = null,
  theme = "dark",
  panels: explicitPanels = null,
} = {}) {
  const [fetchedPanels, setFetchedPanels] = React.useState(() =>
    Array.isArray(explicitPanels)
      ? mergeRightPanelLists(explicitPanels)
      : loadRightPanelsFromGlobals(),
  );
  const [open, setOpen] = React.useState(() => readStoredBool(RIGHT_PANEL_OPEN_STORAGE_KEY, false));
  const [activeId, setActiveId] = React.useState(() => {
    try {
      return globalThis.localStorage?.getItem(RIGHT_PANEL_ACTIVE_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  });
  const iframeRef = React.useRef(null);
  const mountUrlRef = React.useRef(new Map());

  React.useEffect(() => {
    if (Array.isArray(explicitPanels)) {
      setFetchedPanels(mergeRightPanelLists(explicitPanels));
      return;
    }
    let cancelled = false;
    const basePanels = loadRightPanelsFromGlobals();
    if (typeof globalThis.fetch !== "function") return;
    globalThis.fetch(RUNTIME_CONFIG_PATH, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (cancelled || !payload) return;
        const remote = extractRightPanelsFromPayload(payload);
        if (remote.length > 0) {
          setFetchedPanels(mergeRightPanelLists(remote, basePanels));
        }
      })
      .catch(() => {
        // Runtime config fetch is best-effort.
      });
    return () => {
      cancelled = true;
    };
  }, [explicitPanels]);

  const scope = deriveWidgetScope({ threadTitle });
  const effectiveProjectKey = deriveProjectKey(projectKey, workspacePath) ?? projectName ?? null;
  const visiblePanels = filterRightPanelsByScope(fetchedPanels, scope);

  const activePanel = visiblePanels.find((p) => p.id === activeId) ?? visiblePanels[0] ?? null;

  const currentContext = React.useMemo(() => {
    const cssVars = readHostThemeCssVars();
    return buildRightPanelContextMessage({
      widgetId: activePanel?.id ?? null,
      scope,
      projectKey: effectiveProjectKey,
      threadId: threadId ?? null,
      theme: theme === "light" ? "light" : "dark",
      cssVars,
    });
  }, [activePanel?.id, scope, effectiveProjectKey, threadId, theme]);

  const activeOriginRef = React.useRef(null);
  const resolvedPanel = React.useMemo(() => {
    if (!activePanel) return null;
    const parsed = resolveRightPanelUrl(activePanel, {
      scope,
      projectKey: effectiveProjectKey,
      projectName,
      threadId,
      environmentId,
      chatKey,
      theme,
    });
    if (!parsed) return null;
    if (!mountUrlRef.current.has(activePanel.id)) {
      mountUrlRef.current.set(activePanel.id, parsed.url);
    }
    return {
      url: mountUrlRef.current.get(activePanel.id),
      origin: parsed.origin,
    };
  }, [activePanel?.id]);

  activeOriginRef.current = resolvedPanel?.origin ?? null;

  React.useEffect(() => {
    if (!open || !activePanel || !resolvedPanel) return;
    const frame = iframeRef.current;
    if (!frame?.contentWindow) return;
    try {
      frame.contentWindow.postMessage(currentContext, resolvedPanel.origin);
    } catch {
      // Ignore post errors if frame is not ready yet.
    }
  }, [open, activePanel?.id, resolvedPanel?.origin, currentContext]);

  React.useEffect(() => {
    if (!open || !activePanel || !resolvedPanel) return;
    const onMessage = (event) => {
      void handleRightPanelMessage(event, {
        iframe: iframeRef.current,
        expectedOrigin: activeOriginRef.current,
        widgetId: activePanel.id,
        chatKey,
        getContext: () => currentContext,
        resolveThreadId: getHostThreadIdResolver(),
      });
    };
    globalThis.window?.addEventListener("message", onMessage);
    return () => {
      globalThis.window?.removeEventListener("message", onMessage);
    };
  }, [open, activePanel?.id, resolvedPanel?.origin, chatKey, currentContext]);

  if (visiblePanels.length === 0) return null;

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      writeStoredValue(RIGHT_PANEL_OPEN_STORAGE_KEY, String(next));
      return next;
    });
  };

  const selectPanel = (id) => {
    setActiveId(id);
    writeStoredValue(RIGHT_PANEL_ACTIVE_STORAGE_KEY, id);
  };

  if (!open) {
    return jsx("button", {
      type: "button",
      className: "t3-right-panel-toggle",
      "data-t3-right-panel-toggle": "true",
      "aria-label": `Open ${activePanel?.title ?? "panel"}`,
      title: `Open ${activePanel?.title ?? "panel"}`,
      onClick: toggleOpen,
      children: activePanel?.title ?? "Panel",
    });
  }

  return jsx("aside", {
    className: "t3-right-panel-host",
    "data-t3-right-panel-host": "true",
    "data-panel-id": activePanel?.id ?? "",
    children: [
      jsx("div", {
        className: "t3-right-panel-header",
        children: [
          jsx("div", {
            className: "t3-right-panel-tabs",
            role: "tablist",
            children: visiblePanels.map((panel) =>
              jsx("button", {
                key: panel.id,
                type: "button",
                role: "tab",
                "aria-selected": panel.id === activePanel?.id,
                className: "t3-right-panel-tab",
                "data-active": panel.id === activePanel?.id ? "true" : "false",
                onClick: () => selectPanel(panel.id),
                children: panel.title,
              }),
            ),
          }),
          jsx("button", {
            type: "button",
            className: "t3-right-panel-close",
            "aria-label": "Close right panel",
            title: "Close panel",
            onClick: toggleOpen,
            children: "×",
          }),
        ],
      }),
      resolvedPanel
        ? jsx("iframe", {
            key: activePanel.id,
            ref: iframeRef,
            className: "t3-right-panel-frame",
            src: resolvedPanel.url,
            title: activePanel.title,
            "data-t3-composer-embed-origin": resolvedPanel.origin,
            sandbox: "allow-scripts allow-same-origin allow-forms allow-popups",
            onLoad: () => {
              const frame = iframeRef.current;
              if (frame?.contentWindow && activeOriginRef.current) {
                postToPanel(frame.contentWindow, activeOriginRef.current, currentContext);
              }
            },
          })
        : null,
    ],
  });
}
