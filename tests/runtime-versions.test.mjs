import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  RUNTIME_VERSIONS_PATH,
  createRuntimeDetailsComponent,
  createRuntimeTooltipComponent,
  createRuntimeVersionsStore,
  formatCliVersion,
  formatComponentLabel,
  formatShortDigest,
  formatShortVersion,
  getRuntimeStatus,
  normalizeRuntimeVersionsPayload,
  resolveRuntimeVersionsUrl,
} from "../src/runtime-versions.mjs";

function makeFakeReact(snapshotRef) {
  return {
    useSyncExternalStore(subscribe, getSnapshot) {
      if (subscribe) {
        // Keep test synchronous without leaking timers.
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

  test("formatCliVersion and formatComponentLabel", () => {
    assert.equal(formatCliVersion({ name: "agy", version: "2.1.0" }), "agy 2.1.0");
    assert.equal(formatCliVersion({ name: "claude" }), "claude");
    assert.equal(formatCliVersion({ version: "1.0.0" }), "1.0.0");
    assert.equal(formatCliVersion(null), null);
    assert.equal(formatComponentLabel("agentRuntimeDigest"), "Pod image");
    assert.equal(formatComponentLabel("agentGuard"), "agent-guard");
    assert.equal(formatComponentLabel("ais"), ".ais");
    assert.equal(formatComponentLabel("cli"), "CLI");
  });
});

describe("getRuntimeStatus", () => {
  test("returns Up to date when matching latest", () => {
    const latest = {
      agentRuntimeDigest: "sha256:111111111111222222222222",
      agentGuard: "abc123",
      ais: "def456",
      clis: { agy: "2.0.0" },
    };
    const entry = {
      agentRuntimeDigest: "sha256:111111111111222222222222",
      agentGuard: "abc123",
      ais: "def456",
      cli: { name: "agy", version: "2.0.0" },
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

  test("detects drift against latest even when outdatedComponents is empty", () => {
    const status = getRuntimeStatus(
      {
        agentGuard: "old-sha",
        cli: { name: "codex", version: "0.9.0" },
        updateAvailable: false,
        restartRequired: false,
      },
      {
        agentGuard: "new-sha",
        clis: { codex: "1.0.0" },
      },
    );
    assert.equal(status.state, "update");
    assert.equal(status.label, "Update available");
    assert.deepEqual(status.outdatedComponents, ["agentGuard", "cli"]);
  });
});

describe("normalizeRuntimeVersionsPayload", () => {
  test("rejects invalid payloads", () => {
    assert.equal(normalizeRuntimeVersionsPayload(null), null);
    assert.equal(normalizeRuntimeVersionsPayload([]), null);
    assert.equal(normalizeRuntimeVersionsPayload({}), null);
    assert.equal(normalizeRuntimeVersionsPayload({ threads: [] }), null);
  });

  test("accepts valid payload shape", () => {
    const normalized = normalizeRuntimeVersionsPayload({
      latest: { agentGuard: "123" },
      threads: { t1: { podName: "agent-run-1" } },
    });
    assert.deepEqual(normalized.latest, { agentGuard: "123" });
    assert.deepEqual(normalized.threads.t1, { podName: "agent-run-1" });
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
    assert.equal(lastArgs.length, 1);
    assert.equal(lastArgs[0], RUNTIME_VERSIONS_PATH);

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
});
