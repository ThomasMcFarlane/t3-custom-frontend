// Sidebar section order, pinned groups, custom drag-and-drop groups,
// orchestrator hierarchy, and collapse state.
export const orderKey = "t3code:sidebar:section-order:v1";
export const expandedKey = "t3code:sidebar:section-expanded:v1";
export const pinnedGroupsKey = "t3code:sidebar:pinned-groups:v1";
export const customGroupsKey = "t3code:sidebar:custom-groups:v1";
export const orchestratorGroupsKey = "t3code:sidebar:orchestrator-groups:v1";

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

// Custom named groups CRUD and thread assignment overrides.
export function createCustomGroup(name) {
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
  update({ customGroups, order });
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
  update({ customGroups: { groups, assignments }, order, pinnedGroups });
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

// Orchestrator detection and deterministic date descending sorting.
export function isOrchestratorThread(thread) {
  return typeof thread?.title === "string" && ORCHESTRATOR_TITLE_RE.test(thread.title.trim());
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
// 1. Pending (needs input) ALWAYS stays at the top (excluded from all other groups).
// 2. Pinned threads ALWAYS stay right below pending (excluded from custom groups & orchestrators).
// 3. Custom group assignments take priority over default sections & orchestrator grouping.
// 4. Orchestrator threads group non-pending, non-pinned, non-custom-assigned threads
//    of the same project (plus lineage children) underneath in date descending order.
// 5. Within every group/section, orchestrator threads sit at the top followed by date descending.
export function partitionSidebarThreads({
  pinned = [],
  active = [],
  working = [],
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
  const settledKeys = new Set(
    (Array.isArray(settled) ? settled : []).filter(Boolean).map(getKey),
  );
  const connected = connectedEnvironmentIds ? new Set(connectedEnvironmentIds) : null;
  const groups = Array.isArray(customGroups?.groups) ? customGroups.groups : [];
  const assignments = customGroups?.assignments && typeof customGroups.assignments === "object"
    ? customGroups.assignments
    : {};
  const validGroupIds = new Set(groups.map((g) => g.id));

  // Tier 2: Pinned threads (excluding pending), sorted orchestrators first then date desc.
  const pinnedOut = sortThreadsOrchestratorFirst(
    pinned.filter((thread) => !pendingSet.has(getKey(thread))),
  );
  const pinnedKeys = new Set(pinnedOut.map(getKey));

  // Collect remaining non-pending, non-pinned active/working threads.
  const pool = [];
  const seenPool = new Set();
  for (const [section, list] of [["active", active], ["working", working]]) {
    for (const thread of list) {
      const key = getKey(thread);
      if (pendingSet.has(key) || pinnedKeys.has(key) || seenPool.has(key)) continue;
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

  // Tier 4: Orchestrator-grouped thread hierarchy for remaining threads.
  const orchestratorEntries = [];
  const orchestratorKeySet = new Set();
  for (const entry of ungrouped) {
    const { thread, key } = entry;
    if (!isOrchestratorThread(thread)) continue;
    if (connected && !connected.has(thread.environmentId)) continue;
    if (isArchivedThread(thread)) continue;
    if (isSettledThread(thread)) continue;
    if (isSnoozed(thread)) continue;
    orchestratorEntries.push(entry);
    orchestratorKeySet.add(key);
  }
  orchestratorEntries.sort((a, b) => threadTimestamp(b.thread) - threadTimestamp(a.thread));

  const orchByKey = new Map(orchestratorEntries.map((entry) => [entry.key, entry]));
  const orchByIdInEnv = new Map(
    orchestratorEntries.map((entry) => [`${entry.thread.environmentId}:${entry.thread.id}`, entry]),
  );
  const primaryOrchByProject = new Map();
  for (const entry of orchestratorEntries) {
    const projectId = entry.thread.projectId;
    if (projectId != null && projectId !== "" && !primaryOrchByProject.has(projectId)) {
      primaryOrchByProject.set(projectId, entry);
    }
  }

  const ungroupedByKey = new Map(
    ungrouped.map((entry) => [`${entry.thread.environmentId}:${entry.thread.id}`, entry]),
  );
  const childrenByOrchKey = new Map(orchestratorEntries.map((entry) => [entry.key, []]));
  const nestedChildKeys = new Set();

  function findLineageOrchestrator(thread) {
    let cursor = thread;
    for (let depth = 0; depth < 8 && cursor?.lineage?.parentThreadId; depth++) {
      const parentLookupKey = `${cursor.environmentId}:${cursor.lineage.parentThreadId}`;
      const directOrch = orchByIdInEnv.get(parentLookupKey);
      if (directOrch) return directOrch;
      const parentEntry = ungroupedByKey.get(parentLookupKey);
      if (!parentEntry) break;
      cursor = parentEntry.thread;
    }
    return null;
  }

  for (const entry of ungrouped) {
    if (orchestratorKeySet.has(entry.key)) continue;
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
  // one level deep underneath their parent orchestrator row.
  const seenSubagentKeys = new Set();
  for (const thread of Array.isArray(allThreads) ? allThreads : []) {
    if (!thread) continue;
    const key = getKey(thread);
    if (
      pendingSet.has(key) ||
      pinnedKeys.has(key) ||
      customAssignedKeys.has(key) ||
      settledKeys.has(key) ||
      orchestratorKeySet.has(key) ||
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
      owner = orchByIdInEnv.get(parentKey) ?? orchByKey.get(parentKey) ?? null;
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

  const orchestratorGroups = orchestratorEntries.map((entry) => {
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
  });

  const claimedKeys = new Set([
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
    pinned: pinnedOut,
    customGroupThreads,
    orchestratorGroups,
    orchestrators: orchByKey,
    active: remainingActive,
    working: remainingWorking,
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

export function customGroupThreadRow(jsx, threadKey, child, groupId) {
  return jsx("li", {
    className: "list-none t3-custom-thread-row",
    "data-t3-custom-group-id": groupId,
    ...makeThreadDropHandlers(groupId),
    children: threadDragWrap(jsx, threadKey, [
      jsx("div", { className: "t3-custom-thread-main", children: child }, "main"),
      jsx("button", {
        type: "button",
        className: "t3-section-action-btn t3-custom-thread-unassign",
        title: "Remove from custom group",
        "aria-label": "Remove from custom group",
        "data-t3-unassign-thread": threadKey,
        onClick: (event) => {
          event.stopPropagation();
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

// Single-line resting card layout for orchestrator parent rows:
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

export function orchestratorParentRow(jsx, orchestratorKey, child, { expanded, childCount = 0 } = {}) {
  const count = Number(childCount) > 0 ? Number(childCount) : 0;
  const hasChildren = count > 0;
  const unit = count === 1 ? "child thread" : "child threads";
  const label = expanded ? `Collapse ${count} ${unit}` : `Expand ${count} ${unit}`;
  const content = hasChildren
    ? [
        jsx("button", {
          type: "button",
          className: "t3-orchestrator-toggle",
          "aria-expanded": expanded,
          "aria-label": label,
          title: label,
          onClick: (event) => {
            event.stopPropagation();
            toggleOrchestratorGroup(orchestratorKey);
          },
          children: jsx(
            "span",
            { className: "t3-orchestrator-chevron", "aria-hidden": true, children: expanded ? "▾" : "▸" },
            "chev",
          ),
        }, "toggle"),
        jsx("div", { className: "t3-orchestrator-main", children: child }, "main"),
      ]
    : jsx("div", { className: "t3-orchestrator-main", children: child }, "main");
  return jsx("li", {
    className: hasChildren
      ? "list-none t3-orchestrator-row t3-orchestrator-has-children"
      : "list-none t3-orchestrator-row",
    "data-t3-orchestrator-key": orchestratorKey,
    "data-t3-orchestrator-expanded": expanded ? "true" : "false",
    "data-t3-has-children": hasChildren ? "true" : "false",
    children: threadDragWrap(jsx, orchestratorKey, content),
  }, `orch-parent:${orchestratorKey}`);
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

export function orchestratorChildRow(jsx, orchestratorKey, childKey, child, { isSubagent = false } = {}) {
  const rowContent = isSubagent
    ? [
        jsx("span", {
          className: "t3-subagent-badge",
          "aria-label": "Subagent",
          title: "Active subagent",
          children: "sub",
        }, "badge"),
        jsx("div", { className: "t3-orchestrator-main", children: child }, "main"),
      ]
    : child;
  return jsx("li", {
    className: isSubagent ? "list-none t3-orchestrator-child t3-orchestrator-subagent" : "list-none t3-orchestrator-child",
    "data-t3-orchestrator-parent": orchestratorKey,
    ...(isSubagent ? { "data-t3-subagent": "true" } : {}),
    children: threadDragWrap(jsx, childKey, rowContent),
  }, `orch-child:${orchestratorKey}:${childKey}`);
}

export function CustomGroupCreator({ React, jsx }) {
  const [creating, setCreating] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const submit = () => {
    if (draft.trim()) createCustomGroup(draft);
    setDraft("");
    setCreating(false);
  };
  return jsx("li", {
    className: "list-none t3-custom-group-creator",
    "data-thread-selection-safe": true,
    children: creating
      ? jsx("form", {
          className: "t3-custom-group-form",
          onSubmit: (event) => {
            event.preventDefault();
            submit();
          },
          children: [
            jsx("input", {
              type: "text",
              className: "t3-custom-group-input",
              placeholder: "Group name…",
              value: draft,
              autoFocus: true,
              onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key === "Escape") {
                  setDraft("");
                  setCreating(false);
                }
              },
              onBlur: submit,
            }, "input"),
          ],
        })
      : jsx("button", {
          type: "button",
          className: "t3-custom-group-add-btn",
          "data-t3-add-custom-group": "true",
          onClick: () => setCreating(true),
          children: "+ New group",
        }),
  });
}

export function customGroupCreatorRow(jsx, React) {
  return jsx(CustomGroupCreator, { React, jsx }, "t3-custom-group-creator");
}

function sectionActionButtons(jsx, id) {
  if (LOCKED_TOP_SECTIONS.includes(id)) return null;
  const pinned = isGroupPinned(id);
  const customId = parseCustomGroupId(id);
  const buttons = [
    jsx("button", {
      type: "button",
      className: "t3-section-action-btn",
      "data-t3-group-pin": id,
      "aria-pressed": pinned,
      "aria-label": pinned ? "Unpin group" : "Pin group",
      title: pinned ? "Unpin group" : "Pin group",
      onClick: (event) => {
        event.stopPropagation();
        toggleGroupPin(id);
      },
      children: pinned ? "★" : "☆",
    }, "pin"),
  ];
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
          deleteCustomGroup(customId);
        },
        children: "×",
      }, "delete"),
    );
  }
  return jsx("span", {
    className: "t3-section-actions",
    "data-pinned": pinned ? "true" : "false",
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

function wrapNativeThreadRow(React, element) {
  if (typeof React?.createElement !== "function") return element;
  const threadKey = extractThreadKeyFromRow(element);
  if (!threadKey) return element;
  return React.createElement(
    "li",
    {
      key: element.key,
      className: "list-none t3-thread-drag-host",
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
) {
  const effectiveOrder = getEffectiveSectionOrder(order, pinnedGroups, customGroups);
  const pinnedSet = new Set(normalisePinnedGroups(pinnedGroups, customGroups));
  const lead = [];
  const trail = [];
  const sections = new Map(effectiveOrder.map((id) => [id, []]));
  let current = null;
  for (const element of children.flat()) {
    if (!element) continue;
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
  const result = [...lead];
  let stickyTopIndex = 0;
  for (const id of effectiveOrder) {
    const items = sections.get(id);
    if (!items?.length) continue;
    const [header, ...rows] = items;
    const wrappedRows = rows.map((row) => wrapNativeThreadRow(React, row));
    if (sectionIdFromHeaderKey(header.key) !== id) {
      result.push(header, ...wrappedRows);
      continue;
    }
    const isPinned = pinnedSet.has(id);
    const isTopSticky = LOCKED_TOP_SECTIONS.includes(id) || isPinned;
    const className = [
      withoutAuto(header.props.className),
      "t3-section-header",
      isTopSticky ? "t3-section-sticky" : "",
      isPinned ? "t3-section-pinned" : "",
      isTopSticky ? `t3-sticky-top-${stickyTopIndex}` : "",
    ].filter(Boolean).join(" ");
    const nextStyle = { ...(header.props.style ?? {}) };
    if (isTopSticky) {
      nextStyle["--t3-sticky-top-index"] = stickyTopIndex;
      stickyTopIndex += 1;
    } else {
      delete nextStyle["--t3-sticky-top-index"];
    }
    const extraProps = {
      className,
      style: Object.keys(nextStyle).length > 0 ? nextStyle : undefined,
      ...(isPinned ? { "data-t3-section-pinned": "true" } : {}),
    };
    result.push(React.cloneElement(header, extraProps), ...wrappedRows);
  }
  result.push(...trail);
  return result;
}
