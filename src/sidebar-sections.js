// Sidebar section order, pinned groups, custom drag-and-drop groups,
// orchestrator hierarchy, and collapse state.
export const orderKey = "t3code:sidebar:section-order:v1";
export const expandedKey = "t3code:sidebar:section-expanded:v1";
export const pinnedGroupsKey = "t3code:sidebar:pinned-groups:v1";
export const customGroupsKey = "t3code:sidebar:custom-groups:v1";
export const orchestratorGroupsKey = "t3code:sidebar:orchestrator-groups:v1";
export const compactSectionsKey = "t3code:sidebar:compact-sections:v1";

export const sectionDragType = "application/x-t3-sidebar-section";
export const threadDragType = "application/x-t3-sidebar-thread";

export const LOCKED_TOP_SECTIONS = ["pending", "pinned"];
export const sectionIds = ["pending", "pinned", "orchestrators", "everything", "working", "snoozed", "settled"];
export const ORCHESTRATOR_TITLE_RE = /\bOrchestrator$/i;

const headerSections = new Map([
  ["trial-pending-header", "pending"],
  ["trial-pinned-header", "pinned"],
  ["orchestrator-shelf-header", "orchestrators"],
  ["everything-else-header", "everything"],
  ["working-shelf-header", "working"],
  ["snoozed-shelf-header", "snoozed"],
  ["settled-shelf-header", "settled"],
]);

