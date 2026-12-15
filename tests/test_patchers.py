"""Unit tests for the Python asset patcher scripts."""

import importlib.util
import py_compile
import runpy
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"


def load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


class PatcherTests(unittest.TestCase):
    def test_all_python_files_compile(self):
        for py_file in sorted(SRC.glob("*.py")):
            py_compile.compile(str(py_file), doraise=True)

    def test_replace_once_strict_anchor(self):
        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits")
        self.assertEqual(chat_splits.replace_once("alpha beta", "beta", "gamma"), "alpha gamma")
        with self.assertRaises(ValueError):
            chat_splits.replace_once("alpha beta", "missing", "gamma")
        with self.assertRaises(ValueError):
            chat_splits.replace_once("dup dup", "dup", "one")

    def test_patch_pending_registers_expected_modules_and_bundles(self):
        ns = runpy.run_path(str(SRC / "patch-pending.py"))
        modules = []
        bundles = []

        def fake_patch(name, replacements, *, prefix=""):
            bundles.append((name, len(replacements), prefix))

        def fake_add_module(source, target):
            modules.append((source, target))
            self.assertTrue((SRC / source).is_file(), f"Missing module {source}")

        ns["patch_pending"](fake_patch, fake_add_module)
        self.assertEqual(
            modules,
            [
                ("pending-requests.js", "trial-pending-requests.js"),
                ("sidebar-sections.js", "trial-sidebar-sections.js"),
            ],
        )
        self.assertEqual([b[0] for b in bundles], ["main", "ChatView", "ReadOnlyThreadTimeline"])
        for _, count, prefix in bundles:
            self.assertGreater(count, 0)
            self.assertIn("import ", prefix)

    def test_patch_provider_order_registers_expected_modules_and_bundles(self):
        ns = runpy.run_path(str(SRC / "patch-provider-order.py"))
        modules = []
        bundles = []

        def fake_patch(name, replacements, *, prefix=""):
            bundles.append((name, len(replacements), prefix))

        def fake_add_module(source, target):
            modules.append((source, target))
            self.assertTrue((SRC / source).is_file(), f"Missing module {source}")

        ns["patch_provider_order"](fake_patch, fake_add_module)
        self.assertEqual(modules, [("provider-order.js", "trial-provider-order.js")])
        self.assertEqual([b[0] for b in bundles], ["_chat.settings.providers", "ProviderModelPicker"])


if __name__ == "__main__":
    unittest.main()
