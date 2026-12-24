import test from "node:test";
import assert from "node:assert/strict";

import {
  clearAndroidThreadNotification,
  isAndroidShell,
  notifyAndroidThread,
  openAndroidNotificationSettings,
  registerAndroidDeepLinkHandler,
  syncAndroidMetadata,
  syncAndroidTheme,
} from "../src/mobile-bridge.mjs";

test("mo-f03ml7: mobile bridge is a safe no-op when T3InfinityAndroid is absent", () => {
  const win = {};
  assert.equal(isAndroidShell(win), false);
  assert.equal(syncAndroidTheme("#000000", true, win), false);
  assert.equal(syncAndroidMetadata({ groups: [{ id: "g1", name: "Games" }] }, win), false);
  assert.equal(notifyAndroidThread({ threadId: "t1", title: "Hi" }, win), false);
  assert.equal(clearAndroidThreadNotification("hq0:t1", win), false);
  assert.equal(openAndroidNotificationSettings({}, win), false);
});

test("mo-f03ml7: mobile bridge validates payloads and forwards calls to T3InfinityAndroid", () => {
  const calls = [];
  const win = {
    T3InfinityAndroid: {
      setThemeColor: (hex, dark) => calls.push(["theme", hex, dark]),
      syncMetadata: (json) => calls.push(["meta", JSON.parse(json)]),
      notify: (json) => {
        calls.push(["notify", JSON.parse(json)]);
        return true;
      },
      clearThreadNotifications: (key) => calls.push(["clear", key]),
      openNotificationSettings: (t, id, name) => calls.push(["settings", t, id, name]),
    },
  };

  assert.equal(isAndroidShell(win), true);
  assert.equal(syncAndroidTheme("not-a-hex", true, win), false);
  assert.equal(syncAndroidTheme("#000000", true, win), true);

  assert.equal(
    syncAndroidMetadata(
      {
        groups: [{ id: "games", name: "Games" }, { id: "", name: "Bad" }],
        threads: [{ id: "hq0:t1", name: "Aftermath" }],
      },
      win,
    ),
    true,
  );

  assert.equal(
    notifyAndroidThread(
      {
        threadId: "t1",
        environmentId: "hq0",
        title: "Aftermath",
        body: "Needs your decision",
        kind: "needs_input",
        groupId: "games",
        groupName: "Games",
      },
      win,
    ),
    true,
  );

  assert.equal(clearAndroidThreadNotification("hq0:t1", win), true);
  assert.equal(
    openAndroidNotificationSettings({ scopeType: "group", scopeId: "games", scopeName: "Games" }, win),
    true,
  );

  assert.deepEqual(calls[0], ["theme", "#000000", true]);
  assert.deepEqual(calls[1], [
    "meta",
    { groups: [{ id: "games", name: "Games" }], threads: [{ id: "hq0:t1", name: "Aftermath" }] },
  ]);
  assert.deepEqual(calls[2], [
    "notify",
    {
      threadKey: "hq0:t1",
      threadId: "t1",
      environmentId: "hq0",
      title: "Aftermath",
      body: "Needs your decision",
      kind: "needs_input",
      groupId: "games",
      groupName: "Games",
    },
  ]);
  assert.deepEqual(calls[3], ["clear", "hq0:t1"]);
  assert.deepEqual(calls[4], ["settings", "group", "games", "Games"]);
});

test("mo-f03ml7: registerAndroidDeepLinkHandler normalises deep-link targets and cleans up", () => {
  const win = {};
  const opened = [];
  const dispose = registerAndroidDeepLinkHandler((target) => {
    opened.push(target);
    return true;
  }, win);

  assert.equal(win.__t3InfinityOpenThread({ environmentId: "hq0", threadId: "mcp:launch:abc" }), true);
  assert.equal(win.__t3InfinityOpenThread({ threadId: "" }), false);
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: "mcp:launch:abc", threadKey: "hq0:mcp:launch:abc" }]);

  dispose();
  assert.equal(win.__t3InfinityOpenThread, undefined);
});
