/**
 * Prevent automatic frontend reloads while voice input is active or any chat
 * composer has unsent text / active typing.
 *
 * When a reload is deferred, displays a subtle floating pill with manual
 * "Reload now" and "Dismiss" actions, and automatically completes the reload
 * after a quiet grace period once voice is inactive and all composers are
 * empty (unless the user dismissed the notice or started typing/speaking again).
 */

export const VOICE_ACTIVE_REGISTRY_KEY = Symbol.for("t3.custom.hasActiveVoiceSession");

function defaultIsVoiceActive() {
  const checker = globalThis[VOICE_ACTIVE_REGISTRY_KEY];
  return typeof checker === "function" ? Boolean(checker()) : false;
}

export const DEFAULT_TYPING_GRACE_MS = 10_000;
export const DEFAULT_IDLE_RELOAD_DELAY_MS = 2_000;
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_CHUNK_RELOAD_COOLDOWN_MS = 15_000;
export const RELOAD_BANNER_ID = "t3-reload-guard-banner";
const MAX_FAILED_CHUNK_KEYS = 20;

function normaliseChunkKey(chunkKey) {
  if (typeof chunkKey === "string") return chunkKey.trim().slice(0, 512);
  if (chunkKey && typeof chunkKey === "object") {
    const candidate =
      typeof chunkKey.href === "string"
        ? chunkKey.href
        : typeof chunkKey.url === "string"
          ? chunkKey.url
          : typeof chunkKey.message === "string"
            ? chunkKey.message
            : "";
    return candidate.trim().slice(0, 512);
  }
  return "";
}

function readChunkReloadState(raw) {
  if (raw === null || raw === "") {
    return { ts: NaN, keys: [] };
  }
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      const ts = Number(parsed?.ts);
      const keys = Array.isArray(parsed?.keys)
        ? parsed.keys.filter((item) => typeof item === "string" && item.length > 0).slice(-MAX_FAILED_CHUNK_KEYS)
        : [];
      return { ts, keys };
    } catch {
      return { ts: NaN, keys: [] };
    }
  }
  return { ts: Number(raw), keys: [] };
}

export function allowChunkReload(
  getStorage = () => globalThis.window?.sessionStorage,
  triggerReload = () => globalThis.window?.location?.reload?.(),
  storageKey = "t3code:chunk-load-reloaded",
  { cooldownMs = DEFAULT_CHUNK_RELOAD_COOLDOWN_MS, now = () => Date.now(), chunkKey = "" } = {},
) {
  let storage;
  try {
    storage = typeof getStorage === "function" ? getStorage() : getStorage;
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
      return false;
    }
    const currentTime = now();
    const { ts: lastTs, keys: seenKeys } = readChunkReloadState(storage.getItem(storageKey));
    const normalizedKey = normaliseChunkKey(chunkKey);
    if (normalizedKey && seenKeys.includes(normalizedKey)) {
      return false;
    }
    if (
      Number.isFinite(lastTs) &&
      lastTs > 0 &&
      currentTime >= lastTs &&
      currentTime - lastTs < cooldownMs
    ) {
      return false;
    }
    const nextKeys = normalizedKey
      ? [...seenKeys, normalizedKey].slice(-MAX_FAILED_CHUNK_KEYS)
      : seenKeys;
    storage.setItem(storageKey, JSON.stringify({ ts: currentTime, keys: nextKeys }));
  } catch {
    return false;
  }
  if (typeof triggerReload === "function") {
    triggerReload();
  }
  return true;
}

export const COMPOSER_EDITOR_SELECTORS = Object.freeze([
  '[data-testid="composer-editor"] [contenteditable="true"]',
  '[data-testid="composer-editor"] [contenteditable=""]',
  '[data-testid="composer-editor"] [contenteditable="plaintext-only"]',
  '[data-testid="composer-editor"] textarea',
  '[data-testid*="composer"] [contenteditable="true"]',
  '[data-testid*="composer"] [contenteditable=""]',
  '[data-testid*="composer"] [contenteditable="plaintext-only"]',
  '[data-testid*="composer"] textarea',
  '[data-workspace-area="composer"] [contenteditable="true"]',
  '[data-workspace-area="composer"] [contenteditable=""]',
  '[data-workspace-area="composer"] [contenteditable="plaintext-only"]',
  '[data-workspace-area="composer"] textarea',
  '[data-t3-split-chat] [role="textbox"]',
  '[data-t3-split-chat] [contenteditable="true"]',
  '[data-t3-split-chat] textarea',
  '[data-lexical-editor="true"]',
  '[role="textbox"][contenteditable]:not([contenteditable="false"])',
  'textarea:not([disabled]):not([readonly])',
]);

