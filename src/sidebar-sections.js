// Sidebar section order, pinned groups, per-group thread pinning, custom drag-and-drop groups,
// grey line-art group icons, per-group orchestrator suffix hiding, orchestrator hierarchy, and collapse state.
import {
  ALL_GROUP_ICONS,
  GROUP_ICON_CATEGORIES,
  getGroupIconShapes,
  isValidGroupIconId,
  searchGroupIcons,
} from "./group-icons.mjs";

export { GROUP_ICON_CATEGORIES, searchGroupIcons };

export const orderKey = "t3code:sidebar:section-order:v1";
export const expandedKey = "t3code:sidebar:section-expanded:v1";
export const pinnedGroupsKey = "t3code:sidebar:pinned-groups:v1";
export const pinnedThreadsKey = "t3code:sidebar:pinned-threads:v1";
export const customGroupsKey = "t3code:sidebar:custom-groups:v1";
export const customGroupIconsKey = "t3code:sidebar:custom-group-icons:v1";
export const hideOrchestratorSuffixKey = "t3code:sidebar:hide-orchestrator-suffix:v1";
export const orchestratorGroupsKey = "t3code:sidebar:orchestrator-groups:v1";
export const subagentsExpandedKey = "t3code:sidebar:subagents-expanded:v1";
export const compactSectionsKey = "t3code:sidebar:compact-sections:v1";
export const hideWhenEmptyKey = "t3code:sidebar:hide-when-empty:v1";
export const threadOrderKey = "t3code:sidebar:thread-order:v1";
export const sectionSortModesKey = "t3code:sidebar:section-sort-modes:v1";
export const sectionInputLevelKey = "t3code:sidebar:section-input-level:v1";
export const orchestratorsSeededKey = "t3code:sidebar:orchestrators-seeded:v1";
export const seenOrchestratorsKey = "t3code:sidebar:seen-orchestrators:v1";
export const legacyOrchestratorExpandedKey = "t3code:sidebar:orchestrator-expanded";

export const ORCHESTRATORS_GROUP_ID = "orchestrators";
export const ORCHESTRATORS_SECTION_ID = "custom:orchestrators";

export const SORT_MODES = Object.freeze(["status", "alphabetical", "custom"]);
export const DEFAULT_SORT_MODE = "custom";
export const INPUT_DISPLAY_LEVELS = Object.freeze(["subthreads", "top-level"]);
export const DEFAULT_INPUT_DISPLAY_LEVEL = "subthreads";
const VALID_SORT_MODE_SET = new Set(SORT_MODES);

export const sectionDragType = "application/x-t3-sidebar-section";
export const threadDragType = "application/x-t3-sidebar-thread";
export const bulkThreadDragType = "application/x-t3-sidebar-threads";

// Unified group model: no group is locked at the top; any group may be reordered or pinned.
// Orchestrators is seeded once as a standard custom group (custom:orchestrators) so threads
// can be moved freely into or out of it without being forced back on every render.
export const LOCKED_TOP_SECTIONS = [];
export const sectionIds = ["pending", "everything", "working", "snoozed", "settled"];
export const BUILTIN_SECTION_IDS = Object.freeze([...sectionIds]);
export const BUILTIN_SECTION_LABELS = Object.freeze({
  pending: "Pending",
  everything: "Everything else",
  working: "Working",
  snoozed: "Snoozed",
  settled: "Settled",
});
export const ORCHESTRATOR_TITLE_RE = /\bOrchestrator$/i;

const headerSections = new Map([
  ["trial-pending-header", "pending"],
  ["orchestrator-shelf-header", ORCHESTRATORS_SECTION_ID],
  ["everything-else-header", "everything"],
  ["working-shelf-header", "working"],
  ["snoozed-shelf-header", "snoozed"],
  ["settled-shelf-header", "settled"],
]);

// Markers that end the "Everything else" rows in the native list.
const shelfMarkers = new Set([
  "working-header", "snoozed-header", "settled-header", "settled-placeholder",
]);

// Curated grey line-art SVG icon definitions (24x24 viewBox, stroke="currentColor", stroke-width="1.75", fill="none").
export const BUILTIN_SECTION_ICONS = Object.freeze({
  pending: "bell",
  working: "activity",
  orchestrators: "network",
  everything: "layers",
  snoozed: "moon",
  settled: "check-circle",
});

export const CUSTOM_GROUP_ICONS = ALL_GROUP_ICONS;
export const DEFAULT_CUSTOM_GROUP_ICON = "folder";

export function renderLineArtIcon(jsx, iconId, {
  size = 14,
  className = "t3-section-icon",
  dataAttr = null,
  title = undefined,
} = {}) {
  const resolvedId = isValidGroupIconId(iconId) ? iconId : DEFAULT_CUSTOM_GROUP_ICON;
  const shapes = getGroupIconShapes(resolvedId, DEFAULT_CUSTOM_GROUP_ICON);
  return jsx("svg", {
    className,
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    "data-t3-icon-id": resolvedId,
    ...(dataAttr ? { [dataAttr]: "true" } : {}),
    ...(title ? { title } : {}),
    children: shapes.map(([tag, attrs], idx) => jsx(tag, attrs, `s${idx}`)),
  }, `icon-${resolvedId}`);
}

export function inboxTrayIcon(jsx) {
  return renderLineArtIcon(jsx, "inbox", {
    size: 15,
    className: "t3-inbox-icon",
    dataAttr: "data-t3-inbox-icon",
  });
}

export function threadPinIndicator(jsx) {
  return jsx("span", {
    className: "t3-thread-pin-indicator",
    "data-t3-thread-pin-indicator": "true",
    title: "Pinned in group",
    "aria-label": "Pinned in group",
    children: renderLineArtIcon(jsx, "pin", {
      size: 12,
      className: "t3-thread-pin-svg",
    }),
  }, "pin-indicator");
}

export function customSectionId(groupId) {
  return `custom:${groupId}`;
}

export function customHeaderKey(groupId) {
  return `custom-group-header:${groupId}`;
}

export function isCustomSectionId(id) {
  return typeof id === "string" && id.startsWith("custom:") && id.length > 7;
}

export function parseCustomGroupId(value) {
  if (typeof value !== "string") return null;
  if (value.startsWith("custom:") && value.length > 7) return value.slice(7);
  if (value.startsWith("custom-group-header:") && value.length > 20) return value.slice(20);
  return null;
}

function sectionIdFromHeaderKey(key) {
  if (headerSections.has(key)) return headerSections.get(key);
  const groupId = parseCustomGroupId(key);
  return groupId ? customSectionId(groupId) : null;
}

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A storage restriction affects persistence only.
  }
}

function normaliseCustomIconId(iconId) {
  return isValidGroupIconId(iconId)
    ? iconId
    : DEFAULT_CUSTOM_GROUP_ICON;
}

function normaliseCustomGroupIcons(saved, customGroups = []) {
  const result = {};
  const validGroupIds = new Set(customGroups.map((g) => g.id));
  for (const g of customGroups) {
    if (g.icon && isValidGroupIconId(g.icon)) {
      result[g.id] = g.icon;
    }
  }
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    for (const [groupId, iconId] of Object.entries(saved)) {
      if (validGroupIds.has(groupId) && isValidGroupIconId(iconId)) {
        result[groupId] = iconId;
      }
    }
  }
  return result;
}

function normaliseCustomGroups(saved) {
  const groups = [];
  const seen = new Set();
  if (Array.isArray(saved?.groups)) {
    for (const item of saved.groups) {
      if (!item || typeof item.id !== "string" || !item.id.trim()) continue;
      if (typeof item.name !== "string" || !item.name.trim()) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      groups.push({
        id: item.id,
        name: item.name.trim(),
        expanded: item.expanded !== false,
        icon: normaliseCustomIconId(item.icon),
        keepPendingInGroup: item.keepPendingInGroup === true,
      });
    }
  }
  const assignments = {};
  if (saved?.assignments && typeof saved.assignments === "object") {
    for (const [threadKey, groupId] of Object.entries(saved.assignments)) {
      if (typeof threadKey === "string" && threadKey && typeof groupId === "string" && seen.has(groupId)) {
        assignments[threadKey] = groupId;
      }
    }
  }
  return { groups, assignments };
}

function allKnownSectionIds(customGroups) {
  return [...sectionIds, ...customGroups.map((group) => customSectionId(group.id))];
}

// A section that a saved order does not know yet goes to its default place.
export function normaliseOrder(saved, customGroups = []) {
  const known = allKnownSectionIds(customGroups);
  const mappedSaved = Array.isArray(saved)
    ? saved.map((id) => (id === ORCHESTRATORS_GROUP_ID ? ORCHESTRATORS_SECTION_ID : id))
    : [];
  const order = mappedSaved.filter((id, index) => known.includes(id) && mappedSaved.indexOf(id) === index);
  for (const [index, id] of known.entries()) {
    if (order.includes(id)) continue;
    if (isCustomSectionId(id)) {
      const pendingIndex = order.indexOf("pending");
      const insertAt = pendingIndex >= 0 ? pendingIndex + 1 : 0;
      order.splice(insertAt, 0, id);
      continue;
    }
    const previous = known.slice(0, index).reverse().find((other) => order.includes(other));
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  }
  return order;
}

function normalisePinnedGroups(saved, customGroups = []) {
  if (!Array.isArray(saved)) return [];
  const known = new Set(allKnownSectionIds(customGroups));
  const result = [];
  for (const rawId of saved) {
    const id = rawId === ORCHESTRATORS_GROUP_ID ? ORCHESTRATORS_SECTION_ID : rawId;
    if (typeof id !== "string" || !known.has(id)) continue;
    if (!result.includes(id)) result.push(id);
  }
  return result;
}

function normaliseSeenOrchestrators(saved) {
  const result = {};
  if (Array.isArray(saved)) {
    for (const key of saved) {
      if (typeof key === "string" && key) result[key] = true;
    }
  } else if (saved && typeof saved === "object") {
    for (const [key, value] of Object.entries(saved)) {
      if (typeof key === "string" && key && value === true) result[key] = true;
    }
  }
  return result;
}

