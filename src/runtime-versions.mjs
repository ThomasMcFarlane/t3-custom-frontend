/**
 * Shared runtime-versions store and UI helpers (mo-eqr79r).
 *
 * Fetches GET /api/runtime-versions (Tailscale-only, no auth/custom headers)
 * every 60s while document.visibilityState !== "hidden", deduplicates in-flight
 * requests, and degrades silently on 404/5xx/offline.
 */

export const RUNTIME_VERSIONS_PATH = "/api/runtime-versions";
export const RUNTIME_VERSIONS_POLL_INTERVAL_MS = 60_000;
export const RUNTIME_VERSIONS_FAILURE_BACKOFF_MS = 15_000;
export const RUNTIME_VERSIONS_FETCH_TIMEOUT_MS = 12_000;
export const RUNTIME_VERSIONS_MAX_CONSECUTIVE_FAILURES = 3;
export const SHORT_DIGEST_HEX_LEN = 12;

const COMPONENT_LABELS = Object.freeze({
  agentRuntimeDigest: "Pod image",
  agentGuard: "agent-guard",
  ais: ".ais",
  cli: "CLI",
});

function nonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Resolve the HTTP origin for /api/runtime-versions.
 * - On web origins (https://t3.dynacom.dev, https://t3.*.dynacom.dev, http://*): same-origin.
 * - On T3 Desktop (t3code://app): reuse window.desktopBridge.getLocalEnvironmentBootstraps()
 *   primary entry httpBaseUrl (same source as upstream 0.1.17 KZt/GZt).
 */
export function resolveRuntimeVersionsUrl(win = typeof window !== "undefined" ? window : null) {
  if (!win) return null;
  try {
    const loc = win.location;
    if (loc && (loc.protocol === "http:" || loc.protocol === "https:")) {
      return RUNTIME_VERSIONS_PATH;
    }
    const bootstraps = typeof win.desktopBridge?.getLocalEnvironmentBootstraps === "function"
      ? win.desktopBridge.getLocalEnvironmentBootstraps()
      : [];
    const primary = Array.isArray(bootstraps)
      ? bootstraps.find((entry) => entry && entry.id === "primary" && typeof entry.httpBaseUrl === "string" && entry.httpBaseUrl.trim())
      : null;
    if (primary) {
      const parsed = new URL(primary.httpBaseUrl.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        parsed.pathname = RUNTIME_VERSIONS_PATH;
        parsed.search = "";
        parsed.hash = "";
        return parsed.toString();
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Format a sha256:... image digest to 12 hex characters (e.g. "sha256:abcdef012345..." -> "abcdef012345").
 */
export function formatShortDigest(digest, hexLen = SHORT_DIGEST_HEX_LEN) {
  const trimmed = nonEmptyString(digest);
  if (!trimmed) return null;
  const match = /^sha256:([a-fA-F0-9]+)$/.exec(trimmed);
  if (match) {
    return match[1].slice(0, hexLen).toLowerCase();
  }
  return trimmed.slice(0, hexLen);
}

/**
 * Format a git SHA or version string compactly.
 */
export function formatShortVersion(value, maxLen = 12) {
  const trimmed = nonEmptyString(value);
  if (!trimmed) return null;
  if (/^[a-fA-F0-9]{13,}$/.test(trimmed)) {
    return trimmed.slice(0, Math.min(maxLen, 12)).toLowerCase();
  }
  return trimmed;
}

/**
 * Return true if a component key represents a CLI (either "cli" or "cli:<name>").
 */
export function isCliComponentKey(key) {
  return typeof key === "string" && (key === "cli" || key.startsWith("cli:"));
}

/**
 * Return a human-readable label for an outdated component key.
 */
export function formatComponentLabel(key) {
  const trimmed = nonEmptyString(key);
  if (!trimmed) return "";
  if (isCliComponentKey(trimmed)) {
    const name = trimmed.startsWith("cli:") ? trimmed.slice(4).trim() : "";
    return name ? `${name} CLI` : "CLI";
  }
  return Object.hasOwn(COMPONENT_LABELS, trimmed) ? COMPONENT_LABELS[trimmed] : trimmed;
}

/**
 * Format a provider CLI entry as "<name> <version>" (or whichever side is present).
 */
export function formatCliVersion(cli) {
  if (!isPlainObject(cli)) return null;
  const name = nonEmptyString(cli.name);
  const version = nonEmptyString(cli.version);
  if (name && version) return `${name} ${version}`;
  if (name) return name;
  if (version) return version;
  return null;
}

function hasComparableComponent(entry, latest) {
  if (!isPlainObject(entry) || !isPlainObject(latest)) return false;
  if (nonEmptyString(entry.agentRuntimeDigest) && nonEmptyString(latest.agentRuntimeDigest)) {
    return true;
  }
  if (nonEmptyString(entry.agentGuard) && nonEmptyString(latest.agentGuard)) {
    return true;
  }
  if (nonEmptyString(entry.ais) && nonEmptyString(latest.ais)) {
    return true;
  }
  if (isPlainObject(entry.cli) && isPlainObject(latest.clis)) {
    const cliName = nonEmptyString(entry.cli.name);
    const cliVersion = nonEmptyString(entry.cli.version);
    if (cliName && cliVersion && Object.hasOwn(latest.clis, cliName) && nonEmptyString(latest.clis[cliName])) {
      return true;
    }
  }
  return false;
}

/**
 * Compute status purely from server-provided updateAvailable, restartRequired,
 * and outdatedComponents (no client-side version string comparison).
 */
export function getRuntimeStatus(entry, latest = null) {
  if (!isPlainObject(entry)) return null;
  const outdatedSet = new Set(
    Array.isArray(entry.outdatedComponents)
      ? entry.outdatedComponents.map(nonEmptyString).filter(Boolean)
      : [],
  );

  const outdatedComponents = [...outdatedSet];
  const restartRequired = Boolean(entry.restartRequired);
  const updateAvailable = Boolean(entry.updateAvailable);

  if (restartRequired) {
    return {
      state: "restart",
      label: "Restart required",
      updateAvailable: true,
      restartRequired: true,
      outdatedComponents,
    };
  }
  if (updateAvailable || outdatedComponents.length > 0) {
    return {
      state: "update",
      label: "Update available",
      updateAvailable: true,
      restartRequired: false,
      outdatedComponents,
    };
  }
  if (!hasComparableComponent(entry, latest)) {
    return {
      state: "unknown",
      label: "Unknown",
      updateAvailable: false,
      restartRequired: false,
      outdatedComponents,
    };
  }
  return {
    state: "current",
    label: "Up to date",
    updateAvailable: false,
    restartRequired: false,
    outdatedComponents,
  };
}

function normalizeCliEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const name = nonEmptyString(raw.name);
  const version = nonEmptyString(raw.version);
  if (!name && !version) return null;
  return { name, version };
}

function normalizeLatest(raw) {
  if (!isPlainObject(raw)) return null;
  const clis = Object.create(null);
  if (isPlainObject(raw.clis)) {
    for (const key of Object.keys(raw.clis)) {
      const value = nonEmptyString(raw.clis[key]);
      if (value) {
        clis[key] = value;
      }
    }
  }
  return {
    agentRuntimeDigest: nonEmptyString(raw.agentRuntimeDigest),
    agentGuard: nonEmptyString(raw.agentGuard),
    ais: nonEmptyString(raw.ais),
    clis,
    updatedAt: nonEmptyString(raw.updatedAt),
  };
}

function normalizeThreadEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const outdatedComponents = Array.isArray(raw.outdatedComponents)
    ? raw.outdatedComponents.map(nonEmptyString).filter(Boolean)
    : [];
  return {
    podName: nonEmptyString(raw.podName),
    node: nonEmptyString(raw.node),
    environmentId: nonEmptyString(raw.environmentId),
    provider: nonEmptyString(raw.provider),
    podStartedAt: nonEmptyString(raw.podStartedAt),
    agentRuntimeDigest: nonEmptyString(raw.agentRuntimeDigest),
    agentGuard: nonEmptyString(raw.agentGuard),
    ais: nonEmptyString(raw.ais),
    cli: normalizeCliEntry(raw.cli),
    updateAvailable: raw.updateAvailable === true,
    restartRequired: raw.restartRequired === true,
    outdatedComponents,
  };
}

/**
 * Normalize and strictly type-validate raw API JSON.
 * Returns null if the top-level payload or threads map is invalid.
 */
export function normalizeRuntimeVersionsPayload(raw) {
  if (!isPlainObject(raw)) return null;
  if (!isPlainObject(raw.threads)) return null;
  const threads = Object.create(null);
  for (const threadId of Object.keys(raw.threads)) {
    const normalized = normalizeThreadEntry(raw.threads[threadId]);
    if (normalized) {
      threads[threadId] = normalized;
    }
  }
  return {
    latest: normalizeLatest(raw.latest),
    threads,
  };
}

/**
 * Format an ISO timestamp as a compact local/UTC string for display.
 */
export function formatStartedAt(isoString) {
  const trimmed = nonEmptyString(isoString);
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return trimmed;
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return trimmed;
  }
}

/**
 * Build a singleton runtime-versions store.
 */
export function createRuntimeVersionsStore({
  fetchImpl = typeof globalThis.fetch === "function" ? (...args) => globalThis.fetch(...args) : null,
  win = typeof window !== "undefined" ? window : null,
  doc = typeof document !== "undefined" ? document : null,
  pollIntervalMs = RUNTIME_VERSIONS_POLL_INTERVAL_MS,
  failureBackoffMs = RUNTIME_VERSIONS_FAILURE_BACKOFF_MS,
  fetchTimeoutMs = RUNTIME_VERSIONS_FETCH_TIMEOUT_MS,
  maxConsecutiveFailures = RUNTIME_VERSIONS_MAX_CONSECUTIVE_FAILURES,
  nowImpl = () => Date.now(),
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
} = {}) {
  let snapshot = null;
  let lastSuccessAt = 0;
  let lastAttemptAt = 0;
  let consecutiveFailures = 0;
  let inFlight = null;
  let timer = null;
  let visibilityBound = false;
  const listeners = new Set();

  function notify() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Never break polling loop on subscriber errors.
      }
    }
  }

  function isHidden() {
    return Boolean(doc && doc.visibilityState === "hidden");
  }

  function isSnapshotFresh() {
    const now = nowImpl();
    if (snapshot && pollIntervalMs > 0 && now - lastSuccessAt < pollIntervalMs) {
      return true;
    }
    if (consecutiveFailures > 0 && failureBackoffMs > 0 && now - lastAttemptAt < failureBackoffMs) {
      return true;
    }
    return false;
  }

  function recordFailure() {
    consecutiveFailures += 1;
    if (
      snapshot !== null
      && maxConsecutiveFailures > 0
      && consecutiveFailures >= maxConsecutiveFailures
    ) {
      snapshot = null;
      lastSuccessAt = 0;
      notify();
    }
  }

  async function refresh() {
    if (inFlight) return inFlight;
    if (!fetchImpl) return snapshot;
    const url = resolveRuntimeVersionsUrl(win);
    if (!url) return snapshot;

    lastAttemptAt = nowImpl();
    inFlight = (async () => {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      let timeoutId = null;
      try {
        if (controller && fetchTimeoutMs > 0 && typeof setTimeoutImpl === "function") {
          timeoutId = setTimeoutImpl(() => {
            try {
              controller.abort();
            } catch {
              // Ignore abort errors.
            }
          }, fetchTimeoutMs);
          if (timeoutId && typeof timeoutId.unref === "function") {
            timeoutId.unref();
          }
        }
        // Simple CORS GET with no custom headers or credentials.
        const response = controller
          ? await fetchImpl(url, { signal: controller.signal })
          : await fetchImpl(url);
        if (!response || !response.ok) {
          recordFailure();
          return snapshot;
        }
        const json = await response.json();
        const normalized = normalizeRuntimeVersionsPayload(json);
        if (!normalized) {
          recordFailure();
          return snapshot;
        }
        consecutiveFailures = 0;
        lastSuccessAt = nowImpl();
        snapshot = normalized;
        notify();
        return snapshot;
      } catch {
        // Degrade silently on 404/5xx/timeout/offline/parse errors.
        recordFailure();
        return snapshot;
      } finally {
        if (timeoutId !== null && typeof clearTimeoutImpl === "function") {
          clearTimeoutImpl(timeoutId);
        }
        inFlight = null;
      }
    })();

    return inFlight;
  }

  function onVisibilityChange() {
    if (!isHidden() && listeners.size > 0 && !isSnapshotFresh()) {
      void refresh();
    }
  }

  function startPolling() {
    if (timer === null && pollIntervalMs > 0 && typeof setIntervalImpl === "function") {
      timer = setIntervalImpl(() => {
        if (!isHidden() && listeners.size > 0) {
          void refresh();
        }
      }, pollIntervalMs);
      if (timer && typeof timer.unref === "function") {
        timer.unref();
      }
    }
    if (!visibilityBound && doc && typeof doc.addEventListener === "function") {
      doc.addEventListener("visibilitychange", onVisibilityChange);
      visibilityBound = true;
    }
    if (!isHidden() && !isSnapshotFresh()) {
      void refresh();
    }
  }

  function stopPolling() {
    if (timer !== null && typeof clearIntervalImpl === "function") {
      clearIntervalImpl(timer);
      timer = null;
    }
    if (visibilityBound && doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      visibilityBound = false;
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    if (listeners.size === 1) {
      startPolling();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        stopPolling();
      }
    };
  }

  function getSnapshot() {
    return snapshot;
  }

  function getThreadEntry(threadId) {
    if (!threadId || !snapshot || !snapshot.threads) return null;
    const entry = Object.hasOwn(snapshot.threads, threadId) ? snapshot.threads[threadId] : null;
    if (!entry || typeof entry !== "object") return null;
    return {
      thread: entry,
      latest: snapshot.latest,
      status: getRuntimeStatus(entry, snapshot.latest),
    };
  }

  return {
    subscribe,
    getSnapshot,
    getThreadEntry,
    refresh,
    stop: stopPolling,
  };
}

