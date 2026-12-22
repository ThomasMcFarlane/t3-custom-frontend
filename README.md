# T3 Custom Frontend

Custom frontend patches and ML-DSA-44 signed asset server for
[T3 Code](https://github.com/pingdotgg/t3code) Desktop.

![Sidebar with Pinned, Pending, Orchestrators and Everything else sections beside a chat transcript](docs/media/sidebar-sections.png)

All screenshots and recordings use example projects and threads only.

## Supported T3 Desktop release

This repository targets T3 Desktop nightly `0.1.17-nightly.20261218.6431`
(upstream commit
[`6da2eccc26c15a661ef1247c0630867f341a4308`](https://github.com/pingdotgg/t3code/commit/6da2eccc26c15a661ef1247c0630867f341a4308)).

The asset builder (`src/build-assets.py`) copies an upstream T3 client bundle,
applies all patches with strict single-anchor checks, and writes a SHA-256
asset manifest (`assets.json`). A missing anchor stops the build.

## Features

### Split chat panes

- Right-click a sidebar thread and select **Open in new panel** (**Left**,
  **Right**, **Top**, or **Bottom**) to open it beside the current chat.
- Each pane shows one chat. Drag the handle left of the project icon in its
  breadcrumb to the edge of another pane to split, or drop in the centre to
  replace that pane's chat.
- Drag a divider or focus it and use the arrow keys to resize panes. In a grid,
  drag one half of a divider to resize that row or column alone. Hold Cmd on
  macOS (Ctrl on other systems) to move all aligned dividers on the same line.
- With two or more panes, use the breadcrumb icons to maximise, restore, or
  close a pane. Closing a pane leaves its agent running. The workspace saves
  and restores the layout per Desktop profile.

![Open two threads in new panels from the sidebar context menu](docs/media/split-panes.gif)

![Drag the dividers to resize panes](docs/media/resize-panes.gif)

![Drag a pane by its breadcrumb handle and drop it in the centre of another pane to replace that chat](docs/media/move-pane.gif)

### Sidebar sections, groups, and orchestrator hierarchy

- **Pending** always stays first and lists outstanding thread requests
  (approvals, questions, secret requests, link requests, feedback, and move
  requests) across connected environments, excluding archived threads. Selecting
  an entry opens its native response controls without exposing request contents
  or secret values.
- **Pinned** always stays right below Pending and holds pinned threads.
- **Pinned groups and custom drag-and-drop groups**: pin any non-locked section
  header to keep it at the top of the group list, or create, rename, and delete
  custom named groups via **+ New group**. Drag threads onto a custom group to
  assign them, or remove the override to return them to their default section.
- **Orchestrators and active subagents**: `<name> Orchestrator` threads group
  non-pending, non-pinned, non-custom-assigned threads of the same project and
  active, unsettled direct `delegate_task` subthreads (both same-environment and
  cross-environment `delegatedFrom`, excluding archived and settled threads) one
  level deep in date-descending order. Active subagents carry a `sub` badge,
  route directly via `/$environmentId/$threadId`, and fall back to
  `threadShellsAtom` for context menus. Orchestrator groups start collapsed by
  default, while the open chat and split-pane chats stay revealed underneath.
- **Everything else** holds remaining active threads. Collapsed sections keep
  the open chat and all split-pane chats visible.
- Drag any unlocked section header above or below another header in its
  partition to reorder sections. Section headers stick to the top and bottom of
  the list while scrolling; clicking a stuck header scrolls to that section.

![Answer a question and open an approval from the Pending section](docs/media/pending.gif)

![Drag section headers to reorder sidebar sections](docs/media/reorder-sections.gif)

### Momento sticky live bar

- Hosts a sticky live bar at the top of the workspace driven by Momento Server
  Sent Events (SSE) with automatic `Last-Event-ID` resume and pause-when-hidden
  handling.
- Renders per-project icons fetched with Bearer authentication and ETag caching
  (falling back to deterministic project monograms) and exposes an OpenUI sticky
  widget registry.

### Hybrid `html_render` widget-state and composer bridge

- Lets sandboxed `html_render` iframes and host-marked OpenUI frames persist
  JSON widget state in Momento (`widget_state_ready`, `widget_state_get`,
  `widget_state_set`, `widget_state_delete`) without exposing Bearer tokens to
  iframes.
- Lets frames draft or submit messages into their owning T3 chat pane with
  strict split-pane isolation. See
  [docs/html-render-bridge.md](docs/html-render-bridge.md) for the full
  protocol and security rules.

### Agent-to-user reply chips

- Parses line-level `[[reply:id=<id>]]`, `[[reply:"<excerpt>"]]`, and
  `[[reply:id=<id> "<excerpt>"]]` markers in assistant messages (ignoring fenced
  code blocks and suppressing partial markers while streaming) into clickable
  reply chips above each response block.
- Clicking a chip scrolls the timeline to the referenced prior user message and
  highlights the matched excerpt via the CSS Custom Highlight API, falling back
  to pulsing the full message. See [docs/reply-chips.md](docs/reply-chips.md)
  for syntax and examples.

### Provider ordering

- Use the arrow buttons in **Settings → Providers** to change provider order in
  both Settings and the model picker. The order is saved per environment in
  local browser storage.

![Move a provider down in Settings and see the new order in the model picker](docs/media/provider-order.gif)

### Momento sticky live bar (zero-touch auto-connect)

- Connects automatically on page load to `https://momento.dynacom.dev` (unless
  overridden by `globalThis.__t3MomentoConfig.baseUrl` or an explicit Advanced
  override).
- Exchanges the Tailscale identity at
  `POST /api/v1/auth/tailscale-widget-token` with `credentials: "omit"` and
  `X-Momento-Client: t3-custom-frontend` for a short-lived multi-project
  `motw_` widget token held in memory only (never written to browser storage or
  exposed to sandboxed OpenUI iframes).
- Refreshes the auto-fetched token proactively two minutes before `expires_at`
  and retries once on HTTP `401`.
- Tracks the active thread or split pane automatically against Momento's
  `GET /api/v1/projects` list (from repository or worktree paths, project
  metadata, or `<repo> Orchestrator` titles) and falls back to **Inbox** (all
  projects) when no project matches.
- Keeps manual URL, token, and project pinning available under the **Advanced**
  toggle, with one-click **Auto** and **Retry** controls.

### Voice input reconnect preservation

- Active voice capture stays alive when the server reconnects transiently.
  Audio capture continues locally and transcribes once the connection returns.
- Stopping a recording while offline keeps the buffered audio available for
  **Retry** when the connection recovers. Starting a new recording and sending
  messages stay disabled until the environment reconnects, and switching
  threads still cancels active dictation.

## Usage

### Requirements

- Python 3.11+ (for `src/build-assets.py`)
- Node.js 24+ (required for built-in ML-DSA-44 `node:crypto` signing)

### 1. Generate an ML-DSA-44 signing key

Generate a PKCS#8 DER key and base64-encode it into a file:

```bash
node -e '
const { generateKeyPairSync } = require("node:crypto");
const { privateKey } = generateKeyPairSync("ml-dsa-44");
const der = privateKey.export({ format: "der", type: "pkcs8" });
process.stdout.write(der.toString("base64"));
' > signing-key.b64
```

### 2. Build patched assets

```bash
python3 -B src/build-assets.py /path/to/upstream/t3/client ./dist
```

### 3. Run the signed asset server

```bash
ASSET_DIR=./dist \
FRONTEND_HOST="<host>:5173" \
FRONTEND_PORT=5173 \
METRICS_PORT=9464 \
SIGNING_KEY_FILE=./signing-key.b64 \
node src/server.mjs
```

The server prints the ML-DSA-44 public key fingerprint on startup and exposes
Prometheus metrics at `http://0.0.0.0:9464/metrics`.

Verify health and signature handshake:

```bash
FRONTEND_HOST="<host>:5173" FRONTEND_PORT=5173 node src/health.mjs
```

### 4. Connect T3 Desktop

In T3 Desktop, select **View → Use Custom Frontend** and enter
`http://<host>:5173`. Compare the dialog fingerprint with the fingerprint in
the server startup log before trusting the server.

## Testing

```bash
node --test tests/*.test.mjs
python3 -m unittest discover -s tests -v
```

## License

MIT