function normaliseOrchestratorExpanded(saved) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const result = {};
  for (const [key, value] of Object.entries(saved)) {
    if (typeof key === "string" && key && typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
}

export function normaliseSectionId(id) {
  if (typeof id !== "string" || !id) return null;
  if (id === "active") return "everything";
  if (id === "pinned") return "everything";
  if (id === ORCHESTRATORS_GROUP_ID) return ORCHESTRATORS_SECTION_ID;
  return id;
}

export function isBuiltInSectionId(id) {
  const key = normaliseSectionId(id);
  return Boolean(key && !isCustomSectionId(key) && sectionIds.includes(key));
}

function normaliseHideWhenEmpty(saved) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const result = {};
  for (const [rawKey, value] of Object.entries(saved)) {
    if (rawKey === "pinned") continue;
    const key = normaliseSectionId(rawKey);
    if (key && isBuiltInSectionId(key) && typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
}

function normaliseCompactSectionId(id) {
  return normaliseSectionId(id);
}

function normaliseCompactSections(saved) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const result = {};
  for (const [rawKey, value] of Object.entries(saved)) {
    if (rawKey === "pinned") continue;
    const key = normaliseCompactSectionId(rawKey);
    if (key && typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
}

function normaliseHideOrchestratorSuffix(saved) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const result = {};
  for (const [rawKey, value] of Object.entries(saved)) {
    if (rawKey === "pinned") continue;
    const key = normaliseSectionId(rawKey);
    if (key && typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
}

function normaliseSectionInputLevels(saved) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const result = {};
  for (const [rawKey, value] of Object.entries(saved)) {
    if (rawKey === "pinned") continue;
    const key = normaliseSectionId(rawKey);
    if (key && INPUT_DISPLAY_LEVELS.includes(value)) {
      result[key] = value;
    }
  }
  return result;
}

function normaliseThreadOrder(saved, customGroups = []) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const known = new Set(allKnownSectionIds(customGroups));
  const result = {};
  for (const [rawSectionId, keys] of Object.entries(saved)) {
    if (rawSectionId === "pinned") continue;
    const secId = normaliseCompactSectionId(rawSectionId);
    if (!secId || !known.has(secId) || !Array.isArray(keys)) continue;
    const deduped = [];
    const seen = new Set();
    for (const key of keys) {
      if (typeof key !== "string" || !key || seen.has(key)) continue;
      seen.add(key);
      deduped.push(key);
    }
    if (deduped.length > 0) result[secId] = deduped;
  }
  return result;
}

function normalisePinnedThreads(saved, customGroups = []) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const known = new Set(allKnownSectionIds(customGroups));
  const result = {};
  for (const [rawSectionId, keys] of Object.entries(saved)) {
    if (rawSectionId === "pinned") continue;
    const secId = normaliseSectionId(rawSectionId);
    if (!secId || !known.has(secId) || !Array.isArray(keys)) continue;
    const deduped = [];
    const seen = new Set();
    for (const key of keys) {
      if (typeof key !== "string" || !key || seen.has(key)) continue;
      seen.add(key);
      deduped.push(key);
    }
    if (deduped.length > 0) result[secId] = deduped;
  }
  return result;
}

// Compute effective section order:
// 1. pinned groups (in their saved relative order)
// 2. unpinned groups (in their saved relative order)
export function getEffectiveSectionOrder(order, pinnedGroups = [], customGroups = []) {
  const normalised = normaliseOrder(order, customGroups);
  const pinnedSet = new Set(normalisePinnedGroups(pinnedGroups, customGroups));
  const pinnedPartition = normalised.filter((id) => pinnedSet.has(id));
  const unpinnedPartition = normalised.filter((id) => !pinnedSet.has(id));
  return [...pinnedPartition, ...unpinnedPartition];
}

function loadInitialState() {
  const customGroups = normaliseCustomGroups(readJson(customGroupsKey));
  const orchestratorsSeeded = readJson(orchestratorsSeededKey) === true;
  if (!orchestratorsSeeded) {
    if (!customGroups.groups.some((g) => g.id === ORCHESTRATORS_GROUP_ID)) {
      const legacyExpanded = readJson(legacyOrchestratorExpandedKey);
      customGroups.groups = [
        {
          id: ORCHESTRATORS_GROUP_ID,
          name: "Orchestrators",
          expanded: legacyExpanded !== false,
          icon: "network",
          keepPendingInGroup: false,
        },
        ...customGroups.groups,
      ];
    }
    writeJson(customGroupsKey, customGroups);
    writeJson(orchestratorsSeededKey, true);
  }
  const customGroupIcons = normaliseCustomGroupIcons(readJson(customGroupIconsKey), customGroups.groups);
  // Sync normalised icon ids back onto customGroups.groups entries for convenient reads.
  const groupsWithIcons = customGroups.groups.map((g) => ({
    ...g,
    icon: customGroupIcons[g.id] ?? g.icon ?? DEFAULT_CUSTOM_GROUP_ICON,
  }));
  const mergedCustomGroups = { groups: groupsWithIcons, assignments: customGroups.assignments };
  return {
    open: new Set(globalThis.__t3OpenChats ?? []),
    order: normaliseOrder(readJson(orderKey), mergedCustomGroups.groups),
    expanded: { pending: true, everything: true, ...readJson(expandedKey) },
    pinnedGroups: normalisePinnedGroups(readJson(pinnedGroupsKey), mergedCustomGroups.groups),
    pinnedThreads: normalisePinnedThreads(readJson(pinnedThreadsKey), mergedCustomGroups.groups),
    customGroups: mergedCustomGroups,
    customGroupIcons,
    seenOrchestrators: normaliseSeenOrchestrators(readJson(seenOrchestratorsKey)),
    hideOrchestratorSuffix: normaliseHideOrchestratorSuffix(readJson(hideOrchestratorSuffixKey)),
    orchestratorExpanded: normaliseOrchestratorExpanded(readJson(orchestratorGroupsKey)),
    subagentsExpanded: normaliseOrchestratorExpanded(readJson(subagentsExpandedKey)),
    compactSections: normaliseCompactSections(readJson(compactSectionsKey)),
    hideWhenEmpty: normaliseHideWhenEmpty(readJson(hideWhenEmptyKey)),
    threadOrder: normaliseThreadOrder(readJson(threadOrderKey), mergedCustomGroups.groups),
    sectionSortModes: normaliseSectionSortModes(readJson(sectionSortModesKey), mergedCustomGroups.groups),
    sectionInputLevels: normaliseSectionInputLevels(readJson(sectionInputLevelKey)),
    openMenu: null,
    renamingGroupId: null,
    iconPickerGroupId: null,
    hoverFlushNonce: 0,
    multiSelectMode: false,
    selectedThreadKeys: [],
  };
}

let state = loadInitialState();
let customGroupCounter = 0;
const listeners = new Set();

// Hover-freeze state: while the pointer is over the sidebar list, background thread
// updates do not reorder rows or move them between sections until pointerleave.
// Explicit user actions bump hoverUserActionVersion and apply immediately.
let hoverFrozen = false;
let hoverUserActionVersion = 0;
let hoverFlushNonce = 0;
let hoverDeferredDirty = false;
let lastPartitionSnapshot = null;
let frozenPartitionSnapshot = null;
let lastPendingKeysSnapshot = null;
let frozenPendingKeysSnapshot = null;

export function isSidebarHoverFrozen() {
  return hoverFrozen;
}

export function notifySidebarUserAction() {
  hoverUserActionVersion += 1;
  frozenPartitionSnapshot = null;
  frozenPendingKeysSnapshot = null;
  hoverDeferredDirty = false;
}

export function setSidebarHoverFrozen(frozen) {
  const next = Boolean(frozen);
  if (hoverFrozen === next) return hoverFrozen;
  hoverFrozen = next;
  if (hoverFrozen) {
    if (lastPartitionSnapshot && lastPartitionSnapshot.version === hoverUserActionVersion) {
      frozenPartitionSnapshot = lastPartitionSnapshot;
    }
    if (lastPendingKeysSnapshot && lastPendingKeysSnapshot.version === hoverUserActionVersion) {
      frozenPendingKeysSnapshot = lastPendingKeysSnapshot;
    }
  } else {
    const shouldFlush = hoverDeferredDirty;
    frozenPartitionSnapshot = null;
    frozenPendingKeysSnapshot = null;
    hoverDeferredDirty = false;
    if (shouldFlush) {
      hoverFlushNonce += 1;
      state = { ...state, hoverFlushNonce };
      for (const listener of listeners) listener();
    }
  }
  return hoverFrozen;
}

export function freezeSidebarPendingGroups(groups, getKey) {
  const list = Array.isArray(groups) ? groups : [];
  const freshKeys = list.map((g) => getKey(g));
  const freshSig = freshKeys.join("\0");
  if (!hoverFrozen || !frozenPendingKeysSnapshot || frozenPendingKeysSnapshot.version !== hoverUserActionVersion) {
    const snap = { version: hoverUserActionVersion, keys: freshKeys, signature: freshSig };
    lastPendingKeysSnapshot = snap;
    if (hoverFrozen) {
      frozenPendingKeysSnapshot = snap;
    }
    return list;
  }
  if (freshSig !== frozenPendingKeysSnapshot.signature) {
    hoverDeferredDirty = true;
  }
  const byKey = new Map();
  for (const item of list) {
    byKey.set(getKey(item), item);
  }
  const frozenList = [];
  for (const key of frozenPendingKeysSnapshot.keys) {
    const live = byKey.get(key);
    if (live) frozenList.push(live);
  }
  return frozenList;
}

// Chats that the split workspace shows. They stay visible in collapsed sections.
globalThis.addEventListener?.("t3-open-chats", () => {
  update({ open: new Set(globalThis.__t3OpenChats ?? []) }, { userAction: false });
});

function update(next, { userAction = true } = {}) {
  if (userAction) {
    notifySidebarUserAction();
  }
  state = { ...state, ...next };
  if (next.order) writeJson(orderKey, state.order);
  if (next.expanded) writeJson(expandedKey, state.expanded);
  if (next.pinnedGroups) writeJson(pinnedGroupsKey, state.pinnedGroups);
  if (next.pinnedThreads) writeJson(pinnedThreadsKey, state.pinnedThreads);
  if (next.customGroups) writeJson(customGroupsKey, state.customGroups);
  if (next.customGroupIcons) writeJson(customGroupIconsKey, state.customGroupIcons);
  if (next.seenOrchestrators) writeJson(seenOrchestratorsKey, state.seenOrchestrators);
  if (next.hideOrchestratorSuffix) writeJson(hideOrchestratorSuffixKey, state.hideOrchestratorSuffix);
  if (next.orchestratorExpanded) writeJson(orchestratorGroupsKey, state.orchestratorExpanded);
  if (next.subagentsExpanded) writeJson(subagentsExpandedKey, state.subagentsExpanded);
  if (next.compactSections) writeJson(compactSectionsKey, state.compactSections);
  if (next.hideWhenEmpty) writeJson(hideWhenEmptyKey, state.hideWhenEmpty);
  if (next.threadOrder) writeJson(threadOrderKey, state.threadOrder);
  if (next.sectionSortModes) writeJson(sectionSortModesKey, state.sectionSortModes);
  if (next.sectionInputLevels) writeJson(sectionInputLevelKey, state.sectionInputLevels);
  for (const listener of listeners) listener();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSidebarState() {
  return state;
}

export function reloadSidebarState() {
  state = loadInitialState();
  lastThreadSectionByKey.clear();
  knownOrchestratorKeys.clear();
  hoverFrozen = false;
  hoverUserActionVersion = 0;
  hoverFlushNonce = 0;
  hoverDeferredDirty = false;
  lastPartitionSnapshot = null;
  frozenPartitionSnapshot = null;
  lastPendingKeysSnapshot = null;
  frozenPendingKeysSnapshot = null;
  for (const listener of listeners) listener();
  return state;
}

export function useSidebarSections(React) {
  return React.useSyncExternalStore(subscribe, () => state, () => state);
}

export function toggleSection(id) {
  const customId = parseCustomGroupId(id);
  if (customId) {
    toggleCustomGroupExpanded(customId);
    return;
  }
  update({ expanded: { ...state.expanded, [id]: state.expanded[id] === false } });
}

export function isGroupPinned(id) {
  return state.pinnedGroups.includes(id);
}

export function toggleGroupPin(id) {
  const known = allKnownSectionIds(state.customGroups.groups);
  if (!known.includes(id)) return false;
  const exists = state.pinnedGroups.includes(id);
  const pinnedGroups = exists
    ? state.pinnedGroups.filter((item) => item !== id)
    : [...state.pinnedGroups, id];
  update({ pinnedGroups });
  return !exists;
}

export function moveSection(source, target, after) {
  if (source === target) return;
  const known = allKnownSectionIds(state.customGroups.groups);
  if (!known.includes(source) || !known.includes(target)) return;
  // Preserve pinned vs unpinned partition boundaries during drag-and-drop reordering.
  const sourcePinned = state.pinnedGroups.includes(source);
  const targetPinned = state.pinnedGroups.includes(target);
  if (sourcePinned !== targetPinned) return;
  const order = state.order.filter((id) => id !== source);
  order.splice(order.indexOf(target) + (after ? 1 : 0), 0, source);
  update({ order });
}

export function isSectionCompact(id, compactSections = state.compactSections) {
  const key = normaliseCompactSectionId(id);
  if (!key) return false;
  if (compactSections && typeof compactSections[key] === "boolean") {
    return compactSections[key];
  }
  return key === ORCHESTRATORS_SECTION_ID;
}

export function setSectionCompact(id, compact) {
  const key = normaliseCompactSectionId(id);
  if (!key) return false;
  const next = Boolean(compact);
  update({
    compactSections: {
      ...state.compactSections,
      [key]: next,
    },
  });
  return next;
}

export function toggleSectionCompact(id) {
  const key = normaliseCompactSectionId(id);
  if (!key) return false;
  return setSectionCompact(key, !isSectionCompact(key));
}

export function isSubagentsExpanded(parentKey, map = state.subagentsExpanded) {
  return Boolean(parentKey && map && map[parentKey] === true);
}

export function toggleSubagentsExpanded(parentKey) {
  if (!parentKey) return false;
  const next = state.subagentsExpanded[parentKey] !== true;
  update({
    subagentsExpanded: {
      ...state.subagentsExpanded,
      [parentKey]: next,
    },
  });
  return next;
}

export function shouldHideOrchestratorSuffix(id, hideMap = state.hideOrchestratorSuffix) {
  const key = normaliseSectionId(id);
  if (!key) return false;
  if (hideMap && typeof hideMap[key] === "boolean") {
    return hideMap[key];
  }
  return key === ORCHESTRATORS_SECTION_ID;
}

export function setHideOrchestratorSuffix(id, hide) {
  const key = normaliseSectionId(id);
  if (!key) return false;
  const next = Boolean(hide);
  update({
    hideOrchestratorSuffix: {
      ...state.hideOrchestratorSuffix,
      [key]: next,
    },
  });
  return next;
}

export function toggleHideOrchestratorSuffix(id) {
  const key = normaliseSectionId(id);
  if (!key) return false;
  return setHideOrchestratorSuffix(key, !shouldHideOrchestratorSuffix(key));
}

export function getSectionInputLevel(id, levelMap = state.sectionInputLevels) {
  const key = normaliseSectionId(id);
  if (!key) return DEFAULT_INPUT_DISPLAY_LEVEL;
  const value = levelMap && typeof levelMap === "object" && !Array.isArray(levelMap)
    ? levelMap[key]
    : undefined;
  return INPUT_DISPLAY_LEVELS.includes(value) ? value : DEFAULT_INPUT_DISPLAY_LEVEL;
}

export function isSectionTopLevelInputOnly(id, levelMap = state.sectionInputLevels) {
  return getSectionInputLevel(id, levelMap) === "top-level";
}

export function setSectionInputLevel(id, level) {
  const key = normaliseSectionId(id);
  if (!key) return DEFAULT_INPUT_DISPLAY_LEVEL;
  const next = INPUT_DISPLAY_LEVELS.includes(level) ? level : DEFAULT_INPUT_DISPLAY_LEVEL;
  // Re-read storage before writing so we never clobber settings changed in another window.
  const rawStored = readJson(sectionInputLevelKey);
  const hasStored = rawStored !== null && typeof rawStored === "object" && !Array.isArray(rawStored);
  const baseLevels = hasStored ? normaliseSectionInputLevels(rawStored) : normaliseSectionInputLevels(state.sectionInputLevels);
  update({
    sectionInputLevels: {
      ...baseLevels,
      [key]: next,
    },
  });
  return next;
}

export function toggleSectionInputLevel(id) {
  const key = normaliseSectionId(id);
  if (!key) return DEFAULT_INPUT_DISPLAY_LEVEL;
  // Toggle from the currently displayed level so a click in this window always flips visibly,
  // while setSectionInputLevel still merges against storage to preserve other groups' writes.
  const current = getSectionInputLevel(key, state.sectionInputLevels);
  return setSectionInputLevel(key, current === "top-level" ? "subthreads" : "top-level");
}

export function shouldKeepPendingInGroup(groupOrSectionId, customGroups = state.customGroups.groups) {
  const groupId = parseCustomGroupId(groupOrSectionId) ?? (typeof groupOrSectionId === "string" ? groupOrSectionId : null);
  if (!groupId || !Array.isArray(customGroups)) return false;
  const found = customGroups.find((g) => g.id === groupId);
  return Boolean(found?.keepPendingInGroup === true);
}

export function setKeepPendingInGroup(groupOrSectionId, keepPending) {
  const groupId = parseCustomGroupId(groupOrSectionId) ?? (typeof groupOrSectionId === "string" ? groupOrSectionId : null);
  if (!groupId) return false;
  // Re-read storage before writing so we never clobber groups or assignments created in another window.
  const rawStoredGroups = readJson(customGroupsKey);
  const hasStoredGroups = rawStoredGroups !== null && typeof rawStoredGroups === "object" && !Array.isArray(rawStoredGroups);
  const storedCustomGroups = hasStoredGroups ? normaliseCustomGroups(rawStoredGroups) : null;
  const baseGroups = storedCustomGroups ? storedCustomGroups.groups : state.customGroups.groups;
  const baseAssignments = storedCustomGroups
    ? { ...storedCustomGroups.assignments }
    : { ...state.customGroups.assignments };
  if (!baseGroups.some((g) => g.id === groupId)) {
    return false;
  }
  const nextValue = Boolean(keepPending);
  const storedIcons = normaliseCustomGroupIcons(readJson(customGroupIconsKey), baseGroups);
  const groups = baseGroups.map((g) => ({
    ...g,
    icon: storedIcons[g.id] ?? g.icon ?? DEFAULT_CUSTOM_GROUP_ICON,
    ...(g.id === groupId ? { keepPendingInGroup: nextValue } : {}),
  }));
  update({
    customGroups: { groups, assignments: baseAssignments },
    customGroupIcons: storedIcons,
    order: normaliseOrder(readJson(orderKey) ?? state.order, groups),
  });
  return nextValue;
}

export function toggleKeepPendingInGroup(groupOrSectionId) {
  const groupId = parseCustomGroupId(groupOrSectionId) ?? (typeof groupOrSectionId === "string" ? groupOrSectionId : null);
  if (!groupId) return false;
  const rawStoredGroups = readJson(customGroupsKey);
  const hasStoredGroups = rawStoredGroups !== null && typeof rawStoredGroups === "object" && !Array.isArray(rawStoredGroups);
  const storedCustomGroups = hasStoredGroups ? normaliseCustomGroups(rawStoredGroups) : null;
  const baseGroups = storedCustomGroups ? storedCustomGroups.groups : state.customGroups.groups;
  if (!baseGroups.some((g) => g.id === groupId)) {
    return false;
  }
  return setKeepPendingInGroup(groupId, !shouldKeepPendingInGroup(groupId, baseGroups));
}

export function shouldHideSectionWhenEmpty(id, hideMap = state.hideWhenEmpty) {
  const key = normaliseSectionId(id);
  if (!key || !isBuiltInSectionId(key)) return false;
  return Boolean(hideMap && hideMap[key] === true);
}

export function setHideSectionWhenEmpty(id, hide) {
  const key = normaliseSectionId(id);
  if (!key || !isBuiltInSectionId(key)) return false;
  const next = Boolean(hide);
  // Re-read storage before writing so we never clobber hidden-section toggles from another window.
  const rawStored = readJson(hideWhenEmptyKey);
  const hasStored = rawStored !== null && typeof rawStored === "object" && !Array.isArray(rawStored);
  const baseHideWhenEmpty = hasStored ? normaliseHideWhenEmpty(rawStored) : state.hideWhenEmpty;
  update({
    hideWhenEmpty: {
      ...baseHideWhenEmpty,
      [key]: next,
    },
  });
  return next;
}

export function toggleHideSectionWhenEmpty(id) {
  const key = normaliseSectionId(id);
  if (!key || !isBuiltInSectionId(key)) return false;
  const rawStored = readJson(hideWhenEmptyKey);
  const hasStored = rawStored !== null && typeof rawStored === "object" && !Array.isArray(rawStored);
  const baseHideWhenEmpty = hasStored ? normaliseHideWhenEmpty(rawStored) : state.hideWhenEmpty;
  return setHideSectionWhenEmpty(key, !shouldHideSectionWhenEmpty(key, baseHideWhenEmpty));
}

export function getHiddenWhenEmptyBuiltInSections(hideMap = state.hideWhenEmpty) {
  return BUILTIN_SECTION_IDS.filter((id) => shouldHideSectionWhenEmpty(id, hideMap));
}

export function getGroupIconId(sectionId, customGroups = state.customGroups.groups, customGroupIcons = state.customGroupIcons) {
  const customId = parseCustomGroupId(sectionId);
  if (customId) {
    if (customGroupIcons && isValidGroupIconId(customGroupIcons[customId])) {
      return customGroupIcons[customId];
    }
    const found = Array.isArray(customGroups) ? customGroups.find((g) => g.id === customId) : null;
    return normaliseCustomIconId(found?.icon);
  }
  const key = normaliseSectionId(sectionId);
  return BUILTIN_SECTION_ICONS[key] ?? DEFAULT_CUSTOM_GROUP_ICON;
}

export function setCustomGroupIcon(groupId, iconId) {
  if (typeof groupId !== "string" || !state.customGroups.groups.some((g) => g.id === groupId)) {
    return false;
  }
  const resolved = normaliseCustomIconId(iconId);
  const groups = state.customGroups.groups.map((g) =>
    g.id === groupId ? { ...g, icon: resolved } : g);
  const customGroupIcons = {
    ...state.customGroupIcons,
    [groupId]: resolved,
  };
  update({
    customGroups: { ...state.customGroups, groups },
    customGroupIcons,
  });
  return true;
}

export function sectionIconSvg(jsx, sectionId) {
  const iconId = getGroupIconId(sectionId);
  return renderLineArtIcon(jsx, iconId, {
    size: 14,
    className: "t3-section-icon",
    dataAttr: "data-t3-section-icon",
  });
}

export function sectionHeaderLabel(jsx, sectionId, label) {
  return jsx("span", {
    className: "t3-section-label-inner",
    children: [
      sectionIconSvg(jsx, sectionId),
      jsx("span", { className: "t3-section-label-text", children: label }, "text"),
    ],
  }, `label-${sectionId}`);
}

export function toggleSectionMenu(rawId, rect = null, kind = "options") {
  const id = normaliseSectionId(rawId) ?? (typeof rawId === "string" ? rawId : "");
  if (!id) return false;
  const normalizedKind = kind === "sort" ? "sort" : kind === "visibility" ? "visibility" : "options";
  if (state.openMenu?.id === id && (state.openMenu?.kind ?? "options") === normalizedKind) {
    update({ openMenu: null });
    return false;
  }
  const anchor = rect && typeof rect === "object"
    ? {
        top: Number(rect.top) || 0,
        right: Number(rect.right) || 0,
        bottom: Number(rect.bottom) || 0,
        left: Number(rect.left) || 0,
      }
    : { top: 0, right: 0, bottom: 0, left: 0 };
  update({ openMenu: { id, kind: normalizedKind, rect: anchor } });
  return true;
}

export function toggleSectionSortMenu(id, rect = null) {
  return toggleSectionMenu(id, rect, "sort");
}

export function toggleSectionVisibilityMenu(rect = null) {
  return toggleSectionMenu("__builtin-visibility__", rect, "visibility");
}

export function closeSectionMenu() {
  if (!state.openMenu) return;
  update({ openMenu: null });
}

export function openRenameCustomGroup(groupId) {
  if (typeof groupId !== "string" || !state.customGroups.groups.some((g) => g.id === groupId)) {
    return false;
  }
  update({ openMenu: null, renamingGroupId: groupId, iconPickerGroupId: null });
  return true;
}

export function closeRenameCustomGroup() {
  if (!state.renamingGroupId) return;
  update({ renamingGroupId: null });
}

export function openIconPickerForCustomGroup(groupId) {
  if (typeof groupId !== "string" || !state.customGroups.groups.some((g) => g.id === groupId)) {
    return false;
  }
  update({ openMenu: null, renamingGroupId: null, iconPickerGroupId: groupId });
  return true;
}

export function closeIconPickerForCustomGroup() {
  if (!state.iconPickerGroupId) return;
  update({ iconPickerGroupId: null });
}

export function getCustomGroupForThread(threadKey) {
  if (typeof threadKey !== "string" || !threadKey) return null;
  const groupId = state.customGroups.assignments[threadKey];
  if (!groupId) return null;
  return state.customGroups.groups.find((g) => g.id === groupId) ?? null;
}

// Track the latest visible key list per section, thread -> section lookup, and last inbox key.
const lastSectionThreadKeys = new Map();
const lastThreadSectionByKey = new Map();
const knownOrchestratorKeys = new Set();
let lastInboxKey = null;

export function getSectionForThread(threadKey) {
  if (typeof threadKey !== "string" || !threadKey) return null;
  if (lastThreadSectionByKey.has(threadKey)) return lastThreadSectionByKey.get(threadKey);
  const customGroup = getCustomGroupForThread(threadKey);
  if (customGroup) return customSectionId(customGroup.id);
  return "everything";
}

export function getPinnedThreadsForSection(sectionId, pinnedThreads = state.pinnedThreads) {
  const key = normaliseSectionId(sectionId);
  if (!key || !pinnedThreads || !Array.isArray(pinnedThreads[key])) return [];
  return pinnedThreads[key];
}

export function isThreadPinnedInGroup(sectionId, threadKey, pinnedThreads = state.pinnedThreads) {
  if (typeof threadKey !== "string" || !threadKey) return false;
  return getPinnedThreadsForSection(sectionId, pinnedThreads).includes(threadKey);
}

export function pinThreadInGroup(sectionId, threadKey) {
  const secId = normaliseSectionId(sectionId);
  if (!secId || typeof threadKey !== "string" || !threadKey) return false;
  const known = allKnownSectionIds(state.customGroups.groups);
  if (!known.includes(secId)) return false;
  const current = getPinnedThreadsForSection(secId);
  if (current.includes(threadKey)) return true;
  update({
    pinnedThreads: {
      ...state.pinnedThreads,
      [secId]: [threadKey, ...current],
    },
  });
  return true;
}

export function unpinThreadInGroup(sectionId, threadKey) {
  const secId = normaliseSectionId(sectionId);
  if (!secId || typeof threadKey !== "string" || !threadKey) return false;
  const current = getPinnedThreadsForSection(secId);
  if (!current.includes(threadKey)) return false;
  const nextList = current.filter((k) => k !== threadKey);
  const pinnedThreads = { ...state.pinnedThreads };
  if (nextList.length > 0) pinnedThreads[secId] = nextList;
  else delete pinnedThreads[secId];
  update({ pinnedThreads });
  return true;
}

export function toggleThreadPinInGroup(sectionId, threadKey) {
  const secId = normaliseSectionId(sectionId ?? getSectionForThread(threadKey));
  if (!secId || typeof threadKey !== "string" || !threadKey) return false;
  if (isThreadPinnedInGroup(secId, threadKey)) {
    unpinThreadInGroup(secId, threadKey);
    return false;
  }
  return pinThreadInGroup(secId, threadKey);
}

// Multi-select mode state & batch helpers (ephemeral UI state; not persisted to localStorage).
export function isMultiSelectMode(sidebarState = state) {
  return Boolean(sidebarState?.multiSelectMode);
}

export function getSelectedThreadKeys(sidebarState = state) {
  return Array.isArray(sidebarState?.selectedThreadKeys) ? sidebarState.selectedThreadKeys : [];
}

export function getSelectedThreadCount(sidebarState = state) {
  return getSelectedThreadKeys(sidebarState).length;
}

export function isThreadSelected(threadKey, sidebarState = state) {
  if (typeof threadKey !== "string" || !threadKey) return false;
  return getSelectedThreadKeys(sidebarState).includes(threadKey);
}

export function enterMultiSelectMode(threadKey = null) {
  const current = getSelectedThreadKeys();
  const nextKeys = [...current];
  if (typeof threadKey === "string" && threadKey && threadKey !== lastInboxKey && !nextKeys.includes(threadKey)) {
    nextKeys.push(threadKey);
  }
  update({ multiSelectMode: true, selectedThreadKeys: nextKeys });
  return true;
}

export function exitMultiSelectMode() {
  if (!state.multiSelectMode && (!Array.isArray(state.selectedThreadKeys) || state.selectedThreadKeys.length === 0)) {
    return false;
  }
  update({ multiSelectMode: false, selectedThreadKeys: [] });
  return true;
}

export function clearThreadSelection() {
  return exitMultiSelectMode();
}

export function selectThreadKey(threadKey) {
  if (typeof threadKey !== "string" || !threadKey || threadKey === lastInboxKey) return false;
  const current = getSelectedThreadKeys();
  if (current.includes(threadKey) && state.multiSelectMode) return true;
  const nextKeys = current.includes(threadKey) ? current : [...current, threadKey];
  update({ multiSelectMode: true, selectedThreadKeys: nextKeys });
  return true;
}

export function deselectThreadKey(threadKey) {
  if (typeof threadKey !== "string" || !threadKey) return false;
  const current = getSelectedThreadKeys();
  if (!current.includes(threadKey)) {
    if (current.length === 0 && state.multiSelectMode) {
      update({ multiSelectMode: false, selectedThreadKeys: [] });
    }
    return false;
  }
  const nextKeys = current.filter((k) => k !== threadKey);
  update({
    multiSelectMode: nextKeys.length > 0,
    selectedThreadKeys: nextKeys,
  });
  return true;
}

export function toggleThreadSelected(threadKey) {
  if (typeof threadKey !== "string" || !threadKey || threadKey === lastInboxKey) return false;
  if (isThreadSelected(threadKey)) {
    deselectThreadKey(threadKey);
    return false;
  }
  selectThreadKey(threadKey);
  return true;
}

const OVERLAY_ESCAPE_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[aria-modal="true"]',
  'dialog[open]',
  '[data-slot$="-popup"][data-open]',
  '[data-slot$="-popup"][data-state="open"]',
  '[data-slot="dialog-content"][data-state="open"]',
  '[data-slot="alert-dialog-content"][data-state="open"]',
  '[data-slot="popover-content"][data-state="open"]',
  '[data-slot="dropdown-menu-content"][data-state="open"]',
  '[data-slot="context-menu-content"][data-state="open"]',
  '[data-radix-popper-content-wrapper] [data-state="open"]',
].join(", ");

function hasOpenOverlayDialogOrMenu(event) {
  if (typeof event?.target?.closest === "function" && event.target.closest(OVERLAY_ESCAPE_SELECTOR)) {
    return true;
  }
  const doc = event?.target?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (typeof doc?.querySelector === "function" && doc.querySelector(OVERLAY_ESCAPE_SELECTOR)) {
    return true;
  }
  return false;
}

export function pruneSelectedThreadKeys(
  validKeys,
  { getKey = (thread) => `${thread.environmentId}:${thread.id}` } = {},
) {
  const current = getSelectedThreadKeys();
  if (!state.multiSelectMode && current.length === 0) return false;
  let liveKeys;
  if (validKeys instanceof Set) {
    liveKeys = validKeys;
  } else if (Array.isArray(validKeys)) {
    liveKeys = new Set();
    for (const item of validKeys) {
      if (typeof item === "string") {
        if (item) liveKeys.add(item);
      } else if (item && typeof item === "object") {
        if (isArchivedThread(item) || isInboxThread(item)) continue;
        const key = getKey(item);
        if (typeof key === "string" && key) liveKeys.add(key);
      }
    }
  } else {
    return false;
  }
  const nextKeys = current.filter((key) => key !== lastInboxKey && liveKeys.has(key));
  const nextMode = nextKeys.length > 0;
  if (nextKeys.length === current.length && nextMode === Boolean(state.multiSelectMode)) {
    return false;
  }
  update({
    multiSelectMode: nextMode,
    selectedThreadKeys: nextKeys,
  });
  return true;
}

export function handleMultiSelectKeyDown(event) {
  if (!state.multiSelectMode) return false;
  if (event?.key !== "Escape") return false;
  if (event?.defaultPrevented) return false;
  const tag = String(event?.target?.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event?.target?.isContentEditable) {
    return false;
  }
  if (hasOpenOverlayDialogOrMenu(event)) return false;
  event.preventDefault?.();
  event.stopPropagation?.();
  exitMultiSelectMode();
  return true;
}

function normaliseThreadKeyList(threadKeys) {
  if (!Array.isArray(threadKeys)) return [];
  const out = [];
  const seen = new Set();
  for (const key of threadKeys) {
    if (typeof key !== "string" || !key || key === lastInboxKey || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function pinThreadsInGroups(threadKeys) {
  const keys = normaliseThreadKeyList(threadKeys);
  if (keys.length === 0) return false;
  const known = new Set(allKnownSectionIds(state.customGroups.groups));
  const pinnedThreads = { ...state.pinnedThreads };
  let changed = false;
  for (const key of keys) {
    const secId = normaliseSectionId(getSectionForThread(key));
    if (!secId || !known.has(secId)) continue;
    const current = Array.isArray(pinnedThreads[secId]) ? pinnedThreads[secId] : [];
    if (current.includes(key)) continue;
    pinnedThreads[secId] = [key, ...current];
    changed = true;
  }
  if (!changed) return false;
  update({ pinnedThreads });
  return true;
}

export function unpinThreadsInGroups(threadKeys) {
  const keys = normaliseThreadKeyList(threadKeys);
  if (keys.length === 0) return false;
  const pinnedThreads = { ...state.pinnedThreads };
  let changed = false;
  for (const key of keys) {
    const secId = normaliseSectionId(getSectionForThread(key));
    if (!secId) continue;
    const current = Array.isArray(pinnedThreads[secId]) ? pinnedThreads[secId] : [];
    if (!current.includes(key)) continue;
    const nextList = current.filter((k) => k !== key);
    if (nextList.length > 0) pinnedThreads[secId] = nextList;
    else delete pinnedThreads[secId];
    changed = true;
  }
  if (!changed) return false;
  update({ pinnedThreads });
  return true;
}

export function assignThreadsToCustomGroup(threadKeys, groupId) {
  const keys = normaliseThreadKeyList(threadKeys);
  if (keys.length === 0) return false;
  if (!state.customGroups.groups.some((g) => g.id === groupId)) return false;
  const assignments = { ...state.customGroups.assignments };
  const targetSecId = customSectionId(groupId);
  const next = {};
  let seenUpdated = null;
  for (const threadKey of keys) {
    const prevGroupId = assignments[threadKey];
    assignments[threadKey] = groupId;
    if (!state.seenOrchestrators[threadKey]) {
      if (!seenUpdated) {
        seenUpdated = {
          ...normaliseSeenOrchestrators(readJson(seenOrchestratorsKey)),
          ...state.seenOrchestrators,
        };
      }
      seenUpdated[threadKey] = true;
    }
    if (prevGroupId && prevGroupId !== groupId) {
      pruneThreadFromSectionState(customSectionId(prevGroupId), threadKey, next);
    } else if (!prevGroupId) {
      const sourceSecId = normaliseSectionId(getSectionForThread(threadKey));
      if (sourceSecId && sourceSecId !== targetSecId) {
        pruneThreadFromSectionState(sourceSecId, threadKey, next);
      } else {
        for (const builtInSec of sectionIds) {
          if (isThreadPinnedInGroup(builtInSec, threadKey, next.pinnedThreads ?? state.pinnedThreads)) {
            pruneThreadFromSectionState(builtInSec, threadKey, next);
          }
        }
      }
    }
  }
  next.customGroups = { ...state.customGroups, assignments };
  if (seenUpdated) next.seenOrchestrators = seenUpdated;
  update(next);
  return true;
}

export function unassignThreadsFromCustomGroup(threadKeys) {
  const keys = normaliseThreadKeyList(threadKeys);
  if (keys.length === 0) return false;
  const assignments = { ...state.customGroups.assignments };
  const next = {};
  let seenUpdated = null;
  let changed = false;
  for (const threadKey of keys) {
    if (!(threadKey in assignments)) continue;
    const prevGroupId = assignments[threadKey];
    delete assignments[threadKey];
    changed = true;
    if (!state.seenOrchestrators[threadKey]) {
      if (!seenUpdated) {
        seenUpdated = {
          ...normaliseSeenOrchestrators(readJson(seenOrchestratorsKey)),
          ...state.seenOrchestrators,
        };
      }
      seenUpdated[threadKey] = true;
    }
    if (prevGroupId) {
      pruneThreadFromSectionState(customSectionId(prevGroupId), threadKey, next);
    }
  }
  if (!changed) return false;
  next.customGroups = { ...state.customGroups, assignments };
  if (seenUpdated) next.seenOrchestrators = seenUpdated;
  update(next);
  return true;
}

function pruneThreadFromSectionState(secId, threadKey, next) {
  if (!secId) return;
  const orderSource = next.threadOrder ?? state.threadOrder;
  if (Array.isArray(orderSource[secId]) && orderSource[secId].includes(threadKey)) {
    const filtered = orderSource[secId].filter((k) => k !== threadKey);
    const threadOrder = { ...orderSource };
    if (filtered.length > 0) threadOrder[secId] = filtered;
    else delete threadOrder[secId];
    next.threadOrder = threadOrder;
  }
  const pinnedSource = next.pinnedThreads ?? state.pinnedThreads;
  if (Array.isArray(pinnedSource[secId]) && pinnedSource[secId].includes(threadKey)) {
    const filtered = pinnedSource[secId].filter((k) => k !== threadKey);
    const pinnedThreads = { ...pinnedSource };
    if (filtered.length > 0) pinnedThreads[secId] = filtered;
    else delete pinnedThreads[secId];
    next.pinnedThreads = pinnedThreads;
  }
}

const BLOCKED_UPSTREAM_MENU_IDS = new Set(["pin", "unpin", "group", "groups", "ungroup"]);

function isOrganizeSubmenu(item) {
  if (!item || typeof item !== "object") return false;
  if (typeof item.id === "string" && item.id.toLowerCase() === "organize") return true;
  if (typeof item.label === "string" && item.label.trim().toLowerCase() === "organize") return true;
  return false;
}

function filterUpstreamContextMenuItems(items) {
  if (!Array.isArray(items)) return items;
  const out = [];
  for (const item of items) {
    if (!item || BLOCKED_UPSTREAM_MENU_IDS.has(item.id)) continue;
    if (Array.isArray(item.children)) {
      const nextChildren = filterUpstreamContextMenuItems(item.children);
      if (nextChildren.length === 0) continue;
      if (isOrganizeSubmenu(item) && nextChildren.length === 1) {
        out.push(nextChildren[0]);
        continue;
      }
      out.push({ ...item, children: nextChildren });
      continue;
    }
    out.push(item);
  }
  return out;
}

function findMenuItemById(items, id) {
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    if (!item) continue;
    if (item.id === id) return item;
    if (Array.isArray(item.children)) {
      const found = findMenuItemById(item.children, id);
      if (found) return found;
    }
  }
  return null;
}

export function appendCustomGroupContextMenu(items, threadKey, options = {}) {
  if (!Array.isArray(items)) return items;
  // Remove upstream global Pin/Unpin and folder-group items (including nested inside Organize)
  // so custom groups & per-group pinning are the sole model.
  const filtered = filterUpstreamContextMenuItems(items);
  const isInbox = Boolean(options?.isInbox) || options?.sectionId === "inbox" || (typeof threadKey === "string" && threadKey === lastInboxKey);
  const inMultiSelect = !isInbox && isMultiSelectMode();
  const selectedKeys = inMultiSelect ? getSelectedThreadKeys() : [];
  const targetIsSelected = inMultiSelect && typeof threadKey === "string" && selectedKeys.includes(threadKey);

  // When right-clicking a selected thread in multi-select mode, present bulk actions for all selected threads.
  if (targetIsSelected && selectedKeys.length > 0) {
    const count = selectedKeys.length;
    const bulkResult = [
      { id: "trial:deselect", label: "Deselect" },
      { id: "trial:clear-selection", label: "Clear selection" },
    ];

    const allPinned = selectedKeys.every((key) => {
      const secId = normaliseSectionId(getSectionForThread(key));
      return Boolean(secId && isThreadPinnedInGroup(secId, key));
    });
    bulkResult.push({
      id: allPinned ? "trial:bulk-unpin-in-group" : "trial:bulk-pin-in-group",
      label: allPinned ? `Unpin in group (${count})` : `Pin in group (${count})`,
      separatorBefore: true,
    });

    if (state.customGroups.groups.length > 0) {
      const anyAssigned = selectedKeys.some((key) => Boolean(getCustomGroupForThread(key)));
      const moveChildren = state.customGroups.groups.map((g) => {
        const allInThisGroup = selectedKeys.every((key) => state.customGroups.assignments[key] === g.id);
        return {
          id: `trial:bulk-move-to-group:${g.id}`,
          label: allInThisGroup ? `✓ ${g.name}` : g.name,
          disabled: allInThisGroup,
        };
      });
      if (anyAssigned) {
        moveChildren.push({
          id: "trial:bulk-unassign-custom-group",
          label: "Everything else (remove from group)",
          separatorBefore: true,
        });
      }
      bulkResult.push({
        id: "trial:bulk-move-to-group",
        label: `Move to group (${count})`,
        children: moveChildren,
      });
    }

    const snoozeItem = findMenuItemById(filtered, "snooze");
    const unsnoozeItem = findMenuItemById(filtered, "unsnooze");
    let addedLifecycleSep = false;
    if (snoozeItem && Array.isArray(snoozeItem.children) && snoozeItem.children.length > 0) {
      bulkResult.push({
        id: "trial:bulk-snooze",
        label: `Snooze (${count})`,
        disabled: Boolean(snoozeItem.disabled),
        separatorBefore: true,
        children: snoozeItem.children.map((child) => ({
          ...child,
          id: typeof child.id === "string" && child.id.startsWith("snooze:")
            ? `trial:bulk-${child.id}`
            : child.id,
        })),
      });
      addedLifecycleSep = true;
    } else if (unsnoozeItem) {
      bulkResult.push({
        id: "trial:bulk-unsnooze",
        label: `Wake (${count})`,
        separatorBefore: true,
      });
      addedLifecycleSep = true;
    }

    const settleItem = findMenuItemById(filtered, "settle");
    const unsettleItem = findMenuItemById(filtered, "unsettle");
    if (settleItem) {
      bulkResult.push({
        id: "trial:bulk-settle",
        label: `Settle (${count})`,
        ...(!addedLifecycleSep ? { separatorBefore: true } : {}),
      });
      addedLifecycleSep = true;
    } else if (unsettleItem) {
      bulkResult.push({
        id: "trial:bulk-unsettle",
        label: `Un-settle (${count})`,
        ...(!addedLifecycleSep ? { separatorBefore: true } : {}),
      });
      addedLifecycleSep = true;
    }

    const archiveItem = findMenuItemById(filtered, "archive");
    const isThreadRunning = typeof options?.isThreadRunning === "function" ? options.isThreadRunning : null;
    const hasRunningSelected = Boolean(archiveItem?.disabled) || (
      isThreadRunning ? selectedKeys.some((key) => Boolean(isThreadRunning(key))) : false
    );
    if (archiveItem) {
      bulkResult.push({
        id: "trial:bulk-archive",
        label: `Archive (${count})`,
        destructive: true,
        disabled: hasRunningSelected,
        separatorBefore: true,
      });
    }

    return bulkResult;
  }

  const result = [];
  if (inMultiSelect && typeof threadKey === "string" && threadKey) {
    result.push({ id: "trial:select", label: "Select" });
    if (selectedKeys.length > 0) {
      result.push({
        id: "trial:clear-selection",
        label: `Clear selection (${selectedKeys.length})`,
      });
    }
  }
  if (!isInbox && typeof threadKey === "string" && threadKey) {
    const sectionId = normaliseSectionId(options?.sectionId ?? getSectionForThread(threadKey));
    if (sectionId) {
      const pinnedInGroup = isThreadPinnedInGroup(sectionId, threadKey);
      result.push({
        id: pinnedInGroup ? "trial:unpin-in-group" : "trial:pin-in-group",
        label: pinnedInGroup ? "Unpin in group" : "Pin in group",
        ...(inMultiSelect ? { separatorBefore: true } : {}),
      });
    }
  }
  result.push(...filtered);
  const group = getCustomGroupForThread(threadKey);
  if (!isInbox && typeof threadKey === "string" && threadKey && state.customGroups.groups.length > 0) {
    const moveChildren = state.customGroups.groups.map((g) => ({
      id: `trial:move-to-group:${g.id}`,
      label: group?.id === g.id ? `✓ ${g.name}` : g.name,
      disabled: group?.id === g.id,
    }));
    if (group) {
      moveChildren.push({
        id: "trial:unassign-custom-group",
        label: "Everything else (remove from group)",
      });
    }
    result.push({
      id: "trial:move-to-group",
      label: "Move to group",
      children: moveChildren,
    });
  }
  if (group) {
    result.push({
      id: "trial:unassign-custom-group",
      label: `Remove from ${group.name}`,
    });
  }
  if (!isInbox && !inMultiSelect && typeof threadKey === "string" && threadKey) {
    result.push({
      id: "trial:select",
      label: "Select",
      separatorBefore: true,
    });
  }
  return result;
}

export async function executeBulkContextMenuAction(actionId, {
  threadKey = null,
  selectedKeys = null,
  resolveRef = null,
  resolveSnoozeUntil = null,
  canMutate = null,
  isThreadRunning = null,
  onBulkSnooze = null,
  onSnooze = null,
  onUnsnooze = null,
  onBulkSettle = null,
  onSettle = null,
  onUnsettle = null,
  onArchive = null,
  onError = null,
  confirmArchive = null,
} = {}) {
  if (typeof actionId !== "string" || !actionId.startsWith("trial:")) return false;
  const keys = normaliseThreadKeyList(
    Array.isArray(selectedKeys) ? selectedKeys : getSelectedThreadKeys(),
  );
  const checkMutate = (isTriage) => (
    typeof canMutate !== "function" || Boolean(canMutate(keys, { isTriage, actionId }))
  );

  if (actionId === "trial:select") {
    notifySidebarUserAction();
    enterMultiSelectMode(threadKey);
    return true;
  }
  if (actionId === "trial:deselect") {
    notifySidebarUserAction();
    deselectThreadKey(threadKey);
    return true;
  }
  if (actionId === "trial:clear-selection") {
    notifySidebarUserAction();
    exitMultiSelectMode();
    return true;
  }
  if (actionId.startsWith("trial:bulk-move-to-group:")) {
    const groupId = actionId.slice("trial:bulk-move-to-group:".length);
    if (keys.length > 0 && groupId) {
      notifySidebarUserAction();
      assignThreadsToCustomGroup(keys, groupId);
    }
    return true;
  }
  if (actionId === "trial:bulk-unassign-custom-group") {
    if (keys.length > 0) {
      notifySidebarUserAction();
      unassignThreadsFromCustomGroup(keys);
    }
    return true;
  }
  if (actionId === "trial:bulk-pin-in-group") {
    if (keys.length > 0) {
      notifySidebarUserAction();
      pinThreadsInGroups(keys);
    }
    return true;
  }
  if (actionId === "trial:bulk-unpin-in-group") {
    if (keys.length > 0) {
      notifySidebarUserAction();
      unpinThreadsInGroups(keys);
    }
    return true;
  }
  if (actionId.startsWith("trial:bulk-snooze:")) {
    if (keys.length === 0) return true;
    if (!checkMutate(true)) return true;
    const preset = actionId.slice("trial:bulk-snooze:".length);
    const snoozeUntil = typeof resolveSnoozeUntil === "function" ? await resolveSnoozeUntil(preset) : null;
    if (!snoozeUntil) return true;
    notifySidebarUserAction();
    if (typeof onBulkSnooze === "function") {
      await onBulkSnooze(keys, snoozeUntil);
    } else if (typeof onSnooze === "function") {
      const coSnoozingKeys = new Set(keys);
      for (const key of keys) {
        const ref = typeof resolveRef === "function" ? resolveRef(key) : key;
        if (ref) onSnooze(ref, snoozeUntil, { coSnoozingKeys });
      }
    }
    exitMultiSelectMode();
    return true;
  }
  if (actionId === "trial:bulk-unsnooze") {
    if (keys.length === 0) return true;
    if (!checkMutate(true)) return true;
    if (typeof onUnsnooze === "function") {
      notifySidebarUserAction();
      for (const key of keys) {
        const ref = typeof resolveRef === "function" ? resolveRef(key) : key;
        if (ref) onUnsnooze(ref);
      }
    }
    exitMultiSelectMode();
    return true;
  }
  if (actionId === "trial:bulk-settle") {
    if (keys.length === 0) return true;
    if (!checkMutate(true)) return true;
    notifySidebarUserAction();
    if (typeof onBulkSettle === "function") {
      await onBulkSettle(keys);
    } else if (typeof onSettle === "function") {
      const coSettlingKeys = new Set(keys);
      for (const key of keys) {
        const ref = typeof resolveRef === "function" ? resolveRef(key) : key;
        if (ref) onSettle(ref, { coSettlingKeys });
      }
    }
    exitMultiSelectMode();
    return true;
  }
  if (actionId === "trial:bulk-unsettle") {
    if (keys.length === 0) return true;
    if (!checkMutate(true)) return true;
    if (typeof onUnsettle === "function") {
      notifySidebarUserAction();
      for (const key of keys) {
        const ref = typeof resolveRef === "function" ? resolveRef(key) : key;
        if (ref) onUnsettle(ref);
      }
    }
    exitMultiSelectMode();
    return true;
  }
  if (actionId === "trial:bulk-archive") {
    if (keys.length === 0) return true;
    if (!checkMutate(false)) return true;
    const runningKeys = typeof isThreadRunning === "function"
      ? keys.filter((key) => Boolean(isThreadRunning(key)))
      : [];
    if (runningKeys.length > 0) {
      if (typeof onError === "function") {
        onError({
          failedKeys: runningKeys,
          count: runningKeys.length,
          firstError: "Cannot archive running threads.",
          reason: "running",
        });
      }
      return true;
    }
    if (typeof confirmArchive === "function") {
      const confirmed = await confirmArchive(keys.length);
      if (!confirmed) return true;
    }
    notifySidebarUserAction();
    const failedKeys = [];
    const errors = [];
    if (typeof onArchive === "function") {
      for (const key of keys) {
        const ref = typeof resolveRef === "function" ? resolveRef(key) : key;
        if (!ref) continue;
        try {
          const res = await onArchive(ref, key);
          if (res && (res._tag === "Failure" || res.ok === false)) {
            if (!res.cancelled && !res.archived) {
              failedKeys.push(key);
            }
            if (!res.cancelled) {
              const errMsg = typeof res.error === "string"
                ? res.error
                : (res.error instanceof Error
                  ? res.error.message
                  : (typeof res.message === "string" ? res.message : null));
              errors.push(errMsg);
            }
          }
        } catch (err) {
          failedKeys.push(key);
          errors.push(err instanceof Error ? err.message : String(err || ""));
        }
      }
    }
    if (errors.length > 0 && typeof onError === "function") {
      onError({
        failedKeys,
        count: errors.length,
        firstError: errors.find((msg) => typeof msg === "string" && msg.length > 0) ?? null,
        reason: "archive-failed",
      });
    }
    if (failedKeys.length > 0) {
      update({ multiSelectMode: true, selectedThreadKeys: failedKeys });
    } else {
      exitMultiSelectMode();
    }
    return true;
  }
  return false;
}

// Auto-seed orchestrator threads into the standard "Orchestrators" group ONCE when first seen.
// Once recorded in seenOrchestrators, moving an orchestrator out of "Orchestrators" is respected
// permanently and never forced back on subsequent renders.
export function autoSeedOrchestratorThreads(
  threads,
  { getKey = (thread) => `${thread.environmentId}:${thread.id}`, isSnoozed = () => false } = {},
) {
  if (!Array.isArray(threads) || threads.length === 0) return false;
  // Re-read storage before writing so seeding never clobbers groups, assignments, or seen flags created in another window.
  const rawStoredGroups = readJson(customGroupsKey);
  const hasStoredGroups = rawStoredGroups !== null && typeof rawStoredGroups === "object" && !Array.isArray(rawStoredGroups);
  const storedCustomGroups = hasStoredGroups ? normaliseCustomGroups(rawStoredGroups) : null;
  const baseGroups = storedCustomGroups ? storedCustomGroups.groups : state.customGroups.groups;
  if (!baseGroups.some((g) => g.id === ORCHESTRATORS_GROUP_ID)) return false;

  const storedSeen = normaliseSeenOrchestrators(readJson(seenOrchestratorsKey));
  const nextSeen = { ...state.seenOrchestrators, ...storedSeen };
  const nextAssignments = storedCustomGroups
    ? { ...storedCustomGroups.assignments }
    : { ...state.customGroups.assignments };

  let seenChanged = false;
  let assignChanged = false;
  for (const thread of threads) {
    if (!thread || !isOrchestratorThread(thread)) continue;
    if (isInboxThread(thread) || isArchivedThread(thread) || isSettledThread(thread) || isSnoozed(thread)) continue;
    const key = getKey(thread);
    if (typeof key !== "string" || !key) continue;
    if (nextSeen[key]) continue;
    nextSeen[key] = true;
    seenChanged = true;
    if (!nextAssignments[key]) {
      nextAssignments[key] = ORCHESTRATORS_GROUP_ID;
      assignChanged = true;
    }
  }
  if (!seenChanged && !assignChanged) return false;
  const next = { seenOrchestrators: nextSeen };
  if (assignChanged) {
    const storedIcons = normaliseCustomGroupIcons(readJson(customGroupIconsKey), baseGroups);
    const mergedGroups = baseGroups.map((g) => ({
      ...g,
      icon: storedIcons[g.id] ?? g.icon ?? DEFAULT_CUSTOM_GROUP_ICON,
    }));
    next.customGroups = { groups: mergedGroups, assignments: nextAssignments };
    next.customGroupIcons = storedIcons;
    next.order = normaliseOrder(readJson(orderKey) ?? state.order, mergedGroups);
  }
  update(next, { userAction: false });
  return true;
}

// Custom named groups CRUD and thread assignment overrides.
export function createCustomGroup(name, options = {}) {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) return null;
  customGroupCounter += 1;
  const id = `grp-${Date.now().toString(36)}-${customGroupCounter}`;
  const icon = normaliseCustomIconId(options?.icon);
  const keepPendingInGroup = Boolean(options?.keepPendingInGroup);
  const group = { id, name: trimmed, expanded: true, icon, keepPendingInGroup };
  const customGroups = {
    groups: [...state.customGroups.groups, group],
    assignments: { ...state.customGroups.assignments },
  };
  const customGroupIcons = {
    ...state.customGroupIcons,
    [id]: icon,
  };
  const secId = customSectionId(id);
  const order = normaliseOrder([...state.order, secId], customGroups.groups);
  const compact = Boolean(options?.compact);
  const next = { customGroups, customGroupIcons, order };
  if (compact || typeof options?.compact === "boolean") {
    next.compactSections = { ...state.compactSections, [secId]: compact };
  }
  update(next);
  return group;
}

export function renameCustomGroup(groupId, newName) {
  const trimmed = typeof newName === "string" ? newName.trim() : "";
  if (!trimmed) return false;
  const index = state.customGroups.groups.findIndex((g) => g.id === groupId);
  if (index < 0) return false;
  const groups = state.customGroups.groups.map((g) =>
    g.id === groupId ? { ...g, name: trimmed } : g);
  update({ customGroups: { ...state.customGroups, groups } });
  return true;
}

export function deleteCustomGroup(groupId) {
  if (!state.customGroups.groups.some((g) => g.id === groupId)) return false;
  const groups = state.customGroups.groups.filter((g) => g.id !== groupId);
  const assignments = {};
  for (const [threadKey, assignedId] of Object.entries(state.customGroups.assignments)) {
    if (assignedId !== groupId) assignments[threadKey] = assignedId;
  }
  const secId = customSectionId(groupId);
  const order = state.order.filter((id) => id !== secId);
  const pinnedGroups = state.pinnedGroups.filter((id) => id !== secId);
  const next = {
    customGroups: { groups, assignments },
    order,
    pinnedGroups,
    ...(state.openMenu?.id === secId ? { openMenu: null } : {}),
    ...(state.renamingGroupId === groupId ? { renamingGroupId: null } : {}),
    ...(state.iconPickerGroupId === groupId ? { iconPickerGroupId: null } : {}),
  };
  if (groupId in state.customGroupIcons) {
    const customGroupIcons = { ...state.customGroupIcons };
    delete customGroupIcons[groupId];
    next.customGroupIcons = customGroupIcons;
  }
  if (secId in state.compactSections) {
    const compactSections = { ...state.compactSections };
    delete compactSections[secId];
    next.compactSections = compactSections;
  }
  if (secId in state.hideOrchestratorSuffix) {
    const hideOrchestratorSuffix = { ...state.hideOrchestratorSuffix };
    delete hideOrchestratorSuffix[secId];
    next.hideOrchestratorSuffix = hideOrchestratorSuffix;
  }
  if (secId in state.threadOrder) {
    const threadOrder = { ...state.threadOrder };
    delete threadOrder[secId];
    next.threadOrder = threadOrder;
  }
  if (secId in state.pinnedThreads) {
    const pinnedThreads = { ...state.pinnedThreads };
    delete pinnedThreads[secId];
    next.pinnedThreads = pinnedThreads;
  }
  if (secId in state.sectionInputLevels) {
    const sectionInputLevels = { ...state.sectionInputLevels };
    delete sectionInputLevels[secId];
    next.sectionInputLevels = sectionInputLevels;
  }
  update(next);
  return true;
}

export function toggleCustomGroupExpanded(groupId) {
  if (!state.customGroups.groups.some((g) => g.id === groupId)) return false;
  const groups = state.customGroups.groups.map((g) =>
    g.id === groupId ? { ...g, expanded: g.expanded === false } : g);
  update({ customGroups: { ...state.customGroups, groups } });
  return true;
}

export function assignThreadToCustomGroup(threadKey, groupId) {
  if (typeof threadKey !== "string" || !threadKey) return false;
  if (!state.customGroups.groups.some((g) => g.id === groupId)) return false;
  const prevGroupId = state.customGroups.assignments[threadKey];
  const assignments = { ...state.customGroups.assignments, [threadKey]: groupId };
  const next = { customGroups: { ...state.customGroups, assignments } };
  if (!state.seenOrchestrators[threadKey]) {
    next.seenOrchestrators = {
      ...normaliseSeenOrchestrators(readJson(seenOrchestratorsKey)),
      ...state.seenOrchestrators,
      [threadKey]: true,
    };
  }
  const targetSecId = customSectionId(groupId);
  if (prevGroupId && prevGroupId !== groupId) {
    pruneThreadFromSectionState(customSectionId(prevGroupId), threadKey, next);
  } else if (!prevGroupId) {
    const sourceSecId = normaliseSectionId(getSectionForThread(threadKey));
    if (sourceSecId && sourceSecId !== targetSecId) {
      pruneThreadFromSectionState(sourceSecId, threadKey, next);
    } else {
      for (const builtInSec of sectionIds) {
        if (isThreadPinnedInGroup(builtInSec, threadKey)) {
          pruneThreadFromSectionState(builtInSec, threadKey, next);
        }
      }
    }
  }
  update(next);
  return true;
}

export function unassignThreadFromCustomGroup(threadKey) {
  if (typeof threadKey !== "string" || !(threadKey in state.customGroups.assignments)) return false;
  const prevGroupId = state.customGroups.assignments[threadKey];
  const assignments = { ...state.customGroups.assignments };
  delete assignments[threadKey];
  const next = { customGroups: { ...state.customGroups, assignments } };
  if (!state.seenOrchestrators[threadKey]) {
    next.seenOrchestrators = {
      ...normaliseSeenOrchestrators(readJson(seenOrchestratorsKey)),
      ...state.seenOrchestrators,
      [threadKey]: true,
    };
  }
  if (prevGroupId) {
    pruneThreadFromSectionState(customSectionId(prevGroupId), threadKey, next);
  }
  update(next);
  return true;
}

export function getThreadOrderForSection(sectionId, threadOrder = state.threadOrder) {
  const key = normaliseCompactSectionId(sectionId);
  if (!key || !threadOrder || !Array.isArray(threadOrder[key])) return [];
  return threadOrder[key];
}

export function applyManualThreadOrder(items, savedOrder, getKey = (item) => item?.key ?? `${item.environmentId}:${item.id}`) {
  if (!Array.isArray(items) || items.length <= 1 || !Array.isArray(savedOrder) || savedOrder.length === 0) {
    return items;
  }
  const rank = new Map();
  savedOrder.forEach((key, idx) => {
    if (typeof key === "string" && key && !rank.has(key)) rank.set(key, idx);
  });
  if (rank.size === 0) return items;
  const decorated = items.map((item, index) => {
    const key = getKey(item);
    return { item, index, rank: rank.has(key) ? rank.get(key) : Infinity };
  });
  decorated.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index));
  return decorated.map((entry) => entry.item);
}

