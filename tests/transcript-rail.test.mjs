import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  SRC_STEP,
  buildRailModel,
  computeIconPositions,
  computeViewportBand,
  createMarkerCache,
  generateMonogramSvg,
  isSafeIconUrl,
  resolveSeenTransitions,
} from "../src/transcript-rail-core.mjs";
import {
  createComposerMessageListener,
  parseTimelineMarkerMessage,
  subscribeTimelineMarkerEvents,
  WIDGET_PROTOCOL,
} from "../src/t3-composer-bridge.mjs";
import {
  T3TranscriptRail,
  buildProjectLookup,
  buildThreadLookup,
  detectInboxThread,
  faviconLookupKey,
  mapT3RowsToRailEntries,
  resolveProjectIconUrl,
} from "../src/t3-transcript-rail.mjs";
import { createTranscriptRailView } from "../src/transcript-rail-view.mjs";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    dump: () => new Map(store),
  };
}

test("buildRailModel collapses turns, deduplicates project sources to latest, and applies seenIds", () => {
  const entries = [
    {
      id: "r0",
      rowIndex: 0,
      role: "anchor",
      source: {
        sourceId: "ergon",
        label: "Ergon",
        state: "new",
        summary: "Earlier update",
        timestamp: "18:00",
      },
    },
    { id: "r1", rowIndex: 1, role: "user", text: "Check status" },
    { id: "r2", rowIndex: 2, role: "assistant", text: "All checks green." },
    {
      id: "r3",
      rowIndex: 3,
      role: "anchor",
      source: {
        sourceId: "ergon",
        label: "Ergon",
        state: "new",
        summary: "Latest eval at 96.4%",
        timestamp: "18:16",
      },
    },
    {
      id: "r4",
      rowIndex: 4,
      role: "anchor",
      source: {
        sourceId: "cluster",
        label: "Cluster",
        state: "needs",
        summary: "Approve read-only lease",
        timestamp: "18:18",
      },
    },
  ];

  const model = buildRailModel(entries, new Set(["ergon", "cluster"]));
  // r1 + r2 collapse into a single turn, so 4 turns total (r0, r1+r2, r3, r4).
  assert.equal(model.turns.length, 4);
  assert.equal(model.intervals, 3);
  assert.equal(model.turns[1].title, "Check status");
  assert.equal(model.turns[1].reply, "All checks green.");

  // Earlier ergon turn loses its badge; only the latest ergon turn keeps it.
  assert.equal(model.turns[0].source, null);
  assert.equal(model.turns[2].source.sourceId, "ergon");
  // seenIds transitions `new -> seen`, but never downgrades `needs`.
  assert.equal(model.turns[2].source.state, "seen");
  assert.equal(model.turns[3].source.sourceId, "cluster");
  assert.equal(model.turns[3].source.state, "needs");
  assert.equal(model.srcTurns.length, 2);
  assert.equal(model.naturalHeight, Math.max(3 * 8, 2 * SRC_STEP));
});

test("computeIconPositions enforces Ergon v6 bottom-up and top-down collision avoidance", () => {
  assert.deepEqual(computeIconPositions([], 10, 200), []);

  // Well-spaced icons keep proportional positions.
  assert.deepEqual(computeIconPositions([0, 5, 10], 10, 200, 20), [0, 100, 200]);

  // Tightly clustered icons near bottom push upward by minStep=20.
  assert.deepEqual(computeIconPositions([8, 9, 10], 10, 100, 20), [60, 80, 100]);

  // When pushing upward goes negative, clamp first to 0 and push downward.
  assert.deepEqual(computeIconPositions([0, 1, 2, 3], 10, 30, 20), [0, 20, 40, 60]);
});

test("computeViewportBand computes in-view band and activeIndex accurately", () => {
  const turns = [
    { rowIndex: 0 },
    { rowIndex: 3 },
    { rowIndex: 7 },
    { rowIndex: 12 },
    { rowIndex: 15 },
  ];
  const band = computeViewportBand({ firstRow: 4, endRow: 13, firstCurrentRow: 5 }, turns);
  assert.equal(band.bandStart, 1);
  assert.equal(band.bandEnd, 3);
  assert.equal(band.activeIndex, 2);

  assert.deepEqual(computeViewportBand({ firstRow: 0, endRow: 1 }, []), {
    bandStart: 0,
    bandEnd: -1,
    activeIndex: -1,
  });
});

test("resolveSeenTransitions never marks new items seen until userMoved is true", () => {
  const srcTurns = [
    { rowIndex: 2, source: { sourceId: "alpha", state: "new" } },
    { rowIndex: 5, source: { sourceId: "beta", state: "needs" } },
    { rowIndex: 8, source: { sourceId: "gamma", state: "new" } },
    { rowIndex: 10, source: { sourceId: "delta", state: "seen" } },
  ];

  // Auto-scroll / initial load (userMoved = false): zero transitions.
  assert.deepEqual(
    resolveSeenTransitions({ firstRow: 0, endRow: 12 }, srcTurns, false),
    [],
  );

  // User-initiated scroll with row-index bounds.
  assert.deepEqual(
    resolveSeenTransitions({ firstRow: 0, endRow: 7 }, srcTurns, true),
    ["alpha"],
  );

  // User-initiated scroll with viewport geometry respects 120px bottom margin.
  const rowTops = new Map([
    [2, 100], // inside [0, 600 - 120] -> seen
    [8, 520], // below 600 - 120 = 480 -> not yet seen
  ]);
  assert.deepEqual(
    resolveSeenTransitions(
      { firstRow: 0, endRow: 12, viewportTop: 0, viewportBottom: 600, rowTops },
      srcTurns,
      true,
    ),
    ["alpha"],
  );
});

test("createMarkerCache enforces bounded LRU eviction, persistence, and safe iconUrl filtering", () => {
  const storage = createMemoryStorage();
  const cache = createMarkerCache({ storage, storageKey: "test:markers", maxEntries: 2 });

  assert.equal(
    cache.set("env:t1:r1", {
      sourceId: "p1",
      label: "Proj 1",
      state: "new",
      iconUrl: "javascript:alert(1)",
    }),
    true,
  );
  assert.equal(cache.get("env:t1:r1").iconUrl, null);

  cache.set("env:t1:r2", {
    sourceId: "p2",
    label: "Proj 2",
    state: "seen",
    iconUrl: "https://example.com/icon.png",
  });
  // Access r1 to make r2 the least recently used.
  assert.equal(cache.get("env:t1:r1").sourceId, "p1");
  // Insert r3 -> evicts r2.
  cache.set("env:t1:r3", { sourceId: "p3", label: "Proj 3", state: "needs" });

  assert.equal(cache.size(), 2);
  assert.equal(cache.has("env:t1:r2"), false);
  assert.equal(cache.has("env:t1:r1"), true);
  assert.equal(cache.has("env:t1:r3"), true);

  // Hydrate into a fresh cache instance.
  const hydrated = createMarkerCache({ storage, storageKey: "test:markers", maxEntries: 2 });
  assert.equal(hydrated.size(), 2);
  assert.equal(hydrated.get("env:t1:r3").state, "needs");
});

test("parseTimelineMarkerMessage and composer bridge route trusted timeline_marker events", () => {
  assert.equal(parseTimelineMarkerMessage({ protocol: "wrong", type: "timeline_marker", sourceId: "x" }), null);
  const parsed = parseTimelineMarkerMessage({
    protocol: WIDGET_PROTOCOL,
    type: "timeline_marker",
    sourceId: "ergon",
    label: "Ergon Eval",
    state: "new",
    summary: "Accuracy 96.4%",
    timestamp: "18:16 UTC",
    projectKey: "ergondev/ergon",
    iconUrl: "https://example.com/ergon.png",
  });
  assert.equal(parsed.sourceId, "ergon");
  assert.equal(parsed.iconUrl, "https://example.com/ergon.png");

  const fakeFrameWindow = { postMessage() {} };
  const fakeHostEl = {
    dataset: { htmlRenderAttachmentId: "att-42", htmlRenderRowId: "row-9" },
    getAttribute: (name) =>
      name === "data-html-render-attachment-id" ? "att-42" : name === "data-html-render-row-id" ? "row-9" : null,
  };
  const fakeTimelineEl = {
    dataset: { threadFindKey: "hq0:inbox-1" },
    getAttribute: () => "hq0:inbox-1",
  };
  const fakeIframe = {
    contentWindow: fakeFrameWindow,
    sandbox: "allow-scripts",
    closest(selector) {
      if (selector.includes("data-html-render-attachment-id")) return fakeHostEl;
      if (selector.includes("data-thread-find-key")) return fakeTimelineEl;
      return null;
    },
  };
  const fakeDoc = { querySelectorAll: () => [fakeIframe] };
  const fakeWin = {
    location: { origin: "https://t3.local" },
    addEventListener() {},
    removeEventListener() {},
  };

  const received = [];
  const unsub = subscribeTimelineMarkerEvents((payload) => received.push(payload));
  const listener = createComposerMessageListener({ windowImpl: fakeWin, documentImpl: fakeDoc });

  listener.onMessage({
    source: fakeFrameWindow,
    origin: "null",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "timeline_marker",
      sourceId: "ergon",
      label: "Ergon",
      state: "new",
      summary: "Eval complete",
      timestamp: "18:16",
    },
  });
  unsub();

  assert.equal(received.length, 1);
  assert.equal(received[0].attachmentId, "att-42");
  assert.equal(received[0].rowId, "row-9");
  assert.equal(received[0].threadKey, "hq0:inbox-1");
  assert.equal(received[0].marker.sourceId, "ergon");
});

