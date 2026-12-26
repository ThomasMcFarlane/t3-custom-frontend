"""Unit tests for the Python asset patcher scripts."""

import importlib.util
import json
import py_compile
import runpy
import subprocess
import sys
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
        scripts_dir = ROOT / "scripts"
        if scripts_dir.is_dir():
            for py_file in sorted(scripts_dir.glob("*.py")):
                py_compile.compile(str(py_file), doraise=True)

    def test_smoke_test_script_cli_help(self):
        script = ROOT / "scripts" / "smoke-test-built-bundle.py"
        self.assertTrue(script.is_file())
        res = subprocess.run([sys.executable, str(script), "--help"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("--upstream", res.stdout)
        self.assertIn("--chelator-url", res.stdout)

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
                ("host-approvals.mjs", "host-approvals.mjs"),
                ("group-icons.mjs", "group-icons.mjs"),
                ("sidebar-sections.js", "trial-sidebar-sections.js"),
                ("sidebar-search.mjs", "trial-sidebar-search.mjs"),
            ],
        )
        self.assertEqual([b[0] for b in bundles], ["main", "ChatView", "ReadOnlyThreadTimeline"])
        for _, count, prefix in bundles:
            self.assertGreater(count, 0)
            self.assertIn("import ", prefix)
        chat_prefix = bundles[1][2]
        timeline_prefix = bundles[2][2]
        self.assertIn("usePublishThreadApprovals", chat_prefix)
        self.assertIn("TrialChildApprovalsBridge", chat_prefix)
        self.assertIn("useHostApprovalsReady", chat_prefix)
        self.assertIn("useHostApprovalsReady", timeline_prefix)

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

    def test_apply_splits_copies_composer_slot_assets_and_links_stylesheets(self):
        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits_assets")
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp)
            assets = dist / "assets"
            assets.mkdir()
            (assets / "main-1.js").write_text("main")
            (assets / "_chat-1.js").write_text("routes")
            (assets / "PierreEntryIcon-1.js").write_text("store")
            (assets / "RightPanelTabs-1.js").write_text("tabs")
            (assets / "ComposerSpeechButton-1.js").write_text("speech")
            (assets / "ChatView-1.js").write_text("chat")
            (dist / "index.html").write_text("<html>\n  <head>\n  </head>\n</html>\n")

            original_patches = (
                chat_splits.patch_main,
                chat_splits.patch_routes,
                chat_splits.patch_right_panel_store,
                chat_splits.patch_right_panel_tabs,
                chat_splits.patch_speech_button,
                chat_splits.patch_chat,
            )
            try:
                chat_splits.patch_main = lambda code: code
                chat_splits.patch_routes = lambda code: code
                chat_splits.patch_right_panel_store = lambda code: code
                chat_splits.patch_right_panel_tabs = lambda code: code
                chat_splits.patch_speech_button = lambda code: code
                chat_splits.patch_chat = lambda code: code
                chat_splits.apply_splits(dist, lambda path, text: path.write_text(text))
            finally:
                (
                    chat_splits.patch_main,
                    chat_splits.patch_routes,
                    chat_splits.patch_right_panel_store,
                    chat_splits.patch_right_panel_tabs,
                    chat_splits.patch_speech_button,
                    chat_splits.patch_chat,
                ) = original_patches

            for name in (
                "chat-splits.mjs",
                "chat-splits.css",
                "reply-chips.css",
                "composer-widget-slot.mjs",
                "composer-widget-slot.css",
                "momento-api-client.mjs",
                "native-bottom-pill.mjs",
                "native-bottom-pill.css",
                "right-panel-slot.mjs",
                "right-panel-slot.css",
                "momento-bridge.mjs",
                "t3-composer-bridge.mjs",
                "voice-dock.mjs",
            ):
                self.assertTrue((assets / name).is_file(), f"Missing copied asset {name}")

            for removed in ("momento-live.mjs", "momento-bar.mjs", "momento-bar.css"):
                self.assertFalse((assets / removed).exists(), f"Removed asset should not exist: {removed}")

            index_html = (dist / "index.html").read_text()
            self.assertIn('/assets/chat-splits.css', index_html)
            self.assertIn('/assets/reply-chips.css', index_html)
            self.assertIn('/assets/right-panel-slot.css', index_html)
            self.assertIn('/assets/composer-widget-slot.css', index_html)
            self.assertIn('/assets/transcript-rail.css', index_html)
            self.assertNotIn('/assets/momento-bar.css', index_html)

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
            "isOrchestratorThread",
            "applyOrchestratorDisplayTitle",
            "inboxTopRow",
            "inboxTrayIcon",
            "isSectionCompact",
            "shouldHideOrchestratorSuffix",
            "sectionHeaderLabel",
            "orchestratorCardLayout",
            "orchestratorParentRow",
            "orchestratorChildrenGroup",
            "orchestratorChildRow",
            "toggleCustomGroupExpanded",
            "toggleThreadPinInGroup",
            "applyPinnedAndManualThreadOrder",
            "getSectionForThread",
            "appendCustomGroupContextMenu",
            "unassignThreadFromCustomGroup",
        ):
            self.assertIn(symbol, main_prefix)

    def test_build_assets_and_css_wire_pinned_custom_and_orchestrator_groups(self):
        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn("partitionSidebarThreads(", build_assets)
        self.assertIn("settled: sections.settled,", build_assets)
        self.assertIn("settled:j.settledThreads", build_assets)
        self.assertIn("allThreads,", build_assets)
        self.assertIn("projects,", build_assets)
        self.assertIn("trialAllThreads=trialUseThreadShells()", build_assets)
        self.assertIn("trialProjects=trialUseProjects()", build_assets)
        self.assertIn("trialAllThreads.find(e=>RX(e)===c)", build_assets)
        self.assertIn("renderOrchestratorTree(", build_assets)
        self.assertIn("trialSections.pinnedGroups,trialSections.customGroups.groups,trialSections.compactSections", build_assets)
        self.assertIn("orchestratorCardLayout", build_assets)
        self.assertIn("isSectionCompact(", build_assets)
        self.assertIn("shouldHideOrchestratorSuffix(", build_assets)
        self.assertIn("sectionHeaderLabel(", build_assets)
        self.assertIn("inboxTrayIcon(Q.jsx)", build_assets)
        self.assertIn("trialHideOrchestratorSuffix", build_assets)
        self.assertIn("trialRowIcon", build_assets)
        self.assertIn("layout:trialLayout??Cn,section:n,", build_assets)
        self.assertIn("if(hideSuffix)el=applyOrchestratorDisplayTitle(Z,el,thread,true);", build_assets)
        self.assertIn("inboxTopRow(Q.jsx,trialInboxThread,", build_assets)
        self.assertIn("trialOrchestratorGroupsByKey", build_assets)
        self.assertIn("orchestratorParentRow(", build_assets)
        self.assertIn("renderOrchestratorTree(", build_assets)
        self.assertIn("customGroupThreadRow(", build_assets)
        self.assertIn("customGroupCreatorRow(Q.jsx,Z,s6.createPortal)", build_assets)
        self.assertIn("e.style?{...e.style,...g}:g", build_assets)
        self.assertIn("autoSeedOrchestratorThreads(", build_assets)
        self.assertNotIn("orchestrator-shelf-header", build_assets)
        self.assertNotIn("trialExpanded", build_assets)
        self.assertIn(
            "trialCustomVisible=trialSections.customGroups.groups.flatMap(g=>{const entries=trialCustomGroupThreads.get(g.id)??[];return getVisibleCustomGroupEntries(entries,g,{routeKey:trialRouteKey,orchestratorGroupsByKey:trialOrchestratorGroupsByKey,pendingKeys:trialPendingThreadKeys(trialPendingRequests),draftKeys:trialDraftKeys}).flatMap(({thread})=>trialExpandOrch(thread));})",
            build_assets,
        )
        self.assertIn("routeRowThreadKey:nn,trialRouteThreadKey:Vt,", build_assets)
        self.assertIn("trialActiveKey=resolveActiveHighlightKey(e.trialRouteThreadKey,l,", build_assets)
        self.assertIn("trialRenderedThreadKeys,trialActiveKey,", build_assets)
        self.assertIn("isActive:trialActiveKey===i,revealRef:trialActiveKey===i?pn:void 0,isRouteThread:Vt===i,", build_assets)
        self.assertIn("routeThreadKey:trialActiveKey,", build_assets)
        self.assertIn("buildPendingDisplayGroups(", build_assets)

        patch_pending = (SRC / "patch-pending.py").read_text()
        self.assertIn("function trialUseThreadShells(){return vf(km.threadShellsAtom);}", patch_pending)
        self.assertIn("function trialUseProjects(){return vf(g_.projectsAtom);}", patch_pending)
        self.assertIn("toggleThreadPinInGroup(", patch_pending)
        self.assertIn("setSidebarHoverFrozen", patch_pending)
        self.assertIn("freezeSidebarPendingGroups", patch_pending)
        self.assertIn("buildPendingDisplayGroups", patch_pending)
        self.assertIn("resolveActiveHighlightKey", patch_pending)

        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn("onPointerEnter:()=>setSidebarHoverFrozen(true)", build_assets)
        self.assertIn("onPointerLeave:()=>setSidebarHoverFrozen(false)", build_assets)
        self.assertIn("isNestedChildShelf(inTrialShelf)?null:void 0", build_assets)
        self.assertIn("if(mr!==null&&trialEverythingExpanded&&e.section===`active`)continue;{const trialThread=wr.get(e.key)??qn.find(x=>RX(x)===e.key);e.hidden||!trialThread||a.push(t(trialThread,e.section))}", build_assets)
        self.assertIn("...r.collapsed&&n!==nn&&!trialDraftKeys.has(n)&&!trialOrchestratorGroupsByKey.get(n)?.hasDraftDescendant?{hidden:!0}:{}", build_assets)
        self.assertIn("orderedThreadKeys:r.filter(t=>t===n||!a.get(t)?.collapsed||Boolean(e.draftKeys?.has?.(t))||Boolean(e.orchestratorGroupsByKey?.get?.(t)?.hasDraftDescendant))", build_assets)

        css = (SRC / "chat-splits.css").read_text()
        self.assertIn("--t3-sticky-top-index", css)
        self.assertIn("--t3-pinned-header-count", css)
        self.assertIn(".t3-section-flow-sticky", css)
        self.assertIn(".t3-section-icon", css)
        self.assertIn(".t3-icon-picker-grid", css)
        self.assertIn(".t3-thread-pin-indicator", css)
        self.assertIn(".t3-inbox-icon", css)
        self.assertIn(":has([data-sidebar-update], [data-host-pressure])", css)
        self.assertNotIn("--t3-sticky-bottom-index", css)
        self.assertNotIn("t3-sticky-bottom", css)
        self.assertIn(".t3-inbox-row", css)
        self.assertIn(".t3-section-header", css)
        self.assertIn("margin-top: 12px;", css)
        self.assertIn(".t3-footer-new-group-item", css)
        self.assertIn("overflow-x: clip;", css)
        self.assertIn("text-overflow: ellipsis;", css)
        self.assertNotIn(".t3-subagent-badge", css)
        self.assertIn(".t3-subagent-toggle-btn", css)
        self.assertIn('.t3-orchestrator-child[data-t3-active="true"]', css)
        self.assertIn('[data-t3-active-ancestor="true"]', css)
        self.assertIn(".t3-orchestrator-branch", css)
        self.assertIn(".t3-orchestrator-tree", css)
        self.assertNotIn(".t3-orchestrator-child::before", css)
        self.assertNotIn("border-left: 1px solid", css)
        self.assertIn(".t3-orchestrator-row:hover .t3-orchestrator-toggle", css)
        self.assertNotIn(".t3-orchestrator-row:focus-within", css)
        self.assertIn("@media (hover: none)", css)
        self.assertNotIn(".t3-orchestrator-badge", css)
        self.assertIn(".t3-compact-row .group\\/sidebar-status-slot > :first-child", css)
        self.assertIn(".t3-section-menu-popover", css)
        self.assertIn(".t3-custom-group-compact-option", css)
        self.assertNotIn(".t3-inbox-status-dot", css)
        self.assertNotIn(".t3-custom-thread-unassign", css)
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
            "listRef:c.listRef,chatKey:c.routeThreadKey,renderMarkdown:trialReplyText=>(0,Z.jsx)(Md,{...({text:txt,",
            patched,
        )
        self.assertIn(",text:trialReplyText})})", patched)

        # Single-anchor safety: duplicate or missing anchors raise ValueError
        with self.assertRaises(ValueError):
            ns["inject_timeline_entries"]("no anchors here")
        with self.assertRaises(ValueError):
            ns["wrap_assistant_markdown"]("no anchors here")
        with self.assertRaises(ValueError):
            ns["wrap_assistant_markdown"](sample_bundle + sample_bundle)

        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn('"reply-chips"', build_assets)

    def test_patch_reply_chips_handles_react_compiler_hoisted_and_reordered_props(self):
        ns = runpy.run_path(str(SRC / "patch-reply-chips.py"))
        # Matches real React-Compiler-minified ReadOnlyThreadTimeline output (e.g. 0.1.16 / 0.1.17)
        minified_bundle = (
            "function AssistantRow(e){let r=(0,Q.use)(tp),c=e.row.message.text,"
            "y=r.markdownCwd,b=()=>[],x=r.threadRef??void 0,S=!!e.row.message.streaming,"
            "C=e.row.message.id,w=Z0(c),T;"
            "T=(0,$.jsx)(pc,{text:c,renderInsights:!0,previewMarkdownFences:!0,cwd:y,"
            "agentDirectories:b,threadRef:x,isStreaming:S,streamingId:C,lineBreaks:w,"
            "skills:r.skills,headingLevelOffset:3,onUseArtifactTemplate:r.onUseArtifactTemplate,"
            "onRunShellCommand:r.onRunShellCommand,onImageExpand:r.onImageExpand});return T;}"
            "function OtherMarkdown(e){let r=(0,Q.use)(tp),u=e.text,d=r.markdownCwd;"
            "return (0,$.jsx)(pc,{text:u,previewMarkdownFences:!0,cwd:d,skills:r.skills});}"
        )
        patched = ns["wrap_assistant_markdown"](minified_bundle)
        self.assertIn(
            "T=(0,$.jsx)(AssistantReplyBlocks,{jsx:$,text:c,messageId:C,"
            "isStreaming:Boolean(S),timelineEntries:r.trialTimelineEntries,"
            "listRef:r.listRef,chatKey:r.routeThreadKey,renderMarkdown:trialReplyText=>(0,$.jsx)(pc,{...({text:c,",
            patched,
        )
        self.assertIn(
            "onImageExpand:r.onImageExpand}),text:trialReplyText})});return T;}",
            patched,
        )
        # Non-assistant markdown without renderInsights must remain untouched
        self.assertIn(
            "return (0,$.jsx)(pc,{text:u,previewMarkdownFences:!0,cwd:d,skills:r.skills});",
            patched,
        )

        # Fallback resolution when all context props are hoisted and prop order differs
        all_hoisted_reordered = (
            "function AssistantRow(e){let r=(0,Q.use)(tp),y=r.markdownCwd,k=r.skills;"
            "return (0,$.jsx)(pc,{cwd:y,streamingId:C,isStreaming:S,"
            "previewMarkdownFences:true,renderInsights:true,text:c,skills:k});}"
        )
        patched_hoisted = ns["wrap_assistant_markdown"](all_hoisted_reordered)
        self.assertIn(
            "(0,$.jsx)(AssistantReplyBlocks,{jsx:$,text:c,messageId:C,"
            "isStreaming:Boolean(S),timelineEntries:r.trialTimelineEntries,"
            "listRef:r.listRef,chatKey:r.routeThreadKey,renderMarkdown:trialReplyText=>(0,$.jsx)(pc,{...({cwd:y,",
            patched_hoisted,
        )

        # Missing TimelineRowCtx variable must fail loudly
        missing_ctx = (
            "function AssistantRow(){return (0,$.jsx)(pc,{text:c,renderInsights:!0,"
            "previewMarkdownFences:!0,cwd:y,isStreaming:S,streamingId:C});}"
        )
        with self.assertRaises(ValueError):
            ns["wrap_assistant_markdown"](missing_ctx)

    def test_patch_reply_chips_0_1_17_react_compiler_memo_and_syntax(self):
        ns = runpy.run_path(str(SRC / "patch-reply-chips.py"))
        bundle_0_1_17 = (
            "function Timeline(){let t=(0,Q.c)(20),Aa;"
            "t[0]!==wa||t[1]!==M?(Aa={pendingApprovals:wa,respondingRequestIds:ze,"
            "canOperateThread:Be,onRespondToApproval:o,citationRequest:Nr,"
            "onReplyToResponse:p,listRef:M,timestampFormat:Se},t[0]=wa,t[1]=M,t[2]=Aa):Aa=t[2];"
            "return {identity:Tt,rowCount:Xn.length,sharedState:Aa};}"
            "function k2(e){let t=(0,Q.c)(62),{row:n}=e,r=(0,$.use)($u),"
            "c=n.message.text,m=n.message.id,h=r.threadRef?{threadRef:r.threadRef}:{},"
            "g=n.id,_=r.citationRequest,v=r.listRef,y=r.markdownCwd,b=()=>[],"
            "x=r.threadRef??void 0,S=!!n.message.streaming,C=n.message.id,w;"
            "t[20]===c?w=t[21]:(w=Dy(c),t[20]=c,t[21]=w);"
            "let T;t[22]!==r.markdownCwd||t[23]!==r.onImageExpand||t[24]!==r.onRunShellCommand"
            "||t[25]!==r.onUseArtifactTemplate||t[26]!==r.skills||t[27]!==c||t[28]!==n.message.id"
            "||t[29]!==n.message.mediaSizes||t[30]!==b||t[31]!==x||t[32]!==S||t[33]!==w?"
            "(T=(0,Z.jsx)(ol,{text:c,renderInsights:!0,previewMarkdownFences:!0,cwd:y,"
            "agentDirectories:b,threadRef:x,isStreaming:S,streamingId:C,lineBreaks:w,"
            "skills:r.skills,headingLevelOffset:3,onUseArtifactTemplate:r.onUseArtifactTemplate,"
            "onRunShellCommand:r.onRunShellCommand,onImageExpand:r.onImageExpand,"
            "mediaSizes:n.message.mediaSizes}),t[22]=r.markdownCwd,t[23]=r.onImageExpand,"
            "t[24]=r.onRunShellCommand,t[25]=r.onUseArtifactTemplate,t[26]=r.skills,t[27]=c,"
            "t[28]=n.message.id,t[29]=n.message.mediaSizes,t[30]=b,t[31]=x,t[32]=S,t[33]=w,t[34]=T):T=t[34];"
            "let E;t[35]!==r.citationRequest||t[36]!==r.listRef||t[37]!==n.id||t[38]!==n.message.id"
            "||t[39]!==T||t[40]!==h?(E=(0,Z.jsx)(Nc,{messageId:m,...h,itemKey:g,request:_,listRef:v,children:T}),"
            "t[35]=r.citationRequest,t[36]=r.listRef,t[37]=n.id,t[38]=n.message.id,t[39]=T,t[40]=h,t[41]=E):E=t[41];"
            "return E;}"
        )
        patched = ns["IMPORTS"] + ns["wrap_assistant_markdown"](
            ns["inject_timeline_entries"](bundle_0_1_17)
        )
        # sharedState memo cache bumped 20 -> 21 and tracks Xn
        self.assertIn("let t=(0,Q.c)(21),Aa;", patched)
        self.assertIn("t[20]!==Xn||t[0]!==wa||t[1]!==M?", patched)
        self.assertIn("listRef:M,trialTimelineEntries:Xn,timestampFormat:Se},t[20]=Xn,t[0]=wa", patched)
        # k2 memo cache bumped 62 -> 65 and tracks r.trialTimelineEntries, r.listRef, and r.routeThreadKey
        self.assertIn("function k2(e){let t=(0,Q.c)(65),{row:n}=e", patched)
        self.assertIn(
            "let T;t[62]!==r.trialTimelineEntries||t[63]!==r.listRef||t[64]!==r.routeThreadKey||t[22]!==r.markdownCwd||",
            patched,
        )
        self.assertIn(
            "(T=(0,Z.jsx)(AssistantReplyBlocks,{jsx:Z,text:c,messageId:C,isStreaming:Boolean(S),"
            "timelineEntries:r.trialTimelineEntries,listRef:r.listRef,chatKey:r.routeThreadKey,"
            "renderMarkdown:trialReplyText=>(0,Z.jsx)(ol,{...({text:c,",
            patched,
        )
        self.assertIn(
            "mediaSizes:n.message.mediaSizes}),text:trialReplyText})}),"
            "t[62]=r.trialTimelineEntries,t[63]=r.listRef,t[64]=r.routeThreadKey,t[22]=r.markdownCwd,",
            patched,
        )

        with tempfile.TemporaryDirectory() as tmp:
            mjs = Path(tmp) / "ReadOnlyThreadTimeline-0.1.17.mjs"
            mjs.write_text(patched)
            res = subprocess.run(["node", "--check", str(mjs)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)

    def test_patch_reply_chips_0_1_19_and_unwrap_backticked_links_wiring(self):
        ns = runpy.run_path(str(SRC / "patch-reply-chips.py"))
        # 0.1.19 layout includes onCiteAssistantText/onAskAssistantTextInSideChat
        # and wraps assistant ChatMarkdown in AssistantReplyBlocks.
        sample_0119 = (
            "function Timeline(e){let t=(0,a.c)(40),{rows:or}=e;"
            "let Yr;t[0]!==a?(Yr={pendingApprovals:a,respondingRequestIds:b,"
            "canOperateThread:c,onRespondToApproval:d,"
            "onCiteAssistantText:x,onAskAssistantTextInSideChat:y,"
            "citationRequest:e,onReplyToResponse:f,listRef:N,timestampFormat:g},t[0]=a):Yr=t[0];"
            "let X={identity:k,rowCount:or.length,sharedState:Yr};return X;}"
            "function AssistantRow(e){let t=(0,a.c)(12),{row:n}=e,r=u(Ctx),c=n.message.text;"
            "let T;return t[1]!==c?(T=(0,Z.jsx)(Md,{text:c,renderInsights:!0,"
            "previewMarkdownFences:!0,cwd:r.markdownCwd,isStreaming:Boolean(n.message.streaming),"
            "streamingId:n.message.id,mediaSizes:n.message.mediaSizes}),t[1]=c):T=t[1],T;}"
        )
        patched = sample_0119
        patched = ns["inject_timeline_entries"](patched)
        patched = ns["wrap_assistant_markdown"](patched)
        self.assertIn("trialTimelineEntries:or,", patched)
        self.assertIn("renderMarkdown:trialReplyText=>(0,Z.jsx)(Md,{...({text:c,", patched)
        self.assertIn(",text:trialReplyText})})", patched)

        with tempfile.TemporaryDirectory() as tmp:
            mjs = Path(tmp) / "ReadOnlyThreadTimeline-0.1.19.mjs"
            mjs.write_text(patched)
            res = subprocess.run(["node", "--check", str(mjs)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)

        # reply-chips.mjs exports unwrapBacktickedLinks and applies it before renderMarkdown.
        reply_chips_src = (SRC / "reply-chips.mjs").read_text()
        self.assertIn("export function unwrapBacktickedLinks(", reply_chips_src)
        self.assertIn('import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";', reply_chips_src)
        self.assertEqual(
            reply_chips_src.count("renderMarkdown(unwrapBacktickedLinks(block"),
            2,
        )

    def test_patch_voice_reconnect_registers_module_and_transforms_bundles(self):
        ns = runpy.run_path(str(SRC / "patch-voice-reconnect.py"))
        modules = []
        bundles = []

        def fake_patch(name, replacements, *, prefix="", matcher=None):
            bundles.append((name, replacements, prefix, matcher))

        def fake_add_module(source, target):
            modules.append((source, target))
            self.assertTrue((SRC / source).is_file(), f"Missing module {source}")

        ns["patch_voice_reconnect"](fake_patch, fake_add_module)
        self.assertEqual(modules, [("voice-reconnect.mjs", "trial-voice-reconnect.mjs")])
        self.assertEqual([b[0] for b in bundles], ["voice-speech-input", "voice-session-controller"])
        self.assertIs(bundles[0][3], ns["is_speech_input_bundle"])
        self.assertIs(bundles[1][3], ns["is_voice_session_bundle"])

        _, speech_transforms, speech_prefix, _ = bundles[0]
        _, collapsible_transforms, collapsible_prefix, _ = bundles[1]
        self.assertIn("shouldPreserveVoiceSession", speech_prefix)
        self.assertIn("acquireVoiceSession", collapsible_prefix)
        self.assertEqual(len(speech_transforms), 3)
        self.assertEqual(len(collapsible_transforms), 2)

        sample_speech = (
            "let H=oe(V),U=ae(H),W=U.target?.ownerKey===e.ownerKey;"
            "let Fe=useRef(e.ownerKey);"
            "(t!==e.ownerKey||e.disabled)&&(Fe.current=e.ownerKey,q.current+=1,"
            "t===e.ownerKey?H?.ownerKey===e.ownerKey&&H.cancel():H?.ownerChanged(t));"
            "let o={commitDraft:(e,t)=>{i()?J.current.input.disabled||J.current.input.commitDraft(e,t):r?.commitStoredText(e)}};"
            "let Ze=(u===null?!!s.offerFirstRunSetup&&e.offerSetup!==!1:l||c!==null)"
            "&&!pe&&typeof navigator<`u`&&!!navigator.mediaDevices?.getUserMedia&&typeof AudioWorkletNode<`u`;"
        )
        patched_speech = sample_speech
        for transform in speech_transforms:
            patched_speech = transform(patched_speech)

        self.assertIn("shouldPreserveVoiceSession(H,e.ownerKey)", patched_speech)
        self.assertIn(
            "commitDraft:(e,t)=>{i()?J.current.input.commitDraft(e,t):r?.commitStoredText(e)}",
            patched_speech,
        )
        self.assertIn(
            "Ze=(shouldPreserveVoiceSession(H,e.ownerKey)||(u===null?!!s.offerFirstRunSetup&&e.offerSetup!==!1:l||c!==null))",
            patched_speech,
        )

        # Comma-chained let bindings before Ze=(...) must not be swallowed
        comma_chained_speech = (
            "let H=oe(V),U=ae(H),W=U.target?.ownerKey===e.ownerKey;"
            "let x=(a||b),Ze=(u===null?!!s.offerFirstRunSetup&&e.offerSetup!==!1:l||c!==null)"
            "&&!pe&&typeof navigator<`u`&&!!navigator.mediaDevices?.getUserMedia&&typeof AudioWorkletNode<`u`,"
            "Qe=s.environmentId;"
        )
        patched_comma_speech = ns["patch_speech_available"](comma_chained_speech)
        self.assertIn(
            "let x=(a||b),Ze=(shouldPreserveVoiceSession(H,e.ownerKey)||"
            "(u===null?!!s.offerFirstRunSetup&&e.offerSetup!==!1:l||c!==null))"
            "&&!pe&&typeof navigator<`u`&&!!navigator.mediaDevices?.getUserMedia&&typeof AudioWorkletNode<`u`,"
            "Qe=s.environmentId;",
            patched_comma_speech,
        )

        sample_collapsible = (
            "let i=e.prepared?Rae({...r,prepared:e.prepared,cloudProvider:e.cloudProvider,cloudModel:e.cloudModel,onText:fn}):zae(r);"
            "function Wae(e,t){return e.key.prepared===t.prepared&&e.key.grantId===t.grantId&&e.key.cloudProvider===t.cloudProvider&&e.key.cloudModel===t.cloudModel}"
            "function mX(e){for(let t of fX.keys())if(Wae(t,e))return t;return null}"
            "function Gae(e){let t=mX(e)??new Hae(e);fX.set(t,(fX.get(t)??0)+1);for(let e of pX)e();let n=!1;return()=>{if(n)return;n=!0;let e=(fX.get(t)??1)-1;if(e>0)fX.set(t,e);else{fX.delete(t),t.dispose();for(let e of pX)e()}}}"
            "function qae(e){s=()=>{if(o&&n&&typeof navigator<`u`)return Gae({prepared:a,grantId:n,cloudProvider:r,cloudModel:i})};"
            "l=()=>o&&n?mX({prepared:a,grantId:n,cloudProvider:r,cloudModel:i}):null;}"
        )
        patched_collapsible = sample_collapsible
        for transform in collapsible_transforms:
            patched_collapsible = transform(patched_collapsible)

        self.assertIn("get prepared(){return e.prepared},cloudProvider:e.cloudProvider,cloudModel:e.cloudModel,", patched_collapsible)
        self.assertIn("function Wae(e,t){return matchVoiceSession(e,t)}", patched_collapsible)
        self.assertIn("acquireVoiceSession(fX,pX,e,trialKey=>new Hae(trialKey))", patched_collapsible)
        self.assertIn("onDevice:a===null", patched_collapsible)
        self.assertIn("selectVoiceSession(fX,{prepared:a,grantId:n,cloudProvider:r,cloudModel:i,onDevice:o&&a===null},o)", patched_collapsible)

        # Single-anchor safety: missing or duplicate anchors raise ValueError
        with self.assertRaises(ValueError):
            ns["patch_speech_disabled_effect"]("no anchors here")
        with self.assertRaises(ValueError):
            ns["patch_speech_commit_draft"](sample_speech + sample_speech)
        with self.assertRaises(ValueError):
            ns["patch_collapsible_live_prepared"]("no anchors here")
        with self.assertRaises(ValueError):
            ns["patch_collapsible_session_lifecycle"](sample_collapsible + sample_collapsible)

        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn('"voice-reconnect"', build_assets)

    def test_patch_voice_reconnect_content_lookup_and_0_1_17_layout(self):
        ns = runpy.run_path(str(SRC / "patch-voice-reconnect.py"))
        if str(SRC) not in sys.path:
            sys.path.insert(0, str(SRC))
        build_assets = load_module(SRC / "build-assets.py", "build_assets_lookup_test")

        speech_0_1_17 = (
            "function Je(e){"
            "let{session:z,destinationSession:B}=fe(R),V=se(z),H=V.target?.ownerKey===e.ownerKey;"
            "let at=(0,L.useRef)(e.ownerKey);"
            "(t!==e.ownerKey||e.disabled)&&(at.current=e.ownerKey,G.current+=1,"
            "t===e.ownerKey?z?.ownerKey===e.ownerKey&&z.cancel():z?.ownerChanged(t));"
            "let o={commitDraft:(e,t)=>{a()?q.current.input.disabled||q.current.input.commitDraft(e,t):i?.commitStoredText(e)}};"
            "let St=g===null?!!f.localDefaultEnvironmentId||!!f.offerFirstRunSetup&&e.offerSetup!==!1:m||p!==null;"
            "let Tt=(W||St)&&!Ae&&typeof navigator<`u`&&!!navigator.mediaDevices?.getUserMedia&&typeof AudioWorkletNode<`u`,Et=f.environmentId;"
            "return Tt;}"
        )
        ctrl_0_1_17 = (
            "class kR{constructor(e){"
            "let i=e.prepared?bR({...r,prepared:e.prepared,cloudProvider:e.cloudProvider,cloudModel:e.cloudModel,onText:fn}):SR(r);"
            "}}"
            "function PR(e,t){return e.key.prepared===t.prepared&&e.key.grantId===t.grantId&&e.key.cloudProvider===t.cloudProvider&&e.key.cloudModel===t.cloudModel}"
            "function FR(e){for(let t of AR.keys())if(PR(t,e))return t;return null}"
            "function IR(e){let t=FR(e)??new kR(e);AR.set(t,(AR.get(t)??0)+1);for(let e of jR)e();let n=!1;return()=>{if(n)return;n=!0;let e=(AR.get(t)??1)-1;if(e>0)AR.set(t,e);else{AR.delete(t),t.dispose();for(let e of jR)e()}}}"
            "function zR(e){"
            "let{cloudProvider:o,cloudModel:s}=e,c=e.onDevice?null:e.prepared,l=e.onDevice||c?e.grantId:null,u=l!==null||n===!0;"
            "let d=()=>{if(u&&typeof navigator<`u`)return IR({prepared:c,grantId:l,cloudProvider:o,cloudModel:s})};"
            "let p=()=>u?FR({prepared:c,grantId:l,cloudProvider:o,cloudModel:s}):null;"
            "return {d,p};}"
        )

        # Content-based lookup finds arbitrary Vite chunk names and rejects 0 or >1 matches
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp)
            assets = dist / "assets"
            assets.mkdir()
            (assets / "unrelated-abc.js").write_text("export const x = 1;\n")
            (assets / "ComposerSpeechButton-DIwDDjdn.js").write_text(speech_0_1_17)
            (assets / "PierreEntryIcon-D4B9lXOK.js").write_text(ctrl_0_1_17)

            found_speech = build_assets.find_bundle_by_signature(
                dist, ns["is_speech_input_bundle"], "voice-speech-input"
            )
            found_ctrl = build_assets.find_bundle_by_signature(
                dist, ns["is_voice_session_bundle"], "voice-session-controller"
            )
            self.assertEqual(found_speech.name, "ComposerSpeechButton-DIwDDjdn.js")
            self.assertEqual(found_ctrl.name, "PierreEntryIcon-D4B9lXOK.js")

            # Duplicate match must raise ValueError
            (assets / "ComposerSpeechButton-dup.js").write_text(speech_0_1_17)
            with self.assertRaises(ValueError):
                build_assets.find_bundle_by_signature(
                    dist, ns["is_speech_input_bundle"], "voice-speech-input"
                )

            # Missing match must raise ValueError
            (assets / "PierreEntryIcon-D4B9lXOK.js").unlink()
            with self.assertRaises(ValueError):
                build_assets.find_bundle_by_signature(
                    dist, ns["is_voice_session_bundle"], "voice-session-controller"
                )

        # Patch transforms on 0.1.17 layout
        patched_speech = ns["SPEECH_IMPORTS"] + ns["patch_speech_available"](
            ns["patch_speech_commit_draft"](ns["patch_speech_disabled_effect"](speech_0_1_17))
        )
        self.assertIn("shouldPreserveVoiceSession(z,e.ownerKey)", patched_speech)
        self.assertIn(
            "commitDraft:(e,t)=>{a()?q.current.input.commitDraft(e,t):i?.commitStoredText(e)}",
            patched_speech,
        )
        self.assertIn(
            "Tt=(shouldPreserveVoiceSession(z,e.ownerKey)||(W||St))"
            "&&!Ae&&typeof navigator<`u`&&!!navigator.mediaDevices?.getUserMedia&&typeof AudioWorkletNode<`u`",
            patched_speech,
        )

        patched_ctrl = ns["COLLAPSIBLE_IMPORTS"] + ns["patch_collapsible_session_lifecycle"](
            ns["patch_collapsible_live_prepared"](ctrl_0_1_17)
        )
        self.assertIn(
            "get prepared(){return e.prepared},cloudProvider:e.cloudProvider,cloudModel:e.cloudModel,",
            patched_ctrl,
        )
        self.assertIn("function PR(e,t){return matchVoiceSession(e,t)}", patched_ctrl)
        self.assertIn("acquireVoiceSession(AR,jR,e,trialKey=>new kR(trialKey))", patched_ctrl)
        self.assertIn(
            "if(u&&typeof navigator<`u`)return IR({prepared:c,grantId:l,cloudProvider:o,cloudModel:s,onDevice:c===null})",
            patched_ctrl,
        )
        self.assertIn(
            "selectVoiceSession(AR,{prepared:c,grantId:u?l:e.grantId,cloudProvider:o,cloudModel:s,onDevice:u&&c===null},u)",
            patched_ctrl,
        )

        # Both patched 0.1.17 outputs must be valid JS modules
        with tempfile.TemporaryDirectory() as tmp:
            for fname, content in (
                ("ComposerSpeechButton-0.1.17.mjs", patched_speech),
                ("PierreEntryIcon-0.1.17.mjs", patched_ctrl),
            ):
                mjs = Path(tmp) / fname
                mjs.write_text(content)
                res = subprocess.run(["node", "--check", str(mjs)], capture_output=True, text=True)
                self.assertEqual(res.returncode, 0, res.stderr)

    def test_patch_reload_guard_registers_modules_and_transforms_bundles(self):
        ns = runpy.run_path(str(SRC / "patch-reload-guard.py"))
        modules = []
        patches = []

        def fake_patch(name, replacements, *, prefix="", matcher=None):
            patches.append((name, replacements, prefix, matcher))

        def fake_add(src, target):
            modules.append((src, target))

        ns["patch_reload_guard"](fake_patch, fake_add)
        self.assertEqual(
            modules,
            [
                ("reload-guard.mjs", "reload-guard.mjs"),
                ("reload-guard.css", "reload-guard.css"),
            ],
        )
        self.assertEqual(
            [p[0] for p in patches],
            ["preload-helper-reload-guard", "router-reload-guard"],
        )

        preload_sample = (
            "var e=`t3code:chunk-load-reloaded`;"
            "function t(t=()=>window.sessionStorage,n=()=>window.location.reload(),r=`0.1.17-abc`){"
            "let i;try{let n=t();i=n.getItem(e)===r,i||n.setItem(e,r)}catch{return!1}return!i&&(n(),!0)}"
            "var i={reloadScheduled:!1},a=0,o=new WeakSet,s=new WeakSet;"
            "function d(){return t()?(i.reloadScheduled=!0,!0):!1}"
            "function f(){window.addEventListener(`vite:preloadError`,e=>{let t=e.payload;"
            "a>0&&typeof t==`object`&&t?setTimeout(()=>{(!o.has(t)||s.has(t))&&d()},0):"
            "d()&&e.preventDefault()})}"
            "function p(e){let t=new Event(`vite:preloadError`,{cancelable:!0});"
            "if(t.payload=e,window.dispatchEvent(t),!t.defaultPrevented)throw e}"
        )
        router_sample = (
            "function Q3(e,t){let n,r,i,a,o=()=>(n||=e().then(e=>{n=void 0,r=e[t??`default`]}).catch(e=>{"
            "if(i=e,Io(i)&&i instanceof Error&&typeof window<`u`&&typeof sessionStorage<`u`){"
            "let e=`tanstack_router_reload:${i.message}`;"
            "sessionStorage.getItem(e)||(sessionStorage.setItem(e,`1`),a=!0)}}),n),"
            "s=function(e){if(a)throw window.location.reload(),new Promise(()=>{});if(i)throw i;return null};"
            "return s}"
        )

        self.assertTrue(ns["is_preload_helper_bundle"](preload_sample))
        self.assertFalse(ns["is_preload_helper_bundle"](router_sample))
        self.assertTrue(ns["is_router_reload_bundle"](router_sample))
        self.assertFalse(ns["is_router_reload_bundle"](preload_sample))

        patched_preload = ns["PRELOAD_IMPORTS"] + ns["patch_preload_helper_reload"](preload_sample)
        self.assertIn("trialAllowChunkReload(", patched_preload)
        self.assertIn("trialGetSharedReloadGuard();", patched_preload)
        self.assertIn("trialGuardedReload(", patched_preload)
        self.assertIn("reason:`vite:preloadError`,autoReload:!1", patched_preload)
        self.assertIn("return Boolean(trialRes.reloaded&&trialRes.result)", patched_preload)
        self.assertIn("return new Promise(()=>{})", patched_preload)
        self.assertNotIn("trialRes.deferred", patched_preload)

        patched_router = ns["ROUTER_IMPORTS"] + ns["patch_router_lazy_reload"](router_sample)
        self.assertIn("trialGuardedReload(", patched_router)
        self.assertIn("reason:`tanstack-router-reload`,autoReload:!1", patched_router)

        # Duplicate anchor must fail fast
        with self.assertRaises(ValueError):
            ns["patch_preload_helper_reload"](preload_sample + preload_sample)
        with self.assertRaises(ValueError):
            ns["patch_router_lazy_reload"](router_sample + router_sample)

        # Patched outputs must be valid JS modules
        with tempfile.TemporaryDirectory() as tmp:
            for fname, content in (
                ("preload-helper.mjs", patched_preload),
                ("main-router.mjs", patched_router),
            ):
                mjs = Path(tmp) / fname
                mjs.write_text(content)
                res = subprocess.run(["node", "--check", str(mjs)], capture_output=True, text=True)
                self.assertEqual(res.returncode, 0, res.stderr)

    def test_patch_transcript_rail_registers_modules_and_transforms_timeline(self):
        ns = runpy.run_path(str(SRC / "patch-transcript-rail.py"))
        modules = []
        patches = []

        def fake_patch(name, replacements, *, prefix="", matcher=None):
            patches.append((name, replacements, prefix))

        def fake_add_module(source, target):
            modules.append((source, target))
            self.assertTrue((SRC / source).is_file(), f"Missing module {source}")

        ns["patch_transcript_rail"](fake_patch, fake_add_module)
        self.assertEqual(
            modules,
            [
                ("transcript-rail-core.mjs", "transcript-rail-core.mjs"),
                ("transcript-rail-view.mjs", "transcript-rail-view.mjs"),
                ("transcript-rail.css", "transcript-rail.css"),
                ("t3-transcript-rail.mjs", "t3-transcript-rail.mjs"),
            ],
        )
        self.assertEqual([p[0] for p in patches], ["ReadOnlyThreadTimeline"])

        sample = (
            'import{yO as sr}from"./ownerWindow-ByoOs3xe.js";'
            'import{Mb as ea}from"./PierreEntryIcon-D4B9lXOK.js";'
            'function z2(e){return(0,Z.jsx)(`div`,{className:`html-preview-lane min-w-0 px-1`,'
            'children:(0,Z.jsx)(Hy,{htmlRender:n.htmlRender})})}'
            'function L3(e){let t=[],ea=(0,$.useRef)(null);'
            'let Is;t[471]!==ys||t[472]!==mi||t[473]!==Ni||t[474]!==Tr||t[475]!==_n||t[476]!==Fs?'
            '(Is=(0,Z.jsx)(c1,{ref:Fi,items:Tr,hasPersistentGutter:mi,hitStrip:Ni,stripMap:_n,onWheel:ys,onSelect:Fs}),'
            't[471]=ys,t[472]=mi,t[473]=Ni,t[474]=Tr,t[475]=_n,t[476]=Fs,t[477]=Is):Is=t[477];return Is;}'
        )
        transformed = ns["IMPORTS"] + ns["transform_timeline_bundle"](sample)
        self.assertIn('import {T3TranscriptRail} from "./t3-transcript-rail.mjs";', transformed)
        self.assertIn('db as trialRailProjects', transformed)
        self.assertIn('Mb as trialRailThreads', transformed)
        self.assertIn('Zr as trialRailFaviconAtom', transformed)
        self.assertIn('aD as trialRailAtomRegistry', transformed)
        self.assertIn('projectsAtom:trialRailProjects.projectsAtom', transformed)
        self.assertIn('threadShellsAtom:trialRailThreads.threadShellsAtom', transformed)
        self.assertNotIn('threadShellsAtom:ea.threadShellsAtom', transformed)
        self.assertIn('faviconAtomFamily:trialRailFaviconAtom', transformed)
        self.assertIn('atomRegistry:trialRailAtomRegistry', transformed)
        self.assertIn(
            'threadKey:(typeof e.displayThreadKey==="string"&&e.displayThreadKey)||(typeof e.routeThreadKey==="string"&&e.routeThreadKey)||(typeof K==="string"&&K)||""',
            transformed,
        )
        self.assertNotIn('threadKey:jt||K', transformed)
        self.assertIn('qa as trialRailFaviconCache', transformed)
        self.assertIn('"data-html-render-row-id":n.id', transformed)
        self.assertIn('"data-html-render-attachment-id":n.htmlRender.attachmentId', transformed)
        self.assertIn('(0,Z.jsx)(T3TranscriptRail,{', transformed)
        self.assertNotIn('(0,Z.jsx)(c1,{', transformed)

        # Verify no external/imported identifier passed into T3TranscriptRail is shadowed
        # by a local declaration inside ReadOnlyThreadTimeline (regression for mo-z2zyvl
        # where local `let ea=(0,$.useRef)(null)` shadowed `import{Mb as ea}`).
        import re

        l3_start = transformed.index("function L3(e){")
        l3_body = transformed[l3_start:]
        rail_call = re.search(r"\(0,Z\.jsx\)\(T3TranscriptRail,\{([^}]+)\}\)", l3_body)
        self.assertIsNotNone(rail_call)
        props_text = rail_call.group(1)
        # Collect locally declared variable names in L3 before the T3TranscriptRail call.
        local_decls = set(
            re.findall(r"(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*=", l3_body[: rail_call.start()])
        )
        # Also catch comma-chained bindings such as `let t=[],ea=(0,$.useRef)(null);`.
        for stmt in re.findall(r"(?:let|const|var)\s+([^;]+);", l3_body[: rail_call.start()]):
            local_decls.update(re.findall(r"(?:^|,)\s*([A-Za-z_$][\w$]*)\s*=", stmt))
        self.assertIn("ea", local_decls)

        for prop_name in (
            "projectsAtom",
            "threadShellsAtom",
            "useAtomValue",
            "faviconCache",
            "faviconAtomFamily",
            "atomRegistry",
        ):
            m = re.search(rf"\b{prop_name}:([A-Za-z_$][\w$]*)", props_text)
            self.assertIsNotNone(m, f"Missing prop {prop_name} in T3TranscriptRail call")
            root_ident = m.group(1)
            self.assertNotIn(
                root_ident,
                local_decls,
                f"Prop {prop_name} references locally shadowed identifier {root_ident!r}",
            )

        with tempfile.TemporaryDirectory() as tmp:
            mjs = Path(tmp) / "timeline.mjs"
            mjs.write_text(transformed)
            res = subprocess.run(["node", "--check", str(mjs)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)

    def test_fde_injected_trial_identifiers_are_declared_in_enclosing_scope(self):
        """Catch ReferenceError bugs where an injected trial* binding is referenced
        outside the block/IIFE where it was declared (regression for mo-u9mgmm)."""
        import re

        build_assets = (SRC / "build-assets.py").read_text()
        # trialActiveKey must be returned by Yue and destructured at top-level of fde,
        # NOT declared inside the children:[(()=>{...})()] IIFE.
        iife_line = next(
            line for line in build_assets.splitlines()
            if "trialBaseRow=(t,n,r,inTrialShelf=false" in line
        )
        self.assertNotIn("trialActiveKey=", iife_line)
        self.assertIn("trialRenderedThreadKeys,trialActiveKey,", build_assets)

        # Verify against a realistic Yue + fde snippet where routeThreadKey:nn appears
        # on Bue BEFORE the children:[(()=>{ ... t=(t,n,r)=>{...} ... })()] IIFE.
        def check_trial_bindings_in_scope(js_code: str, imported_names: set[str]):
            # Tokenize string-safely and track lexical block scopes for `trial[A-Z]\w*`
            # identifiers (excluding property accesses `.trialX` and object keys `trialX:`).
            scopes = [set(imported_names)]
            i = 0
            n = len(js_code)
            in_str = None
            esc = False
            ident_re = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")
            # Walk tokens while tracking brace depth and bindings declared in each block.
            while i < n:
                ch = js_code[i]
                if in_str:
                    if esc:
                        esc = False
                    elif ch == "\\":
                        esc = True
                    elif ch == in_str:
                        in_str = None
                    i += 1
                    continue
                if ch in ("'", '"', "`"):
                    in_str = ch
                    i += 1
                    continue
                if ch == "{":
                    scopes.append(set())
                    i += 1
                    continue
                if ch == "}":
                    if len(scopes) > 1:
                        scopes.pop()
                    i += 1
                    continue
                if ch.isalpha() or ch in ("_", "$"):
                    m = ident_re.match(js_code, i)
                    tok = m.group(0)
                    start, end = m.start(), m.end()
                    i = end
                    if not tok.startswith("trial") or len(tok) <= 5 or not tok[5].isupper():
                        continue
                    # Look behind (skipping whitespace) for `.` (property access)
                    j = start - 1
                    while j >= 0 and js_code[j].isspace():
                        j -= 1
                    prev_ch = js_code[j] if j >= 0 else ""
                    if prev_ch == ".":
                        continue
                    # Look ahead (skipping whitespace) for `:` (object literal key or destructuring key)
                    k = end
                    while k < n and js_code[k].isspace():
                        k += 1
                    next_ch = js_code[k] if k < n else ""
                    next2 = js_code[k:k+2]
                    # Object property key (`trialFoo: val`) unless preceded by destructuring?
                    # In `snoozeNow:er,trialActiveKey,trialPendingRequests:trialPending`,
                    # `trialActiveKey` is followed by `,` (shorthand destructuring binding),
                    # and `trialPendingRequests:` is a key (followed by `:trialPending`).
                    if next_ch == ":" and prev_ch in ("{", ","):
                        continue
                    # Declaration sites:
                    # 1) `trialX=` (var/let/const declarator or default param, not `==` or `===`)
                    # 2) `prop:trialX` (destructuring alias)
                    # 3) `{...,trialX,...}=` (shorthand destructuring in `let {...,trialX,...}=`)
                    # 4) `function trialX(`
                    def is_inside_destructuring_object(pos: int) -> bool:
                        depth = 1
                        p = pos
                        while p < n and depth > 0:
                            if js_code[p] == "{":
                                depth += 1
                            elif js_code[p] == "}":
                                depth -= 1
                            p += 1
                        while p < n and js_code[p].isspace():
                            p += 1
                        return p < n and js_code[p] == "=" and js_code[p:p+2] != "=="

                    is_decl = False
                    in_destruct = False
                    if next_ch == "=" and next2 != "==" and next2 != "=>":
                        is_decl = True
                    elif prev_ch == ":" and next_ch in (",", "}", "=") and is_inside_destructuring_object(k):
                        is_decl = True
                        in_destruct = True
                    elif prev_ch in (",", "{") and next_ch in (",", "}") and is_inside_destructuring_object(k):
                        is_decl = True
                        in_destruct = True
                    if is_decl:
                        # For `let {a:trialX,trialY}=...`, the `{` pushed a temporary scope; register in parent scope.
                        if in_destruct and len(scopes) >= 2:
                            scopes[-2].add(tok)
                        else:
                            scopes[-1].add(tok)
                        continue
                    # Otherwise it's a reference: must be declared in some active enclosing scope!
                    if not any(tok in sc for sc in scopes):
                        snippet = js_code[max(0, start - 60):min(n, end + 60)]
                        raise AssertionError(
                            f"Undeclared/out-of-scope injected identifier {tok!r} at offset {start}: ...{snippet}..."
                        )
                    continue
                i += 1

        # Negative test: prove the checker catches the exact mo-u9mgmm bug!
        broken_fde = (
            "function fde(e){"
            "let {snoozeNow:er,trialRenderedThreadKeys}=Wn;"
            "return Bue({routeThreadKey:trialActiveKey,children:[(()=>{let e=1,trialActiveKey=2;return isActive(trialActiveKey);})()]});"
            "}"
        )
        with self.assertRaises(AssertionError) as ctx:
            check_trial_bindings_in_scope(broken_fde, set())
        self.assertIn("trialActiveKey", str(ctx.exception))

        # Positive test: fixed fde passes!
        fixed_fde = (
            "function fde(e){"
            "let {snoozeNow:er,trialRenderedThreadKeys,trialActiveKey}=Wn;"
            "return Bue({routeThreadKey:trialActiveKey,children:[(()=>{let e=1,trialBaseRow=2;return isActive(trialActiveKey);})()]});"
            "}"
        )
        check_trial_bindings_in_scope(fixed_fde, set())

        # If the cached upstream 0.1.17 client exists locally, build it and run the
        # scope checker directly on the real patched `fde` function!
        upstream_0117 = Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/upstream-0.1.17/client")
        if upstream_0117.is_dir():
            with tempfile.TemporaryDirectory() as tmp:
                res = subprocess.run(
                    [sys.executable, str(SRC / "build-assets.py"), str(upstream_0117), tmp],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(res.returncode, 0, res.stderr)
                main_js = next((Path(tmp) / "client" / "assets").glob("main-*.js")).read_text()
                fde_start = main_js.index("function fde(")
                # Extract fde body
                brace_i = main_js.index("{", fde_start)
                depth = 0
                in_s = None
                es = False
                for idx in range(brace_i, len(main_js)):
                    c = main_js[idx]
                    if in_s:
                        if es:
                            es = False
                        elif c == "\\":
                            es = True
                        elif c == in_s:
                            in_s = None
                    else:
                        if c in ("'", '"', "`"):
                            in_s = c
                        elif c == "{":
                            depth += 1
                        elif c == "}":
                            depth -= 1
                            if depth == 0:
                                fde_body = main_js[fde_start:idx + 1]
                                break
                imported = {
                    "trialPendingThreadKeys",
                    "trialVisibleChildKeys",
                    "trialPartitionSidebar",
                    "trialUsePendingRequests",
                    "trialUseThreadShells",
                    "trialUseProjects",
                }
                check_trial_bindings_in_scope(fde_body, imported)

    def test_native_right_panel_patchers_cover_store_tabs_and_reopen_closed_tab(self):
        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits_native_right_panel")

        # 1. patch_main adds custom-panel reopen branch in b_e before default.
        sample_main = (
            '[...e.canPopout?[{id:`popout`,label:e.isPoppedOut?t(x(`Return to main window`)):t(x(`Pop out into window`))}]:[],'
            'function oF(e){return![`find`,]}'
            'x=await a(()=>o.contextMenu.show(_F({canOperate:!0})));'
            'if(x._tag!==`Failure`&&x.value!==null&&(!oF(x.value)||VX([u],cF(x.value),i))){}'
            'switch(i.kind){case`workflow-run`:return!1;default:n.open(r,i.kind)}'
            'function wie(){let e=document.activeElement?.closest(`[data-slot="sidebar"][data-collapsible-mode="offcanvas"]`),t=e?.closest(`[data-slot="sidebar-wrapper"]`);e&&t&&Array.from(t.querySelectorAll(`[data-sidebar="trigger"]`)).find(t=>!e.contains(t))?.focus({preventScroll:!0})}'
        )
        patched_main = chat_splits.patch_main(sample_main)
        self.assertIn(
            'case`workflow-run`:return!1;case`custom-panel`:n.openCustomPanel(r,{id:i.panelId,title:i.title});break;default:n.open(r,i.kind)',
            patched_main,
        )
        self.assertIn('findSplitFocusPane(document)', patched_main)

        # 2. patch_right_panel_store registers custom-panel kind, persistence, openCustomPanel, voice routing, and split focus scoping.
        sample_store = (
            'const Lg=[`diff`,`files`,`file`,`preview`,`device`,`terminal`,`pull-request`,`pull-requests`,`subagents`,`issue`,`thread`,`linked-thread`,`workflow-run`];'
            'function S_(e){if(e.kind!==`terminal`)return[e];return[]}'
            'const st={openThread:(t,n)=>e(e=>m_(t).threadId===n?e:h_(e,W(t),e=>s_(e,Rg(n)))),};'
            'class C{'
            'async start(){let e=this.dependencies.readDraft(),r=new AbortController;'
            'if(this.transcriptionAbortController=r,this.recordingHandler=this.dependencies.getRecordingHandler?.()??null,this.retryRecording)return}'
            'async finish(s,a,n,o,i){if(this.recordingHandler&&i&&this.transcriptionAbortController){return}'
            'let u=s.trim()?this.dependencies.waitForDraft?.(a):void 0;if(u&&(await u,!this.isCurrent(n)))return;this.setState(vI)}'
            'make(){return{'
            'getRecordingHandler:()=>{let e=this.target,t=e?.attachRecording;return!e||!t?null:async(n,r)=>{await t(n,r)}},'
            'onLevel:e=>{this.levelHistory.copyWithin(0,1),this.levelHistory[511]=e;for(let e of this.levelListeners)e();this.publishActivity({...this.activity,level:e,levels:this.activity.levels+1})},'
            'onText:e=>{this.disposed||this.publishActivity({...this.activity,preview:e})},'
            'onStateChange:e=>{if(e.phase!==`recording`&&e.phase!==`transcribing`&&this.publishActivity(TR),e.phase===`error`)this.pendingSubmission=null;else if(e.phase===`idle`&&this.pendingSubmission!==null){let e=this.pendingSubmission;this.pendingSubmission=null,e.text!==void 0&&e.submit(e.text)}}'
            '}}}'
            'function IB(e){let u=(t,n=!0,r,i=!1)=>{let a=Array.from(e.querySelectorAll(TB)).filter(jB),o=a[0];return o},'
            'f=t=>{let n=t.target,s=n.closest(`[data-side-chat-pane]`),c=e=>e.closest(`[data-side-chat-pane]`)===s,d=0;'
            'o&&(_?l(_,!0,!0,!0):u(o,!0,void 0,!0))||(r&&jB(r)&&r.focus({preventScroll:!0}),e.activeElement!==r&&u(`content`))},'
            'b=()=>{p&&u(p.area,p.restore,p.selector)&&y()};}'
            'function VB(){let n=`env:t2`;WB({area:`panel`},(e?Pi(e):void 0)?.document)}'
        )
        patched_store = chat_splits.patch_right_panel_store(sample_store)
        self.assertIn('`custom-panel`', patched_store)
        self.assertIn('openCustomPanel:(t,n)=>', patched_store)
        self.assertIn('if(e.kind===`custom-panel`){', patched_store)
        self.assertIn('iconUrl', patched_store)
        self.assertIn(
            'import {beginActiveVoiceSession,endActiveVoiceSession,hasActiveVoiceSessionTarget,notifyActiveVoiceSessionState,routeActiveVoiceTranscript,updateActiveVoiceActivity} from "./voice-dock.mjs";',
            patched_store,
        )
        self.assertIn(
            'beginActiveVoiceSession(e.ownerKey)?(this.recordingHandler=null,this.retryRecording&&(this.retryRecording=null,this.deleteOwnedRecordings())):this.recordingHandler=this.dependencies.getRecordingHandler?.()??null',
            patched_store,
        )
        self.assertIn('!hasActiveVoiceSessionTarget(this.capturedDraft?.ownerKey)', patched_store)
        self.assertIn('hasActiveVoiceSessionTarget(e.ownerKey)?null:async(n,r)=>{', patched_store)
        self.assertIn(
            'if(s.trim()&&routeActiveVoiceTranscript(s,{chatKey:o.ownerKey,final:!0})){endActiveVoiceSession(o.ownerKey,{phase:`idle`,reason:`completed`});this.setState(vI);return}',
            patched_store,
        )
        self.assertIn('routeActiveVoiceTranscript(e,{chatKey:this.target?.ownerKey??null,final:!1})', patched_store)
        self.assertIn('notifyActiveVoiceSessionState(this.target?.ownerKey??null,{phase:`listening`})', patched_store)
        self.assertIn('endActiveVoiceSession(this.target?.ownerKey??null,{phase:`idle`,reason:e.errorCode===`no-speech`?`no-speech`:`error`', patched_store)

        # 3. patch_right_panel_tabs uses unique menuKey, guards Browser profile menu, and omits empty aria-keyshortcuts.
        sample_tabs = (
            'var X=e(f(),1),Y=2;'
            'function yt(e,t){let{ownerDocument:n}=e;let r=n.querySelector(`[data-right-panel-toggle]`);return r?.focus(),r!==null&&n.activeElement===r}'
            'function Wt(e,n){return e.find(e=>e.available&&e.shortcut.toLowerCase()===n)??null}'
            'function qt(e){t[0]===e.shortcut?o=t[1]:(o=(0,X.jsx)(c,{children:e.shortcut}),t[0]=e.shortcut,t[1]=o);'
            's=(0,X.jsxs)(M,{disabled:a,"aria-keyshortcuts":e.shortcut,children:[e.children,o]});}'
            'function Jt(e){let u=[...e.onAddSideChat?[{label:t(`Side chat`),description:t(`Ask a side question while this thread keeps working.`),icon:de,shortcut:`S`,available:e.sideChatAvailable&&!e.sideChatDisabledReason,disabledReason:e.sideChatDisabledReason??o($.sideChat),onClick:e.onAddSideChat}]:[]];'
            'let k=u.map(t=>t.available?(0,X.jsxs)(`div`,{children:[(0,X.jsxs)(`button`,{children:[(0,X.jsx)(`span`,{className:i(`min-w-0 flex-1 truncate`,t.label===`Browser`&&e.browserProfiles.length>1&&`pr-7`)}),(0,X.jsx)(nt,{children:t.shortcut})]}),t.label===`Browser`?(x):null]},t.label):(0,X.jsx)(Kt,{trigger:(0,X.jsxs)(`div`,{children:[(0,X.jsx)(nt,{children:t.shortcut})]})},t.label)),A;}'
            'function lbl(e){switch(e.kind){case`subagents`:return i(t(`Subagents`));}}'
            'function ico(e){switch(e.kind){case`diff`:{let e;return t[3]===Symbol.for(`react.memo_cache_sentinel`)?(e=(0,X.jsx)(Je,{className:`size-3 shrink-0`}),t[3]=e):e=t[3],e}}}'
            'function bn(e){let n=(0,Z.c)(179),'
            'he=[...l.onAddSideChat?[{label:t(`Side chat`),icon:de,shortcut:`S`,available:l.sideChatAvailable===!0&&!l.sideChatDisabledReason,disabledReason:l.sideChatDisabledReason??m(It.sideChat),onClick:l.onAddSideChat}]:[]];'
            'he.map(e=>{let t=e.icon;return e.label===`Browser`&&e.available?(0,X.jsxs)(C,{},e.label):(0,X.jsxs)(qt,{children:[(0,X.jsx)(t,{}),m(e.label)]},e.label)});'
            'n[159]!==l.subagentsAvailable||n[160]!==l.terminalAvailable?(Zt=l.activeSurfaceId===null?(0,X.jsx)(Jt,{a:1}):null,'
            'n[159]=l.subagentsAvailable,n[160]=l.terminalAvailable,n[161]=Zt):Zt=n[161];}'
        )
        patched_tabs = chat_splits.patch_right_panel_tabs(sample_tabs)
        self.assertIn('"aria-keyshortcuts":e.shortcut||void 0', patched_tabs)
        self.assertIn('menuKey:`custom-panel:${p.id}`,isCustomPanel:!0', patched_tabs)
        self.assertIn('!t.isCustomPanel&&t.label===`Browser`', patched_tabs)
        self.assertIn('!e.isCustomPanel&&e.label===`Browser`&&e.available?', patched_tabs)
        self.assertIn('t.menuKey??t.label', patched_tabs)
        self.assertIn('e.menuKey??e.label', patched_tabs)
        self.assertIn('function bn(e){let n=(0,Z.c)(181),', patched_tabs)
        self.assertIn('findSplitScopedSelector(n,`[data-right-panel-toggle]`,e)', patched_tabs)

    def test_patch_collapsed_links_registers_module_and_transforms_summary_span(self):
        ns = runpy.run_path(str(SRC / "patch-collapsed-links.py"))
        modules = []
        bundles = []

        def fake_patch(name, replacements, *, prefix=""):
            bundles.append((name, replacements, prefix))

        def fake_add_module(source, target):
            modules.append((source, target))
            self.assertTrue((SRC / source).is_file(), f"Missing module {source}")

        ns["patch_collapsed_links"](fake_patch, fake_add_module)
        self.assertEqual(
            modules,
            [("collapsed-snippet-links.mjs", "trial-collapsed-snippet-links.mjs")],
        )
        self.assertEqual(len(bundles), 1)
        bundle_name, replacements, prefix = bundles[0]
        self.assertEqual(bundle_name, "ReadOnlyThreadTimeline")
        self.assertIn("renderCollapsedHeaderRow", prefix)
        self.assertIn("renderCollapsedSummaryChildren", prefix)
        self.assertIn("./trial-collapsed-snippet-links.mjs", prefix)
        self.assertEqual(len(replacements), 1)

        transform = ns["transform_collapsed_summary_links"]
        sample_cy = (
            'function cy(e){let t=(0,Q.c)(22),n=e.icon,r=e.expanded,i=e.onToggle,a;'
            't[0]===n?a=t[1]:(a=(0,Z.jsx)(n,{className:`size-4 shrink-0 stroke-2 text-muted-foreground`}),t[0]=n,t[1]=a);'
            'let o=e.fitLabel!==!0&&`max-w-1/2 truncate`,s;'
            't[2]===o?s=t[3]:(s=w(`shrink-0 text-muted-foreground`,o),t[2]=o,t[3]=s);'
            'let c;t[4]!==e.label||t[5]!==s?(c=(0,Z.jsx)(`span`,{className:s,children:e.label}),t[4]=e.label,t[5]=s,t[6]=c):c=t[6];'
            'let l;t[7]===e.summary?l=t[8]:(l=e.summary.normalize(`NFC`),t[7]=e.summary,t[8]=l);'
            'let u;t[9]===l?u=t[10]:(u=(0,Z.jsx)(`span`,{className:`min-w-0 flex-1 truncate`,children:l}),t[9]=l,t[10]=u);'
            'let d=e.expanded&&`rotate-180`,f;'
            't[11]===d?f=t[12]:(f=w(`size-3.5 shrink-0 text-muted-foreground transition-transform`,d),t[11]=d,t[12]=f);'
            'let p;t[13]===f?p=t[14]:(p=(0,Z.jsx)(Pe,{className:f}),t[13]=f,t[14]=p);'
            'let m;return t[15]!==e.expanded||t[16]!==e.onToggle||t[17]!==p||t[18]!==a||t[19]!==c||t[20]!==u?'
            '(m=(0,Z.jsxs)(`button`,{type:`button`,"aria-expanded":r,"data-scroll-anchor-ignore":!0,onClick:i,'
            'className:`flex w-full min-w-0 items-center gap-1.5 rounded-2xl px-3 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring`,'
            'children:[a,c,u,p]}),t[15]=e.expanded,t[16]=e.onToggle,t[17]=p,t[18]=a,t[19]=c,t[20]=u,t[21]=m):m=t[21],m}'
        )
        patched = transform(sample_cy)
        self.assertIn(
            'className:`min-w-0 flex-1 truncate`,children:renderCollapsedSummaryChildren(Z,l)}',
            patched,
        )
        self.assertIn(
            'renderCollapsedHeaderRow(Z,{expanded:r,onToggle:i,label:e.label,icon:a,labelNode:c,summaryNode:u,chevron:p,'
            'className:`flex w-full min-w-0 items-center gap-1.5 rounded-2xl px-3 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring`})',
            patched,
        )
        self.assertNotIn('(0,Z.jsxs)(`button`,', patched)
        self.assertNotIn('children:l}', patched)

        # Also works with different minifier variable names and quote styles
        alt_cy = (
            'function Header(p){let c=(0,R.c)(22),ic=p.icon,ex=p.expanded,tg=p.onToggle,a;'
            'let s;c[3]===p.summary?s=c[4]:(s=p.summary.normalize("NFC"),c[3]=p.summary,c[4]=s);'
            'let sp;c[5]===s?sp=c[6]:(sp=(0,J.jsx)("span",{className:"min-w-0 flex-1 truncate",children:s}),c[5]=s,c[6]=sp);'
            'let ch=(0,J.jsx)(Chev,{className:"size-3.5"});'
            'return (0,J.jsxs)("button",{type:"button","aria-expanded":ex,"data-scroll-anchor-ignore":!0,onClick:tg,'
            'className:"flex w-full min-w-0 items-center gap-1.5",children:[ic,lb,sp,ch]})}'
        )
        patched_alt = transform(alt_cy)
        self.assertIn('children:renderCollapsedSummaryChildren(J,s)}', patched_alt)
        self.assertIn(
            'renderCollapsedHeaderRow(J,{expanded:ex,onToggle:tg,label:p.label,icon:ic,labelNode:lb,summaryNode:sp,chevron:ch,'
            'className:"flex w-full min-w-0 items-center gap-1.5"})',
            patched_alt,
        )

        # Execute the patched cy function in Node and verify NO <a> has a <button> ancestor
        harness = f"""
import assert from "node:assert/strict";
import {{ renderCollapsedHeaderRow, renderCollapsedSummaryChildren }} from {json.dumps(str(SRC / "collapsed-snippet-links.mjs"))};

const Q = {{ c: (n) => new Array(n) }};
const Z = {{
  jsx: (type, props, key) => ({{ type, props, key }}),
  jsxs: (type, props, key) => ({{ type, props, key }}),
}};
const w = (...parts) => parts.filter(Boolean).join(" ");
const Pe = "ChevronIcon";

{patched}

let toggles = 0;
const tree = cy({{
  icon: "MsgIcon",
  label: "Worker",
  fitLabel: true,
  summary: "Merged [PR #68](https://github.com/ThomasMcFarlane/t3-infinity/pull/68) from [Child](t3-thread://v2/hq1/t-1)",
  expanded: false,
  onToggle: () => {{ toggles += 1; }},
}});

assert.equal(tree.type, "div");
const anchors = [];
const buttons = [];
function walk(node, ancestors) {{
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {{
    for (const child of node) walk(child, ancestors);
    return;
  }}
  if (node.type === "a") {{
    assert.equal(ancestors.includes("button"), false, "<a> must never be nested inside <button>");
    anchors.push(node);
  }}
  if (node.type === "button") {{
    buttons.push(node);
  }}
  if (node.props && node.props.children !== undefined) {{
    walk(node.props.children, [...ancestors, node.type]);
  }}
}}
walk(tree, []);
assert.equal(anchors.length, 2);
assert.equal(buttons.length, 1);
assert.equal(buttons[0].props["aria-expanded"], false);
assert.equal(buttons[0].props["aria-label"], "Expand Worker");

// Clicking toggle button triggers onToggle once and stops propagation
let btnStopped = false;
buttons[0].props.onClick({{ stopPropagation() {{ btnStopped = true; }} }});
assert.equal(btnStopped, true);
assert.equal(toggles, 1);

// Clicking row non-link space triggers onToggle
tree.props.onClick({{ target: {{ closest: () => null }} }});
assert.equal(toggles, 2);

// Clicking row with target inside <a> does NOT trigger onToggle
tree.props.onClick({{ target: {{ closest: (sel) => sel.includes("a") ? {{}} : null }} }});
assert.equal(toggles, 2);
"""
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", harness],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, f"Patched cy execution failed:\n{proc.stderr}")

        with self.assertRaises(ValueError):
            transform("function cy(e){return null}")
        with self.assertRaises(ValueError):
            transform(sample_cy + sample_cy)

        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn('"collapsed-links"', build_assets)

    def test_mo_o57gki_multi_select_patchers_and_css(self):
        patch_pending_src = (SRC / "patch-pending.py").read_text()
        self.assertIn("isMultiSelectMode", patch_pending_src)
        self.assertIn("toggleThreadSelected", patch_pending_src)
        self.assertIn("executeBulkContextMenuAction", patch_pending_src)
        self.assertIn("pruneSelectedThreadKeys", patch_pending_src)
        self.assertIn('!e.startsWith(`trial:`)&&', patch_pending_src)
        self.assertIn("VX(ths,isTriage,i)", patch_pending_src)
        self.assertIn("await ts(ths,until)", patch_pending_src)
        self.assertIn("coSettlingKeys:coKeys", patch_pending_src)
        self.assertIn("!be(th.runtime)", patch_pending_src)
        self.assertIn("res._tag===`Failure`", patch_pending_src)
        self.assertIn("q.add(C_(", patch_pending_src)

        build_assets_src = (SRC / "build-assets.py").read_text()
        self.assertIn("trialSections.multiSelectMode", build_assets_src)
        self.assertIn("trialSections.selectedThreadKeys", build_assets_src)
        self.assertIn('inTrialShelf!=="inbox"&&isMultiSelectMode()', build_assets_src)
        self.assertIn("pruneSelectedThreadKeys(trialRenderedThreadKeys)", build_assets_src)

        css_src = (SRC / "chat-splits.css").read_text()
        for selector in [
            ".t3-multi-select-toolbar",
            ".t3-multi-select-count",
            ".t3-multi-select-clear-btn",
            ".t3-thread-select-checkbox",
            ".t3-thread-selected",
            ".t3-multi-drag-badge",
            "--t3-multiselect-offset",
        ]:
            self.assertIn(selector, css_src)
        self.assertIn("overflow-x: clip;", css_src)

    def test_patch_chat_wires_direct_send_handler(self):
        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits_direct_send")
        sample_chat = (
            'import{Mb as Ug}from"./PierreEntryIcon-D4B9lXOK.js";'
            'import{aD as Sa}from"./ownerWindow-ByoOs3xe.js";'
            '{target:n,background:r}=e;'
            'function fC(e){let t=(0,Q.c)(82);'
            't[32]!==n.kind||t[33]!==n.threadRef?(!i&&!s&&a({to:`/`,replace:!0}),t[33]=n.threadRef,t[34]=K):0;'
            'let q;t[72]!==i||t[73]!==ne?0:0;}'
            'function HR(e){let t=(0,Q.c)(901);'
            'reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d}=e;'
            'threadId:n.threadRef.threadId,routeKind:`server`},e),t[68];'
            'B5(ia,Hn,!_,Or.terminalOpen;'
            'vf=()=>_||y?void 0:Ep(mf);'
            'e=null,t.querySelector(`[data-mcp-app-fullscreen]`)!==null;'
            'z5(_?null:Ji,we);function z5(e,t){'
            'if(r.current=0,Y0(i)||O3(e.target)||Sy(i.document)!==null||M0(i.document)||t.current?.isModelPickerOpen())return;}'
            'xT({enabled:!0});'
            'if(Wc(t.target)&&t.target.closest(`[data-keybinding-capture]`))return;'
            'if(t.key!==`Escape`||!n&&!e.enabled)return;'
            't[779]!==Tu||t[780]!==jv||t[781]!==Mv||t[782]!==qv?'
            '(Xv=(0,$.jsxs)(`div`,{ref:Tu,className:`relative z-10`,style:jv,children:[Mv,qv,Yv]}),'
            't[779]=Tu,t[780]=jv,t[781]=Mv,t[782]=qv,t[783]=Xv):Xv=t[783];'
            'let f0=d0;if(!qr){return null}'
            'let p0=ia?(0,$.jsx)(Tw,{surface:$a,x:1}):null;'
            'onAddSideChat:u_?x_:void 0,'
            'case`subagents`:{let e;t[96]===r?e=t[97]:(e=xo(r),t[96]=r,t[97]=e);}'
            'var vM=(0,Z.memo)(function(e){let t=(0,Q.c)(1445),n=mu();'
            'let Su=xu,Cu=Gl.state.phase===`idle`?Gl.download??null:null,wu=Gl.available||Cu||Gl.busyElsewhere,Tu;'
            't[514]!==Ll||t[515]!==fu||t[516]!==wu||t[517]!==Cu||t[518]!==Gl?'
            '(Tu=wu||Gl.state.phase===`error`?(0,$.jsxs)($.Fragment,{children:['
            '(0,$.jsx)(fx,{state:Gl.state,download:Cu,disabled:Ll||!Gl.available&&Gl.state.errorAction!==`settings`,'
            'onStart:()=>void Gl.start(),onCancel:()=>Gl.cancel(),onCancelDownload:()=>void Gl.setup.cancelDownload(),'
            'onSkipPostProcessing:()=>Gl.skipPostProcessing()}),null]}):null,'
            't[514]=Ll,t[515]=fu,t[516]=wu,t[517]=Cu,t[518]=Gl,t[519]=Tu):Tu=t[519];'
            'let Xm;t[1142]!==cu||t[1143]!==Su||t[1144]!==_u?(Xm=Su===null||cu?null:_u?(0,CE.createPortal)(Su,_u):(0,$.jsx)(`div`,{className:`relative`,children:Su}),t[1142]=cu,t[1143]=Su,t[1144]=_u,t[1145]=Xm):Xm=t[1145];'
            'return Xm});'
            't[101]=we):we=t[101],we});function nP(e){}'
        )
        patched = chat_splits.patch_chat(sample_chat)
        self.assertIn('import {setHostDirectSendHandler,registerHostDraftChatKey} from "./t3-composer-bridge.mjs";', patched)
        self.assertIn('import {getVoiceDockStore,isVoiceDockPhase} from "./voice-dock.mjs";', patched)
        self.assertIn('setHostDirectSendHandler(async({environmentId:envId,threadId:tid,text,commandId:cid,messageId:mid})=>{', patched)
        self.assertIn('registerHostDraftChatKey(O)', patched)
        self.assertIn('fallbackToDom:!0', patched)
        self.assertIn('dispatchMode:`queue`', patched)
        self.assertIn('RpcClientError', patched)
        self.assertIn('EnvironmentRpcUnavailableError', patched)
        self.assertIn('ambiguous:!0', patched)
        # Voice docking in vM
        self.assertIn('var vM=(0,Z.memo)(function(e){let t=(0,Q.c)(1447),', patched)
        self.assertIn('trialVoiceOwnerKey=Gt??vt,', patched)
        self.assertIn('trialVoiceStore.setVoiceDockActive(trialVoiceChatKey,trialVoiceDockActive)', patched)
        self.assertIn('trialVoiceStore.registerVoiceController(trialVoiceChatKey,{ownerKey:trialVoiceOwnerKey,', patched)
        self.assertIn('"data-t3-voice-status-docked":`true`', patched)
        self.assertIn('trialVoiceActiveDockHost?(0,CE.createPortal)(Su,trialVoiceActiveDockHost):_u?', patched)
        # Live atom metadata & project favicons wired to ComposerWidgetSlot
        self.assertIn('db as trialSlotProjects', patched)
        self.assertIn('Mb as trialSlotThreads', patched)
        self.assertIn('qa as trialSlotFaviconCache', patched)
        self.assertIn('Zr as trialSlotFaviconAtom', patched)
        self.assertIn('projectsAtom:trialSlotProjects.projectsAtom,threadShellsAtom:trialSlotThreads.threadShellsAtom,useAtomValue:hu,', patched)

    def test_mo_g3mzez_chat_view_slot_props_not_shadowed_by_local_ug(self):
        """Regression guard: ChatView (HR) declares a local `Ug` skills array that
        shadows `import{Mb as Ug}` in upstream 0.1.17. Every imported identifier
        passed to ComposerWidgetSlot must resolve to an unshadowed binding."""
        import re

        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits_shadow")
        sample_chat = (
            'import{Mb as Ug,db as Xx}from"./PierreEntryIcon-D4B9lXOK.js";'
            'import{Sa}from"./ownerWindow-abc123.js";'
            'function fC(e){let t=(0,Q.c)(82),{target:n,background:r}=e;'
            't[32]!==n.kind||t[33]!==n.threadRef?(!i&&!s&&a({to:`/`,replace:!0}),t[33]=n.threadRef,t[34]=K):K=t[34];'
            'let q;t[72]!==i||t[73]!==ne?q=1:q=2;return q}'
            'function HR(e){let t=(0,Q.c)(901),'
            '{reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d}=e;'
            'let Ug=sc?Po(sc,ys,Vg):kR;'
            'threadId:n.threadRef.threadId,routeKind:`server`},e),t[68];'
            'B5(ia,Hn,!_,Or.terminalOpen);'
            'vf=()=>_||y?void 0:Ep(mf);'
            'e=null,t.querySelector(`[data-mcp-app-fullscreen]`)!==null;'
            'z5(_?null:Ji,we);function z5(e,t){'
            'if(r.current=0,Y0(i)||O3(e.target)||Sy(i.document)!==null||M0(i.document)||t.current?.isModelPickerOpen())return;}'
            'xT({enabled:1});'
            'if(Wc(t.target)&&t.target.closest(`[data-keybinding-capture]`))return;'
            'if(t.key!==`Escape`||!n&&!e.enabled)return;'
            't[779]!==Tu||t[780]!==jv||t[781]!==Mv||t[782]!==qv?'
            '(Xv=(0,$.jsxs)(`div`,{ref:Tu,className:`relative z-10`,style:jv,children:[Mv,qv,Yv]}),'
            't[779]=Tu,t[780]=jv,t[781]=Mv,t[782]=qv,t[783]=Xv):Xv=t[783];'
            'let f0=d0;if(!qr){return null}'
            'let p0=ia?(0,$.jsx)(Tw,{surface:$a,x:1}):null;'
            'onAddSideChat:u_?x_:void 0,'
            'case`subagents`:{let e;t[96]===r?e=t[97]:(e=xo(r),t[96]=r,t[97]=e);}'
            'var vM=(0,Z.memo)(function(e){let t=(0,Q.c)(1445),n=mu();'
            'let Su=xu,Cu=Gl.state.phase===`idle`?Gl.download??null:null,wu=Gl.available||Cu||Gl.busyElsewhere,Tu;'
            't[514]!==Ll||t[515]!==fu||t[516]!==wu||t[517]!==Cu||t[518]!==Gl?'
            '(Tu=wu||Gl.state.phase===`error`?(0,$.jsxs)($.Fragment,{children:['
            '(0,$.jsx)(fx,{state:Gl.state,download:Cu,disabled:Ll||!Gl.available&&Gl.state.errorAction!==`settings`,'
            'onStart:()=>void Gl.start(),onCancel:()=>Gl.cancel(),onCancelDownload:()=>void Gl.setup.cancelDownload(),'
            'onSkipPostProcessing:()=>Gl.skipPostProcessing()}),null]}):null,'
            't[514]=Ll,t[515]=fu,t[516]=wu,t[517]=Cu,t[518]=Gl,t[519]=Tu):Tu=t[519];'
            'let Xm;t[1142]!==cu||t[1143]!==Su||t[1144]!==_u?(Xm=Su===null||cu?null:_u?(0,CE.createPortal)(Su,_u):(0,$.jsx)(`div`,{className:`relative`,children:Su}),t[1142]=cu,t[1143]=Su,t[1144]=_u,t[1145]=Xm):Xm=t[1145];'
            'return Xm});'
            't[101]=we):we=t[101],we});function nP(e){}'
        )
        patched = chat_splits.patch_chat(sample_chat)
        hr_body = patched[patched.index("function HR(e){"):]
        slot_call = re.search(r"\(0,\$\.jsx\)\(ComposerWidgetSlot,\{([^}]+)\}\)", hr_body)
        self.assertIsNotNone(slot_call)
        props_text = slot_call.group(1)
        local_decls = set(
            re.findall(r"(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*=", hr_body[: slot_call.start()])
        )
        for stmt in re.findall(r"(?:let|const|var)\s+([^;]+);", hr_body[: slot_call.start()]):
            local_decls.update(re.findall(r"(?:^|,)\s*([A-Za-z_$][\w$]*)\s*=", stmt))
        self.assertIn("Ug", local_decls)

        for prop_name in (
            "projectsAtom",
            "threadShellsAtom",
            "useAtomValue",
            "faviconCache",
            "faviconAtomFamily",
            "atomRegistry",
        ):
            m = re.search(rf"\b{prop_name}:([A-Za-z_$][\w$]*)", props_text)
            self.assertIsNotNone(m, f"Missing prop {prop_name} in ComposerWidgetSlot call")
            root_ident = m.group(1)
            self.assertNotIn(
                root_ident,
                local_decls,
                f"Prop {prop_name} references locally shadowed identifier {root_ident!r}",
            )

    def test_mo_xaky5p_voice_dock_css_and_strict_anchors(self):
        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits_voice_dock")
        css = (SRC / "composer-widget-slot.css").read_text()
        for selector in [
            '.t3-composer-widget-slot[data-voice-dock-active="true"]',
            '.t3-composer-widget-slot[data-voice-dock-active="true"][data-has-widgets="false"]',
            ".t3-composer-pill-widgets",
            '.t3-composer-pill-widgets[data-has-widgets="false"]',
            ".t3-composer-voice-dock",
            '.t3-composer-voice-dock[data-voice-dock-active="false"]',
            '[data-chat-composer-dictation-pill="true"]',
            '[data-t3-voice-status-docked="true"]',
            "flex: 1 1 220px;",
            "flex-wrap: wrap;",
            "flex-direction: column;",
            "min-width: 0;",
            "overflow-x: clip;",
        ]:
            self.assertIn(selector, css)

        # Missing voice routing anchors in PierreEntryIcon must fail loudly
        incomplete_store = (
            'const Lg=[`diff`,`files`,`file`,`preview`,`device`,`terminal`,`pull-request`,`pull-requests`,`subagents`,`issue`,`thread`,`linked-thread`,`workflow-run`];'
            'function S_(e){if(e.kind!==`terminal`)return[e];return[]}'
            'const st={openThread:(t,n)=>e(e=>m_(t).threadId===n?e:h_(e,W(t),e=>s_(e,Rg(n)))),};'
        )
        with self.assertRaises(ValueError):
            chat_splits.patch_right_panel_store(incomplete_store)

        # Verify patched PierreEntryIcon voice snippet parses with node --check and forces
        # transcription instead of raw-audio attachment when a widget target is bound.
        sample_store = (
            incomplete_store
            + 'const vI={phase:`idle`},TR={preview:``};'
            + 'class C{'
            + 'constructor(deps){this.dependencies=deps;this.recordingHandler=null;this.transcriptionAbortController=null;this.capturedDraft=null;this.states=[];this.attached=0;}'
            + 'isCurrent(){return!0}setState(s){this.states.push(s)}'
            + 'async start(){let e=this.dependencies.readDraft(),r=new AbortController;'
            + 'if(this.transcriptionAbortController=r,this.recordingHandler=this.dependencies.getRecordingHandler?.()??null,this.retryRecording)return;this.capturedDraft=e}'
            + 'async finish(s,a,n,o,i){if(this.recordingHandler&&i&&this.transcriptionAbortController){this.attached+=1;return}'
            + 'let u=s.trim()?this.dependencies.waitForDraft?.(a):void 0;if(u&&(await u,!this.isCurrent(n)))return;this.setState(vI)}'
            + 'make(){return{'
            + 'getRecordingHandler:()=>{let e=this.target,t=e?.attachRecording;return!e||!t?null:async(n,r)=>{await t(n,r)}},'
            + 'onLevel:e=>{this.levelHistory.copyWithin(0,1),this.levelHistory[511]=e;for(let e of this.levelListeners)e();this.publishActivity({...this.activity,level:e,levels:this.activity.levels+1})},'
            + 'onText:e=>{this.disposed||this.publishActivity({...this.activity,preview:e})},'
            + 'onStateChange:e=>{if(e.phase!==`recording`&&e.phase!==`transcribing`&&this.publishActivity(TR),e.phase===`error`)this.pendingSubmission=null;else if(e.phase===`idle`&&this.pendingSubmission!==null){let e=this.pendingSubmission;this.pendingSubmission=null,e.text!==void 0&&e.submit(e.text)}}'
            + '}}}'
            + 'function IB(e){let u=(t,n=!0,r,i=!1)=>{let a=Array.from(e.querySelectorAll(TB)).filter(jB),o=a[0];return o},'
            + 'f=t=>{let n=t.target,s=n.closest(`[data-side-chat-pane]`),c=e=>e.closest(`[data-side-chat-pane]`)===s,d=0;'
            + 'o&&(_?l(_,!0,!0,!0):u(o,!0,void 0,!0))||(r&&jB(r)&&r.focus({preventScroll:!0}),e.activeElement!==r&&u(`content`))},'
            + 'b=()=>{p&&u(p.area,p.restore,p.selector)&&y()};}'
            + 'function VB(){let n=`env:t2`;WB({area:`panel`},(e?Pi(e):void 0)?.document)}'
        )
        patched_store = chat_splits.patch_right_panel_store(sample_store)
        with tempfile.TemporaryDirectory() as tmp:
            mjs = Path(tmp) / "pierre-voice-check.mjs"
            mjs.write_text(patched_store)
            res = subprocess.run(["node", "--check", str(mjs)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)

            # Execute patched snippet against real voice-dock.mjs to prove raw-audio bypass is fixed.
            harness = (
                patched_store.replace('./voice-dock.mjs', str(SRC / 'voice-dock.mjs'))
                .replace('./chat-splits.mjs', str(SRC / 'chat-splits.mjs'))
                + '\nimport assert from "node:assert/strict";\n'
                + f'import {{ getVoiceDockStore }} from {json.dumps(str(SRC / "voice-dock.mjs"))};\n'
                + '''
const store = getVoiceDockStore();
store.reset();
const posted = [];
const iframeWin = { closed: false, postMessage: (payload, origin) => posted.push({ payload, origin }) };
store.setActiveVoiceTarget({ iframeWindow: iframeWin, origin: "https://momento.example.test", targetId: "q-raw", chatKey: "env:t1", surface: "composer-embed" });

let attachCalls = 0;
const ctrl = new C({
  readDraft: () => ({ ownerKey: "env:t1" }),
  getRecordingHandler: () => async () => { attachCalls += 1; },
});
await ctrl.start();
assert.equal(ctrl.recordingHandler, null, "Raw-audio recordingHandler must be skipped when widget target is bound");
await ctrl.finish("hello from raw audio mode", null, 1, { ownerKey: "env:t1" }, "file://rec.m4a");
assert.equal(attachCalls, 0);
assert.equal(ctrl.attached, 0);
assert.equal(posted.length, 2);
assert.equal(posted[0].payload.type, "t3:voice_transcript");
assert.equal(posted[0].payload.text, "hello from raw audio mode");
assert.equal(posted[1].payload.type, "t3:voice_state");
assert.equal(posted[1].payload.reason, "completed");

// Without a bound target for env:t2, raw-audio recordingHandler still runs normally.
const ctrl2 = new C({
  readDraft: () => ({ ownerKey: "env:t2" }),
  getRecordingHandler: () => async () => { attachCalls += 1; },
});
await ctrl2.start();
assert.notEqual(ctrl2.recordingHandler, null);
await ctrl2.finish("ignored", null, 1, { ownerKey: "env:t2" }, "file://rec2.m4a");
assert.equal(ctrl2.attached, 1);

// Cancel/error/no-speech emits t3:voice_state to bound target via onStateChange.
ctrl.target = { ownerKey: "env:t1" };
ctrl.publishActivity = () => {};
const hooks = ctrl.make();
store.setVoiceStatus("env:t1", { active: true, state: { phase: "recording" }, available: true });
store.beginVoiceSession("env:t1");
hooks.onText({ committed: "Hello ", tentative: "world" });
assert.equal(store.getVoiceStatus("env:t1").transcript, "Hello world");
assert.equal(posted.at(-1).payload.type, "t3:voice_transcript");
assert.equal(posted.at(-1).payload.final, false);
assert.equal(posted.at(-1).payload.text, "Hello world");
hooks.onStateChange({ phase: "error", errorCode: "no-speech", error: "No speech was detected." });
assert.equal(posted.at(-1).payload.type, "t3:voice_state");
assert.equal(posted.at(-1).payload.reason, "no-speech");
store.reset();
'''
            )
            run_mjs = Path(tmp) / "pierre-voice-run.mjs"
            run_mjs.write_text(harness)
            run_res = subprocess.run(["node", str(run_mjs)], capture_output=True, text=True)
            self.assertEqual(run_res.returncode, 0, run_res.stderr)

        # patch_speech_button enables partialText without changing readsActivity.
        sample_speech = (
            "function useSpeech(e){const readsActivity=e.readsActivity===!1;"
            "return{cleanup:e.input.cleanup!==!1,cleanupPrepared:e.cleanupPrepared,partialText:e.input.readsActivity!==!1};}"
        )
        patched_speech = chat_splits.patch_speech_button(sample_speech)
        self.assertIn("partialText:!0", patched_speech)
        self.assertIn("e.readsActivity===!1", patched_speech)
        with self.assertRaises(ValueError):
            chat_splits.patch_speech_button("function useSpeech(){return{}}")

    def test_mo_hvsm24_and_mo_9w06bw_sidebar_options_patchers_and_css(self):
        patch_pending = (SRC / "patch-pending.py").read_text()
        self.assertIn("getVisibleCustomGroupEntries", patch_pending)

        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn("getVisibleCustomGroupEntries(entries,customGroup,{", build_assets)
        self.assertIn("JSON.stringify(trialSections.hideWhenEmpty)", build_assets)
        self.assertIn("trialSections.pinnedThreads,trialSections.hideWhenEmpty", build_assets)
        self.assertIn('"data-t3-section-count":count', build_assets)
        self.assertIn("customGroup.keepPendingInGroup", build_assets)
        self.assertIn("isPending:rowIsPending", build_assets)

        css = (SRC / "chat-splits.css").read_text()
        self.assertNotIn(".t3-thread-pending-in-group", css)
        self.assertNotIn(".t3-pending-in-group-badge", css)
        self.assertIn(".t3-footer-visibility-item", css)
        self.assertIn(".t3-section-visibility-popover", css)
        self.assertNotIn(".t3-hidden-sections-row", css)
        self.assertNotIn(".t3-hidden-sections-btn", css)
        self.assertIn("isOrchestratorThread(thread)||(orchGroup&&orchGroup.children.length>0)", build_assets)

    def test_mo_d4u97z_chat_splits_wires_right_panel_opener_and_cleanup(self):
        chat_splits = (SRC / "chat_splits.py").read_text()
        self.assertIn("registerRightPanelOpener", chat_splits)
        self.assertIn(
            "const disposePanelOpener=registerRightPanelOpener(O,p=>{if(!ia)return!1;ih.getState().openCustomPanel(ia,p);return!0});",
            chat_splits,
        )
        self.assertIn("disposePanelOpener()", chat_splits)

    def test_patch_system_event_rows_registers_modules_and_transforms_ry(self):
        ns = runpy.run_path(str(SRC / "patch-system-event-rows.py"))
        modules = []
        bundles = []

        def fake_patch(name, replacements, *, prefix=""):
            bundles.append((name, replacements, prefix))

        def fake_add_module(source, target):
            modules.append((source, target))
            self.assertTrue((SRC / source).is_file(), f"Missing module {source}")

        ns["patch_system_event_rows"](fake_patch, fake_add_module)
        self.assertEqual(
            modules,
            [
                ("system-event-rows.mjs", "trial-system-event-rows.mjs"),
                ("system-event-rows.css", "system-event-rows.css"),
            ],
        )
        self.assertEqual(len(bundles), 1)
        bundle_name, replacements, prefix = bundles[0]
        self.assertEqual(bundle_name, "ReadOnlyThreadTimeline")
        self.assertIn("renderSystemEventOrUserRow", prefix)
        self.assertIn("./trial-system-event-rows.mjs", prefix)
        self.assertEqual(len(replacements), 1)

        transform = ns["transform_system_event_rows"]
        sample_ry = (
            "function ry(e){let t=(0,Q.c)(12),{row:n}=e,r=(0,$.use)($u),"
            "i=n.projectedItem?.item,a=i?.type===`user_message`?i.modelSwitch:void 0,"
            "o=Yf(r.activeThreadEnvironmentId,a),s=null,c=s,l=null,u;"
            "t[5]!==o||t[6]!==n||t[7]!==c?(u=c?(0,Z.jsxs)(Z.Fragment,{children:[c]}):"
            "_r(n.message).attribution===`automation`?(0,Z.jsx)(ay,{row:n,note:o}):(0,Z.jsx)(uy,{row:n,note:o}),"
            "t[5]=o,t[6]=n,t[7]=c,t[8]=u):u=t[8];return u}"
        )
        patched = transform(sample_ry)
        self.assertIn(
            "renderSystemEventOrUserRow({React:$,jsx:Z,row:n,note:o,parsedMessage:_r(n.message),"
            "renderAutomation:()=>(0,Z.jsx)(ay,{row:n,note:o}),"
            "renderUser:()=>(0,Z.jsx)(uy,{row:n,note:o})})",
            patched,
        )
        self.assertNotIn("_r(n.message).attribution===`automation`?", patched)

        # Also works with different minifier variable names and quote styles
        alt_ry = (
            'function UserRow(p){let h=(0,R.use)(Ctx),nt=p.note;'
            'return parseMsg(p.message).attribution==="automation"?'
            '(0,J.jsx)(Auto,{row:p,note:nt}):(0,J.jsx)(User,{row:p,note:nt})}'
        )
        patched_alt = transform(alt_ry)
        self.assertIn(
            "renderSystemEventOrUserRow({React:R,jsx:J,row:p,note:nt,parsedMessage:parseMsg(p.message),"
            "renderAutomation:()=>(0,J.jsx)(Auto,{row:p,note:nt}),"
            "renderUser:()=>(0,J.jsx)(User,{row:p,note:nt})})",
            patched_alt,
        )

        # Strict single-anchor safety: missing or duplicate anchors fail loudly
        with self.assertRaises(ValueError):
            transform("function ry(){return null}")
        with self.assertRaises(ValueError):
            transform(sample_ry + sample_ry)

        # Verify build-assets.py and chat_splits.py wire the patcher and stylesheet
        build_assets = (SRC / "build-assets.py").read_text()
        self.assertIn('"system-event-rows"', build_assets)
        chat_splits_src = (SRC / "chat_splits.py").read_text()
        self.assertIn('/assets/system-event-rows.css', chat_splits_src)

        # Verify CSS uses theme variables and prevents horizontal overflow
        css = (SRC / "system-event-rows.css").read_text()
        self.assertIn("var(--muted-foreground", css)
        self.assertIn("var(--border", css)
        self.assertIn("min-width: 0", css)
        self.assertIn("overflow-wrap: anywhere", css)

    def test_mo_en2spx_patch_routes_and_chat_draft_split_both_versions(self):
        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits_draft_panes")

        # 0.1.17 patch_routes keeps draft targets inside SplitWorkspace
        routes_0117 = (
            'import{dw as v,hw as y}from"./PierreEntryIcon-D4B9lXOK.js";'
            'var E=e(r());function D(){'
            'i=t?(0,E.jsx)(g,{target:t,background:n}):n?(0,E.jsx)(d,{className:`h-dvh`}):(0,E.jsx)(u,{})}'
        )
        patched_0117 = chat_splits.patch_routes(routes_0117)
        self.assertIn(
            'fallback:t?.kind===`server`||t?.kind===`draft`?null:t?(0,E.jsx)(g,{target:t,background:n}):',
            patched_0117,
        )

        # 0.1.19 patch_routes keeps draft targets inside SplitWorkspace
        routes_0119 = (
            'import{dw as x}from"./editorLabels-abc123.js";'
            'var E=e(r());function D(){'
            'i=t?(0,E.jsx)(g,{target:t,background:n}):n?(0,E.jsx)(d,{className:`h-dvh`}):(0,E.jsx)(m,{})}'
        )
        patched_0119 = chat_splits.patch_routes(routes_0119)
        self.assertIn(
            'fallback:t?.kind===`server`||t?.kind===`draft`?null:t?(0,E.jsx)(g,{target:t,background:n}):',
            patched_0119,
        )

        # Verify patch_chat wires handleSplitNavigate, SplitPaneContext, resolveSplitEventKey, and draft breadcrumb (both versions)
        chat_splits_src = (SRC / "chat_splits.py").read_text()
        self.assertIn('n.kind!=="draft"&&(W==="missing"||re!==null)', chat_splits_src)
        self.assertIn('n.kind!=="draft"&&(G==="missing"||oe!==null)', chat_splits_src)
        self.assertNotIn('n.kind!=="draft"&&(G==="missing"||te!==null)', chat_splits_src)
        self.assertIn('handleSplitNavigate(Z,$.jsx,re,', chat_splits_src)
        self.assertIn('handleSplitNavigate(Z,$.jsx,oe,', chat_splits_src)
        self.assertIn('getSplitPaneContext(Z)', chat_splits_src)
        self.assertIn('resolveSplitEventKey(d,splitPane,trialSplitCtx,O)', chat_splits_src)
        self.assertIn('resolveSplitEventKey(d,splitPane,trialSplitCtx,na)', chat_splits_src)
        self.assertIn('splitBreadcrumb(Z,$.jsx,we,o?n+":"+r:null)', chat_splits_src)
        self.assertIn('splitBreadcrumb(Z,$.jsx,Ve,o?n+":"+r:null)', chat_splits_src)

    def test_mo_k019ne_composer_widget_slot_mounted_above_composer_shell(self):
        """Regression test for mo-k019ne: ComposerWidgetSlot must be mounted
        strictly above and outside the composer shell/border (inside the outer
        div under [data-chat-composer-stack="true"]) in both 0.1.17 and 0.1.19,
        never inside 0.1.19's inner Yv/Kv.Host bordered surface."""
        chat_splits = load_module(SRC / "chat_splits.py", "chat_splits_k019ne")

        # Synthetic 0.1.19 ChatView snippet with both inner Yv (inside Kv.Host)
        # and outer iy (sibling directly inside [data-chat-composer-stack="true"]).
        sample_0119 = (
            'import{hb as xx,Eb as yy}from"./editorLabels-abc123.js";'
            'import{ca,Dr}from"./ownerWindow-abc123.js";'
            'function iO(e){let t=(0,Q.c)(86),{target:n,background:r}=e;'
            't[32]!==n.kind||t[33]!==n.threadRef?(re=aO(n,S,G,i,s,a),t[33]=n.threadRef,t[34]=re):re=t[34];'
            'function aO(e,t,n,r,i,a){!r&&!i&&a({to:`/`,replace:!0})}'
            'let se;t[76]!==i||t[77]!==ae?q=1:q=2;return q}'
            'function $$(e){let n=(0,Q.c)(918),'
            '{reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d}=e;'
            'threadId:n.threadRef.threadId,routeKind:`server`},e),t[72];'
            'g9(ea,Jn,!m,Fr.terminalOpen);'
            'e=null,t.querySelector(`[data-mcp-app-fullscreen]`)!==null;'
            'h9(m?null:Gi,Ie);function h9(e,t){'
            'if(r.current=0,Ip(i)||J_(e.target)||Jf(i.document)!==null||If(i.document)||t.current?.isModelPickerOpen())return;}'
            'Ez({enabled:1});'
            'if(El(i.target)&&i.target.closest(`[data-keybinding-capture]`))return;'
            'if(i.key!==`Escape`||!e&&!t.enabled)return;'
            'let Yv;n[724]!==qv||n[725]!==Jv?(Yv=(0,$.jsxs)(`div`,{className:`relative z-10`,children:[qv,Jv]}),n[724]=qv,n[725]=Jv,n[726]=Yv):Yv=n[726];'
            'let Xv;n[727]!==Be.isSaving||n[728]!==Kv.Host||n[729]!==Yv?(Xv=(0,$.jsx)(Kv.Host,{inert:Be.isSaving,"aria-busy":Be.isSaving,children:Yv}),n[727]=Be.isSaving,n[728]=Kv.Host,n[729]=Yv,n[730]=Xv):Xv=n[730];'
            'let iy;n[782]!==Su||n[783]!==Uv||n[784]!==Wv||n[785]!==ny?(iy=(0,$.jsxs)(`div`,{ref:Su,className:Uv,children:[Wv,ny,ry]}),n[782]=Su,n[783]=Uv,n[784]=Wv,n[785]=ny,n[786]=iy):iy=n[786];'
            'let ay;n[787]!==Vv||n[788]!==iy?(ay=(0,$.jsxs)(`div`,{"data-chat-composer-stack":`true`,children:[Vv,iy]}),n[787]=Vv,n[788]=iy,n[789]=ay):ay=n[789];'
            'let D0=E0;if(!ri){return null}'
            'let k0=ea?(0,$.jsx)(YL,{surface:Ga,x:1}):null;'
            'onAddSideChat:C_?M_:void 0,'
            'case`subagents`:{let e;t[97]===r?e=t[98]:(e=hn(r),t[97]=r,t[98]=e);}'
            'var Xq=(0,Z.memo)(function(e){let t=(0,Q.c)(1500),n=mu();'
            'let Il=Fl,Ll=cl.state.phase===`idle`?cl.download??null:null,Rl;'
            't[542]!==$c||t[543]!==kl||t[544]!==Gl||t[545]!==Ll||t[546]!==cl?'
            '(Kl=Gl||cl.state.phase===`error`?(0,$.jsxs)($.Fragment,{children:['
            '(0,$.jsx)(B5,{state:cl.state,download:Ll,disabled:$c||!cl.available&&cl.state.errorAction!==`settings`,'
            'onStart:lX(cl),onCancel:uX(cl),onCancelDownload:dX(cl),onSkipPostProcessing:fX(cl)}),null]}):null,'
            't[542]=$c,t[543]=kl,t[544]=Gl,t[545]=Ll,t[546]=cl,t[547]=Kl):Kl=t[547];'
            'let dm;t[1209]!==Tl||t[1210]!==Il||t[1211]!==jl?(dm=Il===null||Tl?null:jl?(0,uM.createPortal)(Il,jl):(0,$.jsx)(`div`,{className:`relative`,children:Il}),t[1209]=Tl,t[1210]=Il,t[1211]=jl,t[1212]=dm):dm=t[1212];'
            'return dm});'
            't[114]=Ve):Ve=t[114],Ve});function NQ(e){}'
        )
        patched_0119 = chat_splits.patch_chat(sample_0119)
        self.assertIn(
            'Yv=(0,$.jsxs)(`div`,{className:`relative z-10`,children:[qv,Jv]})',
            patched_0119,
            "0.1.19 inner Yv inside Kv.Host must stay untouched",
        )
        self.assertIn(
            'iy=(0,$.jsxs)(`div`,{ref:Su,className:Uv,children:[(0,$.jsx)(ComposerWidgetSlot,',
            patched_0119,
            "0.1.19 must mount ComposerWidgetSlot inside outer iy above the composer shell",
        )
        self.assertIn('atomRegistry:cl}),Wv,ny,ry]}),', patched_0119)
        self.assertIn('function $$(e){let n=(0,Q.c)(924)', patched_0119)

        # Also verify against cached real upstream 0.1.17 and 0.1.19 bundles if present
        for label, client_dir, expected_outer, untouched_inner in (
            (
                "0.1.17",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/upstream-0.1.17/client"),
                "Xv=(0,$.jsxs)(`div`,{ref:Tu,className:`relative z-10`,style:jv,children:[(0,$.jsx)(ComposerWidgetSlot,",
                None,
            ),
            (
                "0.1.19",
                Path("/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-infinity/review-pr112-r1/up-0119/client"),
                "iy=(0,$.jsxs)(`div`,{ref:Su,className:Uv,children:[(0,$.jsx)(ComposerWidgetSlot,",
                "Yv=(0,$.jsxs)(`div`,{className:`relative z-10`,children:[qv,Jv]})",
            ),
        ):
            chat_views = list((client_dir / "assets").glob("ChatView-*.js"))
            if not chat_views:
                continue
            patched_real = chat_splits.patch_chat(chat_views[0].read_text())
            self.assertIn(expected_outer, patched_real, f"Real {label} bundle outer mount mismatch")
            if untouched_inner is not None:
                self.assertIn(untouched_inner, patched_real, f"Real {label} inner Yv should be untouched")

        # CSS guard: widget slot must keep clean positive separation and clip-x without negative margins
        slot_css = (SRC / "composer-widget-slot.css").read_text()
        self.assertIn("margin-bottom: 0.55rem;", slot_css)
        self.assertIn("overflow-x: clip;", slot_css)
        self.assertNotIn("margin-bottom: -", slot_css)

    def test_mo_en2spx_0119_hidden_server_pane_renders_unavailable_fallback(self):
        """Regression test for mo-en2spx PR #112 R3 blocker: on 0.1.19, a hidden
        server pane where oe (the <Navigate> element) is non-null and te (load
        error) is null must render the u$ ('Thread unavailable') fallback instead
        of blank."""
        chat_splits_src = (SRC / "chat_splits.py").read_text()
        marker = "ae??(n.kind!==\"draft\"&&(G===\"missing\"||oe!==null)?(0,$.jsx)(u$,{}):null)"
        self.assertIn(marker, chat_splits_src)
        # Extract the exact JSX return line injected into 0.1.19 iO.
        start = chat_splits_src.index("children:(0,$.jsxs)($.Fragment,{children:[handleSplitNavigate(Z,$.jsx,oe,")
        end = chat_splits_src.index("]})})})});", start) + len("]})})})});")
        expr_line = chat_splits_src[start:end]
        # Strip outer `children:` and trailing outer wrapper `})})});` to isolate the Fragment expression.
        fragment_expr = expr_line[len("children:") : -len("})})});")]

        harness = f"""
import assert from "node:assert/strict";
const jsx = (type, props) => ({{ type, props }});
const $ = {{ jsx, jsxs: jsx, Fragment: "Fragment" }};
const Z = {{}};
const u$ = () => "Thread unavailable";
const handleSplitNavigate = (_Z, _jsx, nav, key, inactive) => ({{ type: "handleSplitNavigate", nav, key, inactive }});

function renderFallback({{ n, G, te, oe, ae, i = false, split = {{ inactive: false, hidden: true }} }}) {{
  const tree = {fragment_expr};
  return tree.props.children[1];
}}

const serverTarget = {{ kind: "server", threadRef: {{ environmentId: "env1", threadId: "thr1" }} }};
const draftTarget = {{ kind: "draft", draftId: "draft1" }};
const navigateEl = {{ type: "Navigate" }};

// Hidden/redirected server pane: G !== "missing", te === null, oe !== null -> must render u$
const hiddenRes = renderFallback({{ n: serverTarget, G: "ready", te: null, oe: navigateEl, ae: null }});
assert.ok(hiddenRes !== null, "expected Thread unavailable fallback, got null");
assert.equal(hiddenRes.type, u$);
assert.equal(hiddenRes.type(), "Thread unavailable");

// Server pane with no redirect and G ready -> null
const okRes = renderFallback({{ n: serverTarget, G: "ready", te: null, oe: null, ae: null }});
assert.equal(okRes, null);

// Server pane with te (error) set but oe === null and G ready -> must NOT match te!==null
const errOnlyRes = renderFallback({{ n: serverTarget, G: "ready", te: new Error("load"), oe: null, ae: null }});
assert.equal(errOnlyRes, null);

// Draft pane never renders Thread unavailable even when oe !== null and G === "missing"
const draftRes = renderFallback({{ n: draftTarget, G: "missing", te: null, oe: navigateEl, ae: null }});
assert.equal(draftRes, null);

console.log("ok");
"""
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", harness],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, f"node failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertEqual(proc.stdout.strip(), "ok")


if __name__ == "__main__":
    unittest.main()
