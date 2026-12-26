#!/usr/bin/env python3
"""Pre-rollout real-browser smoke test against the actual built 0.1.17 bundle.

Builds the patched T3 Infinity bundle with src/build-assets.py, syntax-checks
every patched JS/MJS asset with `node --check`, serves the built bundle behind
a lightweight mock T3 auth/environment server so the real React app and sidebar
(`fde`) mount, and drives it in a real browser via a WebDriver-compatible
profile endpoint (e.g. Chelator).

Fails immediately on any:
- `window.error` or `unhandledrejection` (including ReferenceError / TypeError)
- `console.error`
- React ErrorBoundary crash text ("Something went wrong", "Unexpected Application Error")
- Missing sidebar mount (`fde`)
- Horizontal overflow on desktop or mobile viewports
"""

import argparse
import base64
import functools
import http.server
import json
import os
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILD_ASSETS = ROOT / "src" / "build-assets.py"
ENV_ID = "f3837a5f-1d84-4e86-83e2-67f505c42446"

ERROR_HOOK = """<script>
try {
  localStorage.setItem('t3code:client-settings:v1', JSON.stringify({
    onboardingCompletedAt: '2026-01-01T00:00:00.000Z'
  }));
  // Seed a saved draft so trialDraftKeyForRef / useDraftThreadKeys runs on startup.
  localStorage.setItem('t3code:composer-drafts:v1', JSON.stringify({
    draftsByThreadKey: {
      'f3837a5f-1d84-4e86-83e2-67f505c42446:smoke-draft-1': {
        prompt: 'smoke draft check',
        images: [],
        files: [],
        persistedAttachments: [],
        terminalContexts: [],
        previewAnnotations: [],
        reviewComments: [],
        threadContexts: [],
        environmentContexts: [],
        replyTo: null
      }
    },
    draftThreadsByThreadKey: {
      'f3837a5f-1d84-4e86-83e2-67f505c42446:smoke-draft-1': {
        environmentId: 'f3837a5f-1d84-4e86-83e2-67f505c42446',
        threadId: 'smoke-draft-1'
      }
    }
  }));
} catch {}
window.__t3SmokeErrors = [];
window.__t3SmokeConsoleErrors = [];
window.addEventListener('error', (e) => {
  window.__t3SmokeErrors.push({
    type: 'error',
    message: String(e.message || e.error || ''),
    stack: e.error && e.error.stack ? String(e.error.stack).slice(0, 800) : ''
  });
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  window.__t3SmokeErrors.push({
    type: 'rejection',
    message: String(r && r.message ? r.message : r),
    stack: r && r.stack ? String(r.stack).slice(0, 800) : ''
  });
});
const _origConsoleError = console.error;
console.error = (...args) => {
  window.__t3SmokeConsoleErrors.push(args.map((a) => String(a)).join(' ').slice(0, 500));
  return _origConsoleError.apply(console, args);
};
</script>"""


class MockT3Handler(http.server.SimpleHTTPRequestHandler):
    client_dir: Path
    server_version: str = "0.1.17-nightly.20261218.6431"

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/auth/websocket-ticket":
            self.send_json({"ticket": "smoke-ws-ticket-1", "expiresAt": "2099-01-01T00:00:00.000Z"})
            return
        self.send_json({}, 404)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/t3-infinity-config.json":
            self.send_json({"defaultWidgets": [], "attentionFeeds": []})
            return
        if path == "/api/auth/session":
            self.send_json({
                "authenticated": True,
                "auth": {
                    "policy": "loopback-browser",
                    "bootstrapMethods": ["desktop-bootstrap"],
                    "sessionMethods": ["browser-session-cookie"],
                    "sessionCookieName": "t3_session",
                },
                "scopes": ["orchestration:read", "orchestration:operate"],
                "sessionMethod": "browser-session-cookie",
                "sessionId": "smoke-session-1",
                "expiresAt": "2099-01-01T00:00:00.000Z",
            })
            return
        if path == "/.well-known/t3/environment":
            self.send_json({
                "environmentId": ENV_ID,
                "label": "smoke-env",
                "platform": {"os": "linux", "arch": "x64", "machine": "server"},
                "serverVersion": self.server_version,
                "orchestrationProtocolVersion": 1,
                "alwaysOn": True,
                "capabilities": {"repositoryIdentity": False},
            })
            return
        file_path = self.client_dir / path.lstrip("/")
        if path == "/" or not file_path.exists():
            html = (self.client_dir / "index.html").read_text(encoding="utf-8")
            html = html.replace("<head>", "<head>" + ERROR_HOOK, 1)
            body = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        return super().do_GET()

    def log_message(self, fmt, *args):
        pass


class ThreadingTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def http_json(method: str, url: str, body=None, headers=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    hdrs = dict(headers or {})
    if data is not None:
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:400]
        raise urllib.error.HTTPError(exc.url, exc.code, f"{exc.msg}: {detail}", exc.headers, None) from None


def detect_bind_host(bind_host: str) -> str:
    if bind_host:
        return bind_host
    try:
        out = subprocess.check_output(["hostname", "-i"], text=True).strip().split()
        if out:
            return out[0]
    except Exception:
        pass
    return socket.gethostbyname(socket.gethostname())


def check_patched_assets_syntax(client_dir: Path) -> int:
    assets_dir = client_dir / "assets"
    patterns = (
        "main-*.js",
        "ChatView-*.js",
        "_chat-*.js",
        "ReadOnlyThreadTimeline-*.js",
        "trial-*.js",
        "*.mjs",
    )
    checked = set()
    for pat in patterns:
        for asset in sorted(assets_dir.glob(pat)):
            if asset in checked:
                continue
            res = subprocess.run(["node", "--check", str(asset)], capture_output=True, text=True)
            if res.returncode != 0:
                raise RuntimeError(f"node --check failed on {asset.name}: {res.stderr}")
            checked.add(asset)
    return len(checked)


def assert_clean_page_state(label: str, state: dict, require_sidebar: bool = True):
    errors = state.get("errors") or []
    console_errors = state.get("consoleErrors") or []
    if errors:
        raise AssertionError(f"[{label}] Uncaught browser errors: {json.dumps(errors, indent=2)}")
    if console_errors:
        raise AssertionError(f"[{label}] console.error calls: {json.dumps(console_errors, indent=2)}")
    if state.get("hasCrashText"):
        raise AssertionError(f"[{label}] Crash / ErrorBoundary text rendered in DOM: {state.get('textSnippet')}")
    if require_sidebar and not state.get("sidebarMounted"):
        raise AssertionError(f"[{label}] Sidebar (fde) did not mount: {state}")
    if state.get("overflowX"):
        raise AssertionError(f"[{label}] Horizontal overflow detected: {state.get('overflowDetails')}")


def inspect_page(eval_js):
    return eval_js("""
        const text = document.body ? document.body.innerText : '';
        const sidebar = document.querySelector(
            '[data-sidebar="sidebar"], [data-slot="sidebar"], .t3-footer-new-group-item, ul[role="presentation"]'
        );
        const doc = document.documentElement;
        return {
            href: location.href,
            title: document.title,
            rootHtmlLen: (document.getElementById('root')?.innerHTML || '').length,
            sidebarMounted: Boolean(sidebar),
            hasCrashText: /ReferenceError|TypeError|SyntaxError|Unexpected Application Error|Something went wrong/i.test(text),
            errors: window.__t3SmokeErrors || [],
            consoleErrors: window.__t3SmokeConsoleErrors || [],
            overflowX: doc.scrollWidth > doc.clientWidth + 1,
            overflowDetails: { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth },
            textSnippet: text.slice(0, 350),
        };
    """)