test("mapT3RowsToRailEntries enforces 4-tier attribution on Inbox and ticks-only on normal threads", () => {
  const storage = createMemoryStorage();
  const cache = createMarkerCache({ storage, storageKey: "test:attr" });
  cache.set("hq0:inbox-1:row-html-1", {
    sourceId: "ergondev/ergon",
    label: "Ergon",
    state: "new",
    summary: "Widget marker wins",
    timestamp: "18:16",
    projectKey: "ergondev/ergon",
    iconUrl: "https://example.com/fallback.png",
  });

  const projects = [
    {
      id: "proj-ergon",
      environmentId: "hq0",
      title: "Ergon",
      workspaceRoot: "/repo/ergon",
      faviconPath: "favicon.png",
      repositoryIdentity: { nameWithOwner: "ergondev/ergon", slug: "ergon" },
    },
    {
      id: "proj-fe",
      environmentId: "hq0",
      title: "t3-infinity",
      workspaceRoot: "/repo/fe",
      faviconPath: "favicon.ico",
      repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/t3-infinity", slug: "t3-infinity" },
    },
  ];
  const threadShells = [
    { id: "inbox-1", environmentId: "hq0", title: "Inbox", projectId: "proj-ergon" },
    { id: "t-fe", environmentId: "hq0", title: "Rail work", projectId: "proj-fe" },
    { id: "t-normal", environmentId: "hq0", title: "Normal thread", projectId: "proj-fe" },
  ];
  const attentionEntries = [
    { sourceId: "feed-1", chatKey: "hq0:t-fe", threadId: "t-fe", state: "needs_input", count: 1 },
  ];
  const faviconCache = {
    peek: ({ faviconPath }) =>
      faviconPath === "favicon.png" ? "data:image/png;base64,AAAA" : null,
  };

  const rows = [
    { id: "row-u1", kind: "message", message: { role: "user", text: "Any updates?" } },
    {
      id: "row-html-1",
      kind: "html-render",
      createdAt: "2026-12-22T18:16:00Z",
      htmlRender: { attachmentId: "att-1", title: "Dashboard" },
    },
    {
      id: "row-sent-1",
      kind: "sent-message",
      createdAt: "2026-12-22T18:18:00Z",
      text: "PR ready in t3-thread://v2/hq0/t-fe.",
    },
    {
      id: "row-asst-2",
      kind: "message",
      createdAt: "2026-12-22T18:20:00Z",
      message: { role: "assistant", text: "Build green on ThomasMcFarlane/t3-infinity" },
    },
  ];

  assert.equal(detectInboxThread("hq0:inbox-1", threadShells), true);
  assert.equal(detectInboxThread("hq0:t-normal", threadShells), false);

  // Normal thread: ticks only, zero project sources.
  const normalEntries = mapT3RowsToRailEntries({
    rows,
    threadKey: "hq0:t-normal",
    includeIcons: false,
    markerCache: cache,
    projects,
    threadShells,
    attentionEntries,
    faviconCache,
  });
  assert.equal(normalEntries.every((e) => e.source === null), true);

  // Inbox thread: full 4-tier attribution + favicon priority + widget-attention needs override.
  const inboxEntries = mapT3RowsToRailEntries({
    rows,
    threadKey: "hq0:inbox-1",
    includeIcons: true,
    markerCache: cache,
    projects,
    threadShells,
    attentionEntries,
    faviconCache,
  });
  const model = buildRailModel(inboxEntries);
  assert.equal(model.srcTurns.length, 2);

  // Tier 1 cached marker + T3 faviconCache priority over iconUrl.
  assert.equal(model.srcTurns[0].source.sourceId, "ergondev/ergon");
  assert.equal(model.srcTurns[0].source.summary, "Widget marker wins");
  assert.equal(model.srcTurns[0].source.iconUrl, "data:image/png;base64,AAAA");

  // Tier 3 thread-link/repo-slug inference + deduplication to latest row + Tier 4 widget-attention -> needs.
  assert.equal(model.srcTurns[1].source.sourceId, "ThomasMcFarlane/t3-infinity");
  assert.equal(model.srcTurns[1].source.state, "needs");
  assert.equal(model.srcTurns[1].rowIndex, 3);
});

test("isSafeIconUrl and generateMonogramSvg produce safe deterministic output", () => {
  assert.equal(isSafeIconUrl("https://example.com/a.png"), true);
  assert.equal(isSafeIconUrl("data:image/png;base64,abc"), true);
  assert.equal(isSafeIconUrl("data:image/jpeg;base64,abc"), true);
  assert.equal(isSafeIconUrl("data:image/gif;base64,abc"), true);
  assert.equal(isSafeIconUrl("data:image/avif;base64,abc"), true);
  assert.equal(isSafeIconUrl("/api/assets/favicon.png"), true);
  assert.equal(isSafeIconUrl("blob:http://100.69.199.83:5173/abc-123"), true);
  assert.equal(isSafeIconUrl("//evil.example.com/a.png"), false);
  assert.equal(isSafeIconUrl("javascript:alert(1)"), false);
  assert.equal(isSafeIconUrl("data:text/html;base64,abc"), false);

  const svg1 = generateMonogramSvg("Incident Alerts", 16);
  const svg2 = generateMonogramSvg("Incident Alerts", 16);
  assert.equal(svg1, svg2);
  assert.match(svg1, /^<svg[^>]+width="16"[^>]+>.*>IA<\/text><\/svg>$/);
});

test("mapT3RowsToRailEntries attributes user-role cross-thread agent messages and relaxed Inbox titles (mo-ii35ha)", () => {
  const projects = [
    {
      id: "proj-fe",
      environmentId: "hq0",
      title: "t3-infinity",
      workspaceRoot: "/repo/fe",
      faviconPath: "favicon.png",
      repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/t3-infinity", slug: "t3-infinity" },
    },
    {
      id: "proj-momento",
      environmentId: "hq0",
      title: "Momento",
      workspaceRoot: "/repo/momento",
      faviconPath: "favicon.ico",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/Momento", slug: "Momento" },
    },
  ];
  const threadShells = [
    { id: "inbox-orch", environmentId: "hq0", title: "Inbox Orchestrator", projectId: "proj-fe" },
    { id: "mcp:launch:fe-orch", environmentId: "hq0", title: "t3-custom-frontend Orchestrator", projectId: "proj-fe" },
    { id: "mcp:launch:mo-orch", environmentId: "hq0", title: "Momento Orchestrator", projectId: "proj-momento" },
  ];

  assert.equal(detectInboxThread("hq0:inbox-orch", threadShells), true);
  assert.equal(detectInboxThread("inbox-orch", threadShells), true);
  assert.equal(detectInboxThread("hq0:mcp:launch:fe-orch", threadShells), false);

  const rows = [
    {
      id: "row-u-human",
      kind: "message",
      message: { role: "user", text: "Check status across projects" },
    },
    {
      id: "row-u-agent-1",
      kind: "message",
      createdAt: "2026-12-23T13:15:00Z",
      message: {
        role: "user",
        text: '[T3 Code: the agent in T3 thread "mcp:launch:fe-orch" sent this message, not the user.]\n\nPR #45 merged and live.',
      },
    },
    {
      id: "row-u-agent-2",
      kind: "message",
      createdAt: "2026-12-23T13:20:00Z",
      message: {
        role: "user",
        text: '[T3 Code: the agent in T3 thread "mcp:launch:mo-orch" sent this message, not the user.]\n\nBuilding /embed/panel now.',
      },
    },
  ];

  const entries = mapT3RowsToRailEntries({
    rows,
    threadKey: "hq0:inbox-orch",
    includeIcons: true,
    projects,
    threadShells,
  });
  const model = buildRailModel(entries);

  assert.equal(entries[0].source, null);
  assert.equal(entries[0].role, "user");
  assert.equal(model.srcTurns.length, 2);
  assert.equal(model.srcTurns[0].source.sourceId, "ThomasMcFarlane/t3-infinity");
  assert.equal(model.srcTurns[0].source.summary, "PR #45 merged and live.");
  assert.equal(model.srcTurns[1].source.sourceId, "DynacomSolutions/Momento");
  assert.equal(model.srcTurns[1].source.summary, "Building /embed/panel now.");
});

