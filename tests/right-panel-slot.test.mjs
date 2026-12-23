import assert from "node:assert/strict";
import test from "node:test";
import {
  RIGHT_PANELS_STORAGE_KEY,
  WIDGET_PROTOCOL,
  buildRightPanelContextMessage,
  extractRightPanelsFromPayload,
  filterRightPanelsByScope,
  handleRightPanelMessage,
  loadRightPanelsFromGlobals,
  mergeRightPanelLists,
  resolveRightPanelUrl,
  validateRightPanelEntry,
} from "../src/right-panel-slot.mjs";
import { expandWidgetUrlTemplate } from "../src/t3-composer-bridge.mjs";

test("validateRightPanelEntry accepts valid descriptors and rejects unsafe inputs", () => {
  const valid = validateRightPanelEntry({
    id: "tasks",
    title: "Tasks",
    icon: "list",
    url: "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    scopes: ["inbox", "project", "thread", "invalid"],
  });
  assert.deepEqual(valid, {
    id: "tasks",
    title: "Tasks",
    icon: "list",
    url: "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    scopes: ["inbox", "project", "thread"],
  });

  assert.equal(validateRightPanelEntry({ id: "", url: "https://widgets.example.com/panel" }), null);
  assert.equal(validateRightPanelEntry({ id: "bad", url: "javascript:alert(1)" }), null);
  assert.equal(validateRightPanelEntry(null), null);
});

test("extractRightPanelsFromPayload and mergeRightPanelLists deduplicate by id", () => {
  const extracted = extractRightPanelsFromPayload({
    rightPanels: [
      { id: "a", title: "A1", url: "https://widgets.example.com/a1" },
    ],
    defaultRightPanels: [
      { id: "a", title: "A2", url: "https://widgets.example.com/a2" },
      { id: "b", title: "B", url: "https://widgets.example.com/b" },
    ],
  });
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].title, "A2");
  assert.equal(extracted[1].id, "b");

  const merged = mergeRightPanelLists(extracted, [
    { id: "b", title: "B-override", url: "https://widgets.example.com/b2" },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].title, "B-override");
});

test("loadRightPanelsFromGlobals merges window.__T3_INFINITY_CONFIG__ and localStorage", () => {
  const storage = new Map([
    [
      RIGHT_PANELS_STORAGE_KEY,
      JSON.stringify([
        { id: "local", title: "Local Panel", url: "https://widgets.example.com/local" },
      ]),
    ],
  ]);
  const panels = loadRightPanelsFromGlobals({
    windowImpl: {
      __T3_INFINITY_CONFIG__: {
        rightPanels: [
          { id: "global", title: "Global Panel", url: "https://widgets.example.com/global" },
        ],
      },
    },
    storageImpl: { getItem: (k) => storage.get(k) ?? null },
  });
  assert.deepEqual(panels.map((p) => p.id), ["global", "local"]);
});

test("expandWidgetUrlTemplate and resolveRightPanelUrl expand all panel placeholders", () => {
  const url = expandWidgetUrlTemplate(
    "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    {
      scope: "project",
      project: "org/repo",
      threadId: "thr-123",
      theme: "light",
      origin: "https://app.example.com",
    },
  );
  assert.equal(
    url,
    "https://widgets.example.com/embed/panel?scope=project&project=org%2Frepo&thread=thr-123&theme=light&parentOrigin=https%3A%2F%2Fapp.example.com",
  );

  const resolved = resolveRightPanelUrl(
    {
      id: "panel",
      title: "Panel",
      url: "https://widgets.example.com/embed/panel?scope={scope}&theme={theme}&parentOrigin={origin}",
    },
    { scope: "inbox", theme: "dark", origin: "https://app.example.com" },
  );
  assert.equal(resolved.origin, "https://widgets.example.com");
  assert.ok(resolved.url.includes("scope=inbox"));
  assert.ok(resolved.url.includes("theme=dark"));
});

