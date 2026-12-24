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

  const button = {
    tagName: "BUTTON",
    disabled: false,
    isConnected: true,
    getAttribute(name) {
      return name === "type" ? "submit" : null;
    },
    click() {
      sentMessages.push(composer.textContent);
      setTimeout(() => {
        composer.textContent = "";
        composer.innerText = "";
      }, clearDelayMs);
    },
  };

  const pane = {
    isConnected: true,
    dataset: { t3SplitChat: chatKey },
    getAttribute(name) {
      if (name === "data-t3-split-chat") return chatKey;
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
  assert.equal(r2.ok, true);
  await sleep(120);
  assert.equal(env.composer.textContent, "mid-send draft");
  void r1;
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
