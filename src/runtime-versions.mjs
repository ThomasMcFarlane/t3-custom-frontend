/**
 * Shared runtime-versions store and UI helpers (mo-eqr79r).
 *
 * Fetches GET /api/runtime-versions (Tailscale-only, no auth/custom headers)
 * every 60s while document.visibilityState !== "hidden", deduplicates in-flight
 * requests, and degrades silently on 404/5xx/offline.
 */

export const RUNTIME_VERSIONS_PATH = "/api/runtime-versions";
export const RUNTIME_VERSIONS_POLL_INTERVAL_MS = 60_000;
export const SHORT_DIGEST_HEX_LEN = 12;

const COMPONENT_LABELS = Object.freeze({
  agentRuntimeDigest: "Pod image",
  agentGuard: "agent-guard",
  ais: ".ais",
  cli: "CLI",
});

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
  if (typeof digest !== "string") return null;
  const trimmed = digest.trim();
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
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^[a-fA-F0-9]{13,}$/.test(trimmed)) {
    return trimmed.slice(0, Math.min(maxLen, 12)).toLowerCase();
  }
  return trimmed;
}

/**
 * Return a human-readable label for an outdated component key.
 */
export function formatComponentLabel(key) {
  if (typeof key !== "string" || !key) return "";
  return COMPONENT_LABELS[key] ?? key;
}

/**
 * Format a provider CLI entry as "<name> <version>" (or whichever side is present).
 */
export function formatCliVersion(cli) {
  if (!cli || typeof cli !== "object") return null;
  const name = typeof cli.name === "string" ? cli.name.trim() : "";
  const version = typeof cli.version === "string" ? cli.version.trim() : "";
  if (name && version) return `${name} ${version}`;
  if (name) return name;
  if (version) return version;
  return null;
}

/**
 * Compare a thread entry against latest and return structured outdated info.
 */
export function getRuntimeStatus(entry, latest = null) {
  if (!entry || typeof entry !== "object") return null;
  const outdatedSet = new Set(
    Array.isArray(entry.outdatedComponents)
      ? entry.outdatedComponents.filter((k) => typeof k === "string" && k.length > 0)
      : [],
  );

  if (latest && typeof latest === "object") {
    if (
      latest.agentRuntimeDigest &&
      entry.agentRuntimeDigest &&
      entry.agentRuntimeDigest !== latest.agentRuntimeDigest
    ) {
      outdatedSet.add("agentRuntimeDigest");
    }
    if (latest.agentGuard && entry.agentGuard && entry.agentGuard !== latest.agentGuard) {
      outdatedSet.add("agentGuard");
    }
    if (latest.ais && entry.ais && entry.ais !== latest.ais) {
      outdatedSet.add("ais");
    }
    const cliName = entry.cli && typeof entry.cli.name === "string" ? entry.cli.name : null;
    const latestCliVersion = cliName && latest.clis && typeof latest.clis === "object"
      ? latest.clis[cliName]
      : null;
    if (latestCliVersion && entry.cli?.version && entry.cli.version !== latestCliVersion) {
      outdatedSet.add("cli");
    }
  }

  const outdatedComponents = [...outdatedSet];
  const restartRequired = Boolean(entry.restartRequired);
  const updateAvailable = Boolean(entry.updateAvailable || outdatedComponents.length > 0 || restartRequired);

  let state = "current";
  let label = "Up to date";
  if (restartRequired) {
    state = "restart";
    label = "Restart required";
  } else if (updateAvailable) {
    state = "update";
    label = "Update available";
  }

  return {
    state,
    label,
    updateAvailable,
    restartRequired,
    outdatedComponents,
  };
}

/**
 * Normalize raw API JSON safely. Returns null if payload shape is invalid.
 */
export function normalizeRuntimeVersionsPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const threads = raw.threads && typeof raw.threads === "object" && !Array.isArray(raw.threads)
    ? raw.threads
    : null;
  if (!threads) return null;
  const latest = raw.latest && typeof raw.latest === "object" && !Array.isArray(raw.latest)
    ? raw.latest
    : null;
  return { latest, threads };
}

/**
 * Format an ISO timestamp as a compact local/UTC string for display.
 */
export function formatStartedAt(isoString) {
  if (typeof isoString !== "string" || !isoString.trim()) return null;
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return isoString.trim();
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return isoString.trim();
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
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
} = {}) {
  let snapshot = null;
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

  async function refresh() {
    if (inFlight) return inFlight;
    if (!fetchImpl) return snapshot;
    const url = resolveRuntimeVersionsUrl(win);
    if (!url) return snapshot;

    inFlight = (async () => {
      try {
        // Simple CORS GET with no custom headers or credentials.
        const response = await fetchImpl(url);
        if (!response || !response.ok) return snapshot;
        const json = await response.json();
        const normalized = normalizeRuntimeVersionsPayload(json);
        if (!normalized) return snapshot;
        snapshot = normalized;
        notify();
        return snapshot;
      } catch {
        // Degrade silently on 404/5xx/offline/parse errors.
        return snapshot;
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  function onVisibilityChange() {
    if (!isHidden() && listeners.size > 0) {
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
    if (!isHidden()) {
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

function renderStatusBadge(jsx, status, compact = false) {
  const state = status?.state ?? "current";
  const label = status?.label ?? "Up to date";
  const cls = compact
    ? `t3-rt-badge t3-rt-badge--compact t3-rt-badge--${state}`
    : `t3-rt-badge t3-rt-badge--${state}`;
  return jsx("span", {
    className: cls,
    "data-t3-runtime-status": state,
    children: [
      jsx("span", { className: "t3-rt-dot", "aria-hidden": true }),
      jsx("span", { className: "t3-rt-badge-label", children: label }),
    ],
  });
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
          jsx("span", { className: "t3-rt-tooltip-title", children: "Runtime" }),
          renderStatusBadge(jsx, status, true),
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
      jsx("span", { className: "t3-rt-row-label", children: label }),
      jsxs("span", {
        className: "t3-rt-row-value",
        title: latestHint ? `${fullTitle} (latest: ${latestHint})` : fullTitle,
        children: [
          jsx("span", { className: "t3-rt-row-code", children: value }),
          outdated && latestHint
            ? jsx("span", { className: "t3-rt-row-latest", children: `→ ${latestHint}` })
            : null,
        ],
      }),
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
  const cliName = thread.cli && typeof thread.cli.name === "string" ? thread.cli.name.trim() : null;
  const latestCli = cliName && latest?.clis && typeof latest.clis[cliName] === "string"
    ? latest.clis[cliName].trim()
    : null;
  const shortAis = formatShortVersion(thread.ais);
  const latestAis = latest ? formatShortVersion(latest.ais) : null;
  const startedLabel = formatStartedAt(thread.podStartedAt);

  const outdatedSummary = status && status.outdatedComponents.length > 0
    ? `Outdated: ${status.outdatedComponents.map(formatComponentLabel).join(", ")}`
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
      outdated: outdatedSet.has("cli"),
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
          renderStatusBadge(jsx, status, false),
          outdatedSummary
            ? jsx("span", { className: "t3-rt-outdated-summary", title: outdatedSummary, children: outdatedSummary })
            : null,
        ],
      }),
      jsx("div", { className: "t3-rt-rows", children: rows }),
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