// Markers that end the "Everything else" rows in the native list.
const shelfMarkers = new Set([
  "working-header", "snoozed-header", "settled-header", "settled-placeholder",
]);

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
  const order = Array.isArray(saved)
    ? saved.filter((id, index) => known.includes(id) && saved.indexOf(id) === index)
    : [];
  for (const [index, id] of known.entries()) {
    if (order.includes(id)) continue;
    if (isCustomSectionId(id)) {
      const pinnedIndex = order.indexOf("pinned");
      const insertAt = pinnedIndex >= 0 ? pinnedIndex + 1 : 0;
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
  for (const id of saved) {
    if (typeof id !== "string" || !known.has(id) || LOCKED_TOP_SECTIONS.includes(id)) continue;
    if (!result.includes(id)) result.push(id);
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

function normaliseCompactSectionId(id) {
  if (typeof id !== "string" || !id) return null;
  return id === "active" ? "everything" : id;
}

function normaliseCompactSections(saved) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const result = {};
  for (const [rawKey, value] of Object.entries(saved)) {
    const key = normaliseCompactSectionId(rawKey);
    if (key && typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
}

// Compute effective section order:
// 1. pending (always first)
// 2. pinned (always second)
// 3. pinned groups (in their saved relative order)
// 4. unpinned groups (in their saved relative order)
export function getEffectiveSectionOrder(order, pinnedGroups = [], customGroups = []) {
  const normalised = normaliseOrder(order, customGroups);
  const pinnedSet = new Set(normalisePinnedGroups(pinnedGroups, customGroups));
  const rest = normalised.filter((id) => !LOCKED_TOP_SECTIONS.includes(id));
  const pinnedPartition = rest.filter((id) => pinnedSet.has(id));
  const unpinnedPartition = rest.filter((id) => !pinnedSet.has(id));
  return [...LOCKED_TOP_SECTIONS, ...pinnedPartition, ...unpinnedPartition];
}

function loadInitialState() {
  const customGroups = normaliseCustomGroups(readJson(customGroupsKey));
  return {
    open: new Set(globalThis.__t3OpenChats ?? []),
    order: normaliseOrder(readJson(orderKey), customGroups.groups),
    expanded: { pinned: true, pending: true, everything: true, ...readJson(expandedKey) },
    pinnedGroups: normalisePinnedGroups(readJson(pinnedGroupsKey), customGroups.groups),
    customGroups,
    orchestratorExpanded: normaliseOrchestratorExpanded(readJson(orchestratorGroupsKey)),
    compactSections: normaliseCompactSections(readJson(compactSectionsKey)),
  };
}

let state = loadInitialState();
let customGroupCounter = 0;
const listeners = new Set();

// Chats that the split workspace shows. They stay visible in collapsed sections.
globalThis.addEventListener?.("t3-open-chats", () => {
  update({ open: new Set(globalThis.__t3OpenChats ?? []) });
});

function update(next) {
  state = { ...state, ...next };
  if (next.order) writeJson(orderKey, state.order);
  if (next.expanded) writeJson(expandedKey, state.expanded);
  if (next.pinnedGroups) writeJson(pinnedGroupsKey, state.pinnedGroups);
  if (next.customGroups) writeJson(customGroupsKey, state.customGroups);
  if (next.orchestratorExpanded) writeJson(orchestratorGroupsKey, state.orchestratorExpanded);
  if (next.compactSections) writeJson(compactSectionsKey, state.compactSections);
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
  if (LOCKED_TOP_SECTIONS.includes(id)) return false;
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
  if (LOCKED_TOP_SECTIONS.includes(source) || LOCKED_TOP_SECTIONS.includes(target)) return;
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
  return key === "orchestrators";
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

// Custom named groups CRUD and thread assignment overrides.
export function createCustomGroup(name, options = {}) {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) return null;
  customGroupCounter += 1;
  const id = `grp-${Date.now().toString(36)}-${customGroupCounter}`;
  const group = { id, name: trimmed, expanded: true };
  const customGroups = {
    groups: [...state.customGroups.groups, group],
    assignments: { ...state.customGroups.assignments },
  };
  const secId = customSectionId(id);
  const order = normaliseOrder([...state.order, secId], customGroups.groups);
  const compact = Boolean(options?.compact);
  const next = { customGroups, order };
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
  const next = { customGroups: { groups, assignments }, order, pinnedGroups };
  if (secId in state.compactSections) {
    const compactSections = { ...state.compactSections };
    delete compactSections[secId];
    next.compactSections = compactSections;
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
  const assignments = { ...state.customGroups.assignments, [threadKey]: groupId };
  update({ customGroups: { ...state.customGroups, assignments } });
  return true;
}

export function unassignThreadFromCustomGroup(threadKey) {
  if (typeof threadKey !== "string" || !(threadKey in state.customGroups.assignments)) return false;
  const assignments = { ...state.customGroups.assignments };
  delete assignments[threadKey];
  update({ customGroups: { ...state.customGroups, assignments } });
  return true;
}

export function toggleOrchestratorGroup(orchestratorKey) {
  if (typeof orchestratorKey !== "string" || !orchestratorKey) return false;
  const nextExpanded = state.orchestratorExpanded[orchestratorKey] !== true;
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

export function formatOrchestratorDisplayTitle(title) {
  if (typeof title !== "string") return title;
  const trimmed = title.trim();
  if (!ORCHESTRATOR_TITLE_RE.test(trimmed)) return title;
  const stripped = trimmed.replace(/\s*\bOrchestrator$/i, "").trim();
  return stripped || trimmed;
}

export function applyOrchestratorDisplayTitle(React, element, thread) {
  if (!isOrchestratorThread(thread) || !element?.props || typeof React?.cloneElement !== "function") {
    return element;
  }
  const originalTitle = thread.title;
  const displayTitle = formatOrchestratorDisplayTitle(originalTitle);
  if (displayTitle === originalTitle) return element;
  const origStartRename = element.props.onStartRename;
  return React.cloneElement(element, {
    thread: { ...thread, title: displayTitle },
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

export function isSubagentThread(thread) {
  const lineage = thread?.lineage ?? thread?.source?.lineage;
  const delegatedFrom = thread?.delegatedFrom ?? thread?.source?.delegatedFrom;
  if (delegatedFrom) return true;
  if (lineage?.kind === "subagent" || lineage?.kind === "delegate" || lineage?.kind === "delegate_task") {
    return true;
  }
  if (thread?.isSubagent === true || thread?.source?.isSubagent === true) return true;
  return false;
}

function getDirectParentLookupKeys(thread) {
  const keys = [];
  const delegatedFrom = thread?.delegatedFrom ?? thread?.source?.delegatedFrom;
  if (typeof delegatedFrom === "string" && delegatedFrom) {
    keys.push(delegatedFrom);
  } else if (delegatedFrom && typeof delegatedFrom === "object") {
    const parentEnv = delegatedFrom.environmentId ?? delegatedFrom.parentEnvironmentId ?? thread?.environmentId;
    const parentId = delegatedFrom.threadId ?? delegatedFrom.parentThreadId ?? delegatedFrom.id;
    if (parentEnv && parentId) keys.push(`${parentEnv}:${parentId}`);
  }
  const lineage = thread?.lineage ?? thread?.source?.lineage;
  if (lineage?.parentThreadId && thread?.environmentId) {
    const parentEnv = lineage.parentEnvironmentId ?? thread.environmentId;
    const key = `${parentEnv}:${lineage.parentThreadId}`;
    if (!keys.includes(key)) keys.push(key);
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

// Partition sidebar threads enforcing strict priority invariants:
// 0. Permanent top Inbox thread (exact case-insensitive title "Inbox") is extracted and
//    deduplicated from ALL lower sections so it never appears twice.
// 1. Pending (needs input) ALWAYS stays at the top (excluded from all other groups).
// 2. Pinned threads ALWAYS stay right below pending (excluded from custom groups & orchestrators).
// 3. Custom group assignments take priority over default sections & orchestrator grouping.
// 4. Orchestrator threads in ANY section (Pinned, Custom Groups, Pending, or Orchestrators shelf)
//    group non-pending, non-pinned, non-custom-assigned threads of the same project (plus active
//    unsettled direct subagents) underneath in date descending order.
// 5. Within every group/section, orchestrator threads sit at the top followed by date descending.
export function partitionSidebarThreads({
  pinned = [],
  active = [],
  working = [],
  snoozed = [],
  settled = [],
  allThreads = [],
  connectedEnvironmentIds = null,
  isSnoozed = () => false,
  pendingKeys = new Set(),
  customGroups = { groups: [], assignments: {} },
  orchestratorExpanded = {},
  routeKey = null,
  getKey = (thread) => `${thread.environmentId}:${thread.id}`,
} = {}) {
  const pendingSet = pendingKeys instanceof Set ? pendingKeys : new Set(pendingKeys);
  const settledList = Array.isArray(settled) ? settled : [];
  const snoozedList = Array.isArray(snoozed) ? snoozed : [];
  const allList = Array.isArray(allThreads) ? allThreads : [];
  const connected = connectedEnvironmentIds ? new Set(connectedEnvironmentIds) : null;
  const groups = Array.isArray(customGroups?.groups) ? customGroups.groups : [];
  const assignments = customGroups?.assignments && typeof customGroups.assignments === "object"
    ? customGroups.assignments
    : {};
  const validGroupIds = new Set(groups.map((g) => g.id));

  // Tier 0: Extract permanent top Inbox thread and deduplicate from all lower sections.
  let inboxThread = null;
  let inboxKey = null;
  const inboxCandidates = [];
  const seenInbox = new Set();
  for (const list of [pinned, active, working, snoozedList, settledList, allList]) {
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

  const remainingSnoozed = snoozedList.filter((thread) => thread && getKey(thread) !== inboxKey);
  const remainingSettled = settledList.filter((thread) => thread && getKey(thread) !== inboxKey);
  const settledKeys = new Set(remainingSettled.filter(Boolean).map(getKey));

  // Tier 2: Pinned threads (excluding pending and inbox), sorted orchestrators first then date desc.
  const pinnedOut = sortThreadsOrchestratorFirst(
    pinned.filter((thread) => {
      const key = getKey(thread);
      return key !== inboxKey && !pendingSet.has(key);
    }),
  );
  const pinnedKeys = new Set(pinnedOut.map(getKey));

  // Collect remaining non-pending, non-pinned, non-inbox active/working threads.
  const pool = [];
  const seenPool = new Set();
  for (const [section, list] of [["active", active], ["working", working]]) {
    for (const thread of list) {
      const key = getKey(thread);
      if (key === inboxKey || pendingSet.has(key) || pinnedKeys.has(key) || seenPool.has(key)) continue;
      seenPool.add(key);
      pool.push({ key, thread, section });
    }
  }

  // Tier 3: Custom group overrides.
  const customGroupThreads = new Map(groups.map((g) => [g.id, []]));
  const customAssignedKeys = new Set();
  const ungrouped = [];
  for (const entry of pool) {
    const targetGroupId = assignments[entry.key];
    if (targetGroupId && validGroupIds.has(targetGroupId)) {
      customGroupThreads.get(targetGroupId).push(entry);
      customAssignedKeys.add(entry.key);
    } else {
      ungrouped.push(entry);
    }
  }
  for (const [groupId, entries] of customGroupThreads.entries()) {
    customGroupThreads.set(groupId, sortThreadsOrchestratorFirst(entries));
  }

  // Tier 4: Orchestrator-grouped thread hierarchy across ALL sections.
  // Shelf orchestrators come from ungrouped; elevated orchestrators live in Pinned, Custom Groups, or Pending.
  const orchestratorEntries = [];
  const orchestratorKeySet = new Set();
  const allOrchEntries = [];
  const allOrchKeySet = new Set();

  function registerOrchestrator(entry, inShelf) {
    const { thread, key } = entry;
    if (!isOrchestratorThread(thread)) return;
    if (key === inboxKey || allOrchKeySet.has(key)) return;
    if (connected && !connected.has(thread.environmentId)) return;
    if (isArchivedThread(thread)) return;
    if (isSettledThread(thread)) return;
    if (isSnoozed(thread)) return;
    allOrchEntries.push(entry);
    allOrchKeySet.add(key);
    if (inShelf) {
      orchestratorEntries.push(entry);
      orchestratorKeySet.add(key);
    }
  }

  for (const entry of ungrouped) {
    registerOrchestrator(entry, true);
  }
  for (const thread of pinnedOut) {
    registerOrchestrator({ key: getKey(thread), thread, section: "pinned" }, false);
  }
  for (const [groupId, entries] of customGroupThreads.entries()) {
    for (const entry of entries) {
      registerOrchestrator({ ...entry, section: customSectionId(groupId) }, false);
    }
  }
  // Pending orchestrators (from pinned, active, working, or allThreads).
  if (pendingSet.size > 0) {
    for (const list of [pinned, active, working, allList]) {
      if (!Array.isArray(list)) continue;
      for (const thread of list) {
        if (!thread) continue;
        const key = getKey(thread);
        if (!pendingSet.has(key)) continue;
        registerOrchestrator({ key, thread, section: "pending" }, false);
      }
    }
  }

  orchestratorEntries.sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread));
  allOrchEntries.sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread));

  const orchByKey = new Map(orchestratorEntries.map((entry) => [entry.key, entry]));
  const allOrchByKey = new Map(allOrchEntries.map((entry) => [entry.key, entry]));
  const allOrchByIdInEnv = new Map(
    allOrchEntries.map((entry) => [`${entry.thread.environmentId}:${entry.thread.id}`, entry]),
  );
  const primaryOrchByProject = new Map();
  // Prefer shelf orchestrators, then elevated orchestrators (each sorted newest-first) for same-project nesting.
  for (const entry of [...orchestratorEntries, ...allOrchEntries]) {
    const projectId = entry.thread.projectId;
    if (projectId != null && projectId !== "" && !primaryOrchByProject.has(projectId)) {
      primaryOrchByProject.set(projectId, entry);
    }
  }

  const ungroupedByKey = new Map(
    ungrouped.map((entry) => [`${entry.thread.environmentId}:${entry.thread.id}`, entry]),
  );
  const childrenByOrchKey = new Map(allOrchEntries.map((entry) => [entry.key, []]));
  const nestedChildKeys = new Set();

  function findLineageOrchestrator(thread) {
    let cursor = thread;
    for (let depth = 0; depth < 8 && cursor?.lineage?.parentThreadId; depth++) {
      const parentLookupKey = `${cursor.environmentId}:${cursor.lineage.parentThreadId}`;
      const directOrch = allOrchByIdInEnv.get(parentLookupKey);
      if (directOrch) return directOrch;
      const parentEntry = ungroupedByKey.get(parentLookupKey);
      if (!parentEntry) break;
      cursor = parentEntry.thread;
    }
    return null;
  }

  for (const entry of ungrouped) {
    if (allOrchKeySet.has(entry.key)) continue;
    let owner = findLineageOrchestrator(entry.thread);
    if (!owner && entry.thread.projectId != null && entry.thread.projectId !== "") {
      owner = primaryOrchByProject.get(entry.thread.projectId) ?? null;
    }
    if (owner) {
      childrenByOrchKey.get(owner.key).push(
        isSubagentThread(entry.thread) ? { ...entry, isSubagent: true } : entry,
      );
      nestedChildKeys.add(entry.key);
    }
  }

  // Nest active, unsettled direct delegate_task subthreads from threadShellsAtom
  // one level deep underneath their parent orchestrator row (in any section).
  const seenSubagentKeys = new Set();
  for (const thread of allList) {
    if (!thread) continue;
    const key = getKey(thread);
    if (
      key === inboxKey ||
      pendingSet.has(key) ||
      pinnedKeys.has(key) ||
      customAssignedKeys.has(key) ||
      settledKeys.has(key) ||
      allOrchKeySet.has(key) ||
      nestedChildKeys.has(key) ||
      seenSubagentKeys.has(key)
    ) {
      continue;
    }
    if (!isSubagentThread(thread)) continue;
    if (connected && !connected.has(thread.environmentId)) continue;
    if (isArchivedThread(thread)) continue;
    if (isSettledThread(thread)) continue;
    if (isSnoozed(thread)) continue;
    const parentLookupKeys = getDirectParentLookupKeys(thread);
    if (!parentLookupKeys.length) continue;
    let owner = null;
    for (const parentKey of parentLookupKeys) {
      owner = allOrchByIdInEnv.get(parentKey) ?? allOrchByKey.get(parentKey) ?? null;
      if (owner) break;
    }
    if (!owner) continue;
    seenSubagentKeys.add(key);
    childrenByOrchKey.get(owner.key).push({
      key,
      thread,
      section: "active",
      isSubagent: true,
    });
    nestedChildKeys.add(key);
  }

  function buildOrchestratorGroup(entry) {
    const children = childrenByOrchKey
      .get(entry.key)
      .sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread));
    const expanded = orchestratorExpanded[entry.key] === true;
    const visibleChildren = expanded
      ? children
      : children.filter((child) => shownInView(child.key, routeKey));
    return {
      key: entry.key,
      thread: entry.thread,
      section: entry.section,
      children,
      visibleChildren,
      expanded,
    };
  }

  const orchestratorGroupsByKey = new Map();
  for (const entry of allOrchEntries) {
    orchestratorGroupsByKey.set(entry.key, buildOrchestratorGroup(entry));
  }
  const orchestratorGroups = orchestratorEntries.map((entry) => orchestratorGroupsByKey.get(entry.key));

  const claimedKeys = new Set([
    ...(inboxKey ? [inboxKey] : []),
    ...pendingSet,
    ...pinnedKeys,
    ...customAssignedKeys,
    ...orchestratorKeySet,
    ...nestedChildKeys,
  ]);

  const remainingActive = sortThreadsOrchestratorFirst(
    active.filter((thread) => !claimedKeys.has(getKey(thread))),
  );
  const remainingWorking = sortThreadsOrchestratorFirst(
    working.filter((thread) => !claimedKeys.has(getKey(thread))),
  );

  return {
    inboxThread,
    inboxKey,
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
}

// Drag-and-drop state for sections and threads.
let draggedSection = null;
let draggedThread = null;

function clearDropMarks() {
  if (typeof document === "undefined") return;
  for (const node of document.querySelectorAll("[data-t3-section-drop]")) {
    node.removeAttribute("data-t3-section-drop");
  }
  for (const node of document.querySelectorAll("[data-t3-thread-drop]")) {
    node.removeAttribute("data-t3-thread-drop");
  }
}

function dropsAfter(event) {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY > bounds.top + bounds.height / 2;
}

function hasDragType(event, type) {
  const types = event?.dataTransfer?.types;
  if (!types) return false;
  return typeof types.includes === "function" ? types.includes(type) : Array.from(types).includes(type);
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
function revealStuckHeader(event) {
  if (event.target?.closest?.(".t3-section-actions, .t3-custom-group-input")) return;
  const header = event.currentTarget.closest("li");
  if (!header?.classList?.contains?.("t3-section-sticky")) return;
  const scroller = scrollParent(header);
  if (!scroller) return;
  const previous = header.previousElementSibling;
  const flowTop = previous ? previous.getBoundingClientRect().bottom + 1
    : header.parentElement.getBoundingClientRect().top;
  const offset = flowTop - header.getBoundingClientRect().top;
  if (Math.abs(offset) < 2) return;
  event.preventDefault();
  event.stopPropagation();
  scroller.scrollBy({ top: offset, behavior: "smooth" });
}

export function threadDragWrap(jsx, threadKey, child, extraProps = {}) {
  return jsx("div", {
    className: extraProps.className ? `t3-thread-drag ${extraProps.className}` : "t3-thread-drag",
    "data-t3-thread-key": threadKey,
    draggable: true,
    onDragStart: (event) => {
      draggedThread = threadKey;
      draggedSection = null;
      event.dataTransfer?.setData(threadDragType, threadKey);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => {
      draggedThread = null;
      clearDropMarks();
    },
    children: child,
  });
}

function makeThreadDropHandlers(groupId) {
  return {
    onDragOver: (event) => {
      if (!draggedThread && !hasDragType(event, threadDragType)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      if (event.currentTarget.dataset.t3ThreadDrop !== "into") {
        clearDropMarks();
        event.currentTarget.dataset.t3ThreadDrop = "into";
      }
    },
    onDragLeave: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        event.currentTarget.removeAttribute("data-t3-thread-drop");
      }
    },
    onDrop: (event) => {
      if (!draggedThread && !hasDragType(event, threadDragType)) return;
      const key = event.dataTransfer?.getData(threadDragType) || draggedThread;
      if (key) {
        event.preventDefault();
        if (groupId) assignThreadToCustomGroup(key, groupId);
        else unassignThreadFromCustomGroup(key);
      }
      draggedThread = null;
      clearDropMarks();
    },
  };
}

export function customGroupThreadRow(jsx, threadKey, child, groupId, {
  compact = false,
  originalTitle = undefined,
} = {}) {
  return jsx("li", {
    className: compact ? "list-none t3-custom-thread-row t3-compact-row" : "list-none t3-custom-thread-row",
    "data-t3-custom-group-id": groupId,
    "data-t3-compact": compact ? "true" : "false",
    ...makeThreadDropHandlers(groupId),
    children: threadDragWrap(jsx, threadKey, [
      jsx("div", {
        className: "t3-custom-thread-main",
        title: originalTitle || undefined,
        children: child,
      }, "main"),
      jsx("button", {
        type: "button",
        className: "t3-section-action-btn t3-custom-thread-unassign",
        title: "Remove from custom group",
        "aria-label": "Remove from custom group",
        "data-t3-unassign-thread": threadKey,
        onClick: (event) => {
          event.stopPropagation();
          event.currentTarget?.blur?.();
          unassignThreadFromCustomGroup(threadKey);
        },
        children: "×",
      }, "unassign"),
    ]),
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

function isInboxStatusActive(thread, hasPending) {
  if (hasPending) return true;
  if (thread?.unread === true || thread?.hasUnread === true) return true;
  const status = thread?.status ?? thread?.sessionStatus ?? thread?.source?.status ?? "";
  if (typeof status === "string" && /^(working|running|active|streaming|pending|busy)$/i.test(status)) {
    return true;
  }
  if (thread?.isWorking === true || thread?.isRunning === true || thread?.source?.pendingRuntimeRequest) {
    return true;
  }
  return false;
}

// Permanent minimal single-line Inbox row pinned at the very top of the sidebar under Search.
export function inboxTopRow(jsx, thread, {
  key,
  current = false,
  hasPending = false,
  onActivate = () => {},
} = {}) {
  const showDot = isInboxStatusActive(thread, hasPending);
  return jsx("li", {
    className: "list-none t3-inbox-row",
    "data-t3-inbox-row": "true",
    "data-t3-thread-key": key,
    "data-thread-selection-safe": true,
    children: jsx("button", {
      type: "button",
      className: current ? "t3-inbox-btn t3-inbox-btn-active" : "t3-inbox-btn",
      "data-sidebar-row": `inbox:${key}`,
      "aria-current": current ? "page" : undefined,
      title: "Inbox",
      onClick: (event) => {
        event.currentTarget?.blur?.();
        onActivate(thread);
      },
      children: [
        jsx("svg", {
          className: "t3-inbox-icon",
          viewBox: "0 0 24 24",
          width: 15,
          height: 15,
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.8,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": true,
          children: [
            jsx("polyline", { points: "22 12 16 12 14 15 10 15 8 12 2 12" }, "tray"),
            jsx("path", {
              d: "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
            }, "box"),
          ],
        }, "icon"),
        jsx("span", { className: "t3-inbox-label", children: "Inbox" }, "label"),
        showDot
          ? jsx("span", {
              className: hasPending ? "t3-inbox-status-dot t3-inbox-status-pending" : "t3-inbox-status-dot",
              "aria-label": hasPending ? "Needs input" : "Active",
            }, "dot")
          : null,
      ],
    }, "btn"),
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

export function orchestratorParentRow(jsx, orchestratorKey, child, {
  expanded = false,
  childCount = 0,
  originalTitle = undefined,
  customGroupId = null,
  compact = true,
} = {}) {
  const count = Number(childCount) > 0 ? Number(childCount) : 0;
  const hasChildren = count > 0;
  const unit = count === 1 ? "child thread" : "child threads";
  const label = expanded ? `Collapse ${count} ${unit}` : `Expand ${count} ${unit}`;
  const mainNode = jsx("div", {
    className: "t3-orchestrator-main",
    title: originalTitle || undefined,
    children: child,
  }, "main");
  const toggleBtn = hasChildren
    ? jsx("button", {
        type: "button",
        className: "t3-orchestrator-toggle",
        "aria-expanded": expanded,
        "aria-label": label,
        title: label,
        onClick: (event) => {
          event.stopPropagation();
          event.currentTarget?.blur?.();
          toggleOrchestratorGroup(orchestratorKey);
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
      }, "toggle")
    : null;
  const unassignBtn = customGroupId
    ? jsx("button", {
        type: "button",
        className: "t3-section-action-btn t3-custom-thread-unassign",
        title: "Remove from custom group",
        "aria-label": "Remove from custom group",
        "data-t3-unassign-thread": orchestratorKey,
        onClick: (event) => {
          event.stopPropagation();
          event.currentTarget?.blur?.();
          unassignThreadFromCustomGroup(orchestratorKey);
        },
        children: "×",
      }, "unassign")
    : null;
  const parts = [toggleBtn, mainNode, unassignBtn].filter(Boolean);
  const content = parts.length === 1 ? parts[0] : parts;
  const rowClasses = [
    "list-none",
    "t3-orchestrator-row",
    compact ? "t3-compact-row" : "",
    hasChildren ? "t3-orchestrator-has-children" : "",
    customGroupId ? "t3-custom-thread-row" : "",
  ].filter(Boolean).join(" ");
  return jsx("li", {
    className: rowClasses,
    "data-t3-orchestrator-key": orchestratorKey,
    "data-t3-orchestrator-expanded": expanded ? "true" : "false",
    "data-t3-has-children": hasChildren ? "true" : "false",
    "data-t3-compact": compact ? "true" : "false",
    ...(customGroupId ? { "data-t3-custom-group-id": customGroupId, ...makeThreadDropHandlers(customGroupId) } : {}),
    children: threadDragWrap(jsx, orchestratorKey, content),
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
} = {}) {
  const rowContent = isSubagent
    ? [
        jsx("span", {
          className: "t3-subagent-badge",
          "aria-label": "Subagent",
          title: "Active subagent",
          children: "sub",
        }, "badge"),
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
  ].filter(Boolean).join(" ");
  return jsx("li", {
    className: rowClasses,
    "data-t3-orchestrator-parent": orchestratorKey,
    "data-t3-compact": compact ? "true" : "false",
    title: !isSubagent && originalTitle ? originalTitle : undefined,
    ...(isSubagent ? { "data-t3-subagent": "true" } : {}),
    children: threadDragWrap(jsx, childKey, rowContent),
  }, `orch-child:${orchestratorKey}:${childKey}`);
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

export function CustomGroupCreator({ React, jsx }) {
  const [creating, setCreating] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const [compact, setCompact] = React.useState(false);
  const anchorRef = React.useRef(null);

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    let mountedEl = null;
    let observer = null;

    const findFooterMenu = () => {
      const scope = anchorRef.current?.closest?.('[data-slot="sidebar"], [data-app-sidebar], aside') ?? document;
      return scope.querySelector('[data-slot="sidebar-footer"] [data-sidebar="menu"], [data-sidebar="footer"] [data-sidebar="menu"]');
    };

    const mountButton = () => {
      const menu = findFooterMenu();
      if (!menu) return false;
      if (menu.querySelector('[data-t3-footer-new-group="true"]')) return true;
      mountedEl = createFooterNewGroupButton(document, () => setCreating(true));
      menu.appendChild(mountedEl);
      return true;
    };

    if (!mountButton() && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        if (mountButton()) {
          observer?.disconnect();
          observer = null;
        }
      });
      observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
    }

    return () => {
      observer?.disconnect();
      if (mountedEl?.parentNode) mountedEl.parentNode.removeChild(mountedEl);
    };
  }, []);

  const close = () => {
    setDraft("");
    setCompact(false);
    setCreating(false);
  };

  const submit = () => {
    if (draft.trim()) createCustomGroup(draft, { compact });
    close();
  };

  return jsx("li", {
    ref: anchorRef,
    className: "list-none t3-custom-group-creator-anchor",
    "data-thread-selection-safe": true,
    "aria-hidden": !creating || undefined,
    children: creating
      ? jsx("div", {
          className: "t3-custom-group-modal-backdrop",
          onClick: (event) => {
            if (event.target === event.currentTarget) close();
          },
          children: jsx("div", {
            className: "t3-custom-group-modal",
            role: "dialog",
            "aria-modal": true,
            "aria-label": "New group",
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
        })
      : null,
  });
}

export function customGroupCreatorRow(jsx, React) {
  return jsx(CustomGroupCreator, { React, jsx }, "t3-custom-group-creator");
}

function compactToggleIcon(jsx, compact) {
  return jsx("svg", {
    className: "t3-section-compact-icon",
    "data-compact": compact ? "true" : "false",
    viewBox: "0 0 16 16",
    width: 12,
    height: 12,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round",
    "aria-hidden": true,
    children: compact
      ? [
          jsx("path", { d: "M2.5 5h11" }, "line1"),
          jsx("path", { d: "M2.5 11h11" }, "line2"),
        ]
      : [
          jsx("path", { d: "M2.5 4h11" }, "line1"),
          jsx("path", { d: "M2.5 8h11" }, "line2"),
          jsx("path", { d: "M2.5 12h11" }, "line3"),
        ],
  }, "icon");
}

function sectionActionButtons(jsx, id) {
  const locked = LOCKED_TOP_SECTIONS.includes(id);
  const pinned = !locked && isGroupPinned(id);
  const compact = isSectionCompact(id);
  const customId = parseCustomGroupId(id);
  const compactLabel = compact ? "Disable compact mode" : "Enable compact mode";
  const buttons = [
    jsx("button", {
      type: "button",
      className: compact
        ? "t3-section-action-btn t3-section-compact-btn t3-section-compact-active"
        : "t3-section-action-btn t3-section-compact-btn",
      "data-t3-group-compact": id,
      "data-compact": compact ? "true" : "false",
      "aria-pressed": compact,
      "aria-label": compactLabel,
      title: compactLabel,
      onClick: (event) => {
        event.stopPropagation();
        event.currentTarget?.blur?.();
        toggleSectionCompact(id);
      },
      children: compactToggleIcon(jsx, compact),
    }, "compact"),
  ];
  if (!locked) {
    buttons.push(
      jsx("button", {
        type: "button",
        className: "t3-section-action-btn",
        "data-t3-group-pin": id,
        "aria-pressed": pinned,
        "aria-label": pinned ? "Unpin group" : "Pin group",
        title: pinned ? "Unpin group" : "Pin group",
        onClick: (event) => {
          event.stopPropagation();
          event.currentTarget?.blur?.();
          toggleGroupPin(id);
        },
        children: pinned ? "★" : "☆",
      }, "pin"),
    );
  }
  if (customId) {
    const current = state.customGroups.groups.find((g) => g.id === customId);
    buttons.push(
      jsx("button", {
        type: "button",
        className: "t3-section-action-btn",
        "data-t3-group-rename": customId,
        "aria-label": "Rename group",
        title: "Rename group",
        onClick: (event) => {
          event.stopPropagation();
          event.currentTarget?.blur?.();
          const nextName = globalThis.prompt?.("Rename group", current?.name ?? "");
          if (nextName && nextName.trim()) renameCustomGroup(customId, nextName);
        },
        children: "✎",
      }, "rename"),
      jsx("button", {
        type: "button",
        className: "t3-section-action-btn",
        "data-t3-group-delete": customId,
        "aria-label": "Delete group",
        title: "Delete group",
        onClick: (event) => {
          event.stopPropagation();
          event.currentTarget?.blur?.();
          deleteCustomGroup(customId);
        },
        children: "×",
      }, "delete"),
    );
  }
  return jsx("span", {
    className: "t3-section-actions",
    "data-pinned": pinned ? "true" : "false",
    "data-compact": compact ? "true" : "false",
    children: buttons,
  }, "actions");
}

export function sectionDragWrap(jsx, id, child) {
  const locked = LOCKED_TOP_SECTIONS.includes(id);
  const customId = parseCustomGroupId(id);
  const canAcceptThreadDrop = Boolean(customId) || id === "everything" || id === "orchestrators";
  return jsx("div", {
    className: "t3-section-drag",
    "data-t3-section": id,
    "data-t3-section-pinned": isGroupPinned(id) ? "true" : "false",
    "data-t3-section-compact": isSectionCompact(id) ? "true" : "false",
    draggable: !locked,
    title: locked ? undefined : "Drag to reorder sections",
    onClickCapture: revealStuckHeader,
    onDragStart: (event) => {
      if (locked) {
        event.preventDefault();
        return;
      }
      draggedSection = id;
      draggedThread = null;
      event.dataTransfer?.setData(sectionDragType, id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    },
    onDragOver: (event) => {
      if (canAcceptThreadDrop && (draggedThread || hasDragType(event, threadDragType))) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        if (event.currentTarget.dataset.t3ThreadDrop !== "into") {
          clearDropMarks();
          event.currentTarget.dataset.t3ThreadDrop = "into";
        }
        return;
      }
      if (locked || !draggedSection || draggedSection === id || !hasDragType(event, sectionDragType)) return;
      if (isGroupPinned(draggedSection) !== isGroupPinned(id)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const side = dropsAfter(event) ? "after" : "before";
      if (event.currentTarget.dataset.t3SectionDrop !== side) {
        clearDropMarks();
        event.currentTarget.dataset.t3SectionDrop = side;
      }
    },
    onDragLeave: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        event.currentTarget.removeAttribute("data-t3-section-drop");
        event.currentTarget.removeAttribute("data-t3-thread-drop");
      }
    },
    onDrop: (event) => {
      if (canAcceptThreadDrop && (draggedThread || hasDragType(event, threadDragType))) {
        const key = event.dataTransfer?.getData(threadDragType) || draggedThread;
        if (key) {
          event.preventDefault();
          if (customId) assignThreadToCustomGroup(key, customId);
          else unassignThreadFromCustomGroup(key);
        }
        draggedThread = null;
        clearDropMarks();
        return;
      }
      if (locked || !draggedSection || event.dataTransfer?.getData(sectionDragType) !== draggedSection) return;
      event.preventDefault();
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

// A collapsed section keeps the open chat and every chat that a pane shows.
export function shownInView(key, routeKey) {
  return key === routeKey || state.open.has(key);
}

// Pinned rows get their own section above "Everything else". The headers are list
// entries, so the native row loop renders every row in its usual way.
export function pinnedSection(items, pinnedHeader, pinnedExpanded, everythingHeader, everythingExpanded, routeKey) {
  const pinned = items.filter((item) => item.section === "pinned");
  const rest = everythingRows(items.filter((item) => item.section !== "pinned"), everythingExpanded, routeKey);
  const header = (element) => ({ kind: "trial-header", element });
  return [
    ...(pinned.length ? [header(pinnedHeader)] : []),
    ...(pinnedExpanded ? pinned : pinned.filter((item) => item.kind === "thread" && shownInView(item.key, routeKey))),
    header(everythingHeader),
    ...rest,
  ];
}

// Collapsing "Everything else" hides its rows except the open chat.
export function everythingRows(items, expanded, routeKey) {
  if (expanded) return items;
  let inShelves = false;
  return items.filter((item) => {
    if (item.kind !== "thread" && item.kind !== "group" && shelfMarkers.has(item.marker)) inShelves = true;
    return inShelves || (item.kind === "thread" && shownInView(item.key, routeKey));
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

function wrapNativeThreadRow(React, element, { compact = false } = {}) {
  if (typeof React?.createElement !== "function") return element;
  const threadKey = extractThreadKeyFromRow(element);
  if (!threadKey) return element;
  const title = typeof element?.props?.thread?.title === "string" && element.props.thread.title
    ? element.props.thread.title
    : undefined;
  return React.createElement(
    "li",
    {
      key: element.key,
      className: compact ? "list-none t3-thread-drag-host t3-compact-row" : "list-none t3-thread-drag-host",
      "data-t3-thread-key": threadKey,
      "data-t3-compact": compact ? "true" : "false",
      ...(compact && title ? { title } : {}),
      draggable: true,
      onDragStart: (event) => {
        draggedThread = threadKey;
        draggedSection = null;
        event.dataTransfer?.setData(threadDragType, threadKey);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      },
      onDragEnd: () => {
        draggedThread = null;
        clearDropMarks();
      },
    },
    element,
  );
}

// Arrange the sidebar list by section.
// Priority invariants:
// - pending always stays at the very top.
// - pinned always stays right below pending.
// - pinned groups stick at the top of the group list above unpinned groups.
// - Only locked top sections and pinned groups stick to the top of the scroll container,
//   using --t3-sticky-top-index so arbitrarily many pinned headers work without a hardcoded cap.
// - Unpinned sections flow normally without bottom-sticking or mt-auto gaps.
export function orderSidebarSections(
  React,
  children,
  order = state.order,
  pinnedGroups = state.pinnedGroups,
  customGroups = state.customGroups.groups,
  compactSections = state.compactSections,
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
    const id = sectionIdFromHeaderKey(element.key);
    if (id) {
      current = id;
      if (!sections.has(id)) sections.set(id, []);
    }
    if (settledMore(element)) sections.get("settled")?.push(element);
    else if (current) sections.get(current).push(element);
    else lead.push(element);
  }
  const result = inboxEl ? [inboxEl, ...lead] : [...lead];
  let stickyTopIndex = 0;
  let renderedSectionCount = 0;
  for (const id of effectiveOrder) {
    const items = sections.get(id);
    if (!items?.length) continue;
    const [header, ...rows] = items;
    const isCompact = isSectionCompact(id, compactSections);
    const wrappedRows = rows.map((row) => wrapNativeThreadRow(React, row, { compact: isCompact }));
    if (sectionIdFromHeaderKey(header.key) !== id) {
      result.push(header, ...wrappedRows);
      continue;
    }
    const isFirstSection = renderedSectionCount === 0;
    renderedSectionCount += 1;
    const isPinned = pinnedSet.has(id);
    const isTopSticky = LOCKED_TOP_SECTIONS.includes(id) || isPinned;
    const className = [
      withoutAuto(header.props.className),
      "t3-section-header",
      isFirstSection ? "t3-section-first" : "",
      isTopSticky ? "t3-section-sticky" : "",
      isPinned ? "t3-section-pinned" : "",
      isTopSticky ? `t3-sticky-top-${stickyTopIndex}` : "",
    ].filter(Boolean).join(" ");
    const nextStyle = { ...(header.props.style ?? {}) };
    if (isTopSticky) {
      nextStyle["--t3-sticky-top-index"] = stickyTopIndex;
      if (inboxEl) nextStyle["--t3-inbox-offset"] = "var(--t3-inbox-height, 2.25rem)";
      else delete nextStyle["--t3-inbox-offset"];
      stickyTopIndex += 1;
    } else {
      delete nextStyle["--t3-sticky-top-index"];
      delete nextStyle["--t3-inbox-offset"];
    }
    const extraProps = {
      className,
      style: Object.keys(nextStyle).length > 0 ? nextStyle : undefined,
      "data-t3-section-compact": isCompact ? "true" : "false",
      ...(isPinned ? { "data-t3-section-pinned": "true" } : {}),
    };
    result.push(React.cloneElement(header, extraProps), ...wrappedRows);
  }
  result.push(...trail);
  return result;
}