test("resolveProjectIconUrl supports async resolvedFavicons, workspace-derived slugs, and multi-env fallback (mo-z2zyvl)", () => {
  const projects = [
    {
      id: "proj-mo-hq1",
      environmentId: "hq1",
      title: "Momento",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/Momento",
      faviconPath: null,
    },
    {
      id: "proj-mo-hq0",
      environmentId: "hq0",
      title: "Momento",
      workspaceRoot: "/home/Storage/Projects/repositories/.worktrees/DynacomSolutions/t1/Momento",
      faviconPath: "favicon.png",
    },
  ];
  const lookup = buildProjectLookup(projects);
  assert.equal(lookup.findAll({ projectKey: "DynacomSolutions/Momento" }).length, 2);

  // When hq1 has no cached favicon, falls back to hq0's resolved favicon from atom subscription.
  const resolvedFavicons = new Map([
    [faviconLookupKey(projects[1]), "/api/assets/momento-favicon.png"],
  ]);
  const url = resolveProjectIconUrl({
    source: { sourceId: "DynacomSolutions/Momento", projectKey: "DynacomSolutions/Momento", label: "Momento" },
    projectLookup: lookup,
    faviconCache: { peek: () => null },
    resolvedFavicons,
  });
  assert.equal(url, "/api/assets/momento-favicon.png");

  // Backslash protocol-relative bypass is rejected.
  assert.equal(isSafeIconUrl("/\\evil.example.com/a.png"), false);
  assert.equal(isSafeIconUrl("/api/assets/logo.png"), true);

  // Two projects sharing a title in different orgs never cross-contaminate logos.
  const sameTitleProjects = [
    {
      id: "proj-orga",
      environmentId: "hq0",
      title: "website",
      repositoryIdentity: { nameWithOwner: "OrgA/website" },
      iconUrl: "https://orga.example.com/logo.png",
    },
    {
      id: "proj-orgb",
      environmentId: "hq0",
      title: "website",
      repositoryIdentity: { nameWithOwner: "OrgB/website" },
      faviconPath: "favicon.png",
    },
  ];
  const sameTitleLookup = buildProjectLookup(sameTitleProjects);
  const sameTitleFavicons = new Map([
    [faviconLookupKey(sameTitleProjects[1]), "https://orgb.example.com/cached.png"],
  ]);
  assert.equal(
    resolveProjectIconUrl({
      source: { projectId: "proj-orga", projectKey: "OrgA/website", label: "website" },
      projectLookup: sameTitleLookup,
      faviconCache: { peek: () => null },
      resolvedFavicons: sameTitleFavicons,
    }),
    "https://orga.example.com/logo.png",
  );
  assert.equal(
    resolveProjectIconUrl({
      source: { projectKey: "OrgA/website", label: "website" },
      projectLookup: sameTitleLookup,
      faviconCache: { peek: () => null },
      resolvedFavicons: sameTitleFavicons,
    }),
    "https://orga.example.com/logo.png",
  );
});

