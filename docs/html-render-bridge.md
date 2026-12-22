# HTML Render Widget-State and Composer Bridge

Sandboxed `html_render` iframes (`sandbox="allow-scripts"`) and host-marked OpenUI
iframes (`data-t3-openui-frame="true"`) can persist JSON widget state in Momento
and draft or send messages into their owning T3 chat pane through the host
`postMessage` bridge.

The host never sends Momento Bearer tokens to iframes. It resolves `thread_id`
from the owning split pane (with route `/<envId>/<threadId>` fallback) and
resolves `frame_id` from `payload.frame_id` / `payload.frameId` or DOM attribute
fallback (`data-frame-id`, `data-attachment-id`, `id`, `name`, or deterministic
iframe index).

## Security Rules

- Only host-embedded iframes that are either opaque sandboxed
  (`allow-scripts` without `allow-same-origin`, `event.origin === "null"`) or
  same-origin with `data-t3-openui-frame="true"` can call the bridge.
- Widget state JSON must be at most `65536` bytes (UTF-8).
- `thread_id` and `frame_id` must be non-empty strings up to `256` characters.
- Composer `text` must be a non-empty string up to `65536` characters.

## Momento Widget-State Protocol (`momento.bridge.v1`)

### Automatic Hydration on Load

Send `widget_state_ready` when the iframe loads:

```js
window.parent.postMessage({
  protocol: "momento.bridge.v1",
  type: "widget_state_ready",
  frame_id: "checklist-v1", // optional; host falls back to iframe attributes/index
}, "*");
```

The host replies with:

```js
{
  protocol: "momento.bridge.v1",
  type: "momento:widget_state",
  frame_id: "checklist-v1",
  thread_id: "<resolved-thread-id>",
  found: true,
  item: { thread_id, frame_id, project, state, revision, updated_at, updated_by }
}
```

### Explicit Actions

All actions use `{ protocol: "momento.bridge.v1", type: "action", requestId, action, payload }`
and reply with `{ protocol: "momento.bridge.v1", type: "momento:action_result", requestId, ok, result | error }`.

- `widget_state_get`: `{ frame_id? }` -> `{ found, item }`
- `widget_state_set`: `{ frame_id?, state, project?, expected_revision?, immediate? }` ->
  debounced (`250ms` per `(threadId, frameId)`, flushed on `pagehide`/`beforeunload`, or immediate when `immediate: true`)
  `PUT /api/v1/widget-states`. Omit `expected_revision` for last-write-wins.
- `widget_state_delete`: `{ frame_id? }` -> `{ deleted }`

## Composer Draft and Send Protocol

Iframes can populate or submit the owning pane composer using either top-level
messages or `momento.bridge.v1` actions.

### Top-Level Format

```js
window.parent.postMessage({
  type: "t3:draft_message", // or "t3:send_message"
  text: "Approved items 1 and 3.",
  mode: "replace", // or "append"
  requestId: "req-1", // optional; deduplicates send requests
}, "*");
```

The host replies with:

```js
{ type: "t3:composer_result", requestId: "req-1", ok: true, action: "draft" }
```

### Bridge Action Format (`momento.bridge.v1`)

- `t3_draft_message`: `{ text, mode?: "replace" | "append" }`
- `t3_send_message`: `{ text, mode?: "replace" | "append" }`

Error codes include `composer_not_found` and `duplicate_request`.

## Copy-Pasteable `html_render` Author Snippet

```html
<script>
(() => {
  const PROTO = "momento.bridge.v1";
  const FRAME_ID = "my-widget-v1";
  let seq = 0;
  const pending = new Map();

  function call(action, payload) {
    const requestId = `${FRAME_ID}-${++seq}`;
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      window.parent.postMessage({ protocol: PROTO, type: "action", requestId, action, payload }, "*");
    });
  }

  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || msg.protocol !== PROTO) return;
    if (msg.type === "momento:widget_state" && msg.frame_id === FRAME_ID) {
      if (msg.found && msg.item) window.onWidgetHydrate?.(msg.item.state);
      return;
    }
    if (msg.type === "momento:action_result" && pending.has(msg.requestId)) {
      const { resolve, reject } = pending.get(msg.requestId);
      pending.delete(msg.requestId);
      msg.ok ? resolve(msg.result) : reject(new Error(msg.error || "Bridge error"));
    }
  });

  window.widgetBridge = {
    hydrate: () => window.parent.postMessage({ protocol: PROTO, type: "widget_state_ready", frame_id: FRAME_ID }, "*"),
    save: (state, opts = {}) => call("widget_state_set", { frame_id: FRAME_ID, state, ...opts }),
    clear: () => call("widget_state_delete", { frame_id: FRAME_ID }),
    draft: (text, mode = "replace") => call("t3_draft_message", { text, mode }),
    send: (text, mode = "replace") => call("t3_send_message", { text, mode }),
  };

  window.widgetBridge.hydrate();
})();
</script>
```
