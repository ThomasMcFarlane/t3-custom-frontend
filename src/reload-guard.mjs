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
export const MOBILE_FALLBACK_BREAKPOINT_PX = 768;
export const SIDEBAR_MIN_WIDTH_PX = 140;
export const SIDEBAR_MIN_HEIGHT_PX = 120;
export const SIDEBAR_ANCHOR_INSET_PX = 8;
export const FLOATING_EDGE_INSET_PX = 12;
const SVG_NS = "http://www.w3.org/2000/svg";
const SIDEBAR_SELECTOR_CANDIDATES = Object.freeze([
  '[data-slot="sidebar"][data-side="left"]',
  '[data-slot="sidebar"]',
  "[data-app-sidebar]",
  "aside",
]);
const SIDEBAR_CONTAINER_SELECTOR = '[data-slot="sidebar-container"]';
const SIDEBAR_FOOTER_SELECTOR = '[data-slot="sidebar-footer"], [data-sidebar="footer"]';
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

function getElementRect(element) {
  if (!element || typeof element.getBoundingClientRect !== "function") return null;
  try {
    const rect = element.getBoundingClientRect();
    if (!rect) return null;
    const width = Number(rect.width);
    const height = Number(rect.height);
    const left = Number(rect.left);
    const top = Number(rect.top);
    const right = Number.isFinite(Number(rect.right)) ? Number(rect.right) : left + width;
    const bottom = Number.isFinite(Number(rect.bottom)) ? Number(rect.bottom) : top + height;
    if (![width, height, left, top, right, bottom].every(Number.isFinite)) return null;
    return { width, height, left, top, right, bottom };
  } catch {
    return null;
  }
}

function isElementVisuallyHidden(element, windowImpl = globalThis.window ?? null) {
  if (!element || isElementHiddenOrInert(element)) return true;
  if (typeof windowImpl?.getComputedStyle === "function") {
    try {
      const style = windowImpl.getComputedStyle(element);
      if (style) {
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
          return true;
        }
      }
    } catch {
      // Ignore computed style errors on detached or fake nodes.
    }
  }
  return false;
}

function isSidebarCollapsed(sidebarEl) {
  if (!sidebarEl) return true;
  if (typeof sidebarEl.getAttribute === "function") {
    if (sidebarEl.getAttribute("data-state") === "collapsed") return true;
  }
  const slotHost = typeof sidebarEl.closest === "function" ? sidebarEl.closest('[data-slot="sidebar"]') : null;
  if (slotHost && slotHost !== sidebarEl && typeof slotHost.getAttribute === "function") {
    if (slotHost.getAttribute("data-state") === "collapsed") return true;
  }
  return false;
}

