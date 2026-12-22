import {
  ALLOWED_ICON_MEDIA_TYPES,
  getMomentoStore,
  parseProjectKey,
  validateMutation,
} from "./momento-live.mjs";

export const BRIDGE_PROTOCOL = "momento.bridge.v1";

const ALLOWED_ICON_DATA_URL_PATTERN = new RegExp(
  `^data:(${ALLOWED_ICON_MEDIA_TYPES.map((type) => type.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")});base64,`,
);

/**
 * Build a read-only map of project icons safe for sandboxed OpenUI iframes.
 * Excludes host-origin blob object URLs and exposes self-contained data URLs only.
 */
function sanitiseProjectIconsForBridge(projectIcons) {
  const out = {};
  if (!projectIcons || typeof projectIcons !== "object") return out;
  for (const [key, entry] of Object.entries(projectIcons)) {
    if (!entry || typeof entry !== "object") continue;
    const dataUrl = typeof entry.dataUrl === "string" && ALLOWED_ICON_DATA_URL_PATTERN.test(entry.dataUrl)
      ? entry.dataUrl
      : null;
    if (!dataUrl) continue;
    out[key] = {
      project: key,
      iconUrl: typeof entry.iconUrl === "string" ? entry.iconUrl : null,
      iconEtag: typeof entry.iconEtag === "string" ? entry.iconEtag : null,
      mediaType: typeof entry.mediaType === "string" ? entry.mediaType : null,
      iconDataUrl: dataUrl,
    };
  }
  return out;
}

/**
 * Strip any host-internal or sensitive fields before posting state to a sandboxed frame.
 */
export function sanitiseStateForBridge(state) {
  const projectIcons = sanitiseProjectIconsForBridge(state?.projectIcons);
  const rawSnapshot = state?.snapshot ?? null;
  let snapshot = rawSnapshot;
  if (rawSnapshot && typeof rawSnapshot === "object") {
    const activeProjectKey = rawSnapshot.project ?? state?.project ?? null;
    const activeIcon = activeProjectKey ? projectIcons[activeProjectKey] ?? null : null;
    snapshot = {
      ...rawSnapshot,
      ...(activeIcon ? { iconDataUrl: activeIcon.iconDataUrl } : {}),
      ...(Array.isArray(rawSnapshot.projects)
        ? {
            projects: rawSnapshot.projects.map((entry) => {
              const icon = entry?.key ? projectIcons[entry.key] ?? null : null;
              return icon ? { ...entry, iconDataUrl: icon.iconDataUrl } : entry;
            }),
          }
        : {}),
    };
  }
  return {
    protocol: BRIDGE_PROTOCOL,
    type: "momento:state",
    configured: Boolean(state?.configured),
    connectionState: state?.connectionState ?? "unconfigured",
    project: state?.project ?? null,
    lastEventId: state?.lastEventId ?? null,
    lastError: state?.lastError ?? null,
    snapshot,
    projectIcons,
  };
}

export function sanitiseEventForBridge(frame) {
  return {
    protocol: BRIDGE_PROTOCOL,
    type: "momento:event",
    event: {
      id: frame?.id ?? null,
      event: frame?.event ?? "message",
      data: frame?.data ?? null,
    },
  };
}

function getSandboxTokens(frame) {
  if (!frame) return null;
  if (typeof frame.sandbox?.contains === "function") {
    return {
      has: (token) => Boolean(frame.sandbox.contains(token)),
    };
  }
  const attr = typeof frame.sandbox === "string"
    ? frame.sandbox
    : typeof frame.getAttribute === "function"
      ? frame.getAttribute("sandbox")
      : null;
  if (typeof attr !== "string") return null;
  const tokens = new Set(attr.trim().split(/\s+/).filter(Boolean));
  return {
    has: (token) => tokens.has(token),
  };
}

function hasOpenUiFrameMarker(frame) {
  if (!frame) return false;
  if (typeof frame.getAttribute === "function" && frame.getAttribute("data-t3-openui-frame") === "true") {
    return true;
  }
  return frame.dataset?.t3OpenuiFrame === "true";
}

function isHostSameOrigin(origin, windowImpl) {
  const hostOrigin = windowImpl?.location?.origin;
  return typeof hostOrigin === "string" && hostOrigin.length > 0 && hostOrigin !== "null" && origin === hostOrigin;
}

export function isHostIframeWindow(
  source,
  documentImpl = globalThis.document ?? null,
  event = null,
  windowImpl = globalThis.window ?? null,
) {
  if (!source || !documentImpl?.querySelectorAll) return false;
  const frames = documentImpl.querySelectorAll("iframe");
  for (const frame of frames) {
    if (frame.contentWindow !== source) continue;
    const sandbox = getSandboxTokens(frame);
    const isOpaqueSandboxed = Boolean(
      sandbox && sandbox.has("allow-scripts") && !sandbox.has("allow-same-origin"),
    );
    const hasMarker = hasOpenUiFrameMarker(frame);
    if (!isOpaqueSandboxed && !hasMarker) return false;

    if (event) {
      const origin = event.origin;
      if (isOpaqueSandboxed) {
        return origin === "null";
      }
      if (sandbox?.has("allow-same-origin")) {
        return isHostSameOrigin(origin, windowImpl);
      }
      return isHostSameOrigin(origin, windowImpl);
    }
    return true;
  }
  return false;
}

