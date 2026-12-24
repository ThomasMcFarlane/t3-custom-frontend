import test from "node:test";
import assert from "node:assert/strict";
import { createComposerBridge } from "../src/t3-composer-bridge.mjs";

function makeAsyncComposerEnv({ initialDraft = "", clearDelayMs = 45, chatKey = "hq0:t1" } = {}) {
  const sentMessages = [];
  let hidden = false;

  let rangeCollapsed = false;

  const composer = {
    tagName: "DIV",
    isConnected: true,
    contentEditable: "true",
    textContent: initialDraft,
    innerText: initialDraft,
    attributes: new Map([["contenteditable", "true"]]),
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    },
    focus() {},
    dispatchEvent() {},
    closest(sel) {
      if (typeof sel === "string" && sel.includes("data-t3-split-chat")) return pane;
      if (hidden && typeof sel === "string" && sel.includes("[hidden]")) return pane;
      return null;
    },
  };

  let clearTimer = null;
  const button = {
    tagName: "BUTTON",
    disabled: false,
    isConnected: true,
    getAttribute(name) {
      return name === "type" ? "submit" : null;
    },
    click() {
      sentMessages.push(composer.textContent);
      if (clearTimer !== null) clearTimeout(clearTimer);
      clearTimer = setTimeout(() => {
        clearTimer = null;
        composer.textContent = "";
        composer.innerText = "";
      }, clearDelayMs);
    },
  };

  let currentChatKey = chatKey;
  const pane = {
    isConnected: true,
    get dataset() {
      return { t3SplitChat: currentChatKey };
    },
    getAttribute(name) {
      if (name === "data-t3-split-chat") return currentChatKey;
      if (name === "aria-hidden") return hidden ? "true" : null;
      return null;
    },
    get hidden() {
      return hidden;
    },
    querySelectorAll(sel) {
      if (hidden) return [];
      if (sel.includes("contenteditable")) return [composer];
      if (sel.includes('button[type="submit"]:not([disabled])')) return button.disabled ? [] : [button];
      if (sel.includes('button[type="submit"][disabled]')) return button.disabled ? [button] : [];
      return [];
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    },
  };

  const doc = {
    contains(el) {
      return el === composer || el === pane || el === button;
    },
    querySelectorAll(sel) {
      if (sel.includes("data-t3-split-chat")) return [pane];
      return [];
    },
    querySelector(sel) {
      if (sel.includes("data-t3-split-chat")) return pane;
      return null;
    },
    createRange() {
      rangeCollapsed = false;
      return {
        selectNodeContents() {
          rangeCollapsed = false;
        },
        collapse() {
          rangeCollapsed = true;
        },
      };
    },
    execCommand(cmd, _ui, val) {
      if (cmd === "insertText") {
        const nextText = rangeCollapsed ? `${composer.innerText}${val}` : val;
        composer.textContent = nextText;
        composer.innerText = nextText;
        return true;
      }
      if (cmd === "delete") {
        composer.textContent = "";
        composer.innerText = "";
        return true;
      }
      return true;
    },
  };
  composer.ownerDocument = doc;

  const win = {
    document: doc,
    getSelection() {
      return { removeAllRanges() {}, addRange() {} };
    },
  };

  return {
    composer,
    pane,
    doc,
    win,
    sentMessages,
    setHidden(v) {
      hidden = Boolean(v);
    },
    setChatKey(nextKey) {
      currentChatKey = nextKey;
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("mo-ewlmz8 A: mid-send draft() is preserved in queueState.originalDraft across next queued send", async () => {
  const env = makeAsyncComposerEnv({ initialDraft: "old draft", clearDelayMs: 35 });
  const bridge = createComposerBridge({ documentImpl: env.doc, windowImpl: env.win });

  const p1 = bridge.send({ targetChatKey: "hq0:t1", text: "first", mode: "replace", requestId: "a1" });
  const p2 = bridge.send({ targetChatKey: "hq0:t1", text: "second", mode: "replace", requestId: "a2" });

  // While first is in flight and second is queued, draft() updates the user's draft
  await sleep(5);
  const d = bridge.draft({ targetChatKey: "hq0:t1", text: "mid-send draft", mode: "replace" });
  assert.equal(d.ok, true);

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "composer_update_failed");
  assert.equal(r2.ok, true);
  await sleep(120);
  assert.equal(env.composer.textContent, "mid-send draft");
});

test("mo-ewlmz8 B: append send clears originalDraft so subsequent replace send does not re-insert sent draft", async () => {
  const env = makeAsyncComposerEnv({ initialDraft: "user prefix", clearDelayMs: 30 });
  const bridge = createComposerBridge({ documentImpl: env.doc, windowImpl: env.win });

  const p1 = bridge.send({ targetChatKey: "hq0:t1", text: "appended", mode: "append", requestId: "b1" });
  const p2 = bridge.send({ targetChatKey: "hq0:t1", text: "followup", mode: "replace", requestId: "b2" });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(env.sentMessages[0].includes("user prefix"), true);
  assert.equal(env.sentMessages[1], "followup");

  await sleep(120);
  assert.equal(env.composer.textContent, "");
});

test("mo-ewlmz8 C: rapid second send right after ack inherits originalDraft while delayed restore is pending", async () => {
  const env = makeAsyncComposerEnv({ initialDraft: "precious draft", clearDelayMs: 60 });
  const bridge = createComposerBridge({ documentImpl: env.doc, windowImpl: env.win });

  const r1 = await bridge.send({ targetChatKey: "hq0:t1", text: "msg1", mode: "replace", requestId: "c1" });
  assert.equal(r1.ok, true);

  // Fire second send immediately after ack, while composer hasn't restored yet
  const r2 = await bridge.send({ targetChatKey: "hq0:t1", text: "msg2", mode: "replace", requestId: "c2" });
  assert.equal(r2.ok, true);

  await sleep(160);
  assert.equal(env.composer.textContent, "precious draft");
});

test("mo-ewlmz8 D: restores draft if a queued send fails because the pane hid between sends", async () => {
  const env = makeAsyncComposerEnv({ initialDraft: "keep me", clearDelayMs: 30 });
  const bridge = createComposerBridge({ documentImpl: env.doc, windowImpl: env.win });

  const p1 = bridge.send({ targetChatKey: "hq0:t1", text: "msg1", mode: "replace", requestId: "d1" });
  const p2 = bridge.send({ targetChatKey: "hq0:t1", text: "msg2", mode: "replace", requestId: "d2" });

  const r1 = await p1;
  assert.equal(r1.ok, true);
  // Hide the pane right as send 1 finishes, before send 2 runs
  env.setHidden(true);

  const r2 = await p2;
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "composer_not_found");

  await sleep(120);
  assert.equal(env.composer.textContent, "keep me");
});

