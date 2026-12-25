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
export const ALLOWED_VOICE_ACTIONS = Object.freeze([
  "stop",
  "cancel",
  "start",
  "retry",
  "skip_post_processing",
  "cancel_download",
]);
export const VOICE_DOCK_PHASES = new Set([
  "recording",
  "transcribing",
  "post-processing",
  "error",
]);
export const VALID_HOST_VOICE_PHASES = new Set([
  "idle",
  "preparing",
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

export function isInlineVoiceReadyMessage(data) {
  if (!data || typeof data !== "object") return false;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:widget_ready") return false;
  return data.capabilities?.inlineVoice === true || data.supportsInlineVoice === true;
}

export function parseVoiceActionMessage(data) {
  if (!data || typeof data !== "object") return null;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:voice_action") return null;
  const action = typeof data.action === "string" ? data.action.trim() : "";
  if (!ALLOWED_VOICE_ACTIONS.includes(action)) return null;
  const chatKey = typeof data.chatKey === "string" && data.chatKey.trim()
    ? normaliseNonEmptyString(data.chatKey, 512)
    : null;
  if (data.chatKey !== undefined && data.chatKey !== null && !chatKey) return null;
  return { action, chatKey };
}

export function extractVoiceStreamText(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return null;
  const committed = typeof value.committed === "string" ? value.committed : "";
  const tentative = typeof value.tentative === "string" ? value.tentative : "";
  if (!committed && !tentative) return null;
  return `${committed}${tentative}`;
}

function normaliseOptionalText(value, maxLen = 2000, { keepEnd = false } = {}) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLen) return cleaned;
  return keepEnd ? `…${cleaned.slice(-(maxLen - 1))}` : `${cleaned.slice(0, maxLen - 1)}…`;
}

export function serialiseHostVoiceStatus({
  chatKey = null,
  active = false,
  state = null,
  phase: explicitPhase = null,
  transcript: explicitTranscript = null,
  level: explicitLevel = null,
  elapsedMs: explicitElapsedMs = null,
  recordingStartedAt: explicitRecordingStartedAt = null,
  error: explicitError = null,
  errorCode: explicitErrorCode = null,
  errorAction: explicitErrorAction = null,
  download = null,
  available = false,
  now = () => Date.now(),
} = {}) {
  const rawPhase = typeof explicitPhase === "string" && explicitPhase.trim()
    ? explicitPhase.trim()
    : (typeof state?.phase === "string" && state.phase.trim() ? state.phase.trim() : "idle");
  const phase = VALID_HOST_VOICE_PHASES.has(rawPhase) ? rawPhase : "idle";

  const rawTranscript = explicitTranscript
    ?? state?.transcript
    ?? state?.partialTranscript
    ?? state?.interimTranscript
    ?? state?.liveTranscript
    ?? state?.preview
    ?? state?.draftText
    ?? state?.text
    ?? null;
  const transcript = normaliseOptionalText(extractVoiceStreamText(rawTranscript), 2000, { keepEnd: true });

  const rawLevel = explicitLevel ?? state?.level ?? state?.audioLevel ?? state?.volume ?? null;
  const numLevel = typeof rawLevel === "number" && Number.isFinite(rawLevel)
    ? Math.max(0, Math.min(1, Math.round(rawLevel * 1000) / 1000))
    : null;

  const rawStartedAt = explicitRecordingStartedAt ?? state?.recordingStartedAt ?? null;
  const recordingStartedAt = typeof rawStartedAt === "number" && Number.isFinite(rawStartedAt) && rawStartedAt > 0
    ? Math.round(rawStartedAt)
    : null;

  const rawElapsed = explicitElapsedMs ?? state?.elapsedMs ?? state?.durationMs ?? null;
  const elapsedMs = typeof rawElapsed === "number" && Number.isFinite(rawElapsed) && rawElapsed >= 0
    ? Math.round(rawElapsed)
    : (recordingStartedAt !== null ? Math.max(0, Math.round(now() - recordingStartedAt)) : null);

  const rawError = explicitError
    ?? state?.error
    ?? (phase === "error" ? state?.message : null)
    ?? null;
  const error = normaliseOptionalText(rawError, 512);

  const rawErrorCode = explicitErrorCode ?? state?.errorCode ?? null;
  const errorCode = normaliseOptionalLabel(rawErrorCode, 64);

  const rawErrorAction = explicitErrorAction ?? state?.errorAction ?? null;
  const errorAction = normaliseOptionalLabel(rawErrorAction, 64);

  let normalisedDownload = null;
  if (download && typeof download === "object") {
    let progress = null;
    if (typeof download.progress === "number" && Number.isFinite(download.progress)) {
      progress = Math.max(0, Math.min(1, Math.round(download.progress * 1000) / 1000));
    } else if (typeof download.percent === "number" && Number.isFinite(download.percent)) {
      progress = Math.max(0, Math.min(1, Math.round((download.percent / 100) * 1000) / 1000));
    } else if (
      typeof download.downloaded === "number"
      && typeof download.total === "number"
      && Number.isFinite(download.downloaded)
      && Number.isFinite(download.total)
      && download.total > 0
    ) {
      progress = Math.max(0, Math.min(1, Math.round((download.downloaded / download.total) * 1000) / 1000));
    }
    const label = normaliseOptionalText(
      download.label ?? download.message ?? download.status ?? null,
      256,
    );
    normalisedDownload = Object.freeze({ progress, label });
  }

  const isActive = Boolean(active) && (isVoiceDockPhase(phase, Boolean(normalisedDownload)) || phase === "preparing");

  return Object.freeze({
    chatKey: typeof chatKey === "string" && chatKey.trim() ? chatKey.trim() : null,
    active: isActive,
    phase,
    transcript,
    level: numLevel,
    elapsedMs,
    recordingStartedAt,
    error,
    errorCode,
    errorAction,
    download: normalisedDownload,
    actions: Object.freeze({
      stop: phase === "recording",
      cancel: phase === "recording"
        || phase === "preparing"
        || phase === "transcribing"
        || phase === "post-processing"
        || phase === "error",
      retry: phase === "error" && Boolean(available) && errorAction !== "settings",
      skipPostProcessing: phase === "post-processing",
      cancelDownload: Boolean(normalisedDownload),
    }),
  });
}

