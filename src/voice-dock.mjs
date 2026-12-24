/**
 * Unified bottom-pill voice dock state and t3.widget.v1 voice dictation routing.
 *
 * Coordinates:
 * 1. Docking T3's active voice input prompt (waveform / status / error / post-processing)
 *    into the right side of the shared bottom pill container (`ComposerWidgetSlot`).
 * 2. Tracking the active iframe voice target (`t3:voice_target`), handling mic
 *    triggers (`t3:voice_request`), routing transcribed text (`t3:voice_transcript`)
 *    back to the verified iframe (exact origin, never "*"), and cleanly returning
 *    dictation to the main T3 composer on blur, composer focus, thread switch, or unmount.
 */

import { WIDGET_PROTOCOL } from "./t3-composer-bridge.mjs";

export const ALLOWED_VOICE_REQUEST_ACTIONS = Object.freeze(["toggle", "start", "stop"]);
export const VOICE_DOCK_PHASES = new Set([
  "recording",
  "transcribing",
  "post-processing",
  "error",
]);

const MAX_VOICE_ID_LENGTH = 256;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

function normaliseNonEmptyString(value, maxLen = MAX_VOICE_ID_LENGTH) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen || CONTROL_CHAR_PATTERN.test(trimmed)) return null;
  return trimmed;
}

function normaliseOptionalLabel(value, maxLen = MAX_VOICE_ID_LENGTH) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed)) return null;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function isSafeOrigin(origin) {
  if (typeof origin !== "string") return false;
  const trimmed = origin.trim();
  if (!trimmed || trimmed === "*" || trimmed === "null") return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === trimmed;
  } catch {
    return false;
  }
}

export function isVoiceDockPhase(phase, hasDownload = false) {
  if (typeof phase === "string" && VOICE_DOCK_PHASES.has(phase)) return true;
  return phase === "idle" && Boolean(hasDownload);
}

export function parseVoiceTargetMessage(data) {
  if (!data || typeof data !== "object") return null;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:voice_target") return null;
  if (typeof data.active !== "boolean") return null;
  const targetId = normaliseNonEmptyString(data.targetId);
  if (!targetId) return null;
  const label = normaliseOptionalLabel(data.label);
  return {
    active: data.active,
    targetId,
    label,
  };
}

export function parseVoiceRequestMessage(data) {
  if (!data || typeof data !== "object") return null;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:voice_request") return null;
  const action = typeof data.action === "string" ? data.action.trim() : "";
  if (!ALLOWED_VOICE_REQUEST_ACTIONS.includes(action)) return null;
  const targetId = normaliseNonEmptyString(data.targetId);
  if (!targetId) return null;
  const label = normaliseOptionalLabel(data.label);
  return {
    action,
    targetId,
    label,
  };
}

export function buildVoiceTranscriptMessage({
  targetId,
  text,
  mode = "insert",
  final = true,
} = {}) {
  const cleanTargetId = normaliseNonEmptyString(targetId);
  if (!cleanTargetId || typeof text !== "string") return null;
  return {
    protocol: WIDGET_PROTOCOL,
    type: "t3:voice_transcript",
    targetId: cleanTargetId,
    text,
    mode: mode === "insert" ? "insert" : "insert",
    final: Boolean(final),
  };
}

export function isMainComposerEditableElement(element) {
  if (!element || typeof element !== "object") return false;
  // Never treat elements inside our widget slot or warm embed overlay as the main composer.
  if (
    typeof element.closest === "function" &&
    (element.closest(".t3-composer-widget-slot") || element.closest(".t3-warm-embed-item"))
  ) {
    return false;
  }
  const insideComposer = typeof element.closest === "function"
    ? Boolean(
      element.closest('[data-chat-composer-form="true"]')
      || element.closest('[data-chat-composer-stack="true"]'),
    )
    : false;
  if (!insideComposer) return false;

  const tagName = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  if (tagName === "TEXTAREA") return true;
  if (tagName === "INPUT") {
    const type = typeof element.type === "string" ? element.type.toLowerCase() : "text";
    return type === "text" || type === "search" || type === "url" || type === "email" || type === "";
  }
  if (element.isContentEditable === true) return true;
  if (typeof element.getAttribute === "function") {
    const ce = element.getAttribute("contenteditable");
    if (ce === "" || ce === "true" || ce === "plaintext-only") return true;
  }
  if (typeof element.closest === "function" && element.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
    return true;
  }
  return false;
}