export function findLeftSidebarAnchor(
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
) {
  if (!documentImpl) return null;
  const rawWidth = Number(windowImpl?.innerWidth ?? documentImpl?.documentElement?.clientWidth ?? 0);
  const rawHeight = Number(windowImpl?.innerHeight ?? documentImpl?.documentElement?.clientHeight ?? 0);
  const viewportWidth = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 0;
  const viewportHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 0;
  if (viewportWidth > 0 && viewportWidth <= MOBILE_FALLBACK_BREAKPOINT_PX) {
    return null;
  }

  for (const selector of SIDEBAR_SELECTOR_CANDIDATES) {
    let matches = null;
    try {
      if (typeof documentImpl.querySelectorAll === "function") {
        matches = documentImpl.querySelectorAll(selector);
      } else if (typeof documentImpl.querySelector === "function") {
        const single = documentImpl.querySelector(selector);
        matches = single ? [single] : [];
      }
    } catch {
      continue;
    }
    if (!matches) continue;
    for (const candidate of matches) {
      if (!candidate) continue;
      if (isSidebarCollapsed(candidate) || isElementVisuallyHidden(candidate, windowImpl)) continue;
      const containerEl =
        typeof candidate.querySelector === "function"
          ? candidate.querySelector(SIDEBAR_CONTAINER_SELECTOR) ?? candidate
          : candidate;
      if (containerEl !== candidate && isElementVisuallyHidden(containerEl, windowImpl)) continue;
      const rect = getElementRect(containerEl) ?? getElementRect(candidate);
      if (!rect) continue;
      if (rect.width < SIDEBAR_MIN_WIDTH_PX || rect.height < SIDEBAR_MIN_HEIGHT_PX) continue;
      if (rect.right <= 0) continue;
      if (viewportWidth > 0) {
        if (rect.left >= viewportWidth) continue;
        if (rect.left > Math.max(80, viewportWidth * 0.25)) continue;
      }
      if (viewportHeight > 0 && rect.bottom <= 0) continue;

      const footerEl =
        typeof candidate.querySelector === "function"
          ? candidate.querySelector(SIDEBAR_FOOTER_SELECTOR)
          : null;
      const footerVisible = footerEl && !isElementVisuallyHidden(footerEl, windowImpl);
      const footerRect = footerVisible ? getElementRect(footerEl) : null;
      const hasUsableFooter = Boolean(
        footerRect &&
          footerRect.height > 0 &&
          (viewportHeight === 0 || (footerRect.top < viewportHeight && footerRect.bottom > 0)),
      );

      const left = Math.max(SIDEBAR_ANCHOR_INSET_PX, Math.round(rect.left + SIDEBAR_ANCHOR_INSET_PX));
      const availableWidth =
        viewportWidth > 0
          ? Math.max(120, viewportWidth - left - FLOATING_EDGE_INSET_PX)
          : Math.round(rect.width - SIDEBAR_ANCHOR_INSET_PX * 2);
      const width = Math.max(
        120,
        Math.min(Math.round(rect.width - SIDEBAR_ANCHOR_INSET_PX * 2), availableWidth),
      );
      const anchorEdgeY = hasUsableFooter ? footerRect.top : rect.bottom;
      const rawBottom =
        viewportHeight > 0
          ? Math.round(viewportHeight - anchorEdgeY + SIDEBAR_ANCHOR_INSET_PX)
          : SIDEBAR_ANCHOR_INSET_PX;
      const bottom =
        viewportHeight > 0
          ? Math.min(Math.max(FLOATING_EDGE_INSET_PX, rawBottom), Math.max(FLOATING_EDGE_INSET_PX, viewportHeight - 100))
          : Math.max(FLOATING_EDGE_INSET_PX, rawBottom);

      return {
        docked: true,
        left,
        bottom,
        width,
        sidebarEl: candidate,
        containerEl,
        footerEl: hasUsableFooter ? footerEl : null,
      };
    }
  }
  return null;
}

function createSvgElement(documentImpl, tag, attrs = {}) {
  if (typeof documentImpl?.createElementNS !== "function") return null;
  const el = documentImpl.createElementNS(SVG_NS, tag);
  if (!el) return null;
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute?.(key, String(value));
  }
  return el;
}

