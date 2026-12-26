"""Unit tests for src/patch-runtime-versions.py (mo-eqr79r)."""

import runpy
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATCHER = runpy.run_path(str(ROOT / "src" / "patch-runtime-versions.py"))


class RuntimeVersionsPatcherTest(unittest.TestCase):
    def test_transform_main_tooltip(self):
        sample = (
            "function lY(e){return (0,Q.jsxs)(w,{title:n.title,footer:T,"
            "children:[E,D,O,k,A,j,M,N,P,F]})}"
        )
        out = PATCHER["transform_main_tooltip"](sample)
        self.assertIn("createRuntimeTooltipComponent(Z,Q.jsx)", out)
        self.assertIn("(0,Q.jsx)(TrialRuntimeTooltipSummary,{threadId:n.id})", out)

    def test_transform_chat_details(self):
        sample = (
            "function zF(e){return null}"
            "var d={context:n.context&&e.usage.contextWindow?(0,$.jsx)(zF,{usage:e.usage.contextWindow}):null,"
            "machineLoad:null};"
        )
        out = PATCHER["transform_chat_details"](sample)
        self.assertIn("createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,_F)", out)
        self.assertIn("(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:e.threadId})", out)

    def test_transform_main_tooltip_0_1_19(self):
        sample = (
            "function MG(e){return (0,Q.jsxs)(w,{title:n.title,footer:T,"
            "children:[E,D,O,k,A,j,M,N,P,F]})}"
        )
        out = PATCHER["transform_main_tooltip"](sample)
        self.assertIn("createRuntimeTooltipComponent(Z,Q.jsx)", out)
        self.assertIn("(0,Q.jsx)(TrialRuntimeTooltipSummary,{threadId:n.id})", out)

    def test_transform_chat_details_0_1_19(self):
        sample = (
            "function KP(e){return null}"
            "function yF(e){return null}"
            "var d={context:e.context&&t.usage.contextWindow?(0,$.jsx)(yF,{usage:t.usage.contextWindow}):null,"
            "machineLoad:null};"
        )
        out = PATCHER["transform_chat_details"](sample)
        self.assertIn("createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,KP)", out)
        self.assertIn("(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:t.threadId})", out)

    def test_transform_errors_on_missing_anchor(self):
        with self.assertRaises(ValueError):
            PATCHER["transform_main_tooltip"]("function other(){}")
        with self.assertRaises(ValueError):
            PATCHER["transform_chat_details"]("function other(){}")


if __name__ == "__main__":
    unittest.main()
