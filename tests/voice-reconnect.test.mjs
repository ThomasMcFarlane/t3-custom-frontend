import test from "node:test";
import assert from "node:assert/strict";

import {
  shouldPreserveVoiceSession,
  matchVoiceSession,
  acquireVoiceSession,
  selectVoiceSession,
} from "../src/voice-reconnect.mjs";

function makeFakeSession(key, { ownerKey = "env:thread-1", phase = "idle", errorCode } = {}) {
  const listeners = new Set();
  const session = {
    key: { ...key },
    ownerKey,
    state: errorCode ? { phase, error: "failed", errorAction: "retry", errorCode } : { phase, error: null, errorAction: null },
    disposed: false,
    disposeCalls: 0,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setState(next) {
      session.state = next;
      for (const fn of [...listeners]) fn();
    },
    dispose() {
      session.disposed = true;
      session.disposeCalls += 1;
      listeners.clear();
    },
    get listenerCount() {
      return listeners.size;
    },
  };
  return session;
}

test("shouldPreserveVoiceSession preserves active phases and retryable transcription errors", () => {
  for (const phase of ["preparing", "recording", "transcribing", "post-processing"]) {
    const s = makeFakeSession({ grantId: "g1" }, { ownerKey: "t1", phase });
    assert.equal(shouldPreserveVoiceSession(s, "t1"), true, `phase ${phase} should be preserved`);
    assert.equal(shouldPreserveVoiceSession(s, "t2"), false, `mismatched ownerKey should not match`);
    assert.equal(shouldPreserveVoiceSession(s), true, `omitted ownerKey checks session state only`);
  }

  const retryable = makeFakeSession(
    { grantId: "g1" },
    { ownerKey: "t1", phase: "error", errorCode: "transcription-failed" }
  );
  assert.equal(shouldPreserveVoiceSession(retryable, "t1"), true);

  const nonRetryable = makeFakeSession(
    { grantId: "g1" },
    { ownerKey: "t1", phase: "error", errorCode: "microphone-blocked" }
  );
  assert.equal(shouldPreserveVoiceSession(nonRetryable, "t1"), false);

  const idle = makeFakeSession({ grantId: "g1" }, { ownerKey: "t1", phase: "idle" });
  assert.equal(shouldPreserveVoiceSession(idle, "t1"), false);

  const disposed = makeFakeSession({ grantId: "g1" }, { ownerKey: "t1", phase: "recording" });
  disposed.dispose();
  assert.equal(shouldPreserveVoiceSession(disposed, "t1"), false);
  assert.equal(shouldPreserveVoiceSession(null, "t1"), false);
});

test("idle session is disposed immediately when prepared turns null", () => {
  const sessions = new Map();
  const listeners = new Set();
  let notifications = 0;
  listeners.add(() => {
    notifications += 1;
  });

  const p1 = { id: "conn-1" };
  const key1 = { prepared: p1, grantId: "g1", cloudProvider: undefined, cloudModel: undefined, onDevice: false };
  const release = acquireVoiceSession(sessions, listeners, key1, (k) => makeFakeSession(k, { phase: "idle" }));

  const s = selectVoiceSession(sessions, key1, true);
  assert.ok(s);
  assert.equal(sessions.get(s), 1);

  release();
  assert.equal(s.disposed, true);
  assert.equal(s.disposeCalls, 1);
  assert.equal(sessions.size, 0);
  assert.equal(selectVoiceSession(sessions, { ...key1, prepared: null }, false), null);
  assert.equal(notifications, 2);
});