// Order threads within a section: pinned threads first (in their persisted pinned order),
// followed by unpinned threads (in their persisted manual order, or default order).
export function applyPinnedAndManualThreadOrder(
  items,
  sectionId,
  pinnedThreads = state.pinnedThreads,
  threadOrder = state.threadOrder,
  getKey = (item) => item?.key ?? `${item.environmentId}:${item.id}`,
) {
  if (!Array.isArray(items) || items.length <= 1) return items;
  const pinnedKeys = getPinnedThreadsForSection(sectionId, pinnedThreads);
  const manualKeys = getThreadOrderForSection(sectionId, threadOrder);
  if (pinnedKeys.length === 0) {
    return applyManualThreadOrder(items, manualKeys, getKey);
  }
  const pinnedSet = new Set(pinnedKeys);
  const pinnedItems = [];
  const unpinnedItems = [];
  for (const item of items) {
    const key = getKey(item);
    if (pinnedSet.has(key)) pinnedItems.push(item);
    else unpinnedItems.push(item);
  }
  const orderedPinned = applyManualThreadOrder(pinnedItems, pinnedKeys, getKey);
  const orderedUnpinned = applyManualThreadOrder(unpinnedItems, manualKeys, getKey);
  return [...orderedPinned, ...orderedUnpinned];
}

const observedStatusChanged = new Map();

export function normaliseSectionSortModes(raw, groups = []) {
  const result = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  const known = new Set(allKnownSectionIds(groups));
  for (const [rawId, mode] of Object.entries(raw)) {
    const id = normaliseCompactSectionId(rawId);
    if (!id || !known.has(id)) continue;
    if (typeof mode === "string" && VALID_SORT_MODE_SET.has(mode)) {
      result[id] = mode;
    }
  }
  return result;
}

export function getSectionSortMode(sectionId, sectionSortModes = state.sectionSortModes) {
  const id = normaliseCompactSectionId(sectionId);
  if (!id || !sectionSortModes || typeof sectionSortModes !== "object") return DEFAULT_SORT_MODE;
  const mode = sectionSortModes[id];
  return typeof mode === "string" && VALID_SORT_MODE_SET.has(mode) ? mode : DEFAULT_SORT_MODE;
}

export function setSectionSortMode(sectionId, mode) {
  const id = normaliseCompactSectionId(sectionId);
  if (!id || typeof mode !== "string" || !VALID_SORT_MODE_SET.has(mode)) return false;
  const known = allKnownSectionIds(state.customGroups.groups);
  if (!known.includes(id)) return false;
  const nextModes = { ...state.sectionSortModes, [id]: mode };
  update({ sectionSortModes: nextModes });
  return true;
}

function toTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

// Status priority buckets (lower sorts first):
// 0 = input required / pending
// 1 = failed / error
// 2 = working / running
// 3 = done / idle
export function getThreadStatusBucket(thread, key, pendingKeys = null) {
  if (
    (pendingKeys && typeof pendingKeys.has === "function" && key && pendingKeys.has(key)) ||
    Boolean(thread?.hasPendingApprovals) ||
    Boolean(thread?.hasPendingUserInput)
  ) {
    return 0;
  }
  const latestRunStatus = String(thread?.latestRun?.status ?? thread?.runtime?.latestRun?.status ?? "").toLowerCase();
  const threadStatus = String(thread?.status ?? thread?.runtime?.status ?? "").toLowerCase();
  if (
    latestRunStatus === "failed" ||
    latestRunStatus === "error" ||
    threadStatus === "failed" ||
    threadStatus === "error"
  ) {
    return 1;
  }
  const activeRunId = thread?.activeRunId ?? thread?.runtime?.activeRunId ?? null;
  if (
    activeRunId != null ||
    latestRunStatus === "running" ||
    latestRunStatus === "working" ||
    latestRunStatus === "in_progress" ||
    threadStatus === "running" ||
    threadStatus === "working" ||
    threadStatus === "in_progress"
  ) {
    return 2;
  }
  return 3;
}

export function getThreadStatusChangedAt(thread, key, statusBucket, statusChangedMap = observedStatusChanged) {
  const explicit = toTimestampMs(thread?.statusChangedAt);
  const fallback =
    explicit ||
    toTimestampMs(thread?.latestRun?.updatedAt) ||
    toTimestampMs(thread?.latestTurn?.completedAt) ||
    toTimestampMs(thread?.updatedAt) ||
    toTimestampMs(thread?.createdAt);
  if (statusChangedMap && key) {
    const prev = statusChangedMap.get(key);
    if (!prev || prev.bucket !== statusBucket) {
      const changedAt = explicit || fallback || Date.now();
      statusChangedMap.set(key, { bucket: statusBucket, changedAt });
      return changedAt;
    }
    return explicit || prev.changedAt || fallback;
  }
  return fallback;
}

function getThreadSortTitle(thread, hideOrchSuffix = false) {
  const raw = typeof thread?.title === "string" ? thread.title : "";
  if (hideOrchSuffix && isOrchestratorThread(thread)) {
    return formatOrchestratorDisplayTitle(raw).trim();
  }
  return raw.trim();
}

export function applySectionSortMode(
  items,
  sectionId,
  {
    sortMode = DEFAULT_SORT_MODE,
    sectionSortModes = state.sectionSortModes,
    pinnedThreads = state.pinnedThreads,
    threadOrder = state.threadOrder,
    pendingKeys = null,
    hideOrchestratorSuffix = false,
    getKey = (item) => item?.key ?? `${item.environmentId}:${item.id}`,
    getThread = (item) => item?.thread ?? item,
    statusChangedMap = observedStatusChanged,
  } = {},
) {
  if (!Array.isArray(items) || items.length <= 1) return items;
  const effectiveMode =
    typeof sortMode === "string" && VALID_SORT_MODE_SET.has(sortMode) && sortMode !== DEFAULT_SORT_MODE
      ? sortMode
      : getSectionSortMode(sectionId, sectionSortModes);

  if (effectiveMode === "custom") {
    return applyPinnedAndManualThreadOrder(items, sectionId, pinnedThreads, threadOrder, getKey);
  }

  const pinnedKeys = getPinnedThreadsForSection(sectionId, pinnedThreads);
  const pinnedSet = new Set(pinnedKeys);
  const pinnedItems = [];
  const unpinnedItems = [];
  for (const item of items) {
    const key = getKey(item);
    if (pinnedSet.has(key)) pinnedItems.push(item);
    else unpinnedItems.push(item);
  }
  const orderedPinned = pinnedItems.length > 1
    ? applyManualThreadOrder(pinnedItems, pinnedKeys, getKey)
    : pinnedItems;

  const decorated = unpinnedItems.map((item) => {
    const key = String(getKey(item) ?? "");
    const thread = getThread(item);
    if (effectiveMode === "alphabetical") {
      return {
        item,
        key,
        title: getThreadSortTitle(thread, hideOrchestratorSuffix),
      };
    }
    const bucket = getThreadStatusBucket(thread, key, pendingKeys);
    const changedAt = getThreadStatusChangedAt(thread, key, bucket, statusChangedMap);
    return { item, key, bucket, changedAt };
  });

  if (effectiveMode === "alphabetical") {
    decorated.sort((a, b) => {
      const cmp = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
      return cmp !== 0 ? cmp : a.key.localeCompare(b.key);
    });
  } else {
    decorated.sort((a, b) => {
      if (a.bucket !== b.bucket) return a.bucket - b.bucket;
      if (a.changedAt !== b.changedAt) return b.changedAt - a.changedAt;
      return a.key.localeCompare(b.key);
    });
  }

  return [...orderedPinned, ...decorated.map((d) => d.item)];
}

export function reorderThreadInSection(sectionId, sourceKey, targetKey, after = false, currentKeys = null) {
  const secId = normaliseCompactSectionId(sectionId);
  if (!secId || typeof sourceKey !== "string" || !sourceKey || typeof targetKey !== "string" || !targetKey) {
    return false;
  }
  if (sourceKey === targetKey) return false;
  const known = allKnownSectionIds(state.customGroups.groups);
  if (!known.includes(secId)) return false;

  const sourcePinned = isThreadPinnedInGroup(secId, sourceKey);
  const targetPinned = isThreadPinnedInGroup(secId, targetKey);
  // Pinned threads reorder among themselves at the top; unpinned threads reorder among themselves below.
  if (sourcePinned !== targetPinned) return false;

  if (sourcePinned && targetPinned) {
    const existingPinned = getPinnedThreadsForSection(secId);
    const withoutSource = existingPinned.filter((key) => key !== sourceKey);
    const targetIndex = withoutSource.indexOf(targetKey);
    if (targetIndex < 0) return false;
    withoutSource.splice(targetIndex + (after ? 1 : 0), 0, sourceKey);
    update({
      pinnedThreads: {
        ...state.pinnedThreads,
        [secId]: withoutSource,
      },
    });
    return true;
  }

  const existing = Array.isArray(state.threadOrder[secId]) ? state.threadOrder[secId] : [];
  const seed = Array.isArray(currentKeys) && currentKeys.length > 0
    ? currentKeys
    : (lastSectionThreadKeys.get(secId) ?? existing);
  const pinnedSet = new Set(getPinnedThreadsForSection(secId));
  const merged = [];
  const seen = new Set();
  for (const key of [...seed, ...existing]) {
    if (typeof key === "string" && key && !pinnedSet.has(key) && !seen.has(key)) {
      seen.add(key);
      merged.push(key);
    }
  }
  if (!seen.has(targetKey)) {
    merged.push(targetKey);
    seen.add(targetKey);
  }
  const withoutSource = merged.filter((key) => key !== sourceKey);
  const targetIndex = withoutSource.indexOf(targetKey);
  if (targetIndex < 0) return false;
  withoutSource.splice(targetIndex + (after ? 1 : 0), 0, sourceKey);
  const patch = {
    threadOrder: {
      ...state.threadOrder,
      [secId]: withoutSource,
    },
  };
  if (getSectionSortMode(secId) !== "custom") {
    patch.sectionSortModes = {
      ...state.sectionSortModes,
      [secId]: "custom",
    };
  }
  update(patch);
  return true;
}

let nativeThreadDropHandler = null;

export function setNativeThreadDropHandler(handler) {
  nativeThreadDropHandler = typeof handler === "function" ? handler : null;
}

function invokeNativeThreadDrop(threadKey, targetSectionId, sourceSectionId) {
  if (typeof nativeThreadDropHandler === "function") {
    nativeThreadDropHandler(threadKey, targetSectionId, sourceSectionId);
  }
}

export function toggleOrchestratorGroup(orchestratorKey, defaultExpanded = false) {
  if (typeof orchestratorKey !== "string" || !orchestratorKey) return false;
  const current = typeof state.orchestratorExpanded[orchestratorKey] === "boolean"
    ? state.orchestratorExpanded[orchestratorKey]
    : Boolean(defaultExpanded);
  const nextExpanded = !current;
  update({
    orchestratorExpanded: {
      ...state.orchestratorExpanded,
      [orchestratorKey]: nextExpanded,
    },
  });
  return nextExpanded;
}

// Orchestrator detection, Inbox detection, display title formatting, and deterministic date descending sorting.
export function isOrchestratorThread(thread) {
  return typeof thread?.title === "string" && ORCHESTRATOR_TITLE_RE.test(thread.title.trim());
}

export function isInboxThread(thread) {
  return typeof thread?.title === "string" && thread.title.trim().toLowerCase() === "inbox";
}

// Pure, host-agnostic normalized project-identity helpers for cross-node orchestrator nesting.
// Zero hardcoded project names: derives canonical names from project metadata (title, name,
// workspaceRoot/cwd basename, repositoryIdentity) and `<Project> Orchestrator` titles.
const GENERIC_PROJECT_NAMES = new Set(["no project", "scratch", "untitled"]);

export function normaliseProjectName(raw) {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  value = value.replace(/\.git$/i, "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!value || GENERIC_PROJECT_NAMES.has(value)) return null;
  return value;
}

export function extractWorkspaceBasename(workspaceRoot) {
  if (typeof workspaceRoot !== "string") return null;
  const trimmed = workspaceRoot.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return null;
  const segments = trimmed.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0) return null;
  return normaliseProjectName(segments[segments.length - 1]);
}

function normaliseOrgRepo(raw) {
  if (typeof raw !== "string") return null;
  let cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "").replace(/\.git$/i, "");
  if (!cleaned) return null;
  // Handle full git/https/ssh URLs such as https://github.com/Org/Repo, ssh://git@github.com/Org/Repo, or git@github.com:Org/Repo
  const urlMatch = cleaned.match(/(?:(?:https?|ssh):\/\/[^/]+\/|git@[^:]+:)([^/\s]+)\/([^/\s]+)/i);
  if (urlMatch) {
    const org = urlMatch[1].toLowerCase();
    const repo = urlMatch[2].toLowerCase();
    if (org && repo && !GENERIC_PROJECT_NAMES.has(repo)) return `${org}/${repo}`;
    return null;
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (!cleaned.startsWith("/")) {
    if (parts.length === 2) {
      const org = parts[0].toLowerCase();
      const repo = parts[1].toLowerCase();
      if (org && repo && !GENERIC_PROJECT_NAMES.has(repo)) return `${org}/${repo}`;
    } else if (parts.length === 3 && parts[0].includes(".")) {
      const org = parts[1].toLowerCase();
      const repo = parts[2].toLowerCase();
      if (org && repo && !GENERIC_PROJECT_NAMES.has(repo)) return `${org}/${repo}`;
    }
  }
  return null;
}

function extractOrgsFromOrgRepos(orgRepoNames) {
  const orgs = [];
  for (const orgRepo of orgRepoNames) {
    const slash = orgRepo.indexOf("/");
    if (slash <= 0) continue;
    const org = orgRepo.slice(0, slash);
    if (org && !orgs.includes(org)) orgs.push(org);
  }
  return orgs;
}

function extractRepoFromStandardPath(rawPath) {
  if (typeof rawPath !== "string") return null;
  const cleaned = rawPath.trim().replace(/\\/g, "/").replace(/\/+$/, "").replace(/\.git$/i, "");
  if (!cleaned) return null;
  const wtMarker = "/.worktrees/";
  const wtIdx = cleaned.indexOf(wtMarker);
  if (wtIdx >= 0) {
    const rest = cleaned.slice(wtIdx + wtMarker.length).split("/").filter(Boolean);
    if (rest.length >= 3 && rest[0] !== ".base" && rest[1] !== ".base") {
      const org = rest[0].toLowerCase();
      const repo = rest[2].toLowerCase();
      if (org && repo && !GENERIC_PROJECT_NAMES.has(repo)) {
        return { orgRepo: `${org}/${repo}`, repo };
      }
    }
    if (rest.length >= 3 && rest[1] === ".base") {
      const org = rest[0].toLowerCase();
      const repo = rest[2].toLowerCase();
      if (org && repo && !GENERIC_PROJECT_NAMES.has(repo)) {
        return { orgRepo: `${org}/${repo}`, repo };
      }
    }
  }
  const repoMarker = "/repositories/";
  const repoIdx = cleaned.indexOf(repoMarker);
  if (repoIdx >= 0) {
    const rest = cleaned.slice(repoIdx + repoMarker.length).split("/").filter(Boolean);
    if (rest.length >= 2 && rest[0] !== ".data" && rest[0] !== ".worktrees") {
      const org = rest[0].toLowerCase();
      const repo = rest[1].toLowerCase();
      if (org && repo && !GENERIC_PROJECT_NAMES.has(repo)) {
        return { orgRepo: `${org}/${repo}`, repo };
      }
    }
  }
  return null;
}

export function buildProjectLookup(projects) {
  const byScopedKey = new Map();
  const byId = new Map();
  if (!projects) return { byScopedKey, byId };
  const register = (project, explicitKey = null) => {
    if (!project || typeof project !== "object") return;
    const id = project.id != null && project.id !== "" ? String(project.id) : null;
    const envId = project.environmentId != null && project.environmentId !== "" ? String(project.environmentId) : null;
    if (envId && id) {
      byScopedKey.set(`${envId}:${id}`, project);
    }
    if (id && !byId.has(id)) {
      byId.set(id, project);
    }
    if (typeof explicitKey === "string" && explicitKey) {
      if (explicitKey.includes(":")) {
        if (!byScopedKey.has(explicitKey)) byScopedKey.set(explicitKey, project);
      } else if (!byId.has(explicitKey)) {
        byId.set(explicitKey, project);
      }
    }
  };
  if (Array.isArray(projects)) {
    for (const project of projects) register(project);
  } else if (projects instanceof Map) {
    for (const [key, project] of projects.entries()) register(project, String(key));
  } else if (typeof projects === "object") {
    if (projects.byScopedKey instanceof Map && projects.byId instanceof Map) {
      return projects;
    }
    for (const [key, project] of Object.entries(projects)) register(project, key);
  }
  return { byScopedKey, byId };
}

function resolveThreadProject(thread, projectLookup) {
  if (!thread || typeof thread !== "object") return null;
  const envId = thread.environmentId != null && thread.environmentId !== "" ? String(thread.environmentId) : null;
  const projectId = thread.projectId != null && thread.projectId !== "" ? String(thread.projectId) : null;
  if (projectLookup) {
    if (envId && projectId) {
      const scoped = projectLookup.byScopedKey.get(`${envId}:${projectId}`);
      if (scoped) return scoped;
    }
    if (projectId) {
      const byId = projectLookup.byId.get(projectId);
      if (byId) return byId;
    }
  }
  if (thread.project && typeof thread.project === "object") return thread.project;
  if (thread.source?.project && typeof thread.source.project === "object") return thread.source.project;
  return null;
}

function addNormalizedNameCandidate(list, seen, candidate) {
  if (!candidate || seen.has(candidate)) return;
  seen.add(candidate);
  list.push(candidate);
}

export function getNormalizedProjectKeys(thread, projects = null) {
  const projectId = thread?.projectId != null && thread.projectId !== "" ? String(thread.projectId) : null;
  const orgRepoNames = [];
  const seenOrgRepos = new Set();
  const normalizedNames = [];
  const seenNames = new Set();
  const lookup = buildProjectLookup(projects);
  const project = resolveThreadProject(thread, lookup);

  const addOrgRepo = (raw) => {
    const slug = normaliseOrgRepo(raw);
    if (slug) {
      addNormalizedNameCandidate(orgRepoNames, seenOrgRepos, slug);
      const repo = slug.split("/")[1];
      addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(repo));
      return true;
    }
    return false;
  };

  const addFromPath = (rawPath, { allowBasenameFallback = false } = {}) => {
    if (typeof rawPath !== "string" || !rawPath.trim()) return false;
    const std = extractRepoFromStandardPath(rawPath);
    if (std) {
      addNormalizedNameCandidate(orgRepoNames, seenOrgRepos, std.orgRepo);
      addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(std.repo));
      return true;
    }
    if (allowBasenameFallback) {
      const base = extractWorkspaceBasename(rawPath);
      if (base) {
        addNormalizedNameCandidate(normalizedNames, seenNames, base);
        return true;
      }
    }
    return false;
  };

  if (project && project.isScratch !== true) {
    addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(project.title));
    addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(project.name));
    if (!addOrgRepo(project.slug)) {
      addNormalizedNameCandidate(normalizedNames, seenNames, extractWorkspaceBasename(project.slug));
    }
    if (!addOrgRepo(project.repo)) {
      addNormalizedNameCandidate(normalizedNames, seenNames, extractWorkspaceBasename(project.repo));
    }
    addFromPath(project.workspaceRoot ?? project.cwd, { allowBasenameFallback: true });
    const repoId = project.repositoryIdentity;
    if (typeof repoId === "string") {
      if (!addOrgRepo(repoId)) {
        addNormalizedNameCandidate(normalizedNames, seenNames, extractWorkspaceBasename(repoId));
      }
    } else if (repoId && typeof repoId === "object") {
      addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(repoId.name));
      if (repoId.owner && repoId.name) {
        addOrgRepo(`${repoId.owner}/${repoId.name}`);
      }
      addOrgRepo(repoId.nameWithOwner);
      addOrgRepo(repoId.slug);
      if (!addOrgRepo(repoId.canonicalKey)) {
        addNormalizedNameCandidate(normalizedNames, seenNames, extractWorkspaceBasename(repoId.canonicalKey));
      }
      if (!addOrgRepo(repoId.remoteUrl)) {
        addNormalizedNameCandidate(normalizedNames, seenNames, extractWorkspaceBasename(repoId.remoteUrl));
      }
    }
  }

  // Thread-level project metadata fallbacks (when callers inline metadata without a projects list).
  if (project?.isScratch !== true) {
    const rawRepo = thread?.repo ?? thread?.source?.repo;
    if (!addOrgRepo(rawRepo)) {
      addNormalizedNameCandidate(normalizedNames, seenNames, extractWorkspaceBasename(rawRepo));
    }
    // Extract canonical org/repo from standard .worktrees/<org>/<task>/<repo> or repositories/<org>/<repo>
    // paths first. Only fall back to bare path basenames (and cwd last) when no standard path or
    // explicit project name matched, so a subfolder cwd (e.g. .../Alpha/docs) never steals ownership.
    const primaryPaths = [
      project?.workspaceRoot,
      thread?.workspaceRoot,
      thread?.worktreePath,
      thread?.source?.workspaceRoot,
      thread?.source?.worktreePath,
      thread?.metadata?.workspaceRoot,
      thread?.metadata?.worktreePath,
    ];
    const cwdPaths = [
      project?.cwd,
      thread?.cwd,
      thread?.source?.cwd,
      thread?.metadata?.cwd,
    ];
    let matchedStandardPath = false;
    for (const rawPath of primaryPaths) {
      if (addFromPath(rawPath, { allowBasenameFallback: false })) matchedStandardPath = true;
    }
    if (!matchedStandardPath) {
      for (const rawPath of cwdPaths) {
        if (addFromPath(rawPath, { allowBasenameFallback: false })) matchedStandardPath = true;
      }
    }
    addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(thread?.projectTitle));
    addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(thread?.projectName));
    addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(thread?.source?.projectTitle));
    addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(thread?.source?.projectName));
    if (normalizedNames.length === 0) {
      for (const rawPath of primaryPaths) {
        if (addFromPath(rawPath, { allowBasenameFallback: true })) break;
      }
    }
    if (normalizedNames.length === 0) {
      for (const rawPath of cwdPaths) {
        if (addFromPath(rawPath, { allowBasenameFallback: true })) break;
      }
    }
  }

  // An `<Project> Orchestrator` thread's stripped title also identifies its normalized project name.
  if (isOrchestratorThread(thread)) {
    const baseTitle = formatOrchestratorDisplayTitle(thread.title);
    addNormalizedNameCandidate(normalizedNames, seenNames, normaliseProjectName(baseTitle));
  }

  return { projectId, orgRepoNames, normalizedNames };
}

export function getNormalizedProjectIdentity(thread, projects = null) {
  const { projectId, normalizedNames } = getNormalizedProjectKeys(thread, projects);
  if (normalizedNames.length > 0) return normalizedNames[0];
  return projectId;
}

// Build a deterministic project-identity matcher over ordered orchestrator entries.
// Preference order:
//   1. Same-environment orchestrator matching exact projectId
//   2. Same-environment orchestrator matching canonical org/repo
//   3. Same-environment orchestrator matching normalized bare project name (only when no org conflict)
//   4. Cross-environment orchestrator matching exact projectId
//   5. Cross-environment orchestrator matching canonical org/repo
//   6. Cross-environment orchestrator matching normalized bare project name (only when no org conflict)
// Within each tier, the first orchestrator in `orchestratorEntries` wins deterministically.
export function createOrchestratorProjectMatcher(orchestratorEntries, projects = null) {
  const lookup = buildProjectLookup(projects);
  const byEnvAndProjectId = new Map();
  const byEnvAndOrgRepo = new Map();
  const byEnvAndOrgAndName = new Map();
  const byEnvAndName = new Map();
  const byEnvAndBareNoOrg = new Map();
  const byProjectId = new Map();
  const byOrgRepo = new Map();
  const byOrgAndName = new Map();
  const byName = new Map();
  const byBareNoOrg = new Map();

  for (const entry of Array.isArray(orchestratorEntries) ? orchestratorEntries : []) {
    const thread = entry?.thread ?? entry;
    if (!thread || !isOrchestratorThread(thread)) continue;
    const envId = thread.environmentId != null && thread.environmentId !== "" ? String(thread.environmentId) : null;
    const { projectId, orgRepoNames, normalizedNames } = getNormalizedProjectKeys(thread, lookup);
    const orgs = extractOrgsFromOrgRepos(orgRepoNames);
    if (projectId) {
      if (envId) {
        const key = `${envId}:${projectId}`;
        if (!byEnvAndProjectId.has(key)) byEnvAndProjectId.set(key, entry);
      }
      if (!byProjectId.has(projectId)) byProjectId.set(projectId, entry);
    }
    for (const orgRepo of orgRepoNames) {
      if (envId) {
        const key = `${envId}:${orgRepo}`;
        if (!byEnvAndOrgRepo.has(key)) byEnvAndOrgRepo.set(key, entry);
      }
      if (!byOrgRepo.has(orgRepo)) byOrgRepo.set(orgRepo, entry);
    }
    for (const name of normalizedNames) {
      if (envId) {
        const key = `${envId}:${name}`;
        if (!byEnvAndName.has(key)) byEnvAndName.set(key, entry);
        for (const org of orgs) {
          const orgKey = `${envId}:${org}:${name}`;
          if (!byEnvAndOrgAndName.has(orgKey)) byEnvAndOrgAndName.set(orgKey, entry);
        }
        if (orgs.length === 0 && !byEnvAndBareNoOrg.has(key)) {
          byEnvAndBareNoOrg.set(key, entry);
        }
      }
      if (!byName.has(name)) byName.set(name, entry);
      for (const org of orgs) {
        const orgKey = `${org}:${name}`;
        if (!byOrgAndName.has(orgKey)) byOrgAndName.set(orgKey, entry);
      }
      if (orgs.length === 0 && !byBareNoOrg.has(name)) {
        byBareNoOrg.set(name, entry);
      }
    }
  }

  return function matchOrchestrator(thread) {
    if (!thread || isOrchestratorThread(thread)) return null;
    const envId = thread.environmentId != null && thread.environmentId !== "" ? String(thread.environmentId) : null;
    const { projectId, orgRepoNames, normalizedNames } = getNormalizedProjectKeys(thread, lookup);
    const orgs = extractOrgsFromOrgRepos(orgRepoNames);
    const hasOrg = orgs.length > 0;

    if (envId && projectId) {
      const sameEnvId = byEnvAndProjectId.get(`${envId}:${projectId}`);
      if (sameEnvId) return sameEnvId;
    }
    if (envId) {
      for (const orgRepo of orgRepoNames) {
        const sameEnvOrg = byEnvAndOrgRepo.get(`${envId}:${orgRepo}`);
        if (sameEnvOrg) return sameEnvOrg;
      }
      for (const name of normalizedNames) {
        if (hasOrg) {
          for (const org of orgs) {
            const sameEnvSameOrg = byEnvAndOrgAndName.get(`${envId}:${org}:${name}`);
            if (sameEnvSameOrg) return sameEnvSameOrg;
          }
          const sameEnvNoOrg = byEnvAndBareNoOrg.get(`${envId}:${name}`);
          if (sameEnvNoOrg) return sameEnvNoOrg;
        } else {
          const sameEnvName = byEnvAndName.get(`${envId}:${name}`);
          if (sameEnvName) return sameEnvName;
        }
      }
    }
    if (projectId) {
      const anyEnvId = byProjectId.get(projectId);
      if (anyEnvId) return anyEnvId;
    }
    for (const orgRepo of orgRepoNames) {
      const anyEnvOrg = byOrgRepo.get(orgRepo);
      if (anyEnvOrg) return anyEnvOrg;
    }
    for (const name of normalizedNames) {
      if (hasOrg) {
        for (const org of orgs) {
          const anyEnvSameOrg = byOrgAndName.get(`${org}:${name}`);
          if (anyEnvSameOrg) return anyEnvSameOrg;
        }
        const anyEnvNoOrg = byBareNoOrg.get(name);
        if (anyEnvNoOrg) return anyEnvNoOrg;
      } else {
        const anyEnvName = byName.get(name);
        if (anyEnvName) return anyEnvName;
      }
    }
    return null;
  };
}

export function matchOrchestratorByProject(thread, orchestrators, projects = null) {
  return createOrchestratorProjectMatcher(orchestrators, projects)(thread);
}