test("T3TranscriptRail hydrates faviconCache, subscribes to faviconAtomFamily, updates on late icon arrival, and unsubscribes on unmount (mo-z2zyvl)", () => {
  const states = [];
  const effects = [];
  const cleanups = [];
  let hookIdx = 0;
  let rerenderCount = 0;

  const fakeReact = {
    useState(initial) {
      const idx = hookIdx++;
      if (idx >= states.length) {
        states.push(typeof initial === "function" ? initial() : initial);
      }
      return [
        states[idx],
        (next) => {
          const prev = states[idx];
          const val = typeof next === "function" ? next(prev) : next;
          if (val !== prev) {
            states[idx] = val;
            rerenderCount += 1;
          }
        },
      ];
    },
    useRef(initial) {
      const idx = hookIdx++;
      if (idx >= states.length) states.push({ current: initial });
      return states[idx];
    },
    useMemo(fn) {
      return fn();
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      effects.push({ fn, deps });
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
    useImperativeHandle() {},
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

  let hydrateCalls = 0;
  const faviconCache = {
    hydrate() {
      hydrateCalls += 1;
      return Promise.resolve();
    },
    peek: () => null,
  };

  const listeners = new Map();
  let unsubscribed = 0;
  const atomValues = new Map();
  const faviconAtomFamily = (key) => ({ key });
  const atomRegistry = {
    get(atom) {
      return atomValues.get(atom.key) ?? null;
    },
    subscribe(atom, listener, opts) {
      listeners.set(atom.key, listener);
      if (opts?.immediate) listener(atomValues.get(atom.key) ?? null);
      return () => {
        unsubscribed += 1;
        listeners.delete(atom.key);
      };
    },
  };

  const projects = [
    {
      id: "proj-mo",
      environmentId: "hq0",
      title: "Momento",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/Momento",
      faviconPath: "favicon.png",
    },
  ];
  const threadShells = [
    { id: "inbox-1", environmentId: "hq0", title: "Inbox Orchestrator" },
    { id: "mo-1", environmentId: "hq0", title: "Momento Orchestrator", projectId: "proj-mo" },
  ];
  const rows = [
    {
      kind: "message",
      message: {
        id: "m-1",
        role: "user",
        text: '[T3 Code: the agent in T3 thread "mo-1" sent this message, not the user.]\nStatus update.',
        createdAt: "2026-12-23T20:00:00Z",
      },
    },
  ];

  const renderOnce = () => {
    hookIdx = 0;
    effects.length = 0;
    return T3TranscriptRail({
      React: fakeReact,
      jsx,
      rows,
      threadTitle: "Inbox Orchestrator",
      threadKey: "hq0:inbox-1",
      projectsAtom: { value: projects },
      threadShellsAtom: { value: threadShells },
      useAtomValue: (a) => a.value,
      faviconCache,
      faviconAtomFamily,
      atomRegistry,
      scrollElement: null,
    });
  };

  renderOnce();
  for (const eff of effects) {
    const cleanup = eff.fn();
    if (typeof cleanup === "function") cleanups.push(cleanup);
  }
  assert.equal(hydrateCalls, 1);
  assert.equal(listeners.size, 1);

  // Late icon arrival triggers state bump and resolves icon URL on re-render.
  const [atomKey, listener] = [...listeners.entries()][0];
  atomValues.set(atomKey, "/api/assets/momento-late.png");
  const beforeBump = rerenderCount;
  listener("/api/assets/momento-late.png");
  assert.ok(rerenderCount > beforeBump, "Expected faviconRevision bump on late icon arrival");

  renderOnce();
  const modelState = states.find((s) => s && typeof s === "object" && Array.isArray(s.current?.srcTurns));
  assert.ok(modelState, "Expected modelRef with srcTurns");
  assert.equal(modelState.current.srcTurns[0].source.iconUrl, "/api/assets/momento-late.png");

  // Unmount runs cleanup and releases subscription.
  for (const fn of cleanups) fn();
  assert.equal(unsubscribed, 1);
  assert.equal(listeners.size, 0);
});

test("mapT3RowsToRailEntries isolates same-title projects with real repositoryIdentity.owner/name outside managed paths and rejects unmatched owner/name title fallback (mo-z2zyvl)", () => {
  const projects = [
    {
      id: "proj-a",
      environmentId: "hq0",
      title: "website",
      workspaceRoot: "/srv/a/website",
      faviconPath: null,
      repositoryIdentity: { owner: "orga", name: "website" },
    },
    {
      id: "proj-b",
      environmentId: "hq0",
      title: "website",
      workspaceRoot: "/srv/b/website",
      faviconPath: "favicon.png",
      repositoryIdentity: { owner: "orgb", name: "website" },
    },
  ];
  const threadShells = [
    { id: "inbox-1", environmentId: "hq0", title: "Inbox Orchestrator" },
    { id: "t-a", environmentId: "hq0", title: "OrgA site", projectId: "proj-a" },
    { id: "t-b", environmentId: "hq0", title: "OrgB site", projectId: "proj-b" },
  ];
  const rows = [
    {
      id: "r-a",
      kind: "message",
      createdAt: "2026-12-23T20:00:00Z",
      message: {
        role: "user",
        text: '[T3 Code: the agent in T3 thread "t-a" sent this message, not the user.]\nOrgA deployed.',
      },
    },
    {
      id: "r-b",
      kind: "message",
      createdAt: "2026-12-23T20:05:00Z",
      message: {
        role: "user",
        text: '[T3 Code: the agent in T3 thread "t-b" sent this message, not the user.]\nOrgB deployed.',
      },
    },
  ];
  const resolvedFavicons = new Map([
    [faviconLookupKey(projects[1]), "/api/assets/orgb-favicon.png"],
  ]);

  const entries = mapT3RowsToRailEntries({
    rows,
    threadKey: "hq0:inbox-1",
    includeIcons: true,
    projects,
    threadShells,
    faviconCache: { peek: () => null },
    resolvedFavicons,
  });
  const model = buildRailModel(entries);
  assert.equal(model.srcTurns.length, 2);
  assert.equal(model.srcTurns[0].source.sourceId, "orga/website");
  assert.equal(model.srcTurns[0].source.projectId, "proj-a");
  assert.equal(model.srcTurns[0].source.iconUrl, null);
  assert.equal(model.srcTurns[1].source.sourceId, "orgb/website");
  assert.equal(model.srcTurns[1].source.projectId, "proj-b");
  assert.equal(model.srcTurns[1].source.iconUrl, "/api/assets/orgb-favicon.png");

  // Unmatched explicit owner/name slug never falls back to another org's same-title logo,
  // even when the other project has repositoryIdentity: null (so its projectKey equals its title).
  const onlyOrgB = buildProjectLookup([projects[1]]);
  const unmatchedUrl = resolveProjectIconUrl({
    source: { projectKey: "OrgA/website", sourceId: "OrgA/website", label: "website" },
    projectLookup: onlyOrgB,
    faviconCache: { peek: () => null },
    resolvedFavicons,
  });
  assert.equal(unmatchedUrl, null);

  const identitylessProject = {
    id: "proj-local",
    environmentId: "hq0",
    title: "website",
    workspaceRoot: "/srv/b/website",
    repositoryIdentity: null,
    iconUrl: "https://b.example.com/logo.png",
  };
  const identitylessLookup = buildProjectLookup([identitylessProject]);
  assert.equal(
    resolveProjectIconUrl({
      source: { projectKey: "OrgA/website", sourceId: "OrgA/website", label: "website" },
      projectLookup: identitylessLookup,
      faviconCache: { peek: () => null },
    }),
    null,
  );
  assert.equal(
    resolveProjectIconUrl({
      source: { projectKey: "group/sub/website", sourceId: "group/sub/website", label: "website" },
      projectLookup: identitylessLookup,
      faviconCache: { peek: () => null },
    }),
    null,
  );
});

test("mo-z2zyvl: attributes live cross-thread messages via linkedSender and senderThreadId without text header", () => {
  const projects = [
    {
      id: "proj-momento",
      environmentId: "hq0",
      title: "Momento",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/Momento",
      repositoryIdentity: { owner: "DynacomSolutions", name: "Momento" },
      faviconPath: "favicon.png",
    },
    {
      id: "proj-cluster",
      environmentId: "hq1",
      title: ".cluster",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/.cluster",
      repositoryIdentity: { owner: "DynacomSolutions", name: ".cluster" },
      faviconPath: "favicon.png",
    },
  ];
  const threadShells = [
    { id: "inbox-1", environmentId: "hq0", title: "Inbox", projectId: "proj-inbox" },
    { id: "mcp:launch:momento", environmentId: "hq0", title: "Momento Orchestrator", projectId: "proj-momento" },
    { id: "mcp:launch:cluster", environmentId: "hq1", title: ".cluster Orchestrator", projectId: "proj-cluster" },
  ];
  const faviconCache = {
    peek({ environmentId, cwd }) {
      if (environmentId === "hq0" && cwd.endsWith("/Momento")) return "data:image/png;base64,TU9NRU5UTw==";
      if (environmentId === "hq1" && cwd.endsWith("/.cluster")) return "data:image/png;base64,Q0xVU1RFUg==";
      return null;
    },
  };
  const rows = [
    {
      kind: "message",
      id: "m-human",
      createdAt: "2026-12-24T04:00:00Z",
      message: { role: "user", text: "What is the status?" },
    },
    {
      kind: "message",
      id: "m-linked",
      createdAt: "2026-12-24T04:01:00Z",
      message: {
        role: "user",
        text: "Rollout is synced and healthy.",
        linkedSender: { environmentId: "hq1", threadId: "mcp:launch:cluster" },
      },
    },
    {
      kind: "message",
      id: "m-sender-id",
      createdAt: "2026-12-24T04:02:00Z",
      message: {
        role: "user",
        text: "Widget token auth confirmed.",
        senderThreadId: "mcp:launch:momento",
      },
    },
    {
      kind: "message",
      id: "m-fallback-text",
      createdAt: "2026-12-24T04:03:00Z",
      message: {
        role: "user",
        text: "Update from DynacomSolutions/Momento without shell match.",
        senderThreadId: "unlisted-thread-id",
      },
    },
  ];

  const entries = mapT3RowsToRailEntries({
    rows,
    threadKey: "hq0:inbox-1",
    activeThreadEnvironmentId: "hq0",
    includeIcons: true,
    projects,
    threadShells,
    faviconCache,
  });

  // Human message remains a plain user tick without project icon.
  assert.equal(entries[0].role, "user");
  assert.equal(entries[0].source, null);

  // linkedSender resolves cross-environment sender project and icon.
  assert.equal(entries[1].role, "anchor");
  assert.equal(entries[1].source?.projectId, "proj-cluster");
  assert.equal(entries[1].source?.projectKey, "DynacomSolutions/.cluster");
  assert.equal(entries[1].source?.iconUrl, "data:image/png;base64,Q0xVU1RFUg==");

  // senderThreadId + activeThreadEnvironmentId resolves same-environment sender project and icon.
  assert.equal(entries[2].role, "anchor");
  assert.equal(entries[2].source?.projectId, "proj-momento");
  assert.equal(entries[2].source?.projectKey, "DynacomSolutions/Momento");
  assert.equal(entries[2].source?.iconUrl, "data:image/png;base64,TU9NRU5UTw==");

  // Unknown senderThreadId still allows text org/repo fallback because it is an agent delivery.
  assert.equal(entries[3].role, "anchor");
  assert.equal(entries[3].source?.projectKey, "DynacomSolutions/Momento");
});

test("mo-z2zyvl: detectInboxThread and buildThreadLookup handle string keys, threadId fallback, and reject missing-favicon sentinels", () => {
  const threadShells = [
    {
      id: "mcp:launch:5272931d",
      environmentId: "f3837a5f-1d84-4e86-83e2-67f505c42446",
      title: "Inbox",
      projectId: "proj-inbox",
    },
    {
      threadId: "bare-inbox-2",
      environmentId: "hq1",
      title: "Inbox — Secondary",
      projectId: "proj-inbox",
    },
  ];

  // Non-string threadKey inputs must never match or throw.
  assert.equal(detectInboxThread(new Set(), threadShells), false);
  assert.equal(detectInboxThread(null, threadShells), false);
  assert.equal(detectInboxThread({}, threadShells), false);

  // Scoped and bare string keys resolve Inbox cleanly.
  assert.equal(
    detectInboxThread("f3837a5f-1d84-4e86-83e2-67f505c42446:mcp:launch:5272931d", threadShells),
    true,
  );
  assert.equal(detectInboxThread("mcp:launch:5272931d", threadShells), true);
  assert.equal(detectInboxThread("hq1:bare-inbox-2", threadShells), true);

  // buildThreadLookup supports both thread.id and thread.threadId consistently with detectInboxThread.
  const threadLookup = buildThreadLookup(threadShells);
  assert.equal(
    threadLookup.byKey.get("f3837a5f-1d84-4e86-83e2-67f505c42446:mcp:launch:5272931d")?.title,
    "Inbox",
  );
  assert.equal(threadLookup.byId.get("mcp:launch:5272931d")?.title, "Inbox");
  assert.equal(threadLookup.byKey.get("hq1:bare-inbox-2")?.title, "Inbox — Secondary");
  assert.equal(threadLookup.byId.get("bare-inbox-2")?.title, "Inbox — Secondary");

  // Upstream project-favicon-missing sentinel URLs are rejected so cross-env or monogram fallback works.
  assert.equal(isSafeIconUrl("/api/project-favicon-missing"), false);
  assert.equal(isSafeIconUrl("https://t3.local/assets/project-favicon-missing?v=1"), false);
  assert.equal(isSafeIconUrl("/api/project-favicon/valid.svg"), true);

  const projects = [
    {
      id: "proj-hq0",
      environmentId: "hq0",
      title: "t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
      repositoryIdentity: { owner: "ThomasMcFarlane", name: "t3-infinity" },
      faviconPath: "favicon.png",
    },
    {
      id: "proj-hq1",
      environmentId: "hq1",
      title: "t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
      repositoryIdentity: { owner: "ThomasMcFarlane", name: "t3-infinity" },
      faviconPath: "favicon.png",
    },
  ];
  const lookup = buildProjectLookup(projects);
  const resolvedFavicons = new Map([
    [faviconLookupKey(projects[0]), "/api/assets/project-favicon-missing?env=hq0"],
    [faviconLookupKey(projects[1]), "data:image/png;base64,VEVTVA=="],
  ]);

  assert.equal(
    resolveProjectIconUrl({
      source: { projectId: "proj-hq0", projectKey: "ThomasMcFarlane/t3-infinity" },
      projectLookup: lookup,
      resolvedFavicons,
    }),
    "data:image/png;base64,VEVTVA==",
  );
});

test("mo-z2zyvl: createTranscriptRailView sets initial percentage top on .tl-src before placeSrcIcons runs", () => {
  function createFakeElement(tag) {
    const attrs = new Map();
    const classes = new Set();
    const props = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      hidden: false,
      tabIndex: 0,
      textContent: "",
      innerHTML: "",
      dataset: {},
      children: [],
      parentElement: null,
      style: {
        top: "",
        setProperty(k, v) {
          props.set(k, v);
        },
        getPropertyValue(k) {
          return props.get(k) ?? "";
        },
      },
      classList: {
        add(c) {
          classes.add(c);
        },
        remove(c) {
          classes.delete(c);
        },
        toggle(c, force) {
          if (force) classes.add(c);
          else classes.delete(c);
        },
        contains(c) {
          return classes.has(c);
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      append(...nodes) {
        for (const node of nodes) {
          if (!node) continue;
          node.parentElement = el;
          el.children.push(node);
        }
      },
      contains(target) {
        return target === el || el.children.some((c) => c.contains?.(target));
      },
      addEventListener(type, fn) {
        if (!el._listeners) el._listeners = new Map();
        const list = el._listeners.get(type) ?? [];
        list.push(fn);
        el._listeners.set(type, list);
      },
      removeEventListener() {},
      matches() { return true; },
      dispatch(type, event = {}) {
        for (const fn of el._listeners?.get(type) ?? []) fn(event);
      },
      remove() {},
      getBoundingClientRect() {
        return { width: el._width ?? 0, height: el._height ?? 0, top: 0, bottom: el._height ?? 0 };
      },
      get firstElementChild() {
        return el.children[0] ?? null;
      },
    };
    return el;
  }

  const fakeDoc = {
    activeElement: null,
    defaultView: {},
    createElement: (tag) => createFakeElement(tag),
  };
  const container = createFakeElement("div");
  container._width = 960;
  container.ownerDocument = fakeDoc;

  const view = createTranscriptRailView({
    container,
    documentImpl: fakeDoc,
    windowImpl: {},
    renderIcon: () => createFakeElement("svg"),
  });

  // Before layout measurement, marks.getBoundingClientRect().height === 0 so placeSrcIcons()
  // returns early; .tl-src must still receive initial percentage top styles.
  const model = buildRailModel([
    {
      id: "r0",
      rowIndex: 0,
      role: "anchor",
      source: { sourceId: "alpha", label: "Alpha", state: "seen", summary: "First" },
    },
    { id: "r1", rowIndex: 1, role: "user", text: "Middle" },
    {
      id: "r2",
      rowIndex: 2,
      role: "anchor",
      source: { sourceId: "beta", label: "Beta", state: "needs", summary: "Latest" },
    },
  ]);

  view.setModel(model);
  const icons = view.marks.children.filter((child) => child.className === "tl-src");
  assert.equal(icons.length, 2);
  assert.equal(icons[0].style.top, "0%");
  assert.equal(icons[1].style.top, "100%");

  // Once marks has a measured height, placeSrcIcons() updates top to pixel coordinates.
  view.marks._height = 200;
  view.placeSrcIcons();
  assert.equal(icons[0].style.top, "0px");
  assert.equal(icons[1].style.top, "200px");

  view.destroy();
});

test("mo-asfpqn: setModel reconciles .tl-src DOM nodes in place, skips identical models, preserves band state, and CSS omits top transition", () => {
  const css = readFileSync(new URL("../src/transcript-rail.css", import.meta.url), "utf8");
  const srcRule = css.match(/\.tl-src\s*\{[^}]*\}/s)?.[0] ?? "";
  assert.ok(srcRule.length > 0, "expected .tl-src CSS rule");
  assert.doesNotMatch(srcRule, /transition:[^;]*\btop\b/, ".tl-src must not animate top to avoid icon jump/swim");

  function createFakeElement(tag) {
    const attrs = new Map();
    const classes = new Set();
    const props = new Map();
    const topWrites = [];
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      hidden: false,
      tabIndex: 0,
      textContent: "",
      innerHTML: "",
      dataset: {},
      children: [],
      parentElement: null,
      _topWrites: topWrites,
      style: {
        _top: "",
        get top() {
          return this._top;
        },
        set top(val) {
          this._top = String(val);
          topWrites.push(String(val));
        },
        setProperty(k, v) {
          props.set(k, v);
        },
        getPropertyValue(k) {
          return props.get(k) ?? "";
        },
      },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, force) { if (force) classes.add(c); else classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      removeAttribute(k) { attrs.delete(k); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) {
        for (const node of nodes) {
          if (!node) continue;
          node.parentElement = el;
          el.children.push(node);
        }
      },
      insertBefore(node, refNode) {
        if (!node) return node;
        node.parentElement = el;
        const idx = el.children.indexOf(refNode);
        if (idx >= 0) el.children.splice(idx, 0, node);
        else el.children.push(node);
        return node;
      },
      replaceWith(replacement) {
        if (!el.parentElement) return;
        const siblings = el.parentElement.children;
        const idx = siblings.indexOf(el);
        if (idx >= 0) {
          replacement.parentElement = el.parentElement;
          siblings[idx] = replacement;
          el.parentElement = null;
        }
      },
      querySelector(sel) {
        if (sel === ".tl-src") {
          return el.children.find((c) => c.className === "tl-src") ?? null;
        }
        return null;
      },
      contains(target) {
        return target === el || el.children.some((c) => c.contains?.(target));
      },
      addEventListener(type, fn) {
        if (!el._listeners) el._listeners = new Map();
        const list = el._listeners.get(type) ?? [];
        list.push(fn);
        el._listeners.set(type, list);
      },
      removeEventListener() {},
      matches() { return true; },
      dispatch(type, event = {}) {
        for (const fn of el._listeners?.get(type) ?? []) fn(event);
      },
      remove() {
        if (!el.parentElement) return;
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
      },
      getBoundingClientRect() {
        return { width: el._width ?? 0, height: el._height ?? 0, top: 0, bottom: el._height ?? 0 };
      },
      get firstElementChild() {
        return el.children[0] ?? null;
      },
    };
    return el;
  }

  const fakeDoc = {
    activeElement: null,
    defaultView: {},
    createElement: (tag) => createFakeElement(tag),
  };
  const container = createFakeElement("div");
  container._width = 960;
  container.ownerDocument = fakeDoc;

  let renderIconCalls = 0;
  const view = createTranscriptRailView({
    container,
    documentImpl: fakeDoc,
    windowImpl: {},
    renderIcon: () => {
      renderIconCalls += 1;
      return createFakeElement("svg");
    },
  });
  view.marks._height = 200;

  const baseEntries = [
    {
      id: "r0",
      rowIndex: 0,
      role: "anchor",
      source: { sourceId: "alpha", label: "Alpha", state: "seen", summary: "First" },
    },
    { id: "r1", rowIndex: 1, role: "user", text: "Middle" },
    {
      id: "r2",
      rowIndex: 2,
      role: "anchor",
      source: { sourceId: "beta", label: "Beta", state: "needs", summary: "Latest" },
    },
  ];
  view.setModel(buildRailModel(baseEntries));

  const initialIcons = view.marks.children.filter((c) => c.className === "tl-src");
  assert.equal(initialIcons.length, 2);
  assert.equal(renderIconCalls, 2);
  // Placed directly in px (never wrote % then px).
  assert.deepEqual(initialIcons[0]._topWrites, ["0px"]);
  assert.deepEqual(initialIcons[1]._topWrites, ["200px"]);

  view.updateBand({ bandStart: 0, bandEnd: 1, activeIndex: 1 });
  assert.equal(view.getActiveIndex(), 1);

  // 1. Semantically identical rebuild (e.g. unrelated threadShells update) -> complete no-op.
  view.setModel(buildRailModel(baseEntries));
  assert.equal(renderIconCalls, 2);
  assert.equal(view.getActiveIndex(), 1);
  assert.deepEqual(initialIcons[0]._topWrites, ["0px"]);
  assert.deepEqual(initialIcons[1]._topWrites, ["200px"]);

  // 2. Streaming update appends a new turn -> existing .tl-src DOM nodes are reused, never recreated, and never flash %.
  const streamedEntries = [
    ...baseEntries,
    { id: "r3", rowIndex: 3, role: "user", text: "Streaming turn" },
  ];
  view.setModel(buildRailModel(streamedEntries));
  const afterStreamIcons = view.marks.children.filter((c) => c.className === "tl-src");
  assert.equal(afterStreamIcons.length, 2);
  assert.equal(afterStreamIcons[0], initialIcons[0], "alpha icon DOM node must be reused");
  assert.equal(afterStreamIcons[1], initialIcons[1], "beta icon DOM node must be reused");
  assert.equal(renderIconCalls, 2, "unchanged icons must not re-render graphics");
  assert.ok(
    afterStreamIcons[1]._topWrites.every((v) => v.endsWith("px")),
    `expected only px top writes, got ${JSON.stringify(afterStreamIcons[1]._topWrites)}`,
  );

  // 3. R1 #1: failed img replaced by fallback monogram must not leave two graphics when a new iconUrl arrives.
  const imgIcon = createFakeElement("span");
  const failingImg = createFakeElement("img");
  const fallbackSvg = createFakeElement("svg");
  let firstGraphic = true;
  const view2 = createTranscriptRailView({
    container,
    documentImpl: fakeDoc,
    windowImpl: {},
    renderIcon: () => {
      if (firstGraphic) {
        firstGraphic = false;
        return failingImg;
      }
      return createFakeElement("img");
    },
  });
  view2.marks._height = 200;
  view2.setModel(buildRailModel([
    { id: "a0", rowIndex: 0, role: "anchor", source: { sourceId: "alpha", label: "Alpha", state: "needs", summary: "Old summary", iconUrl: "https://example.com/bad.png" } },
    { id: "a1", rowIndex: 1, role: "user", text: "Turn 2" },
  ]));
  const alphaIcon = view2.marks.children.find((c) => c.className === "tl-src");
  // Simulate img error handler replacing failingImg with fallbackSvg directly in DOM.
  failingImg.replaceWith(fallbackSvg);
  assert.equal(alphaIcon.children.length, 2, "expected [fallbackSvg, dot]");

  // Now a new iconUrl arrives: fallbackSvg must be removed so only [newImg, dot] remain.
  view2.setModel(buildRailModel([
    { id: "a0", rowIndex: 0, role: "anchor", source: { sourceId: "alpha", label: "Alpha", state: "seen", summary: "New summary", iconUrl: "https://example.com/good.png" } },
    { id: "a1", rowIndex: 1, role: "user", text: "Turn 2" },
  ]));
  assert.equal(alphaIcon.children.length, 2, "must never leave duplicate graphics after error fallback");
  assert.equal(alphaIcon.children[0].tagName, "IMG");
  assert.equal(alphaIcon.children[1].tagName, "I");

  // 4. R1 #3 & #4: equal model keeps model reference synced AND updateSourceState updates tick aria-label.
  const tick0 = view2.marks.children.find((c) => c.className.startsWith("tl-tick"));
  const freshEqualModel = buildRailModel([
    { id: "a0", rowIndex: 0, role: "anchor", source: { sourceId: "alpha", label: "Alpha", state: "seen", summary: "New summary", iconUrl: "https://example.com/good.png" } },
    { id: "a1", rowIndex: 1, role: "user", text: "Turn 2" },
  ]);
  view2.setModel(freshEqualModel);
  view2.updateSourceState("alpha", "needs");
  assert.equal(freshEqualModel.srcTurns[0].source.state, "needs", "no-op setModel must sync model ref");
  assert.match(tick0.getAttribute("aria-label"), /Needs you|needs/i, "updateSourceState must update tick aria-label");

  // 5. R1 #2: open preview refreshes content on same-structure model update.
  tick0.dispatch("focus");
  const preview = view2.rail.children.find((c) => c.className === "tl-pop");
  assert.equal(preview.hidden, false, "preview should be open after focus");
  assert.equal(preview.dataset.state, "needs");
  view2.setModel(buildRailModel([
    { id: "a0", rowIndex: 0, role: "anchor", source: { sourceId: "alpha", label: "Alpha", state: "seen", summary: "Refreshed summary", iconUrl: "https://example.com/good.png" } },
    { id: "a1", rowIndex: 1, role: "user", text: "Turn 2" },
  ]));
  assert.equal(preview.hidden, false, "preview should stay open across same-structure update");
  assert.equal(preview.dataset.state, "seen", "open preview must refresh state");
  assert.equal(preview.children[2].textContent, "Refreshed summary", "open preview must refresh summary");
  view2.destroy();
  view.destroy();
});

test("mo-ihpa18: buildRailModel preserves duplicate needs markers and deduplicates non-action last mentions without overlapping latest needs", () => {
  const entries = [
    {
      id: "ergon-old-seen",
      rowIndex: 0,
      role: "anchor",
      source: { sourceId: "ergon", label: "Ergon", state: "seen", summary: "Old info" },
    },
    {
      id: "ergon-needs-1",
      rowIndex: 1,
      role: "anchor",
      source: { sourceId: "ergon", label: "Ergon", state: "needs", summary: "Approve step 1" },
    },
    {
      id: "ergon-needs-2",
      rowIndex: 2,
      role: "anchor",
      source: { sourceId: "ergon", label: "Ergon", state: "needs", summary: "Approve step 2" },
    },
    {
      id: "ergon-latest-seen",
      rowIndex: 3,
      role: "anchor",
      source: { sourceId: "ergon", label: "Ergon", state: "new", summary: "Latest status" },
    },
    {
      id: "cluster-old-seen",
      rowIndex: 4,
      role: "anchor",
      source: { sourceId: "cluster", label: "Cluster", state: "seen", summary: "Old cluster" },
    },
    {
      id: "cluster-latest-needs",
      rowIndex: 5,
      role: "anchor",
      source: { sourceId: "cluster", label: "Cluster", state: "needs", summary: "Latest needs action" },
    },
    {
      id: "momento-old-seen",
      rowIndex: 6,
      role: "anchor",
      source: { sourceId: "momento", label: "Momento", state: "seen", summary: "Earlier update" },
    },
    {
      id: "momento-latest-seen",
      rowIndex: 7,
      role: "anchor",
      source: { sourceId: "momento", label: "Momento", state: "seen", summary: "Latest update" },
    },
  ];

  // Mark ergon as seen so ergon-latest-seen transitions new -> seen (needs must never downgrade).
  const model = buildRailModel(entries, new Set(["ergon"]));
  const ids = model.srcTurns.map((t) => `${t.id}:${t.source.sourceId}:${t.source.state}:latest=${t.source.isLatest}`);

  assert.deepEqual(ids, [
    "ergon-needs-1:ergon:needs:latest=false",
    "ergon-needs-2:ergon:needs:latest=false",
    "ergon-latest-seen:ergon:seen:latest=true",
    "cluster-latest-needs:cluster:needs:latest=true",
    "momento-latest-seen:momento:seen:latest=true",
  ]);
  // Verify cluster-latest-needs appears exactly once (no duplicate last-mention marker).
  assert.equal(
    model.srcTurns.filter((t) => t.source.sourceId === "cluster").length,
    1,
  );
  // Verify ergon keeps both needs items + its separate latest mention.
  assert.equal(
    model.srcTurns.filter((t) => t.source.sourceId === "ergon" && t.source.state === "needs").length,
    2,
  );
  assert.equal(
    model.srcTurns.filter((t) => t.source.sourceId === "ergon" && t.source.isLatest).length,
    1,
  );
});

test("mo-ihpa18: mapT3RowsToRailEntries preserves multiple explicit needs markers and applies attention override only to latest row per source", () => {
  const storage = createMemoryStorage();
  const cache = createMarkerCache({ storage, storageKey: "test:mo-ihpa18" });
  cache.set("hq0:inbox-1:r1", {
    sourceId: "ergondev/ergon",
    label: "Ergon",
    state: "needs",
    summary: "Explicit needs 1",
    projectKey: "ergondev/ergon",
  });
  cache.set("hq0:inbox-1:r2", {
    sourceId: "ergondev/ergon",
    label: "Ergon",
    state: "needs",
    summary: "Explicit needs 2",
    projectKey: "ergondev/ergon",
  });

  const projects = [
    {
      id: "proj-ergon",
      environmentId: "hq0",
      title: "Ergon",
      workspaceRoot: "/repo/ergon",
      repositoryIdentity: { nameWithOwner: "ergondev/ergon", slug: "ergon" },
    },
    {
      id: "proj-fe",
      environmentId: "hq0",
      title: "t3-infinity",
      workspaceRoot: "/repo/fe",
      repositoryIdentity: { nameWithOwner: "ThomasMcFarlane/t3-infinity", slug: "t3-infinity" },
    },
  ];
  const threadShells = [
    { id: "inbox-1", environmentId: "hq0", title: "Inbox", projectId: "proj-ergon" },
    { id: "t-fe", environmentId: "hq0", title: "FE task", projectId: "proj-fe" },
  ];
  const attentionEntries = [
    { sourceId: "feed-fe", chatKey: "hq0:t-fe", threadId: "t-fe", state: "needs_input", count: 1 },
  ];
  const rows = [
    { id: "r1", kind: "html-render", htmlRender: { attachmentId: "a1", title: "Ergon" } },
    { id: "r2", kind: "html-render", htmlRender: { attachmentId: "a2", title: "Ergon" } },
    { id: "r3", kind: "sent-message", text: "Earlier update on ThomasMcFarlane/t3-infinity" },
    { id: "r4", kind: "sent-message", text: "Latest update on ThomasMcFarlane/t3-infinity" },
  ];

  const entries = mapT3RowsToRailEntries({
    rows,
    threadKey: "hq0:inbox-1",
    includeIcons: true,
    markerCache: cache,
    projects,
    threadShells,
    attentionEntries,
  });
  const model = buildRailModel(entries);

  // Both explicit needs markers for ergon survive.
  const ergonNeeds = model.srcTurns.filter((t) => t.source.sourceId === "ergondev/ergon");
  assert.equal(ergonNeeds.length, 2);
  assert.equal(ergonNeeds[0].id, "r1");
  assert.equal(ergonNeeds[1].id, "r2");

  // Project-level attention override applies only to the latest row (r4) of t3-infinity, not r3.
  const feTurns = model.srcTurns.filter((t) => t.source.sourceId === "ThomasMcFarlane/t3-infinity");
  assert.equal(feTurns.length, 1);
  assert.equal(feTurns[0].id, "r4");
  assert.equal(feTurns[0].source.state, "needs");
});

test("mo-ihpa18: createTranscriptRailView toggles icon visibility across hover/focus/drag transitions and preserves duplicate icon nodes and clicks", () => {
  function createFakeElement(tag) {
    const attrs = new Map();
    const classes = new Set();
    const props = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      hidden: false,
      tabIndex: 0,
      textContent: "",
      innerHTML: "",
      dataset: {},
      children: [],
      parentElement: null,
      _listeners: new Map(),
      style: {
        top: "",
        setProperty(k, v) { props.set(k, v); },
        getPropertyValue(k) { return props.get(k) ?? ""; },
      },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
        },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      removeAttribute(k) { attrs.delete(k); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) {
        for (const node of nodes) {
          if (!node) continue;
          node.parentElement = el;
          el.children.push(node);
        }
      },
      contains(target) {
        return target === el || el.children.some((c) => c.contains?.(target));
      },
      addEventListener(type, fn) {
        const list = el._listeners.get(type) ?? [];
        list.push(fn);
        el._listeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = el._listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      matches() { return false; },
      dispatch(type, event = {}) {
        for (const fn of el._listeners.get(type) ?? []) fn(event);
      },
      remove() {
        if (!el.parentElement) return;
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
      },
      getBoundingClientRect() {
        return { width: el._width ?? 0, height: el._height ?? 0, top: 0, bottom: el._height ?? 0 };
      },
      get firstElementChild() {
        return el.children[0] ?? null;
      },
    };
    return el;
  }

  const fakeDoc = {
    activeElement: null,
    defaultView: {},
    createElement: (tag) => createFakeElement(tag),
  };
  const container = createFakeElement("div");
  container._width = 960;
  container.ownerDocument = fakeDoc;

  const jumpedTo = [];
  const view = createTranscriptRailView({
    container,
    documentImpl: fakeDoc,
    windowImpl: {},
    onJump: (_idx, turn) => jumpedTo.push(turn.id),
    renderIcon: () => createFakeElement("svg"),
  });
  view.marks._height = 240;

  const model = buildRailModel([
    { id: "e1", rowIndex: 0, role: "anchor", source: { sourceId: "ergon", label: "Ergon", state: "needs", summary: "Need 1" } },
    { id: "e2", rowIndex: 1, role: "anchor", source: { sourceId: "ergon", label: "Ergon", state: "needs", summary: "Need 2" } },
    { id: "e3", rowIndex: 2, role: "anchor", source: { sourceId: "ergon", label: "Ergon", state: "seen", summary: "Latest Ergon" } },
    { id: "m1", rowIndex: 3, role: "anchor", source: { sourceId: "momento", label: "Momento", state: "new", summary: "Latest Momento" } },
  ]);
  view.setModel(model);

  const icons = view.marks.children.filter((c) => c.className === "tl-src");
  assert.equal(icons.length, 4, "duplicate needs + latest mentions must each have their own DOM node");
  assert.deepEqual(
    icons.map((el) => el.dataset.turnId),
    ["e1", "e2", "e3", "m1"],
  );

  // Unhovered state: ONLY `needs` icons visible.
  assert.equal(view.rail.classList.contains("is-hovered"), false);
  assert.equal(container.dataset.t3RailHovered, "false");
  assert.deepEqual(
    icons.map((el) => el.dataset.visible),
    ["true", "true", "false", "false"],
  );

  // Pointer enter reveals last-mention icons alongside needs icons.
  view.marks.dispatch("pointerenter", { pointerType: "mouse" });
  assert.equal(view.rail.classList.contains("is-hovered"), true);
  assert.equal(container.dataset.t3RailHovered, "true");
  assert.deepEqual(
    icons.map((el) => el.dataset.visible),
    ["true", "true", "true", "true"],
  );

  // Click on duplicate needs icon and revealed last-mention icon both jump to the right turn.
  icons[0].dispatch("click");
  icons[1].dispatch("click");
  icons[2].dispatch("click");
  assert.deepEqual(jumpedTo, ["e1", "e2", "e3"]);

  // Focus inside while pointer leaves keeps rail revealed until focus leaves.
  view.marks.dispatch("focusin");
  view.marks.dispatch("pointerleave");
  assert.equal(view.rail.classList.contains("is-hovered"), true);
  assert.deepEqual(
    icons.map((el) => el.dataset.visible),
    ["true", "true", "true", "true"],
  );

  // Focus leaves -> back to unhovered (only needs visible).
  view.marks.dispatch("focusout", { relatedTarget: null });
  assert.equal(view.rail.classList.contains("is-hovered"), false);
  assert.equal(container.dataset.t3RailHovered, "false");
  assert.deepEqual(
    icons.map((el) => el.dataset.visible),
    ["true", "true", "false", "false"],
  );

  // Dynamic state change via updateSourceState updates visibility immediately when unhovered.
  view.updateSourceState("momento", "needs");
  assert.equal(icons[3].dataset.visible, "true");
  view.updateSourceState("momento", "seen");
  assert.equal(icons[3].dataset.visible, "false");

  // Pointer leave while NOT focused hides cleanly even if fired repeatedly.
  view.marks.dispatch("pointerenter", { pointerType: "mouse" });
  view.marks.dispatch("pointerleave");
  view.marks.dispatch("pointerleave");
  assert.equal(view.rail.classList.contains("is-hovered"), false);

  // Touch pointerenter does not latch hover state.
  view.marks.dispatch("pointerenter", { pointerType: "touch" });
  assert.equal(view.rail.classList.contains("is-hovered"), false);

  // CSS contract: non-action icons hidden at rest, revealed on hover/focus/.is-hovered, no top transition.
  const css = readFileSync(new URL("../src/transcript-rail.css", import.meta.url), "utf8");
  const srcRule = css.match(/\.tl-src\s*\{[^}]*\}/s)?.[0] ?? "";
  assert.match(srcRule, /opacity:\s*0;/);
  assert.match(srcRule, /visibility:\s*hidden;/);
  assert.match(srcRule, /pointer-events:\s*none;/);
  assert.doesNotMatch(srcRule, /transition:[^;]*\btop\b/);
  assert.match(css, /\.tl-src\[data-state="needs"\]\s*\{[^}]*opacity:\s*1;[^}]*visibility:\s*visible;[^}]*pointer-events:\s*auto;/s);
  assert.match(css, /\.tl-rail\.is-hovered\s+\.tl-src\[data-state="seen"\]/);
  assert.match(css, /\.tl-rail\.is-hovered\s+\.tl-src\[data-state="new"\]/);

  view.destroy();
  assert.equal(container.dataset.t3RailHovered, undefined);
});