def run_browser_smoke(client_dir: Path, profile_url: str, bind_host: str, bind_port: int, screenshot_dir: Path | None, server_version: str):
    host = detect_bind_host(bind_host)

    class BoundHandler(MockT3Handler):
        pass

    BoundHandler.client_dir = client_dir
    BoundHandler.server_version = server_version
    handler = functools.partial(BoundHandler, directory=str(client_dir))
    httpd = ThreadingTCPServer((host, bind_port), handler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    holder = f"t3-infinity-smoke-{os.getpid()}"
    leased = False
    try:
        http_json("POST", f"{profile_url}/lease", {"holder": holder, "ttlSeconds": 180})
        leased = True
        http_json("POST", f"{profile_url}/start", {})
        ctx = None
        for _ in range(30):
            try:
                ctx = http_json("POST", f"{profile_url}/lease/{holder}/context", {})
                break
            except urllib.error.HTTPError as exc:
                if exc.code == 503:
                    time.sleep(2)
                    continue
                raise
        if not ctx:
            raise RuntimeError("Timed out waiting for browser profile context")

        wd = ctx["webdriverUrl"]
        auth_headers = {"Authorization": f"Bearer {ctx['token']}"}

        def wd_post(path, body):
            return http_json("POST", f"{wd}{path}", body, headers=auth_headers)

        def wd_get(path):
            return http_json("GET", f"{wd}{path}", headers=auth_headers)

        def eval_js(script):
            return wd_post("/execute/sync", {"script": script, "args": []})["value"]

        def save_shot(name: str):
            if not screenshot_dir:
                return
            screenshot_dir.mkdir(parents=True, exist_ok=True)
            png = base64.b64decode(wd_get("/screenshot")["value"])
            out = screenshot_dir / name
            out.write_bytes(png)
            print(f"Saved screenshot: {out} ({len(png)} bytes)")

        # 1. Desktop: root route + sidebar interaction (toggle section + open/close New group modal)
        wd_post("/window/rect", {"width": 1280, "height": 840})
        wd_post("/url", {"url": f"http://{host}:{port}/"})
        time.sleep(3.5)
        root_state = inspect_page(eval_js)
        print("Desktop root:", json.dumps(root_state))
        assert_clean_page_state("desktop-root", root_state, require_sidebar=True)

        # Interact with sidebar controls (click New group footer button if present, then Escape)
        interaction = eval_js("""
            const btn = document.querySelector('.t3-footer-new-group-item button, button[aria-label*="New group" i]');
            if (btn) {
                btn.click();
                return { clickedNewGroup: true };
            }
            const secBtn = document.querySelector('.t3-section-header button');
            if (secBtn) {
                secBtn.click();
                return { clickedSection: true };
            }
            return { clicked: false };
        """)
        time.sleep(0.5)
        interact_state = inspect_page(eval_js)
        print("Desktop sidebar interaction:", json.dumps(interaction), "errors:", len(interact_state["errors"]))
        assert_clean_page_state("desktop-interaction", interact_state, require_sidebar=True)
        save_shot("smoke-desktop-root.png")

        # 2. Desktop: parent thread route
        parent_url = f"http://{host}:{port}/{ENV_ID}/mcp%3Alaunch%3Asmoke-parent-thread"
        wd_post("/url", {"url": parent_url})
        time.sleep(2.5)
        parent_state = inspect_page(eval_js)
        print("Desktop parent thread route:", json.dumps(parent_state))
        assert_clean_page_state("desktop-parent-thread", parent_state, require_sidebar=True)

        # 3. Desktop: delegated subthread route (regression path for mo-u9mgmm)
        subthread_url = f"http://{host}:{port}/{ENV_ID}/thread%3Adelegated-task%3Asmoke-subthread-1"
        wd_post("/url", {"url": subthread_url})
        time.sleep(2.5)
        sub_state = inspect_page(eval_js)
        print("Desktop subthread route:", json.dumps(sub_state))
        assert_clean_page_state("desktop-subthread", sub_state, require_sidebar=True)
        save_shot("smoke-desktop-subthread.png")

        # 4. Mobile viewport: thread route with zero runtime errors and no horizontal overflow
        wd_post("/window/rect", {"width": 390, "height": 844})
        wd_post("/url", {"url": subthread_url})
        time.sleep(2.5)
        mobile_state = inspect_page(eval_js)
        print("Mobile subthread route:", json.dumps(mobile_state))
        assert_clean_page_state("mobile-subthread", mobile_state, require_sidebar=False)
        save_shot("smoke-mobile-subthread.png")
    finally:
        if leased:
            try:
                http_json("DELETE", f"{profile_url}/lease/{holder}")
            except Exception:
                pass
        httpd.shutdown()


def main():
    parser = argparse.ArgumentParser(description="Pre-rollout real-browser smoke test for built T3 Infinity bundle.")
    parser.add_argument(
        "--upstream",
        default=os.environ.get("UPSTREAM_CLIENT_DIR", ""),
        help="Path to upstream T3 Desktop 0.1.17 client/ directory (or set UPSTREAM_CLIENT_DIR).",
    )
    parser.add_argument(
        "--chelator-url",
        default=os.environ.get("CHELATOR_PROFILE_URL", ""),
        help="Browser profile base URL (or set CHELATOR_PROFILE_URL).",
    )
    parser.add_argument(
        "--bind-host",
        default=os.environ.get("SMOKE_BIND_HOST", ""),
        help="IP/host to bind the temporary local HTTP server (auto-detected if omitted).",
    )
    parser.add_argument(
        "--bind-port",
        type=int,
        default=int(os.environ.get("SMOKE_BIND_PORT", "8967")),
        help="Port to bind the temporary local HTTP server (default: 8967).",
    )
    parser.add_argument(
        "--screenshot-dir",
        default="",
        help="Optional directory to save desktop/mobile smoke screenshots.",
    )
    parser.add_argument(
        "--server-version",
        default=os.environ.get("SMOKE_SERVER_VERSION", ""),
        help="Optional serverVersion reported by /.well-known/t3/environment (auto-detected from --upstream if omitted).",
    )
    parser.add_argument(
        "--build-dir",
        default="",
        help="Optional directory for built assets (removed automatically if omitted).",
    )
    args = parser.parse_args()

    if not args.upstream:
        parser.error("--upstream or UPSTREAM_CLIENT_DIR is required.")
    upstream = Path(args.upstream)
    if not upstream.is_dir():
        parser.error(f"Upstream client directory does not exist: {upstream}")
    if not args.chelator_url:
        parser.error("--chelator-url or CHELATOR_PROFILE_URL is required.")

    temp_dir = None
    if args.build_dir:
        out_dir = Path(args.build_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
    else:
        temp_dir = Path(tempfile.mkdtemp(prefix="t3-infinity-smoke-"))
        out_dir = temp_dir

    try:
        res = subprocess.run(
            [sys.executable, str(BUILD_ASSETS), str(upstream), str(out_dir)],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0:
            raise RuntimeError(f"build-assets.py failed:\n{res.stdout}\n{res.stderr}")
        print(res.stdout.strip())

        client_dir = out_dir / "client"
        checked_count = check_patched_assets_syntax(client_dir)
        print(f"Syntax check passed for {checked_count} patched JS/MJS assets.")

        server_version = args.server_version
        if not server_version:
            server_version = "0.1.19-nightly.20261226.6820" if "0.1.19" in str(upstream) else "0.1.17-nightly.20261218.6431"
        shot_dir = Path(args.screenshot_dir) if args.screenshot_dir else None
        run_browser_smoke(client_dir, args.chelator_url.rstrip("/"), args.bind_host, args.bind_port, shot_dir, server_version)
        print("PRE-ROLLOUT REAL-BROWSER SMOKE TEST PASSED.")
    finally:
        if temp_dir and temp_dir.exists():
            shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
