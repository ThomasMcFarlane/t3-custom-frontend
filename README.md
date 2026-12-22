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

### Sidebar sections and ordering

- **Pending** lists outstanding thread requests (approvals, questions, secret
  requests, link requests, feedback, and move requests) across connected
  environments, excluding archived threads. Selecting an entry opens its native
  response controls without exposing request contents or secret values.
- **Orchestrators** groups active orchestrator and coordinator threads. Pending
  takes priority when an orchestrator has an open request.
- **Pinned** holds pinned threads. **Everything else** holds remaining active
  threads. Collapsed sections keep the open chat and all split-pane chats
  visible.
- Drag any section header (Pinned, Pending, Orchestrators, Everything else,
  Working, Snoozed, or Settled) above or below another header to reorder
  sections. Section headers stick to the top and bottom of the list while
  scrolling; clicking a stuck header scrolls to that section.

![Answer a question and open an approval from the Pending section](docs/media/pending.gif)

![Drag section headers to reorder sidebar sections](docs/media/reorder-sections.gif)

### Provider ordering

- Use the arrow buttons in **Settings → Providers** to change provider order in
  both Settings and the model picker. The order is saved per environment in
  local browser storage.

![Move a provider down in Settings and see the new order in the model picker](docs/media/provider-order.gif)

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
