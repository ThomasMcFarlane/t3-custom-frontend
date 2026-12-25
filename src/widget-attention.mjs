// Host-agnostic widget attention protocol, persisted attention store,
// hidden background attention-feed registry, and <AttentionFeedHost />.
//
// Zero host-specific coupling: hosts (such as T3 Code or Ergon) plug in
// thin adapters for thread-ID resolution and sidebar/pending presentation.

import {
  WIDGET_PROTOCOL,
  isTrustedComposerFrame,
  parseChatKey,
  parseThreadTarget,
} from "./t3-composer-bridge.mjs";

export { WIDGET_PROTOCOL };

export const ATTENTION_STORAGE_KEY = "t3code:widget-attention:v1";
export const ATTENTION_FEEDS_STORAGE_KEY = "t3code:attention-feeds:v1";
export const ALLOWED_ATTENTION_STATES = Object.freeze(["needs_input", "none"]);
export const ALLOWED_ATTENTION_MODES = Object.freeze(["replace", "patch"]);
export const MAX_ATTENTION_LABEL_LENGTH = 200;
export const MAX_ATTENTION_PROJECT_LENGTH = 200;
export const MAX_FEED_ID_LENGTH = 256;
export const MAX_PROCESSED_FEED_DIRECTIVES = 500;