let sharedStore = null;

export function getRuntimeVersionsStore() {
  if (!sharedStore) {
    sharedStore = createRuntimeVersionsStore();
  }
  return sharedStore;
}

/**
 * React hook returning { thread, latest, status } for threadId, or null.
 * Uses React.useSyncExternalStore when passed React namespace.
 */
export function useThreadRuntimeVersion(React, threadId) {
  const store = getRuntimeVersionsStore();
  const snapshot = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    () => null,
  );
  if (!threadId || !snapshot || !snapshot.threads) return null;
  const entry = Object.hasOwn(snapshot.threads, threadId) ? snapshot.threads[threadId] : null;
  if (!entry || typeof entry !== "object") return null;
  return {
    thread: entry,
    latest: snapshot.latest,
    status: getRuntimeStatus(entry, snapshot.latest),
  };
}

function renderStatusBadge(jsx, status, compact = false, key = undefined) {
  const state = status?.state ?? "unknown";
  const label = status?.label ?? "Unknown";
  const cls = compact
    ? `t3-rt-badge t3-rt-badge--compact t3-rt-badge--${state}`
    : `t3-rt-badge t3-rt-badge--${state}`;
  return jsx("span", {
    className: cls,
    "data-t3-runtime-status": state,
    children: [
      jsx("span", { className: "t3-rt-dot", "aria-hidden": true }, "dot"),
      jsx("span", { className: "t3-rt-badge-label", children: label }, "label"),
    ],
  }, key);
}