export const ACTIVE_VOICE_DOM_SELECTORS = Object.freeze([
  '[data-speech-state="preparing"]',
  '[data-speech-state="recording"]',
  '[data-speech-state="transcribing"]',
  '[data-speech-state="post-processing"]',
  '[data-speech-recording="true"]',
  'button[aria-pressed="true"][aria-label*="voice" i]',
  'button[aria-pressed="true"][aria-label*="dictat" i]',
  'button[aria-pressed="true"][aria-label*="speech" i]',
  'button[aria-pressed="true"][aria-label*="mic" i]',
  'button[aria-pressed="true"][aria-label*="record" i]',
]);

const COMPOSER_SCOPE_SELECTOR =
  '[data-testid*="composer"], [data-workspace-area="composer"], [data-lexical-editor="true"]';

function isElementHiddenOrInert(element) {
  if (!element) return true;
  if (element.hidden || element.inert) return true;
  if (typeof element.getAttribute === "function") {
    if (element.getAttribute("aria-hidden") === "true") return true;
    if (element.getAttribute("data-split-hidden") !== null) return true;
  }
  if (typeof element.closest === "function" && element.closest("[hidden], [inert], [data-split-hidden]")) {
    return true;
  }
  return false;
}

function isIgnoredInputElement(element) {
  if (!element) return true;
  if (element.disabled || element.readOnly) return true;
  const className = typeof element.className === "string" ? element.className : "";
  // xterm.js uses a hidden helper textarea for terminal keyboard input.
  if (className.includes("xterm-helper-textarea")) return true;
  if (typeof element.getAttribute === "function") {
    if (element.getAttribute("aria-disabled") === "true") return true;
    if (element.getAttribute("contenteditable") === "false") return true;
    // Ignore non-composer search/filter inputs unless inside a composer container.
    const role = element.getAttribute("role");
    if (role === "searchbox") return true;
  }
  return false;
}

function normalizeEditorText(raw) {
  if (typeof raw !== "string") return "";
  // Lexical and contenteditable editors often keep zero-width spaces or lone
  // newlines as empty placeholders.
  return raw.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
}

export function readEditorText(element) {
  if (!element) return "";
  const tag = String(element.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "INPUT") {
    return normalizeEditorText(typeof element.value === "string" ? element.value : "");
  }
  const text = typeof element.textContent === "string"
    ? element.textContent
    : typeof element.innerText === "string"
      ? element.innerText
      : "";
  return normalizeEditorText(text);
}

export function isComposerElement(element) {
  if (!element || isIgnoredInputElement(element)) return false;
  const tag = String(element.tagName ?? "").toUpperCase();
  const isEditable =
    tag === "TEXTAREA" ||
    element.isContentEditable === true ||
    (typeof element.getAttribute === "function" &&
      (element.getAttribute("contenteditable") === "true" ||
        element.getAttribute("contenteditable") === "" ||
        element.getAttribute("contenteditable") === "plaintext-only" ||
        element.getAttribute("role") === "textbox" ||
        element.getAttribute("data-lexical-editor") === "true"));
  if (!isEditable) return false;
  if (typeof element.closest === "function" && element.closest(COMPOSER_SCOPE_SELECTOR)) {
    return true;
  }
  return tag === "TEXTAREA" || element.getAttribute?.("role") === "textbox" || element.getAttribute?.("data-lexical-editor") === "true";
}

export function collectComposerEditors(documentImpl = globalThis.document ?? null) {
  if (!documentImpl || typeof documentImpl.querySelectorAll !== "function") return [];
  const seen = new Set();
  const editors = [];
  for (const selector of COMPOSER_EDITOR_SELECTORS) {
    let matches;
    try {
      matches = documentImpl.querySelectorAll(selector);
    } catch {
      continue;
    }
    if (!matches) continue;
    for (const el of matches) {
      if (!el || seen.has(el)) continue;
      if (isIgnoredInputElement(el) || isElementHiddenOrInert(el)) continue;
      seen.add(el);
      editors.push(el);
    }
  }
  return editors;
}

export function hasUnsentComposerText(documentImpl = globalThis.document ?? null) {
  for (const editor of collectComposerEditors(documentImpl)) {
    if (readEditorText(editor).length > 0) return true;
  }
  return false;
}