const EMPTY_LIST = Object.freeze([]);
const UNSAFE_ID_PATTERN = /[\u0000-\u001f\u007f]/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function getDefaultStorage(windowImpl = globalThis.window ?? null) {
  try {
    const candidate = windowImpl?.localStorage ?? globalThis.localStorage ?? null;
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

export function normaliseAttentionSourceId(rawId) {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > MAX_FEED_ID_LENGTH) return null;
  if (UNSAFE_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function parseAllowedAttentionFeedUrl(rawUrl, { windowImpl = globalThis.window ?? null } = {}) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol === "https:") {
    return { url: parsed.href, origin: parsed.origin };
  }
  if (parsed.protocol === "http:") {
    const hostOrigin = windowImpl?.location?.origin;
    const isSameOrigin = typeof hostOrigin === "string"
      && hostOrigin.length > 0
      && hostOrigin !== "null"
      && parsed.origin === hostOrigin;
    const hostname = parsed.hostname.toLowerCase();
    if (isSameOrigin || LOOPBACK_HOSTS.has(hostname)) {
      return { url: parsed.href, origin: parsed.origin };
    }
  }
  return null;
}

export function normaliseAttentionLabel(rawLabel) {
  if (typeof rawLabel !== "string") return null;
  const trimmed = rawLabel.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_ATTENTION_LABEL_LENGTH
    ? trimmed.slice(0, MAX_ATTENTION_LABEL_LENGTH)
    : trimmed;
}

export function normaliseAttentionProject(rawProject) {
  if (typeof rawProject !== "string") return null;
  const trimmed = rawProject.trim();
  if (!trimmed || trimmed.length > MAX_ATTENTION_PROJECT_LENGTH) return null;
  if (UNSAFE_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function normaliseAttentionCount(rawCount, state) {
  if (state === "none") return 0;
  if (rawCount === undefined || rawCount === null) return 1;
  const numeric = Number(rawCount);
  if (!Number.isFinite(numeric) || numeric < 1) return 1;
  return Math.floor(numeric);
}

function entryTargetKey(target) {
  if (target.chatKey) return `chat:${target.chatKey}`;
  if (target.threadId) return `thread:${target.threadId}`;
  if (target.project) return `project:${target.project.toLowerCase()}`;
  return null;
}

function resolveTarget(rawTarget, { defaultChatKey = null, resolveThreadId = null } = {}) {
  const project = normaliseAttentionProject(rawTarget?.project ?? rawTarget?.projectKey);
  const hasExplicit = rawTarget && typeof rawTarget === "object" && (
    (typeof rawTarget.chatKey === "string" && rawTarget.chatKey.trim().length > 0) ||
    (typeof rawTarget.threadKey === "string" && rawTarget.threadKey.trim().length > 0) ||
    (typeof rawTarget.environmentId === "string" && rawTarget.environmentId.trim().length > 0) ||
    (typeof rawTarget.threadId === "string" && rawTarget.threadId.trim().length > 0) ||
    (typeof rawTarget.href === "string" && rawTarget.href.trim().length > 0) ||
    (typeof rawTarget.threadLink === "string" && rawTarget.threadLink.trim().length > 0)
  );

  if (!hasExplicit) {
    if (defaultChatKey) {
      const parsedDefault = parseChatKey(defaultChatKey);
      if (parsedDefault) {
        return {
          chatKey: `${parsedDefault.environmentId}:${parsedDefault.threadId}`,
          environmentId: parsedDefault.environmentId,
          threadId: parsedDefault.threadId,
          project,
        };
      }
    }
    if (project) {
      return {
        chatKey: null,
        environmentId: null,
        threadId: null,
        rawThreadId: null,
        project,
      };
    }
    return null;
  }

  const parsed = parseThreadTarget(rawTarget, { allowBareThreadId: true });
  if (!parsed.ok) {
    if (project) {
      return {
        chatKey: null,
        environmentId: null,
        threadId: null,
        rawThreadId: null,
        project,
      };
    }
    return null;
  }

  if (parsed.environmentId && parsed.threadId) {
    return {
      chatKey: `${parsed.environmentId}:${parsed.threadId}`,
      environmentId: parsed.environmentId,
      threadId: parsed.threadId,
      project,
    };
  }

  if (parsed.threadId) {
    if (typeof resolveThreadId === "function") {
      const resolved = resolveThreadId(parsed.threadId);
      if (resolved) {
        if (typeof resolved === "string") {
          const parsedResolved = parseChatKey(resolved);
          if (parsedResolved) {
            return {
              chatKey: `${parsedResolved.environmentId}:${parsedResolved.threadId}`,
              environmentId: parsedResolved.environmentId,
              threadId: parsedResolved.threadId,
              rawThreadId: parsedResolved.threadId !== parsed.threadId ? parsed.threadId : null,
              project,
            };
          }
        } else if (
          typeof resolved === "object" &&
          typeof resolved.environmentId === "string" &&
          typeof resolved.threadId === "string"
        ) {
          const parsedResolved = parseChatKey(`${resolved.environmentId}:${resolved.threadId}`);
          if (parsedResolved) {
            return {
              chatKey: `${parsedResolved.environmentId}:${parsedResolved.threadId}`,
              environmentId: parsedResolved.environmentId,
              threadId: parsedResolved.threadId,
              rawThreadId: parsedResolved.threadId !== parsed.threadId ? parsed.threadId : null,
              project,
            };
          }
        }
      }
    }
    return {
      chatKey: null,
      environmentId: null,
      threadId: parsed.threadId,
      rawThreadId: null,
      project,
    };
  }

  if (project) {
    return {
      chatKey: null,
      environmentId: null,
      threadId: null,
      rawThreadId: null,
      project,
    };
  }

  return null;
}

export function parseWidgetAttentionMessage(data, { defaultChatKey = null, resolveThreadId = null } = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:widget_attention") return null;

  if (Array.isArray(data.items)) {
    const mode = data.mode === undefined || data.mode === null ? "replace" : data.mode;
    if (typeof mode !== "string" || !ALLOWED_ATTENTION_MODES.includes(mode)) return null;

    const items = [];
    for (const rawItem of data.items) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      if (!ALLOWED_ATTENTION_STATES.includes(rawItem.state)) continue;
      const target = resolveTarget(rawItem, { defaultChatKey: null, resolveThreadId });
      if (!target) continue;
      items.push({
        ...target,
        state: rawItem.state,
        count: normaliseAttentionCount(rawItem.count, rawItem.state),
        label: normaliseAttentionLabel(rawItem.label),
      });
    }
    return { kind: "batch", mode, items };
  }

  if (!ALLOWED_ATTENTION_STATES.includes(data.state)) return null;
  const target = resolveTarget(data, { defaultChatKey, resolveThreadId });
  if (!target) return null;
  return {
    kind: "single",
    item: {
      ...target,
      state: data.state,
      count: normaliseAttentionCount(data.count, data.state),
      label: normaliseAttentionLabel(data.label),
    },
  };
}

let hostThreadIdResolver = null;

export function setHostThreadIdResolver(resolver) {
  const next = typeof resolver === "function" ? resolver : null;
  hostThreadIdResolver = next;
  return () => {
    if (hostThreadIdResolver === next) {
      hostThreadIdResolver = null;
    }
  };
}

export function getHostThreadIdResolver() {
  return hostThreadIdResolver;
}

export function createWidgetAttentionStore({
  windowImpl = globalThis.window ?? null,
  storage = getDefaultStorage(windowImpl),
  storageKey = ATTENTION_STORAGE_KEY,
  resolveThreadId = null,
  now = () => Date.now(),
} = {}) {
  // sourceId -> Map<targetKey, FrozenEntry>
  const entriesBySource = new Map();
  const listeners = new Set();
  let snapshot = EMPTY_LIST;

  function activeResolver(override) {
    return override ?? resolveThreadId ?? getHostThreadIdResolver();
  }

  function rebuildSnapshot() {
    const all = [];
    for (const sourceMap of entriesBySource.values()) {
      for (const entry of sourceMap.values()) {
        all.push(entry);
      }
    }
    all.sort((a, b) => b.updatedAt - a.updatedAt || a.sourceId.localeCompare(b.sourceId)
      || (a.chatKey ?? a.threadId ?? a.project ?? "").localeCompare(b.chatKey ?? b.threadId ?? b.project ?? ""));
    snapshot = all.length > 0 ? Object.freeze(all) : EMPTY_LIST;
  }

  function notify() {
    rebuildSnapshot();
    for (const listener of listeners) listener();
  }

  function persist() {
    if (!storage) return;
    if (entriesBySource.size === 0) {
      try {
        storage.removeItem(storageKey);
      } catch {
        // Ignore storage errors.
      }
      return;
    }
    const items = [];
    for (const sourceMap of entriesBySource.values()) {
      for (const entry of sourceMap.values()) {
        items.push({
          sourceId: entry.sourceId,
          chatKey: entry.chatKey,
          environmentId: entry.environmentId,
          threadId: entry.threadId,
          ...(entry.rawThreadId ? { rawThreadId: entry.rawThreadId } : {}),
          ...(entry.project ? { project: entry.project } : {}),
          state: entry.state,
          count: entry.count,
          label: entry.label,
          updatedAt: entry.updatedAt,
        });
      }
    }
    try {
      storage.setItem(storageKey, JSON.stringify({ v: 1, items }));
    } catch {
      // Ignore quota or restricted storage errors.
    }
  }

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
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.items)) return;

    for (const item of parsed.items) {
      if (!item || typeof item !== "object") continue;
      if (item.state !== "needs_input") continue;
      const sourceId = normaliseAttentionSourceId(item.sourceId);
      if (!sourceId) continue;
      const target = resolveTarget(item, { resolveThreadId: activeResolver(null) });
      if (!target) continue;
      const tKey = entryTargetKey(target);
      if (!tKey) continue;
      const updatedAt = Number.isFinite(Number(item.updatedAt)) && Number(item.updatedAt) > 0
        ? Math.round(Number(item.updatedAt))
        : now();
      const persistedAlias = typeof item.rawThreadId === "string" && item.rawThreadId.trim()
        ? item.rawThreadId.trim()
        : null;
      const entry = Object.freeze({
        sourceId,
        chatKey: target.chatKey,
        environmentId: target.environmentId,
        threadId: target.threadId,
        rawThreadId: target.rawThreadId ?? persistedAlias ?? null,
        project: target.project ?? null,
        state: "needs_input",
        count: normaliseAttentionCount(item.count, "needs_input"),
        label: normaliseAttentionLabel(item.label),
        updatedAt,
      });
      let sourceMap = entriesBySource.get(sourceId);
      if (!sourceMap) {
        sourceMap = new Map();
        entriesBySource.set(sourceId, sourceMap);
      }
      sourceMap.set(tKey, entry);
    }
    rebuildSnapshot();
  }

  function entriesEqual(a, b) {
    if (!a || !b) return false;
    return a.sourceId === b.sourceId
      && a.chatKey === b.chatKey
      && a.environmentId === b.environmentId
      && a.threadId === b.threadId
      && (a.rawThreadId ?? null) === (b.rawThreadId ?? null)
      && (a.project ?? null) === (b.project ?? null)
      && a.state === b.state
      && a.count === b.count
      && a.label === b.label;
  }

  function removeMatchingTarget(sourceMap, target) {
    let removed = false;
    const tKey = entryTargetKey(target);
    if (tKey && sourceMap.delete(tKey)) removed = true;
    const aliasIds = new Set();
    if (target.threadId) aliasIds.add(target.threadId);
    if (target.rawThreadId) aliasIds.add(target.rawThreadId);
    // Also clear any previously unresolved bare-threadId entry, alias entry, or resolved chatKey entry matching this target.
    for (const id of aliasIds) {
      const bareKey = `thread:${id}`;
      if (bareKey !== tKey && sourceMap.delete(bareKey)) removed = true;
    }
    for (const [k, existing] of sourceMap.entries()) {
      if (
        (target.chatKey && existing.chatKey === target.chatKey) ||
        (existing.rawThreadId && aliasIds.has(existing.rawThreadId)) ||
        (!target.chatKey && target.threadId && existing.threadId === target.threadId) ||
        (!target.chatKey && !target.threadId && target.project && !existing.chatKey && !existing.threadId && existing.project && existing.project.toLowerCase() === target.project.toLowerCase())
      ) {
        sourceMap.delete(k);
        removed = true;
      }
    }
    return removed;
  }

  function applySingleItem(sourceId, item) {
    const tKey = entryTargetKey(item);
    if (!tKey) return false;

    if (item.state === "none") {
      const sourceMap = entriesBySource.get(sourceId);
      if (!sourceMap) return false;
      const removed = removeMatchingTarget(sourceMap, item);
      if (sourceMap.size === 0) entriesBySource.delete(sourceId);
      return removed;
    }

    let sourceMap = entriesBySource.get(sourceId);
    if (!sourceMap) {
      sourceMap = new Map();
      entriesBySource.set(sourceId, sourceMap);
    }

    // If we previously stored an unresolved bare threadId (or alias slug) and now have a full chatKey, migrate it.
    if (item.chatKey && item.threadId) {
      sourceMap.delete(`thread:${item.threadId}`);
    }
    if (item.chatKey && item.rawThreadId) {
      sourceMap.delete(`thread:${item.rawThreadId}`);
    }

    const prev = sourceMap.get(tKey);
    const rawThreadId = item.rawThreadId ?? prev?.rawThreadId ?? null;
    const project = item.project ?? prev?.project ?? null;
    const next = Object.freeze({
      sourceId,
      chatKey: item.chatKey,
      environmentId: item.environmentId,
      threadId: item.threadId,
      rawThreadId,
      project,
      state: "needs_input",
      count: item.count,
      label: item.label,
      updatedAt: prev && entriesEqual(prev, { ...item, rawThreadId, project, sourceId }) ? prev.updatedAt : now(),
    });

    if (prev && entriesEqual(prev, next)) return false;
    sourceMap.set(tKey, next);
    return true;
  }

  function applyMessage(rawSourceId, data, { defaultChatKey = null, resolveThreadId: overrideResolver = null } = {}) {
    const sourceId = normaliseAttentionSourceId(rawSourceId);
    if (!sourceId) return false;
    const parsed = parseWidgetAttentionMessage(data, {
      defaultChatKey,
      resolveThreadId: activeResolver(overrideResolver),
    });
    if (!parsed) return false;

    let changed = false;
    if (parsed.kind === "single") {
      changed = applySingleItem(sourceId, parsed.item);
    } else if (parsed.mode === "patch") {
      for (const item of parsed.items) {
        if (applySingleItem(sourceId, item)) changed = true;
      }
    } else {
      // mode === "replace"
      const prevMap = entriesBySource.get(sourceId) ?? new Map();
      const nextMap = new Map();
      for (const item of parsed.items) {
        if (item.state !== "needs_input") continue;
        const tKey = entryTargetKey(item);
        if (!tKey) continue;
        const prev = prevMap.get(tKey);
        const existingInBatch = nextMap.get(tKey);
        const rawThreadId = item.rawThreadId ?? existingInBatch?.rawThreadId ?? prev?.rawThreadId ?? null;
        const project = item.project ?? existingInBatch?.project ?? null;
        const isProjectOnly = !item.chatKey && !item.threadId;
        const count = existingInBatch && isProjectOnly
          ? (existingInBatch.count ?? 1) + (item.count ?? 1)
          : item.count;
        const label = existingInBatch && isProjectOnly ? (existingInBatch.label ?? item.label) : item.label;
        const candidate = Object.freeze({
          sourceId,
          chatKey: item.chatKey,
          environmentId: item.environmentId,
          threadId: item.threadId,
          rawThreadId,
          project,
          state: "needs_input",
          count,
          label,
          updatedAt: prev && entriesEqual(prev, { ...item, count, label, rawThreadId, project, sourceId }) ? prev.updatedAt : now(),
        });
        nextMap.set(tKey, candidate);
      }

      if (prevMap.size !== nextMap.size) {
        changed = true;
      } else {
        for (const [k, v] of nextMap.entries()) {
          if (!entriesEqual(prevMap.get(k), v)) {
            changed = true;
            break;
          }
        }
      }

      if (changed) {
        if (nextMap.size === 0) {
          entriesBySource.delete(sourceId);
        } else {
          entriesBySource.set(sourceId, nextMap);
        }
      }
    }

    if (changed) {
      persist();
      notify();
    }
    return changed;
  }

  function clearSource(rawSourceId) {
    const sourceId = normaliseAttentionSourceId(rawSourceId);
    if (!sourceId || !entriesBySource.has(sourceId)) return false;
    entriesBySource.delete(sourceId);
    persist();
    notify();
    return true;
  }

  function clearSourceForChat(rawSourceId, chatKey) {
    const sourceId = normaliseAttentionSourceId(rawSourceId);
    if (!sourceId || !chatKey) return false;
    const sourceMap = entriesBySource.get(sourceId);
    if (!sourceMap) return false;
    const parsed = parseChatKey(chatKey);
    const target = parsed
      ? { chatKey: `${parsed.environmentId}:${parsed.threadId}`, environmentId: parsed.environmentId, threadId: parsed.threadId }
      : { chatKey, environmentId: null, threadId: null };
    const removed = removeMatchingTarget(sourceMap, target);
    if (!removed) return false;
    if (sourceMap.size === 0) entriesBySource.delete(sourceId);
    persist();
    notify();
    return true;
  }

  function getSnapshot() {
    return snapshot;
  }

  function getNeedsInputForChat(chatKey) {
    if (!chatKey) return EMPTY_LIST;
    const parsed = parseChatKey(chatKey);
    const matches = snapshot.filter((entry) =>
      entry.chatKey === chatKey || (parsed && entry.chatKey === null && entry.threadId === parsed.threadId));
    return matches.length > 0 ? Object.freeze(matches) : EMPTY_LIST;
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  hydrate();

  return {
    applyMessage,
    clearSource,
    clearSourceForChat,
    getSnapshot,
    getEntries: getSnapshot,
    getNeedsInputForChat,
    subscribe,
  };
}

