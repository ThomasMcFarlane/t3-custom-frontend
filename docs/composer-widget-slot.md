# Pinned-Above-Composer Widget Slot (`t3.widget.v1`)

Each chat pane renders a generic `<ComposerWidgetSlot />` directly above its
composer inside `[data-chat-composer-stack="true"]`. Each split pane owns its
own slot independently.

The slot supports two widget sources:

1. **Configured embeddable URL widgets (`T3_COMPOSER_EMBEDS`)**
2. **Inline `html_render` pinned widgets (`t3:pin_widget` / `t3:unpin_widget`)**

Both sources can also draft or submit messages into their owning chat pane via
the generic composer bridge (`t3:draft_message` / `t3:send_message`).

## Runtime Configuration (`T3_COMPOSER_EMBEDS`)

Configure optional embeddable URL widgets on the asset server via the
`T3_COMPOSER_EMBEDS` environment variable (JSON array of `{ "id": string, "url": string }`,
validated to `http:` and `https:` URLs only, defaulting to `[]`):

```bash
T3_COMPOSER_EMBEDS='[{"id":"status-bar","url":"https://widgets.example.com/composer-bar"}]'
```

The asset server exposes the validated configuration at `GET /t3-custom-config.json`
through the standard ML-DSA-44 signed response pipeline:

```json
{
  "composerEmbeds": [
    { "id": "status-bar", "url": "https://widgets.example.com/composer-bar" }
  ]
}
```

## Embed Widget Protocol (`t3.widget.v1`)

### Initial Query Parameters

For each configured embed, the slot mounts an `<iframe>` with initial query
parameters:

```text
?chat_key=<enc>&thread_id=<enc>&workspace=<enc>&project=<enc>&title=<enc>&theme=<dark|light>
```

Embed iframes start hidden (`display: none`, zero height, zero visible chrome)
until they opt in with `visible: true`.

### Handshake & Context Updates

When the iframe loads, or when it posts `t3:widget_ready` (origin-verified
against `new URL(embed.url).origin` and `event.source === iframe.contentWindow`),
and whenever chat metadata, theme, or `expanded` state changes, the host sends:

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

## Inline `html_render` Pinned Widgets

Trusted host iframes (`sandbox="allow-scripts"` with opaque `"null"` origin, or
same-origin frames marked `data-t3-openui-frame="true"`) can pin an HTML snippet
above their owning chat pane's composer:

```js
// Pin or update a widget in the owning pane
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:pin_widget",
  id: "checklist-v1",
  title: "Release Checklist",
  html: "<!doctype html><html><body>...</body></html>",
  height: 160,
  collapsed: false,
}, "*");

// Unpin by id (omit id to unpin all widgets in the owning pane)
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:unpin_widget",
  id: "checklist-v1",
}, "*");
```

Pinned widgets render inside a minimal collapsible wrapper bar (title, chevron,
unpin button) with a sandboxed `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer">`.

## Composer Bridge (`t3:draft_message` / `t3:send_message`)

Both trusted `html_render` iframes and configured embed iframes can populate or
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