test("active recording survives prepared null -> reconnect with new prepared handle", () => {
  const sessions = new Map();
  const listeners = new Set();
  const p1 = { id: "conn-1" };
  const p2 = { id: "conn-2" };
  const base = { grantId: "g1", cloudProvider: undefined, cloudModel: undefined, onDevice: false };

  const release1 = acquireVoiceSession(sessions, listeners, { ...base, prepared: p1 }, (k) =>
    makeFakeSession(k, { phase: "recording" })
  );
  const s1 = selectVoiceSession(sessions, { ...base, prepared: p1 }, true);
  assert.ok(s1);

  // Server disconnects: prepared becomes null, effect cleanup runs release1().
  release1();
  assert.equal(s1.disposed, false, "active recording must not be disposed on disconnect");
  assert.equal(s1.key.prepared, null, "stale prepared handle is cleared while offline");
  assert.equal(sessions.get(s1), 0);
  assert.equal(s1.listenerCount, 1);

  // While offline (ready = false), selectVoiceSession still returns the live session.
  assert.equal(selectVoiceSession(sessions, { ...base, prepared: null }, false), s1);

  // Server reconnects with a new prepared handle p2.
  let createdCount = 0;
  const release2 = acquireVoiceSession(sessions, listeners, { ...base, prepared: p2 }, (k) => {
    createdCount += 1;
    return makeFakeSession(k);
  });
  assert.equal(createdCount, 0, "must reuse preserved session instead of creating a new one");
  assert.equal(s1.key.prepared, p2, "preserved session must receive the new prepared handle");
  assert.equal(sessions.get(s1), 1);
  assert.equal(s1.listenerCount, 0, "pending dispose watcher is detached after re-acquire");
  assert.equal(selectVoiceSession(sessions, { ...base, prepared: p2 }, true), s1);

  // Finish recording -> idle, then unmount disposes cleanly.
  s1.setState({ phase: "idle", error: null, errorAction: null });
  release2();
  assert.equal(s1.disposed, true);
  assert.equal(sessions.size, 0);
});

test("stopping while offline preserves retryable error until reconnect and retry", () => {
  const sessions = new Map();
  const listeners = new Set();
  const p1 = { id: "conn-1" };
  const p2 = { id: "conn-2" };
  const base = { grantId: "g1", cloudProvider: "openai", cloudModel: undefined, onDevice: false };

  const release1 = acquireVoiceSession(sessions, listeners, { ...base, prepared: p1 }, (k) =>
    makeFakeSession(k, { phase: "recording" })
  );
  const s1 = selectVoiceSession(sessions, { ...base, prepared: p1 }, true);

  // Disconnect while recording.
  release1();
  assert.equal(s1.disposed, false);

  // User stops recording while still offline -> transcribing -> transcription-failed.
  s1.setState({ phase: "transcribing", error: null, errorAction: null });
  assert.equal(s1.disposed, false);

  s1.setState({
    phase: "error",
    error: "Voice transcription failed.",
    errorAction: "retry",
    errorCode: "transcription-failed",
  });
  assert.equal(s1.disposed, false, "retryable transcription error stays alive for Retry");
  assert.equal(selectVoiceSession(sessions, { ...base, prepared: null }, false), s1);

  // Server reconnects with p2 -> session re-acquired and prepared updated for Retry.
  const release2 = acquireVoiceSession(sessions, listeners, { ...base, prepared: p2 }, (k) =>
    makeFakeSession(k)
  );
  assert.equal(selectVoiceSession(sessions, { ...base, prepared: p2 }, true), s1);
  assert.equal(s1.key.prepared, p2);

  s1.setState({ phase: "idle", error: null, errorAction: null });
  release2();
  assert.equal(s1.disposed, true);
});

test("cancelling while offline immediately disposes detached session", () => {
  const sessions = new Map();
  const listeners = new Set();
  let notifications = 0;
  listeners.add(() => {
    notifications += 1;
  });

  const p1 = { id: "conn-1" };
  const base = { grantId: "g1", cloudProvider: undefined, cloudModel: undefined, onDevice: false };
  const release = acquireVoiceSession(sessions, listeners, { ...base, prepared: p1 }, (k) =>
    makeFakeSession(k, { phase: "recording" })
  );
  const s1 = selectVoiceSession(sessions, { ...base, prepared: p1 }, true);

  release();
  assert.equal(s1.disposed, false);

  // User clicks Cancel while still offline.
  s1.setState({ phase: "idle", error: null, errorAction: null });
  assert.equal(s1.disposed, true, "detached session disposes once no longer active/retryable");
  assert.equal(sessions.size, 0);
  assert.equal(selectVoiceSession(sessions, { ...base, prepared: null }, false), null);
  assert.equal(notifications, 2);
});