export function formatOrchestratorDisplayTitle(title) {
  if (typeof title !== "string") return title;
  const trimmed = title.trim();
  if (!ORCHESTRATOR_TITLE_RE.test(trimmed)) return title;
  const stripped = trimmed.replace(/\s*\bOrchestrator$/i, "").trim();
  return stripped || trimmed;
}

export function applyOrchestratorDisplayTitle(React, element, thread, hideSuffix = true) {
  if (!hideSuffix || !isOrchestratorThread(thread) || !element?.props || typeof React?.cloneElement !== "function") {
    return element;
  }
  const originalTitle = thread.title;
  const displayTitle = formatOrchestratorDisplayTitle(originalTitle);
  if (displayTitle === originalTitle) return element;
  const origStartRename = element.props.onStartRename;
  return React.cloneElement(element, {
    thread: { ...thread, title: displayTitle },
    trialHideOrchestratorSuffix: true,
    ...(typeof origStartRename === "function"
      ? { onStartRename: (ref, _title) => origStartRename(ref, originalTitle) }
      : {}),
  });
}

function isArchivedThread(thread) {
  return (thread?.archivedAt ?? thread?.source?.archivedAt ?? null) != null;
}

function isSettledThread(thread) {
  return (thread?.settledOverride ?? thread?.source?.settledOverride) === "settled";
}

function isSideChatThread(thread) {
  for (const lineage of extractLineageCandidates(thread)) {
    if (lineage?.sideChat === true) return true;
  }
  return false;
}

export function isForkThread(thread) {
  for (const lineage of extractLineageCandidates(thread)) {
    if (lineage?.relationshipToParent === "fork" || lineage?.kind === "fork") return true;
  }
  return false;
}

function extractDelegatedFromCandidates(thread) {
  return [
    thread?.delegatedFrom,
    thread?.source?.delegatedFrom,
    thread?.metadata?.delegatedFrom,
    thread?.source?.metadata?.delegatedFrom,
    thread?.lineage?.delegatedFrom,
    thread?.source?.lineage?.delegatedFrom,
  ];
}

function extractLineageCandidates(thread) {
  return [
    thread?.lineage,
    thread?.source?.lineage,
    thread?.metadata?.lineage,
    thread?.source?.metadata?.lineage,
  ];
}

function hasDelegatedFromParent(thread) {
  for (const delegatedFrom of extractDelegatedFromCandidates(thread)) {
    if (typeof delegatedFrom === "string" && delegatedFrom.trim()) return true;
    if (delegatedFrom && typeof delegatedFrom === "object") {
      const parentId = delegatedFrom.threadId ?? delegatedFrom.parentThreadId ?? delegatedFrom.id;
      if (typeof parentId === "string" && parentId.trim()) return true;
    }
  }
  return false;
}

export function isSubagentThread(thread) {
  const id = typeof thread?.id === "string"
    ? thread.id
    : typeof thread?.source?.id === "string"
      ? thread.source.id
      : "";
  if (id.startsWith("thread:delegated-task:")) return true;
  for (const lineage of extractLineageCandidates(thread)) {
    if (lineage?.relationshipToParent === "subagent") return true;
    if (lineage?.kind === "subagent" || lineage?.kind === "delegate" || lineage?.kind === "delegate_task") {
      return true;
    }
  }
  if (thread?.isSubagent === true || thread?.source?.isSubagent === true) return true;
  return false;
}

function getDirectParentLookupKeys(thread) {
  const keys = [];
  const addKey = (key) => {
    if (typeof key !== "string") return;
    const trimmed = key.trim();
    if (trimmed && !keys.includes(trimmed)) keys.push(trimmed);
  };
  for (const delegatedFrom of extractDelegatedFromCandidates(thread)) {
    if (typeof delegatedFrom === "string") {
      const trimmed = delegatedFrom.trim();
      if (!trimmed) continue;
      const isBarePrefixedThreadId = trimmed.startsWith("mcp:") || trimmed.startsWith("thread:");
      if (isBarePrefixedThreadId) {
        if (thread?.environmentId) addKey(`${thread.environmentId}:${trimmed}`);
        addKey(trimmed);
      } else if (trimmed.includes(":")) {
        addKey(trimmed);
      } else {
        if (thread?.environmentId) addKey(`${thread.environmentId}:${trimmed}`);
        addKey(trimmed);
      }
    } else if (delegatedFrom && typeof delegatedFrom === "object") {
      const parentEnv = delegatedFrom.environmentId ?? delegatedFrom.parentEnvironmentId ?? thread?.environmentId;
      const parentId = delegatedFrom.threadId ?? delegatedFrom.parentThreadId ?? delegatedFrom.id;
      if (parentEnv && parentId) addKey(`${parentEnv}:${parentId}`);
    }
  }
  for (const lineage of extractLineageCandidates(thread)) {
    if (lineage && typeof lineage === "object" && lineage.parentThreadId) {
      const parentEnv = lineage.parentEnvironmentId ?? thread?.environmentId;
      if (parentEnv) {
        addKey(`${parentEnv}:${lineage.parentThreadId}`);
      }
    }
  }
  return keys;
}

export function threadTimestamp(thread) {
  const raw = thread?.updatedAt ?? thread?.createdAt ?? thread?.source?.updatedAt ?? thread?.source?.createdAt ?? 0;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw?.epochMilliseconds === "number" && Number.isFinite(raw.epochMilliseconds)) {
    return raw.epochMilliseconds;
  }
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function sortThreadsOrchestratorFirst(threads) {
  return [...threads].sort((a, b) => {
    const aThread = a?.thread ?? a;
    const bThread = b?.thread ?? b;
    const aOrch = isOrchestratorThread(aThread) ? 1 : 0;
    const bOrch = isOrchestratorThread(bThread) ? 1 : 0;
    if (aOrch !== bOrch) return bOrch - aOrch;
    return threadTimestamp(bThread) - threadTimestamp(aThread);
  });
}

function serializeChildTreeForSnapshot(children) {
  return (children ?? []).map((c) => ({
    key: c.key,
    section: c.section,
    isSubagent: Boolean(c.isSubagent),
    isPending: Boolean(c.isPending),
    children: serializeChildTreeForSnapshot(c.children),
  }));
}

function isBranchShownInView(node, routeKey) {
  if (!node) return false;
  if (shownInView(node.key, routeKey)) return true;
  for (const child of node.children ?? []) {
    if (isBranchShownInView(child, routeKey)) return true;
  }
  return false;
}

function buildVisibilityForNode(parentKey, childNodes, { parentExpanded, subagentsExpandedMap, routeKey, topLevelInputOnly = false }) {
  const regularChildren = [];
  const subagentChildren = [];
  for (const child of childNodes) {
    if (child.isSubagent) subagentChildren.push(child);
    else regularChildren.push(child);
  }
  const subagentsExpanded = subagentsExpandedMap?.[parentKey] === true;
  if (!parentExpanded) {
    const visibleChildren = childNodes.filter(
      (child) =>
        isBranchShownInView(child, routeKey) ||
        (!topLevelInputOnly && (Boolean(child.isPending) || Boolean(child.hasPendingDescendant))) ||
        Boolean(child.hasDraft) ||
        Boolean(child.hasDraftDescendant),
    );
    return {
      children: childNodes,
      regularChildren,
      subagentChildren,
      visibleChildren,
      hiddenSubagentCount: subagentChildren.filter((c) => !visibleChildren.includes(c)).length,
      subagentsExpanded,
      hasSubagentToggle: false,
    };
  }
  const visibleSubagents = subagentsExpanded
    ? subagentChildren
    : subagentChildren.filter(
        (child) =>
          isBranchShownInView(child, routeKey) ||
          (!topLevelInputOnly && (Boolean(child.isPending) || Boolean(child.hasPendingDescendant))) ||
          Boolean(child.hasDraft) ||
          Boolean(child.hasDraftDescendant),
      );
  const visibleChildren = [...regularChildren, ...visibleSubagents];
  const hiddenSubagentCount = subagentChildren.length - visibleSubagents.length;
  const hasSubagentToggle = subagentChildren.length > 0 && (subagentsExpanded || hiddenSubagentCount > 0);
  return {
    children: childNodes,
    regularChildren,
    subagentChildren,
    visibleChildren,
    hiddenSubagentCount,
    subagentsExpanded,
    hasSubagentToggle,
  };
}

// Pure, host-agnostic helper for sidebar vertical section-order placement precedence.
// Given the effective rendered vertical section order (pinned sections first, then unpinned
// sections in user order) and the set of sections a thread qualifies for, returns the
// highest-placed qualifying section ID.
//
// Invariants:
// - Returns null when the thread qualifies for no section.
// - Explicit terminal/parked states ("settled" and "snoozed") are exclusive unless the
//   caller deliberately includes them alongside other candidates; by default, settled and
//   snoozed threads only qualify for "settled" / "snoozed" so they never leak back into
//   active groups.
// - Generic across all built-in and custom (`custom:<id>`) section IDs; never hardcoded to
//   any group name.
export function resolveThreadSectionByOrder(qualifyingSections, effectiveOrder) {
  if (!qualifyingSections || !Array.isArray(effectiveOrder) || effectiveOrder.length === 0) {
    return null;
  }
  const qualifying = qualifyingSections instanceof Set
    ? qualifyingSections
    : new Set(qualifyingSections);
  if (qualifying.size === 0) return null;
  for (const sectionId of effectiveOrder) {
    if (qualifying.has(sectionId)) return sectionId;
  }
  for (const sectionId of qualifying) {
    return sectionId;
  }
  return null;
}

// Pure helper that computes the set of sidebar sections a thread qualifies for.
// Keeps settled/snoozed exclusive so settled or snoozed threads never reappear in active
// groups, while allowing active/working/orchestrator/custom/pending threads to be placed
// strictly according to the user's rendered vertical section order.
export function getQualifyingSidebarSections({
  isSettled = false,
  isSnoozed = false,
  isPending = false,
  hasOpenQuestion = false,
  hasPendingDescendant = false,
  customGroupId = null,
  keepPendingInGroup = false,
  isOrchestrator = false,
  isWorking = false,
  isActive = false,
} = {}) {
  const sections = new Set();
  if (isSettled) {
    sections.add(hasOpenQuestion ? "pending" : "settled");
    return sections;
  }
  if (isSnoozed) {
    sections.add(hasOpenQuestion ? "pending" : "snoozed");
    return sections;
  }
  if ((isPending || hasPendingDescendant) && keepPendingInGroup && typeof customGroupId === "string" && customGroupId) {
    sections.add(customSectionId(customGroupId));
    return sections;
  }
  if (isPending) sections.add("pending");
  if (typeof customGroupId === "string" && customGroupId) {
    sections.add(customSectionId(customGroupId));
  }
  if (isWorking) sections.add("working");
  if (isActive) sections.add("everything");
  return sections;
}

function capturePartitionSnapshot(result, getKey) {
  const customGroupKeys = [];
  for (const [groupId, entries] of result.customGroupThreads.entries()) {
    customGroupKeys.push([
      groupId,
      entries.map((e) => ({
        key: e.key,
        section: e.section,
        ...(e.isPending ? { isPending: true } : {}),
      })),
    ]);
  }
  const orchestratorGroupKeys = result.orchestratorGroups.map((g) => ({
    key: g.key,
    section: g.section,
  }));
  const orchestratorChildrenByKey = [];
  for (const [orchKey, grp] of result.orchestratorGroupsByKey.entries()) {
    orchestratorChildrenByKey.push([
      orchKey,
      grp.section,
      serializeChildTreeForSnapshot(grp.children),
      Boolean(grp.isPending),
    ]);
  }
  const pendingPlacedKeys = result.pendingKeys instanceof Set ? [...result.pendingKeys] : [];
  const activeKeys = result.active.map((t) => getKey(t));
  const workingKeys = result.working.map((t) => getKey(t));
  const snoozedKeys = result.snoozed.map((t) => getKey(t));
  const settledKeys = result.settled.map((t) => getKey(t));
  const signature = JSON.stringify([
    result.inboxKey,
    pendingPlacedKeys,
    customGroupKeys.map(([gid, arr]) => [gid, arr.map((e) => e.key)]),
    orchestratorGroupKeys.map((g) => g.key),
    orchestratorChildrenByKey,
    activeKeys,
    workingKeys,
    snoozedKeys,
    settledKeys,
  ]);
  return {
    version: hoverUserActionVersion,
    inboxKey: result.inboxKey,
    pendingPlacedKeys,
    customGroupKeys,
    orchestratorGroupKeys,
    orchestratorChildrenByKey,
    activeKeys,
    workingKeys,
    snoozedKeys,
    settledKeys,
    signature,
  };
}

function reconstructFrozenPartition(
  snapshot,
  freshResult,
  liveByKey,
  pendingSet,
  orchestratorExpanded,
  subagentsExpandedMap,
  routeKey,
  getKey = (thread) => `${thread.environmentId}:${thread.id}`,
  rawPendingSet = pendingSet,
  draftKeySet = null,
  sectionInputLevels = {},
) {
  const inboxKey = snapshot.inboxKey && liveByKey.has(snapshot.inboxKey) ? snapshot.inboxKey : null;
  const inboxThread = inboxKey ? liveByKey.get(inboxKey) : null;

  const customGroupThreads = new Map();
  for (const groupId of freshResult.customGroupThreads.keys()) {
    customGroupThreads.set(groupId, []);
  }
  const customAssignedKeys = new Set();
  for (const [groupId, entries] of snapshot.customGroupKeys) {
    if (!customGroupThreads.has(groupId)) continue;
    const rebuilt = [];
    for (const entry of entries) {
      const liveThread = liveByKey.get(entry.key);
      if (!liveThread) continue;
      rebuilt.push({
        key: entry.key,
        thread: liveThread,
        section: entry.section,
        ...(entry.isPending ? { isPending: true } : {}),
      });
      customAssignedKeys.add(entry.key);
    }
    customGroupThreads.set(groupId, rebuilt);
  }

  const orchestratorGroupsByKey = new Map();
  const nestedChildKeys = new Set();
  function rebuildFrozenChildNode(c, rootSection = c?.section) {
    const liveChild = liveByKey.get(c.key);
    if (!liveChild) return null;
    nestedChildKeys.add(c.key);
    const grandChildren = (c.children ?? []).map((g) => rebuildFrozenChildNode(g, rootSection)).filter(Boolean);
    const isPending = Boolean(c.isPending || rawPendingSet?.has?.(c.key) || pendingSet?.has?.(c.key));
    const hasPendingDescendant = grandChildren.some((g) => g.isPending || g.hasPendingDescendant);
    const hasDraft = Boolean(draftKeySet?.has?.(c.key));
    const hasDraftDescendant = grandChildren.some((g) => g.hasDraft || g.hasDraftDescendant);
    const expanded = orchestratorExpanded[c.key] !== false;
    const vis = buildVisibilityForNode(c.key, grandChildren, {
      parentExpanded: expanded,
      subagentsExpandedMap,
      routeKey,
      topLevelInputOnly: isSectionTopLevelInputOnly(rootSection, sectionInputLevels),
    });
    const isActive = Boolean(routeKey && c.key === routeKey);
    const hasActiveDescendant = Boolean(
      routeKey && !isActive && grandChildren.some((g) => g.isActive || g.hasActiveDescendant),
    );
    return {
      key: c.key,
      thread: liveChild,
      section: c.section,
      isSubagent: Boolean(c.isSubagent),
      isPending,
      hasPendingDescendant,
      hasDraft,
      hasDraftDescendant,
      expanded,
      isActive,
      hasActiveDescendant,
      ...vis,
    };
  }
  for (const [orchKey, section, childEntries, snapIsPending] of snapshot.orchestratorChildrenByKey) {
    const liveOrch = liveByKey.get(orchKey);
    if (!liveOrch) continue;
    const children = (childEntries ?? []).map((c) => rebuildFrozenChildNode(c, section)).filter(Boolean);
    const isPending = Boolean(snapIsPending || rawPendingSet?.has?.(orchKey) || pendingSet?.has?.(orchKey));
    const hasPendingDescendant = children.some((c) => c.isPending || c.hasPendingDescendant);
    const hasDraft = Boolean(draftKeySet?.has?.(orchKey));
    const hasDraftDescendant = children.some((c) => c.hasDraft || c.hasDraftDescendant);
    const expanded = orchestratorExpanded[orchKey] === true;
    const vis = buildVisibilityForNode(orchKey, children, {
      parentExpanded: expanded,
      subagentsExpandedMap,
      routeKey,
      topLevelInputOnly: isSectionTopLevelInputOnly(section, sectionInputLevels),
    });
    const isActive = Boolean(routeKey && orchKey === routeKey);
    const hasActiveDescendant = Boolean(
      routeKey && !isActive && children.some((c) => c.isActive || c.hasActiveDescendant),
    );
    orchestratorGroupsByKey.set(orchKey, {
      key: orchKey,
      thread: liveOrch,
      section,
      isPending,
      hasPendingDescendant,
      hasDraft,
      hasDraftDescendant,
      expanded,
      isActive,
      hasActiveDescendant,
      ...vis,
    });
  }

  const orchestratorGroups = [];
  const orchestrators = new Map();
  const orchestratorKeySet = new Set();
  for (const entry of snapshot.orchestratorGroupKeys) {
    const grp = orchestratorGroupsByKey.get(entry.key);
    if (!grp) continue;
    orchestratorGroups.push(grp);
    orchestrators.set(grp.key, grp.thread);
    orchestratorKeySet.add(grp.key);
  }

  const mapLiveKeys = (keys) => {
    const out = [];
    for (const key of keys) {
      const liveThread = liveByKey.get(key);
      if (liveThread) out.push(liveThread);
    }
    return out;
  };

  const active = mapLiveKeys(snapshot.activeKeys);
  const working = mapLiveKeys(snapshot.workingKeys);
  const snoozed = mapLiveKeys(snapshot.snoozedKeys);
  const settled = mapLiveKeys(snapshot.settledKeys);
  const pendingPlacedSet = new Set(
    Array.isArray(snapshot.pendingPlacedKeys) ? snapshot.pendingPlacedKeys : pendingSet,
  );
  const claimedKeys = new Set([
    ...(inboxKey ? [inboxKey] : []),
    ...pendingPlacedSet,
    ...customAssignedKeys,
    ...orchestratorKeySet,
    ...nestedChildKeys,
  ]);

  const renderedThreadKeys = collectRenderedThreadKeys({
    inboxKey,
    pendingKeys: pendingPlacedSet,
    customGroupThreads,
    orchestratorGroupsByKey,
    active,
    working,
    snoozed,
    settled,
    getKey,
  });

  return {
    inboxThread,
    inboxKey,
    pendingKeys: pendingPlacedSet,
    renderedThreadKeys,
    pinned: [],
    customGroupThreads,
    orchestratorGroups,
    orchestratorGroupsByKey,
    orchestrators,
    active,
    working,
    snoozed,
    settled,
    claimedKeys,
  };
}

function collectRenderedThreadKeys({
  inboxKey,
  pendingKeys,
  customGroupThreads,
  orchestratorGroupsByKey,
  active,
  working,
  snoozed,
  settled,
  getKey,
}) {
  const keys = new Set();
  if (inboxKey) keys.add(inboxKey);
  if (pendingKeys) {
    for (const k of pendingKeys) keys.add(k);
  }
  if (customGroupThreads) {
    for (const entries of customGroupThreads.values()) {
      for (const entry of entries) {
        if (entry?.key) keys.add(entry.key);
      }
    }
  }
  const addVisibleChildren = (children) => {
    if (!Array.isArray(children)) return;
    for (const child of children) {
      if (!child?.key) continue;
      keys.add(child.key);
      addVisibleChildren(child.visibleChildren);
    }
  };
  if (orchestratorGroupsByKey) {
    for (const grp of orchestratorGroupsByKey.values()) {
      if (grp?.key) keys.add(grp.key);
      addVisibleChildren(grp?.visibleChildren);
    }
  }
  for (const list of [active, working, snoozed, settled]) {
    if (!Array.isArray(list)) continue;
    for (const thread of list) {
      if (thread) keys.add(getKey(thread));
    }
  }
  return keys;
}

// Resolve which sidebar row key should receive active-row highlight and scroll-reveal.
// Upstream T3 collapses a selected subthread key (Vt) up to its top-level parent key (nn),
// which causes selecting a pending or nested subthread to highlight the parent row instead.
// When the exact route thread key is rendered in the sidebar (top-level Pending/Inbox or a
// visible nested child row), highlight the route thread itself; fall back to the parent key
// only when the route thread is not rendered in the sidebar.
export function resolveActiveHighlightKey(routeKey, fallbackKey, partition = null) {
  if (routeKey && partition) {
    if (partition.inboxKey && partition.inboxKey === routeKey) return routeKey;
    if (partition.pendingKeys?.has?.(routeKey)) return routeKey;
    if (partition.renderedThreadKeys?.has?.(routeKey)) return routeKey;
  }
  return fallbackKey ?? routeKey ?? null;
}

function pendingGroupTimestamp(group) {
  if (typeof group?.latestAt === "number" && Number.isFinite(group.latestAt)) {
    return group.latestAt;
  }
  let maxTs = 0;
  for (const req of group?.requests ?? []) {
    const raw = req?.createdAt;
    const ts = typeof raw === "number" ? raw : typeof raw === "string" ? Date.parse(raw) : 0;
    if (Number.isFinite(ts) && ts > maxTs) maxTs = ts;
  }
  return maxTs;
}

// Map raw pending request groups onto the top-level Pending roots placed by
// partitionSidebarThreads. When a pending subthread pulls its parent orchestrator (or parent
// thread) up into Pending, the child's pending requests surface under that promoted parent
// root (preserving title and newest-first ordering by max latestAt/request.createdAt)
// without duplicating flat rows.
export function buildPendingDisplayGroups(
  pendingGroups,
  placedPendingKeys,
  orchestratorGroupsByKey,
  {
    inboxKey = null,
    getKey = (ref) => `${ref.environmentId}:${ref.threadId}`,
    makeRef = (thread) => ({ environmentId: thread.environmentId, threadId: thread.id }),
  } = {},
) {
  if (!Array.isArray(pendingGroups) || pendingGroups.length === 0) return [];
  const rootGroupByDescendantKey = new Map();
  if (orchestratorGroupsByKey && typeof orchestratorGroupsByKey.entries === "function") {
    const indexChildren = (children, rootGrp) => {
      if (!Array.isArray(children)) return;
      for (const child of children) {
        if (!child?.key) continue;
        rootGroupByDescendantKey.set(child.key, rootGrp);
        indexChildren(child.children, rootGrp);
      }
    };
    for (const [rootKey, grp] of orchestratorGroupsByKey.entries()) {
      if (placedPendingKeys && !placedPendingKeys.has(rootKey)) continue;
      indexChildren(grp?.children, grp);
    }
  }

  const merged = new Map();
  for (const group of pendingGroups) {
    if (!group?.ref) continue;
    const key = getKey(group.ref);
    if (inboxKey && key === inboxKey) continue;
    let targetKey = null;
    let targetRef = null;
    let targetTitle = group.title;
    if (!placedPendingKeys || placedPendingKeys.has(key)) {
      targetKey = key;
      targetRef = group.ref;
    } else if (rootGroupByDescendantKey.has(key)) {
      const rootGrp = rootGroupByDescendantKey.get(key);
      if (rootGrp?.thread) {
        targetKey = rootGrp.key;
        targetRef = makeRef(rootGrp.thread);
        targetTitle = rootGrp.thread.title ?? group.title;
      }
    }
    if (!targetKey || !targetRef) continue;
    const existing = merged.get(targetKey);
    const latestAt = pendingGroupTimestamp(group);
    const requests = Array.isArray(group.requests) ? group.requests : [];
    if (!existing) {
      merged.set(targetKey, { ref: targetRef, title: targetTitle, latestAt, requests: [...requests] });
    } else {
      if (!existing.title && targetTitle) existing.title = targetTitle;
      existing.latestAt = Math.max(existing.latestAt, latestAt);
      if (requests.length > 0) existing.requests.push(...requests);
    }
  }
  return [...merged.values()].sort((a, b) => (b.latestAt ?? 0) - (a.latestAt ?? 0));
}