export function createAttentionFeedRegistry({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  storage = getDefaultStorage(windowImpl),
  storageKey = ATTENTION_FEEDS_STORAGE_KEY,
  isTrustedFrame = (source, event) => isTrustedComposerFrame(source, documentImpl, event, windowImpl),
  onUnregister = null,
  maxProcessedDirectives = MAX_PROCESSED_FEED_DIRECTIVES,
  now = () => Date.now(),
} = {}) {
  const feedsById = new Map();
  const processedDirectives = new Set();
  const listeners = new Set();
  let snapshot = EMPTY_LIST;
  let listening = false;
  let explicitStartCount = 0;

  function rebuildSnapshot() {
    const list = [...feedsById.values()];
    snapshot = list.length > 0 ? Object.freeze(list) : EMPTY_LIST;
  }

  function notify() {
    rebuildSnapshot();
    for (const listener of listeners) listener();
  }

  function persist() {
    if (!storage) return;
    const feeds = [...feedsById.values()].map((feed) => ({
      id: feed.id,
      url: feed.url,
      origin: feed.origin,
      registeredAt: feed.registeredAt,
    }));
    const processed = [...processedDirectives].slice(-maxProcessedDirectives);
    if (feeds.length === 0 && processed.length === 0) {
      try {
        storage.removeItem(storageKey);
      } catch {
        // Ignore storage errors.
      }
      return;
    }
    try {
      storage.setItem(storageKey, JSON.stringify({ v: 1, feeds, processedDirectives: processed }));
    } catch {
      // Ignore quota or restricted storage errors.
    }
  }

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
    if (!parsed || typeof parsed !== "object") return;

    if (Array.isArray(parsed.feeds)) {
      for (const entry of parsed.feeds) {
        if (!entry || typeof entry !== "object") continue;
        const id = normaliseAttentionSourceId(entry.id);
        if (!id) continue;
        const validUrl = parseAllowedAttentionFeedUrl(entry.url, { windowImpl });
        if (!validUrl) continue;
        const registeredAt = Number.isFinite(Number(entry.registeredAt)) && Number(entry.registeredAt) > 0
          ? Math.round(Number(entry.registeredAt))
          : now();
        feedsById.set(id, Object.freeze({
          id,
          url: validUrl.url,
          origin: validUrl.origin,
          registeredAt,
        }));
      }
    }
    if (Array.isArray(parsed.processedDirectives)) {
      for (const key of parsed.processedDirectives.slice(-maxProcessedDirectives)) {
        if (typeof key === "string" && key.length > 0) processedDirectives.add(key);
      }
    }
    rebuildSnapshot();
  }

  function register(raw) {
    if (!raw || typeof raw !== "object") {
      return { ok: false, error: "attention feed payload must be an object" };
    }
    const id = normaliseAttentionSourceId(raw.id ?? raw.feedId);
    if (!id) {
      return { ok: false, error: "attention feed requires a valid id" };
    }
    const validUrl = parseAllowedAttentionFeedUrl(raw.url, { windowImpl });
    if (!validUrl) {
      return { ok: false, error: "attention feed url must be https or localhost/same-origin http" };
    }
    const existing = feedsById.get(id);
    if (existing && existing.url === validUrl.url && existing.origin === validUrl.origin) {
      return { ok: true, feed: existing, changed: false };
    }
    const feed = Object.freeze({
      id,
      url: validUrl.url,
      origin: validUrl.origin,
      registeredAt: now(),
    });
    feedsById.set(id, feed);
    persist();
    notify();
    return { ok: true, feed, changed: true };
  }

  function unregister(rawId) {
    const id = normaliseAttentionSourceId(rawId);
    if (!id || !feedsById.has(id)) return false;
    feedsById.delete(id);
    persist();
    notify();
    onUnregister?.(id);
    return true;
  }

  function applyDirectives(chatKey, directives) {
    if (!Array.isArray(directives) || directives.length === 0) return false;
    let feedsChanged = false;
    let processedChanged = false;

    for (const directive of directives) {
      if (!directive || typeof directive !== "object") continue;
      const baseKey = typeof directive.key === "string" ? directive.key.trim() : "";
      if (!baseKey) continue;
      const scopedKey = chatKey ? `${chatKey}:${baseKey}` : baseKey;
      if (processedDirectives.has(scopedKey)) continue;

      processedDirectives.add(scopedKey);
      processedChanged = true;

      if (directive.action === "register_attention_feed") {
        const res = register(directive.payload);
        if (res.ok && res.changed) feedsChanged = true;
      } else if (directive.action === "unregister_attention_feed") {
        if (unregister(directive.payload?.id ?? directive.payload?.feedId)) {
          feedsChanged = true;
        }
      }
    }

    if (processedDirectives.size > maxProcessedDirectives) {
      const trimmed = [...processedDirectives].slice(-maxProcessedDirectives);
      processedDirectives.clear();
      for (const k of trimmed) processedDirectives.add(k);
    }

    if (processedChanged && !feedsChanged) {
      persist();
    }
    return feedsChanged;
  }

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object") return;
    if (data.protocol !== WIDGET_PROTOCOL) return;
    if (data.type !== "t3:register_attention_feed" && data.type !== "t3:unregister_attention_feed") return;

    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isTrustedFrame(source, event)) return;

    if (data.type === "t3:register_attention_feed") {
      register(data);
      return;
    }

    unregister(data.id ?? data.feedId);
  }

  function syncListening() {
    const shouldListen = explicitStartCount > 0 || listeners.size > 0;
    if (shouldListen && !listening) {
      listening = true;
      windowImpl?.addEventListener?.("message", onMessage);
    } else if (!shouldListen && listening) {
      listening = false;
      windowImpl?.removeEventListener?.("message", onMessage);
    }
  }

  function start() {
    explicitStartCount += 1;
    syncListening();
  }

  function stop() {
    if (explicitStartCount > 0) {
      explicitStartCount -= 1;
    }
    syncListening();
  }

  function subscribe(listener) {
    listeners.add(listener);
    syncListening();
    return () => {
      listeners.delete(listener);
      syncListening();
    };
  }

  function getFeeds() {
    return snapshot;
  }

  hydrate();

  return {
    register,
    unregister,
    getFeeds,
    applyDirectives,
    onMessage,
    start,
    stop,
    subscribe,
  };
}

