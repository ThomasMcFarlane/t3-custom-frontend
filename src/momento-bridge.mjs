import { getMomentoStore, parseProjectKey, validateMutation } from "./momento-live.mjs";

export const BRIDGE_PROTOCOL = "momento.bridge.v1";

/**
 * Strip any host-internal or sensitive fields before posting state to a sandboxed frame.
 */
export function sanitiseStateForBridge(state) {
  return {
    protocol: BRIDGE_PROTOCOL,
    type: "momento:state",
    configured: Boolean(state?.configured),
    connectionState: state?.connectionState ?? "unconfigured",
    project: state?.project ?? null,
    lastEventId: state?.lastEventId ?? null,
    lastError: state?.lastError ?? null,
    snapshot: state?.snapshot ?? null,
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

export function isHostIframeWindow(source, documentImpl = globalThis.document ?? null) {
  if (!source || !documentImpl?.querySelectorAll) return false;
  const frames = documentImpl.querySelectorAll("iframe");
  for (const frame of frames) {
    if (frame.contentWindow === source) return true;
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
  isTrustedFrame = (source) => isHostIframeWindow(source, documentImpl),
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

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object" || data.protocol !== BRIDGE_PROTOCOL) return;
    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isTrustedFrame(source, event)) return;

    const origin = typeof event.origin === "string" ? event.origin : "null";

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
