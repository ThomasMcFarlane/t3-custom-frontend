# T3 Infinity

T3 Infinity (`t3-infinity`) provides custom frontend patches and an ML-DSA-44
signed asset server for [T3 Code](https://github.com/pingdotgg/t3code) Desktop.

![Sidebar with permanent Inbox row, line-art section icons, custom group hover menu, and right-anchored New group footer button](docs/images/sidebar-groups.png)

All screenshots and recordings use example projects and threads only.

## Supported T3 Desktop release

This repository targets T3 Desktop nightly `0.1.17-nightly.20261218.6431`
(upstream commit
[`6da2eccc26c15a661ef1247c0630867f341a4308`](https://github.com/pingdotgg/t3code/commit/6da2eccc26c15a661ef1247c0630867f341a4308)).

The asset builder (`src/build-assets.py`) copies an upstream T3 client bundle,
applies all patches with strict single-anchor checks, and writes a SHA-256
asset manifest (`assets.json`). A missing anchor stops the build.

## Features

### Unified reorderable sidebar groups, hover menu, and line-art icons

- **Permanent top `Inbox` row**: stays pinned at the top of the sidebar with a
  tray icon and live connection status, separate from section groups.
- **Unified group model with sticky stacking**: built-in sections (**Pending**,
  **Working**, **Everything else**, **Snoozed**, and **Settled**) and custom
  groups (including the default **Orchestrators** group, which can be renamed,
  re-iconed, or deleted) share one reorderable list with no locked top section.
  Pin any section to stack its header cleanly at the top while scrolling;
  unpinned headers stick directly underneath.
- **Curated grey line-art icons**: every built-in section displays a subtle
  line-art icon, and custom groups support a searchable icon picker (1,700+
  Lucide line-art icons and custom game icons across categories) via
  **Change icon…** or the **New group** modal.
- **Hover `…` section menu**: hover or focus any section header to open the
  `…` popover with **Pin section**, **Compact mode** (single-line rows with
  project icon, truncated title, and status dot), **Hide 'Orchestrator' suffix**
  (per-group toggle), plus **Change icon…**, **Rename**, and **Delete** for
  custom groups.
- **Hover-freeze stability**: hovering over the sidebar freezes section
  re-bucketing so rows never jump under the cursor while you click or drag.
- **Right-anchored `New group` button**: create named custom groups from the
  sidebar footer without cluttering the thread list.

![Animated demo showing the sidebar hover menu, custom group icon picker, compact mode toggle, and sticky section pinning](docs/images/sidebar-groups-demo.gif)

### Per-group thread pinning and intra-group drag-to-sort

- **Drag threads across any group**: drag any thread onto a custom group header
  or empty group drop target to assign it, or remove the override to return it
  to its default section.
- **Persisted intra-group drag-to-sort**: drop a thread above or below another
  row inside the same group using the crisp insertion indicator. Custom order
  persists per group in `localStorage`.
- **Per-group thread pinning**: right-click a thread and select **Pin in group**
  (or **Unpin in group**) to keep priority rows at the top of that specific
  group with a pin indicator, independent of other groups.

![Animated demo showing dragging a thread into a custom group, reordering rows with the insertion line, and pinning a thread at the top of its group](docs/images/sidebar-drag-sort.gif)

### Expandable orchestrator tree and recursive `Show more` / `Show less`

- **Orchestrator grouping across all sections**: new `<name> Orchestrator`
  threads are seeded once into the default **Orchestrators** custom group and
  can be moved freely to any other group or **Everything else** via
  drag-and-drop or the **Move to group** context menu, while continuing to nest
  same-project threads underneath in date-descending order.
- **Hover-only chevron and clean indentation**: hover an orchestrator row to
  reveal its `>` / `v` chevron. Expanded child threads render cleanly indented
  without redundant project icons or `sub` badges.
- **Active child and ancestor highlighting**: selecting a nested child thread
  highlights the active child and applies a subtle ancestor tint to its parent
  chain.
- **Recursive `Show more` / `Show less`**: direct `delegate_task` worker
  subthreads (same-environment and cross-environment) tuck behind an inline
  **Show more** toggle per parent thread and collapse cleanly with **Show less**.
  Collapsed branches still keep the active chat and split-pane chats visible.

![Expanded orchestrator tree showing indented permanent child threads, active child highlight, ancestor tint, and revealed delegate_task worker subthreads](docs/images/sidebar-tree.png)

![Animated demo showing hover-only chevron expansion, selecting a nested child thread, and toggling Show more and Show less for worker subthreads](docs/images/sidebar-tree-demo.gif)

### Split chat panes

- Right-click a sidebar thread and select **Open in new panel** (**Left**,
  **Right**, **Top**, or **Bottom**) to open it beside the current chat.
- Each pane shows one independent chat with its own breadcrumb controls to drag,
  maximise, restore, or close the pane. Closing a pane leaves its agent running.
- Drag the handle left of the project icon in a pane's breadcrumb to the edge
  of another pane to split, or drop in the centre to replace that pane's chat.
- Drag a divider or focus it and use the arrow keys to resize panes. Hold Cmd
  on macOS (Ctrl on other systems) to move all aligned dividers on the same
  line. The workspace saves and restores the layout per Desktop profile.

![Side-by-side two-pane split chat view with independent threads and breadcrumb controls](docs/images/split-panes.png)

![Open two threads in new panels from the sidebar context menu](docs/media/split-panes.gif)

![Drag the dividers to resize panes](docs/media/resize-panes.gif)

![Drag a pane by its breadcrumb handle and drop it in the centre of another pane to replace that chat](docs/media/move-pane.gif)

### Pinned-above-composer widget slot (`t3.widget.v1`)

- Renders a generic `<ComposerWidgetSlot />` directly above each chat pane's
  composer (independent per split pane), 100% dynamically driven by agents at
  runtime.
- Agents can pin inline sandboxed HTML widgets or `http(s)` embed URLs above
  their owning pane's composer via either trusted `html_render` `postMessage`
  (`t3:pin_widget` / `t3:unpin_widget`) or assistant chat directives
  (`[[pin-widget:...]]` / `[[unpin-widget:...]]`, stripped from rendered
  markdown).
- Widgets expand or collapse cleanly above the composer, push the transcript up
  without clipping, persist per thread in `localStorage` across reloads, and
  can draft or submit messages into their owning pane (`t3:draft_message` /
  `t3:send_message`). See [docs/composer-widget-slot.md](docs/composer-widget-slot.md)
  for the full protocol and security rules.

![Live Build Queue widget card pinned directly above the chat composer inside the chat column](docs/images/composer-widget-slot.png)

![Animated demo showing an agent pinning a live Build Queue widget above the composer, updating status, and collapsing and expanding the card](docs/images/composer-widget-slot.gif)

### Agent-to-user reply chips

- Parses line-level `[[reply:id=<id>]]`, `[[reply:"<excerpt>"]]`, and
  `[[reply:id=<id> "<excerpt>"]]` markers in assistant messages (ignoring fenced
  code blocks and suppressing partial markers while streaming) into clickable
  reply chips above each response block.
- Clicking a chip scrolls the timeline to the referenced prior user message and
  highlights the matched excerpt via the CSS Custom Highlight API, falling back
  to pulsing the full message. See [docs/reply-chips.md](docs/reply-chips.md)
  for syntax and examples.

![Assistant response with clickable reply chips referencing and highlighting exact excerpts in the user message](docs/images/reply-chips.png)

![Animated demo showing hovering and clicking assistant reply chips to jump and highlight referenced excerpts in the user message](docs/images/reply-chips-demo.gif)

### Voice input reconnect and auto-reload guard

- **Voice reconnect preservation**: active voice capture stays alive when the
  server reconnects transiently. Audio capture continues locally and
  transcribes once the connection returns; stopping while offline preserves the
  buffered audio for **Retry**.
- **Manual update popup (reload guard)**: when a new frontend version or chunk
  mismatch is detected, the client does not reload automatically (even when
  idle). It displays a non-disruptive floating **New version available** popup
  with **Reload** and dismiss (**×**) controls so typing, voice input, and
  reading are never interrupted. Dismissing keeps that version hidden until a
  newer build is deployed. On T3 Desktop (`window.desktopBridge` /
  `t3code:` protocol), `beforeunload` stays armed even when idle so Electron
  pod-roll `reloadIgnoringCache()` calls are blocked and surface the popup
  instead of wiping the window; clicking **Reload**, repeating an idle
  unload within 3 seconds, or pressing Desktop reload shortcuts (`Cmd+R`,
  `Ctrl+R`, `Cmd+Shift+R`, `Ctrl+Shift+R`, `F5`) temporarily bypasses the
  guard (Electron's `QuitHold.ts` also handles `Cmd+Q` in `before-input-event`
  and destroys the window after 1s; `Cmd+Q` is kept as harmless
  belt-and-suspenders). Standard web browsers (`http:` / `https:`) only guard
  `beforeunload` while voice input, an unsent draft, or recent typing is active,
  and shortcut bypasses never disable that guard on web.

![Floating New version available popup with Reload and dismiss buttons deferring reload until the user confirms](docs/images/reload-guard.png)

### Provider ordering

- Use the arrow buttons in **Settings → Providers** to change provider order in
  both Settings and the model picker. The order is saved per environment in
  local browser storage.

![Move a provider down in Settings and see the new order in the model picker](docs/media/provider-order.gif)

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

### Mandatory pre-rollout real-browser smoke test

Before merging or rolling out any bundle patch, run the real-browser smoke test
against the built `0.1.17` client bundle to verify `fde` mounts cleanly across
desktop and mobile routes with zero uncaught errors, `ReferenceError`s, or
`console.error` calls:

```bash
UPSTREAM_CLIENT_DIR=/path/to/upstream/t3/client \
CHELATOR_PROFILE_URL=http://<browser-profile-endpoint> \
npm run smoke-test
```

## License

MIT