test("mo-ewlmz8 R1 F1: replace then append (queued and rapid after ack) preserves unsent originalDraft", async () => {
  // Queued replace -> append
  const env1 = makeAsyncComposerEnv({ initialDraft: "DRAFT", clearDelayMs: 30 });
  const bridge1 = createComposerBridge({ documentImpl: env1.doc, windowImpl: env1.win });
  const [q1, q2] = await Promise.all([
    bridge1.send({ targetChatKey: "hq0:t1", text: "m1", mode: "replace", requestId: "f1-q1" }),
    bridge1.send({ targetChatKey: "hq0:t1", text: "m2", mode: "append", requestId: "f1-q2" }),
  ]);
  assert.equal(q1.ok, true);
  assert.equal(q2.ok, true);
  assert.deepEqual(env1.sentMessages, ["m1", "m2"]);
  await sleep(120);
  assert.equal(env1.composer.textContent, "DRAFT");

  // Rapid append right after replace ack while delayed restore is pending
  const env2 = makeAsyncComposerEnv({ initialDraft: "DRAFT2", clearDelayMs: 60 });
  const bridge2 = createComposerBridge({ documentImpl: env2.doc, windowImpl: env2.win });
  const a1 = await bridge2.send({ targetChatKey: "hq0:t1", text: "m1", mode: "replace", requestId: "f1-a1" });
  assert.equal(a1.ok, true);
  const a2 = await bridge2.send({ targetChatKey: "hq0:t1", text: "m2", mode: "append", requestId: "f1-a2" });
  assert.equal(a2.ok, true);
  await sleep(160);
  assert.equal(env2.composer.textContent, "DRAFT2");
});

test("mo-ewlmz8 R1 F2: pending restore never leaks draft across threads when composer element is reused", async () => {
  const env = makeAsyncComposerEnv({ initialDraft: "SECRET_T1", clearDelayMs: 60, chatKey: "hq0:t1" });
  const bridge = createComposerBridge({ documentImpl: env.doc, windowImpl: env.win });

  const r1 = await bridge.send({ targetChatKey: "hq0:t1", text: "msg-t1", mode: "replace", requestId: "f2-1" });
  assert.equal(r1.ok, true);

  // Switch the same pane/composer element to thread t2 before the 20ms restore poll fires
  env.setChatKey("hq0:t2");
  env.composer.textContent = "";
  env.composer.innerText = "";

  const r2 = await bridge.send({ targetChatKey: "hq0:t2", text: "msg-t2", mode: "replace", requestId: "f2-2" });
  assert.equal(r2.ok, true);
  await sleep(160);
  assert.equal(env.composer.textContent, "");
});

test("mo-ewlmz8 R1 C-typed: typing a new draft during pending restore preserves the typed draft", async () => {
  const env = makeAsyncComposerEnv({ initialDraft: "OLD_DRAFT", clearDelayMs: 60 });
  const bridge = createComposerBridge({ documentImpl: env.doc, windowImpl: env.win });

  const r1 = await bridge.send({ targetChatKey: "hq0:t1", text: "msg1", mode: "replace", requestId: "ct-1" });
  assert.equal(r1.ok, true);

  // User types a new draft before the old restore fires
  env.composer.textContent = "NEW_TYPED_DRAFT";
  env.composer.innerText = "NEW_TYPED_DRAFT";

  const r2 = await bridge.send({ targetChatKey: "hq0:t1", text: "msg2", mode: "replace", requestId: "ct-2" });
  assert.equal(r2.ok, true);
  await sleep(160);
  assert.equal(env.composer.textContent, "NEW_TYPED_DRAFT");
});

