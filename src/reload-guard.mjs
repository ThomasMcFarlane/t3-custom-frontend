/**
 * Prevent automatic frontend reloads on new custom frontend deploys and chunk
 * mismatches.
 *
 * When a new version or reload request arrives, displays a non-intrusive
 * floating "New version available" popup with manual "Reload" and dismiss
 * actions. Automatic reload is disabled by default so ongoing typing, voice
 * input, or reading is never interrupted.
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
export const DEFAULT_VERSION_POLL_INTERVAL_MS = 60_000;
export const DEFAULT_VERSION_FETCH_TIMEOUT_MS = 10_000;
export const DEFAULT_BYPASS_BEFORE_UNLOAD_MS = 1_500;
export const DEFAULT_EXECUTE_RELOAD_BYPASS_MS = 5_000;
export const DEFAULT_DOUBLE_UNLOAD_WINDOW_MS = 3_000;
export const BUILD_VERSION_META_NAME = "t3-infinity-build-version";
export const VERSION_PATH = "/t3-infinity-version.json";
export const RELOAD_BANNER_ID = "t3-reload-guard-banner";
const STICKY_DISMISS_REASONS = new Set([
  "vite:preloadError",
  "tanstack-router-reload",
  "desktop-reload-blocked",
]);
const MAX_FAILED_CHUNK_KEYS = 20;

export function isDesktopApp(win = globalThis.window ?? null) {
  if (!win) return false;
  return Boolean(win.desktopBridge) || win.location?.protocol === "t3code:";
}

export function isExplicitReloadOrCloseShortcut(event) {
  if (!event) return false;
  const key = typeof event.key === "string" ? event.key : "";
  if (!key) return false;
  if (key === "F5") return true;
  if (event.altKey) return false;
  const hasPrimaryModifier = Boolean(event.metaKey || event.ctrlKey);
  if (!hasPrimaryModifier) return false;
  const lower = key.toLowerCase();
  if (lower === "r") return true;
  if (lower === "q" && event.metaKey && !event.shiftKey) return true;
  return false;
}

export function readEmbeddedBuildVersion(documentImpl = globalThis.document ?? null) {
  try {
    const meta = documentImpl?.querySelector?.(`meta[name="${BUILD_VERSION_META_NAME}"]`);
    const content = typeof meta?.getAttribute === "function" ? meta.getAttribute("content") : meta?.content;
    if (typeof content === "string" && content.trim()) {
      return content.trim();
    }
  } catch {
    // Ignore DOM query errors.
  }
  const globalVersion = globalThis.T3_INFINITY_BUILD_VERSION;
  if (typeof globalVersion === "string" && globalVersion.trim()) {
    return globalVersion.trim();
  }
  return null;
}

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
  setTimeoutImpl,
  clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis),
  setIntervalImpl = globalThis.setInterval?.bind(globalThis),
  clearIntervalImpl = globalThis.clearInterval?.bind(globalThis),
  typingGraceMs = DEFAULT_TYPING_GRACE_MS,
  idleReloadDelayMs = DEFAULT_IDLE_RELOAD_DELAY_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  versionUrl = VERSION_PATH,
  versionPollIntervalMs = DEFAULT_VERSION_POLL_INTERVAL_MS,
  versionFetchTimeoutMs = DEFAULT_VERSION_FETCH_TIMEOUT_MS,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  enableVersionCheck = false,
  initialVersion = undefined,
  isDesktop = undefined,
  bypassBeforeUnloadWindowMs = DEFAULT_BYPASS_BEFORE_UNLOAD_MS,
  executeReloadBypassMs = DEFAULT_EXECUTE_RELOAD_BYPASS_MS,
  doubleUnloadWindowMs = DEFAULT_DOUBLE_UNLOAD_WINDOW_MS,
} = {}) {
  const hasCustomSetTimeout = typeof setTimeoutImpl === "function";
  const resolvedSetTimeout = hasCustomSetTimeout
    ? setTimeoutImpl
    : globalThis.setTimeout?.bind(globalThis);
  const isRunningInDesktop =
    typeof isDesktop === "function"
      ? () => Boolean(isDesktop())
      : typeof isDesktop === "boolean"
        ? () => isDesktop
        : () => isDesktopApp(windowImpl);
  let installed = false;
  let lastTypingAt = -Infinity;
  let pendingReload = null; // { run, reason, autoReload, version, dismissed }
  let baselineVersion =
    initialVersion === undefined
      ? readEmbeddedBuildVersion(documentImpl)
      : typeof initialVersion === "string" && initialVersion.trim()
        ? initialVersion.trim()
        : null;
  let dismissedVersion = null;
  let dismissedPendingDesktopVersion = false;
  let dismissedReasons = new Set();
  let versionCheckInFlight = false;
  let lastVersionCheckAt = -Infinity;
  let lastDesktopBlockedUnloadAt = -Infinity;
  let idleTimer = null;
  let pollTimer = null;
  let versionTimer = null;
  let bypassTimer = null;
  let bannerEl = null;
  let bypassBeforeUnloadUntil = -Infinity;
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

  function stopVersionPolling() {
    if (versionTimer !== null && typeof clearIntervalImpl === "function") {
      clearIntervalImpl(versionTimer);
    }
    versionTimer = null;
  }

  function clearBypassTimer() {
    if (bypassTimer !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(bypassTimer);
    }
    bypassTimer = null;
  }

  function grantBeforeUnloadBypass(durationMs = bypassBeforeUnloadWindowMs) {
    lastDesktopBlockedUnloadAt = -Infinity;
    bypassBeforeUnloadUntil = now() + durationMs;
    clearBypassTimer();
    if (typeof resolvedSetTimeout === "function") {
      bypassTimer = resolvedSetTimeout(() => {
        bypassTimer = null;
        if (now() >= bypassBeforeUnloadUntil) {
          bypassBeforeUnloadUntil = -Infinity;
        }
      }, durationMs);
      bypassTimer?.unref?.();
    }
  }

  function revokeBeforeUnloadBypass() {
    clearBypassTimer();
    bypassBeforeUnloadUntil = -Infinity;
  }

  function isBeforeUnloadBypassed() {
    return now() < bypassBeforeUnloadUntil;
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

  function formatBannerMessage(blockReason, reloadReason = pendingReload?.reason) {
    if (blockReason === "voice") {
      return "Voice input is active. Reload when ready.";
    }
    if (blockReason === "draft" || blockReason === "typing") {
      return "Draft saved in composer. Reload when ready.";
    }
    if (reloadReason === "new-version" || reloadReason === "desktop-reload-blocked") {
      return "A newer version is ready. Reload when convenient.";
    }
    return "Reload to load the latest version.";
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

      const copyEl = documentImpl.createElement("div");
      copyEl.className = "t3-reload-guard-copy";

      const titleEl = documentImpl.createElement("span");
      titleEl.className = "t3-reload-guard-title";
      titleEl.textContent = "New version available";

      const textEl = documentImpl.createElement("span");
      textEl.className = "t3-reload-guard-message";
      textEl.textContent = message;

      copyEl.appendChild(titleEl);
      copyEl.appendChild(textEl);

      const actionsEl = documentImpl.createElement("div");
      actionsEl.className = "t3-reload-guard-actions";

      const reloadBtn = documentImpl.createElement("button");
      reloadBtn.type = "button";
      reloadBtn.className = "t3-reload-guard-btn t3-reload-guard-btn-primary";
      reloadBtn.textContent = "Reload";
      reloadBtn.addEventListener?.("click", () => {
        triggerPendingReloadNow();
      });

      const dismissBtn = documentImpl.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "t3-reload-guard-btn t3-reload-guard-btn-dismiss";
      dismissBtn.textContent = "\u00d7";
      dismissBtn.setAttribute?.("aria-label", "Dismiss");
      dismissBtn.setAttribute?.("title", "Dismiss");
      dismissBtn.addEventListener?.("click", () => {
        dismissPendingReload();
      });

      actionsEl.appendChild(reloadBtn);
      actionsEl.appendChild(dismissBtn);
      container.appendChild(copyEl);
      container.appendChild(actionsEl);
      host.appendChild(container);
      bannerEl = container;
      bannerEl._titleEl = titleEl;
      bannerEl._messageEl = textEl;
    } else if (bannerEl._messageEl && bannerEl._messageEl.textContent !== message) {
      bannerEl._messageEl.textContent = message;
    }
  }

  function executeReload(run, { fallbackToLocationReload = false } = {}) {
    clearIdleTimer();
    stopPolling();
    pendingReload = null;
    removeBanner();
    grantBeforeUnloadBypass(executeReloadBypassMs);
    try {
      const result = run();
      if (result === false) {
        if (fallbackToLocationReload && typeof windowImpl?.location?.reload === "function") {
          windowImpl.location.reload();
          return true;
        }
        revokeBeforeUnloadBypass();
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
      revokeBeforeUnloadBypass();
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
    if (pendingReload.version) {
      dismissedVersion = pendingReload.version;
      dismissedPendingDesktopVersion = false;
    } else if (pendingReload.reason === "desktop-reload-blocked") {
      dismissedPendingDesktopVersion = true;
    }
    if (pendingReload.reason) {
      dismissedReasons.add(pendingReload.reason);
    }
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
    if (typeof resolvedSetTimeout !== "function") return;
    idleTimer = resolvedSetTimeout(() => {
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
    { reason = "bundle-update", autoReload = false, version = null } = {},
  ) {
    const blockReason = getBlockReason();
    const shouldAutoReload = Boolean(autoReload);
    const normalizedVersion = typeof version === "string" && version.trim() ? version.trim() : null;
    const effectiveVersion = normalizedVersion ?? pendingReload?.version ?? null;
    if (
      !shouldAutoReload &&
      STICKY_DISMISS_REASONS.has(reason) &&
      (dismissedReasons.has(reason) || (effectiveVersion !== null && effectiveVersion === dismissedVersion))
    ) {
      return {
        reloaded: false,
        deferred: true,
        blockReason,
        result: false,
        dismissed: true,
      };
    }
    if (shouldAutoReload && !blockReason) {
      return {
        reloaded: true,
        deferred: false,
        blockReason: null,
        result: executeReload(run),
      };
    }
    if (normalizedVersion !== null && normalizedVersion !== dismissedVersion) {
      dismissedReasons.clear();
    }
    pendingReload = {
      run,
      reason,
      autoReload: shouldAutoReload,
      version: effectiveVersion,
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

  async function checkForNewVersion({ force = false } = {}) {
    if (typeof fetchImpl !== "function" || !versionUrl) return { changed: false };
    const currentNow = now();
    if (!force && versionCheckInFlight) return { changed: false };
    if (!force && currentNow - lastVersionCheckAt < 5_000) return { changed: false };
    versionCheckInFlight = true;
    lastVersionCheckAt = currentNow;
    let timeoutId = null;
    let signal;
    if (
      !hasCustomSetTimeout &&
      typeof AbortSignal !== "undefined" &&
      typeof AbortSignal.timeout === "function"
    ) {
      signal = AbortSignal.timeout(versionFetchTimeoutMs);
    } else if (typeof AbortController !== "undefined" && typeof resolvedSetTimeout === "function") {
      const controller = new AbortController();
      signal = controller.signal;
      timeoutId = resolvedSetTimeout(() => {
        controller.abort();
      }, versionFetchTimeoutMs);
    }
    try {
      const response = await fetchImpl(versionUrl, signal ? { cache: "no-store", signal } : { cache: "no-store" });
      if (!response?.ok) return { changed: false };
      const payload = await response.json();
      const version = typeof payload?.version === "string" ? payload.version.trim() : "";
      if (!version) return { changed: false };
      if (baselineVersion === null) {
        baselineVersion = version;
        dismissedPendingDesktopVersion = false;
        return { changed: false, version };
      }
      if (version === baselineVersion) {
        dismissedPendingDesktopVersion = false;
        let cleared = false;
        if (pendingReload && (pendingReload.version !== null || pendingReload.reason === "desktop-reload-blocked")) {
          clearIdleTimer();
          stopPolling();
          pendingReload = null;
          removeBanner();
          cleared = true;
        }
        return { changed: false, version, ...(cleared ? { cleared: true } : {}) };
      }
      if (dismissedPendingDesktopVersion) {
        dismissedVersion = version;
        dismissedPendingDesktopVersion = false;
        return { changed: false, version, dismissed: true };
      }
      if (version === dismissedVersion) {
        return { changed: false, version, dismissed: true };
      }
      if (pendingReload && !pendingReload.dismissed && pendingReload.version === version) {
        return { changed: true, version, alreadyShown: true };
      }
      requestReload(undefined, {
        reason: "new-version",
        autoReload: false,
        version,
      });
      return { changed: true, version };
    } catch {
      return { changed: false };
    } finally {
      if (timeoutId !== null && typeof clearTimeoutImpl === "function") {
        clearTimeoutImpl(timeoutId);
      }
      versionCheckInFlight = false;
    }
  }

  function startVersionPolling() {
    if (versionTimer !== null || typeof setIntervalImpl !== "function" || typeof fetchImpl !== "function") {
      return;
    }
    void checkForNewVersion({ force: true });
    versionTimer = setIntervalImpl(() => {
      void checkForNewVersion();
    }, versionPollIntervalMs);
    versionTimer?.unref?.();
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
    if (isBeforeUnloadBypassed()) return;
    const blockReason = getBlockReason();
    const desktop = isRunningInDesktop();
    // On standard web browsers, only guard unload while voice input is active
    // or the composer has unsent text/recent typing. On T3 Desktop (Electron),
    // always guard unload unless explicitly bypassed so pod-roll
    // reloadIgnoringCache() calls surface the manual "New version available"
    // popup instead of silently wiping the renderer. A second idle unload
    // within doubleUnloadWindowMs is allowed through so clicking Close /
    // menu Reload / Restore Default Frontend twice is never trapped.
    if (!blockReason && !desktop) return;
    if (desktop && !blockReason) {
      const currentNow = now();
      if (
        currentNow >= lastDesktopBlockedUnloadAt &&
        currentNow - lastDesktopBlockedUnloadAt <= doubleUnloadWindowMs
      ) {
        lastDesktopBlockedUnloadAt = -Infinity;
        return;
      }
      lastDesktopBlockedUnloadAt = currentNow;
    }
    event?.preventDefault?.();
    if (event && typeof event === "object") {
      event.returnValue = "";
    }
    if (desktop && !blockReason) {
      if (pendingReload && !pendingReload.dismissed) {
        renderBanner();
      } else if (!(pendingReload?.dismissed && pendingReload.version !== null && pendingReload.version === dismissedVersion)) {
        requestReload(undefined, {
          reason: "desktop-reload-blocked",
          autoReload: false,
        });
      }
      void checkForNewVersion();
    }
    return "";
  }

  function install() {
    if (installed) return;
    installed = true;
    const onBypassShortcutKeyDown = (event) => {
      if (isRunningInDesktop() && isExplicitReloadOrCloseShortcut(event)) {
        grantBeforeUnloadBypass();
      }
    };
    if (documentImpl?.addEventListener) {
      const onInput = (event) => noteUserActivity(event);
      const onKeyDown = (event) => {
        if (!windowImpl?.addEventListener && isRunningInDesktop() && isExplicitReloadOrCloseShortcut(event)) {
          grantBeforeUnloadBypass();
        }
        if (event?.metaKey || event?.ctrlKey || event?.altKey) return;
        noteUserActivity(event);
      };
      const onVisibilityChange = () => {
        if (enableVersionCheck && documentImpl.visibilityState === "visible") {
          void checkForNewVersion();
        }
      };
      documentImpl.addEventListener("input", onInput, true);
      documentImpl.addEventListener("keydown", onKeyDown, true);
      documentImpl.addEventListener("visibilitychange", onVisibilityChange);
      cleanups.push(() => {
        documentImpl.removeEventListener?.("input", onInput, true);
        documentImpl.removeEventListener?.("keydown", onKeyDown, true);
        documentImpl.removeEventListener?.("visibilitychange", onVisibilityChange);
      });
    }
    if (windowImpl?.addEventListener) {
      windowImpl.addEventListener("keydown", onBypassShortcutKeyDown, true);
      windowImpl.addEventListener("beforeunload", handleBeforeUnload);
      cleanups.push(() => {
        windowImpl.removeEventListener?.("keydown", onBypassShortcutKeyDown, true);
        windowImpl.removeEventListener?.("beforeunload", handleBeforeUnload);
      });
    }
    if (enableVersionCheck) {
      startVersionPolling();
    }
  }

  function uninstall() {
    installed = false;
    clearIdleTimer();
    stopPolling();
    stopVersionPolling();
    revokeBeforeUnloadBypass();
    lastDesktopBlockedUnloadAt = -Infinity;
    dismissedPendingDesktopVersion = false;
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
    checkForNewVersion,
    startVersionPolling,
    stopVersionPolling,
    handleBeforeUnload,
  };
}

let sharedGuard = null;

export function getSharedReloadGuard() {
  if (!sharedGuard) {
    sharedGuard = createReloadGuard({ enableVersionCheck: true });
    sharedGuard.install();
  }
  return sharedGuard;
}

export function guardedReload(run, options) {
  return getSharedReloadGuard().requestReload(run, options);
}