// Partition sidebar threads using the user's rendered vertical section order
// (pinned sections first, then unpinned sections in saved order) as the placement
// precedence hierarchy:
// 0. Permanent top Inbox thread (exact case-insensitive title "Inbox") is extracted and
//    deduplicated from ALL lower sections so it never appears twice.
// 1. Settled and Snoozed threads stay exclusively in Settled / Snoozed so they never
//    reappear in active groups.
// 2. For every other thread, determine all sections it qualifies for (pending, its
//    assigned custom group `custom:<id>`, orchestrators, working, everything) and place
//    it in the highest-placed qualifying section in the rendered vertical section order.
// 3. The legacy default "Pinned" section is removed: any upstream-pinned threads fold
//    into the active pool.
// 4. Orchestrator threads in ANY section (Custom Groups, Pending, Orchestrators shelf,
//    or Working) group non-claimed threads of the same project (plus active unsettled
//    direct subagents) underneath in date descending order.
// 5. Within every group/section, per-group pinned threads appear first (in their persisted
//    pinned order), followed by unpinned threads in manual persisted order (or default order).
export function partitionSidebarThreads({
  pinned = [],
  active = [],
  working = [],
  snoozed = [],
  settled = [],
  allThreads = [],
  projects = null,
  connectedEnvironmentIds = null,
  isSnoozed = () => false,
  pendingKeys = new Set(),
  openQuestionKeys = null,
  customGroups = { groups: [], assignments: {} },
  sectionOrder = null,
  pinnedGroups = null,
  orchestratorExpanded = {},
  subagentsExpanded = {},
  pinnedThreads = {},
  threadOrder = {},
  sectionSortModes = {},
  hideOrchestratorSuffix = {},
  sectionInputLevels = {},
  routeKey = null,
  draftKeys = null,
  getKey = (thread) => `${thread.environmentId}:${thread.id}`,
} = {}) {
  const rawPendingSet = pendingKeys instanceof Set ? pendingKeys : new Set(pendingKeys);
  const allList = Array.isArray(allThreads) ? allThreads : [];
  const openQuestionSet = openQuestionKeys instanceof Set
    ? openQuestionKeys
    : Array.isArray(openQuestionKeys)
      ? new Set(openQuestionKeys)
      : new Set();
  const draftKeySet = draftKeys instanceof Set
    ? draftKeys
    : Array.isArray(draftKeys)
      ? new Set(draftKeys)
      : null;
  const settledList = Array.isArray(settled) ? settled : [];
  const snoozedList = Array.isArray(snoozed) ? snoozed : [];
  const workingList = Array.isArray(working) ? working : [];
  const allListByKey = new Map();
  for (const thread of allList) {
    if (!thread) continue;
    allListByKey.set(getKey(thread), thread);
  }
  function resolveIsOrchestrator(thread, key) {
    const title = typeof thread?.title === "string" ? thread.title.trim() : "";
    if (title) {
      const isOrch = isOrchestratorThread(thread);
      if (isOrch) knownOrchestratorKeys.add(key);
      else knownOrchestratorKeys.delete(key);
      return isOrch;
    }
    const fallback = allListByKey.get(key);
    const fallbackTitle = typeof fallback?.title === "string" ? fallback.title.trim() : "";
    if (fallbackTitle) {
      const isOrch = isOrchestratorThread(fallback);
      if (isOrch) knownOrchestratorKeys.add(key);
      else knownOrchestratorKeys.delete(key);
      return isOrch;
    }
    return knownOrchestratorKeys.has(key);
  }
  const connected = connectedEnvironmentIds ? new Set(connectedEnvironmentIds) : null;
  const groups = Array.isArray(customGroups?.groups) ? customGroups.groups : [];
  const assignments = customGroups?.assignments && typeof customGroups.assignments === "object"
    ? customGroups.assignments
    : {};
  const validGroupIds = new Set(groups.map((g) => g.id));
  const keepPendingGroupIds = new Set(groups.filter((g) => g.keepPendingInGroup === true).map((g) => g.id));
  const effectiveOrder = getEffectiveSectionOrder(
    Array.isArray(sectionOrder) ? sectionOrder : sectionIds,
    Array.isArray(pinnedGroups) ? pinnedGroups : [],
    groups,
  );

  // Tier 0: Extract permanent top Inbox thread and deduplicate from all lower sections.
  let inboxThread = null;
  let inboxKey = null;
  const inboxCandidates = [];
  const seenInbox = new Set();
  for (const list of [pinned, active, workingList, snoozedList, settledList, allList]) {
    if (!Array.isArray(list)) continue;
    for (const thread of list) {
      if (!thread || !isInboxThread(thread)) continue;
      if (isArchivedThread(thread)) continue;
      if (connected && !connected.has(thread.environmentId)) continue;
      const key = getKey(thread);
      if (seenInbox.has(key)) continue;
      seenInbox.add(key);
      inboxCandidates.push({ key, thread });
    }
  }
  if (inboxCandidates.length > 0) {
    inboxCandidates.sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread));
    inboxThread = inboxCandidates[0].thread;
    inboxKey = inboxCandidates[0].key;
  }
  lastInboxKey = inboxKey;

  // Fold upstream-pinned threads into the normal active list (removing the legacy Pinned section).
  const activePool = [];
  const seenActivePool = new Set();
  for (const list of [pinned, active]) {
    if (!Array.isArray(list)) continue;
    for (const thread of list) {
      if (!thread) continue;
      const key = getKey(thread);
      if (seenActivePool.has(key)) continue;
      seenActivePool.add(key);
      activePool.push(thread);
    }
  }

  // Index membership across upstream pools so every thread's qualifying sections can be evaluated once.
  const activeByKey = new Map();
  for (const thread of activePool) {
    const key = getKey(thread);
    if (!activeByKey.has(key)) activeByKey.set(key, thread);
  }
  const workingByKey = new Map();
  for (const thread of workingList) {
    if (!thread) continue;
    const key = getKey(thread);
    if (!workingByKey.has(key)) workingByKey.set(key, thread);
  }
  const snoozedByKey = new Map();
  for (const thread of snoozedList) {
    if (!thread) continue;
    const key = getKey(thread);
    if (!snoozedByKey.has(key)) snoozedByKey.set(key, thread);
  }
  const settledByKey = new Map();
  for (const thread of settledList) {
    if (!thread) continue;
    const key = getKey(thread);
    if (!settledByKey.has(key)) settledByKey.set(key, thread);
  }

  const candidateByKey = new Map();
  const candidatePoolSectionByKey = new Map();
  for (const [poolSection, list] of [
    ["active", activePool],
    ["working", workingList],
    ["snoozed", snoozedList],
    ["settled", settledList],
  ]) {
    for (const thread of list) {
      if (!thread) continue;
      const key = getKey(thread);
      if (key === inboxKey || candidateByKey.has(key)) continue;
      candidateByKey.set(key, thread);
      candidatePoolSectionByKey.set(key, poolSection);
    }
  }
  // Include pending threads that only exist in allThreads (e.g. subagents or threads outside active lists)
  // so they can still be placed by section-order precedence if they have an assignment or pending state.
  for (const key of rawPendingSet) {
    if (key === inboxKey || candidateByKey.has(key)) continue;
    const fallback = allListByKey.get(key);
    if (fallback) {
      candidateByKey.set(key, fallback);
      candidatePoolSectionByKey.set(key, "active");
    }
  }

  // Resolve each thread's winning section using rendered vertical section order.
  const customGroupThreads = new Map(groups.map((g) => [g.id, []]));
  const customAssignedKeys = new Set();
  const placedPendingKeys = new Set();
  const winnerSectionByKey = new Map();
  let shelfOrchestratorCandidates = [];
  let placedWorkingList = [];
  let placedActivePool = [];
  const placedSnoozedList = [];
  const placedSettledList = [];

  // Pending keys with no known thread object at all (e.g. fallback rows from another project)
  // always belong to the Pending section (excluding Inbox).
  for (const key of rawPendingSet) {
    if (key !== inboxKey && !candidateByKey.has(key)) {
      placedPendingKeys.add(key);
    }
  }

  // Identify parent threads (orchestrators AND regular parent threads) assigned to a
  // keepPendingInGroup custom group that have a pending descendant or same-project pending
  // sibling so they stay in their assigned custom group regardless of vertical section order.
  const projectLookup = buildProjectLookup(projects);
  const keepPendingAncestorKeys = new Set();
  const keepPendingLinkAncestorKeys = new Set();
  const keepPendingInheritedGroupByKey = new Map();
  if (keepPendingGroupIds.size > 0 && rawPendingSet.size > 0) {
    const groupOrderRank = (groupId) => {
      const idx = effectiveOrder.indexOf(customSectionId(groupId));
      return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
    };
    const keepPendingOrchKeyByProjectId = new Map();
    const keepPendingGroupByProjectId = new Map();
    const keepPendingOrchKeyByOrgRepo = new Map();
    const keepPendingGroupByOrgRepo = new Map();
    const keepPendingOrchKeyByOrgAndName = new Map();
    const keepPendingGroupByOrgAndName = new Map();
    const keepPendingOrchKeyByName = new Map();
    const keepPendingGroupByName = new Map();
    const keepPendingOrchKeyByBareNoOrg = new Map();
    const keepPendingGroupByBareNoOrg = new Map();
    for (const [k, t] of candidateByKey.entries()) {
      const assigned = assignments[k];
      if (!assigned || !validGroupIds.has(assigned) || !keepPendingGroupIds.has(assigned)) continue;
      if (isArchivedThread(t) || isSettledThread(t) || settledByKey.has(k) || isSnoozed(t) || snoozedByKey.has(k)) continue;
      const proj = resolveThreadProject(t, projectLookup);
      if (proj?.isScratch === true) continue;
      const { projectId: pid, orgRepoNames, normalizedNames } = getNormalizedProjectKeys(t, projectLookup);
      const orgs = extractOrgsFromOrgRepos(orgRepoNames);
      const rank = groupOrderRank(assigned);
      const isOrch = resolveIsOrchestrator(t, k);
      if (pid) {
        const prevGroup = keepPendingGroupByProjectId.get(pid);
        if (!prevGroup || rank < prevGroup.rank) {
          keepPendingGroupByProjectId.set(pid, { groupId: assigned, rank });
        }
        if (isOrch) {
          const prevOrch = keepPendingOrchKeyByProjectId.get(pid);
          if (!prevOrch || rank < prevOrch.rank) {
            keepPendingOrchKeyByProjectId.set(pid, { key: k, groupId: assigned, rank });
          }
        }
      }
      for (const orgRepo of orgRepoNames) {
        const prevGroup = keepPendingGroupByOrgRepo.get(orgRepo);
        if (!prevGroup || rank < prevGroup.rank) {
          keepPendingGroupByOrgRepo.set(orgRepo, { groupId: assigned, rank });
        }
        if (isOrch) {
          const prevOrch = keepPendingOrchKeyByOrgRepo.get(orgRepo);
          if (!prevOrch || rank < prevOrch.rank) {
            keepPendingOrchKeyByOrgRepo.set(orgRepo, { key: k, groupId: assigned, rank });
          }
        }
      }
      for (const name of normalizedNames) {
        const prevGroup = keepPendingGroupByName.get(name);
        if (!prevGroup || rank < prevGroup.rank) {
          keepPendingGroupByName.set(name, { groupId: assigned, rank });
        }
        for (const org of orgs) {
          const orgNameKey = `${org}:${name}`;
          const prevOrgGroup = keepPendingGroupByOrgAndName.get(orgNameKey);
          if (!prevOrgGroup || rank < prevOrgGroup.rank) {
            keepPendingGroupByOrgAndName.set(orgNameKey, { groupId: assigned, rank });
          }
        }
        if (orgs.length === 0) {
          const prevNoOrg = keepPendingGroupByBareNoOrg.get(name);
          if (!prevNoOrg || rank < prevNoOrg.rank) {
            keepPendingGroupByBareNoOrg.set(name, { groupId: assigned, rank });
          }
        }
        if (isOrch) {
          const prevOrch = keepPendingOrchKeyByName.get(name);
          if (!prevOrch || rank < prevOrch.rank) {
            keepPendingOrchKeyByName.set(name, { key: k, groupId: assigned, rank });
          }
          for (const org of orgs) {
            const orgNameKey = `${org}:${name}`;
            const prevOrgOrch = keepPendingOrchKeyByOrgAndName.get(orgNameKey);
            if (!prevOrgOrch || rank < prevOrgOrch.rank) {
              keepPendingOrchKeyByOrgAndName.set(orgNameKey, { key: k, groupId: assigned, rank });
            }
          }
          if (orgs.length === 0) {
            const prevNoOrg = keepPendingOrchKeyByBareNoOrg.get(name);
            if (!prevNoOrg || rank < prevNoOrg.rank) {
              keepPendingOrchKeyByBareNoOrg.set(name, { key: k, groupId: assigned, rank });
            }
          }
        }
      }
    }

    const preAncestorLookup = new Map();
    for (const [k, t] of allListByKey.entries()) {
      preAncestorLookup.set(k, { key: k, thread: t });
      if (t?.environmentId && t?.id) {
        preAncestorLookup.set(`${t.environmentId}:${t.id}`, { key: k, thread: t });
      }
    }
    for (const [k, t] of candidateByKey.entries()) {
      preAncestorLookup.set(k, { key: k, thread: t });
      if (t?.environmentId && t?.id) {
        preAncestorLookup.set(`${t.environmentId}:${t.id}`, { key: k, thread: t });
      }
    }
    for (const startKey of rawPendingSet) {
      if (startKey === inboxKey) continue;
      const startAssigned = assignments[startKey];
      if (startAssigned && validGroupIds.has(startAssigned)) continue;
      let cursor = candidateByKey.get(startKey) ?? allListByKey.get(startKey);
      if (!cursor) continue;
      if (
        isArchivedThread(cursor) ||
        isSettledThread(cursor) ||
        settledByKey.has(startKey) ||
        isSnoozed(cursor) ||
        snoozedByKey.has(startKey) ||
        resolveIsOrchestrator(cursor, startKey)
      ) {
        continue;
      }
      const startThread = cursor;
      let matchedLineageAncestor = false;
      let hasLiveLineageParent = false;
      const chainAncestors = [];
      const visited = new Set([startKey]);
      for (let depth = 0; depth < 8 && cursor; depth++) {
        const parentLookupKeys = getDirectParentLookupKeys(cursor);
        if (!parentLookupKeys.length) break;
        let parentEntry = null;
        for (const pk of parentLookupKeys) {
          const found = preAncestorLookup.get(pk);
          if (!found || visited.has(found.key)) continue;
          parentEntry = found;
          break;
        }
        if (!parentEntry) break;
        const { key: ancKey, thread: ancThread } = parentEntry;
        visited.add(ancKey);
        if (ancKey === inboxKey) break;
        if (connected && !connected.has(ancThread.environmentId)) break;
        if (
          isArchivedThread(ancThread) ||
          isSettledThread(ancThread) ||
          settledByKey.has(ancKey) ||
          isSnoozed(ancThread) ||
          snoozedByKey.has(ancKey)
        ) {
          break;
        }
        hasLiveLineageParent = true;
        const ancAssigned = assignments[ancKey];
        if (ancAssigned && validGroupIds.has(ancAssigned) && keepPendingGroupIds.has(ancAssigned)) {
          keepPendingAncestorKeys.add(ancKey);
          for (const midKey of chainAncestors) {
            keepPendingLinkAncestorKeys.add(midKey);
          }
          matchedLineageAncestor = true;
          break;
        }
        if (resolveIsOrchestrator(ancThread, ancKey)) {
          break;
        }
        chainAncestors.push(ancKey);
        cursor = ancThread;
      }
      if (!matchedLineageAncestor && !hasLiveLineageParent) {
        const proj = resolveThreadProject(startThread, projectLookup);
        if (proj?.isScratch !== true) {
          const { projectId: pid, orgRepoNames, normalizedNames } = getNormalizedProjectKeys(startThread, projectLookup);
          const orgs = extractOrgsFromOrgRepos(orgRepoNames);
          const hasOrg = orgs.length > 0;
          let orchMatch = pid ? keepPendingOrchKeyByProjectId.get(pid) : null;
          if (!orchMatch) {
            for (const orgRepo of orgRepoNames) {
              const candidate = keepPendingOrchKeyByOrgRepo.get(orgRepo);
              if (candidate) {
                orchMatch = candidate;
                break;
              }
            }
          }
          if (!orchMatch) {
            for (const name of normalizedNames) {
              if (hasOrg) {
                for (const org of orgs) {
                  const candidate = keepPendingOrchKeyByOrgAndName.get(`${org}:${name}`);
                  if (candidate) {
                    orchMatch = candidate;
                    break;
                  }
                }
                if (orchMatch) break;
                const noOrgCandidate = keepPendingOrchKeyByBareNoOrg.get(name);
                if (noOrgCandidate) {
                  orchMatch = noOrgCandidate;
                  break;
                }
              } else {
                const candidate = keepPendingOrchKeyByName.get(name);
                if (candidate) {
                  orchMatch = candidate;
                  break;
                }
              }
            }
          }
          if (orchMatch) {
            keepPendingAncestorKeys.add(orchMatch.key);
          } else {
            let inheritedGroup = pid ? keepPendingGroupByProjectId.get(pid) : null;
            if (!inheritedGroup) {
              for (const orgRepo of orgRepoNames) {
                const candidate = keepPendingGroupByOrgRepo.get(orgRepo);
                if (candidate) {
                  inheritedGroup = candidate;
                  break;
                }
              }
            }
            if (!inheritedGroup) {
              for (const name of normalizedNames) {
                if (hasOrg) {
                  for (const org of orgs) {
                    const candidate = keepPendingGroupByOrgAndName.get(`${org}:${name}`);
                    if (candidate) {
                      inheritedGroup = candidate;
                      break;
                    }
                  }
                  if (inheritedGroup) break;
                  const noOrgCandidate = keepPendingGroupByBareNoOrg.get(name);
                  if (noOrgCandidate) {
                    inheritedGroup = noOrgCandidate;
                    break;
                  }
                } else {
                  const candidate = keepPendingGroupByName.get(name);
                  if (candidate) {
                    inheritedGroup = candidate;
                    break;
                  }
                }
              }
            }
            if (inheritedGroup) {
              keepPendingInheritedGroupByKey.set(startKey, inheritedGroup.groupId);
            }
          }
        }
      }
    }
  }

  for (const [key, thread] of candidateByKey.entries()) {
    const isSettledCandidate = settledByKey.has(key) || isSettledThread(thread);
    const isSnoozedCandidate = !isSettledCandidate && (snoozedByKey.has(key) || Boolean(isSnoozed(thread)));
    const isPendingCandidate = rawPendingSet.has(key);
    const assignedGroupId = assignments[key];
    const explicitCustomGroupId = assignedGroupId && validGroupIds.has(assignedGroupId) ? assignedGroupId : null;
    const validCustomGroupId = explicitCustomGroupId ?? keepPendingInheritedGroupByKey.get(key) ?? null;
    const isWorkingCandidate = workingByKey.has(key);
    const isActiveCandidate = activeByKey.has(key);
    const isOrchCandidate = !isSettledCandidate
      && !isSnoozedCandidate
      && !isArchivedThread(thread)
      && resolveIsOrchestrator(thread, key);

    const qualifying = getQualifyingSidebarSections({
      isSettled: isSettledCandidate,
      isSnoozed: isSnoozedCandidate,
      isPending: isPendingCandidate,
      hasOpenQuestion: openQuestionSet.has(key),
      hasPendingDescendant: keepPendingAncestorKeys.has(key),
      customGroupId: validCustomGroupId,
      keepPendingInGroup: Boolean(validCustomGroupId && keepPendingGroupIds.has(validCustomGroupId)),
      isOrchestrator: isOrchCandidate,
      isWorking: isWorkingCandidate,
      isActive: isActiveCandidate,
    });
    const winner = resolveThreadSectionByOrder(qualifying, effectiveOrder);
    if (winner) winnerSectionByKey.set(key, winner);
    const poolSection = candidatePoolSectionByKey.get(key) ?? "active";

    if (winner === "settled") {
      if (settledByKey.has(key)) placedSettledList.push(settledByKey.get(key));
      continue;
    }
    if (winner === "snoozed") {
      if (snoozedByKey.has(key)) placedSnoozedList.push(snoozedByKey.get(key));
      continue;
    }
    if (winner === "pending") {
      placedPendingKeys.add(key);
      continue;
    }
    const winnerCustomId = parseCustomGroupId(winner);
    if (winnerCustomId && customGroupThreads.has(winnerCustomId)) {
      customGroupThreads.get(winnerCustomId).push({ key, thread, section: poolSection });
      customAssignedKeys.add(key);
      continue;
    }
    if (winner === "orchestrators") {
      shelfOrchestratorCandidates.push({ key, thread, section: poolSection });
      continue;
    }
    if (winner === "working") {
      placedWorkingList.push({ key, thread, section: "working" });
      continue;
    }
    if (winner === "everything") {
      placedActivePool.push({ key, thread, section: "active" });
    }
  }

  // Pull parent orchestrators / parent threads up into Pending when a descendant subthread is
  // placed in Pending and the parent currently sits in a section ranked strictly below Pending
  // (e.g. Orchestrators, Working, Everything else, or a lower Custom Group). Parents in Inbox,
  // terminal/parked sections (Settled/Snoozed), or sections ranked above Pending stay put.
  const pendingRank = effectiveOrder.indexOf("pending");
  if (pendingRank >= 0 && placedPendingKeys.size > 0) {
    const ancestorLookup = new Map();
    for (const [k, t] of allListByKey.entries()) {
      ancestorLookup.set(k, { key: k, thread: t });
      if (t?.environmentId && t?.id) {
        ancestorLookup.set(`${t.environmentId}:${t.id}`, { key: k, thread: t });
      }
    }
    for (const [k, t] of candidateByKey.entries()) {
      ancestorLookup.set(k, { key: k, thread: t });
      if (t?.environmentId && t?.id) {
        ancestorLookup.set(`${t.environmentId}:${t.id}`, { key: k, thread: t });
      }
    }
    const promotedToPendingKeys = new Set();
    for (const startKey of [...placedPendingKeys]) {
      let cursor = candidateByKey.get(startKey) ?? allListByKey.get(startKey);
      if (!cursor) continue;
      // Orchestrators never nest under another thread, so promoting their parent would
      // remove the parent from its section without nesting this orchestrator underneath it.
      if (resolveIsOrchestrator(cursor, startKey)) continue;
      const visited = new Set([startKey]);
      const chainPromotions = [];
      const bufferedIntermediates = [];
      let hitCycle = false;
      for (let depth = 0; depth < 8 && cursor; depth++) {
        const parentLookupKeys = getDirectParentLookupKeys(cursor);
        if (!parentLookupKeys.length) break;
        let parentEntry = null;
        for (const pk of parentLookupKeys) {
          const found = ancestorLookup.get(pk);
          if (!found) continue;
          if (visited.has(found.key)) {
            hitCycle = true;
            break;
          }
          parentEntry = found;
          break;
        }
        if (hitCycle || !parentEntry) break;
        const { key: ancKey, thread: ancThread } = parentEntry;
        visited.add(ancKey);
        if (ancKey === inboxKey) break;
        if (connected && !connected.has(ancThread.environmentId)) break;
        if (
          isArchivedThread(ancThread) ||
          isSettledThread(ancThread) ||
          settledByKey.has(ancKey) ||
          isSnoozed(ancThread) ||
          snoozedByKey.has(ancKey)
        ) {
          break;
        }
        const ancIsOrch = resolveIsOrchestrator(ancThread, ancKey);
        if (placedPendingKeys.has(ancKey) || promotedToPendingKeys.has(ancKey)) {
          chainPromotions.push(...bufferedIntermediates);
          bufferedIntermediates.length = 0;
          if (ancIsOrch) break;
          cursor = ancThread;
          continue;
        }
        const ancWinner = winnerSectionByKey.get(ancKey) ?? null;
        if (ancWinner === "settled" || ancWinner === "snoozed") break;
        const ancCustomId = parseCustomGroupId(ancWinner);
        if (ancCustomId && keepPendingGroupIds.has(ancCustomId)) break;
        if (ancWinner) {
          const ancRank = effectiveOrder.indexOf(ancWinner);
          if (ancRank >= 0 && ancRank < pendingRank) break;
          chainPromotions.push(...bufferedIntermediates, ancKey);
          bufferedIntermediates.length = 0;
          if (ancIsOrch) break;
          cursor = ancThread;
          continue;
        }
        // Ancestor is an intermediate thread present only in allThreads (not top-level candidates).
        bufferedIntermediates.push(ancKey);
        cursor = ancThread;
      }
      if (!hitCycle) {
        for (const key of chainPromotions) promotedToPendingKeys.add(key);
      }
    }
    if (promotedToPendingKeys.size > 0) {
      for (const key of promotedToPendingKeys) {
        placedPendingKeys.add(key);
        customAssignedKeys.delete(key);
      }
      shelfOrchestratorCandidates = shelfOrchestratorCandidates.filter((e) => !promotedToPendingKeys.has(e.key));
      placedWorkingList = placedWorkingList.filter((e) => !promotedToPendingKeys.has(e.key));
      placedActivePool = placedActivePool.filter((e) => !promotedToPendingKeys.has(e.key));
      for (const [groupId, entries] of customGroupThreads.entries()) {
        customGroupThreads.set(
          groupId,
          entries.filter((e) => !promotedToPendingKeys.has(e.key)),
        );
      }
    }
  }

  for (const [groupId, entries] of customGroupThreads.entries()) {
    const secId = customSectionId(groupId);
    const defaultSorted = sortThreadsOrchestratorFirst(entries);
    customGroupThreads.set(
      groupId,
      applySectionSortMode(defaultSorted, secId, {
        sectionSortModes,
        pinnedThreads,
        threadOrder,
        pendingKeys: rawPendingSet,
        hideOrchestratorSuffix: shouldHideOrchestratorSuffix(secId, hideOrchestratorSuffix),
        getKey: (e) => e.key,
        getThread: (e) => e.thread,
      }),
    );
  }

  const remainingSnoozed = applySectionSortMode(placedSnoozedList, "snoozed", {
    sectionSortModes,
    pinnedThreads,
    threadOrder,
    pendingKeys: placedPendingKeys,
    hideOrchestratorSuffix: shouldHideOrchestratorSuffix("snoozed", hideOrchestratorSuffix),
    getKey,
  });
  const remainingSettled = applySectionSortMode(placedSettledList, "settled", {
    sectionSortModes,
    pinnedThreads,
    threadOrder,
    pendingKeys: placedPendingKeys,
    hideOrchestratorSuffix: shouldHideOrchestratorSuffix("settled", hideOrchestratorSuffix),
    getKey,
  });
  const settledKeys = new Set(remainingSettled.filter(Boolean).map(getKey));

  // Legacy default Pinned section is removed; always empty.
  const pinnedOut = [];

  // Remaining ungrouped active/working threads (for orchestrator child nesting and fallback sections).
  const ungrouped = [...shelfOrchestratorCandidates, ...placedActivePool, ...placedWorkingList];

  // Orchestrator-grouped thread hierarchy across ALL sections.
  // Shelf orchestrators live in the Orchestrators shelf; elevated orchestrators live in
  // Custom Groups, Pending, or Working (when Working is placed above Orchestrators).
  const orchestratorEntries = [];
  const orchestratorKeySet = new Set();
  const allOrchEntries = [];
  const allOrchKeySet = new Set();

  function registerOrchestrator(entry, inShelf) {
    const { thread, key } = entry;
    if (!resolveIsOrchestrator(thread, key)) return;
    if (key === inboxKey || allOrchKeySet.has(key)) return;
    if (!inShelf && connected && !connected.has(thread.environmentId)) return;
    if (isArchivedThread(thread)) return;
    if (isSettledThread(thread)) return;
    if (!inShelf && isSnoozed(thread)) return;
    allOrchEntries.push(entry);
    allOrchKeySet.add(key);
    if (inShelf) {
      orchestratorEntries.push(entry);
      orchestratorKeySet.add(key);
    }
  }

  for (const entry of shelfOrchestratorCandidates) {
    registerOrchestrator(entry, true);
  }
  for (const [groupId, entries] of customGroupThreads.entries()) {
    for (const entry of entries) {
      registerOrchestrator({ ...entry, section: customSectionId(groupId) }, false);
    }
  }
  for (const entry of placedWorkingList) {
    registerOrchestrator({ ...entry, section: "working" }, false);
  }
  for (const entry of placedActivePool) {
    registerOrchestrator({ ...entry, section: "everything" }, false);
  }
  // Pending orchestrators (only those actually placed in the Pending section).
  if (placedPendingKeys.size > 0) {
    for (const key of placedPendingKeys) {
      const thread = candidateByKey.get(key) ?? allListByKey.get(key);
      if (!thread) continue;
      registerOrchestrator({ key, thread, section: "pending" }, false);
    }
  }

  orchestratorEntries.sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread));
  allOrchEntries.sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread));

  const orchByKey = new Map(orchestratorEntries.map((entry) => [entry.key, entry]));
  const allOrchByKey = new Map(allOrchEntries.map((entry) => [entry.key, entry]));
  const allOrchByIdInEnv = new Map(
    allOrchEntries.map((entry) => [`${entry.thread.environmentId}:${entry.thread.id}`, entry]),
  );
  // Prefer shelf orchestrators, then elevated orchestrators (each sorted newest-first) for project nesting.
  const orderedOrchEntries = [
    ...orchestratorEntries,
    ...allOrchEntries.filter((entry) => !orchestratorKeySet.has(entry.key)),
  ];
  const matchOrchestratorForThread = createOrchestratorProjectMatcher(orderedOrchEntries, projects);
  const pendingOrchEntries = allOrchEntries.filter((entry) => {
    const sec = normaliseSectionId(entry.section);
    if (sec === "pending") return true;
    const cid = parseCustomGroupId(sec);
    if (!cid || !keepPendingGroupIds.has(cid)) return false;
    const proj = resolveThreadProject(entry.thread, projectLookup);
    return proj?.isScratch !== true;
  });
  const matchPendingOrchestratorForThread = createOrchestratorProjectMatcher(pendingOrchEntries, projects);

  // Non-orchestrator threads placed in Pending can nest under a Pending parent/orchestrator
  // (preserving parent-child hierarchy inside Pending instead of flattening them as depth-0 siblings).
  const placedPendingEntries = [];
  for (const key of placedPendingKeys) {
    if (allOrchKeySet.has(key)) continue;
    const thread = candidateByKey.get(key) ?? allListByKey.get(key);
    if (!thread) continue;
    placedPendingEntries.push({
      key,
      thread,
      section: "pending",
      isPending: rawPendingSet.has(key),
    });
  }

  function canNestUnderOwner(entry, owner) {
    if (!entry || !owner) return false;
    if (allOrchKeySet.has(entry.key) || isOrchestratorThread(entry.thread)) return false;
    const entrySec = normaliseSectionId(entry.section);
    const ownerSec = orchestratorKeySet.has(owner.key)
      ? "orchestrators"
      : normaliseSectionId(owner.section);
    const ownerCustomId = parseCustomGroupId(ownerSec);
    const ownerIsKeepPendingCustom = Boolean(ownerCustomId && keepPendingGroupIds.has(ownerCustomId));
    if (ownerIsKeepPendingCustom) {
      const entryAssigned = assignments[entry.key];
      if (entryAssigned && validGroupIds.has(entryAssigned) && entryAssigned !== ownerCustomId) {
        return false;
      }
      const ownerIsNonOrchKeepPendingRoot = !allOrchKeySet.has(owner.key) && keepPendingCustomRootByKey.has(owner.key);
      if (ownerIsNonOrchKeepPendingRoot && entrySec !== "pending" && !keepPendingLinkAncestorKeys.has(entry.key)) {
        return false;
      }
    }
    // Pending threads only nest under a parent/owner that is ALSO placed in Pending (or a
    // custom group with keepPendingInGroup enabled) so a pending child is never hidden
    // behind a collapsed parent in another section or pulled down below Pending.
    if (entrySec === "pending") {
      if (ownerIsKeepPendingCustom) {
        return true;
      }
      if (ownerSec !== "pending") {
        return false;
      }
    }
    const entryRank = effectiveOrder.indexOf(entrySec);
    const ownerRank = effectiveOrder.indexOf(ownerSec);
    // Preserve rendered vertical section-order hierarchy (mo-dxs5wk): never pull a thread
    // down from a section ranked above its target orchestrator's section.
    if (entryRank >= 0 && ownerRank >= 0 && entryRank < ownerRank) {
      return false;
    }
    return true;
  }

  const ungroupedByLookupKey = new Map();
  for (const entry of [...ungrouped, ...placedPendingEntries]) {
    ungroupedByLookupKey.set(entry.key, entry);
    if (entry.thread?.environmentId && entry.thread?.id) {
      ungroupedByLookupKey.set(`${entry.thread.environmentId}:${entry.thread.id}`, entry);
    }
  }
  const directChildrenByParentKey = new Map(allOrchEntries.map((entry) => [entry.key, []]));
  const treeNodeByLookupKey = new Map();
  const rootOwnerByNodeKey = new Map();
  for (const entry of allOrchEntries) {
    treeNodeByLookupKey.set(entry.key, entry);
    rootOwnerByNodeKey.set(entry.key, entry);
    if (entry.thread?.environmentId && entry.thread?.id) {
      treeNodeByLookupKey.set(`${entry.thread.environmentId}:${entry.thread.id}`, entry);
    }
  }
  const keepPendingCustomRootEntries = [];
  const keepPendingCustomRootByKey = new Map();
  const keepPendingCustomRootByIdInEnv = new Map();
  for (const groupId of keepPendingGroupIds) {
    const entries = customGroupThreads.get(groupId) ?? [];
    const customSec = customSectionId(groupId);
    for (const entry of entries) {
      if (allOrchKeySet.has(entry.key)) continue;
      const rootEntry = { ...entry, section: customSec };
      keepPendingCustomRootEntries.push(rootEntry);
      keepPendingCustomRootByKey.set(entry.key, rootEntry);
      treeNodeByLookupKey.set(entry.key, rootEntry);
      rootOwnerByNodeKey.set(entry.key, rootEntry);
      if (entry.thread?.environmentId && entry.thread?.id) {
        const idInEnv = `${entry.thread.environmentId}:${entry.thread.id}`;
        keepPendingCustomRootByIdInEnv.set(idInEnv, rootEntry);
        treeNodeByLookupKey.set(idInEnv, rootEntry);
      }
    }
  }
  const nestedChildKeys = new Set();

  function addDirectChild(parentKey, childEntry) {
    let list = directChildrenByParentKey.get(parentKey);
    if (!list) {
      list = [];
      directChildrenByParentKey.set(parentKey, list);
    }
    list.push(childEntry);
    nestedChildKeys.add(childEntry.key);
    treeNodeByLookupKey.set(childEntry.key, childEntry);
    const rootOwner = rootOwnerByNodeKey.get(parentKey) ?? allOrchByKey.get(parentKey) ?? null;
    if (rootOwner) {
      rootOwnerByNodeKey.set(childEntry.key, rootOwner);
    }
    if (childEntry.thread?.environmentId && childEntry.thread?.id) {
      treeNodeByLookupKey.set(`${childEntry.thread.environmentId}:${childEntry.thread.id}`, childEntry);
    }
  }

  function findLineageOrchestrator(thread) {
    let cursor = thread;
    const visited = new Set();
    for (let depth = 0; depth < 8 && cursor; depth++) {
      const cursorKey = getKey(cursor);
      if (visited.has(cursorKey)) break;
      visited.add(cursorKey);
      const parentLookupKeys = getDirectParentLookupKeys(cursor);
      if (!parentLookupKeys.length) break;
      let nextParent = null;
      for (const parentKey of parentLookupKeys) {
        const directOrch = allOrchByIdInEnv.get(parentKey)
          ?? allOrchByKey.get(parentKey)
          ?? keepPendingCustomRootByIdInEnv.get(parentKey)
          ?? keepPendingCustomRootByKey.get(parentKey);
        if (directOrch) return directOrch;
        const ungroupedParent = ungroupedByLookupKey.get(parentKey);
        if (ungroupedParent) {
          nextParent = ungroupedParent.thread;
          break;
        }
        const allParent = allListByKey.get(parentKey);
        if (allParent) {
          nextParent = allParent;
          break;
        }
      }
      if (!nextParent) break;
      cursor = nextParent;
    }
    return null;
  }

  // First pass: attach ungrouped and pending threads that have an explicit parent (cross-env
  // delegatedFrom or lineage) already in the orchestrator tree. Use multi-pass so
  // child -> intermediate-parent -> orchestrator chains attach cleanly to their immediate
  // parent regardless of array order.
  const pendingUngrouped = [
    ...ungrouped.filter((entry) => !allOrchKeySet.has(entry.key)),
    ...placedPendingEntries,
  ];
  function matchOwnerForEntry(entry) {
    const lineageOwner = findLineageOrchestrator(entry.thread);
    if (lineageOwner && canNestUnderOwner(entry, lineageOwner)) {
      return lineageOwner;
    }
    if (entry.section === "pending") {
      const matched = matchPendingOrchestratorForThread(entry.thread);
      if (matched) {
        const matchedCid = parseCustomGroupId(normaliseSectionId(matched.section));
        if (matchedCid && keepPendingGroupIds.has(matchedCid)) {
          const proj = resolveThreadProject(entry.thread, projectLookup);
          if (proj?.isScratch === true) return null;
        }
      }
      return matched;
    }
    return matchOrchestratorForThread(entry.thread);
  }
  function attachDirectChildrenPass() {
    for (let pass = 0; pass < 8; pass++) {
      let progressed = false;
      for (const entry of pendingUngrouped) {
        if (nestedChildKeys.has(entry.key)) continue;
        const parentLookupKeys = getDirectParentLookupKeys(entry.thread);
        let directParent = null;
        for (const pk of parentLookupKeys) {
          directParent = treeNodeByLookupKey.get(pk) ?? null;
          if (directParent) break;
        }
        if (directParent) {
          const rootOwner = rootOwnerByNodeKey.get(directParent.key) ?? directParent;
          if (!canNestUnderOwner(entry, rootOwner)) continue;
          addDirectChild(
            directParent.key,
            isSubagentThread(entry.thread) ? { ...entry, isSubagent: true } : { ...entry, isSubagent: false },
          );
          progressed = true;
        }
      }
      if (!progressed) break;
    }
  }
  attachDirectChildrenPass();

  // Second pass (A): attach remaining top-level ungrouped/pending threads (no direct parent in
  // ungrouped/pending) whose lineage reaches an orchestrator through a missing/archived intermediate
  // parent, OR whose normalized project identity (same-node or cross-node) matches an orchestrator.
  function hasUngroupedDirectParent(thread) {
    const parentLookupKeys = getDirectParentLookupKeys(thread);
    for (const pk of parentLookupKeys) {
      if (ungroupedByLookupKey.has(pk)) return true;
    }
    return false;
  }
  for (const entry of pendingUngrouped) {
    if (nestedChildKeys.has(entry.key)) continue;
    if (hasUngroupedDirectParent(entry.thread)) continue;
    const owner = matchOwnerForEntry(entry);
    if (owner && canNestUnderOwner(entry, owner)) {
      addDirectChild(
        owner.key,
        isSubagentThread(entry.thread) ? { ...entry, isSubagent: true } : { ...entry, isSubagent: false },
      );
    }
  }

  // Second pass (B): attach children of top-level threads just nested in pass 2A.
  attachDirectChildrenPass();

  // Second pass (C): nest direct non-orchestrator parent -> child chains when both parent and
  // child remain in Pending BEFORE project-match fallback so a promoted non-orchestrator parent
  // always absorbs its direct pending child instead of being orphaned by another Pending orchestrator.
  const pendingTreeRootEntries = [];
  let singlePendingRootKey = null;
  const remainingPendingEntries = placedPendingEntries.filter((entry) => !nestedChildKeys.has(entry.key));
  if (remainingPendingEntries.length === 1) {
    const single = remainingPendingEntries[0];
    const allLookup = new Map();
    const keyOf = (t) => (t.environmentId && t.id ? `${t.environmentId}:${t.id}` : String(t.id ?? ""));
    for (const t of allThreads) {
      if (!t) continue;
      const k = keyOf(t);
      if (k) allLookup.set(k, t);
    }
    let inCycle = false;
    let cur = single.thread;
    const seen = new Set([single.key]);
    for (let depth = 0; depth < 16 && cur; depth++) {
      const parentKeys = getDirectParentLookupKeys(cur);
      let nextParent = null;
      for (const pk of parentKeys) {
        const candidate = allLookup.get(pk) ?? null;
        if (candidate) {
          const ck = keyOf(candidate);
          if (seen.has(ck)) {
            inCycle = true;
            break;
          }
          seen.add(ck);
          nextParent = candidate;
          break;
        }
      }
      if (inCycle) break;
      cur = nextParent;
    }
    if (!inCycle) {
      singlePendingRootKey = single.key;
      treeNodeByLookupKey.set(single.key, single);
      rootOwnerByNodeKey.set(single.key, single);
      if (single.thread?.environmentId && single.thread?.id) {
        treeNodeByLookupKey.set(`${single.thread.environmentId}:${single.thread.id}`, single);
      }
    }
  } else if (remainingPendingEntries.length > 1) {
    const remainingPendingByLookup = new Map();
    for (const entry of remainingPendingEntries) {
      remainingPendingByLookup.set(entry.key, entry);
      if (entry.thread?.environmentId && entry.thread?.id) {
        remainingPendingByLookup.set(`${entry.thread.environmentId}:${entry.thread.id}`, entry);
      }
    }
    const candidatePendingRoots = [];
    for (const entry of remainingPendingEntries) {
      const parentLookupKeys = getDirectParentLookupKeys(entry.thread);
      const hasRemainingPendingParent = parentLookupKeys.some((pk) => {
        const parent = remainingPendingByLookup.get(pk);
        return Boolean(parent && parent.key !== entry.key);
      });
      if (!hasRemainingPendingParent) {
        candidatePendingRoots.push(entry);
        treeNodeByLookupKey.set(entry.key, entry);
        rootOwnerByNodeKey.set(entry.key, entry);
        if (entry.thread?.environmentId && entry.thread?.id) {
          treeNodeByLookupKey.set(`${entry.thread.environmentId}:${entry.thread.id}`, entry);
        }
      }
    }
    for (let pass = 0; pass < 8; pass++) {
      let progressed = false;
      for (const entry of remainingPendingEntries) {
        if (nestedChildKeys.has(entry.key)) continue;
        const parentLookupKeys = getDirectParentLookupKeys(entry.thread);
        let directParent = null;
        for (const pk of parentLookupKeys) {
          const candidate = treeNodeByLookupKey.get(pk) ?? null;
          if (candidate && candidate.key !== entry.key) {
            directParent = candidate;
            break;
          }
        }
        if (!directParent) continue;
        const rootOwner = rootOwnerByNodeKey.get(directParent.key) ?? directParent;
        if (normaliseSectionId(rootOwner.section) !== "pending") continue;
        addDirectChild(
          directParent.key,
          isSubagentThread(entry.thread) ? { ...entry, isSubagent: true } : { ...entry, isSubagent: false },
        );
        progressed = true;
      }
      if (!progressed) break;
    }
    for (const rootEntry of candidatePendingRoots) {
      if ((directChildrenByParentKey.get(rootEntry.key)?.length ?? 0) > 0) {
        pendingTreeRootEntries.push(rootEntry);
      }
    }
  }

  // Second pass (D): fallback for any remaining ungrouped/pending threads whose ungrouped parent
  // stayed outside the orchestrator tree (e.g. parent stayed in a higher section or unrelated project).
  const pendingTreeRootKeySet = new Set(pendingTreeRootEntries.map((entry) => entry.key));
  for (const entry of pendingUngrouped) {
    if (nestedChildKeys.has(entry.key) || pendingTreeRootKeySet.has(entry.key)) continue;
    const owner = matchOwnerForEntry(entry);
    if (owner && canNestUnderOwner(entry, owner)) {
      addDirectChild(
        owner.key,
        isSubagentThread(entry.thread) ? { ...entry, isSubagent: true } : { ...entry, isSubagent: false },
      );
    }
  }

  // Deduplicate nested pending children from top-level placedPendingKeys so they render
  // strictly underneath their Pending parent instead of duplicating as flat depth-0 rows.
  for (const entry of placedPendingEntries) {
    if (nestedChildKeys.has(entry.key)) {
      placedPendingKeys.delete(entry.key);
    }
  }

  // Third pass: recursively nest active, unsettled delegate_task worker subthreads (and any
  // cross-env child threads) from threadShellsAtom under their direct parent at every depth.
  const eligibleFromAll = [];
  const seenAllKeys = new Set();
  for (const thread of allList) {
    if (!thread) continue;
    const key = getKey(thread);
    if (seenAllKeys.has(key)) continue;
    seenAllKeys.add(key);
    if (
      key === inboxKey ||
      placedPendingKeys.has(key) ||
      customAssignedKeys.has(key) ||
      settledKeys.has(key) ||
      allOrchKeySet.has(key) ||
      nestedChildKeys.has(key)
    ) {
      continue;
    }
    if (isSideChatThread(thread)) continue;
    const isSub = isSubagentThread(thread);
    if (!isSub && isForkThread(thread) && !hasDelegatedFromParent(thread)) continue;
    if (getDirectParentLookupKeys(thread).length === 0) continue;
    if (connected && !connected.has(thread.environmentId)) continue;
    if (isArchivedThread(thread)) continue;
    if (isSettledThread(thread)) continue;
    if (isSnoozed(thread)) continue;
    eligibleFromAll.push({
      key,
      thread,
      section: "active",
      isSubagent: isSub,
    });
  }
  for (let pass = 0; pass < 8; pass++) {
    let progressed = false;
    for (const entry of eligibleFromAll) {
      if (nestedChildKeys.has(entry.key)) continue;
      const parentLookupKeys = getDirectParentLookupKeys(entry.thread);
      if (!parentLookupKeys.length) continue;
      let directParent = null;
      for (const pk of parentLookupKeys) {
        directParent = treeNodeByLookupKey.get(pk) ?? null;
        if (directParent) break;
      }
      if (!directParent) continue;
      const rootOwner = rootOwnerByNodeKey.get(directParent.key) ?? directParent;
      if (singlePendingRootKey && rootOwner.key === singlePendingRootKey && candidateByKey.has(entry.key)) continue;
      if (keepPendingCustomRootByKey.has(rootOwner.key) && !canNestUnderOwner(entry, rootOwner)) continue;
      const rootCid = parseCustomGroupId(normaliseSectionId(rootOwner.section));
      const asg = assignments[entry.key];
      if (rootCid && keepPendingGroupIds.has(rootCid) && asg && validGroupIds.has(asg) && asg !== rootCid && candidateByKey.has(entry.key)) continue;
      addDirectChild(directParent.key, entry);
      progressed = true;
    }
    if (!progressed) break;
  }

  function buildChildNode(entry, depth = 0, rootSection = entry.section) {
    const rawChildren = depth < 8
      ? [...(directChildrenByParentKey.get(entry.key) ?? [])]
        .sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread))
      : [];
    const childNodes = rawChildren.map((child) => buildChildNode(child, depth + 1, rootSection));
    const isPending = Boolean(entry.isPending || rawPendingSet.has(entry.key));
    const hasPendingDescendant = childNodes.some((c) => c.isPending || c.hasPendingDescendant);
    const hasDraft = Boolean(draftKeySet?.has?.(entry.key));
    const hasDraftDescendant = childNodes.some((c) => c.hasDraft || c.hasDraftDescendant);
    const expanded = orchestratorExpanded[entry.key] !== false;
    const vis = buildVisibilityForNode(entry.key, childNodes, {
      parentExpanded: expanded,
      subagentsExpandedMap: subagentsExpanded,
      routeKey,
      topLevelInputOnly: isSectionTopLevelInputOnly(rootSection, sectionInputLevels),
    });
    const isActive = Boolean(routeKey && entry.key === routeKey);
    const hasActiveDescendant = Boolean(
      routeKey && !isActive && childNodes.some((c) => c.isActive || c.hasActiveDescendant),
    );
    return {
      key: entry.key,
      thread: entry.thread,
      section: entry.section,
      isSubagent: Boolean(entry.isSubagent),
      isPending,
      hasPendingDescendant,
      hasDraft,
      hasDraftDescendant,
      expanded,
      isActive,
      hasActiveDescendant,
      ...vis,
    };
  }

  function buildOrchestratorGroup(entry) {
    const rawChildren = [...(directChildrenByParentKey.get(entry.key) ?? [])]
      .sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread));
    const childNodes = rawChildren.map((child) => buildChildNode(child, 1, entry.section));
    const expanded = orchestratorExpanded[entry.key] === true;
    const vis = buildVisibilityForNode(entry.key, childNodes, {
      parentExpanded: expanded,
      subagentsExpandedMap: subagentsExpanded,
      routeKey,
      topLevelInputOnly: isSectionTopLevelInputOnly(entry.section, sectionInputLevels),
    });
    const isPending = Boolean(rawPendingSet.has(entry.key));
    const hasPendingDescendant = childNodes.some((c) => c.isPending || c.hasPendingDescendant);
    const hasDraft = Boolean(draftKeySet?.has?.(entry.key));
    const hasDraftDescendant = childNodes.some((c) => c.hasDraft || c.hasDraftDescendant);
    const isActive = Boolean(routeKey && entry.key === routeKey);
    const hasActiveDescendant = Boolean(
      routeKey && !isActive && childNodes.some((c) => c.isActive || c.hasActiveDescendant),
    );
    return {
      key: entry.key,
      thread: entry.thread,
      section: entry.section,
      isPending,
      hasPendingDescendant,
      hasDraft,
      hasDraftDescendant,
      expanded,
      isActive,
      hasActiveDescendant,
      ...vis,
    };
  }

  const orchestratorGroupsByKey = new Map();
  for (const entry of allOrchEntries) {
    orchestratorGroupsByKey.set(entry.key, buildOrchestratorGroup(entry));
  }
  for (const entry of placedPendingEntries) {
    if (placedPendingKeys.has(entry.key) && (directChildrenByParentKey.get(entry.key)?.length ?? 0) > 0 && !orchestratorGroupsByKey.has(entry.key)) {
      orchestratorGroupsByKey.set(entry.key, buildOrchestratorGroup(entry));
    }
  }
  for (const entry of pendingTreeRootEntries) {
    if (!orchestratorGroupsByKey.has(entry.key)) {
      orchestratorGroupsByKey.set(entry.key, buildOrchestratorGroup(entry));
    }
  }
  for (const entry of keepPendingCustomRootEntries) {
    if ((directChildrenByParentKey.get(entry.key)?.length ?? 0) > 0 && !orchestratorGroupsByKey.has(entry.key)) {
      orchestratorGroupsByKey.set(entry.key, buildOrchestratorGroup(entry));
    }
  }
  // When a custom group has keepPendingInGroup enabled, pin pending items (including
  // orchestrators with pending descendants) to the very top of that group above normal
  // and pinned threads, and tag them with isPending for collapsed-group visibility and badge rendering.
  if (keepPendingGroupIds.size > 0) {
    for (const groupId of keepPendingGroupIds) {
      const entries = customGroupThreads.get(groupId);
      if (!Array.isArray(entries) || entries.length === 0) continue;
      const pendingEntries = [];
      const nonPendingEntries = [];
      for (const entry of entries) {
        const orchGrp = orchestratorGroupsByKey.get(entry.key);
        const entryPending = Boolean(
          rawPendingSet.has(entry.key) ||
          orchGrp?.isPending ||
          orchGrp?.hasPendingDescendant ||
          entry.thread?.hasPendingApprovals ||
          entry.thread?.hasPendingUserInput,
        );
        if (entryPending) {
          pendingEntries.push({ ...entry, isPending: true });
        } else {
          nonPendingEntries.push(entry);
        }
      }
      if (pendingEntries.length > 0) {
        customGroupThreads.set(groupId, [...pendingEntries, ...nonPendingEntries]);
      }
    }
  }
  const orchestratorGroups = applySectionSortMode(
    orchestratorEntries.map((entry) => orchestratorGroupsByKey.get(entry.key)),
    "orchestrators",
    {
      sectionSortModes,
      pinnedThreads,
      threadOrder,
      pendingKeys: placedPendingKeys,
      hideOrchestratorSuffix: shouldHideOrchestratorSuffix("orchestrators", hideOrchestratorSuffix),
      getKey: (g) => g.key,
      getThread: (g) => g.thread,
    },
  );

  const claimedKeys = new Set([
    ...(inboxKey ? [inboxKey] : []),
    ...placedPendingKeys,
    ...customAssignedKeys,
    ...orchestratorKeySet,
    ...nestedChildKeys,
  ]);

  const remainingActive = applySectionSortMode(
    sortThreadsOrchestratorFirst(
      placedActivePool
        .filter((entry) => !claimedKeys.has(entry.key))
        .map((entry) => entry.thread),
    ),
    "everything",
    {
      sectionSortModes,
      pinnedThreads,
      threadOrder,
      pendingKeys: placedPendingKeys,
      hideOrchestratorSuffix: shouldHideOrchestratorSuffix("everything", hideOrchestratorSuffix),
      getKey,
    },
  );
  const remainingWorking = applySectionSortMode(
    sortThreadsOrchestratorFirst(
      placedWorkingList
        .filter((entry) => !claimedKeys.has(entry.key))
        .map((entry) => entry.thread),
    ),
    "working",
    {
      sectionSortModes,
      pinnedThreads,
      threadOrder,
      pendingKeys: placedPendingKeys,
      hideOrchestratorSuffix: shouldHideOrchestratorSuffix("working", hideOrchestratorSuffix),
      getKey,
    },
  );

  const renderedThreadKeys = collectRenderedThreadKeys({
    inboxKey,
    pendingKeys: placedPendingKeys,
    customGroupThreads,
    orchestratorGroupsByKey,
    active: remainingActive,
    working: remainingWorking,
    snoozed: remainingSnoozed,
    settled: remainingSettled,
    getKey,
  });

  const freshResult = {
    inboxThread,
    inboxKey,
    pendingKeys: placedPendingKeys,
    renderedThreadKeys,
    pinned: pinnedOut,
    customGroupThreads,
    orchestratorGroups,
    orchestratorGroupsByKey,
    orchestrators: orchByKey,
    active: remainingActive,
    working: remainingWorking,
    snoozed: remainingSnoozed,
    settled: remainingSettled,
    claimedKeys,
  };

  const freshSnapshot = capturePartitionSnapshot(freshResult, getKey);
  let outputResult = freshResult;
  if (hoverFrozen && frozenPartitionSnapshot && frozenPartitionSnapshot.version === hoverUserActionVersion) {
    if (freshSnapshot.signature !== frozenPartitionSnapshot.signature) {
      hoverDeferredDirty = true;
    }
    const liveByKey = new Map();
    for (const list of [allList, settledList, snoozedList, workingList, activePool]) {
      if (!Array.isArray(list)) continue;
      for (const thread of list) {
        if (!thread) continue;
        liveByKey.set(getKey(thread), thread);
      }
    }
    outputResult = reconstructFrozenPartition(
      frozenPartitionSnapshot,
      freshResult,
      liveByKey,
      placedPendingKeys,
      orchestratorExpanded,
      subagentsExpanded,
      routeKey,
      getKey,
      rawPendingSet,
      draftKeySet,
      sectionInputLevels,
    );
  } else {
    lastPartitionSnapshot = freshSnapshot;
    if (hoverFrozen) {
      frozenPartitionSnapshot = freshSnapshot;
    }
  }

  // Refresh thread -> section index for right-click context menu lookup.
  lastThreadSectionByKey.clear();
  for (const key of outputResult.pendingKeys ?? placedPendingKeys) {
    if (key !== outputResult.inboxKey) lastThreadSectionByKey.set(key, "pending");
  }
  for (const [groupId, entries] of outputResult.customGroupThreads.entries()) {
    const secId = customSectionId(groupId);
    for (const entry of entries) lastThreadSectionByKey.set(entry.key, secId);
  }
  for (const group of outputResult.orchestratorGroups) lastThreadSectionByKey.set(group.key, "orchestrators");
  for (const thread of outputResult.active) lastThreadSectionByKey.set(getKey(thread), "everything");
  for (const thread of outputResult.working) lastThreadSectionByKey.set(getKey(thread), "working");
  for (const thread of outputResult.snoozed) lastThreadSectionByKey.set(getKey(thread), "snoozed");
  for (const thread of outputResult.settled) lastThreadSectionByKey.set(getKey(thread), "settled");
  const recordNestedChildKeys = (children) => {
    if (!Array.isArray(children)) return;
    for (const child of children) {
      if (child?.key && !lastThreadSectionByKey.has(child.key)) {
        lastThreadSectionByKey.set(child.key, null);
      }
      if (Array.isArray(child?.children)) recordNestedChildKeys(child.children);
      if (Array.isArray(child?.visibleChildren)) recordNestedChildKeys(child.visibleChildren);
    }
  };
  for (const group of outputResult.orchestratorGroupsByKey.values()) {
    recordNestedChildKeys(group.children);
    recordNestedChildKeys(group.visibleChildren);
  }

  return outputResult;
}