test("mo-ihpa18 R1: B1 fromState filter, B2 explicit needs attention guard, S4 stuck hover/drag cleanup, isLatest equality, and @media (hover: hover)", () => {
  function createFakeElement(tag) {
    const attrs = new Map();
    const classes = new Set();
    const props = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      hidden: false,
      tabIndex: 0,
      textContent: "",
      innerHTML: "",
      dataset: {},
      children: [],
      parentElement: null,
      _listeners: new Map(),
      style: {
        top: "",
        setProperty(k, v) { props.set(k, v); },
        getPropertyValue(k) { return props.get(k) ?? ""; },
      },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
        },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      removeAttribute(k) { attrs.delete(k); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) {
        for (const node of nodes) {
          if (!node) continue;
          node.parentElement = el;
          el.children.push(node);
        }
      },
      contains(target) {
        return target === el || el.children.some((c) => c.contains?.(target));
      },
      closest(selector) {
        const cls = el.className.split(/\s+/);
        if (selector === ".tl-tick" && (cls.includes("tl-tick") || el.classList.contains("tl-tick"))) return el;
        if (selector === ".tl-src" && (cls.includes("tl-src") || el.classList.contains("tl-src"))) return el;
        return el.parentElement?.closest?.(selector) ?? null;
      },
      setPointerCapture() {},
      focus() {
        fakeDoc.activeElement = el;
      },
      addEventListener(type, fn) {
        const list = el._listeners.get(type) ?? [];
        list.push(fn);
        el._listeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = el._listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      matches() { return false; },
      dispatch(type, event = {}) {
        for (const fn of el._listeners.get(type) ?? []) fn(event);
      },
      remove() {
        if (!el.parentElement) return;
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
      },
      getBoundingClientRect() {
        return { width: el._width ?? 0, height: el._height ?? 0, top: 0, bottom: el._height ?? 0 };
      },
      get firstElementChild() {
        return el.children[0] ?? null;
      },
    };
    return el;
  }

  const fakeDoc = {
    activeElement: null,
    defaultView: {},
    createElement: (tag) => createFakeElement(tag),
  };
  const container = createFakeElement("div");
  container._width = 960;
  container.ownerDocument = fakeDoc;

  const view = createTranscriptRailView({
    container,
    documentImpl: fakeDoc,
    windowImpl: {},
    renderIcon: () => createFakeElement("svg"),
  });
  view.marks._height = 240;

  // B1: 2 `needs` turns + 1 latest `new` turn for the same project.
  view.setModel(buildRailModel([
    { id: "e1", rowIndex: 0, role: "anchor", source: { sourceId: "ergon", label: "Ergon", state: "needs", summary: "Need 1" } },
    { id: "e2", rowIndex: 1, role: "anchor", source: { sourceId: "ergon", label: "Ergon", state: "needs", summary: "Need 2" } },
    { id: "e3", rowIndex: 2, role: "anchor", source: { sourceId: "ergon", label: "Ergon", state: "new", summary: "Latest new" } },
  ]));
  let icons = view.marks.children.filter((c) => c.className === "tl-src");
  assert.deepEqual(icons.map((el) => el.dataset.state), ["needs", "needs", "new"]);
  assert.deepEqual(icons.map((el) => el.dataset.visible), ["true", "true", "false"]);

  // Scroll-to-seen transition passes { fromState: "new" } -> only latest `new` becomes `seen`.
  view.updateSourceState("ergon", "seen", { fromState: "new" });
  assert.deepEqual(icons.map((el) => el.dataset.state), ["needs", "needs", "seen"]);
  assert.deepEqual(icons.map((el) => el.dataset.visible), ["true", "true", "false"]);

  // Omitting fromState still updates all matching icons (explicit needs -> seen).
  view.updateSourceState("ergon", "seen");
  assert.deepEqual(icons.map((el) => el.dataset.state), ["seen", "seen", "seen"]);
  assert.deepEqual(icons.map((el) => el.dataset.visible), ["false", "false", "false"]);

  // B2: 2 explicit `needs` + 1 later `seen` with live `needs_input` attention for that project.
  const storage = createMemoryStorage();
  const cache = createMarkerCache({ storage, storageKey: "test:mo-ihpa18-b2" });
  cache.set("hq0:inbox-1:r1", {
    sourceId: "ergondev/ergon",
    label: "Ergon",
    state: "needs",
    summary: "Explicit needs 1",
    projectKey: "ergondev/ergon",
  });
  cache.set("hq0:inbox-1:r2", {
    sourceId: "ergondev/ergon",
    label: "Ergon",
    state: "needs",
    summary: "Explicit needs 2",
    projectKey: "ergondev/ergon",
  });
  const projects = [
    {
      id: "proj-ergon",
      environmentId: "hq0",
      title: "Ergon",
      workspaceRoot: "/repo/ergon",
      repositoryIdentity: { nameWithOwner: "ergondev/ergon", slug: "ergon" },
    },
  ];
  const threadShells = [
    { id: "inbox-1", environmentId: "hq0", title: "Inbox", projectId: "proj-ergon" },
    { id: "t-ergon", environmentId: "hq0", title: "Ergon task", projectId: "proj-ergon" },
  ];
  const attentionEntries = [
    { sourceId: "feed-ergon", chatKey: "hq0:t-ergon", threadId: "t-ergon", state: "needs_input", count: 1 },
  ];
  const rows = [
    { id: "r1", kind: "html-render", htmlRender: { attachmentId: "a1", title: "Ergon" } },
    { id: "r2", kind: "html-render", htmlRender: { attachmentId: "a2", title: "Ergon" } },
    { id: "r3", kind: "sent-message", text: "Latest status update on ergondev/ergon" },
  ];
  const b2Model = buildRailModel(
    mapT3RowsToRailEntries({
      rows,
      threadKey: "hq0:inbox-1",
      includeIcons: true,
      markerCache: cache,
      projects,
      threadShells,
      attentionEntries,
    }),
  );
  view.setModel(b2Model);
  icons = view.marks.children.filter((c) => c.className === "tl-src");
  assert.equal(icons.length, 3);
  assert.deepEqual(icons.map((el) => el.dataset.state), ["needs", "needs", "seen"]);
  assert.deepEqual(icons.map((el) => el.dataset.latest), ["false", "false", "true"]);
  // At rest: 2 needs visible, latest seen hidden.
  assert.deepEqual(icons.map((el) => el.dataset.visible), ["true", "true", "false"]);
  // On hover: all 3 visible (2 needs + 1 seen latest).
  view.marks.dispatch("pointerenter", { pointerType: "mouse" });
  assert.deepEqual(icons.map((el) => el.dataset.visible), ["true", "true", "true"]);
  view.marks.dispatch("pointerleave");
  assert.deepEqual(icons.map((el) => el.dataset.visible), ["true", "true", "false"]);

  // S4 (focus): losing focus when switching to a shorter thread clears is-hovered.
  const tick0 = view.marks.children.find((c) => c.className.startsWith("tl-tick"));
  tick0.focus();
  view.marks.dispatch("focusin");
  assert.equal(view.rail.classList.contains("is-hovered"), true);
  // Simulate focus lost (e.g., shorter thread removes focused tick).
  fakeDoc.activeElement = null;
  view.setModel(buildRailModel([
    { id: "s1", rowIndex: 0, role: "anchor", source: { sourceId: "ergon", label: "Ergon", state: "seen", summary: "Short 1" } },
    { id: "s2", rowIndex: 1, role: "user", text: "Short 2" },
  ]));
  assert.equal(view.rail.classList.contains("is-hovered"), false);
  assert.equal(container.dataset.t3RailHovered, "false");

  // S4 (drag): drag.moved reveals icons, pointerup clears reveal.
  const dragTick = view.marks.children.find((c) => c.className.startsWith("tl-tick"));
  view.marks.dispatch("pointerdown", { pointerType: "touch", isPrimary: true, pointerId: 7, clientY: 10, target: dragTick });
  assert.equal(container.classList.contains("is-timeline-scrubbing"), true);
  assert.equal(view.rail.classList.contains("is-hovered"), false);
  view.marks.dispatch("pointermove", { pointerType: "touch", pointerId: 7, clientY: 40 });
  assert.equal(view.rail.classList.contains("is-hovered"), true);
  icons = view.marks.children.filter((c) => c.className === "tl-src");
  assert.deepEqual(icons.map((el) => el.dataset.visible), ["true"]);
  view.marks.dispatch("pointerup", { pointerId: 7, type: "pointerup" });
  assert.equal(view.rail.classList.contains("is-hovered"), false);
  assert.equal(container.classList.contains("is-timeline-scrubbing"), false);
  assert.deepEqual(icons.map((el) => el.dataset.visible), ["false"]);

  // S4 (drag interrupted by setModel removing its tick): cleanly terminates drag and clears reveal.
  view.marks.dispatch("pointerdown", { pointerType: "touch", isPrimary: true, pointerId: 8, clientY: 10, target: dragTick });
  view.marks.dispatch("pointermove", { pointerType: "touch", pointerId: 8, clientY: 40 });
  assert.equal(view.rail.classList.contains("is-hovered"), true);
  assert.equal(container.classList.contains("is-timeline-scrubbing"), true);
  view.setModel(buildRailModel([
    { id: "n1", rowIndex: 0, role: "anchor", source: { sourceId: "ergon", label: "Ergon", state: "seen", summary: "New 1" } },
    { id: "n2", rowIndex: 1, role: "user", text: "New 2" },
  ]));
  assert.equal(view.rail.classList.contains("is-hovered"), false);
  assert.equal(container.classList.contains("is-timeline-scrubbing"), false);

  // Nit: railModelsEqual compares source.isLatest so flipping isLatest updates dataset.latest.
  const modelWithLatestFalse = {
    intervals: 1,
    naturalHeight: 20,
    turns: [
      { index: 0, id: "n1", rowIndex: 0, projectAnchor: true, user: false, title: "Ergon", reply: "New 1", source: { sourceId: "ergon", label: "Ergon", state: "seen", summary: "New 1", timestamp: "", iconUrl: null, isLatest: false } },
      { index: 1, id: "n2", rowIndex: 1, projectAnchor: false, user: true, title: "New 2", reply: "", source: null },
    ],
    srcTurns: [],
  };
  modelWithLatestFalse.srcTurns = [modelWithLatestFalse.turns[0]];
  view.setModel(modelWithLatestFalse);
  icons = view.marks.children.filter((c) => c.className === "tl-src");
  assert.equal(icons[0].dataset.latest, "false");
  const modelWithLatestTrue = {
    ...modelWithLatestFalse,
    turns: [
      { ...modelWithLatestFalse.turns[0], source: { ...modelWithLatestFalse.turns[0].source, isLatest: true } },
      modelWithLatestFalse.turns[1],
    ],
  };
  modelWithLatestTrue.srcTurns = [modelWithLatestTrue.turns[0]];
  view.setModel(modelWithLatestTrue);
  assert.equal(icons[0].dataset.latest, "true");

  // Nit: CSS :hover reveal rules are wrapped inside @media (hover: hover).
  const css = readFileSync(new URL("../src/transcript-rail.css", import.meta.url), "utf8");
  const hoverMediaMatch = css.match(/@media\s*\(hover:\s*hover\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(hoverMediaMatch, "expected @media (hover: hover) block in transcript-rail.css");
  assert.match(hoverMediaMatch[1], /\.tl-marks:hover\s+\.tl-src\[data-state="new"\]/);
  assert.match(hoverMediaMatch[1], /\.tl-marks:hover\s+\.tl-src\[data-state="seen"\]/);
  assert.match(hoverMediaMatch[1], /\.tl-marks\s+\.tl-src:hover/);
  const cssWithoutHoverMedia = css.replace(hoverMediaMatch[0], "");
  assert.doesNotMatch(cssWithoutHoverMedia, /:hover\b/);
  assert.match(cssWithoutHoverMedia, /\.tl-marks:focus-within\s+\.tl-src\[data-state="new"\]/);
  assert.match(cssWithoutHoverMedia, /\.tl-marks:focus-within\s+\.tl-src\[data-state="seen"\]/);

  view.destroy();
});
