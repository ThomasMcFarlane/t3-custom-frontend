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

// Pin or update an http(s) URL embed widget (optionally registering a background attention feed)
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:pin_widget",
  id: "status-bar",
  title: "Status",
  url: "https://widgets.example.com/embed/status",
  height: 44,
  attentionFeed: {
    id: "status-feed",
    url: "https://widgets.example.com/embed/attention-feed",
  },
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

### Right-Panel Pinning & Self-Unpinning

Configured custom right-panel embeds (`RightPanelSurfaceFrame`) can also pin
same-origin URL widgets into the active chat pane below the default bottom pill:

- `t3:pin_widget` from a right panel requires a `url` matching the panel's own
  origin (HTML payloads and cross-origin `url` / `attentionFeed` values are
  rejected).
- `t3:unpin_widget` from a right panel requires an explicit `id` / `widgetId`
  and only unpins URL widgets whose origin matches the panel's origin.
- Pinned URL embeds (`EmbedWidgetFrame`, non-default) can unpin themselves by
  posting `t3:unpin_widget` with their own `id` / `widgetId` (or omitting `id`)
  and support persisted collapse/expand (`collapsed: true` renders a compact
  header card).
- Both `RightPanelSurfaceFrame` and `EmbedWidgetFrame` include `pinnedWidgetIds`
  (and `pinned` on `EmbedWidgetFrame`) inside `t3:widget_context` so embeds can
  reflect live pin state.

## Mechanism B: Assistant Chat Directives

Agents can emit directives directly in assistant messages outside fenced and
inline code blocks:

```text
[[pin-widget:id="status-bar" url="https://widgets.example.com/embed/status" title="Status"]]
[[unpin-widget:id="status-bar"]]
[[register-attention-feed:status-feed|https://widgets.example.com/embed/attention-feed]]
[[unregister-attention-feed:status-feed]]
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
  projectIconUrl, // optional safe data:image/* or https:// icon URL for the active project
  threadTitle,
  threadTitles,   // default widgets only: Record<chatKey | threadId, humanTitle> (raw IDs omitted)
  projectIcons,   // default widgets only: Record<projectKey | projectName, safeIconUrl>
  theme,          // "dark" | "light"
  expanded,       // boolean
  voiceDockActive,// boolean
  voiceJoined,    // boolean (true when voiceJoinMode !== "none")
  voiceJoinMode,  // "none" | "side" (collapsed desktop fallback) | "inline" (rendered inside pill header)
}
```

### Inline Voice Status & Controls (`t3:host_voice_status` / `t3:voice_action`)

Default bottom-pill embeds can advertise `capabilities: { inlineVoice: true }`
(or `supportsInlineVoice: true`) in `t3:widget_ready` to render active voice
transcription and controls inline on the pill header row (between counters and
the chevron) in both collapsed and expanded states on desktop and mobile:

- While an active, visible default embed advertises `inlineVoice: true`, the
  host hides its external `.t3-composer-voice-dock` (`data-voice-join-mode="inline"`),
  sets `voiceJoinMode: "inline"` in `t3:widget_context`, and pushes live
  `t3:host_voice_status` snapshots (`active`, `phase`, `transcript`, `level`,
  `elapsedMs`, `recordingStartedAt`, `error`, `errorCode`, `errorAction`,
  `download`, `actions`).
- The embed sends `t3:voice_action` (`action: "stop" | "cancel" | "start" | "retry" | "skip_post_processing" | "cancel_download"`,
  with optional `chatKey`) back to the host. Non-default widgets, embeds that
  have not advertised `inlineVoice`, unverified origins, and mismatched
  `chatKey` values are rejected.
- If the embed hides (`visible: false`), reloads without advertising
  `inlineVoice`, unmounts, or the voice error requires opening voice settings
  (`errorAction: "settings"`), the host falls back to the external voice dock
  automatically.

### Reporting Visibility & Height

The embed posts `t3:widget_state` to show, hide, or resize itself:

```js
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:widget_state",
  chatKey: "env-1:thread-42", // optional; recommended for warm default embeds to tag the active thread
  visible: true,              // false hides the embed completely
  height: 44,                 // clamped to >= 28px and CSS max-height: min(45dvh, 360px)
  expanded: false,            // or collapsed: true
  title: "Status",            // optional iframe accessible title
  badge: "2",                 // optional metadata
  iconUrl: null,              // optional http(s) or data:image/* URL
}, "*");
```

- **Thread-switch safety (`chatKey`)**: Warm default embeds stay mounted at the
  split-pane level across thread switches and receive updated `t3:widget_context`
  messages without reloading. Embeds should echo the active `chatKey` from
  `t3:widget_context` on every `t3:widget_state` message. When `chatKey` is
  present, the host enforces an exact match against the active thread before
  updating visible state (out-of-order reports for another thread never leak into
  the active thread). When `chatKey` is omitted after a thread switch, the host
  ignores untagged reports during the post-switch grace window (and strictly
  rejects untagged reports once an embed has sent a tagged `chatKey`). Single-
  thread embeds that omit `chatKey` on initial mount remain supported.

