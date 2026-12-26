import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  RUNTIME_VERSIONS_PATH,
  createRuntimeDetailsComponent,
  createRuntimeTooltipComponent,
  createRuntimeVersionsStore,
  formatCliVersion,
  formatComponentLabel,
  formatCpuUsage,
  formatGrantKind,
  formatGrantRemaining,
  formatMemoryUsage,
  formatResourcePercent,
  formatShortDigest,
  formatShortVersion,
  getGrantBarState,
  getGrantRemaining,
  getResourceBarState,
  getRuntimeStatus,
  getRuntimeVersionsStore,
  isCliComponentKey,
  normalizeRuntimeVersionsPayload,
  resolveRuntimeVersionsUrl,
} from "../src/runtime-versions.mjs";

function makeFakeReact(snapshotRef) {
  return {
    useSyncExternalStore(subscribe, getSnapshot) {
      if (subscribe) {
        const snap = getSnapshot();
        return snap ?? snapshotRef.value;
      }
      return snapshotRef.value;
    },
  };
}

function fakeJsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}

function collectNodes(node, predicate, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out);
    return out;
  }
  if (typeof node === "object") {
    if (predicate(node)) out.push(node);
    if (node.props && node.props.children !== undefined) {
      collectNodes(node.props.children, predicate, out);
    }
  }
  return out;
}

describe("resolveRuntimeVersionsUrl", () => {
  test("uses same-origin relative path on web origins", () => {
    assert.equal(resolveRuntimeVersionsUrl({ location: { protocol: "https:" } }), RUNTIME_VERSIONS_PATH);
    assert.equal(resolveRuntimeVersionsUrl({ location: { protocol: "http:" } }), RUNTIME_VERSIONS_PATH);
  });

  test("resolves desktop bootstrap primary httpBaseUrl on t3code://app", () => {
    const win = {
      location: { protocol: "t3code:" },
      desktopBridge: {
        getLocalEnvironmentBootstraps() {
          return [
            { id: "secondary", httpBaseUrl: "http://127.0.0.1:9999/" },
            { id: "primary", httpBaseUrl: "http://127.0.0.1:3773/" },
          ];
        },
      },
    };
    assert.equal(resolveRuntimeVersionsUrl(win), "http://127.0.0.1:3773/api/runtime-versions");
  });

  test("returns null when desktop bootstrap is missing", () => {
    assert.equal(resolveRuntimeVersionsUrl({ location: { protocol: "t3code:" } }), null);
    assert.equal(resolveRuntimeVersionsUrl(null), null);
  });
});

describe("formatting helpers", () => {
  test("formatShortDigest extracts 12 hex chars from sha256 digest", () => {
    assert.equal(
      formatShortDigest("sha256:ABCDEF0123456789abcdef0123456789"),
      "abcdef012345",
    );
    assert.equal(formatShortDigest("short"), "short");
    assert.equal(formatShortDigest(""), null);
    assert.equal(formatShortDigest(null), null);
  });

  test("formatShortVersion truncates long hex SHAs and preserves semver", () => {
    assert.equal(formatShortVersion("0123456789abcdef012345"), "0123456789ab");
    assert.equal(formatShortVersion("v1.4.2"), "v1.4.2");
    assert.equal(formatShortVersion(undefined), null);
  });

  test("formatCliVersion, isCliComponentKey, and formatComponentLabel", () => {
    assert.equal(formatCliVersion({ name: "agy", version: "2.1.0" }), "agy 2.1.0");
    assert.equal(formatCliVersion({ name: "claude" }), "claude");
    assert.equal(formatCliVersion({ version: "1.0.0" }), "1.0.0");
    assert.equal(formatCliVersion(null), null);
    assert.equal(isCliComponentKey("cli"), true);
    assert.equal(isCliComponentKey("cli:codex"), true);
    assert.equal(isCliComponentKey("agentGuard"), false);
    assert.equal(formatComponentLabel("agentRuntimeDigest"), "Pod image");
    assert.equal(formatComponentLabel("agentGuard"), "agent-guard");
    assert.equal(formatComponentLabel("ais"), ".ais");
    assert.equal(formatComponentLabel("cli"), "CLI");
    assert.equal(formatComponentLabel("cli:codex"), "codex CLI");
    assert.equal(formatComponentLabel("cli:agy"), "agy CLI");
    // Prototype key guard
    assert.equal(formatComponentLabel("constructor"), "constructor");
    assert.equal(formatComponentLabel("toString"), "toString");
  });
});