// Drag-and-drop state for sections and threads.
// Keep in-memory drag state alongside DataTransfer MIME types so Electron/Chromium
// dragover works reliably even when getData() is restricted during dragover.
let draggedSection = null;
let draggedThread = null; // { key: string, keys: string[], sectionId: string | null }

function clearDropMarks() {
  if (typeof document === "undefined") return;
  for (const node of document.querySelectorAll("[data-t3-section-drop]")) {
    node.removeAttribute("data-t3-section-drop");
  }
  for (const node of document.querySelectorAll("[data-t3-thread-drop]")) {
    node.removeAttribute("data-t3-thread-drop");
    node.removeAttribute("data-t3-thread-drop-count");
  }
}

function dropsAfter(event) {
  const bounds = event.currentTarget?.getBoundingClientRect?.();
  if (!bounds) return false;
  return event.clientY > bounds.top + bounds.height / 2;
}

function hasDragType(event, type) {
  const types = event?.dataTransfer?.types;
  if (!types) return false;
  return typeof types.includes === "function" ? types.includes(type) : Array.from(types).includes(type);
}

function isSectionDrag(event) {
  if (draggedThread || hasDragType(event, threadDragType) || hasDragType(event, bulkThreadDragType)) return false;
  return Boolean(draggedSection) && hasDragType(event, sectionDragType);
}

function isThreadDrag(event) {
  if (draggedSection || hasDragType(event, sectionDragType)) return false;
  return Boolean(draggedThread) || hasDragType(event, threadDragType) || hasDragType(event, bulkThreadDragType);
}

function getDraggedThreadKey(event) {
  return event?.dataTransfer?.getData?.(threadDragType) || draggedThread?.key || null;
}

function getDraggedThreadKeys(event) {
  if (Array.isArray(draggedThread?.keys) && draggedThread.keys.length > 0) {
    return draggedThread.keys;
  }
  const rawBulk = event?.dataTransfer?.getData?.(bulkThreadDragType);
  if (rawBulk) {
    try {
      const parsed = JSON.parse(rawBulk);
      const valid = normaliseThreadKeyList(parsed);
      if (valid.length > 0) return valid;
    } catch {
      // Fall back to single thread key.
    }
  }
  const single = getDraggedThreadKey(event);
  return single ? [single] : [];
}

function getDraggedThreadSection() {
  return draggedThread?.sectionId ?? null;
}

function startThreadDrag(event, threadKey, sectionId = null) {
  const secId = normaliseCompactSectionId(sectionId);
  const selected = isMultiSelectMode() && isThreadSelected(threadKey)
    ? normaliseThreadKeyList(getSelectedThreadKeys())
    : [];
  const keys = selected.length > 1 ? selected : [threadKey];
  draggedThread = { key: threadKey, keys, sectionId: secId };
  draggedSection = null;
  event?.dataTransfer?.setData?.(threadDragType, threadKey);
  if (keys.length > 1) {
    event?.dataTransfer?.setData?.(bulkThreadDragType, JSON.stringify(keys));
    if (typeof document !== "undefined" && typeof event?.dataTransfer?.setDragImage === "function") {
      try {
        const badge = document.createElement("div");
        badge.className = "t3-multi-drag-badge";
        badge.textContent = `${keys.length} threads`;
        badge.style.position = "fixed";
        badge.style.top = "-9999px";
        badge.style.left = "-9999px";
        document.body?.appendChild?.(badge);
        event.dataTransfer.setDragImage(badge, 12, 12);
        const cleanup = () => badge.remove?.();
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(cleanup);
        else setTimeout(cleanup, 0);
      } catch {
        // Drag preview is best-effort only.
      }
    }
  }
  if (event?.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function endThreadDrag() {
  draggedThread = null;
  clearDropMarks();
}

function performThreadDropIntoSection(threadKey, targetSectionId, sourceSectionId = null) {
  const targetSec = normaliseCompactSectionId(targetSectionId);
  const sourceSec = normaliseCompactSectionId(sourceSectionId);
  if (!threadKey || !targetSec) return false;
  const targetCustomId = parseCustomGroupId(targetSec);
  if (targetCustomId) {
    if (sourceSec && sourceSec !== targetSec && isThreadPinnedInGroup(sourceSec, threadKey)) {
      unpinThreadInGroup(sourceSec, threadKey);
    }
    assignThreadToCustomGroup(threadKey, targetCustomId);
    return true;
  }
  if (targetSec === "pending") return false;
  if (sourceSec && sourceSec !== targetSec && isThreadPinnedInGroup(sourceSec, threadKey)) {
    unpinThreadInGroup(sourceSec, threadKey);
  }
  unassignThreadFromCustomGroup(threadKey);
  if (sourceSec !== targetSec) {
    notifySidebarUserAction();
    invokeNativeThreadDrop(threadKey, targetSec, sourceSec);
  }
  return true;
}

export function performBulkThreadDropIntoSection(threadKeys, targetSectionId, sourceSectionId = null) {
  const keys = normaliseThreadKeyList(threadKeys);
  const targetSec = normaliseCompactSectionId(targetSectionId);
  if (keys.length === 0 || !targetSec || targetSec === "pending") return false;
  if (keys.length === 1) {
    return performThreadDropIntoSection(keys[0], targetSec, sourceSectionId);
  }
  const targetCustomId = parseCustomGroupId(targetSec);
  if (targetCustomId) {
    assignThreadsToCustomGroup(keys, targetCustomId);
    return true;
  }
  const sourceByKey = new Map(
    keys.map((key) => [key, normaliseCompactSectionId(getSectionForThread(key) ?? sourceSectionId)]),
  );
  const pinnedToClear = keys.filter((key) => {
    const src = sourceByKey.get(key);
    return Boolean(src && src !== targetSec && isThreadPinnedInGroup(src, key));
  });
  if (pinnedToClear.length > 0) {
    unpinThreadsInGroups(pinnedToClear);
  }
  unassignThreadsFromCustomGroup(keys);
  notifySidebarUserAction();
  for (const key of keys) {
    const src = sourceByKey.get(key);
    if (src !== targetSec) {
      invokeNativeThreadDrop(key, targetSec, src);
    }
  }
  return true;
}

// Wrap a section header so that it can be dragged above or below another header.
function scrollParent(node) {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

// A stuck header is away from the place that it has in the list flow.
// A click on it scrolls the list to its section instead of toggling it.
export function revealStuckHeader(event) {
  if (event.target?.closest?.(".t3-section-actions, .t3-custom-group-input")) return;
  const header = event.currentTarget?.closest?.("li");
  if (!header?.classList?.contains?.("t3-section-sticky")) return;
  const scroller = scrollParent(header);
  if (!scroller || (scroller.scrollTop ?? 0) <= 1) return;
  const previous = header.previousElementSibling;
  const headerStyle = getComputedStyle(header);
  const parentStyle = header.parentElement ? getComputedStyle(header.parentElement) : null;
  const headerMarginTop = parseFloat(headerStyle?.marginTop) || 0;
  const parentRowGap = parseFloat(parentStyle?.rowGap) || 0;
  const flowTop = previous
    ? previous.getBoundingClientRect().bottom + Math.max(headerMarginTop, parentRowGap)
    : (header.parentElement?.getBoundingClientRect?.().top ?? 0) + headerMarginTop;
  const offset = flowTop - header.getBoundingClientRect().top;
  // Only intercept when genuinely stuck above its flow position (scrolled past it).
  if (offset > -4) return;
  event.preventDefault();
  event.stopPropagation();
  scroller.scrollBy({ top: offset, behavior: "smooth" });
}

export function threadSelectionCheckbox(jsx, threadKey, selected) {
  return jsx("button", {
    type: "button",
    role: "checkbox",
    "aria-checked": selected,
    "aria-label": selected ? "Deselect thread" : "Select thread",
    className: selected
      ? "t3-thread-select-checkbox t3-thread-select-checkbox-checked"
      : "t3-thread-select-checkbox",
    "data-t3-thread-select-checkbox": threadKey,
    "data-t3-thread-selected": selected ? "true" : "false",
    draggable: false,
    onPointerDown: (event) => {
      event.stopPropagation?.();
    },
    onMouseDown: (event) => {
      event.stopPropagation?.();
    },
    onClick: (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      toggleThreadSelected(threadKey);
    },
    children: selected
      ? jsx("svg", {
          className: "t3-thread-select-check-svg",
          viewBox: "0 0 16 16",
          width: 11,
          height: 11,
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 2.25,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": true,
          children: jsx("path", { d: "M3.5 8.5l3 3 6-6.5" }, "check"),
        }, "svg")
      : null,
  }, "select-checkbox");
}

export function multiSelectToolbarRow(jsx, selectedCount, { hasInbox = false, pinnedHeaderCount = 0 } = {}) {
  const count = Number(selectedCount) > 0 ? Number(selectedCount) : 0;
  return jsx("li", {
    className: "list-none t3-multi-select-toolbar",
    "data-t3-multi-select-toolbar": "true",
    "data-thread-selection-safe": true,
    role: "toolbar",
    "aria-label": "Thread multi-select",
    style: {
      "--t3-inbox-offset": hasInbox ? "var(--t3-inbox-height, 2.25rem)" : "0px",
      "--t3-pinned-header-count": pinnedHeaderCount,
    },
    children: [
      jsx("span", {
        className: "t3-multi-select-count",
        "data-t3-multi-select-count": String(count),
        children: `${count} selected`,
      }, "count"),
      jsx("button", {
        type: "button",
        className: "t3-multi-select-clear-btn",
        "data-t3-multi-select-clear": "true",
        title: "Clear selection and exit (Esc)",
        "aria-label": "Clear selection",
        onClick: (event) => {
          event.preventDefault?.();
          event.stopPropagation?.();
          exitMultiSelectMode();
        },
        children: "Clear",
      }, "clear"),
    ],
  }, "t3-multi-select-toolbar");
}

export function threadDragWrap(jsx, threadKey, child, extraProps = {}) {
  const sectionId = extraProps.sectionId ?? null;
  const secId = normaliseCompactSectionId(sectionId);
  const pinnedInGroup = extraProps.pinned ?? (secId ? isThreadPinnedInGroup(secId, threadKey) : false);
  const pendingInGroup = Boolean(extraProps.pendingInGroup);
  const isInbox = sectionId === "inbox" || (typeof threadKey === "string" && threadKey === lastInboxKey);
  const multiSelect = !isInbox && isMultiSelectMode();
  const selected = multiSelect && isThreadSelected(threadKey);
  const body = Array.isArray(child) ? child : [child];
  const trailing = [];
  if (pinnedInGroup) trailing.push(threadPinIndicator(jsx));
  let content;
  if (multiSelect) {
    const checkbox = threadSelectionCheckbox(jsx, threadKey, selected);
    content = [checkbox, ...body, ...trailing];
  } else if (trailing.length > 0) {
    content = [...body, ...trailing];
  } else {
    content = child;
  }
  const className = [
    "t3-thread-drag",
    extraProps.className || "",
    multiSelect ? "t3-thread-selectable" : "",
    selected ? "t3-thread-selected" : "",
  ].filter(Boolean).join(" ");
  return jsx("div", {
    className,
    "data-t3-thread-key": threadKey,
    ...(secId ? { "data-t3-thread-section": secId } : {}),
    ...(pinnedInGroup ? { "data-t3-thread-pinned": "true" } : {}),
    ...(pendingInGroup ? { "data-t3-pending-in-group": "true" } : {}),
    ...(multiSelect ? { "data-t3-multi-select": "true", "data-t3-thread-selected": selected ? "true" : "false" } : {}),
    draggable: true,
    onDragStart: (event) => {
      startThreadDrag(event, threadKey, secId);
    },
    onDragEnd: () => {
      endThreadDrag();
    },
    children: content,
  });
}

function makeThreadDropHandlers(groupId) {
  const targetSectionId = groupId ? customSectionId(groupId) : "everything";
  return {
    onDragOver: (event) => {
      if (!isThreadDrag(event)) return;
      event.preventDefault();
      event.stopPropagation?.();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      if (event.currentTarget?.dataset?.t3ThreadDrop !== "into") {
        clearDropMarks();
        if (event.currentTarget?.dataset) {
          event.currentTarget.dataset.t3ThreadDrop = "into";
          if (draggedThread?.keys?.length > 1) {
            event.currentTarget.dataset.t3ThreadDropCount = String(draggedThread.keys.length);
          }
        }
      }
    },
    onDragLeave: (event) => {
      if (!event.currentTarget?.contains?.(event.relatedTarget)) {
        event.currentTarget?.removeAttribute?.("data-t3-thread-drop");
        event.currentTarget?.removeAttribute?.("data-t3-thread-drop-count");
      }
    },
    onDrop: (event) => {
      if (!isThreadDrag(event)) return;
      const keys = getDraggedThreadKeys(event);
      const sourceSec = getDraggedThreadSection();
      if (keys.length > 0) {
        event.preventDefault();
        event.stopPropagation?.();
        performBulkThreadDropIntoSection(keys, targetSectionId, sourceSec);
      }
      endThreadDrag();
    },
  };
}

function makeRowThreadDropHandlers({ sectionId, rowKey, sectionRowKeys = null }) {
  const targetSec = normaliseCompactSectionId(sectionId);
  if (!targetSec || targetSec === "pending") return {};
  return {
    onDragOver: (event) => {
      if (!isThreadDrag(event)) return;
      if (draggedThread?.key === rowKey || draggedThread?.keys?.includes?.(rowKey)) return;
      const isBulkDrag = (draggedThread?.keys?.length ?? 0) > 1;
      if (!isBulkDrag && draggedThread?.sectionId === targetSec) {
        const srcPinned = isThreadPinnedInGroup(targetSec, draggedThread.key);
        const dstPinned = isThreadPinnedInGroup(targetSec, rowKey);
        if (srcPinned !== dstPinned) return;
      }
      event.preventDefault();
      event.stopPropagation?.();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const side = dropsAfter(event) ? "after" : "before";
      if (event.currentTarget?.dataset?.t3ThreadDrop !== side) {
        clearDropMarks();
        if (event.currentTarget?.dataset) {
          event.currentTarget.dataset.t3ThreadDrop = side;
          if (isBulkDrag) {
            event.currentTarget.dataset.t3ThreadDropCount = String(draggedThread.keys.length);
          }
        }
      }
    },
    onDragLeave: (event) => {
      if (!event.currentTarget?.contains?.(event.relatedTarget)) {
        event.currentTarget?.removeAttribute?.("data-t3-thread-drop");
        event.currentTarget?.removeAttribute?.("data-t3-thread-drop-count");
      }
    },
    onDrop: (event) => {
      if (!isThreadDrag(event)) return;
      const keys = getDraggedThreadKeys(event);
      const sourceSec = getDraggedThreadSection();
      if (keys.length > 1) {
        if (!keys.includes(rowKey)) {
          event.preventDefault();
          event.stopPropagation?.();
          performBulkThreadDropIntoSection(keys, targetSec, sourceSec);
        }
        endThreadDrag();
        return;
      }
      const key = keys[0] ?? null;
      if (key && key !== rowKey) {
        event.preventDefault();
        event.stopPropagation?.();
        const after = dropsAfter(event);
        const targetCustomId = parseCustomGroupId(targetSec);
        if (sourceSec !== targetSec) {
          if (sourceSec && isThreadPinnedInGroup(sourceSec, key)) {
            unpinThreadInGroup(sourceSec, key);
          }
          if (targetCustomId) {
            assignThreadToCustomGroup(key, targetCustomId);
          } else {
            performThreadDropIntoSection(key, targetSec, sourceSec);
          }
        }
        reorderThreadInSection(targetSec, key, rowKey, after, sectionRowKeys);
      }
      endThreadDrag();
    },
  };
}

export function getVisibleCustomGroupEntries(
  entries,
  customGroup,
  {
    routeKey = null,
    orchestratorGroupsByKey = null,
    pendingKeys = null,
    draftKeys = null,
  } = {},
) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  if (customGroup?.expanded !== false) return entries;
  const keepPending = Boolean(customGroup?.keepPendingInGroup);
  return entries.filter((entry) => {
    const key = entry?.key;
    if (!key) return false;
    if (shownInView(key, routeKey)) return true;
    if (draftKeys?.has?.(key)) return true;
    const orchGroup = orchestratorGroupsByKey?.get?.(key);
    if (orchGroup?.hasActiveDescendant || orchGroup?.hasDraftDescendant) return true;
    if (keepPending) {
      if (entry.isPending) return true;
      if (pendingKeys?.has?.(key)) return true;
      if (orchGroup?.isPending || orchGroup?.hasPendingDescendant) return true;
      if (entry.thread?.hasPendingApprovals || entry.thread?.hasPendingUserInput) return true;
    }
    return false;
  });
}

export function customGroupThreadRow(jsx, threadKey, child, groupId, {
  compact = false,
  originalTitle = undefined,
  sectionRowKeys = null,
  isPending = false,
} = {}) {
  const secId = customSectionId(groupId);
  const pinnedInGroup = isThreadPinnedInGroup(secId, threadKey);
  const pendingInGroup = Boolean(isPending);
  return jsx("li", {
    className: [
      "list-none",
      "t3-custom-thread-row",
      compact ? "t3-compact-row" : "",
      pinnedInGroup ? "t3-thread-pinned" : "",
    ].filter(Boolean).join(" "),
    "data-t3-custom-group-id": groupId,
    "data-t3-thread-key": threadKey,
    "data-t3-thread-section": secId,
    "data-t3-compact": compact ? "true" : "false",
    ...(pinnedInGroup ? { "data-t3-thread-pinned": "true" } : {}),
    ...(pendingInGroup ? { "data-t3-pending-in-group": "true" } : {}),
    ...makeRowThreadDropHandlers({ sectionId: secId, rowKey: threadKey, sectionRowKeys }),
    children: threadDragWrap(jsx, threadKey, jsx("div", {
      className: "t3-custom-thread-main",
      title: originalTitle || undefined,
      children: child,
    }, "main"), { sectionId: secId, pinned: pinnedInGroup, pendingInGroup }),
  }, `custom-row:${groupId}:${threadKey}`);
}

export function customGroupEmptyRow(jsx, groupId) {
  return jsx("li", {
    className: "list-none t3-custom-group-empty",
    "data-t3-custom-group-body": groupId,
    ...makeThreadDropHandlers(groupId),
    children: "Drop threads here",
  }, `custom-empty:${groupId}`);
}

// Determine whether a sidebar row should display the native needing-input (?) indicator.
// Regular rows show it when their own key is present in pendingKeys.
// The pinned top Inbox row also rolls up any open pending question or approval across
// live threads so the user can see at a glance when Inbox has rolled-up input.
export function shouldShowNeedsInputIndicator(threadKey, pendingKeys, { inTrialShelf = false } = {}) {
  if (!pendingKeys) return false;
  if (typeof pendingKeys.has === "function") {
    if (threadKey && pendingKeys.has(threadKey)) return true;
    return inTrialShelf === "inbox" && pendingKeys.size > 0;
  }
  if (Array.isArray(pendingKeys)) {
    if (threadKey && pendingKeys.includes(threadKey)) return true;
    return inTrialShelf === "inbox" && pendingKeys.length > 0;
  }
  return false;
}

// Permanent minimal single-line Inbox row pinned at the very top of the sidebar under Search.
// Renders the native compact thread row directly so its status indicator is 100% native,
// with a dedicated grey line-art Inbox tray icon and no Pin/Unpin controls.
export function inboxTopRow(jsx, thread, {
  key,
  row = null,
  hasPending = false,
} = {}) {
  return jsx("li", {
    className: "list-none t3-inbox-row t3-compact-row",
    "data-t3-inbox-row": "true",
    "data-t3-inbox-needs-input": hasPending ? "true" : undefined,
    "data-t3-thread-key": key,
    "data-t3-compact": "true",
    "data-thread-selection-safe": true,
    title: typeof thread?.title === "string" && thread.title.trim() ? thread.title.trim() : "Inbox",
    children: jsx("div", {
      className: "t3-inbox-main",
      children: row,
    }, "main"),
  }, "trial-inbox-row");
}

// Single-line resting card layout for compact rows and orchestrator parent rows:
// project icon + truncated title + compact status icon only (no model badge or extra rows).
export const orchestratorCardLayout = {
  top: [
    { id: "projectIcon", form: null, key: "orch-projectIcon" },
    { id: "title", form: null, key: "orch-title" },
  ],
  middle: [],
  bottom: [],
  hidden: [{ id: "time", form: null, key: "orch-time" }],
  keepLines: [],
};

export const compactCardLayout = orchestratorCardLayout;

// Nested child threads omit the leading project icon since their parent row already displays it.
export const nestedChildCardLayout = {
  top: [
    { id: "title", form: null, key: "nested-title" },
  ],
  middle: [],
  bottom: [],
  hidden: [
    { id: "projectIcon", form: null, key: "nested-projectIcon" },
    { id: "time", form: null, key: "nested-time" },
  ],
  keepLines: [],
};

export function isNestedChildShelf(inTrialShelf) {
  return typeof inTrialShelf === "string" && (
    inTrialShelf.startsWith("orch-child:") ||
    inTrialShelf.startsWith("pending-child:") ||
    inTrialShelf.startsWith("custom-child:")
  );
}

function orchestratorToggleButton(jsx, nodeKey, expanded, count, defaultExpanded = false) {
  const unit = count === 1 ? "child thread" : "child threads";
  const label = expanded ? `Collapse ${count} ${unit}` : `Expand ${count} ${unit}`;
  return jsx("button", {
    type: "button",
    className: "t3-orchestrator-toggle",
    "aria-expanded": expanded,
    "aria-label": label,
    title: label,
    onClick: (event) => {
      event.stopPropagation();
      event.currentTarget?.blur?.();
      toggleOrchestratorGroup(nodeKey, defaultExpanded);
    },
    children: jsx("svg", {
      className: expanded ? "t3-orchestrator-chevron t3-orchestrator-chevron-expanded" : "t3-orchestrator-chevron",
      "data-expanded": expanded ? "true" : "false",
      viewBox: "0 0 16 16",
      width: 12,
      height: 12,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.75,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
      children: jsx("path", { d: "M6 4l4 4-4 4" }, "path"),
    }, "chev"),
  }, "toggle");
}

export function orchestratorParentRow(jsx, orchestratorKey, child, {
  expanded = false,
  childCount = 0,
  originalTitle = undefined,
  customGroupId = null,
  sectionId = null,
  sectionRowKeys = null,
  compact = true,
  isActive = false,
  hasActiveDescendant = false,
  isPending = false,
} = {}) {
  const effectiveSectionId = normaliseCompactSectionId(sectionId ?? (customGroupId ? customSectionId(customGroupId) : "orchestrators"));
  const pinnedInGroup = isThreadPinnedInGroup(effectiveSectionId, orchestratorKey);
  const pendingInGroup = Boolean(isPending && customGroupId);
  const count = Number(childCount) > 0 ? Number(childCount) : 0;
  const hasChildren = count > 0;
  const mainNode = jsx("div", {
    className: "t3-orchestrator-main",
    title: originalTitle || undefined,
    children: child,
  }, "main");
  const toggleBtn = hasChildren
    ? orchestratorToggleButton(jsx, orchestratorKey, expanded, count)
    : null;
  const parts = [toggleBtn, mainNode].filter(Boolean);
  const content = parts.length === 1 ? parts[0] : parts;
  const rowClasses = [
    "list-none",
    "t3-orchestrator-row",
    compact ? "t3-compact-row" : "",
    hasChildren ? "t3-orchestrator-has-children" : "",
    customGroupId ? "t3-custom-thread-row" : "",
    pinnedInGroup ? "t3-thread-pinned" : "",
    isActive ? "t3-active-row" : "",
    hasActiveDescendant ? "t3-active-ancestor" : "",
  ].filter(Boolean).join(" ");
  return jsx("li", {
    className: rowClasses,
    "data-t3-orchestrator-key": orchestratorKey,
    "data-t3-thread-key": orchestratorKey,
    "data-t3-thread-section": effectiveSectionId,
    "data-t3-orchestrator-expanded": expanded ? "true" : "false",
    "data-t3-has-children": hasChildren ? "true" : "false",
    "data-t3-compact": compact ? "true" : "false",
    ...(isActive ? { "data-t3-active": "true" } : {}),
    ...(hasActiveDescendant ? { "data-t3-active-ancestor": "true" } : {}),
    ...(pinnedInGroup ? { "data-t3-thread-pinned": "true" } : {}),
    ...(pendingInGroup ? { "data-t3-pending-in-group": "true" } : {}),
    ...(customGroupId ? { "data-t3-custom-group-id": customGroupId } : {}),
    ...makeRowThreadDropHandlers({ sectionId: effectiveSectionId, rowKey: orchestratorKey, sectionRowKeys }),
    children: threadDragWrap(jsx, orchestratorKey, content, { sectionId: effectiveSectionId, pinned: pinnedInGroup, pendingInGroup }),
  }, customGroupId ? `orch-parent:${customGroupId}:${orchestratorKey}` : `orch-parent:${orchestratorKey}`);
}

export function orchestratorChildrenGroup(jsx, orchestratorKey, children) {
  if (!Array.isArray(children) || children.length === 0) return null;
  return jsx("li", {
    className: "list-none t3-orchestrator-branch",
    "data-t3-orchestrator-branch": orchestratorKey,
    children: jsx("ul", {
      className: "t3-orchestrator-tree",
      role: "group",
      children,
    }),
  }, `orch-branch:${orchestratorKey}`);
}

export function orchestratorChildRow(jsx, orchestratorKey, childKey, child, {
  isSubagent = false,
  compact = false,
  originalTitle = undefined,
  isActive = false,
  hasActiveDescendant = false,
  isPending = false,
  hasPendingDescendant = false,
  expanded = false,
  childCount = 0,
} = {}) {
  const count = Number(childCount) > 0 ? Number(childCount) : 0;
  const hasChildren = count > 0;
  const content = hasChildren
    ? [
        orchestratorToggleButton(jsx, childKey, expanded, count, true),
        jsx("div", {
          className: "t3-orchestrator-main",
          title: originalTitle || undefined,
          children: child,
        }, "main"),
      ]
    : child;
  const rowClasses = [
    "list-none",
    "t3-orchestrator-child",
    isSubagent ? "t3-orchestrator-subagent" : "",
    compact ? "t3-compact-row" : "",
    hasChildren ? "t3-orchestrator-has-children" : "",
    isActive ? "t3-active-row" : "",
    hasActiveDescendant ? "t3-active-ancestor" : "",
    isPending ? "t3-pending-row" : "",
    hasPendingDescendant ? "t3-pending-ancestor" : "",
  ].filter(Boolean).join(" ");
  return jsx("li", {
    className: rowClasses,
    "data-t3-orchestrator-parent": orchestratorKey,
    "data-t3-compact": compact ? "true" : "false",
    title: originalTitle || undefined,
    ...(hasChildren ? {
      "data-t3-orchestrator-key": childKey,
      "data-t3-orchestrator-expanded": expanded ? "true" : "false",
      "data-t3-has-children": "true",
    } : {}),
    ...(isSubagent ? { "data-t3-subagent": "true" } : {}),
    ...(isActive ? { "data-t3-active": "true", "data-active": "true" } : {}),
    ...(hasActiveDescendant ? { "data-t3-active-ancestor": "true" } : {}),
    ...(isPending ? { "data-t3-pending": "true" } : {}),
    ...(hasPendingDescendant ? { "data-t3-pending-ancestor": "true" } : {}),
    children: threadDragWrap(jsx, childKey, content),
  }, `orch-child:${orchestratorKey}:${childKey}`);
}

export function subagentToggleRow(jsx, parentKey, expanded) {
  const label = expanded ? "Show less" : "Show more";
  return jsx("li", {
    className: "list-none t3-subagent-toggle-row",
    "data-t3-subagent-toggle": parentKey,
    "data-t3-subagent-expanded": expanded ? "true" : "false",
    children: jsx("button", {
      type: "button",
      className: "t3-subagent-toggle-btn",
      "aria-expanded": expanded,
      onClick: (event) => {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.currentTarget?.blur?.();
        toggleSubagentsExpanded(parentKey);
      },
      children: label,
    }, "btn"),
  }, `subagent-toggle:${parentKey}`);
}

function isNodeDirectlyPending(node, pendingKeys = null) {
  if (!node) return false;
  return Boolean(
    node.isPending ||
    pendingKeys?.has?.(node.key) ||
    node.thread?.hasPendingApprovals ||
    node.thread?.hasPendingUserInput ||
    Number(node.thread?.pendingRequestCount) > 0 ||
    Boolean(node.thread?.hasPending)
  );
}

/**
 * Return true when `node` has at least one visible child (or visible descendant)
 * that already renders a pending indicator, so `node` should suppress its
 * inherited `pendingSubagentRequest` shield without ever hiding a pending alert
 * whose sub-item is collapsed or behind "Show more".
 */
export function shouldSuppressSubagentPending(node, pendingKeys = null) {
  if (!node || !Array.isArray(node.visibleChildren) || node.visibleChildren.length === 0) {
    return false;
  }
  for (const child of node.visibleChildren) {
    if (
      isNodeDirectlyPending(child, pendingKeys) ||
      Boolean(child.thread?.pendingSubagentRequest) ||
      shouldSuppressSubagentPending(child, pendingKeys)
    ) {
      return true;
    }
  }
  return false;
}

export function renderOrchestratorTree(jsx, parentKey, node, renderThreadRow, {
  compact = false,
  pendingKeys = null,
} = {}) {
  if (!node) return null;
  const visible = Array.isArray(node.visibleChildren) ? node.visibleChildren : [];
  const hasToggle = Boolean(node.hasSubagentToggle);
  if (visible.length === 0 && !hasToggle) return null;
  const items = [];
  for (const child of visible) {
    const childCount = Array.isArray(child.children) ? child.children.length : 0;
    const isPending = isNodeDirectlyPending(child, pendingKeys);
    const hasPendingDescendant = Boolean(child.hasPendingDescendant);
    items.push(
      orchestratorChildRow(
        jsx,
        parentKey,
        child.key,
        renderThreadRow(child, parentKey),
        {
          isSubagent: Boolean(child.isSubagent),
          compact,
          originalTitle: child.thread?.title,
          isActive: Boolean(child.isActive),
          hasActiveDescendant: Boolean(child.hasActiveDescendant),
          isPending,
          hasPendingDescendant,
          expanded: Boolean(child.expanded),
          childCount,
        },
      ),
    );
    const nested = renderOrchestratorTree(jsx, child.key, child, renderThreadRow, { compact, pendingKeys });
    if (nested) items.push(nested);
  }
  if (hasToggle) {
    items.push(subagentToggleRow(jsx, parentKey, Boolean(node.subagentsExpanded)));
  }
  return orchestratorChildrenGroup(jsx, parentKey, items);
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function createFooterNewGroupButton(doc, onClick) {
  const li = doc.createElement("li");
  li.className = "list-none shrink-0 t3-footer-new-group-item";
  li.setAttribute("data-t3-footer-new-group", "true");

  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = "t3-footer-new-group-btn";
  btn.title = "New group";
  btn.setAttribute("aria-label", "New group");
  btn.setAttribute("data-t3-add-custom-group", "true");

  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const folder = doc.createElementNS(SVG_NS, "path");
  folder.setAttribute("d", "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z");
  const vLine = doc.createElementNS(SVG_NS, "path");
  vLine.setAttribute("d", "M12 10v6");
  const hLine = doc.createElementNS(SVG_NS, "path");
  hLine.setAttribute("d", "M9 13h6");
  svg.appendChild(folder);
  svg.appendChild(vLine);
  svg.appendChild(hLine);

  btn.appendChild(svg);
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    btn.blur();
    onClick();
  });

  li.appendChild(btn);
  return li;
}

export function createFooterSectionVisibilityButton(doc, onClick, activeCount = 0) {
  const li = doc.createElement("li");
  li.className = "list-none shrink-0 t3-footer-visibility-item";
  li.setAttribute("data-t3-footer-section-visibility", "true");

  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = activeCount > 0
    ? "t3-footer-new-group-btn t3-footer-visibility-btn t3-footer-visibility-active"
    : "t3-footer-new-group-btn t3-footer-visibility-btn";
  btn.title = activeCount > 0
    ? `Built-in section visibility (${activeCount} hide when empty)`
    : "Built-in section visibility";
  btn.setAttribute("aria-label", "Built-in section visibility");
  btn.setAttribute("aria-haspopup", "menu");
  btn.setAttribute("data-t3-section-visibility-btn", "true");
  btn.setAttribute("data-t3-hidden-rule-count", String(activeCount));

  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const p1 = doc.createElementNS(SVG_NS, "path");
  p1.setAttribute("d", "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0");
  const c1 = doc.createElementNS(SVG_NS, "circle");
  c1.setAttribute("cx", "12");
  c1.setAttribute("cy", "12");
  c1.setAttribute("r", "3");
  svg.appendChild(p1);
  svg.appendChild(c1);

  btn.appendChild(svg);
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    const rect = btn.getBoundingClientRect?.() ?? null;
    btn.blur();
    onClick(rect);
  });

  li.appendChild(btn);
  return li;
}

