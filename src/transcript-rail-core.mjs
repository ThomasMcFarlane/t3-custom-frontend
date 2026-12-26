// Layer 1: Pure, host-agnostic Ergon v6 scroll-rail data model, layout math,
// viewport band tracking, seen-state transitions, and bounded LRU marker cache.
//
// Zero T3 or Momento imports: reusable verbatim by Ergon or any transcript host.

export const SRC_STEP = 20;
export const DEFAULT_JUMP_OFFSET = 24;
export const MIN_RAIL_PANE_WIDTH = 520;
export const SEEN_BOTTOM_MARGIN_PX = 120;
export const MARKER_CACHE_STORAGE_KEY = "t3code:transcript-rail-markers:v1";
export const MARKER_CACHE_MAX_ENTRIES = 500;

export const ALLOWED_MARKER_STATES = Object.freeze(["needs", "new", "seen"]);
export const SRC_STATE_LABELS = Object.freeze({
  needs: "Needs you",
  new: "New",
  seen: "Last change",
});

export const SAFE_ICON_URL_PATTERN =
  /^(?:https?:\/\/|blob:|\/(?![\/\\])|data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,)/i;

const UNSAFE_ID_PATTERN = /[\u0000-\u001f\u007f]/;
const MONOGRAM_PALETTE = Object.freeze([
  "#2563eb",
  "#0891b2",
  "#059669",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#db2777",
  "#4f46e5",
]);

export function compactText(text, maxLength = 0) {
  const cleaned = String(text ?? "").replace(/\s+/g, " ").trim();
  if (maxLength > 0 && cleaned.length > maxLength) {
    return cleaned.slice(0, maxLength);
  }
  return cleaned;
}