describe("getRuntimeStatus", () => {
  test("uses server flags as the only source of truth (v1.2.3 vs 1.2.3 is current)", () => {
    const latest = {
      agentRuntimeDigest: "sha256:111111111111222222222222",
      agentGuard: "abc123",
      ais: "def456",
      clis: { agy: "1.2.3", codex: "1.2.3" },
    };
    const entry = {
      agentRuntimeDigest: "sha256:111111111111222222222222",
      agentGuard: "vabc123",
      ais: "def456",
      cli: { name: "agy", version: "v1.2.3" },
      updateAvailable: false,
      restartRequired: false,
      outdatedComponents: [],
    };
    const status = getRuntimeStatus(entry, latest);
    assert.equal(status.state, "current");
    assert.equal(status.label, "Up to date");
    assert.equal(status.updateAvailable, false);
    assert.equal(status.restartRequired, false);
    assert.deepEqual(status.outdatedComponents, []);
  });

  test("does NOT run client-side drift comparison when server says current", () => {
    const status = getRuntimeStatus(
      {
        agentGuard: "old-sha",
        cli: { name: "codex", version: "0.9.0" },
        updateAvailable: false,
        restartRequired: false,
        outdatedComponents: [],
      },
      {
        agentGuard: "new-sha",
        clis: { codex: "1.0.0" },
      },
    );
    assert.equal(status.state, "current");
    assert.equal(status.label, "Up to date");
    assert.deepEqual(status.outdatedComponents, []);
  });

  test("returns Restart required when restartRequired is true", () => {
    const status = getRuntimeStatus({
      agentRuntimeDigest: "sha256:old",
      updateAvailable: true,
      restartRequired: true,
      outdatedComponents: ["agentRuntimeDigest", "agentGuard"],
    });
    assert.equal(status.state, "restart");
    assert.equal(status.label, "Restart required");
    assert.deepEqual(status.outdatedComponents, ["agentRuntimeDigest", "agentGuard"]);
  });

  test("returns Update available for cli:codex when server reports it outdated", () => {
    const status = getRuntimeStatus(
      {
        cli: { name: "codex", version: "0.9.0" },
        updateAvailable: true,
        restartRequired: false,
        outdatedComponents: ["cli:codex"],
      },
      {
        clis: { codex: "1.0.0" },
      },
    );
    assert.equal(status.state, "update");
    assert.equal(status.label, "Update available");
    assert.deepEqual(status.outdatedComponents, ["cli:codex"]);
  });

  test("returns Unknown when thread has no version data (eu2 fixture) or latest is empty", () => {
    const emptyEu2 = {
      podName: "agent-run-eu2",
      node: "eu2",
      agentRuntimeDigest: null,
      agentGuard: null,
      ais: null,
      cli: null,
      updateAvailable: false,
      restartRequired: false,
      outdatedComponents: [],
    };
    const latest = {
      agentRuntimeDigest: "sha256:111111111111222222222222",
      agentGuard: "abc123",
      ais: "def456",
      clis: { codex: "1.2.3" },
    };
    const statusNoVersions = getRuntimeStatus(emptyEu2, latest);
    assert.equal(statusNoVersions.state, "unknown");
    assert.equal(statusNoVersions.label, "Unknown");

    const statusNoLatest = getRuntimeStatus(
      {
        agentGuard: "abc123",
        updateAvailable: false,
        restartRequired: false,
        outdatedComponents: [],
      },
      null,
    );
    assert.equal(statusNoLatest.state, "unknown");
    assert.equal(statusNoLatest.label, "Unknown");

    // Pod has agentRuntimeDigest only, latest lacks agentRuntimeDigest -> Unknown
    const statusDisjointDigest = getRuntimeStatus(
      {
        agentRuntimeDigest: "sha256:111111111111222222222222",
        updateAvailable: false,
        restartRequired: false,
        outdatedComponents: [],
      },
      {
        agentGuard: "abc123",
        ais: "def456",
        clis: { codex: "1.2.3" },
      },
    );
    assert.equal(statusDisjointDigest.state, "unknown");
    assert.equal(statusDisjointDigest.label, "Unknown");

    // Pod has codex CLI version only, latest.clis has claude only -> Unknown
    const statusDisjointCli = getRuntimeStatus(
      {
        cli: { name: "codex", version: "1.2.3" },
        updateAvailable: false,
        restartRequired: false,
        outdatedComponents: [],
      },
      {
        clis: { claude: "2.0.0" },
      },
    );
    assert.equal(statusDisjointCli.state, "unknown");
    assert.equal(statusDisjointCli.label, "Unknown");
  });
});

describe("normalizeRuntimeVersionsPayload", () => {
  test("rejects invalid top-level payloads", () => {
    assert.equal(normalizeRuntimeVersionsPayload(null), null);
    assert.equal(normalizeRuntimeVersionsPayload([]), null);
    assert.equal(normalizeRuntimeVersionsPayload({}), null);
    assert.equal(normalizeRuntimeVersionsPayload({ threads: [] }), null);
  });

  test("coerces malformed non-string fields to null so React never crashes", () => {
    const normalized = normalizeRuntimeVersionsPayload({
      latest: {
        agentRuntimeDigest: { bad: true },
        agentGuard: 12345,
        ais: "good-ais",
        clis: { codex: "1.2.3", bad: { v: 2 }, constructor: "ignored-non-issue" },
        updatedAt: [],
      },
      threads: {
        "t-malformed": {
          podName: { a: 1 },
          node: 42,
          environmentId: false,
          provider: ["gemini"],
          podStartedAt: { ts: 1 },
          agentRuntimeDigest: 999,
          agentGuard: null,
          ais: "   ",
          cli: { name: "codex", version: { nested: "obj" } },
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: ["cli:codex", 123, { x: 1 }, ""],
        },
      },
    });
    assert.equal(normalized.latest.agentRuntimeDigest, null);
    assert.equal(normalized.latest.agentGuard, null);
    assert.equal(normalized.latest.ais, "good-ais");
    assert.equal(normalized.latest.clis.codex, "1.2.3");
    assert.equal(normalized.latest.clis.bad, undefined);
    assert.equal(normalized.latest.updatedAt, null);

    const t = normalized.threads["t-malformed"];
    assert.equal(t.podName, null);
    assert.equal(t.node, null);
    assert.equal(t.environmentId, null);
    assert.equal(t.provider, null);
    assert.equal(t.podStartedAt, null);
    assert.equal(t.agentRuntimeDigest, null);
    assert.equal(t.agentGuard, null);
    assert.equal(t.ais, null);
    assert.deepEqual(t.cli, { name: "codex", version: null });
    assert.deepEqual(t.outdatedComponents, ["cli:codex"]);
    assert.equal(t.updateAvailable, false);
    assert.equal(t.restartRequired, false);

    // Truthy non-boolean values must not flip flags true
    const nonBool = normalizeRuntimeVersionsPayload({
      threads: {
        "t-truthy": {
          updateAvailable: "false",
          restartRequired: 1,
        },
      },
    });
    assert.equal(nonBool.threads["t-truthy"].updateAvailable, false);
    assert.equal(nonBool.threads["t-truthy"].restartRequired, false);
  });
});