export function buildHostVoiceStatusMessage(status = {}) {
  const isPreSerialised = Boolean(
    status
    && typeof status === "object"
    && status.actions
    && typeof status.actions === "object"
    && typeof status.phase === "string"
    && VALID_HOST_VOICE_PHASES.has(status.phase),
  );
  const serialised = isPreSerialised ? status : serialiseHostVoiceStatus(status);
  return {
    protocol: WIDGET_PROTOCOL,
    type: "t3:host_voice_status",
    chatKey: serialised.chatKey ?? null,
    active: Boolean(serialised.active),
    phase: serialised.phase,
    transcript: serialised.transcript ?? null,
    level: serialised.level ?? null,
    elapsedMs: serialised.elapsedMs ?? null,
    recordingStartedAt: serialised.recordingStartedAt ?? null,
    error: serialised.error ?? null,
    errorCode: serialised.errorCode ?? null,
    errorAction: serialised.errorAction ?? null,
    download: serialised.download ?? null,
    actions: serialised.actions,
  };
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
    mode: "insert",
    final: Boolean(final),
  };
}

export function buildVoiceStateMessage({
  targetId,
  phase = "idle",
  reason = null,
  errorCode = null,
  error = null,
} = {}) {
  const cleanTargetId = normaliseNonEmptyString(targetId);
  if (!cleanTargetId) return null;
  const payload = {
    protocol: WIDGET_PROTOCOL,
    type: "t3:voice_state",
    targetId: cleanTargetId,
    phase: typeof phase === "string" && phase ? phase : "idle",
  };
  if (typeof reason === "string" && reason) payload.reason = reason;
  if (typeof errorCode === "string" && errorCode) payload.errorCode = errorCode;
  if (typeof error === "string" && error) payload.error = error;
  return payload;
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
  blurGraceMs = 450,
  now = () => Date.now(),
} = {}) {
  const dockHostByChat = new Map();
  const activeDockByChat = new Map();
  const voiceStatusByChat = new Map();
  const voiceActivityByChat = new Map();
  const inlineVoiceFrames = new Map();
  const controllerByChat = new Map();
  const chatKeyByOwner = new Map();
  const sessionTargetByChat = new Map();
  const sessionPhaseByChat = new Map();
  const pendingRequestTargetByChat = new Map();
  let activeTarget = null;
  let recentlyBlurredTarget = null;
  const listeners = new Set();
  const voiceStatusListeners = new Set();
  let version = 0;
  let focusGuardAttached = false;

  const effectiveBlurGraceMs = Number.isFinite(blurGraceMs) && blurGraceMs >= 0 ? blurGraceMs : 450;

  function resolveChatKey(key) {
    if (typeof key !== "string" || !key) return null;
    return chatKeyByOwner.get(key) ?? key;
  }

  function clearRecentlyBlurred(predicate = null) {
    if (!recentlyBlurredTarget) return false;
    if (predicate && !predicate(recentlyBlurredTarget.target)) return false;
    recentlyBlurredTarget = null;
    syncFocusGuard();
    return true;
  }

  function getGraceBlurredTarget(resolvedChatKey) {
    if (!recentlyBlurredTarget) return null;
    const { target, blurredAt } = recentlyBlurredTarget;
    if (!target || target.iframeWindow?.closed || now() - blurredAt > effectiveBlurGraceMs) {
      recentlyBlurredTarget = null;
      syncFocusGuard();
      return null;
    }
    if (resolvedChatKey && target.chatKey !== resolvedChatKey) {
      return null;
    }
    return target;
  }

  function getPendingRequestTarget(resolvedChatKey) {
    if (!resolvedChatKey) return null;
    const entry = pendingRequestTargetByChat.get(resolvedChatKey);
    if (!entry) return null;
    if (!entry.target || entry.target.iframeWindow?.closed || now() - entry.requestedAt > Math.max(effectiveBlurGraceMs, 1500)) {
      pendingRequestTargetByChat.delete(resolvedChatKey);
      syncFocusGuard();
      return null;
    }
    return entry.target;
  }

  function notify() {
    version += 1;
    for (const listener of listeners) listener();
  }

  function notifyVoiceStatus() {
    for (const listener of voiceStatusListeners) listener();
  }

  function onDocumentFocusIn(event) {
    if (!activeTarget && !recentlyBlurredTarget && pendingRequestTargetByChat.size === 0) return;
    if (isMainComposerEditableElement(event?.target)) {
      clearRecentlyBlurred();
      if (pendingRequestTargetByChat.size > 0) {
        pendingRequestTargetByChat.clear();
      }
      clearActiveVoiceTarget("composer-focus");
      syncFocusGuard();
    }
  }

  function syncFocusGuard() {
    const doc = documentImpl;
    if (!doc || typeof doc.addEventListener !== "function" || typeof doc.removeEventListener !== "function") {
      return;
    }
    const shouldAttach = Boolean(activeTarget || recentlyBlurredTarget || pendingRequestTargetByChat.size > 0);
    if (shouldAttach && !focusGuardAttached) {
      doc.addEventListener("focusin", onDocumentFocusIn, true);
      focusGuardAttached = true;
    } else if (!shouldAttach && focusGuardAttached) {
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

  function unregisterDockHost(chatKey, element) {
    if (typeof chatKey !== "string" || !chatKey || !element) return;
    if (dockHostByChat.get(chatKey) === element) {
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
    const ownerKey = typeof controller.ownerKey === "string" && controller.ownerKey ? controller.ownerKey : null;
    controllerByChat.set(chatKey, controller);
    if (ownerKey) {
      chatKeyByOwner.set(ownerKey, chatKey);
    }
    return () => {
      if (controllerByChat.get(chatKey) === controller) {
        controllerByChat.delete(chatKey);
      }
      if (ownerKey && chatKeyByOwner.get(ownerKey) === chatKey) {
        chatKeyByOwner.delete(ownerKey);
      }
    };
  }

  function resolveVoiceController(preferredChatKey = null) {
    const resolved = resolveChatKey(preferredChatKey);
    if (!resolved) return null;
    return controllerByChat.get(resolved) ?? null;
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
    recentlyBlurredTarget = null;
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

  function postVoiceStateToTarget(target, {
    phase = "idle",
    reason = null,
    errorCode = null,
    error = null,
  } = {}) {
    if (!target || !target.iframeWindow || target.iframeWindow.closed) return false;
    const payload = buildVoiceStateMessage({
      targetId: target.targetId,
      phase,
      reason,
      errorCode,
      error,
    });
    if (!payload) return false;
    try {
      target.iframeWindow.postMessage(payload, target.origin);
      return true;
    } catch {
      return false;
    }
  }

  function clearTargetForIframe(iframeWindow, { targetId = null, reason = "blur" } = {}) {
    if (!iframeWindow) return false;
    const isBlur = reason === "iframe-blur" || reason === "blur";
    let cleared = false;
    if (!isBlur) {
      for (const [sessionChatKey, bound] of sessionTargetByChat.entries()) {
        if (
          bound
          && bound.iframeWindow === iframeWindow
          && (!targetId || bound.targetId === targetId)
        ) {
          sessionTargetByChat.set(sessionChatKey, null);
          sessionPhaseByChat.delete(sessionChatKey);
          cleared = true;
        }
      }
      for (const [pendingChatKey, pending] of pendingRequestTargetByChat.entries()) {
        if (
          pending?.target
          && pending.target.iframeWindow === iframeWindow
          && (!targetId || pending.target.targetId === targetId)
        ) {
          pendingRequestTargetByChat.delete(pendingChatKey);
          cleared = true;
        }
      }
      if (clearRecentlyBlurred((target) => (
        target.iframeWindow === iframeWindow && (!targetId || target.targetId === targetId)
      ))) {
        cleared = true;
      }
    }
    if (
      activeTarget
      && activeTarget.iframeWindow === iframeWindow
      && (!targetId || activeTarget.targetId === targetId)
    ) {
      if (isBlur && effectiveBlurGraceMs > 0 && !activeTarget.iframeWindow?.closed) {
        recentlyBlurredTarget = { target: activeTarget, blurredAt: now() };
      }
      return clearActiveVoiceTarget(reason) || cleared;
    }
    return cleared;
  }

  function clearBottomPillTargetForThreadSwitch(nextChatKey, iframeWindow = null) {
    let cleared = false;
    for (const [sessionChatKey, bound] of sessionTargetByChat.entries()) {
      if (!bound || bound.surface !== "composer-embed") continue;
      if (iframeWindow && bound.iframeWindow !== iframeWindow) continue;
      if (bound.chatKey && nextChatKey && bound.chatKey === nextChatKey) continue;
      postVoiceStateToTarget(bound, {
        phase: "idle",
        reason: "thread-switch",
      });
      sessionTargetByChat.set(sessionChatKey, null);
      sessionPhaseByChat.delete(sessionChatKey);
      cleared = true;
    }
    for (const [pendingChatKey, pending] of pendingRequestTargetByChat.entries()) {
      const bound = pending?.target;
      if (!bound || bound.surface !== "composer-embed") continue;
      if (iframeWindow && bound.iframeWindow !== iframeWindow) continue;
      if (bound.chatKey && nextChatKey && bound.chatKey === nextChatKey) continue;
      pendingRequestTargetByChat.delete(pendingChatKey);
      cleared = true;
    }
    if (clearRecentlyBlurred((target) => (
      target.surface === "composer-embed"
      && (!iframeWindow || target.iframeWindow === iframeWindow)
      && !(target.chatKey && nextChatKey && target.chatKey === nextChatKey)
    ))) {
      cleared = true;
    }
    if (
      activeTarget
      && activeTarget.surface === "composer-embed"
      && (!iframeWindow || activeTarget.iframeWindow === iframeWindow)
      && !(activeTarget.chatKey && nextChatKey && activeTarget.chatKey === nextChatKey)
    ) {
      return clearActiveVoiceTarget("thread-switch") || cleared;
    }
    return cleared;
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

  function beginVoiceSession(chatOrOwnerKey) {
    const resolvedChatKey = resolveChatKey(chatOrOwnerKey);
    if (!resolvedChatKey) return false;
    let target = getActiveVoiceTarget();
    if (!target || !target.chatKey || target.chatKey !== resolvedChatKey) {
      const blurred = getGraceBlurredTarget(resolvedChatKey);
      if (blurred) {
        recentlyBlurredTarget = null;
        syncFocusGuard();
        target = blurred;
      } else {
        target = getPendingRequestTarget(resolvedChatKey);
      }
    }
    if (pendingRequestTargetByChat.delete(resolvedChatKey)) {
      syncFocusGuard();
    }
    if (target && target.chatKey && target.chatKey === resolvedChatKey) {
      const prev = sessionTargetByChat.get(resolvedChatKey);
      const sameBound = prev
        && prev.iframeWindow === target.iframeWindow
        && prev.origin === target.origin
        && prev.targetId === target.targetId;
      sessionTargetByChat.set(resolvedChatKey, target);
      if (!sameBound) {
        sessionPhaseByChat.delete(resolvedChatKey);
      }
      return true;
    }
    sessionTargetByChat.set(resolvedChatKey, null);
    sessionPhaseByChat.delete(resolvedChatKey);
    return false;
  }

  function notifyVoiceSessionState(chatOrOwnerKey, {
    phase,
    reason = null,
    errorCode = null,
    error = null,
  } = {}) {
    const resolvedChatKey = resolveChatKey(chatOrOwnerKey);
    if (!resolvedChatKey) return false;
    if (!sessionTargetByChat.has(resolvedChatKey)) return false;
    const bound = sessionTargetByChat.get(resolvedChatKey);
    if (!bound) return false;
    if (bound.iframeWindow?.closed) {
      sessionTargetByChat.set(resolvedChatKey, null);
      sessionPhaseByChat.delete(resolvedChatKey);
      return false;
    }
    const nextPhase = typeof phase === "string" && phase ? phase : null;
    if (!nextPhase) return false;
    if (sessionPhaseByChat.get(resolvedChatKey) === nextPhase) return false;
    const sent = postVoiceStateToTarget(bound, {
      phase: nextPhase,
      reason,
      errorCode,
      error,
    });
    if (sent) {
      sessionPhaseByChat.set(resolvedChatKey, nextPhase);
    }
    return sent;
  }

  function hasVoiceSessionTarget(chatOrOwnerKey) {
    const resolvedChatKey = resolveChatKey(chatOrOwnerKey);
    if (!resolvedChatKey) return false;
    if (sessionTargetByChat.has(resolvedChatKey)) {
      const bound = sessionTargetByChat.get(resolvedChatKey);
      if (!bound) return false;
      if (bound.iframeWindow?.closed) {
        sessionTargetByChat.set(resolvedChatKey, null);
        sessionPhaseByChat.delete(resolvedChatKey);
        return false;
      }
      return true;
    }
    const target = getActiveVoiceTarget();
    if (target && target.chatKey && target.chatKey === resolvedChatKey) return true;
    if (getGraceBlurredTarget(resolvedChatKey)) return true;
    return Boolean(getPendingRequestTarget(resolvedChatKey));
  }

  function endVoiceSession(chatOrOwnerKey, {
    phase = "idle",
    reason = "cancelled",
    errorCode = null,
    error = null,
  } = {}) {
    const resolvedChatKey = resolveChatKey(chatOrOwnerKey);
    if (!resolvedChatKey) return false;
    pendingRequestTargetByChat.delete(resolvedChatKey);
    if (!sessionTargetByChat.has(resolvedChatKey)) return false;
    const bound = sessionTargetByChat.get(resolvedChatKey);
    sessionTargetByChat.delete(resolvedChatKey);
    sessionPhaseByChat.delete(resolvedChatKey);
    return postVoiceStateToTarget(bound, {
      phase,
      reason,
      errorCode,
      error,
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

    const resolvedChatKey = resolveChatKey(chatKey);
    const controller = resolvedChatKey ? controllerByChat.get(resolvedChatKey) ?? null : null;
    if (!controller) {
      return { handled: true, ok: false, error: "Voice controller unavailable for this chat" };
    }

    const targetOk = setActiveVoiceTarget({
      iframeWindow,
      origin,
      targetId: parsed.targetId,
      label: parsed.label,
      chatKey: resolvedChatKey,
      panelId,
      widgetId,
      surface,
    });
    if (!targetOk) return { handled: true, ok: false, error: "Invalid voice target" };

    const phase = typeof controller.getPhase === "function" ? controller.getPhase() : "idle";
    try {
      if (parsed.action === "start") {
        if (phase === "idle" || phase === "error") {
          const requestedTarget = getActiveVoiceTarget();
          beginVoiceSession(resolvedChatKey);
          if (requestedTarget) {
            pendingRequestTargetByChat.set(resolvedChatKey, { target: requestedTarget, requestedAt: now() });
            syncFocusGuard();
          }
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
          const requestedTarget = getActiveVoiceTarget();
          beginVoiceSession(resolvedChatKey);
          if (requestedTarget) {
            pendingRequestTargetByChat.set(resolvedChatKey, { target: requestedTarget, requestedAt: now() });
            syncFocusGuard();
          }
          void controller.start?.();
        }
      }
      return { handled: true, ok: true, action: parsed.action, targetId: parsed.targetId };
    } catch (err) {
      return { handled: true, ok: false, error: err?.message || "Voice request failed" };
    }
  }

  function routeTranscript(text, { chatKey = null, final = true } = {}) {
    const resolvedChatKey = resolveChatKey(chatKey);
    if (!resolvedChatKey) return false;

    let target = null;
    if (sessionTargetByChat.has(resolvedChatKey)) {
      target = sessionTargetByChat.get(resolvedChatKey);
      if (target && target.iframeWindow?.closed) {
        sessionTargetByChat.set(resolvedChatKey, null);
        target = null;
      }
    } else {
      const active = getActiveVoiceTarget();
      if (active && active.chatKey && active.chatKey === resolvedChatKey) {
        target = active;
      }
    }
    if (!target) return false;
    const resolvedText = extractVoiceStreamText(text);
    if (typeof resolvedText !== "string") return false;
    const trimmed = final ? resolvedText.trim() : resolvedText;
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
      clearTargetForIframe(target.iframeWindow, { reason: "post-error" });
      return false;
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function subscribeVoiceStatus(listener) {
    if (typeof listener !== "function") return () => {};
    voiceStatusListeners.add(listener);
    return () => {
      voiceStatusListeners.delete(listener);
    };
  }

  function getVersion() {
    return version;
  }

  function setVoiceStatus(chatKey, status = null) {
    if (typeof chatKey !== "string" || !chatKey) return;
    const raw = status && typeof status === "object" ? status : {};
    const incomingPhase = typeof raw.phase === "string" && raw.phase.trim()
      ? raw.phase.trim()
      : (typeof raw.state?.phase === "string" && raw.state.phase.trim() ? raw.state.phase.trim() : "idle");
    const keepActivity = incomingPhase === "recording" || incomingPhase === "transcribing";
    if (!keepActivity) {
      voiceActivityByChat.delete(chatKey);
    }
    const activity = keepActivity ? voiceActivityByChat.get(chatKey) : null;
    const merged = {
      ...raw,
      chatKey,
      now,
      ...(raw.transcript === undefined && activity?.transcript !== undefined ? { transcript: activity.transcript } : {}),
      ...(raw.level === undefined && activity?.level !== undefined ? { level: activity.level } : {}),
    };
    const snapshot = serialiseHostVoiceStatus(merged);
    const signature = JSON.stringify(snapshot);
    const prev = voiceStatusByChat.get(chatKey);
    const prevSettingsFallback = prev?.snapshot?.errorAction === "settings";
    const nextSettingsFallback = snapshot.errorAction === "settings";
    if (prev && prev.signature === signature) return;
    voiceStatusByChat.set(chatKey, { snapshot, signature });
    notifyVoiceStatus();
    if (prevSettingsFallback !== nextSettingsFallback) {
      notify();
    }
  }

  function updateVoiceActivity(chatOrOwnerKey, { level, transcript } = {}) {
    const resolvedChatKey = resolveChatKey(chatOrOwnerKey);
    if (!resolvedChatKey) return;
    const prevAct = voiceActivityByChat.get(resolvedChatKey) ?? {
      transcript: null,
      level: null,
      lastLevelNotifyAt: 0,
    };
    const hasTranscriptUpdate = transcript !== undefined;
    const hasLevelUpdate = level !== undefined;
    const nextTranscript = hasTranscriptUpdate
      ? normaliseOptionalText(extractVoiceStreamText(transcript), 2000, { keepEnd: true })
      : prevAct.transcript;
    const nextLevel = hasLevelUpdate
      ? (typeof level === "number" && Number.isFinite(level)
        ? Math.max(0, Math.min(1, Math.round(level * 1000) / 1000))
        : null)
      : prevAct.level;

    const transcriptChanged = nextTranscript !== prevAct.transcript;
    const levelChanged = nextLevel !== prevAct.level;
    if (!transcriptChanged && !levelChanged) return;

    const currentTime = now();
    const levelOnlyThrottled = !transcriptChanged && levelChanged && (currentTime - prevAct.lastLevelNotifyAt) < 50;
    const nextAct = {
      transcript: nextTranscript,
      level: nextLevel,
      lastLevelNotifyAt: levelOnlyThrottled ? prevAct.lastLevelNotifyAt : (levelChanged ? currentTime : prevAct.lastLevelNotifyAt),
    };
    if (nextAct.transcript === null && nextAct.level === null) {
      voiceActivityByChat.delete(resolvedChatKey);
    } else {
      voiceActivityByChat.set(resolvedChatKey, nextAct);
    }

    if (levelOnlyThrottled) return;

    const existing = voiceStatusByChat.get(resolvedChatKey);
    if (!existing) return;
    const prevSnap = existing.snapshot;
    if (prevSnap.phase !== "recording" && prevSnap.phase !== "transcribing") return;

    const updatedSnap = Object.freeze({
      ...prevSnap,
      transcript: nextTranscript,
      level: nextLevel,
      elapsedMs: prevSnap.recordingStartedAt !== null
        ? Math.max(0, Math.round(currentTime - prevSnap.recordingStartedAt))
        : prevSnap.elapsedMs,
    });
    const nextSig = JSON.stringify(updatedSnap);
    if (nextSig === existing.signature) return;
    voiceStatusByChat.set(resolvedChatKey, { snapshot: updatedSnap, signature: nextSig });
    notifyVoiceStatus();
  }

  function getVoiceStatus(chatKey) {
    const resolvedChatKey = resolveChatKey(chatKey);
    if (!resolvedChatKey) return serialiseHostVoiceStatus({ chatKey: null, now });
    const entry = voiceStatusByChat.get(resolvedChatKey);
    return entry ? entry.snapshot : serialiseHostVoiceStatus({ chatKey: resolvedChatKey, now });
  }

  function setInlineVoiceFrameStatus(frameId, { chatKey = null, ready = false, active = false } = {}) {
    if (!frameId) return;
    const next = {
      chatKey: typeof chatKey === "string" && chatKey ? chatKey : null,
      ready: Boolean(ready),
      active: Boolean(active),
    };
    const prev = inlineVoiceFrames.get(frameId);
    if (prev && prev.chatKey === next.chatKey && prev.ready === next.ready && prev.active === next.active) {
      return;
    }
    inlineVoiceFrames.set(frameId, next);
    notify();
  }

  function removeInlineVoiceFrame(frameId) {
    if (!frameId || !inlineVoiceFrames.has(frameId)) return;
    inlineVoiceFrames.delete(frameId);
    notify();
  }

  function isInlineVoiceActive(chatKey) {
    const resolvedChatKey = resolveChatKey(chatKey);
    if (!resolvedChatKey) return false;
    if (voiceStatusByChat.get(resolvedChatKey)?.snapshot?.errorAction === "settings") {
      return false;
    }
    for (const entry of inlineVoiceFrames.values()) {
      if (entry.ready && entry.active && entry.chatKey === resolvedChatKey) {
        return true;
      }
    }
    return false;
  }

  function handleVoiceActionMessage(data, { chatKey = null } = {}) {
    const parsed = parseVoiceActionMessage(data);
    if (!parsed) return { handled: false, ok: false };
    const resolvedChatKey = resolveChatKey(chatKey);
    if (!resolvedChatKey) {
      return { handled: true, ok: false, error: "Voice chatKey unavailable" };
    }
    if (parsed.chatKey && parsed.chatKey !== resolvedChatKey) {
      return { handled: true, ok: false, error: "chatKey mismatch" };
    }
    const controller = controllerByChat.get(resolvedChatKey) ?? null;
    if (!controller) {
      return { handled: true, ok: false, error: "Voice controller unavailable for this chat" };
    }
    const phase = typeof controller.getPhase === "function" ? controller.getPhase() : "idle";
    try {
      if (parsed.action === "stop") {
        if (phase === "recording") {
          void controller.stop?.();
        } else if (phase === "preparing") {
          controller.cancel?.();
        }
      } else if (parsed.action === "cancel") {
        controller.cancel?.();
      } else if (parsed.action === "start" || parsed.action === "retry") {
        void controller.start?.();
      } else if (parsed.action === "skip_post_processing") {
        controller.skipPostProcessing?.();
      } else if (parsed.action === "cancel_download") {
        void controller.cancelDownload?.();
      }
      return { handled: true, ok: true, action: parsed.action };
    } catch (err) {
      return { handled: true, ok: false, error: err?.message || "Voice action failed" };
    }
  }

  function reset() {
    dockHostByChat.clear();
    activeDockByChat.clear();
    voiceStatusByChat.clear();
    voiceActivityByChat.clear();
    inlineVoiceFrames.clear();
    controllerByChat.clear();
    chatKeyByOwner.clear();
    sessionTargetByChat.clear();
    sessionPhaseByChat.clear();
    pendingRequestTargetByChat.clear();
    recentlyBlurredTarget = null;
    clearActiveVoiceTarget("reset");
    syncFocusGuard();
    notifyVoiceStatus();
    notify();
  }

  return {
    registerDockHost,
    unregisterDockHost,
    getDockHost,
    setVoiceDockActive,
    isVoiceDockActive,
    setVoiceStatus,
    updateVoiceActivity,
    getVoiceStatus,
    setInlineVoiceFrameStatus,
    removeInlineVoiceFrame,
    isInlineVoiceActive,
    registerVoiceController,
    resolveVoiceController,
    resolveChatKey,
    setActiveVoiceTarget,
    clearActiveVoiceTarget,
    clearTargetForIframe,
    clearBottomPillTargetForThreadSwitch,
    getActiveVoiceTarget,
    beginVoiceSession,
    notifyVoiceSessionState,
    hasVoiceSessionTarget,
    endVoiceSession,
    handleVoiceTargetMessage,
    handleVoiceRequestMessage,
    handleVoiceActionMessage,
    routeTranscript,
    subscribe,
    subscribeVoiceStatus,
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

export function beginActiveVoiceSession(chatOrOwnerKey) {
  return getVoiceDockStore().beginVoiceSession(chatOrOwnerKey);
}

export function notifyActiveVoiceSessionState(chatOrOwnerKey, options = {}) {
  return getVoiceDockStore().notifyVoiceSessionState(chatOrOwnerKey, options);
}

export function hasActiveVoiceSessionTarget(chatOrOwnerKey) {
  return getVoiceDockStore().hasVoiceSessionTarget(chatOrOwnerKey);
}

export function endActiveVoiceSession(chatOrOwnerKey, options = {}) {
  return getVoiceDockStore().endVoiceSession(chatOrOwnerKey, options);
}

export function routeActiveVoiceTranscript(text, options = {}) {
  return getVoiceDockStore().routeTranscript(text, options);
}

export function updateActiveVoiceActivity(chatOrOwnerKey, activity = {}) {
  return getVoiceDockStore().updateVoiceActivity(chatOrOwnerKey, activity);
}