export function createInfinityLogoElement(documentImpl = globalThis.document ?? null) {
  if (!documentImpl?.createElement) return null;
  const wrapper = documentImpl.createElement("div");
  wrapper.className = "t3-reload-guard-logo";
  wrapper.setAttribute?.("aria-hidden", "true");

  const svg = createSvgElement(documentImpl, "svg", {
    viewBox: "0 0 32 32",
    width: "28",
    height: "28",
    fill: "none",
    class: "t3-reload-guard-logo-svg",
  });
  if (!svg || !wrapper.appendChild) return wrapper;

  const defs = createSvgElement(documentImpl, "defs");
  const bgGrad = createSvgElement(documentImpl, "linearGradient", {
    id: "t3-rg-bg-grad",
    x1: "0",
    y1: "0",
    x2: "32",
    y2: "32",
    gradientUnits: "userSpaceOnUse",
  });
  if (bgGrad) {
    const s1 = createSvgElement(documentImpl, "stop", { offset: "0%", "stop-color": "#312e81" });
    const s2 = createSvgElement(documentImpl, "stop", { offset: "55%", "stop-color": "#1e1b4b" });
    const s3 = createSvgElement(documentImpl, "stop", { offset: "100%", "stop-color": "#0f172a" });
    if (s1) bgGrad.appendChild(s1);
    if (s2) bgGrad.appendChild(s2);
    if (s3) bgGrad.appendChild(s3);
    defs?.appendChild(bgGrad);
  }

  const infGrad = createSvgElement(documentImpl, "linearGradient", {
    id: "t3-rg-inf-grad",
    x1: "5",
    y1: "16",
    x2: "27",
    y2: "16",
    gradientUnits: "userSpaceOnUse",
  });
  if (infGrad) {
    const i1 = createSvgElement(documentImpl, "stop", { offset: "0%", "stop-color": "#38bdf8" });
    const i2 = createSvgElement(documentImpl, "stop", { offset: "50%", "stop-color": "#a78bfa" });
    const i3 = createSvgElement(documentImpl, "stop", { offset: "100%", "stop-color": "#f59e0b" });
    if (i1) infGrad.appendChild(i1);
    if (i2) infGrad.appendChild(i2);
    if (i3) infGrad.appendChild(i3);
    defs?.appendChild(infGrad);
  }

  if (defs) svg.appendChild(defs);

  const badge = createSvgElement(documentImpl, "rect", {
    x: "1",
    y: "1",
    width: "30",
    height: "30",
    rx: "8",
    fill: "url(#t3-rg-bg-grad)",
    stroke: "rgba(167, 139, 250, 0.45)",
    "stroke-width": "1",
  });
  if (badge) svg.appendChild(badge);

  // Subtle T3 glyph backdrop bar evoking the T3 Infinity emblem.
  const tBar = createSvgElement(documentImpl, "path", {
    d: "M8 9.2h7.2M11.6 9.2v12.8",
    stroke: "rgba(226, 232, 240, 0.35)",
    "stroke-width": "2.1",
    "stroke-linecap": "round",
  });
  if (tBar) svg.appendChild(tBar);

  const threeArc = createSvgElement(documentImpl, "path", {
    d: "M18.4 9.5h4.2c1.2 0 1.9.8 1.9 1.8 0 .9-.7 1.6-1.7 1.8 1.1.2 1.9 1 1.9 2.1 0 1.3-1 2.2-2.4 2.2h-2.5",
    stroke: "rgba(226, 232, 240, 0.3)",
    "stroke-width": "1.9",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  if (threeArc) svg.appendChild(threeArc);

  const infinityPathD =
    "M9.4 20.6c-2 0-3.4-1.5-3.4-3.3s1.4-3.3 3.4-3.3c2.4 0 4 2 6.6 3.3 2.6 1.3 4.2 3.3 6.6 3.3 2 0 3.4-1.5 3.4-3.3s-1.4-3.3-3.4-3.3c-2.4 0-4 2-6.6 3.3-2.6 1.3-4.2 3.3-6.6 3.3Z";

  const infBase = createSvgElement(documentImpl, "path", {
    d: infinityPathD,
    stroke: "url(#t3-rg-inf-grad)",
    "stroke-width": "2.4",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  if (infBase) svg.appendChild(infBase);

  const infShimmer = createSvgElement(documentImpl, "path", {
    d: infinityPathD,
    stroke: "#f8fafc",
    "stroke-width": "1.4",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    class: "t3-reload-guard-infinity-shimmer",
  });
  if (infShimmer) svg.appendChild(infShimmer);

  wrapper.appendChild(svg);
  return wrapper;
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
  let positionCleanups = [];
  let resizeObserver = null;
  let mutationObserver = null;
  let observedTargets = new Set();
  let positionRafId = null;
  let positionTimerId = null;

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

  function setBannerStyleProp(el, prop, value) {
    if (!el?.style) return;
    if (typeof el.style.setProperty === "function") {
      if (value === null || value === "") {
        if (typeof el.style.removeProperty === "function") {
          el.style.removeProperty(prop);
        } else {
          el.style.setProperty(prop, "");
        }
      } else {
        el.style.setProperty(prop, value);
      }
      return;
    }
    const camel = prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (value === null || value === "") {
      delete el.style[camel];
    } else {
      el.style[camel] = value;
    }
  }

  function syncObservedSidebarTargets(anchor) {
    if (!resizeObserver) return;
    const nextTargets = new Set();
    if (anchor?.sidebarEl) nextTargets.add(anchor.sidebarEl);
    if (anchor?.containerEl) nextTargets.add(anchor.containerEl);
    if (anchor?.footerEl) nextTargets.add(anchor.footerEl);
    for (const prev of observedTargets) {
      if (!nextTargets.has(prev)) {
        try {
          resizeObserver.unobserve?.(prev);
        } catch {
          // Ignore unobserve errors on detached nodes.
        }
      }
    }
    for (const next of nextTargets) {
      if (!observedTargets.has(next)) {
        try {
          resizeObserver.observe?.(next);
        } catch {
          // Ignore observe errors on unsupported targets.
        }
      }
    }
    observedTargets = nextTargets;
  }

  function updateBannerPosition() {
    if (!bannerEl) return null;
    const anchor = findLeftSidebarAnchor(documentImpl, windowImpl);
    syncObservedSidebarTargets(anchor);
    if (anchor?.docked) {
      bannerEl.setAttribute?.("data-placement", "sidebar");
      setBannerStyleProp(bannerEl, "left", `${anchor.left}px`);
      setBannerStyleProp(bannerEl, "bottom", `${anchor.bottom}px`);
      setBannerStyleProp(bannerEl, "width", `${anchor.width}px`);
      setBannerStyleProp(bannerEl, "right", "auto");
      setBannerStyleProp(bannerEl, "top", "auto");
      setBannerStyleProp(bannerEl, "max-width", `calc(100vw - ${FLOATING_EDGE_INSET_PX * 2}px)`);
    } else {
      bannerEl.setAttribute?.("data-placement", "floating");
      setBannerStyleProp(bannerEl, "left", "");
      setBannerStyleProp(bannerEl, "bottom", "");
      setBannerStyleProp(bannerEl, "width", "");
      setBannerStyleProp(bannerEl, "right", "");
      setBannerStyleProp(bannerEl, "top", "");
      setBannerStyleProp(bannerEl, "max-width", "");
    }
    return anchor;
  }

  function schedulePositionUpdate() {
    if (!bannerEl) return;
    if (typeof windowImpl?.requestAnimationFrame === "function") {
      if (positionRafId !== null) return;
      positionRafId = windowImpl.requestAnimationFrame(() => {
        positionRafId = null;
        updateBannerPosition();
      });
      return;
    }
    if (positionTimerId !== null || typeof resolvedSetTimeout !== "function") {
      if (positionTimerId === null) updateBannerPosition();
      return;
    }
    positionTimerId = resolvedSetTimeout(() => {
      positionTimerId = null;
      updateBannerPosition();
    }, 16);
    positionTimerId?.unref?.();
  }

  function stopPositionTracking() {
    if (positionRafId !== null) {
      try {
        windowImpl?.cancelAnimationFrame?.(positionRafId);
      } catch {
        // Ignore cancelAnimationFrame errors.
      }
      positionRafId = null;
    }
    if (positionTimerId !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(positionTimerId);
    }
    positionTimerId = null;
    if (resizeObserver) {
      try {
        resizeObserver.disconnect?.();
      } catch {
        // Ignore disconnect errors.
      }
      resizeObserver = null;
    }
    observedTargets.clear();
    if (mutationObserver) {
      try {
        mutationObserver.disconnect?.();
      } catch {
        // Ignore disconnect errors.
      }
      mutationObserver = null;
    }
    for (const cleanup of positionCleanups) {
      try {
        cleanup();
      } catch {
        // Ignore position cleanup errors.
      }
    }
    positionCleanups = [];
  }

  function startPositionTracking() {
    if (resizeObserver || mutationObserver || positionCleanups.length > 0) {
      updateBannerPosition();
      return;
    }
    const onResize = () => schedulePositionUpdate();
    if (windowImpl?.addEventListener) {
      windowImpl.addEventListener("resize", onResize, { passive: true });
      positionCleanups.push(() => {
        windowImpl.removeEventListener?.("resize", onResize, { passive: true });
      });
    }
    const ResizeObserverCtor = windowImpl?.ResizeObserver ?? globalThis.ResizeObserver;
    if (typeof ResizeObserverCtor === "function") {
      try {
        resizeObserver = new ResizeObserverCtor(() => {
          schedulePositionUpdate();
        });
      } catch {
        resizeObserver = null;
      }
    }
    const MutationObserverCtor = windowImpl?.MutationObserver ?? globalThis.MutationObserver;
    const rootTarget = documentImpl?.body ?? documentImpl?.documentElement ?? null;
    if (typeof MutationObserverCtor === "function" && rootTarget) {
      try {
        mutationObserver = new MutationObserverCtor(() => {
          schedulePositionUpdate();
        });
        mutationObserver.observe(rootTarget, {
          attributes: true,
          attributeFilter: ["data-state", "data-collapsible", "class", "style", "hidden", "aria-hidden"],
          childList: true,
          subtree: true,
        });
      } catch {
        mutationObserver = null;
      }
    }
    updateBannerPosition();
  }

  function removeBanner() {
    stopPositionTracking();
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

      const logoEl = createInfinityLogoElement(documentImpl);

      actionsEl.appendChild(reloadBtn);
      actionsEl.appendChild(dismissBtn);
      container.appendChild(copyEl);
      container.appendChild(actionsEl);
      if (logoEl) container.appendChild(logoEl);
      host.appendChild(container);
      bannerEl = container;
      bannerEl._titleEl = titleEl;
      bannerEl._messageEl = textEl;
      bannerEl._logoEl = logoEl;
      startPositionTracking();
    } else {
      if (bannerEl._messageEl && bannerEl._messageEl.textContent !== message) {
        bannerEl._messageEl.textContent = message;
      }
      updateBannerPosition();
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
    updateBannerPosition,
    hideBanner: removeBanner,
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