function targetOriginFor(origin) {
  if (!origin || origin === "null") return "*";
  return origin;
}

export function createMomentoBridge({
  store = getMomentoStore(),
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  isTrustedFrame = (source, event) => isHostIframeWindow(source, documentImpl, event, windowImpl),
} = {}) {
  const subscribers = new Map();
  let unsubStore = null;
  let unsubEvents = null;
  let started = false;

  function pruneClosed() {
    for (const [source] of subscribers) {
      if (source?.closed) subscribers.delete(source);
    }
  }

  function safePost(source, origin, message) {
    if (!source || source.closed || typeof source.postMessage !== "function") {
      subscribers.delete(source);
      return false;
    }
    try {
      source.postMessage(message, targetOriginFor(origin));
      return true;
    } catch {
      subscribers.delete(source);
      return false;
    }
  }

  function matchesProject(subscriber, stateProject) {
    if (!subscriber.project) return true;
    return subscriber.project === stateProject;
  }

  function broadcastState() {
    pruneClosed();
    const state = store.getSnapshot();
    const payload = sanitiseStateForBridge(state);
    for (const [source, sub] of subscribers) {
      if (matchesProject(sub, state.project)) {
        safePost(source, sub.origin, payload);
      }
    }
  }

  function broadcastEvent(frame) {
    pruneClosed();
    const state = store.getSnapshot();
    const payload = sanitiseEventForBridge(frame);
    for (const [source, sub] of subscribers) {
      if (matchesProject(sub, state.project)) {
        safePost(source, sub.origin, payload);
      }
    }
  }

  async function handleAction(source, origin, data) {
    const requestId = typeof data.requestId === "string" && data.requestId.trim()
      ? data.requestId.trim()
      : null;
    if (!requestId) {
      safePost(source, origin, {
        protocol: BRIDGE_PROTOCOL,
        type: "momento:action_result",
        requestId: null,
        ok: false,
        error: "action requires a non-empty requestId",
      });
      return;
    }

    const validation = validateMutation(data.action, data.payload);
    if (!validation.ok) {
      safePost(source, origin, {
        protocol: BRIDGE_PROTOCOL,
        type: "momento:action_result",
        requestId,
        ok: false,
        error: validation.error,
      });
      return;
    }

    const outcome = await store.mutate(data.action, data.payload);
    safePost(source, origin, {
      protocol: BRIDGE_PROTOCOL,
      type: "momento:action_result",
      requestId,
      ok: Boolean(outcome?.ok),
      ...(outcome?.ok ? { result: outcome.result } : { error: outcome?.error ?? "Mutation failed" }),
    });
  }

  function isAllowedOrigin(event) {
    const origin = event?.origin;
    if (origin === "null") return true;
    return isHostSameOrigin(origin, windowImpl);
  }

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object" || data.protocol !== BRIDGE_PROTOCOL) return;
    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isAllowedOrigin(event)) return;
    if (!isTrustedFrame(source, event)) return;

    const origin = event.origin;

    if (data.type === "subscribe") {
      const requestedProject = data.project ? parseProjectKey(data.project)?.key ?? null : null;
      subscribers.set(source, { origin, project: requestedProject });
      const state = store.getSnapshot();
      if (matchesProject({ project: requestedProject }, state.project)) {
        safePost(source, origin, sanitiseStateForBridge(state));
      }
      return;
    }

    if (data.type === "unsubscribe") {
      subscribers.delete(source);
      return;
    }

    if (data.type === "action") {
      void handleAction(source, origin, data);
    }
  }

  function start() {
    if (started) return;
    started = true;
    windowImpl?.addEventListener?.("message", onMessage);
    unsubStore = store.subscribe(broadcastState);
    unsubEvents = store.subscribeEvents(broadcastEvent);
  }

  function stop() {
    if (!started) return;
    started = false;
    windowImpl?.removeEventListener?.("message", onMessage);
    unsubStore?.();
    unsubEvents?.();
    unsubStore = null;
    unsubEvents = null;
    subscribers.clear();
  }

  return {
    start,
    stop,
    onMessage,
    subscriberCount: () => {
      pruneClosed();
      return subscribers.size;
    },
  };
}

let activeBridge = null;
export function installMomentoBridge(store = getMomentoStore()) {
  if (!activeBridge) {
    activeBridge = createMomentoBridge({ store });
  }
  activeBridge.start();
  return () => {
    activeBridge?.stop();
  };
}