test("filterRightPanelsByScope respects optional scopes array", () => {
  const panels = [
    { id: "all", title: "All", url: "https://widgets.example.com/all" },
    { id: "inbox-only", title: "Inbox", url: "https://widgets.example.com/in", scopes: ["inbox"] },
    { id: "thread-only", title: "Thread", url: "https://widgets.example.com/th", scopes: ["thread"] },
  ];
  assert.deepEqual(filterRightPanelsByScope(panels, "inbox").map((p) => p.id), ["all", "inbox-only"]);
  assert.deepEqual(filterRightPanelsByScope(panels, "thread").map((p) => p.id), ["all", "thread-only"]);
  assert.deepEqual(filterRightPanelsByScope(panels, "project").map((p) => p.id), ["all"]);
});

test("buildRightPanelContextMessage emits full t3.widget.v1 context payload", () => {
  const msg = buildRightPanelContextMessage({
    widgetId: "tasks",
    scope: "project",
    projectKey: "org/repo",
    threadId: "thr-1",
    theme: "light",
    cssVars: { "--card": "#fff" },
  });
  assert.deepEqual(msg, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_context",
    widgetId: "tasks",
    scope: "project",
    projectKey: "org/repo",
    project: "org/repo",
    threadId: "thr-1",
    theme: "light",
    expanded: true,
    cssVars: { "--card": "#fff" },
  });
});

test("handleRightPanelMessage verifies origin/source and handles ready, state, open_thread, composer_submit", async () => {
  const posted = [];
  const iframe = { contentWindow: { postMessage: (data, origin) => posted.push({ data, origin }) } };
  const ctx = buildRightPanelContextMessage({ widgetId: "tasks", scope: "thread", projectKey: "org/repo", threadId: "thr-1", theme: "dark" });

  // Wrong origin rejected
  const rejected = await handleRightPanelMessage(
    {
      origin: "https://evil.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready" },
    },
    { iframe, expectedOrigin: "https://widgets.example.com", widgetId: "tasks", getContext: () => ctx },
  );
  assert.equal(rejected, false);
  assert.equal(posted.length, 0);

  // Ready posts context
  const readyOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready" },
    },
    { iframe, expectedOrigin: "https://widgets.example.com", widgetId: "tasks", getContext: () => ctx },
  );
  assert.equal(readyOk, true);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].data.type, "t3:widget_context");

  // State callback invoked
  let seenState = null;
  const stateOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", title: "Tasks (3)" },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      onState: (d) => { seenState = d; },
    },
  );
  assert.equal(stateOk, true);
  assert.equal(seenState.title, "Tasks (3)");

  // Composer submit delegates to deliverComposerMessage signature and posts t3:composer_result ack
  const submitted = [];
  const submitOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:composer_submit",
        requestId: "answer-moq-1",
        text: "Hello",
        mode: "append",
        threadId: "thr-target",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      chatKey: "hq0:thr-1",
      composerDeliver: async (payload) => {
        submitted.push(payload);
        return { ok: true, action: payload.action };
      },
    },
  );
  assert.equal(submitOk, true);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].action, "send");
  assert.equal(submitted[0].owningChatKey, "hq0:thr-1");
  assert.equal(submitted[0].data.text, "Hello");
  assert.equal(submitted[0].data.threadId, "thr-target");
  assert.deepEqual(posted.at(-1), {
    origin: "https://widgets.example.com",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_result",
      requestId: "answer-moq-1",
      ok: true,
      action: "send",
    },
  });

  // t3:send_message and t3:draft_message also route and ack with protocol: t3.widget.v1
  const draftOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:draft_message",
        requestId: "draft-1",
        text: "Draft reply",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      chatKey: "hq0:thr-1",
      composerDeliver: async (payload) => ({ ok: true, action: payload.action }),
    },
  );
  assert.equal(draftOk, true);
  assert.deepEqual(posted.at(-1).data, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:composer_result",
    requestId: "draft-1",
    ok: true,
    action: "draft",
  });

  // t3:open_thread invokes handler with exact target and posts t3:open_thread_result
  const opened = [];
  const openOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_thread",
        requestId: "open-1",
        environmentId: "hq0",
        threadId: "thr-target",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      openThreadHandler: (target) => {
        opened.push(target);
        return { ok: true };
      },
    },
  );
  assert.equal(openOk, true);
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: "thr-target" }]);
  assert.deepEqual(posted.at(-1).data, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:open_thread_result",
    requestId: "open-1",
    ok: true,
  });
});