export function isSafeIconUrl(url) {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || UNSAFE_ID_PATTERN.test(trimmed) || !SAFE_ICON_URL_PATTERN.test(trimmed)) {
    return false;
  }
  if (!trimmed.toLowerCase().startsWith("data:")) {
    const pathEnd = trimmed.search(/[?#]/);
    const pathOnly = pathEnd === -1 ? trimmed : trimmed.slice(0, pathEnd);
    const basename = pathOnly.slice(pathOnly.lastIndexOf("/") + 1).toLowerCase();
    if (basename === "project-favicon-missing") {
      return false;
    }
  }
  return true;
}

export function normaliseMarkerState(state) {
  if (typeof state !== "string") return "seen";
  const lower = state.trim().toLowerCase();
  if (lower === "needs" || lower === "needs_input") return "needs";
  if (lower === "new") return "new";
  return "seen";
}

export function normaliseTimelineMarker(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rawSourceId = typeof raw.sourceId === "string" ? raw.sourceId.trim() : "";
  if (!rawSourceId || rawSourceId.length > 256 || UNSAFE_ID_PATTERN.test(rawSourceId)) {
    return null;
  }
  const label = compactText(raw.label ?? rawSourceId, 120) || rawSourceId;
  const state = normaliseMarkerState(raw.state);
  const summary = compactText(raw.summary ?? "", 400);
  const timestamp = compactText(raw.timestamp ?? "", 64);
  const projectId =
    typeof raw.projectId === "string" &&
    raw.projectId.trim().length > 0 &&
    !UNSAFE_ID_PATTERN.test(raw.projectId)
      ? raw.projectId.trim().slice(0, 256)
      : null;
  const projectKey =
    typeof raw.projectKey === "string" && raw.projectKey.trim().length > 0
      ? raw.projectKey.trim().slice(0, 256)
      : null;
  const rawIconUrl = typeof raw.iconUrl === "string" ? raw.iconUrl.trim() : "";
  const iconUrl = isSafeIconUrl(rawIconUrl) ? rawIconUrl : null;
  return {
    sourceId: rawSourceId,
    label,
    state,
    summary,
    timestamp,
    projectId,
    projectKey,
    iconUrl,
  };
}

export function clampIndex(index, maxIndex) {
  if (maxIndex <= 0) return 0;
  return Math.max(0, Math.min(maxIndex, index));
}

export function lowerBound(items, predicate) {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (predicate(items[mid])) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * Collapse consecutive transcript entries into timeline turns and deduplicate
 * project source markers so only the latest turn per sourceId carries a badge.
 *
 * @param {Array<{
 *   id: string,
 *   rowIndex: number,
 *   role?: "user" | "assistant" | "anchor" | "other",
 *   text?: string,
 *   source?: {
 *     sourceId: string,
 *     label: string,
 *     state: "needs" | "new" | "seen",
 *     summary?: string,
 *     timestamp?: string,
 *     projectKey?: string | null,
 *     iconUrl?: string | null,
 *   } | null
 * }>} rawEntries
 * @param {Set<string>} [seenIds]
 */
export function buildRailModel(rawEntries, seenIds = new Set()) {
  const entries = Array.isArray(rawEntries) ? rawEntries : [];
  const seenSet = seenIds instanceof Set ? seenIds : new Set(seenIds ?? []);
  const rawTurns = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") continue;
    const rowIndex = Number.isInteger(entry.rowIndex) ? entry.rowIndex : i;
    const id = typeof entry.id === "string" && entry.id.length > 0 ? entry.id : `row-${rowIndex}`;
    const marker = entry.source ? normaliseTimelineMarker(entry.source) : null;

    if (marker) {
      rawTurns.push({
        id,
        rowIndex,
        projectAnchor: true,
        user: false,
        title: marker.label,
        reply: marker.summary,
        source: marker,
      });
      continue;
    }

    const role = entry.role ?? "other";
    const text = compactText(entry.text ?? "", 400);
    if (role === "user" || role === "anchor") {
      rawTurns.push({
        id,
        rowIndex,
        projectAnchor: role === "anchor",
        user: role === "user",
        title: text,
        reply: "",
        source: null,
      });
    } else if (role === "assistant") {
      const prev = rawTurns.length > 0 ? rawTurns[rawTurns.length - 1] : null;
      if (prev && !prev.projectAnchor) {
        if (text) prev.reply = text;
      } else if (text && rawTurns.length === 0) {
        // Thread starts with an assistant turn (no preceding user turn).
        rawTurns.push({
          id,
          rowIndex,
          projectAnchor: false,
          user: false,
          title: text,
          reply: "",
          source: null,
        });
      }
    }
  }

  // Deduplicate non-action source markers: keep every `needs` marker (allowing multiple
  // per project) plus the single latest turn per sourceId (without duplicating when the
  // latest turn is already `needs`).
  const latestBySource = new Map();
  for (let i = 0; i < rawTurns.length; i++) {
    const src = rawTurns[i].source;
    if (src) latestBySource.set(src.sourceId, i);
  }

  const turns = rawTurns.map((turn, index) => {
    if (turn.source) {
      const isLatest = latestBySource.get(turn.source.sourceId) === index;
      const effectiveState =
        turn.source.state === "new" && seenSet.has(turn.source.sourceId)
          ? "seen"
          : turn.source.state;
      const isNeeds = effectiveState === "needs";
      if (!isLatest && !isNeeds) {
        return {
          index,
          id: turn.id,
          rowIndex: turn.rowIndex,
          projectAnchor: false,
          user: false,
          title: turn.source.label || turn.title,
          reply: turn.source.summary || turn.reply,
          source: null,
        };
      }
      return {
        index,
        id: turn.id,
        rowIndex: turn.rowIndex,
        projectAnchor: true,
        user: false,
        title: turn.source.label,
        reply: turn.source.summary,
        source: {
          ...turn.source,
          state: effectiveState,
          isLatest,
        },
      };
    }
    return {
      index,
      id: turn.id,
      rowIndex: turn.rowIndex,
      projectAnchor: turn.projectAnchor,
      user: turn.user,
      title: turn.title,
      reply: turn.reply,
      source: null,
    };
  });

  const intervals = Math.max(0, turns.length - 1);
  const srcTurns = turns.filter((t) => t.source !== null);
  const naturalHeight = Math.max(intervals * 8, srcTurns.length * SRC_STEP);

  return {
    turns,
    intervals,
    srcTurns,
    naturalHeight,
  };
}

/**
 * Exact Ergon v6 bottom-up + top-down collision-avoidance clamp for project icons.
 *
 * @param {number[]} srcIndices Turn indices of project-icon turns (sorted ascending).
 * @param {number} intervals Total intervals (turns.length - 1).
 * @param {number} railHeight Rendered height of `.tl-marks` in pixels.
 * @param {number} [minStep=20] Minimum vertical distance between icon centres.
 * @returns {number[]} Rounded pixel top positions.
 */
export function computeIconPositions(srcIndices, intervals, railHeight, minStep = SRC_STEP) {
  if (!Array.isArray(srcIndices) || srcIndices.length === 0) return [];
  const safeIntervals = intervals > 0 ? intervals : 1;
  const h = Math.max(0, Number(railHeight) || 0);
  const step = Math.max(0, Number(minStep) || 0);
  const ys = srcIndices.map((idx) => (h * idx) / safeIntervals);

  for (let i = ys.length - 2; i >= 0; i--) {
    ys[i] = Math.min(ys[i], ys[i + 1] - step);
  }
  if (ys.length > 0 && ys[0] < 0) {
    ys[0] = 0;
    for (let i = 1; i < ys.length; i++) {
      ys[i] = Math.max(ys[i], ys[i - 1] + step);
    }
  }
  return ys.map((y) => Math.round(y));
}

/**
 * Compute the in-view turn band and active turn index from visible row bounds.
 *
 * @param {{ firstRow: number, endRow: number, firstCurrentRow?: number }} visibleRowRange
 * @param {Array<{ rowIndex: number }>} turns
 * @returns {{ bandStart: number, bandEnd: number, activeIndex: number }}
 */
export function computeViewportBand(visibleRowRange, turns) {
  if (!Array.isArray(turns) || turns.length === 0 || !visibleRowRange) {
    return { bandStart: 0, bandEnd: -1, activeIndex: -1 };
  }
  const firstRow = Number.isFinite(visibleRowRange.firstRow) ? visibleRowRange.firstRow : 0;
  const endRow = Number.isFinite(visibleRowRange.endRow) ? visibleRowRange.endRow : 0;
  const firstCurrentRow = Number.isFinite(visibleRowRange.firstCurrentRow)
    ? visibleRowRange.firstCurrentRow
    : firstRow;

  const bandStart = Math.max(0, lowerBound(turns, (t) => t.rowIndex > firstRow) - 1);
  const bandEnd = firstRow < endRow ? lowerBound(turns, (t) => t.rowIndex >= endRow) - 1 : -1;

  const firstCurrentTurn = lowerBound(turns, (t) => t.rowIndex >= firstCurrentRow);
  const current =
    turns[firstCurrentTurn]?.rowIndex < endRow ? firstCurrentTurn : firstCurrentTurn - 1;
  const activeIndex = clampIndex(current, turns.length - 1);

  return { bandStart, bandEnd, activeIndex };
}

/**
 * Resolve which `new` source turns transition to `seen`.
 * Never marks `new` items `seen` until the user has initiated scrolling/interaction.
 *
 * @param {{
 *   firstRow: number,
 *   endRow: number,
 *   seenEndRow?: number,
 *   viewportTop?: number,
 *   viewportBottom?: number,
 *   rowTops?: Map<number, number> | Record<number, number>
 * }} visibleRowRange
 * @param {Array<{ rowIndex: number, source: { sourceId: string, state: string } | null }>} srcTurns
 * @param {boolean} userMoved
 * @returns {string[]} sourceIds transitioning from `new` to `seen`.
 */
export function resolveSeenTransitions(visibleRowRange, srcTurns, userMoved) {
  if (!userMoved || !visibleRowRange || !Array.isArray(srcTurns) || srcTurns.length === 0) {
    return [];
  }

  const firstRow = Number.isFinite(visibleRowRange.firstRow) ? visibleRowRange.firstRow : 0;
  const endRow = Number.isFinite(visibleRowRange.endRow) ? visibleRowRange.endRow : 0;
  const seenEndRow = Number.isFinite(visibleRowRange.seenEndRow)
    ? visibleRowRange.seenEndRow
    : endRow;
  const hasGeometry =
    Number.isFinite(visibleRowRange.viewportTop) &&
    Number.isFinite(visibleRowRange.viewportBottom) &&
    visibleRowRange.rowTops != null;

  const transitions = [];
  for (const turn of srcTurns) {
    const src = turn?.source;
    if (!src || src.state !== "new") continue;

    if (hasGeometry) {
      const top =
        visibleRowRange.rowTops instanceof Map
          ? visibleRowRange.rowTops.get(turn.rowIndex)
          : visibleRowRange.rowTops[turn.rowIndex];
      if (Number.isFinite(top)) {
        if (
          top >= visibleRowRange.viewportTop &&
          top <= visibleRowRange.viewportBottom - SEEN_BOTTOM_MARGIN_PX
        ) {
          transitions.push(src.sourceId);
        }
        continue;
      }
    }

    if (turn.rowIndex >= firstRow && turn.rowIndex < seenEndRow) {
      transitions.push(src.sourceId);
    }
  }
  return transitions;
}

/**
 * Deterministic 16x16 monogram SVG fallback for projects without a favicon or iconUrl.
 */
export function generateMonogramSvg(label, size = 16) {
  const cleaned = compactText(label, 64) || "?";
  let hash = 2166136261;
  for (let i = 0; i < cleaned.length; i++) {
    hash ^= cleaned.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const color = MONOGRAM_PALETTE[Math.abs(hash) % MONOGRAM_PALETTE.length];
  const words = cleaned.split(/[\s/_-]+/).filter(Boolean);
  let initials;
  if (words.length >= 2) {
    initials = (words[0][0] + words[1][0]).toUpperCase();
  } else {
    initials = cleaned.slice(0, 2).toUpperCase();
  }
  const safeInitials = initials.replace(/[<>&"']/g, "");
  const fontSize = safeInitials.length > 1 ? Math.round(size * 0.48) : Math.round(size * 0.56);
  const y = Math.round(size * 0.68);
  const cx = size / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">` +
    `<rect width="${size}" height="${size}" rx="4" fill="${color}"/>` +
    `<text x="${cx}" y="${y}" text-anchor="middle" fill="#ffffff" font-family="system-ui, -apple-system, sans-serif" font-size="${fontSize}" font-weight="600">${safeInitials}</text>` +
    `</svg>`
  );
}

function getDefaultStorage() {
  try {
    const candidate = globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
    if (
      candidate &&
      typeof candidate.getItem === "function" &&
      typeof candidate.setItem === "function" &&
      typeof candidate.removeItem === "function"
    ) {
      return candidate;
    }
  } catch {
    // Storage unavailable in restricted runtimes.
  }
  return null;
}

/**
 * Bounded LRU cache persisted in localStorage keyed by `threadKey:rowId`.
 * Keeps timeline markers across LegendList row virtualization unmounts.
 */
export function createMarkerCache({
  storage = getDefaultStorage(),
  storageKey = MARKER_CACHE_STORAGE_KEY,
  maxEntries = MARKER_CACHE_MAX_ENTRIES,
} = {}) {
  const limit = Math.max(1, Math.floor(Number(maxEntries) || MARKER_CACHE_MAX_ENTRIES));
  const map = new Map();

  function hydrate() {
    if (!storage) return;
    let raw = null;
    try {
      raw = storage.getItem(storageKey);
    } catch {
      return;
    }
    if (typeof raw !== "string" || !raw.trim()) return;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.entries)) return;
    for (const pair of parsed.entries) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [key, rawVal] = pair;
      if (typeof key !== "string" || !key.trim()) continue;
      const marker = normaliseTimelineMarker(rawVal);
      if (!marker) continue;
      map.delete(key);
      map.set(key, marker);
      if (map.size > limit) {
        const oldestKey = map.keys().next().value;
        if (oldestKey !== undefined) map.delete(oldestKey);
      }
    }
  }

  function persist() {
    if (!storage) return;
    if (map.size === 0) {
      try {
        storage.removeItem(storageKey);
      } catch {
        // Ignore storage errors.
      }
      return;
    }
    try {
      storage.setItem(storageKey, JSON.stringify({ v: 1, entries: [...map.entries()] }));
    } catch {
      // Ignore quota or restricted storage errors.
    }
  }

  function get(key) {
    if (typeof key !== "string" || !map.has(key)) return null;
    const value = map.get(key);
    // Refresh LRU recency.
    map.delete(key);
    map.set(key, value);
    return value;
  }

  function set(key, rawMarker) {
    if (typeof key !== "string" || !key.trim()) return false;
    const marker = normaliseTimelineMarker(rawMarker);
    if (!marker) return false;
    const prev = map.get(key);
    const unchanged =
      prev &&
      prev.sourceId === marker.sourceId &&
      prev.label === marker.label &&
      prev.state === marker.state &&
      prev.summary === marker.summary &&
      prev.timestamp === marker.timestamp &&
      prev.projectKey === marker.projectKey &&
      prev.iconUrl === marker.iconUrl;
    map.delete(key);
    map.set(key, marker);
    while (map.size > limit) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    if (!unchanged) {
      persist();
      return true;
    }
    return false;
  }

  function del(key) {
    if (typeof key !== "string" || !map.delete(key)) return false;
    persist();
    return true;
  }

  function clear() {
    if (map.size === 0) return;
    map.clear();
    persist();
  }

  hydrate();

  return {
    get,
    set,
    delete: del,
    clear,
    has: (key) => typeof key === "string" && map.has(key),
    size: () => map.size,
    entries: () => [...map.entries()],
  };
}
