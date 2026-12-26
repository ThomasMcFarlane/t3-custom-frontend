import runpy
import subprocess
import tempfile
import unittest
from pathlib import Path

PATCHER_PATH = Path(__file__).resolve().parents[1] / "src" / "patch-html-render-links.py"


class HtmlRenderLinksPatcherTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = runpy.run_path(str(PATCHER_PATH))
        cls.transform = staticmethod(cls.mod["transform_html_render_open_link"])
        cls.patch_fn = staticmethod(cls.mod["patch_html_render_links"])

    def _assert_js_syntax(self, code: str):
        with tempfile.NamedTemporaryFile("w", suffix=".mjs", delete=False) as fh:
            fh.write(self.mod["IMPORTS"] + code)
            tmp_path = fh.name
        try:
            subprocess.run(["node", "--check", tmp_path], check=True)
        finally:
            Path(tmp_path).unlink(missing_ok=True)

    def test_patches_0116_0117_shape(self):
        sample = (
            "function Or(){const [x]=Z.useState(null);"
            "return (0,X.jsx)(`iframe`,{ref:a,src:s,title:re,sandbox:`allow-scripts allow-forms`,allow:`fullscreen`,loading:L,onLoad:R,className:z,style:B});}"
            "function handler(t,n){"
            "let o=ft(n.data);if(o!==void 0){ee(o.url,o),t.contentWindow?.postMessage(Ye(o.id),`*`);return}"
            "}"
        )
        patched = self.transform(sample)
        self.assertIn("if(handleHtmlRenderOpenLinkMessage(n,t,{ackFn:Ye})){return}", patched)
        self.assertIn("let o=ft(n.data);", patched)
        self.assertIn("(0,X.jsx)(HtmlRenderThreadLinkIframe,{React:Z,jsx:X.jsx,iframeRef:a,src:s,title:re,sandbox:`allow-scripts allow-forms`,allow:`fullscreen`,loading:L,onLoad:R,className:z,style:B})", patched)
        self._assert_js_syntax(patched)

    def test_patches_0119_shape(self):
        sample = (
            "function si(){const [x]=Z.useState(null);"
            "return (0,$.jsx)(`iframe`,{ref:f,src:m,title:me,sandbox:`allow-scripts allow-forms`,allow:`fullscreen`,loading:he,onLoad:B,className:V,style:H});}"
            "function handler(d,f){"
            "let _=qe(f.data);if(_!==void 0){o(_.url,_),d.contentWindow?.postMessage(it(_.id),`*`);return}"
            "}"
        )
        patched = self.transform(sample)
        self.assertIn("if(handleHtmlRenderOpenLinkMessage(f,d,{ackFn:it})){return}", patched)
        self.assertIn("let _=qe(f.data);", patched)
        self.assertIn("(0,$.jsx)(HtmlRenderThreadLinkIframe,{React:Z,jsx:$.jsx,iframeRef:f,src:m,title:me,sandbox:`allow-scripts allow-forms`,allow:`fullscreen`,loading:he,onLoad:B,className:V,style:H})", patched)
        self._assert_js_syntax(patched)

    def test_rejects_missing_anchor(self):
        with self.assertRaises(ValueError):
            self.transform("function handler(){return null;}")

    def test_rejects_missing_iframe_anchor(self):
        sample = (
            "function handler(d,f){"
            "let _=qe(f.data);if(_!==void 0){o(_.url,_),d.contentWindow?.postMessage(it(_.id),`*`);return}"
            "}"
        )
        with self.assertRaises(ValueError):
            self.transform(sample)

    def test_rejects_duplicate_anchors(self):
        dup = (
            "function Or(){const [x]=Z.useState(null);"
            "return (0,X.jsx)(`iframe`,{ref:a,src:s,title:re,sandbox:`allow-scripts allow-forms`,allow:`fullscreen`,loading:L,onLoad:R,className:z,style:B});}"
            "let o=ft(n.data);if(o!==void 0){ee(o.url,o),t.contentWindow?.postMessage(Ye(o.id),`*`);return}"
            "let _=qe(f.data);if(_!==void 0){o(_.url,_),d.contentWindow?.postMessage(it(_.id),`*`);return}"
        )
        with self.assertRaises(ValueError):
            self.transform(dup)

    def test_registers_module_and_prefix(self):
        added = []
        patched = []

        def add_module(src, dst):
            added.append((src, dst))

        def patch(name, transforms, prefix=""):
            patched.append((name, transforms, prefix))

        self.patch_fn(patch, add_module)
        self.assertEqual(added, [("html-render-thread-links.mjs", "html-render-thread-links.mjs")])
        self.assertEqual(len(patched), 1)
        self.assertEqual(patched[0][0], "pageScrollController")
        self.assertIn("HtmlRenderThreadLinkIframe", patched[0][2])
        self.assertIn("handleHtmlRenderOpenLinkMessage", patched[0][2])


if __name__ == "__main__":
    unittest.main()