describe("createRuntimeVersionsStore", () => {
  test("deduplicates in-flight fetches and sends no custom headers", async () => {
    let calls = 0;
    let lastArgs = null;
    let resolveFetch;
    const fetchImpl = (...args) => {
      calls += 1;
      lastArgs = args;
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    };
    const store = createRuntimeVersionsStore({
      fetchImpl,
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
    });

    const p1 = store.refresh();
    const p2 = store.refresh();
    assert.equal(calls, 1);
    assert.equal(lastArgs[0], RUNTIME_VERSIONS_PATH);
    assert.equal(lastArgs[1]?.headers, undefined);

    resolveFetch({
      ok: true,
      async json() {
        return {
          latest: { agentRuntimeDigest: "sha256:aaaaaaaaaaaa1111" },
          threads: {
            "thread-1": {
              podName: "agent-run-abc",
              node: "hq0",
              agentRuntimeDigest: "sha256:bbbbbbbbbbbb2222",
              agentGuard: "g1",
              ais: "a1",
              cli: { name: "agy", version: "2.1" },
              updateAvailable: true,
              restartRequired: true,
              outdatedComponents: ["agentRuntimeDigest"],
            },
          },
        };
      },
    });

    await Promise.all([p1, p2]);
    const info = store.getThreadEntry("thread-1");
    assert.ok(info);
    assert.equal(info.status.state, "restart");
    assert.equal(store.getThreadEntry("missing"), null);
  });

  test("aborts hung fetches after timeout and clears timeout in finally", async () => {
    let timeoutCleared = false;
    let capturedSignal = null;
    let scheduledCb = null;
    const store = createRuntimeVersionsStore({
      fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
        capturedSignal = opts?.signal ?? null;
        capturedSignal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      }),
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
      fetchTimeoutMs: 50,
      setTimeoutImpl(fn) {
        scheduledCb = fn;
        return 77;
      },
      clearTimeoutImpl(id) {
        if (id === 77) timeoutCleared = true;
      },
    });

    const p = store.refresh();
    assert.ok(capturedSignal);
    assert.equal(typeof scheduledCb, "function");
    scheduledCb();
    await p;
    assert.equal(capturedSignal.aborted, true);
    assert.equal(timeoutCleared, true);
  });

  test("skips immediate re-fetch on hover when snapshot is fresh (< 60s old)", async () => {
    let calls = 0;
    let now = 1_000_000;
    const store = createRuntimeVersionsStore({
      fetchImpl: async () => {
        calls += 1;
        return { ok: true, async json() { return { latest: null, threads: {} }; } };
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 60_000,
      nowImpl: () => now,
      setIntervalImpl: () => 1,
      clearIntervalImpl: () => {},
    });

    const unsub1 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    unsub1();

    // Hover again 10s later -> snapshot is fresh, no fetch.
    now += 10_000;
    const unsub2 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    unsub2();

    // Hover again 61s later -> snapshot is stale, fetches.
    now += 51_000;
    const unsub3 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 2);
    unsub3();
  });

  test("backs off 15s on sequential hovers during a 404/outage", async () => {
    let calls = 0;
    let now = 2_000_000;
    const store = createRuntimeVersionsStore({
      fetchImpl: async () => {
        calls += 1;
        return { ok: false, status: 404 };
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 60_000,
      failureBackoffMs: 15_000,
      nowImpl: () => now,
      setIntervalImpl: () => 1,
      clearIntervalImpl: () => {},
    });

    const unsub1 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    unsub1();

    // Hover 5s later during 404 -> backed off, no fetch.
    now += 5_000;
    const unsub2 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    unsub2();

    // Hover 16s after failure -> retries.
    now += 11_000;
    const unsub3 = store.subscribe(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 2);
    unsub3();
  });

  test("expires stale snapshot after 3 consecutive failed polls", async () => {
    let fail = false;
    const store = createRuntimeVersionsStore({
      fetchImpl: async () => {
        if (fail) return { ok: false, status: 503 };
        return {
          ok: true,
          async json() {
            return {
              latest: { agentGuard: "g1" },
              threads: { t1: { agentGuard: "g1" } },
            };
          },
        };
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
      maxConsecutiveFailures: 3,
    });

    await store.refresh();
    assert.ok(store.getSnapshot());

    fail = true;
    await store.refresh();
    assert.ok(store.getSnapshot());
    await store.refresh();
    assert.ok(store.getSnapshot());
    await store.refresh();
    assert.equal(store.getSnapshot(), null);
  });

  test("degrades silently on 404 and network errors", async () => {
    const store404 = createRuntimeVersionsStore({
      fetchImpl: async () => ({ ok: false, status: 404 }),
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
    });
    await store404.refresh();
    assert.equal(store404.getSnapshot(), null);

    const storeErr = createRuntimeVersionsStore({
      fetchImpl: async () => {
        throw new Error("offline");
      },
      win: { location: { protocol: "https:" } },
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      pollIntervalMs: 0,
    });
    await storeErr.refresh();
    assert.equal(storeErr.getSnapshot(), null);
  });

  test("skips polling while document is hidden and refreshes when visible", async () => {
    let calls = 0;
    const listeners = new Map();
    const doc = {
      visibilityState: "hidden",
      addEventListener(name, fn) {
        listeners.set(name, fn);
      },
      removeEventListener(name) {
        listeners.delete(name);
      },
    };
    let intervalCb = null;
    const store = createRuntimeVersionsStore({
      fetchImpl: async () => {
        calls += 1;
        return { ok: true, async json() { return { latest: null, threads: {} }; } };
      },
      win: { location: { protocol: "https:" } },
      doc,
      pollIntervalMs: 60_000,
      setIntervalImpl(fn) {
        intervalCb = fn;
        return 123;
      },
      clearIntervalImpl() {
        intervalCb = null;
      },
    });

    const unsub = store.subscribe(() => {});
    assert.equal(calls, 0);
    intervalCb();
    assert.equal(calls, 0);

    doc.visibilityState = "visible";
    listeners.get("visibilitychange")();
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);

    unsub();
    assert.equal(intervalCb, null);
    assert.equal(listeners.size, 0);
  });
});