function isCliOutdated(outdatedSet, cliName) {
  if (outdatedSet.has("cli")) return true;
  if (cliName && outdatedSet.has(`cli:${cliName}`)) return true;
  for (const key of outdatedSet) {
    if (key.startsWith("cli:") && !cliName) return true;
  }
  return false;
}

function deduplicateOutdatedLabels(outdatedComponents) {
  const labels = [];
  const seen = new Set();
  for (const key of outdatedComponents) {
    const label = formatComponentLabel(key);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

function renderTooltipSummary(React, jsx, threadId) {
  const info = useThreadRuntimeVersion(React, threadId);
  if (!info) return null;
  const { thread, status } = info;
  const shortDigest = formatShortDigest(thread.agentRuntimeDigest);
  const shortGuard = formatShortVersion(thread.agentGuard);
  const cliText = formatCliVersion(thread.cli);
  const shortAis = formatShortVersion(thread.ais);
  if (!shortDigest && !shortGuard && !cliText && !shortAis) return null;

  const chips = [];
  if (shortDigest) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `Pod image: ${thread.agentRuntimeDigest}`,
      children: `img ${shortDigest}`,
    }, "img"));
  }
  if (shortGuard) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `agent-guard: ${thread.agentGuard}`,
      children: `guard ${shortGuard}`,
    }, "guard"));
  }
  if (cliText) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `CLI: ${cliText}`,
      children: cliText,
    }, "cli"));
  }
  if (shortAis) {
    chips.push(jsx("span", {
      className: "t3-rt-tip-chip",
      title: `.ais: ${thread.ais}`,
      children: `.ais ${shortAis}`,
    }, "ais"));
  }

  return jsx("div", {
    className: "t3-rt-tooltip",
    "data-t3-runtime-tooltip": threadId,
    children: [
      jsx("div", {
        className: "t3-rt-tooltip-header",
        children: [
          jsx("span", { className: "t3-rt-tooltip-title", children: "Runtime" }, "title"),
          renderStatusBadge(jsx, status, true, "badge"),
        ],
      }, "hdr"),
      jsx("div", {
        className: "t3-rt-tooltip-chips",
        children: chips,
      }, "chips"),
    ],
  });
}

