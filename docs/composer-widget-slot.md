# Pinned-Above-Composer Widget Slot (`t3.widget.v1`)

Each chat pane renders a generic `<ComposerWidgetSlot />` directly above its
composer inside `[data-chat-composer-stack="true"]`. Each split pane owns its
own slot independently, and pinned widgets persist per thread in `localStorage`.

Widgets are 100% dynamically driven by agents at runtime through two generic
mechanisms:

1. **Trusted `html_render` `postMessage` (`t3:pin_widget` / `t3:unpin_widget`)**
2. **Assistant chat directives (`[[pin-widget:...]]` / `[[unpin-widget:...]]`)**

Both inline sandboxed HTML widgets and `http:` / `https:` URL embeds are
supported. Both can also draft or submit messages into their owning chat pane
via the generic composer bridge (`t3:draft_message` / `t3:send_message`).

## Mechanism A: `html_render` `postMessage` (`t3.widget.v1`)

Trusted host iframes (`sandbox="allow-scripts"` with opaque `"null"` origin, or
same-origin frames marked `data-t3-openui-frame="true"`) can pin, update, or
unpin widgets in their owning `[data-t3-split-chat]` pane:

```js
// Pin or update an inline HTML widget
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:pin_widget",
  id: "checklist-v1", // or widgetId
  title: "Release Checklist",
  html: "<!doctype html><html><body>...</body></html>",
  height: 160,
  collapsed: false,
}, "*");

// Pin or update an http(s) URL embed widget
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:pin_widget",
  id: "status-bar",
  title: "Status",
  url: "https://widgets.example.com/embed/status",
  height: 44,
}, "*");

// Unpin by id/widgetId (omit to unpin all widgets in the owning pane)
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:unpin_widget",
  id: "checklist-v1",
}, "*");
```

Calling `t3:pin_widget` with an existing `id` or `widgetId` updates that widget
in place. Frames outside a `[data-t3-split-chat]` pane are ignored.

## Mechanism B: Assistant Chat Directives

Agents can emit directives directly in assistant messages outside fenced and
inline code blocks:

```text
[[pin-widget:id="status-bar" url="https://widgets.example.com/embed/status" title="Status"]]
[[unpin-widget:id="status-bar"]]
```

- Raw directive syntax is stripped from rendered assistant markdown (including
  incomplete trailing directives while streaming).
- Directives are processed in chronological message order per thread and tracked
  by message/directive ID so re-renders never re-pin a widget that the user
  dismissed or a later message unpinned.
- `url` values are strictly validated to `http:` or `https:` schemes.

## URL Embed Protocol (`t3.widget.v1`)

### Initial Query Parameters

For each pinned URL embed, the slot mounts an `<iframe>` with initial query
parameters:

```text
?chat_key=<enc>&thread_id=<enc>&workspace=<enc>&project=<enc>&title=<enc>&theme=<dark|light>
```

### Handshake & Context Updates

When the iframe loads, when it posts `t3:widget_ready` (origin-verified against
`new URL(widget.url).origin` and `event.source === iframe.contentWindow`), and
whenever chat metadata, theme, or `expanded` state changes, the host sends:

```js
{
  protocol: "t3.widget.v1",
  type: "t3:widget_context",
  chatKey,
  threadId,
  environmentId,
  workspacePath,
  projectKey,
  projectName,
  threadTitle,
  theme,    // "dark" | "light"
  expanded, // boolean
}
```

### Reporting Visibility & Height

The embed posts `t3:widget_state` to show, hide, or resize itself:

```js
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:widget_state",
  visible: true,     // false hides the embed completely
  height: 44,        // clamped to >= 28px and CSS max-height: min(45dvh, 360px)
  expanded: false,   // or collapsed: true
  title: "Status",   // optional iframe accessible title
  badge: "2",        // optional metadata
  iconUrl: null,     // optional http(s) or data:image/* URL
}, "*");
```

## Persistence & Controls

- Active widgets are saved per `chatKey` in `localStorage` under
  `t3code:composer-widgets:v1:<chatKey>` with safe `try/catch` handling and a
  per-entry byte size guard.
- Inline HTML widgets render in a collapsible wrapper card with a subtle unpin
  button (`×`) and `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer">`.
- URL embeds can hide via `t3:widget_state` (`visible: false`) or be dismissed
  by the user via the unpin button (`×`).

## Composer Bridge (`t3:draft_message` / `t3:send_message`)

Both trusted `html_render` iframes and pinned URL embed iframes can populate or
submit the owning pane's composer:

```js
window.parent.postMessage({
  type: "t3:draft_message", // or "t3:send_message"
  text: "Approved items 1 and 3.",
  mode: "replace",          // or "append"
  requestId: "req-1",       // optional; deduplicates send requests
}, "*");
```

The host replies with:

```js
{ type: "t3:composer_result", requestId: "req-1", ok: true, action: "draft" }
```

Error codes include `composer_not_found` and `duplicate_request`.

## In-App Thread Navigation (`t3:open_thread` / `t3:open_thread_result`)

Both pinned `t3.widget.v1` URL embed iframes and trusted `html_render` iframes
can navigate the host T3 app to a specific thread in-app without opening a new
tab or triggering a full page reload.

### Embed / iframe -> Host

```js
window.parent.postMessage({
  protocol: "t3.widget.v1", // required for pinned URL embeds; optional for trusted html_render frames
  type: "t3:open_thread",
  href: "t3-thread://v2/<environmentId>/<threadId>", // optional if environmentId + threadId are provided
  environmentId: "<envId>", // optional if href is provided
  threadId: "<threadId>",   // optional if href is provided
  requestId: "nav-1",       // optional correlation ID echoed in the ack
}, "*");
```

- The host accepts either non-empty `environmentId` and `threadId` strings or a
  `href` matching `^t3-thread://v2/([^/?#]+)/([^/?#]+)$` (with URL-decoded
  segments).
- Non-`t3-thread://v2/` schemes (such as `javascript:` or `https:`), missing
  segments, path traversal segments, and control characters are rejected.
- Navigation uses the host router and updates the active split pane when split
  view is open. The host never calls `window.open` or assigns `window.location`.

### Host -> Embed / iframe Ack

The host replies to `event.source` (verified by exact `event.source === iframe.contentWindow`
and `event.origin === widget.origin` for URL embeds, or trusted OpenUI frame
checks for `html_render` frames):

```js
// Success
{
  protocol: "t3.widget.v1",
  type: "t3:open_thread_result",
  requestId: "nav-1",
  ok: true,
}

// Rejection or error
{
  protocol: "t3.widget.v1",
  type: "t3:open_thread_result",
  requestId: "nav-1",
  ok: false,
  error: "invalid t3-thread://v2/ href",
}
```