export function sectionVisibilityMenuItems(jsx, hideMap = state.hideWhenEmpty) {
  return [
    jsx("div", {
      className: "t3-section-menu-group-label",
      role: "presentation",
      children: "Hide built-in sections when empty",
    }, "visibility-label"),
    ...BUILTIN_SECTION_IDS.map((secId) => {
      const hideEmpty = shouldHideSectionWhenEmpty(secId, hideMap);
      const label = BUILTIN_SECTION_LABELS[secId] ?? secId;
      return jsx("button", {
        type: "button",
        role: "menuitemcheckbox",
        "aria-checked": hideEmpty,
        className: hideEmpty ? "t3-section-menu-item t3-section-menu-item-active" : "t3-section-menu-item",
        "data-t3-menu-action": `hide-when-empty-${secId}`,
        "data-t3-visibility-section": secId,
        onClick: (event) => {
          event.stopPropagation();
          toggleHideSectionWhenEmpty(secId);
        },
        children: [
          jsx("span", { className: "t3-section-menu-item-label", children: label }, "label"),
          jsx("span", {
            className: hideEmpty ? "t3-section-menu-check t3-section-menu-check-on" : "t3-section-menu-check",
            "aria-hidden": true,
            children: hideEmpty ? "✓" : "",
          }, "check"),
        ],
      }, `hide-when-empty-${secId}`);
    }),
  ];
}

function sectionSortMenuItems(jsx, id) {
  const sortMode = getSectionSortMode(id);
  const sortOptions = [
    { mode: "status", label: "Status" },
    { mode: "alphabetical", label: "Alphabetical" },
    { mode: "custom", label: "Custom" },
  ];
  return [
    jsx("div", {
      className: "t3-section-menu-group-label",
      role: "presentation",
      children: "Sort by",
    }, "sort-label"),
    ...sortOptions.map(({ mode, label }) => {
      const active = sortMode === mode;
      return jsx("button", {
        type: "button",
        role: "menuitemradio",
        "aria-checked": active,
        className: active ? "t3-section-menu-item t3-section-menu-item-active" : "t3-section-menu-item",
        "data-t3-menu-action": `sort-${mode}`,
        "data-t3-sort-mode": mode,
        onClick: (event) => {
          event.stopPropagation();
          setSectionSortMode(id, mode);
          closeSectionMenu();
        },
        children: [
          jsx("span", { className: "t3-section-menu-item-label", children: label }, "label"),
          jsx("span", {
            className: active ? "t3-section-menu-check t3-section-menu-check-on" : "t3-section-menu-check",
            "aria-hidden": true,
            children: active ? "✓" : "",
          }, "check"),
        ],
      }, `sort-${mode}`);
    }),
  ];
}

export function sectionMenuItems(jsx, id) {
  const pinned = isGroupPinned(id);
  const compact = isSectionCompact(id);
  const hideSuffix = shouldHideOrchestratorSuffix(id);
  const customId = parseCustomGroupId(id);
  const isBuiltIn = !customId && isBuiltInSectionId(id);
  const items = [
    jsx("button", {
      type: "button",
      role: "menuitem",
      className: "t3-section-menu-item",
      "data-t3-menu-action": "pin",
      onClick: (event) => {
        event.stopPropagation();
        toggleGroupPin(id);
        closeSectionMenu();
      },
      children: [
        jsx("span", { className: "t3-section-menu-item-label", children: pinned ? "Unpin" : "Pin to top" }, "label"),
      ],
    }, "pin"),
    jsx("button", {
      type: "button",
      role: "menuitemcheckbox",
      "aria-checked": compact,
      className: "t3-section-menu-item",
      "data-t3-menu-action": "compact",
      onClick: (event) => {
        event.stopPropagation();
        toggleSectionCompact(id);
        closeSectionMenu();
      },
      children: [
        jsx("span", { className: "t3-section-menu-item-label", children: "Compact mode" }, "label"),
        jsx("span", {
          className: compact ? "t3-section-menu-check t3-section-menu-check-on" : "t3-section-menu-check",
          "aria-hidden": true,
          children: compact ? "✓" : "",
        }, "check"),
      ],
    }, "compact"),
    jsx("button", {
      type: "button",
      role: "menuitemcheckbox",
      "aria-checked": hideSuffix,
      className: "t3-section-menu-item",
      "data-t3-menu-action": "hide-orchestrator-suffix",
      onClick: (event) => {
        event.stopPropagation();
        toggleHideOrchestratorSuffix(id);
        closeSectionMenu();
      },
      children: [
        jsx("span", { className: "t3-section-menu-item-label", children: "Hide 'Orchestrator' suffix" }, "label"),
        jsx("span", {
          className: hideSuffix ? "t3-section-menu-check t3-section-menu-check-on" : "t3-section-menu-check",
          "aria-hidden": true,
          children: hideSuffix ? "✓" : "",
        }, "check"),
      ],
    }, "hide-orchestrator-suffix"),
    (() => {
      const inputLevel = getSectionInputLevel(id);
      const topLevelOnly = inputLevel === "top-level";
      return jsx("button", {
        type: "button",
        role: "menuitemcheckbox",
        "aria-checked": topLevelOnly,
        className: "t3-section-menu-item",
        "data-t3-menu-action": "input-display-level",
        "data-t3-input-level": inputLevel,
        title: topLevelOnly
          ? "Needs input shows top-level thread only. Click to show specific subthreads."
          : "Needs input shows specific subthreads. Click to show top-level thread only.",
        onClick: (event) => {
          event.stopPropagation();
          toggleSectionInputLevel(id);
          closeSectionMenu();
        },
        children: [
          jsx("span", { className: "t3-section-menu-item-label", children: "Needs input: Top-level only" }, "label"),
          jsx("span", {
            className: topLevelOnly ? "t3-section-menu-check t3-section-menu-check-on" : "t3-section-menu-check",
            "aria-hidden": true,
            children: topLevelOnly ? "✓" : "",
          }, "check"),
        ],
      }, "input-display-level");
    })(),
  ];
  if (isBuiltIn) {
    const hideEmpty = shouldHideSectionWhenEmpty(id);
    items.push(
      jsx("button", {
        type: "button",
        role: "menuitemcheckbox",
        "aria-checked": hideEmpty,
        className: "t3-section-menu-item",
        "data-t3-menu-action": "hide-when-empty",
        onClick: (event) => {
          event.stopPropagation();
          toggleHideSectionWhenEmpty(id);
          closeSectionMenu();
        },
        children: [
          jsx("span", { className: "t3-section-menu-item-label", children: "Hide when empty" }, "label"),
          jsx("span", {
            className: hideEmpty ? "t3-section-menu-check t3-section-menu-check-on" : "t3-section-menu-check",
            "aria-hidden": true,
            children: hideEmpty ? "✓" : "",
          }, "check"),
        ],
      }, "hide-when-empty"),
    );
  }
  if (customId) {
    const keepPending = shouldKeepPendingInGroup(customId);
    items.push(
      jsx("button", {
        type: "button",
        role: "menuitemcheckbox",
        "aria-checked": keepPending,
        className: "t3-section-menu-item",
        "data-t3-menu-action": "keep-pending-in-group",
        onClick: (event) => {
          event.stopPropagation();
          toggleKeepPendingInGroup(customId);
          closeSectionMenu();
        },
        children: [
          jsx("span", { className: "t3-section-menu-item-label", children: "Keep pending in group" }, "label"),
          jsx("span", {
            className: keepPending ? "t3-section-menu-check t3-section-menu-check-on" : "t3-section-menu-check",
            "aria-hidden": true,
            children: keepPending ? "✓" : "",
          }, "check"),
        ],
      }, "keep-pending-in-group"),
      jsx("div", { className: "t3-section-menu-sep", role: "separator" }, "sep"),
      jsx("button", {
        type: "button",
        role: "menuitem",
        className: "t3-section-menu-item",
        "data-t3-menu-action": "change-icon",
        onClick: (event) => {
          event.stopPropagation();
          openIconPickerForCustomGroup(customId);
        },
        children: [
          jsx("span", { className: "t3-section-menu-item-label", children: "Change icon" }, "label"),
        ],
      }, "change-icon"),
      jsx("button", {
        type: "button",
        role: "menuitem",
        className: "t3-section-menu-item",
        "data-t3-menu-action": "rename",
        onClick: (event) => {
          event.stopPropagation();
          openRenameCustomGroup(customId);
        },
        children: [
          jsx("span", { className: "t3-section-menu-item-label", children: "Rename" }, "label"),
        ],
      }, "rename"),
      jsx("button", {
        type: "button",
        role: "menuitem",
        className: "t3-section-menu-item t3-section-menu-item-danger",
        "data-t3-menu-action": "delete",
        onClick: (event) => {
          event.stopPropagation();
          deleteCustomGroup(customId);
          closeSectionMenu();
        },
        children: [
          jsx("span", { className: "t3-section-menu-item-label", children: "Delete" }, "label"),
        ],
      }, "delete"),
    );
  }
  return items;
}

export function sectionMenuPopoverStyle(rect, viewport = null, kind = "options") {
  const vw = viewport?.width ?? (typeof window !== "undefined" ? window.innerWidth : 1280);
  const vh = viewport?.height ?? (typeof window !== "undefined" ? window.innerHeight : 800);
  const menuWidth = kind === "sort" ? 168 : kind === "visibility" ? 228 : 228;
  const menuHeight = kind === "sort" ? 124 : kind === "visibility" ? 216 : 296;
  const pad = 8;
  const rawLeft = (rect?.right ?? menuWidth) - menuWidth;
  const left = Math.max(pad, Math.min(rawLeft, vw - menuWidth - pad));
  const belowTop = (rect?.bottom ?? 0) + 4;
  const top = belowTop + menuHeight > vh - pad
    ? Math.max(pad, (rect?.top ?? 0) - menuHeight - 4)
    : Math.max(pad, belowTop);
  return { top: `${Math.round(top)}px`, left: `${Math.round(left)}px` };
}

function renderIconPickerGrid(jsx, selectedIcon, onSelect, {
  query = "",
  onQueryChange = null,
  category = "popular",
  onCategoryChange = null,
  limit = 96,
  onShowMore = null,
} = {}) {
  const results = searchGroupIcons(query, category, limit + 1);
  const hasMore = results.length > limit;
  const visibleIcons = hasMore ? results.slice(0, limit) : results;
  const trimmedQuery = typeof query === "string" ? query.trim() : "";

  return jsx("div", {
    className: "t3-icon-picker-wrap",
    children: [
      typeof onQueryChange === "function"
        ? jsx("input", {
            type: "search",
            className: "t3-icon-picker-search",
            "data-t3-icon-search": "true",
            placeholder: `Search ${CUSTOM_GROUP_ICONS.length.toLocaleString()} icons (minecraft, game, server, video…)`,
            value: query,
            onChange: (event) => onQueryChange(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter") event.preventDefault();
            },
          }, "search")
        : null,
      typeof onCategoryChange === "function" && !trimmedQuery
        ? jsx("div", {
            className: "t3-icon-picker-categories",
            role: "tablist",
            "aria-label": "Icon categories",
            children: GROUP_ICON_CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return jsx("button", {
                type: "button",
                role: "tab",
                "aria-selected": active,
                "data-t3-icon-category": cat.id,
                className: active
                  ? "t3-icon-picker-cat-btn t3-icon-picker-cat-btn-active"
                  : "t3-icon-picker-cat-btn",
                onClick: (event) => {
                  event?.stopPropagation?.();
                  onCategoryChange(cat.id);
                },
                children: cat.label,
              }, cat.id);
            }),
          }, "categories")
        : null,
      visibleIcons.length > 0
        ? jsx("div", {
            className: "t3-icon-picker-grid",
            role: "radiogroup",
            "aria-label": "Group icon",
            children: visibleIcons.map((item) => {
              const selected = selectedIcon === item.id;
              return jsx("button", {
                type: "button",
                className: selected ? "t3-icon-picker-btn t3-icon-picker-btn-selected" : "t3-icon-picker-btn",
                "data-t3-icon-option": item.id,
                "aria-pressed": selected,
                "aria-label": item.label,
                title: item.label,
                onClick: (event) => {
                  event?.stopPropagation?.();
                  onSelect(item.id);
                },
                children: renderLineArtIcon(jsx, item.id, { size: 15, className: "t3-icon-picker-svg" }),
              }, item.id);
            }),
          }, "icon-picker-grid")
        : jsx("div", {
            className: "t3-icon-picker-empty",
            children: `No icons match "${trimmedQuery}"`,
          }, "empty"),
      hasMore && typeof onShowMore === "function"
        ? jsx("button", {
            type: "button",
            className: "t3-icon-picker-more",
            "data-t3-icon-more": "true",
            onClick: (event) => {
              event?.stopPropagation?.();
              onShowMore();
            },
            children: "Show more icons…",
          }, "show-more")
        : null,
    ],
  }, "icon-picker-wrap");
}

