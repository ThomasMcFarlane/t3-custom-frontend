"""Unit tests for the Python asset patcher scripts."""

import importlib.util
import py_compile
import runpy
import tempfile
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

    def test_apply_splits_copies_momento_assets_and_links_stylesheets(self):
        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits_assets")
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp)
            assets = dist / "assets"
            assets.mkdir()
            (assets / "main-1.js").write_text("main")
            (assets / "_chat-1.js").write_text("routes")
            (assets / "ChatView-1.js").write_text("chat")
            (dist / "index.html").write_text("<html>\n  <head>\n  </head>\n</html>\n")

            original_patches = (
                chat_splits.patch_main,
                chat_splits.patch_routes,
                chat_splits.patch_chat,
            )
            try:
                chat_splits.patch_main = lambda code: code
                chat_splits.patch_routes = lambda code: code
                chat_splits.patch_chat = lambda code: code
                chat_splits.apply_splits(dist, lambda path, text: path.write_text(text))
            finally:
                chat_splits.patch_main, chat_splits.patch_routes, chat_splits.patch_chat = original_patches

            for name in (
                "chat-splits.mjs",
                "chat-splits.css",
                "reply-chips.css",
                "momento-live.mjs",
                "momento-bar.mjs",
                "momento-bar.css",
                "momento-bridge.mjs",
                "t3-composer-bridge.mjs",
            ):
                self.assertTrue((assets / name).is_file(), f"Missing copied asset {name}")

            index_html = (dist / "index.html").read_text()
            self.assertIn('/assets/chat-splits.css', index_html)
            self.assertIn('/assets/reply-chips.css', index_html)
            self.assertIn('/assets/momento-bar.css', index_html)

    def test_patch_pending_imports_sidebar_group_and_orchestrator_helpers(self):
        ns = runpy.run_path(str(SRC / "patch-pending.py"))
        main_prefix = ""

        def fake_patch(name, replacements, *, prefix=""):
            nonlocal main_prefix
            if name == "main":
                main_prefix = prefix

        ns["patch_pending"](fake_patch, lambda source, target: None)
        for symbol in (
            "partitionSidebarThreads",
            "customSectionId",
            "customHeaderKey",
            "customGroupThreadRow",
            "customGroupEmptyRow",
            "customGroupCreatorRow",
            "orchestratorParentRow",
            "orchestratorChildRow",
            "toggleCustomGroupExpanded",
        ):
            self.assertIn(symbol, main_prefix)

    def test_build_assets_and_css_wire_pinned_custom_and_orchestrator_groups(self):
        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn("partitionSidebarThreads(", build_assets)
        self.assertIn("settled: sections.settled,", build_assets)
        self.assertIn("settled:j.settledThreads", build_assets)
        self.assertIn("allThreads,", build_assets)
        self.assertIn("trialAllThreads=trialUseThreadShells()", build_assets)
        self.assertIn("trialAllThreads.find(e=>RX(e)===c)", build_assets)
        self.assertIn("isSubagent:Boolean(child.isSubagent)", build_assets)
        self.assertIn("trialSections.pinnedGroups,trialSections.customGroups.groups", build_assets)
        self.assertIn("orchestratorParentRow(", build_assets)
        self.assertIn("orchestratorChildRow(", build_assets)
        self.assertIn("customGroupThreadRow(", build_assets)
        self.assertIn("customGroupCreatorRow(", build_assets)
        self.assertIn(
            "trialVisible=trialExpanded?trialOrchestratorGroups:trialOrchestratorGroups.map(g=>({...g,visibleChildren:g.visibleChildren.filter(c=>shownInView(c.key,l))})).filter(g=>shownInView(g.key,l)||g.visibleChildren.length>0)",
            build_assets,
        )
        self.assertIn(
            "trialCustomVisible=trialSections.customGroups.groups.flatMap(g=>{const entries=trialCustomGroupThreads.get(g.id)??[];return (g.expanded!==false?entries:entries.filter(({key})=>shownInView(key,l))).map(({thread})=>thread);})",
            build_assets,
        )

        patch_pending = (SRC / "patch-pending.py").read_text()
        self.assertIn("function trialUseThreadShells(){return vf(km.threadShellsAtom);}", patch_pending)

        css = (SRC / "chat-splits.css").read_text()
        self.assertIn("--t3-sticky-top-index", css)
        self.assertIn("--t3-sticky-bottom-index", css)
        self.assertIn(".t3-subagent-badge", css)
        self.assertNotIn(".t3-sticky-top-2 {", css)

    def test_patch_reply_chips_registers_module_and_transforms_timeline(self):
        ns = runpy.run_path(str(SRC / "patch-reply-chips.py"))
        modules = []
        bundles = []

        def fake_patch(name, replacements, *, prefix=""):
            bundles.append((name, replacements, prefix))

        def fake_add_module(source, target):
            modules.append((source, target))
            self.assertTrue((SRC / source).is_file(), f"Missing module {source}")

        ns["patch_reply_chips"](fake_patch, fake_add_module)
        self.assertEqual(modules, [("reply-chips.mjs", "trial-reply-chips.mjs")])
        self.assertEqual([b[0] for b in bundles], ["ReadOnlyThreadTimeline"])
        _, replacements, prefix = bundles[0]
        self.assertEqual(prefix, 'import {AssistantReplyBlocks} from "./trial-reply-chips.mjs";\n')
        self.assertEqual(len(replacements), 2)

        sample_bundle = (
            "function Timeline(){let Yr={pendingApprovals:a,respondingRequestIds:b,"
            "canOperateThread:c,onRespondToApproval:d,citationRequest:e,"
            "onReplyToResponse:f,listRef:N,timestampFormat:g};"
            "let X={identity:k,rowCount:or.length,sharedState:Yr};return X;}"
            "function AssistantRow({row:r}){let c=u(Ctx);let txt=r.message.text;"
            "return (0,Z.jsx)(Md,{text:txt,renderInsights:!0,previewMarkdownFences:!0,"
            "cwd:c.markdownCwd,agentDirectories:()=>{const {threadRef:t}=c;return [t];},"
            "isStreaming:Boolean(r.message.streaming),streamingId:r.message.id,mediaSizes:r.message.mediaSizes});}"
        )
        patched = sample_bundle
        for transform in replacements:
            patched = transform(patched)

        self.assertIn("listRef:N,trialTimelineEntries:or,", patched)
        self.assertIn(
            "(0,Z.jsx)(AssistantReplyBlocks,{jsx:Z,text:txt,messageId:r.message.id,"
            "isStreaming:Boolean(r.message.streaming),timelineEntries:c.trialTimelineEntries,"
            "listRef:c.listRef,renderMarkdown:trialReplyText=>(0,Z.jsx)(Md,{...({text:txt,",
            patched,
        )
        self.assertIn(",text:trialReplyText})})", patched)

        # Single-anchor safety: duplicate or missing anchors raise ValueError
        with self.assertRaises(ValueError):
            ns["inject_timeline_entries"]("no anchors here")
        with self.assertRaises(ValueError):
            ns["wrap_assistant_markdown"](sample_bundle + sample_bundle)

        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn('"reply-chips"', build_assets)


if __name__ == "__main__":
    unittest.main()