export function createVoiceDockStore({
  documentImpl = globalThis.document ?? null,
} = {}) {
  const dockHostByChat = new Map();
  const activeDockByChat = new Map();
  const controllerByChat = new Map();
  let lastActiveControllerChatKey = null;
  let activeTarget = null;
  const listeners = new Set();
  let version = 0;
  let focusGuardAttached = false;

  function notify() {
    version += 1;
    for (const listener of listeners) listener();
  }

  function onDocumentFocusIn(event) {
    if (!activeTarget) return;
    if (isMainComposerEditableElement(event?.target)) {
      clearActiveVoiceTarget("composer-focus");
    }
  }

  function syncFocusGuard() {
    const doc = documentImpl;
    if (!doc || typeof doc.addEventListener !== "function" || typeof doc.removeEventListener !== "function") {
      return;
    }
    if (activeTarget && !focusGuardAttached) {
      doc.addEventListener("focusin", onDocumentFocusIn, true);
      focusGuardAttached = true;
    } else if (!activeTarget && focusGuardAttached) {
      doc.removeEventListener("focusin", onDocumentFocusIn, true);
      focusGuardAttached = false;
    }
  }

  function registerDockHost(chatKey, element) {
    if (typeof chatKey !== "string" || !chatKey) return;
    const prev = dockHostByChat.get(chatKey) ?? null;
    if (element) {
      if (prev === element) return;
      dockHostByChat.set(chatKey, element);
      notify();
    } else if (prev !== null) {
      dockHostByChat.delete(chatKey);
      notify();
    }
  }

  function getDockHost(chatKey) {
    if (typeof chatKey !== "string" || !chatKey) return null;
    return dockHostByChat.get(chatKey) ?? null;
  }

  function setVoiceDockActive(chatKey, active) {
    if (typeof chatKey !== "string" || !chatKey) return;
    const next = Boolean(active);
    const prev = Boolean(activeDockByChat.get(chatKey));
    if (prev === next) return;
    if (next) {
      activeDockByChat.set(chatKey, true);
    } else {
      activeDockByChat.delete(chatKey);
    }
    notify();
  }

  function isVoiceDockActive(chatKey) {
    if (typeof chatKey !== "string" || !chatKey) return false;
    return Boolean(activeDockByChat.get(chatKey));
  }

  function registerVoiceController(chatKey, controller) {
    if (typeof chatKey !== "string" || !chatKey || !controller || typeof controller !== "object") {
      return () => {};
    }
    controllerByChat.set(chatKey, controller);
    lastActiveControllerChatKey = chatKey;
    return () => {
      if (controllerByChat.get(chatKey) === controller) {
        controllerByChat.delete(chatKey);
      }
      if (lastActiveControllerChatKey === chatKey) {
        const remaining = [...controllerByChat.keys()];
        lastActiveControllerChatKey = remaining.length > 0 ? remaining[remaining.length - 1] : null;
      }
    };
  }

  function resolveVoiceController(preferredChatKey = null) {
    if (typeof preferredChatKey === "string" && preferredChatKey && controllerByChat.has(preferredChatKey)) {
      return controllerByChat.get(preferredChatKey);
    }
    // Check active split pane in DOM if available.
    const activeSplitKey = documentImpl?.querySelector?.("[data-t3-split-active]")?.dataset?.t3SplitActive ?? null;
    if (activeSplitKey && controllerByChat.has(activeSplitKey)) {
      return controllerByChat.get(activeSplitKey);
    }
    if (lastActiveControllerChatKey && controllerByChat.has(lastActiveControllerChatKey)) {
      return controllerByChat.get(lastActiveControllerChatKey);
    }
    for (const controller of controllerByChat.values()) {
      return controller;
    }
    return null;
  }

  function setActiveVoiceTarget({
    iframeWindow,
    origin,
    targetId,
    label = null,
    chatKey = null,
    panelId = null,
    widgetId = null,
    surface = "composer-embed",
  } = {}) {
    if (!iframeWindow || iframeWindow.closed || typeof iframeWindow.postMessage !== "function") {
      return false;
    }
    if (!isSafeOrigin(origin)) return false;
    const cleanTargetId = normaliseNonEmptyString(targetId);
    if (!cleanTargetId) return false;
    const cleanLabel = normaliseOptionalLabel(label);
    const sameTarget = activeTarget
      && activeTarget.iframeWindow === iframeWindow
      && activeTarget.origin === origin
      && activeTarget.targetId === cleanTargetId;
    const effectiveLabel = cleanLabel ?? (sameTarget ? activeTarget.label : null);

    if (
      sameTarget
      && activeTarget.label === effectiveLabel
      && activeTarget.chatKey === (chatKey ?? null)
      && activeTarget.panelId === (panelId ?? null)
      && activeTarget.widgetId === (widgetId ?? null)
      && activeTarget.surface === surface
    ) {
      return true;
    }

    activeTarget = Object.freeze({
      iframeWindow,
      origin,
      targetId: cleanTargetId,
      label: effectiveLabel,
      chatKey: typeof chatKey === "string" && chatKey ? chatKey : null,
      panelId: typeof panelId === "string" && panelId ? panelId : null,
      widgetId: typeof widgetId === "string" && widgetId ? widgetId : null,
      surface: surface === "right-panel" ? "right-panel" : "composer-embed",
    });
    syncFocusGuard();
    notify();
    return true;
  }

  function clearActiveVoiceTarget(_reason = "manual") {
    if (!activeTarget) return false;
    activeTarget = null;
    syncFocusGuard();
    notify();
    return true;
  }

  function clearTargetForIframe(iframeWindow, { targetId = null, reason = "blur" } = {}) {
    if (!activeTarget || !iframeWindow) return false;
    if (activeTarget.iframeWindow !== iframeWindow) return false;
    if (targetId && activeTarget.targetId !== targetId) return false;
    return clearActiveVoiceTarget(reason);
  }

  function clearBottomPillTargetForThreadSwitch(nextChatKey, iframeWindow = null) {
    if (!activeTarget || activeTarget.surface !== "composer-embed") return false;
    if (iframeWindow && activeTarget.iframeWindow !== iframeWindow) return false;
    if (activeTarget.chatKey && nextChatKey && activeTarget.chatKey === nextChatKey) return false;
    return clearActiveVoiceTarget("thread-switch");
  }

  function getActiveVoiceTarget() {
    if (activeTarget && activeTarget.iframeWindow?.closed) {
      clearActiveVoiceTarget("closed");
      return null;
    }
    return activeTarget;
  }

  function handleVoiceTargetMessage(data, {
    iframeWindow,
    origin,
    chatKey = null,
    panelId = null,
    widgetId = null,
    surface = "composer-embed",
  } = {}) {
    const parsed = parseVoiceTargetMessage(data);
    if (!parsed) return false;
    if (!parsed.active) {
      clearTargetForIframe(iframeWindow, { targetId: parsed.targetId, reason: "iframe-blur" });
      return true;
    }
    return setActiveVoiceTarget({
      iframeWindow,
      origin,
      targetId: parsed.targetId,
      label: parsed.label,
      chatKey,
      panelId,
      widgetId,
      surface,
    });
  }

  function handleVoiceRequestMessage(data, {
    iframeWindow,
    origin,
    chatKey = null,
    panelId = null,
    widgetId = null,
    surface = "composer-embed",
  } = {}) {
    const parsed = parseVoiceRequestMessage(data);
    if (!parsed) return { handled: false, ok: false };

    const targetOk = setActiveVoiceTarget({
      iframeWindow,
      origin,
      targetId: parsed.targetId,
      label: parsed.label,
      chatKey,
      panelId,
      widgetId,
      surface,
    });
    if (!targetOk) return { handled: true, ok: false, error: "Invalid voice target" };

    const controller = resolveVoiceController(chatKey);
    if (!controller) return { handled: true, ok: false, error: "Voice controller unavailable" };

    const phase = typeof controller.getPhase === "function" ? controller.getPhase() : "idle";
    try {
      if (parsed.action === "start") {
        if (phase === "idle" || phase === "error") {
          void controller.start?.();
        }
      } else if (parsed.action === "stop") {
        if (phase === "recording") {
          void controller.stop?.();
        } else if (phase === "preparing") {
          controller.cancel?.();
        }
      } else if (parsed.action === "toggle") {
        if (phase === "recording") {
          void controller.stop?.();
        } else if (phase === "preparing") {
          controller.cancel?.();
        } else if (phase === "idle" || phase === "error") {
          void controller.start?.();
        }
      }
      return { handled: true, ok: true, action: parsed.action, targetId: parsed.targetId };
    } catch (err) {
      return { handled: true, ok: false, error: err?.message || "Voice request failed" };
    }
  }

  function routeTranscript(text, { final = true } = {}) {
    const target = getActiveVoiceTarget();
    if (!target) return false;
    if (typeof text !== "string") return false;
    const trimmed = final ? text.trim() : text;
    if (!trimmed) return false;

    const payload = buildVoiceTranscriptMessage({
      targetId: target.targetId,
      text: trimmed,
      mode: "insert",
      final: Boolean(final),
    });
    if (!payload) return false;

    try {
      target.iframeWindow.postMessage(payload, target.origin);
      return true;
    } catch {
      clearActiveVoiceTarget("post-error");
      return false;
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getVersion() {
    return version;
  }

  function reset() {
    dockHostByChat.clear();
    activeDockByChat.clear();
    controllerByChat.clear();
    lastActiveControllerChatKey = null;
    clearActiveVoiceTarget("reset");
    notify();
  }

  return {
    registerDockHost,
    getDockHost,
    setVoiceDockActive,
    isVoiceDockActive,
    registerVoiceController,
    resolveVoiceController,
    setActiveVoiceTarget,
    clearActiveVoiceTarget,
    clearTargetForIframe,
    clearBottomPillTargetForThreadSwitch,
    getActiveVoiceTarget,
    handleVoiceTargetMessage,
    handleVoiceRequestMessage,
    routeTranscript,
    subscribe,
    getVersion,
    reset,
  };
}

let sharedVoiceDockStore = null;
export function getVoiceDockStore() {
  if (!sharedVoiceDockStore) {
    sharedVoiceDockStore = createVoiceDockStore();
  }
  return sharedVoiceDockStore;
}

export function routeActiveVoiceTranscript(text, options = {}) {
  return getVoiceDockStore().routeTranscript(text, options);
}