export function buildAttentionFeedIframeUrl(
  rawUrl,
  { origin = globalThis.window?.location?.origin ?? null } = {},
) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return rawUrl;
  if (typeof origin !== "string" || !origin.trim() || origin === "null") return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has("parentOrigin")) {
      parsed.searchParams.set("parentOrigin", origin);
    }
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

export function buildAttentionFeedContextMessage({
  feedId,
  origin = globalThis.window?.location?.origin ?? null,
} = {}) {
  return {
    protocol: WIDGET_PROTOCOL,
    type: "t3:attention_feed_context",
    feedId: feedId ?? null,
    origin: origin ?? null,
  };
}

export function handleAttentionFeedMessage(event, {
  iframeWindow,
  feedId,
  feedOrigin,
  onReady = null,
  attentionStore = null,
  resolveThreadId = null,
} = {}) {
  if (!iframeWindow || event?.source !== iframeWindow) return false;
  if (event.origin !== feedOrigin) return false;
  const data = event.data;
  if (!data || typeof data !== "object" || data.protocol !== WIDGET_PROTOCOL) return false;

  if (data.type === "t3:widget_ready") {
    onReady?.();
    return true;
  }

  if (data.type === "t3:widget_attention") {
    attentionStore?.applyMessage?.(feedId, data, { resolveThreadId });
    return true;
  }

  return false;
}