test("mo-ewlmz8 R1 F3: draft(append) while lastSentText is still in composer appends to originalDraft, not sent text", async () => {
  const env = makeAsyncComposerEnv({ initialDraft: "orig", clearDelayMs: 60 });
  const bridge = createComposerBridge({ documentImpl: env.doc, windowImpl: env.win });

  const r1 = await bridge.send({ targetChatKey: "hq0:t1", text: "sent-msg", mode: "replace", requestId: "f3-1" });
  assert.equal(r1.ok, true);
  assert.equal(env.composer.textContent, "sent-msg");

  const d = bridge.draft({ targetChatKey: "hq0:t1", text: "extra note", mode: "append" });
  assert.equal(d.ok, true);
  assert.equal(env.composer.textContent, "orig\nextra note");
});

test("mo-ewlmz8 R2: cross-thread switch during in-flight, queued, or draft(append) never leaks t1 draft into t2", async () => {
  // 1. t1 send in flight -> switch to t2 (empty) -> send to t2
  const env1 = makeAsyncComposerEnv({ initialDraft: "SECRET_T1", clearDelayMs: 40, chatKey: "hq0:t1" });
  const b1 = createComposerBridge({ documentImpl: env1.doc, windowImpl: env1.win });
  const p1a = b1.send({ targetChatKey: "hq0:t1", text: "m1", mode: "replace", requestId: "r2-1a" });
  env1.setChatKey("hq0:t2");
  env1.composer.textContent = "";
  env1.composer.innerText = "";
  const p1b = b1.send({ targetChatKey: "hq0:t2", text: "m2", mode: "replace", requestId: "r2-1b" });
  const [, r1b] = await Promise.all([p1a, p1b]);
  assert.equal(r1b.ok, true);
  await sleep(140);
  assert.equal(env1.composer.textContent, "");

  // 2. t1 send in flight -> switch to t2 (holding T2_DRAFT) -> send to t2 -> keeps T2_DRAFT
  const env2 = makeAsyncComposerEnv({ initialDraft: "SECRET_T1", clearDelayMs: 40, chatKey: "hq0:t1" });
  const b2 = createComposerBridge({ documentImpl: env2.doc, windowImpl: env2.win });
  const p2a = b2.send({ targetChatKey: "hq0:t1", text: "m1", mode: "replace", requestId: "r2-2a" });
  env2.setChatKey("hq0:t2");
  env2.composer.textContent = "T2_DRAFT";
  env2.composer.innerText = "T2_DRAFT";
  const p2b = b2.send({ targetChatKey: "hq0:t2", text: "m2", mode: "replace", requestId: "r2-2b" });
  const [, r2b] = await Promise.all([p2a, p2b]);
  assert.equal(r2b.ok, true);
  await sleep(140);
  assert.equal(env2.composer.textContent, "T2_DRAFT");

  // 3. t1 send1 acked + send2 queued -> switch to t2 -> send to t2 -> no SECRET_T1 leak
  const env3 = makeAsyncComposerEnv({ initialDraft: "SECRET_T1", clearDelayMs: 40, chatKey: "hq0:t1" });
  const b3 = createComposerBridge({ documentImpl: env3.doc, windowImpl: env3.win });
  const p3a = b3.send({ targetChatKey: "hq0:t1", text: "m1", mode: "replace", requestId: "r2-3a" });
  const p3b = b3.send({ targetChatKey: "hq0:t1", text: "m1b", mode: "replace", requestId: "r2-3b" });
  await p3a;
  env3.setChatKey("hq0:t2");
  env3.composer.textContent = "";
  env3.composer.innerText = "";
  const p3c = b3.send({ targetChatKey: "hq0:t2", text: "m2", mode: "replace", requestId: "r2-3c" });
  const [, r3c] = await Promise.all([p3b, p3c]);
  assert.equal(r3c.ok, true);
  await sleep(140);
  assert.equal(env3.composer.textContent, "");

  // 4. t1 restore pending -> switch to t2 whose composer holds same text as t1's lastSentText -> draft(append) on t2
  const env4 = makeAsyncComposerEnv({ initialDraft: "SECRET_T1", clearDelayMs: 60, chatKey: "hq0:t1" });
  const b4 = createComposerBridge({ documentImpl: env4.doc, windowImpl: env4.win });
  const r4a = await b4.send({ targetChatKey: "hq0:t1", text: "hi", mode: "replace", requestId: "r2-4a" });
  assert.equal(r4a.ok, true);
  env4.setChatKey("hq0:t2");
  env4.composer.textContent = "hi";
  env4.composer.innerText = "hi";
  const d4 = b4.draft({ targetChatKey: "hq0:t2", text: "note", mode: "append" });
  assert.equal(d4.ok, true);
  assert.equal(env4.composer.textContent, "hi\nnote");
});