describe("component factories", () => {
  test("tooltip and details components return null without a thread entry", () => {
    const React = makeFakeReact({ value: null });
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);
    assert.equal(Tooltip({ threadId: "unknown-thread" }), null);
    assert.equal(Details({ threadId: "unknown-thread" }), null);
  });

  test("renders populated .cluster #6605 fixtures including cli:codex, v1.2.3 vs 1.2.3, and empty eu2 entry", () => {
    const fixture = normalizeRuntimeVersionsPayload({
      latest: {
        agentRuntimeDigest: "sha256:abcdef01234567890000111122223333",
        agentGuard: "1111222233334444",
        ais: "aaaabbbbccccdddd",
        clis: { codex: "1.2.3", agy: "2.0.0" },
        updatedAt: "2026-12-26T09:00:00Z",
      },
      threads: {
        "t-outdated": {
          podName: "agent-run-hq0",
          node: "hq0",
          provider: "codex",
          podStartedAt: "2026-12-26T08:00:00Z",
          agentRuntimeDigest: "sha256:99998888777766665555444433332222",
          agentGuard: "1111222233334444",
          ais: "aaaabbbbccccdddd",
          cli: { name: "codex", version: "1.1.0" },
          updateAvailable: true,
          restartRequired: true,
          outdatedComponents: ["agentRuntimeDigest", "cli:codex"],
        },
        "t-vprefix": {
          podName: "agent-run-hq1",
          node: "hq1",
          provider: "codex",
          agentRuntimeDigest: "sha256:abcdef01234567890000111122223333",
          agentGuard: "1111222233334444",
          ais: "aaaabbbbccccdddd",
          cli: { name: "codex", version: "v1.2.3" },
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
        },
        "t-eu2-empty": {
          podName: "agent-run-eu2",
          node: "eu2",
          agentRuntimeDigest: null,
          agentGuard: null,
          ais: null,
          cli: null,
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
        },
        "t-malformed": {
          podName: { nested: "bad" },
          node: 123,
          agentRuntimeDigest: "sha256:abcdef01234567890000111122223333",
          cli: { name: "agy", version: { bad: true } },
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: ["cli:agy", 42],
        },
      },
    });

    const originalGetSnapshot = getRuntimeVersionsStore().getSnapshot;
    const React = {
      useSyncExternalStore(_sub, _getSnap) {
        return fixture;
      },
    };
    assert.equal(typeof originalGetSnapshot, "function");

    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    // Outdated thread with cli:codex
    const outdatedDetails = Details({ threadId: "t-outdated" });
    const outdatedBadges = collectNodes(outdatedDetails, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(outdatedBadges[0].props["data-t3-runtime-status"], "restart");
    const outdatedSummaryNodes = collectNodes(outdatedDetails, (n) => n.props?.className === "t3-rt-outdated-summary");
    assert.equal(outdatedSummaryNodes[0].props.children, "Outdated: Pod image, codex CLI");
    const outdatedRows = collectNodes(outdatedDetails, (n) => String(n.props?.className ?? "").includes("t3-rt-row--outdated"));
    assert.equal(outdatedRows.length, 2);

    const outdatedTip = Tooltip({ threadId: "t-outdated" });
    const outdatedTipBadge = collectNodes(outdatedTip, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(outdatedTipBadge[0].props["data-t3-runtime-status"], "restart");

    // v1.2.3 vs 1.2.3 thread is Up to date (server says current)
    const vprefixDetails = Details({ threadId: "t-vprefix" });
    const vprefixBadge = collectNodes(vprefixDetails, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(vprefixBadge[0].props["data-t3-runtime-status"], "current");

    // Empty eu2 entry renders Unknown (not green Up to date)
    const eu2Details = Details({ threadId: "t-eu2-empty" });
    const eu2Badge = collectNodes(eu2Details, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(eu2Badge[0].props["data-t3-runtime-status"], "unknown");
    assert.equal(Tooltip({ threadId: "t-eu2-empty" }), null);

    // Malformed payload does not crash render
    const malDetails = Details({ threadId: "t-malformed" });
    assert.ok(malDetails);
    const malBadge = collectNodes(malDetails, (n) => n.props?.["data-t3-runtime-status"]);
    assert.equal(malBadge[0].props["data-t3-runtime-status"], "update");
  });

  test("renders nothing extra for resources when absent or null", () => {
    const fixture = normalizeRuntimeVersionsPayload({
      latest: { agentGuard: "g1" },
      threads: {
        "t-no-res": {
          agentGuard: "g1",
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
        },
        "t-null-res": {
          agentGuard: "g1",
          resources: null,
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
        },
      },
    });
    const React = { useSyncExternalStore: () => fixture };
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    for (const id of ["t-no-res", "t-null-res"]) {
      assert.equal(collectNodes(Tooltip({ threadId: id }), (n) => n.props?.["data-t3-runtime-resources"]).length, 0);
      assert.equal(collectNodes(Details({ threadId: id }), (n) => n.props?.["data-t3-runtime-resources"]).length, 0);
      assert.equal(collectNodes(Details({ threadId: id }), (n) => n.props?.role === "progressbar").length, 0);
    }
  });

  test("renders CPU & memory bars, raised badge, partial limits, and threshold states", () => {
    const fixture = normalizeRuntimeVersionsPayload({
      latest: { agentGuard: "g1" },
      threads: {
        "t-full": {
          agentGuard: "g1",
          updateAvailable: false,
          restartRequired: false,
          outdatedComponents: [],
          resources: {
            cpuUsedMillicores: 420,
            cpuLimitMillicores: 4000,
            cpuPercent: 10.5,
            memoryUsedBytes: 1610612736,
            memoryLimitBytes: 8589934592,
            memoryPercent: 18.75,
            raised: true,
            updatedAt: "2026-12-26T13:17:00Z",
          },
        },
        "t-cpu-only": {
          agentGuard: "g1",
          resources: {
            cpuUsedMillicores: 3200,
            cpuLimitMillicores: 4000,
            memoryLimitBytes: 0,
            raised: false,
          },
        },
        "t-mem-only-critical": {
          resources: {
            cpuLimitMillicores: -1,
            memoryUsedBytes: 760 * 1024 * 1024,
            memoryLimitBytes: 800 * 1024 * 1024,
            raised: true,
          },
        },
      },
    });
    const React = { useSyncExternalStore: () => fixture };
    const Tooltip = createRuntimeTooltipComponent(React, fakeJsx);
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    // Full thread details
    const fullDetails = Details({ threadId: "t-full" });
    const fullBars = collectNodes(fullDetails, (n) => n.props?.role === "progressbar");
    assert.equal(fullBars.length, 2);
    assert.equal(fullBars[0].props["aria-label"], "CPU");
    assert.equal(fullBars[0].props["aria-valuenow"], 11);
    assert.equal(fullBars[1].props["aria-label"], "Memory");
    assert.equal(fullBars[1].props["aria-valuenow"], 19);
    const fullUsageTexts = collectNodes(fullDetails, (n) => n.props?.className === "t3-rt-res-usage").map((n) => n.props.children);
    assert.deepEqual(fullUsageTexts, ["0.42 / 4 vCPU", "1.5 / 8 GiB"]);
    const fullPctTexts = collectNodes(fullDetails, (n) => String(n.props?.className ?? "").startsWith("t3-rt-res-pct")).map((n) => n.props.children);
    assert.deepEqual(fullPctTexts, ["11%", "19%"]);
    assert.equal(collectNodes(fullDetails, (n) => n.props?.["data-t3-runtime-raised"] === "true").length, 1);

    // Full thread tooltip
    const fullTip = Tooltip({ threadId: "t-full" });
    const tipBars = collectNodes(fullTip, (n) => n.props?.role === "progressbar");
    assert.equal(tipBars.length, 2);
    assert.equal(collectNodes(fullTip, (n) => n.props?.["data-t3-runtime-raised"] === "true").length, 1);
    const tipUsageTexts = collectNodes(fullTip, (n) => n.props?.className === "t3-rt-res-usage").map((n) => n.props.children);
    assert.deepEqual(tipUsageTexts, ["0.42 / 4 vCPU", "1.5 / 8 GiB"]);

    // CPU-only warning state
    const cpuOnlyDetails = Details({ threadId: "t-cpu-only" });
    const cpuOnlyBars = collectNodes(cpuOnlyDetails, (n) => n.props?.role === "progressbar");
    assert.equal(cpuOnlyBars.length, 1);
    assert.equal(cpuOnlyBars[0].props["aria-label"], "CPU");
    assert.equal(cpuOnlyBars[0].props["aria-valuenow"], 80);
    assert.equal(collectNodes(cpuOnlyDetails, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill--warning")).length, 1);
    assert.equal(collectNodes(cpuOnlyDetails, (n) => n.props?.["data-t3-runtime-raised"] === "true").length, 0);

    // Memory-only critical state without version fields
    const memTip = Tooltip({ threadId: "t-mem-only-critical" });
    assert.ok(memTip);
    const memBars = collectNodes(memTip, (n) => n.props?.role === "progressbar");
    assert.equal(memBars.length, 1);
    assert.equal(memBars[0].props["aria-label"], "Memory");
    assert.equal(memBars[0].props["aria-valuenow"], 95);
    assert.equal(collectNodes(memTip, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill--critical")).length, 1);
    assert.equal(collectNodes(memTip, (n) => n.props?.["data-t3-runtime-raised"] === "true").length, 1);
    const memUsage = collectNodes(memTip, (n) => n.props?.className === "t3-rt-res-usage").map((n) => n.props.children);
    assert.deepEqual(memUsage, ["760 / 800 MiB"]);

    const memDetails = Details({ threadId: "t-mem-only-critical" });
    assert.ok(memDetails);
    assert.equal(collectNodes(memDetails, (n) => n.props?.role === "progressbar").length, 1);
  });

  test("matches context bar smallest non-zero fill (max(N%, 6px)) and uncapped over-limit hover title", () => {
    const fixture = normalizeRuntimeVersionsPayload({
      threads: {
        "t-edge": {
          resources: {
            cpuUsedMillicores: 4,
            cpuLimitMillicores: 16000,
            memoryUsedBytes: 9.75 * 1024 ** 3,
            memoryLimitBytes: 4 * 1024 ** 3,
          },
        },
      },
    });
    const React = { useSyncExternalStore: () => fixture };
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);
    const out = Details({ threadId: "t-edge" });
    const fills = collectNodes(out, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill"));
    assert.equal(fills.length, 2);
    assert.equal(fills[0].props.style.width, "max(0.03%, 6px)");
    assert.equal(fills[1].props.style.width, "max(100%, 6px)");
    const rows = collectNodes(out, (n) => n.props?.["data-t3-resource-kind"]);
    assert.equal(rows[1].props.title, "Memory: 9.75 / 4 GiB (243.75%)");
  });
});

describe("resource formatting and normalization (mo-6eoiuk)", () => {
  test("formatCpuUsage formats vCPU cleanly without awkward decimals", () => {
    assert.equal(formatCpuUsage(420, 4000), "0.42 / 4 vCPU");
    assert.equal(formatCpuUsage(420.000001, 4000), "0.42 / 4 vCPU");
    assert.equal(formatCpuUsage(1500, 4000), "1.5 / 4 vCPU");
    assert.equal(formatCpuUsage(5, 4000), "0.005 / 4 vCPU");
    assert.equal(formatCpuUsage(0, 2000), "0 / 2 vCPU");
    assert.equal(formatCpuUsage(null, 4000), "— / 4 vCPU");
    assert.equal(formatCpuUsage(420, 0), null);
    assert.equal(formatCpuUsage(420, null), null);
  });

  test("formatMemoryUsage uses GiB and MiB cleanly", () => {
    const GiB = 1024 ** 3;
    const MiB = 1024 ** 2;
    assert.equal(formatMemoryUsage(1.5 * GiB, 8 * GiB), "1.5 / 8 GiB");
    assert.equal(formatMemoryUsage(512 * MiB, 768 * MiB), "512 / 768 MiB");
    assert.equal(formatMemoryUsage(512 * MiB, 8 * GiB), "512 MiB / 8 GiB");
    assert.equal(formatMemoryUsage(512 * 1024, 512 * MiB), "<1 / 512 MiB");
    assert.equal(formatMemoryUsage(null, 8 * GiB), "— / 8 GiB");
    assert.equal(formatMemoryUsage(100, 0), null);
  });

  test("formatResourcePercent and getResourceBarState handle clamping and thresholds", () => {
    assert.equal(formatResourcePercent(0), "0%");
    assert.equal(formatResourcePercent(0.4), "<1%");
    assert.equal(formatResourcePercent(10.5), "11%");
    assert.equal(formatResourcePercent(140), "100%");
    assert.equal(formatResourcePercent(null), null);

    assert.equal(getResourceBarState(null), "unknown");
    assert.equal(getResourceBarState(10.5), "normal");
    assert.equal(getResourceBarState(79.9), "normal");
    assert.equal(getResourceBarState(80), "warning");
    assert.equal(getResourceBarState(89.9), "warning");
    assert.equal(getResourceBarState(90), "critical");
    assert.equal(getResourceBarState(120), "critical");
  });

  test("normalizeRuntimeVersionsPayload parses, computes, clamps, and guards resources", () => {
    const payload = normalizeRuntimeVersionsPayload({
      threads: {
        "t-contract": {
          resources: {
            cpuUsedMillicores: 420,
            cpuLimitMillicores: 4000,
            cpuPercent: 10.5,
            memoryUsedBytes: 1610612736,
            memoryLimitBytes: 8589934592,
            memoryPercent: 18.75,
            raised: true,
            updatedAt: "2026-12-26T13:17:00Z",
          },
        },
        "t-clamped-and-computed": {
          resources: {
            cpuUsedMillicores: "1000",
            cpuLimitMillicores: "4000",
            cpuPercent: -10,
            memoryUsedBytes: 1024 * 1024 * 1024,
            memoryLimitBytes: 2 * 1024 * 1024 * 1024,
            memoryPercent: 250,
            raised: "true",
          },
        },
        "t-invalid-limits": {
          resources: {
            cpuUsedMillicores: 100,
            cpuLimitMillicores: 0,
            memoryUsedBytes: 100,
            memoryLimitBytes: "bad",
            raised: true,
          },
        },
        "t-non-object": {
          resources: "nope",
        },
      },
    });

    assert.deepEqual(payload.threads["t-contract"].resources, {
      cpuUsedMillicores: 420,
      cpuLimitMillicores: 4000,
      cpuPercent: 10.5,
      memoryUsedBytes: 1610612736,
      memoryLimitBytes: 8589934592,
      memoryPercent: 18.75,
      raised: true,
      updatedAt: "2026-12-26T13:17:00Z",
    });

    const computed = payload.threads["t-clamped-and-computed"].resources;
    assert.equal(computed.cpuUsedMillicores, 1000);
    assert.equal(computed.cpuLimitMillicores, 4000);
    assert.equal(computed.cpuPercent, 25);
    assert.equal(computed.memoryPercent, 100);
    assert.equal(computed.raised, false);

    assert.equal(payload.threads["t-invalid-limits"].resources, null);
    assert.equal(payload.threads["t-non-object"].resources, null);
  });
});

describe("activeGrants formatting, normalization, and UI (mo-z29pxn)", () => {
  test("formatGrantKind formats known kinds, short unknowns, and guards prototype keys", () => {
    assert.equal(formatGrantKind("ssh"), "SSH");
    assert.equal(formatGrantKind("db"), "DB");
    assert.equal(formatGrantKind("lan-egress"), "LAN");
    assert.equal(formatGrantKind("postgres"), "DB");
    assert.equal(formatGrantKind("secret"), "Secret");
    assert.equal(formatGrantKind("k8s"), "K8s");
    assert.equal(formatGrantKind("nfs"), "NFS");
    assert.equal(formatGrantKind("custom-grant"), "custom-grant");
    assert.equal(formatGrantKind("constructor"), "constructor");
    assert.equal(formatGrantKind("toString"), "toString");
    assert.equal(formatGrantKind(""), "Grant");
    assert.equal(formatGrantKind(null), "Grant");
  });

  test("formatGrantRemaining formats seconds, minutes, hours, days, and expired cleanly", () => {
    assert.equal(formatGrantRemaining(0), "Expired");
    assert.equal(formatGrantRemaining(-12), "Expired");
    assert.equal(formatGrantRemaining(45), "45s");
    assert.equal(formatGrantRemaining(0.5), "1s");
    assert.equal(formatGrantRemaining(59.5), "1m");
    assert.equal(formatGrantRemaining(2580), "43m");
    assert.equal(formatGrantRemaining(3599.5), "1h");
    assert.equal(formatGrantRemaining(3600), "1h");
    assert.equal(formatGrantRemaining(3720), "1h 2m");
    assert.equal(formatGrantRemaining(86399.5), "1d");
    assert.equal(formatGrantRemaining(86400), "1d");
    assert.equal(formatGrantRemaining(90000), "1d 1h");
    assert.equal(formatGrantRemaining(null), null);
    assert.equal(formatGrantRemaining(Number.NaN), null);
  });

  test("getGrantBarState applies remaining-time thresholds (<=20% warning, <=10% critical)", () => {
    assert.equal(getGrantBarState(null), "unknown");
    assert.equal(getGrantBarState(100), "normal");
    assert.equal(getGrantBarState(20.1), "normal");
    assert.equal(getGrantBarState(20), "warning");
    assert.equal(getGrantBarState(10.1), "warning");
    assert.equal(getGrantBarState(10), "critical");
    assert.equal(getGrantBarState(0), "critical");
  });

  test("getGrantRemaining prefers live expiresAt and falls back to remainingSeconds", () => {
    const nowMs = Date.parse("2026-12-26T13:17:00Z");
    const live = getGrantRemaining({
      grantedAt: "2026-12-26T13:00:00Z",
      expiresAt: "2026-12-26T14:00:00Z",
      durationSeconds: 3600,
      remainingSeconds: 9999,
    }, nowMs);
    assert.equal(live.remainingSeconds, 2580);
    assert.equal(live.totalSeconds, 3600);
    assert.equal(live.percent, 71.67);
    assert.equal(live.expired, false);
    assert.equal(live.state, "normal");

    // Derives total duration from grantedAt -> expiresAt when durationSeconds absent
    const derived = getGrantRemaining({
      grantedAt: "2026-12-26T13:00:00Z",
      expiresAt: "2026-12-26T14:00:00Z",
    }, Date.parse("2026-12-26T13:51:00Z"));
    assert.equal(derived.remainingSeconds, 540);
    assert.equal(derived.totalSeconds, 3600);
    assert.equal(derived.percent, 15);
    assert.equal(derived.state, "warning");

    // Critical at <= 10%
    const critical = getGrantRemaining({
      grantedAt: "2026-12-26T13:00:00Z",
      expiresAt: "2026-12-26T14:00:00Z",
      durationSeconds: 3600,
    }, Date.parse("2026-12-26T13:55:00Z"));
    assert.equal(critical.remainingSeconds, 300);
    assert.equal(critical.percent, 8.33);
    assert.equal(critical.state, "critical");

    // Expired when expiresAt <= nowMs
    const expired = getGrantRemaining({
      expiresAt: "2026-12-26T13:00:00Z",
      durationSeconds: 3600,
    }, nowMs);
    assert.equal(expired.remainingSeconds, 0);
    assert.equal(expired.percent, 0);
    assert.equal(expired.expired, true);
    assert.equal(expired.state, "critical");

    // Falls back to remainingSeconds when expiresAt is absent
    const fallback = getGrantRemaining({
      durationSeconds: 1000,
      remainingSeconds: 500,
    }, nowMs);
    assert.equal(fallback.remainingSeconds, 500);
    assert.equal(fallback.percent, 50);
    assert.equal(fallback.expired, false);
    assert.equal(fallback.state, "normal");

    // Counts down remainingSeconds-only grants using receivedAtMs
    const countdown = getGrantRemaining({
      durationSeconds: 100,
      remainingSeconds: 30,
    }, nowMs + 20_000, nowMs);
    assert.equal(countdown.remainingSeconds, 10);
    assert.equal(countdown.percent, 10);
    assert.equal(countdown.expired, false);
    assert.equal(countdown.state, "critical");

    const countdownExpired = getGrantRemaining({
      durationSeconds: 100,
      remainingSeconds: 30,
    }, nowMs + 45_000, nowMs);
    assert.equal(countdownExpired.remainingSeconds, 0);
    assert.equal(countdownExpired.expired, true);

    // Negative remainingSeconds without expiresAt is treated as expired
    const negExpired = getGrantRemaining({
      durationSeconds: 600,
      remainingSeconds: -5,
    }, nowMs);
    assert.equal(negExpired.remainingSeconds, 0);
    assert.equal(negExpired.percent, 0);
    assert.equal(negExpired.expired, true);
    assert.equal(negExpired.state, "critical");
  });

  test("normalizeRuntimeVersionsPayload filters malformed grants and guards non-strings", () => {
    const payload = normalizeRuntimeVersionsPayload({
      threads: {
        "t-valid": {
          activeGrants: [
            {
              id: "grant-1",
              kind: "ssh",
              target: "hq0",
              scope: "host-ssh",
              grantedAt: "2026-12-26T13:00:00Z",
              expiresAt: "2026-12-26T14:00:00Z",
              durationSeconds: 3600,
              remainingSeconds: 2580,
            },
            {
              // Missing both id and kind -> filtered out
              target: "hq1",
            },
            "not-an-object",
            null,
            {
              id: "grant-2",
              kind: { bad: true },
              target: 123,
              scope: ["bad"],
              grantedAt: "not-a-date",
              expiresAt: 456,
              durationSeconds: -10,
              remainingSeconds: "300",
            },
            {
              id: "grant-neg",
              kind: "ssh",
              target: "hq1",
              remainingSeconds: -5,
            },
          ],
        },
        "t-non-array": {
          activeGrants: { id: "bad" },
        },
        "t-null": {
          activeGrants: null,
        },
      },
    });

    assert.equal(payload.threads["t-valid"].activeGrants.length, 3);
    assert.deepEqual(payload.threads["t-valid"].activeGrants[0], {
      id: "grant-1",
      kind: "ssh",
      target: "hq0",
      scope: "host-ssh",
      grantedAt: "2026-12-26T13:00:00Z",
      expiresAt: "2026-12-26T14:00:00Z",
      durationSeconds: 3600,
      remainingSeconds: 2580,
    });
    assert.deepEqual(payload.threads["t-valid"].activeGrants[1], {
      id: "grant-2",
      kind: null,
      target: null,
      scope: null,
      grantedAt: null,
      expiresAt: null,
      durationSeconds: null,
      remainingSeconds: 300,
    });
    assert.equal(payload.threads["t-valid"].activeGrants[2].remainingSeconds, 0);
    assert.deepEqual(payload.threads["t-non-array"].activeGrants, []);
    assert.deepEqual(payload.threads["t-null"].activeGrants, []);
  });

  test("renders nothing extra when activeGrants is absent, null, empty, or all expired", () => {
    const nowMs = Date.parse("2026-12-26T15:00:00Z");
    const fixture = normalizeRuntimeVersionsPayload({
      latest: { agentGuard: "g1" },
      threads: {
        "t-absent": { agentGuard: "g1" },
        "t-null": { agentGuard: "g1", activeGrants: null },
        "t-empty": { agentGuard: "g1", activeGrants: [] },
        "t-expired": {
          agentGuard: "g1",
          activeGrants: [
            {
              id: "g-old",
              kind: "ssh",
              target: "hq0",
              expiresAt: "2026-12-26T14:00:00Z",
              durationSeconds: 3600,
            },
          ],
        },
        "t-expired-only": {
          activeGrants: [
            {
              id: "g-old-only",
              kind: "ssh",
              target: "hq0",
              expiresAt: "2026-12-26T14:00:00Z",
              durationSeconds: 3600,
            },
          ],
        },
      },
    });
    const React = { useSyncExternalStore: () => fixture };
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

    for (const id of ["t-absent", "t-null", "t-empty", "t-expired"]) {
      const out = Details({ threadId: id, now: nowMs });
      assert.ok(out);
      assert.equal(collectNodes(out, (n) => n.props?.["data-t3-runtime-grants"]).length, 0);
      assert.equal(collectNodes(out, (n) => n.props?.role === "progressbar").length, 0);
    }
    assert.equal(Details({ threadId: "t-expired-only", now: nowMs }), null);
  });

  test("renders multiple active grants with hover/focus details and remaining-time bars (even without version fields)", () => {
    const nowMs = Date.parse("2026-12-26T13:17:00Z");
    const fixture = normalizeRuntimeVersionsPayload({
      threads: {
        "t-grants-only": {
          activeGrants: [
            {
              id: "grant-ssh-1",
              kind: "ssh",
              target: "hq0",
              scope: "host-ssh",
              grantedAt: "2026-12-26T13:00:00Z",
              expiresAt: "2026-12-26T14:00:00Z",
              durationSeconds: 3600,
              remainingSeconds: 2580,
            },
            {
              id: "grant-db-2",
              kind: "db",
              target: "pg-read",
              scope: "postgres:readonly",
              grantedAt: "2026-12-26T12:22:00Z",
              expiresAt: "2026-12-26T13:22:00Z",
              durationSeconds: 3600,
            },
            {
              id: "grant-expired",
              kind: "lan-egress",
              target: "10.0.0.5",
              expiresAt: "2026-12-26T13:10:00Z",
              durationSeconds: 1800,
            },
          ],
        },
      },
    });
    const states = [];
    let stateIdx = 0;
    const React = {
      useSyncExternalStore: () => fixture,
      useState: (initial) => {
        const idx = stateIdx++;
        if (idx >= states.length) {
          states.push(typeof initial === "function" ? initial() : initial);
        }
        return [
          states[idx],
          (next) => {
            states[idx] = typeof next === "function" ? next(states[idx]) : next;
          },
        ];
      },
      useEffect: () => {},
    };
    const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);
    const render = () => {
      stateIdx = 0;
      return Details({ threadId: "t-grants-only", now: nowMs });
    };

    const out = render();
    assert.ok(out);

    const section = collectNodes(out, (n) => n.props?.["data-t3-runtime-grants"] === "t-grants-only");
    assert.equal(section.length, 1);

    const grantCount = collectNodes(out, (n) => n.props?.className === "t3-rt-grant-count");
    assert.equal(grantCount[0].props.children, "2");

    const chipLabels = collectNodes(out, (n) => n.props?.className === "t3-rt-grant-chip-label").map((n) => n.props.children);
    assert.deepEqual(chipLabels, ["SSH · hq0", "DB · pg-read"]);

    const chipTimes = collectNodes(out, (n) => String(n.props?.className ?? "").startsWith("t3-rt-grant-chip-time")).map((n) => n.props.children);
    assert.deepEqual(chipTimes, ["43m", "5m"]);

    const buttons = collectNodes(out, (n) => n.type === "button" && String(n.props?.className ?? "").includes("t3-rt-grant-chip"));
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].props["aria-expanded"], "false");
    assert.equal(buttons[1].props["aria-expanded"], "false");
    // No detail card rendered before hover/focus/click
    assert.equal(collectNodes(out, (n) => n.props?.className === "t3-rt-grant-popover").length, 0);

    // Hovering chip 1 opens its shared detail card below the list
    buttons[0].props.onMouseEnter();
    const hovered0 = render();
    const popover0 = collectNodes(hovered0, (n) => n.props?.className === "t3-rt-grant-popover");
    assert.equal(popover0.length, 1);
    const bar0 = collectNodes(hovered0, (n) => n.props?.role === "progressbar");
    assert.equal(bar0.length, 1);
    assert.equal(bar0[0].props["aria-label"], "SSH · hq0 remaining time");
    assert.equal(bar0[0].props["aria-valuenow"], 72);
    const fill0 = collectNodes(hovered0, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill"));
    assert.ok(fill0[0].props.className.includes("t3-rt-res-fill--normal"));
    assert.equal(fill0[0].props.style.width, "max(71.67%, 6px)");

    // Hovering chip 2 switches the shared detail card cleanly without moving chip 2
    buttons[1].props.onMouseEnter();
    const hovered1 = render();
    const buttons1 = collectNodes(hovered1, (n) => n.type === "button" && String(n.props?.className ?? "").includes("t3-rt-grant-chip"));
    assert.equal(buttons1[1].props["aria-expanded"], "true");
    const popover1 = collectNodes(hovered1, (n) => n.props?.className === "t3-rt-grant-popover");
    assert.equal(popover1.length, 1);
    assert.equal(popover1[0].props.id, buttons1[1].props["aria-controls"]);
    const bar1 = collectNodes(hovered1, (n) => n.props?.role === "progressbar");
    assert.equal(bar1.length, 1);
    assert.equal(bar1[0].props["aria-label"], "DB · pg-read remaining time");
    assert.equal(bar1[0].props["aria-valuenow"], 8);
    const fill1 = collectNodes(hovered1, (n) => String(n.props?.className ?? "").includes("t3-rt-res-fill"));
    assert.ok(fill1[0].props.className.includes("t3-rt-res-fill--critical"));
    assert.equal(fill1[0].props.style.width, "max(8.33%, 6px)");

    // Leaving the grants section closes the hover card
    const section1 = collectNodes(hovered1, (n) => n.props?.["data-t3-runtime-grants"] === "t-grants-only")[0];
    section1.props.onMouseLeave();
    const closed = render();
    assert.equal(collectNodes(closed, (n) => n.props?.className === "t3-rt-grant-popover").length, 0);
  });

  test("newly arriving grant uses fresh Date.now() immediately (no stale mount clock)", () => {
    let fakeNow = Date.parse("2026-12-26T12:00:00Z");
    const origDateNow = Date.now;
    Date.now = () => fakeNow;
    try {
      let currentSnapshot = normalizeRuntimeVersionsPayload({
        threads: { "t-late": { agentGuard: "g1", activeGrants: [] } },
      });
      const states = [];
      let stateIdx = 0;
      const React = {
        useSyncExternalStore: () => currentSnapshot,
        useState: (initial) => {
          const idx = stateIdx++;
          if (idx >= states.length) {
            states.push(typeof initial === "function" ? initial() : initial);
          }
          return [states[idx], (v) => { states[idx] = typeof v === "function" ? v(states[idx]) : v; }];
        },
        useEffect: () => {},
      };
      const Details = createRuntimeDetailsComponent(React, fakeJsx, fakeJsx, null);

      // Initial mount at 12:00 with no grants
      stateIdx = 0;
      Details({ threadId: "t-late" });

      // 2 hours later (14:00), a 30-minute grant arrives (expires 14:29)
      fakeNow = Date.parse("2026-12-26T14:00:00Z");
      currentSnapshot = normalizeRuntimeVersionsPayload({
        threads: {
          "t-late": {
            agentGuard: "g1",
            activeGrants: [
              {
                id: "g-late",
                kind: "ssh",
                target: "hq0",
                grantedAt: "2026-12-26T13:59:00Z",
                expiresAt: "2026-12-26T14:29:00Z",
                durationSeconds: 1800,
              },
            ],
          },
        },
      });
      stateIdx = 0;
      const out = Details({ threadId: "t-late" });
      const chipTimes = collectNodes(out, (n) => String(n.props?.className ?? "").startsWith("t3-rt-grant-chip-time")).map((n) => n.props.children);
      assert.deepEqual(chipTimes, ["29m"]);
    } finally {
      Date.now = origDateNow;
    }
  });
});