## Persistence & Controls

- Active widgets are saved per `chatKey` in `localStorage` under
  `t3code:composer-widgets:v1:<chatKey>` with safe `try/catch` handling and a
  per-entry byte size guard.
- Inline HTML widgets render in a collapsible wrapper card with a subtle unpin
  button (`×`) and `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer">`.
- URL embeds can hide via `t3:widget_state` (`visible: false`) or be dismissed
  by the user via the unpin button (`×`).

## Composer Bridge (`t3:draft_message` / `t3:send_message`)

Both trusted `html_render` iframes and pinned `t3.widget.v1` URL embed iframes
can populate or submit a composer.

```js
window.parent.postMessage({
  protocol: "t3.widget.v1", // required for EmbedWidgetFrame handler; optional for html_render frames
  type: "t3:draft_message", // or "t3:send_message"
  text: "Approved items 1 and 3.",
  mode: "replace",          // or "append"
  requestId: "req-1",       // optional; deduplicates send requests
  // Optional cross-thread target (defaults to owning pane when omitted):
  chatKey: "env-1:thread-42",
  // Or environmentId + threadId, or href: "t3-thread://v2/env-1/thread-42"
}, "*");
```

The host replies with:

```js
{
  protocol: "t3.widget.v1",
  type: "t3:composer_result",
  requestId: "req-1",
  ok: true,
  action: "send", // or "draft"
}
```

- When the target matches the owning pane or an already-visible split pane,
  delivery runs synchronously against that pane's composer.
- When targeting another thread that is not currently visible, the host
  navigates in-app (`openThread`) and delivers the queued message once that
  thread's composer mounts (with a timeout and a `t3:composer_result` ack).
- Error codes include `composer_not_found` and `duplicate_request`.

## Widget Attention & `Pending` Sidebar Integration (`t3:widget_attention`)

The host maintains a host-agnostic, reactive, `localStorage`-persisted
attention store (`t3code:widget-attention:v1`) that surfaces any thread with
`state: "needs_input"` in the sidebar `Pending` section, even when that thread
is closed or unmounted.

### Single-Chat Form (Mounted `EmbedWidgetFrame`)

A mounted `t3.widget.v1` embed iframe reports attention for its owning chat
(or an explicit target):

```js
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:widget_attention",
  state: "needs_input", // or "none"
  count: 1,             // optional, defaults to 1
  label: "Question",    // optional display label
}, "*");
```

Unpinning a widget automatically clears its attention entry for that chat.

### Multi-Chat / Snapshot Form (Hidden Background Attention Feed)

A registered background attention-feed iframe reports attention across multiple
chats at once:

```js
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:widget_attention",
  mode: "replace", // default "replace"; "patch" updates only listed targets
  items: [
    { chatKey: "env-1:thread-1", state: "needs_input", count: 1, label: "Input needed" },
    { environmentId: "env-1", threadId: "thread-2", state: "needs_input" },
    { href: "t3-thread://v2/env-1/thread-3", state: "needs_input" },
    { threadId: "thread-4", state: "needs_input" }, // resolved via host thread list
  ],
}, "*");
```

Posting `items: []` with `mode: "replace"` clears all attention entries owned
by that feed. When `state: "none"` arrives or a chat is omitted from a
`replace` snapshot, the thread leaves `Pending` immediately and returns to its
normal sidebar section.

### Target Formats

Both `t3:widget_attention` items and cross-thread `t3:send_message` /
`t3:draft_message` payloads accept:

- `chatKey`: `"<environmentId>:<threadId>"`
- `environmentId` and `threadId`
- `href` or `threadLink`: `"t3-thread://v2/<environmentId>/<threadId>"`
- bare `threadId` (resolved by the host adapter against live thread shells)

## Background Attention Feeds (`t3:register_attention_feed` / `t3:unregister_attention_feed`)

Trusted `html_render` frames and mounted `t3.widget.v1` embed iframes can
register or unregister hidden background attention feeds persisted in
`localStorage` (`t3code:attention-feeds:v1`):

```js
window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:register_attention_feed",
  id: "my-feed",
  url: "https://widgets.example.com/embed/attention-feed",
}, "*");

window.parent.postMessage({
  protocol: "t3.widget.v1",
  type: "t3:unregister_attention_feed",
  id: "my-feed",
}, "*");
```

- Feed URLs are validated to `https:`, loopback `http://localhost` /
  `http://127.0.0.1` / `http://[::1]`, or same-origin `http:`. Unsafe schemes
  (`javascript:`, `data:`, etc.) are rejected.
- `<AttentionFeedHost />` mounts inside the always-mounted SPA shell and
  renders one hidden `0x0` (`aria-hidden="true"`, `tabIndex=-1`,
  `pointer-events: none`) `<iframe>` per registered feed.
- On iframe load and on `t3:widget_ready`, the host sends
  `{ protocol: "t3.widget.v1", type: "t3:attention_feed_context", feedId, origin }`
  to the feed iframe with its exact `feed.origin`.
- Unregistering a feed removes its hidden iframe and clears all attention
  entries owned by that feed.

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
