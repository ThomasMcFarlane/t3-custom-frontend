import importlib.util
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))


def load_build_assets():
    spec = importlib.util.spec_from_file_location("build_assets_web_manifest", SRC / "build-assets.py")
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def read_png_dimensions(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"{path} is not a PNG file"
    length, chunk_type = struct.unpack(">I4s", data[8:16])
    assert chunk_type == b"IHDR" and length == 13, f"{path} missing valid IHDR chunk"
    width, height = struct.unpack(">II", data[16:24])
    return width, height


class WebAppManifestTest(unittest.TestCase):
    def test_committed_icons_are_valid_png_with_expected_dimensions(self):
        for size in (192, 512):
            icon_path = SRC / f"icon-{size}.png"
            self.assertTrue(icon_path.is_file(), f"missing {icon_path}")
            self.assertEqual(read_png_dimensions(icon_path), (size, size))

    def test_add_web_app_manifest_emits_manifest_icons_and_links(self):
        build_assets = load_build_assets()
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "client"
            dist.mkdir(parents=True)
            index_path = dist / "index.html"
            index_path.write_text(
                '<!doctype html><html><head><title>T3</title>'
                '<link rel="apple-touch-icon" href="/apple-touch-icon.png">'
                '</head><body></body></html>\n'
            )

            build_assets.add_web_app_manifest(dist, SRC)

            manifest_path = dist / "manifest.webmanifest"
            self.assertTrue(manifest_path.is_file())
            manifest = json.loads(manifest_path.read_text())
            self.assertEqual(manifest["name"], "T3 Infinity")
            self.assertEqual(manifest["short_name"], "T3")
            self.assertEqual(manifest["start_url"], "/")
            self.assertEqual(manifest["display"], "standalone")
            self.assertEqual(manifest["background_color"], "#0b0d12")
            self.assertEqual(manifest["theme_color"], "#0b0d12")
            icons_by_size = {icon["sizes"]: icon for icon in manifest["icons"]}
            self.assertEqual(set(icons_by_size.keys()), {"192x192", "512x512"})
            for size in (192, 512):
                icon_file = dist / f"icon-{size}.png"
                self.assertTrue(icon_file.is_file())
                self.assertEqual(read_png_dimensions(icon_file), (size, size))
                self.assertEqual(icons_by_size[f"{size}x{size}"]["src"], f"/icon-{size}.png")
                self.assertEqual(icons_by_size[f"{size}x{size}"]["type"], "image/png")

            html = index_path.read_text()
            self.assertIn('<link rel="manifest" href="/manifest.webmanifest">', html)
            self.assertIn('<link rel="icon" type="image/png" href="/icon-192.png">', html)
            self.assertIn('<link rel="apple-touch-icon" href="/icon-192.png">', html)
            self.assertNotIn('/apple-touch-icon.png', html)

            # Calling twice must be idempotent.
            build_assets.add_web_app_manifest(dist, SRC)
            html_after = index_path.read_text()
            self.assertEqual(html_after.count('rel="manifest"'), 1)
            self.assertEqual(html_after.count('rel="apple-touch-icon"'), 1)

    def test_embed_build_version_injects_and_updates_meta_tag(self):
        build_assets = load_build_assets()
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "client"
            dist.mkdir(parents=True)
            index_path = dist / "index.html"
            index_path.write_text('<!doctype html><html><head><title>T3</title></head><body></body></html>\n')

            build_assets.embed_build_version(dist, "abc123")
            html = index_path.read_text()
            self.assertIn('<meta name="t3-infinity-build-version" content="abc123">', html)

            build_assets.embed_build_version(dist, "def456")
            html_updated = index_path.read_text()
            self.assertEqual(html_updated.count('name="t3-infinity-build-version"'), 1)
            self.assertIn('content="def456"', html_updated)

    def test_add_web_app_manifest_fails_when_icons_missing(self):
        build_assets = load_build_assets()
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "client"
            empty_src = Path(tmp) / "empty-src"
            dist.mkdir(parents=True)
            empty_src.mkdir(parents=True)
            with self.assertRaises(FileNotFoundError):
                build_assets.add_web_app_manifest(dist, empty_src)


if __name__ == "__main__":
    unittest.main()