export function CustomGroupCreator({ React, jsx, createPortal = null }) {
  const sidebarState = typeof React.useSyncExternalStore === "function"
    ? useSidebarSections(React)
    : getSidebarState();
  const [creating, setCreating] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const [compact, setCompact] = React.useState(false);
  const [selectedIcon, setSelectedIcon] = React.useState(DEFAULT_CUSTOM_GROUP_ICON);
  const [iconQuery, setIconQuery] = React.useState("");
  const [iconCategory, setIconCategory] = React.useState("popular");
  const [iconLimit, setIconLimit] = React.useState(96);
  const [renameDraft, setRenameDraft] = React.useState("");
  const anchorRef = React.useRef(null);
  const renameInputRef = React.useRef(null);
  const menuRef = React.useRef(null);

  const openMenu = sidebarState.openMenu;
  const renamingGroup = sidebarState.renamingGroupId
    ? sidebarState.customGroups.groups.find((g) => g.id === sidebarState.renamingGroupId) ?? null
    : null;
  const iconPickerGroup = sidebarState.iconPickerGroupId
    ? sidebarState.customGroups.groups.find((g) => g.id === sidebarState.iconPickerGroupId) ?? null
    : null;

  const hiddenRuleCount = getHiddenWhenEmptyBuiltInSections(sidebarState.hideWhenEmpty).length;

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    let mountedEl = null;
    let mountedVisibilityEl = null;
    let menuObserver = null;
    let bodyObserver = null;

    const findFooterMenu = () => {
      const scope = anchorRef.current?.closest?.('[data-slot="sidebar"], [data-app-sidebar], aside') ?? document;
      return scope.querySelector('[data-slot="sidebar-footer"] [data-sidebar="menu"], [data-sidebar="footer"] [data-sidebar="menu"]');
    };

    const ensureAnchoredAtEnd = (menu) => {
      if (!menu) return;
      if (mountedEl && mountedEl.parentNode !== menu) {
        menu.appendChild(mountedEl);
      }
      if (mountedVisibilityEl && (mountedVisibilityEl.parentNode !== menu || menu.lastElementChild !== mountedVisibilityEl)) {
        menu.appendChild(mountedVisibilityEl);
      }
      if (mountedEl && mountedVisibilityEl && mountedEl.nextElementSibling !== mountedVisibilityEl) {
        menu.insertBefore(mountedEl, mountedVisibilityEl);
      }
    };

    const mountButton = () => {
      const menu = findFooterMenu();
      if (!menu) return false;
      const existingVis = menu.querySelector('[data-t3-footer-section-visibility="true"]');
      if (existingVis) {
        mountedVisibilityEl = existingVis;
      } else {
        mountedVisibilityEl = createFooterSectionVisibilityButton(
          document,
          (rect) => toggleSectionVisibilityMenu(rect),
          getHiddenWhenEmptyBuiltInSections().length,
        );
        menu.appendChild(mountedVisibilityEl);
      }
      const existing = menu.querySelector('[data-t3-footer-new-group="true"]');
      if (existing) {
        mountedEl = existing;
      } else {
        mountedEl = createFooterNewGroupButton(document, () => setCreating(true));
        menu.appendChild(mountedEl);
      }
      ensureAnchoredAtEnd(menu);
      if (!menuObserver && typeof MutationObserver !== "undefined") {
        menuObserver = new MutationObserver(() => {
          ensureAnchoredAtEnd(menu);
        });
        menuObserver.observe(menu, { childList: true });
      }
      return true;
    };

    if (!mountButton() && typeof MutationObserver !== "undefined") {
      bodyObserver = new MutationObserver(() => {
        if (mountButton()) {
          bodyObserver?.disconnect();
          bodyObserver = null;
        }
      });
      bodyObserver.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
    }

    return () => {
      bodyObserver?.disconnect();
      menuObserver?.disconnect();
      if (mountedVisibilityEl?.parentNode) mountedVisibilityEl.parentNode.removeChild(mountedVisibilityEl);
      if (mountedEl?.parentNode) mountedEl.parentNode.removeChild(mountedEl);
    };
  }, []);

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const scope = anchorRef.current?.closest?.('[data-slot="sidebar"], [data-app-sidebar], aside') ?? document;
    const visBtn = scope.querySelector('[data-t3-section-visibility-btn="true"]');
    if (!visBtn) return;
    visBtn.setAttribute("data-t3-hidden-rule-count", String(hiddenRuleCount));
    visBtn.title = hiddenRuleCount > 0
      ? `Built-in section visibility (${hiddenRuleCount} hide when empty)`
      : "Built-in section visibility";
    visBtn.className = hiddenRuleCount > 0
      ? "t3-footer-new-group-btn t3-footer-visibility-btn t3-footer-visibility-active"
      : "t3-footer-new-group-btn t3-footer-visibility-btn";
  }, [hiddenRuleCount]);

  React.useEffect(() => {
    if (!openMenu || typeof document === "undefined") return;
    const onPointerDown = (event) => {
      if (menuRef.current?.contains?.(event.target)) return;
      if (event.target?.closest?.("[data-t3-section-menu], [data-t3-section-sort], [data-t3-section-visibility-btn]")) return;
      closeSectionMenu();
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") closeSectionMenu();
    };
    const onScroll = () => closeSectionMenu();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    if (typeof window !== "undefined") {
      window.addEventListener?.("scroll", onScroll, true);
      window.addEventListener?.("resize", onScroll);
    }
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      if (typeof window !== "undefined") {
        window.removeEventListener?.("scroll", onScroll, true);
        window.removeEventListener?.("resize", onScroll);
      }
    };
  }, [openMenu?.id, openMenu?.kind]);

  React.useEffect(() => {
    if (!renamingGroup) return;
    setRenameDraft(renamingGroup.name);
    queueMicrotask(() => {
      renameInputRef.current?.focus?.();
      renameInputRef.current?.select?.();
    });
  }, [renamingGroup?.id]);

  const close = () => {
    setDraft("");
    setCompact(false);
    setSelectedIcon(DEFAULT_CUSTOM_GROUP_ICON);
    setIconQuery("");
    setIconCategory("popular");
    setIconLimit(96);
    setCreating(false);
  };

  const closeIconPicker = () => {
    setIconQuery("");
    setIconCategory("popular");
    setIconLimit(96);
    closeIconPickerForCustomGroup();
  };

  const closeRename = () => {
    setRenameDraft("");
    closeRenameCustomGroup();
  };

  React.useEffect(() => {
    if ((!creating && !renamingGroup && !iconPickerGroup) || typeof document === "undefined") return;
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (iconPickerGroup) {
        event.preventDefault?.();
        event.stopPropagation?.();
        closeIconPicker();
      } else if (renamingGroup) {
        event.preventDefault?.();
        event.stopPropagation?.();
        closeRename();
      } else if (creating) {
        event.preventDefault?.();
        event.stopPropagation?.();
        close();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [creating, renamingGroup?.id ?? null, iconPickerGroup?.id ?? null]);

  React.useEffect(() => {
    if (creating || renamingGroup || iconPickerGroup || openMenu || !sidebarState.multiSelectMode || typeof document === "undefined") return;
    const onMultiSelectEscape = (event) => {
      handleMultiSelectKeyDown(event);
    };
    document.addEventListener("keydown", onMultiSelectEscape, false);
    return () => {
      document.removeEventListener("keydown", onMultiSelectEscape, false);
    };
  }, [creating, renamingGroup?.id ?? null, iconPickerGroup?.id ?? null, openMenu?.id ?? null, Boolean(sidebarState.multiSelectMode)]);

  const iconPickerProps = {
    query: iconQuery,
    onQueryChange: (value) => {
      setIconQuery(value);
      setIconLimit(96);
    },
    category: iconCategory,
    onCategoryChange: (cat) => {
      setIconCategory(cat);
      setIconLimit(96);
    },
    limit: iconLimit,
    onShowMore: () => setIconLimit((prev) => prev + 120),
  };

  const submit = () => {
    if (draft.trim()) createCustomGroup(draft, { compact, icon: selectedIcon });
    close();
  };

  const submitRename = () => {
    const trimmed = renameDraft.trim();
    if (renamingGroup && trimmed) {
      renameCustomGroup(renamingGroup.id, trimmed);
    }
    closeRename();
  };

  const createModal = creating
    ? jsx("div", {
        className: "t3-custom-group-modal-backdrop",
        "data-t3-create-group-modal": "true",
        onClick: (event) => {
          event.stopPropagation?.();
          if (event.target === event.currentTarget) close();
        },
        children: jsx("div", {
          className: "t3-custom-group-modal",
          role: "dialog",
          "aria-modal": true,
          "aria-label": "New group",
          onClick: (event) => event.stopPropagation?.(),
          children: jsx("form", {
            className: "t3-custom-group-form",
            onSubmit: (event) => {
              event.preventDefault();
              submit();
            },
            children: [
              jsx("div", { className: "t3-custom-group-modal-title", children: "New group" }, "title"),
              jsx("input", {
                type: "text",
                className: "t3-custom-group-input",
                placeholder: "Group name…",
                value: draft,
                autoFocus: true,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Escape") close();
                },
              }, "input"),
              jsx("div", {
                className: "t3-icon-picker-section",
                children: [
                  jsx("div", { className: "t3-icon-picker-label", children: "Icon" }, "label"),
                  renderIconPickerGrid(jsx, selectedIcon, setSelectedIcon, iconPickerProps),
                ],
              }, "icon-picker"),
              jsx("label", {
                className: "t3-custom-group-compact-option",
                title: "Show threads in this group as single-line rows",
                children: [
                  jsx("input", {
                    type: "checkbox",
                    className: "t3-custom-group-compact-checkbox",
                    "data-t3-custom-group-compact": "true",
                    checked: compact,
                    onChange: (event) => setCompact(Boolean(event.target.checked)),
                  }, "checkbox"),
                  jsx("span", {
                    className: "t3-custom-group-compact-text",
                    children: [
                      jsx("span", {
                        className: "t3-custom-group-compact-label",
                        children: "Compact mode",
                      }, "label"),
                      jsx("span", {
                        className: "t3-custom-group-compact-hint",
                        children: "Single-line rows with icon, title, and status dot",
                      }, "hint"),
                    ],
                  }, "text"),
                ],
              }, "compact"),
              jsx("div", {
                className: "t3-custom-group-modal-actions",
                children: [
                  jsx("button", {
                    type: "button",
                    className: "t3-custom-group-modal-btn",
                    onClick: close,
                    children: "Cancel",
                  }, "cancel"),
                  jsx("button", {
                    type: "submit",
                    className: "t3-custom-group-modal-btn t3-custom-group-modal-btn-primary",
                    disabled: !draft.trim(),
                    children: "Create",
                  }, "create"),
                ],
              }, "actions"),
            ],
          }),
        }),
      }, "create-modal")
    : null;

  const renameModal = renamingGroup
    ? jsx("div", {
        className: "t3-custom-group-modal-backdrop",
        "data-t3-rename-group-modal": "true",
        onClick: (event) => {
          event.stopPropagation?.();
          if (event.target === event.currentTarget) closeRename();
        },
        children: jsx("div", {
          className: "t3-custom-group-modal",
          role: "dialog",
          "aria-modal": true,
          "aria-label": "Rename group",
          onClick: (event) => event.stopPropagation?.(),
          children: jsx("form", {
            className: "t3-custom-group-form",
            onSubmit: (event) => {
              event.preventDefault();
              submitRename();
            },
            children: [
              jsx("div", { className: "t3-custom-group-modal-title", children: "Rename group" }, "title"),
              jsx("input", {
                ref: renameInputRef,
                type: "text",
                className: "t3-custom-group-input",
                "data-t3-rename-group-input": "true",
                placeholder: "Group name…",
                value: renameDraft,
                autoFocus: true,
                onChange: (event) => setRenameDraft(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Escape") closeRename();
                },
              }, "input"),
              jsx("div", {
                className: "t3-custom-group-modal-actions",
                children: [
                  jsx("button", {
                    type: "button",
                    className: "t3-custom-group-modal-btn",
                    onClick: closeRename,
                    children: "Cancel",
                  }, "cancel"),
                  jsx("button", {
                    type: "submit",
                    className: "t3-custom-group-modal-btn t3-custom-group-modal-btn-primary",
                    disabled: !renameDraft.trim(),
                    children: "Save",
                  }, "save"),
                ],
              }, "actions"),
            ],
          }),
        }),
      }, "rename-modal")
    : null;

  const iconPickerModal = iconPickerGroup
    ? jsx("div", {
        className: "t3-custom-group-modal-backdrop",
        "data-t3-icon-group-modal": "true",
        onClick: (event) => {
          event.stopPropagation?.();
          if (event.target === event.currentTarget) closeIconPicker();
        },
        children: jsx("div", {
          className: "t3-custom-group-modal t3-custom-group-modal-wide",
          role: "dialog",
          "aria-modal": true,
          "aria-label": `Change icon for ${iconPickerGroup.name}`,
          onClick: (event) => event.stopPropagation?.(),
          children: jsx("div", {
            className: "t3-custom-group-form",
            children: [
              jsx("div", { className: "t3-custom-group-modal-title", children: `Icon for ${iconPickerGroup.name}` }, "title"),
              renderIconPickerGrid(
                jsx,
                getGroupIconId(customSectionId(iconPickerGroup.id), sidebarState.customGroups.groups, sidebarState.customGroupIcons),
                (iconId) => {
                  setCustomGroupIcon(iconPickerGroup.id, iconId);
                  closeIconPicker();
                },
                iconPickerProps,
              ),
              jsx("div", {
                className: "t3-custom-group-modal-actions",
                children: [
                  jsx("button", {
                    type: "button",
                    className: "t3-custom-group-modal-btn",
                    onClick: closeIconPicker,
                    children: "Close",
                  }, "close"),
                ],
              }, "actions"),
            ],
          }),
        }),
      }, "icon-picker-modal")
    : null;

  const openMenuKind = openMenu?.kind === "sort"
    ? "sort"
    : openMenu?.kind === "visibility"
      ? "visibility"
      : "options";
  const menuPopover = openMenu
    ? jsx("div", {
        ref: menuRef,
        role: "menu",
        className: openMenuKind === "sort"
          ? "t3-section-menu-popover t3-section-sort-popover"
          : openMenuKind === "visibility"
            ? "t3-section-menu-popover t3-section-visibility-popover"
            : "t3-section-menu-popover",
        "data-t3-section-menu-popover": openMenu.id,
        "data-t3-section-menu-kind": openMenuKind,
        style: sectionMenuPopoverStyle(openMenu.rect, null, openMenuKind),
        onClick: (event) => event.stopPropagation(),
        children: openMenuKind === "sort"
          ? sectionSortMenuItems(jsx, openMenu.id)
          : openMenuKind === "visibility"
            ? sectionVisibilityMenuItems(jsx, sidebarState.hideWhenEmpty)
            : sectionMenuItems(jsx, openMenu.id),
      }, "section-menu")
    : null;

  const overlays = [createModal, renameModal, iconPickerModal, menuPopover].filter(Boolean);
  const overlayContent = overlays.length === 0 ? null : overlays.length === 1 ? overlays[0] : overlays;
  const portalTarget = typeof document !== "undefined" ? document.body : null;
  const renderedOverlays = overlayContent && typeof createPortal === "function" && portalTarget
    ? createPortal(overlayContent, portalTarget)
    : overlayContent;

  return jsx("li", {
    ref: anchorRef,
    className: "list-none t3-custom-group-creator-anchor",
    "data-thread-selection-safe": true,
    "aria-hidden": overlays.length === 0 || undefined,
    children: renderedOverlays,
  });
}

export function customGroupCreatorRow(jsx, React, createPortal = null) {
  return jsx(CustomGroupCreator, { React, jsx, createPortal }, "t3-custom-group-creator");
}

function sortFilterIcon(jsx) {
  // Exact Lucide `list-filter` icon used next to the sidebar search bar in upstream T3 Code.
  return jsx("svg", {
    className: "t3-section-sort-icon",
    viewBox: "0 0 24 24",
    width: 14,
    height: 14,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    children: [
      jsx("path", { d: "M2 5h20" }, "l1"),
      jsx("path", { d: "M6 12h12" }, "l2"),
      jsx("path", { d: "M9 19h6" }, "l3"),
    ],
  }, "icon");
}

function threeDotMenuIcon(jsx) {
  return jsx("svg", {
    className: "t3-section-menu-icon",
    viewBox: "0 0 16 16",
    width: 14,
    height: 14,
    fill: "currentColor",
    "aria-hidden": true,
    children: [
      jsx("circle", { cx: 3.5, cy: 8, r: 1.25 }, "d1"),
      jsx("circle", { cx: 8, cy: 8, r: 1.25 }, "d2"),
      jsx("circle", { cx: 12.5, cy: 8, r: 1.25 }, "d3"),
    ],
  }, "icon");
}

function inputLevelIcon(jsx, topLevelOnly) {
  return jsx("svg", {
    className: "t3-section-input-level-icon",
    viewBox: "0 0 16 16",
    width: 13,
    height: 13,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    children: topLevelOnly
      ? [
          jsx("rect", { x: 2.5, y: 3, width: 11, height: 4, rx: 1 }, "top"),
          jsx("path", { d: "M4.5 11.5h7", opacity: 0.35 }, "dim"),
        ]
      : [
          jsx("rect", { x: 2.5, y: 2.5, width: 11, height: 3.5, rx: 0.8 }, "parent"),
          jsx("path", { d: "M5 6v6h2.5" }, "stem"),
          jsx("rect", { x: 7.5, y: 9.5, width: 6, height: 3.5, rx: 0.8 }, "child"),
        ],
  }, "icon");
}

function sectionActionButtons(jsx, id) {
  const isOpen = state.openMenu?.id === id;
  const openKind = isOpen ? (state.openMenu?.kind ?? "options") : null;
  const inputLevel = getSectionInputLevel(id);
  const topLevelOnly = inputLevel === "top-level";
  const inputLevelLabel = topLevelOnly
    ? "Needs input: Top-level only (click for subthreads)"
    : "Needs input: Subthreads (click for top-level only)";
  return jsx("span", {
    className: "t3-section-actions",
    "data-menu-open": isOpen ? "true" : "false",
    "data-t3-input-level": inputLevel,
    children: [
      jsx("button", {
        type: "button",
        className: topLevelOnly
          ? "t3-section-action-btn t3-section-input-level-btn t3-section-input-level-top"
          : "t3-section-action-btn t3-section-input-level-btn",
        "data-t3-section-input-level-btn": id,
        "data-t3-input-level": inputLevel,
        "aria-pressed": topLevelOnly,
        "aria-label": inputLevelLabel,
        title: inputLevelLabel,
        draggable: false,
        onClick: (event) => {
          event.stopPropagation();
          event.currentTarget?.blur?.();
          toggleSectionInputLevel(id);
        },
        children: inputLevelIcon(jsx, topLevelOnly),
      }, "input-level"),
      jsx("button", {
        type: "button",
        className: "t3-section-action-btn t3-section-sort-btn",
        "data-t3-section-sort": id,
        "aria-haspopup": "menu",
        "aria-expanded": openKind === "sort",
        "aria-label": "Sort section",
        title: "Sort section",
        draggable: false,
        onClick: (event) => {
          event.stopPropagation();
          const rect = event.currentTarget?.getBoundingClientRect?.() ?? null;
          event.currentTarget?.blur?.();
          toggleSectionSortMenu(id, rect);
        },
        children: sortFilterIcon(jsx),
      }, "sort"),
      jsx("button", {
        type: "button",
        className: "t3-section-action-btn t3-section-menu-btn",
        "data-t3-section-menu": id,
        "aria-haspopup": "menu",
        "aria-expanded": openKind === "options",
        "aria-label": "Section options",
        title: "Section options",
        draggable: false,
        onClick: (event) => {
          event.stopPropagation();
          const rect = event.currentTarget?.getBoundingClientRect?.() ?? null;
          event.currentTarget?.blur?.();
          toggleSectionMenu(id, rect, "options");
        },
        children: threeDotMenuIcon(jsx),
      }, "menu"),
    ],
  }, "actions");
}

export function sectionDragWrap(jsx, id, child) {
  const canAcceptThreadDrop = id !== "pending";
  const menuOpen = state.openMenu?.id === id;
  const iconId = getGroupIconId(id);
  const customId = parseCustomGroupId(id);
  const isBuiltIn = !customId && isBuiltInSectionId(id);
  return jsx("div", {
    className: "t3-section-drag",
    "data-t3-section": id,
    "data-t3-section-icon-id": iconId,
    "data-t3-section-pinned": isGroupPinned(id) ? "true" : "false",
    "data-t3-section-compact": isSectionCompact(id) ? "true" : "false",
    "data-t3-section-hide-orch-suffix": shouldHideOrchestratorSuffix(id) ? "true" : "false",
    "data-t3-section-input-level": getSectionInputLevel(id),
    ...(customId ? { "data-t3-section-keep-pending": shouldKeepPendingInGroup(customId) ? "true" : "false" } : {}),
    ...(isBuiltIn ? { "data-t3-section-hide-when-empty": shouldHideSectionWhenEmpty(id) ? "true" : "false" } : {}),
    "data-menu-open": menuOpen ? "true" : "false",
    draggable: !menuOpen,
    title: "Drag to reorder sections",
    onClickCapture: revealStuckHeader,
    onDragStart: (event) => {
      draggedSection = id;
      draggedThread = null;
      event.dataTransfer?.setData(sectionDragType, id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    },
    onDragOver: (event) => {
      if (canAcceptThreadDrop && isThreadDrag(event)) {
        event.preventDefault();
        event.stopPropagation?.();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        if (event.currentTarget?.dataset?.t3ThreadDrop !== "into") {
          clearDropMarks();
          if (event.currentTarget?.dataset) {
            event.currentTarget.dataset.t3ThreadDrop = "into";
            if (draggedThread?.keys?.length > 1) {
              event.currentTarget.dataset.t3ThreadDropCount = String(draggedThread.keys.length);
            }
          }
        }
        return;
      }
      if (!isSectionDrag(event) || draggedSection === id) return;
      if (isGroupPinned(draggedSection) !== isGroupPinned(id)) return;
      event.preventDefault();
      event.stopPropagation?.();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const side = dropsAfter(event) ? "after" : "before";
      if (event.currentTarget?.dataset?.t3SectionDrop !== side) {
        clearDropMarks();
        if (event.currentTarget?.dataset) event.currentTarget.dataset.t3SectionDrop = side;
      }
    },
    onDragLeave: (event) => {
      if (!event.currentTarget?.contains?.(event.relatedTarget)) {
        event.currentTarget?.removeAttribute?.("data-t3-section-drop");
        event.currentTarget?.removeAttribute?.("data-t3-thread-drop");
        event.currentTarget?.removeAttribute?.("data-t3-thread-drop-count");
      }
    },
    onDrop: (event) => {
      if (canAcceptThreadDrop && isThreadDrag(event)) {
        const keys = getDraggedThreadKeys(event);
        const sourceSec = getDraggedThreadSection();
        if (keys.length > 0) {
          event.preventDefault();
          event.stopPropagation?.();
          performBulkThreadDropIntoSection(keys, id, sourceSec);
        }
        endThreadDrag();
        return;
      }
      if (!isSectionDrag(event) || event.dataTransfer?.getData(sectionDragType) !== draggedSection) return;
      event.preventDefault();
      event.stopPropagation?.();
      moveSection(draggedSection, id, dropsAfter(event));
      draggedSection = null;
      clearDropMarks();
    },
    onDragEnd: () => {
      draggedSection = null;
      clearDropMarks();
    },
    children: [child, sectionActionButtons(jsx, id)],
  });
}

const EMPTY_DRAFT_KEYS = Object.freeze(new Set());

function setsEqual(a, b) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export function collectDraftThreadKeys(draftState, hasDraftContent, toThreadKey) {
  const draftsByKey = draftState?.draftsByThreadKey;
  if (!draftsByKey || typeof draftsByKey !== "object") return EMPTY_DRAFT_KEYS;
  const draftThreadsByKey = draftState?.draftThreadsByThreadKey ?? {};
  let keys = null;
  for (const key in draftsByKey) {
    if (!Object.hasOwn(draftsByKey, key)) continue;
    const draft = draftsByKey[key];
    const hasContent = typeof hasDraftContent === "function"
      ? Boolean(hasDraftContent(draft))
      : Boolean(draft && typeof draft.prompt === "string" && /\S/.test(draft.prompt));
    if (!hasContent) continue;
    if (!keys) keys = new Set();
    keys.add(key);
    const draftThread = draftThreadsByKey[key];
    if (draftThread && typeof toThreadKey === "function") {
      if (draftThread.environmentId && draftThread.threadId) {
        const scoped = toThreadKey(draftThread.environmentId, draftThread.threadId);
        if (scoped) keys.add(scoped);
      }
      if (draftThread.promotedTo?.environmentId && draftThread.promotedTo?.threadId) {
        const promoted = toThreadKey(draftThread.promotedTo.environmentId, draftThread.promotedTo.threadId);
        if (promoted) keys.add(promoted);
      }
    }
  }
  return keys ?? EMPTY_DRAFT_KEYS;
}

export function useDraftThreadKeys(React, draftStore, hasDraftContent, toThreadKey) {
  const snapshotRef = React.useRef(null);
  const getSnapshot = () => {
    const next = collectDraftThreadKeys(draftStore?.getState?.(), hasDraftContent, toThreadKey);
    if (snapshotRef.current && setsEqual(snapshotRef.current, next)) {
      return snapshotRef.current;
    }
    snapshotRef.current = next;
    return next;
  };
  const subscribeDrafts = React.useCallback(
    (onStoreChange) => {
      if (typeof draftStore?.subscribe !== "function") return () => {};
      return draftStore.subscribe((nextState, prevState) => {
        if (
          prevState &&
          nextState?.draftsByThreadKey === prevState?.draftsByThreadKey &&
          nextState?.draftThreadsByThreadKey === prevState?.draftThreadsByThreadKey
        ) {
          return;
        }
        const next = collectDraftThreadKeys(nextState, hasDraftContent, toThreadKey);
        if (snapshotRef.current && setsEqual(snapshotRef.current, next)) {
          return;
        }
        snapshotRef.current = next;
        onStoreChange();
      });
    },
    [draftStore, hasDraftContent, toThreadKey],
  );
  return React.useSyncExternalStore(subscribeDrafts, getSnapshot, () => EMPTY_DRAFT_KEYS);
}

export function mergeDraftVisibleThreads(
  visibleThreads,
  allSectionThreads,
  { draftKeys = null, orchestratorGroupsByKey = null, getKey = (thread) => thread?.key } = {},
) {
  const visibleList = Array.isArray(visibleThreads) ? visibleThreads : [];
  if (!Array.isArray(allSectionThreads) || allSectionThreads.length === 0) return visibleList;
  if (!draftKeys || draftKeys.size === 0) return visibleList;
  const visibleKeySet = new Set(visibleList.map(getKey).filter(Boolean));
  let added = false;
  for (const thread of allSectionThreads) {
    const key = getKey(thread);
    if (!key || visibleKeySet.has(key)) continue;
    if (draftKeys.has(key) || orchestratorGroupsByKey?.get?.(key)?.hasDraftDescendant) {
      visibleKeySet.add(key);
      added = true;
    }
  }
  if (!added) return visibleList;
  const ordered = allSectionThreads.filter((thread) => visibleKeySet.has(getKey(thread)));
  const orderedKeySet = new Set(ordered.map(getKey));
  for (const thread of visibleList) {
    const key = getKey(thread);
    if (key && !orderedKeySet.has(key)) ordered.push(thread);
  }
  return ordered;
}

// A collapsed section keeps the open chat and every chat that a pane shows.
export function shownInView(key, routeKey) {
  return key === routeKey || state.open.has(key);
}

// Legacy default Pinned section is removed; all non-shelf rows flow under "Everything else".
export function pinnedSection(
  items,
  _pinnedHeader,
  _pinnedExpanded,
  everythingHeader,
  everythingExpanded,
  routeKey,
  options = {},
) {
  const rest = everythingRows(items, everythingExpanded, routeKey, options);
  const header = (element) => ({ kind: "trial-header", element });
  return [
    header(everythingHeader),
    ...rest,
  ];
}

// Collapsing "Everything else" hides its rows except open chats and threads with unsent drafts.
export function everythingRows(
  items,
  expanded,
  routeKey,
  { draftKeys = null, orchestratorGroupsByKey = null } = {},
) {
  if (expanded) return items;
  let inShelves = false;
  return items.filter((item) => {
    if (item.kind !== "thread" && item.kind !== "group" && shelfMarkers.has(item.marker)) inShelves = true;
    return (
      inShelves ||
      (item.kind === "thread" &&
        (shownInView(item.key, routeKey) ||
          Boolean(draftKeys?.has?.(item.key)) ||
          Boolean(orchestratorGroupsByKey?.get?.(item.key)?.hasDraftDescendant)))
    );
  });
}

function withoutAuto(className) {
  return typeof className === "string"
    ? className.split(/\s+/).filter((name) => name && name !== "mt-auto" && name !== "mx-0.5").join(" ")
    : className;
}

function settledMore(element) {
  return element?.props?.children?.props?.["data-sidebar-row"] === "settled:more";
}

function extractThreadKeyFromRow(element) {
  const raw = element?.props?.sortableId;
  if (typeof raw !== "string" || !raw) return null;
  for (const prefix of ["pending:", "orchestrators:"]) {
    if (raw.startsWith(prefix)) return raw.slice(prefix.length);
  }
  return raw;
}

function extractAnyRowThreadKey(element) {
  return (
    extractThreadKeyFromRow(element) ??
    (typeof element?.props?.["data-t3-thread-key"] === "string" ? element.props["data-t3-thread-key"] : null) ??
    (typeof element?.props?.["data-t3-orchestrator-key"] === "string" ? element.props["data-t3-orchestrator-key"] : null) ??
    (typeof element?.props?.children?.props?.["data-t3-thread-key"] === "string"
      ? element.props.children.props["data-t3-thread-key"]
      : null)
  );
}

function wrapNativeThreadRow(React, element, { compact = false, sectionId = null, sectionRowKeys = null, pinnedThreads = state.pinnedThreads } = {}) {
  const nativeKey = extractThreadKeyFromRow(element);
  if (nativeKey) {
    if (typeof React?.createElement !== "function") return element;
    const title = typeof element?.props?.thread?.title === "string" && element.props.thread.title
      ? element.props.thread.title
      : undefined;
    const secId = normaliseCompactSectionId(sectionId);
    const pinnedInGroup = secId ? isThreadPinnedInGroup(secId, nativeKey, pinnedThreads) : false;
    const isInbox = sectionId === "inbox" || (typeof nativeKey === "string" && nativeKey === lastInboxKey);
    const multiSelect = !isInbox && isMultiSelectMode();
    const selected = multiSelect && isThreadSelected(nativeKey);
    const jsx = (type, props, key) => React.createElement(type, key !== undefined ? { ...props, key } : props);
    let content;
    if (multiSelect) {
      const parts = [
        threadSelectionCheckbox(jsx, nativeKey, selected),
        React.createElement("div", { key: "main", className: "t3-native-thread-main" }, element),
      ];
      if (pinnedInGroup) parts.push(threadPinIndicator(jsx));
      content = parts;
    } else {
      content = pinnedInGroup
        ? [
            React.createElement("div", { key: "main", className: "t3-native-thread-main" }, element),
            threadPinIndicator(jsx),
          ]
        : element;
    }
    return React.createElement(
      "li",
      {
        key: element.key,
        className: [
          "list-none",
          "t3-thread-drag-host",
          compact ? "t3-compact-row" : "",
          pinnedInGroup ? "t3-thread-pinned" : "",
          multiSelect ? "t3-thread-selectable" : "",
          selected ? "t3-thread-selected" : "",
        ].filter(Boolean).join(" "),
        "data-t3-thread-key": nativeKey,
        ...(secId ? { "data-t3-thread-section": secId } : {}),
        "data-t3-compact": compact ? "true" : "false",
        ...(pinnedInGroup ? { "data-t3-thread-pinned": "true" } : {}),
        ...(multiSelect ? { "data-t3-multi-select": "true", "data-t3-thread-selected": selected ? "true" : "false" } : {}),
        ...(compact && title ? { title } : {}),
        draggable: true,
        onDragStart: (event) => {
          startThreadDrag(event, nativeKey, secId);
        },
        onDragEnd: () => {
          endThreadDrag();
        },
        ...makeRowThreadDropHandlers({ sectionId: secId, rowKey: nativeKey, sectionRowKeys }),
      },
      content,
    );
  }
  const existingKey = extractAnyRowThreadKey(element);
  if (existingKey && sectionId && typeof React?.cloneElement === "function") {
    const secId = normaliseCompactSectionId(sectionId);
    const dropHandlers = makeRowThreadDropHandlers({ sectionId: secId, rowKey: existingKey, sectionRowKeys });
    return React.cloneElement(element, {
      "data-t3-thread-section": secId,
      ...dropHandlers,
    });
  }
  return element;
}

function extractSectionItemCount(header, rows) {
  if (typeof header?.props?.count === "number" && Number.isFinite(header.props.count)) {
    return header.props.count;
  }
  if (typeof header?.props?.["data-t3-section-count"] === "number" && Number.isFinite(header.props["data-t3-section-count"])) {
    return header.props["data-t3-section-count"];
  }
  const accessoryChildren = header?.props?.children?.props?.children?.[0]?.props?.accessory?.props?.children;
  if (typeof accessoryChildren === "number" && Number.isFinite(accessoryChildren)) {
    return accessoryChildren;
  }
  return rows.filter((row) =>
    row?.props?.marker !== "settled-placeholder" &&
    row?.key !== "settled-placeholder",
  ).length;
}

// Arrange the sidebar list by section.
// Unified group model:
// - Pinned groups stick at the top in saved relative order with deterministic cumulative
//   `--t3-sticky-top-index` and monotonically ordered `z-index` (zero cap for N pinned groups).
// - Non-pinned groups stick directly beneath the pinned stack (`--t3-pinned-header-count`)
//   with lower `z-index` while scrolling through their items.
// - No group is sticky by default; sticky-at-top requires explicit pinning via the `...` menu.
// - Built-in sections with `hideWhenEmpty` enabled are hidden when they have 0 items.
export function orderSidebarSections(
  React,
  children,
  order = state.order,
  pinnedGroups = state.pinnedGroups,
  customGroups = state.customGroups.groups,
  compactSections = state.compactSections,
  pinnedThreads = state.pinnedThreads,
  hideWhenEmpty = state.hideWhenEmpty,
) {
  const effectiveOrder = getEffectiveSectionOrder(order, pinnedGroups, customGroups);
  const pinnedSet = new Set(normalisePinnedGroups(pinnedGroups, customGroups));
  let inboxEl = null;
  const lead = [];
  const trail = [];
  const sections = new Map(effectiveOrder.map((id) => [id, []]));
  let current = null;
  for (const element of children.flat(Infinity)) {
    if (!element) continue;
    if (element.key === "trial-inbox-row") {
      inboxEl = element;
      continue;
    }
    if (element.key === "t3-custom-group-creator") {
      trail.push(element);
      continue;
    }
    if (element.props?.["data-t3-search-footer"] === "true" || current === "__search_trail__") {
      current = "__search_trail__";
      trail.push(element);
      continue;
    }
    const id = sectionIdFromHeaderKey(element.key);
    if (id) {
      current = id;
      if (!sections.has(id)) sections.set(id, []);
    }
    if (settledMore(element)) sections.get("settled")?.push(element);
    else if (current) sections.get(current).push(element);
    else lead.push(element);
  }

  // Determine which built-in sections are currently hidden because hideWhenEmpty is enabled and count === 0.
  const hiddenBuiltInSet = new Set();
  for (const id of effectiveOrder) {
    const items = sections.get(id);
    if (!items?.length) continue;
    if (isBuiltInSectionId(id) && shouldHideSectionWhenEmpty(id, hideWhenEmpty)) {
      const [header, ...rows] = items;
      const hasVisibleThreadRow = rows.some((row) =>
        Boolean(extractAnyRowThreadKey(row)) ||
        (typeof row?.key === "string" && row.key.startsWith("project-folder:")),
      );
      if (
        sectionIdFromHeaderKey(header.key) === id &&
        !hasVisibleThreadRow &&
        extractSectionItemCount(header, rows) === 0
      ) {
        hiddenBuiltInSet.add(id);
      }
    }
  }

  // Count how many pinned headers will actually render so both pinned z-index and
  // non-pinned sticky top offsets are exact.
  let pinnedHeaderCount = 0;
  for (const id of effectiveOrder) {
    if (hiddenBuiltInSet.has(id)) continue;
    const items = sections.get(id);
    if (!items?.length) continue;
    if (sectionIdFromHeaderKey(items[0].key) === id && pinnedSet.has(id)) {
      pinnedHeaderCount += 1;
    }
  }

  const styledInboxEl = inboxEl && typeof React?.cloneElement === "function"
    ? React.cloneElement(inboxEl, {
        style: {
          ...(inboxEl.props?.style ?? {}),
          "--t3-pinned-header-count": pinnedHeaderCount,
        },
      })
    : inboxEl;

  const multiSelectActive = isMultiSelectMode();
  const jsxHelper = typeof React?.createElement === "function"
    ? (type, props, key) => React.createElement(type, key !== undefined ? { ...props, key } : props)
    : null;
  const toolbarEl = multiSelectActive && jsxHelper
    ? multiSelectToolbarRow(jsxHelper, getSelectedThreadCount(), {
        hasInbox: Boolean(styledInboxEl),
        pinnedHeaderCount,
      })
    : null;

  const stickyVars = {
    "--t3-pinned-header-count": pinnedHeaderCount,
    "--t3-inbox-offset": styledInboxEl ? "var(--t3-inbox-height, 2.25rem)" : "0px",
    "--t3-multiselect-offset": toolbarEl ? "var(--t3-multiselect-height, 2rem)" : "0px",
  };

  const result = [];
  if (styledInboxEl) result.push(styledInboxEl);
  if (toolbarEl) result.push(toolbarEl);
  result.push(...lead);
  let stickyTopIndex = 0;
  let renderedSectionCount = 0;
  for (const id of effectiveOrder) {
    if (hiddenBuiltInSet.has(id)) {
      lastSectionThreadKeys.delete(id);
      continue;
    }
    const items = sections.get(id);
    if (!items?.length) continue;
    const [header, ...rows] = items;
    const isCompact = isSectionCompact(id, compactSections);
    const sectionRowKeys = rows.map(extractAnyRowThreadKey).filter(Boolean);
    if (sectionRowKeys.length > 0) {
      lastSectionThreadKeys.set(id, sectionRowKeys);
      for (const k of sectionRowKeys) lastThreadSectionByKey.set(k, id);
    } else {
      lastSectionThreadKeys.delete(id);
    }
    const wrappedRows = rows.map((row) =>
      wrapNativeThreadRow(React, row, { compact: isCompact, sectionId: id, sectionRowKeys, pinnedThreads }),
    );
    if (sectionIdFromHeaderKey(header.key) !== id) {
      result.push(header, ...wrappedRows);
      continue;
    }
    const isFirstSection = renderedSectionCount === 0;
    renderedSectionCount += 1;
    const isPinned = pinnedSet.has(id);
    const className = [
      withoutAuto(header.props.className),
      "t3-section-header",
      "t3-section-sticky",
      isFirstSection ? "t3-section-first" : "",
      isPinned ? "t3-section-pinned" : "t3-section-flow-sticky",
      isPinned ? `t3-sticky-top-${stickyTopIndex}` : "",
    ].filter(Boolean).join(" ");
    const nextStyle = {
      ...(header.props.style ?? {}),
      ...stickyVars,
    };
    if (isPinned) {
      nextStyle["--t3-sticky-top-index"] = stickyTopIndex;
      stickyTopIndex += 1;
    } else {
      delete nextStyle["--t3-sticky-top-index"];
    }
    const extraProps = {
      className,
      style: nextStyle,
      "data-t3-section-compact": isCompact ? "true" : "false",
      "data-t3-sticky-kind": isPinned ? "pinned" : "flow",
      ...(isPinned ? { "data-t3-section-pinned": "true" } : {}),
    };
    result.push(React.cloneElement(header, extraProps), ...wrappedRows);
  }
  result.push(...trail);
  Object.defineProperty(result, "stickyStyle", { value: stickyVars, enumerable: false });
  return result;
}