function renderVersionRow(jsx, jsxs, key, label, value, { title, outdated, latestHint } = {}) {
  if (!value) return null;
  const fullTitle = title || value;
  return jsxs("div", {
    className: `t3-rt-row${outdated ? " t3-rt-row--outdated" : ""}`,
    children: [
      jsx("span", { className: "t3-rt-row-label", children: label }, "lbl"),
      jsxs("span", {
        className: "t3-rt-row-value",
        title: latestHint ? `${fullTitle} (latest: ${latestHint})` : fullTitle,
        children: [
          jsx("span", { className: "t3-rt-row-code", children: value }, "code"),
          outdated && latestHint
            ? jsx("span", { className: "t3-rt-row-latest", children: `→ ${latestHint}` }, "latest")
            : null,
        ],
      }, "val"),
    ],
  }, key);
}

function renderDetailsSection(React, jsx, jsxs, SectionComp, threadId) {
  const info = useThreadRuntimeVersion(React, threadId);
  if (!info) return null;
  const { thread, latest, status } = info;
  const outdatedSet = new Set(status?.outdatedComponents ?? []);

  const shortDigest = formatShortDigest(thread.agentRuntimeDigest);
  const latestDigest = latest ? formatShortDigest(latest.agentRuntimeDigest) : null;
  const shortGuard = formatShortVersion(thread.agentGuard);
  const latestGuard = latest ? formatShortVersion(latest.agentGuard) : null;
  const cliText = formatCliVersion(thread.cli);
  const cliName = thread.cli ? nonEmptyString(thread.cli.name) : null;
  const latestCli = cliName && latest?.clis && Object.hasOwn(latest.clis, cliName)
    ? nonEmptyString(latest.clis[cliName])
    : null;
  const shortAis = formatShortVersion(thread.ais);
  const latestAis = latest ? formatShortVersion(latest.ais) : null;
  const startedLabel = formatStartedAt(thread.podStartedAt);

  const outdatedLabels = status ? deduplicateOutdatedLabels(status.outdatedComponents) : [];
  const outdatedSummary = outdatedLabels.length > 0
    ? `Outdated: ${outdatedLabels.join(", ")}`
    : null;

  const rows = [
    renderVersionRow(jsx, jsxs, "image", "Pod image", shortDigest, {
      title: thread.agentRuntimeDigest,
      outdated: outdatedSet.has("agentRuntimeDigest"),
      latestHint: latestDigest,
    }),
    renderVersionRow(jsx, jsxs, "guard", "agent-guard", shortGuard, {
      title: thread.agentGuard,
      outdated: outdatedSet.has("agentGuard"),
      latestHint: latestGuard,
    }),
    renderVersionRow(jsx, jsxs, "cli", "CLI", cliText, {
      title: cliText,
      outdated: isCliOutdated(outdatedSet, cliName),
      latestHint: latestCli,
    }),
    renderVersionRow(jsx, jsxs, "ais", ".ais", shortAis, {
      title: thread.ais,
      outdated: outdatedSet.has("ais"),
      latestHint: latestAis,
    }),
    renderVersionRow(jsx, jsxs, "pod", "Pod", thread.podName, { title: thread.podName }),
    renderVersionRow(jsx, jsxs, "node", "Node", thread.node, { title: thread.node }),
    renderVersionRow(jsx, jsxs, "started", "Started", startedLabel, { title: thread.podStartedAt }),
  ].filter(Boolean);

  if (rows.length === 0) return null;

  const body = jsxs("div", {
    className: "t3-rt-details",
    "data-t3-runtime-details": threadId,
    children: [
      jsxs("div", {
        className: "t3-rt-details-status",
        children: [
          renderStatusBadge(jsx, status, false, "badge"),
          outdatedSummary
            ? jsx("span", { className: "t3-rt-outdated-summary", title: outdatedSummary, children: outdatedSummary }, "summary")
            : null,
        ],
      }, "status"),
      jsx("div", { className: "t3-rt-rows", children: rows }, "rows"),
    ],
  });

  if (SectionComp) {
    return jsx(SectionComp, {
      headingId: "thread-details-runtime-heading",
      title: "Runtime",
      showHeading: true,
      "data-thread-details-compact-rows": true,
      children: body,
    });
  }
  return body;
}

/**
 * Factory for the sidebar hover tooltip component.
 */
export function createRuntimeTooltipComponent(React, jsx) {
  return function RuntimeTooltipSummary(props) {
    return renderTooltipSummary(React, jsx, props?.threadId ?? null);
  };
}

/**
 * Factory for the Thread Details Runtime section component.
 */
export function createRuntimeDetailsComponent(React, jsx, jsxs, SectionComp) {
  return function RuntimeDetailsSection(props) {
    return renderDetailsSection(React, jsx, jsxs, SectionComp, props?.threadId ?? null);
  };
}