test("matchVoiceSession isolates different grants, providers, models, and onDevice modes", () => {
  const p1 = { id: "conn-1" };
  const p2 = { id: "conn-2" };
  const s = makeFakeSession(
    { prepared: p1, grantId: "g1", cloudProvider: "openrouter", cloudModel: "m1", onDevice: false },
    { phase: "recording" }
  );

  assert.equal(
    matchVoiceSession(s, { prepared: p2, grantId: "g1", cloudProvider: "openrouter", cloudModel: "m1", onDevice: false }),
    true
  );
  assert.equal(
    matchVoiceSession(s, { prepared: p2, grantId: "g2", cloudProvider: "openrouter", cloudModel: "m1", onDevice: false }),
    false
  );
  assert.equal(
    matchVoiceSession(s, { prepared: p2, grantId: "g1", cloudProvider: "openai", cloudModel: "m1", onDevice: false }),
    false
  );
  assert.equal(
    matchVoiceSession(s, { prepared: p2, grantId: "g1", cloudProvider: "openrouter", cloudModel: "m2", onDevice: false }),
    false
  );
  assert.equal(
    matchVoiceSession(s, { prepared: null, grantId: "g1", cloudProvider: "openrouter", cloudModel: "m1", onDevice: true }),
    false
  );
});

test("selectVoiceSession returns preserved on-device session while ready is false", () => {
  const sessions = new Map();
  const listeners = new Set();
  const onDeviceKey = {
    prepared: null,
    grantId: "g1",
    cloudProvider: undefined,
    cloudModel: undefined,
    onDevice: true,
  };

  const release1 = acquireVoiceSession(sessions, listeners, onDeviceKey, (k) =>
    makeFakeSession(k, { phase: "recording" })
  );
  const s1 = selectVoiceSession(sessions, onDeviceKey, true);
  assert.ok(s1);

  // When ready flips false, useSpeechSession passes onDevice: ready && prepared === null (false).
  release1();
  assert.equal(s1.disposed, false);
  assert.equal(
    selectVoiceSession(sessions, { ...onDeviceKey, onDevice: false }, false),
    s1,
    "offline selection must not reject a preserved on-device session when onDevice is ambiguous"
  );

  // When ready is true again, onDevice isolation still applies.
  assert.equal(selectVoiceSession(sessions, { ...onDeviceKey, onDevice: false }, true), null);
  assert.equal(selectVoiceSession(sessions, onDeviceKey, true), s1);

  const release2 = acquireVoiceSession(sessions, listeners, onDeviceKey, (k) => makeFakeSession(k));
  assert.equal(sessions.get(s1), 1);

  s1.setState({ phase: "idle", error: null, errorAction: null });
  release2();
  assert.equal(s1.disposed, true);
  assert.equal(sessions.size, 0);
});

test("selectVoiceSession supports ready raw-audio sessions with null grantId", () => {
  const sessions = new Map();
  const listeners = new Set();
  const rawAudioKey = {
    prepared: null,
    grantId: null,
    cloudProvider: undefined,
    cloudModel: undefined,
    onDevice: true,
  };

  const release = acquireVoiceSession(sessions, listeners, rawAudioKey, (k) =>
    makeFakeSession(k, { phase: "recording" })
  );
  const s = selectVoiceSession(sessions, rawAudioKey, true);
  assert.ok(s);
  assert.equal(selectVoiceSession(sessions, rawAudioKey, false), null);

  s.setState({ phase: "idle", error: null, errorAction: null });
  release();
  assert.equal(s.disposed, true);
  assert.equal(sessions.size, 0);
});