let sharedAttentionStore = null;
export function getWidgetAttentionStore() {
  if (!sharedAttentionStore) {
    sharedAttentionStore = createWidgetAttentionStore();
  }
  return sharedAttentionStore;
}

let sharedFeedRegistry = null;
export function getAttentionFeedRegistry() {
  if (!sharedFeedRegistry) {
    const attentionStore = getWidgetAttentionStore();
    sharedFeedRegistry = createAttentionFeedRegistry({
      onUnregister: (feedId) => {
        attentionStore.clearSource(feedId);
      },
    });
  }
  return sharedFeedRegistry;
}

const HIDDEN_FEED_STYLE = Object.freeze({
  position: "fixed",
  width: "0px",
  height: "0px",
  border: 0,
  opacity: 0,
  pointerEvents: "none",
  overflow: "hidden",
  visibility: "hidden",
});

function AttentionFeedFrame({
  React,
  jsx,
  feed,
  attentionStore,
  resolveThreadId,
}) {
  const { useCallback, useEffect, useRef } = React;
  const iframeRef = useRef(null);

  const postContext = useCallback(() => {
    const target = iframeRef.current?.contentWindow;
    if (!target || target.closed || typeof target.postMessage !== "function") return;
    try {
      target.postMessage(
        buildAttentionFeedContextMessage({
          feedId: feed.id,
          origin: globalThis.window?.location?.origin ?? null,
        }),
        feed.origin,
      );
    } catch {
      // Ignore postMessage errors during iframe teardown.
    }
  }, [feed.id, feed.origin]);

  useEffect(() => {
    const onMessage = (event) => {
      handleAttentionFeedMessage(event, {
        iframeWindow: iframeRef.current?.contentWindow ?? null,
        feedId: feed.id,
        feedOrigin: feed.origin,
        onReady: postContext,
        attentionStore,
        resolveThreadId,
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [feed.id, feed.origin, postContext, attentionStore, resolveThreadId]);

  return jsx("iframe", {
    ref: iframeRef,
    src: buildAttentionFeedIframeUrl(feed.url),
    title: `Background attention feed: ${feed.id}`,
    "aria-hidden": "true",
    tabIndex: -1,
    referrerPolicy: "no-referrer",
    "data-t3-attention-feed": feed.id,
    "data-t3-attention-feed-origin": feed.origin,
    style: HIDDEN_FEED_STYLE,
    onLoad: postContext,
  });
}

export function AttentionFeedHost({
  React,
  jsx,
  feedRegistry = getAttentionFeedRegistry(),
  attentionStore = getWidgetAttentionStore(),
  resolveThreadId = null,
}) {
  const { useCallback, useSyncExternalStore } = React;

  const subscribe = useCallback((listener) => feedRegistry.subscribe(listener), [feedRegistry]);
  const getSnapshot = useCallback(() => feedRegistry.getFeeds(), [feedRegistry]);
  const feeds = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (!feeds || feeds.length === 0) return null;

  return jsx("div", {
    "data-t3-attention-feed-host": "true",
    "aria-hidden": "true",
    style: HIDDEN_FEED_STYLE,
    children: feeds.map((feed) =>
      jsx(AttentionFeedFrame, {
        React,
        jsx,
        feed,
        attentionStore,
        resolveThreadId,
      }, `attention-feed:${feed.id}`)),
  });
}