export function hasActiveVoiceDomIndicator(documentImpl = globalThis.document ?? null) {
  if (!documentImpl) return false;
  for (const selector of ACTIVE_VOICE_DOM_SELECTORS) {
    try {
      if (typeof documentImpl.querySelectorAll === "function") {
        const matches = documentImpl.querySelectorAll(selector);
        if (matches) {
          for (const match of matches) {
            if (match && !isElementHiddenOrInert(match)) return true;
          }
        }
      } else if (typeof documentImpl.querySelector === "function") {
        const match = documentImpl.querySelector(selector);
        if (match && !isElementHiddenOrInert(match)) return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

export function createReloadGuard({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  isVoiceActive = defaultIsVoiceActive,
  now = () => Date.now(),
  setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
  clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis),
  setIntervalImpl = globalThis.setInterval?.bind(globalThis),
  clearIntervalImpl = globalThis.clearInterval?.bind(globalThis),
  typingGraceMs = DEFAULT_TYPING_GRACE_MS,
  idleReloadDelayMs = DEFAULT_IDLE_RELOAD_DELAY_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
} = {}) {
  let installed = false;
  let lastTypingAt = -Infinity;
  let pendingReload = null; // { run, reason, autoReload, dismissed }
  let idleTimer = null;
  let pollTimer = null;
  let bannerEl = null;
  let bypassBeforeUnload = false;
  let cleanups = [];

  function isVoiceCurrentlyActive() {
    let tracked = false;
    try {
      tracked = Boolean(isVoiceActive());
    } catch {
      tracked = false;
    }
    return tracked || hasActiveVoiceDomIndicator(documentImpl);
  }

  function isComposerFocusedAndRecentlyTyped() {
    if (now() - lastTypingAt > typingGraceMs) return false;
    const active = documentImpl?.activeElement ?? null;
    if (!active || isIgnoredInputElement(active) || isElementHiddenOrInert(active)) return false;
    return isComposerElement(active) || Boolean(active.closest?.(COMPOSER_SCOPE_SELECTOR));
  }

  function getBlockReason() {
    if (isVoiceCurrentlyActive()) return "voice";
    if (hasUnsentComposerText(documentImpl)) return "draft";
    if (isComposerFocusedAndRecentlyTyped()) return "typing";
    return null;
  }

  function shouldBlockReload() {
    return getBlockReason() !== null;
  }

  function clearIdleTimer() {
    if (idleTimer !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(idleTimer);
    }
    idleTimer = null;
  }

  function stopPolling() {
    if (pollTimer !== null && typeof clearIntervalImpl === "function") {
      clearIntervalImpl(pollTimer);
    }
    pollTimer = null;
  }

  function removeBanner() {
    if (bannerEl) {
      try {
        bannerEl.remove?.();
      } catch {
        // Ignore removal errors on detached nodes.
      }
      bannerEl = null;
    }
  }

  function formatBannerMessage(reason) {
    if (reason === "voice") {
      return "Frontend update ready. Reload paused while voice input is active.";
    }
    if (reason === "draft" || reason === "typing") {
      return "Frontend update ready. Reload paused while composer has unsent text.";
    }
    return "Frontend update ready.";
  }

  function renderBanner() {
    if (!pendingReload || pendingReload.dismissed) {
      removeBanner();
      return;
    }
    const host = documentImpl?.body ?? documentImpl?.documentElement ?? null;
    if (!documentImpl?.createElement || !host?.appendChild) return;

    const message = formatBannerMessage(getBlockReason());
    if (!bannerEl) {
      const container = documentImpl.createElement("div");
      container.id = RELOAD_BANNER_ID;
      container.className = "t3-reload-guard-banner";
      container.setAttribute?.("role", "status");
      container.setAttribute?.("aria-live", "polite");

      const textEl = documentImpl.createElement("span");
      textEl.className = "t3-reload-guard-message";
      textEl.textContent = message;

      const actionsEl = documentImpl.createElement("div");
      actionsEl.className = "t3-reload-guard-actions";

      const reloadBtn = documentImpl.createElement("button");
      reloadBtn.type = "button";
      reloadBtn.className = "t3-reload-guard-btn t3-reload-guard-btn-primary";
      reloadBtn.textContent = "Reload now";
      reloadBtn.addEventListener?.("click", () => {
        triggerPendingReloadNow();
      });

      const dismissBtn = documentImpl.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "t3-reload-guard-btn t3-reload-guard-btn-secondary";
      dismissBtn.textContent = "Dismiss";
      dismissBtn.addEventListener?.("click", () => {
        dismissPendingReload();
      });

      actionsEl.appendChild(reloadBtn);
      actionsEl.appendChild(dismissBtn);
      container.appendChild(textEl);
      container.appendChild(actionsEl);
      host.appendChild(container);
      bannerEl = container;
      bannerEl._messageEl = textEl;
    } else if (bannerEl._messageEl) {
      bannerEl._messageEl.textContent = message;
    }
  }

  function executeReload(run, { fallbackToLocationReload = false } = {}) {
    clearIdleTimer();
    stopPolling();
    pendingReload = null;
    removeBanner();
    bypassBeforeUnload = true;
    try {
      const result = run();
      if (result === false) {
        if (fallbackToLocationReload && typeof windowImpl?.location?.reload === "function") {
          windowImpl.location.reload();
          return true;
        }
        bypassBeforeUnload = false;
      }
      return result;
    } catch {
      if (fallbackToLocationReload && typeof windowImpl?.location?.reload === "function") {
        try {
          windowImpl.location.reload();
          return true;
        } catch {
          // Fall through and restore guard.
        }
      }
      bypassBeforeUnload = false;
      return false;
    }
  }

  function triggerPendingReloadNow() {
    if (!pendingReload) return false;
    const { run } = pendingReload;
    return executeReload(run, { fallbackToLocationReload: true });
  }

  function dismissPendingReload() {
    if (!pendingReload) return;
    pendingReload.dismissed = true;
    clearIdleTimer();
    stopPolling();
    removeBanner();
  }

  function scheduleIdleCheck() {
    if (!pendingReload || pendingReload.dismissed) return;
    if (shouldBlockReload()) {
      clearIdleTimer();
      renderBanner();
      return;
    }
    if (!pendingReload.autoReload) {
      renderBanner();
      return;
    }
    if (idleTimer !== null) return;
    if (typeof setTimeoutImpl !== "function") return;
    idleTimer = setTimeoutImpl(() => {
      idleTimer = null;
      if (!pendingReload || pendingReload.dismissed) return;
      if (shouldBlockReload()) {
        renderBanner();
        return;
      }
      executeReload(pendingReload.run);
    }, idleReloadDelayMs);
  }

  function ensurePolling() {
    if (pollTimer !== null || typeof setIntervalImpl !== "function") return;
    pollTimer = setIntervalImpl(() => {
      if (!pendingReload || pendingReload.dismissed) {
        stopPolling();
        return;
      }
      scheduleIdleCheck();
    }, pollIntervalMs);
    pollTimer?.unref?.();
  }

  function requestReload(
    run = () => {
      windowImpl?.location?.reload?.();
      return true;
    },
    { reason = "bundle-update", autoReload = true } = {},
  ) {
    const blockReason = getBlockReason();
    if (!blockReason) {
      return {
        reloaded: true,
        deferred: false,
        blockReason: null,
        result: executeReload(run),
      };
    }
    pendingReload = {
      run,
      reason,
      autoReload: Boolean(autoReload),
      dismissed: false,
    };
    clearIdleTimer();
    renderBanner();
    ensurePolling();
    return {
      reloaded: false,
      deferred: true,
      blockReason,
      result: false,
    };
  }

  function noteUserActivity(event) {
    const target = event?.target ?? null;
    if (!target || isIgnoredInputElement(target) || isElementHiddenOrInert(target)) {
      return;
    }
    if (!isComposerElement(target) && !target.closest?.(COMPOSER_SCOPE_SELECTOR)) {
      return;
    }
    lastTypingAt = now();
    if (pendingReload && !pendingReload.dismissed) {
      clearIdleTimer();
      renderBanner();
    }
  }

  function handleBeforeUnload(event) {
    if (bypassBeforeUnload) return;
    // Prompt on external/Electron-initiated unload while voice input is active
    // or the composer has unsent text/recent typing. Never interferes when idle.
    if (!shouldBlockReload()) return;
    event?.preventDefault?.();
    if (event && typeof event === "object") {
      event.returnValue = "";
    }
    return "";
  }

  function install() {
    if (installed) return;
    installed = true;
    if (documentImpl?.addEventListener) {
      const onInput = (event) => noteUserActivity(event);
      const onKeyDown = (event) => {
        if (event?.metaKey || event?.ctrlKey || event?.altKey) return;
        noteUserActivity(event);
      };
      documentImpl.addEventListener("input", onInput, true);
      documentImpl.addEventListener("keydown", onKeyDown, true);
      cleanups.push(() => {
        documentImpl.removeEventListener?.("input", onInput, true);
        documentImpl.removeEventListener?.("keydown", onKeyDown, true);
      });
    }
    if (windowImpl?.addEventListener) {
      windowImpl.addEventListener("beforeunload", handleBeforeUnload);
      cleanups.push(() => {
        windowImpl.removeEventListener?.("beforeunload", handleBeforeUnload);
      });
    }
  }

  function uninstall() {
    installed = false;
    clearIdleTimer();
    stopPolling();
    pendingReload = null;
    removeBanner();
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // Ignore cleanup errors.
      }
    }
    cleanups = [];
  }

  return {
    install,
    uninstall,
    requestReload,
    shouldBlockReload,
    getBlockReason,
    triggerPendingReloadNow,
    dismissPendingReload,
    hasPendingReload: () => Boolean(pendingReload && !pendingReload.dismissed),
    checkIdleNow: () => scheduleIdleCheck(),
    handleBeforeUnload,
  };
}

let sharedGuard = null;

export function getSharedReloadGuard() {
  if (!sharedGuard) {
    sharedGuard = createReloadGuard();
    sharedGuard.install();
  }
  return sharedGuard;
}

export function guardedReload(run, options) {
  return getSharedReloadGuard().requestReload(run, options);
}
