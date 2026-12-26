"""Route t3-thread:// ui/open-link messages from html_render iframes to T3's thread router."""

import re

IMPORTS = (
    'import {HtmlRenderThreadLinkIframe,handleHtmlRenderOpenLinkMessage} '
    'from "./html-render-thread-links.mjs";\n'
)

# Matches the upstream html_render iframe ui/open-link dispatch in
# pageScrollController-*.js across 0.1.16, 0.1.17, and 0.1.19:
#   let _=qe(f.data);if(_!==void 0){o(_.url,_),d.contentWindow?.postMessage(it(_.id),`*`);return}
HTML_OPEN_LINK_RE = re.compile(
    r"let\s+(?P<parsed>[A-Za-z_$][\w$]*)=(?P<parse_fn>[A-Za-z_$][\w$]*)\((?P<evt>[A-Za-z_$][\w$]*)\.data\);"
    r"if\((?P=parsed)!==void 0\)\{"
    r"(?P<open_fn>[A-Za-z_$][\w$]*)\((?P=parsed)\.url,(?P=parsed)\),"
    r"(?P<frame>[A-Za-z_$][\w$]*)\.contentWindow\?\.postMessage\((?P<ack_fn>[A-Za-z_$][\w$]*)\((?P=parsed)\.id\),(?P<q>[`'\"])\*(?P=q)\);"
    r"return\}"
)

# Matches the upstream html_render <iframe> JSX render in pageScrollController-*.js
# across 0.1.16, 0.1.17, and 0.1.19:
#   (0,$.jsx)(`iframe`,{ref:f,src:m,title:me,sandbox:`allow-scripts allow-forms`,allow:`fullscreen`,loading:he,onLoad:B,className:V,style:H})
HTML_RENDER_IFRAME_RE = re.compile(
    r"\(0,(?P<jsx>[A-Za-z_$][\w$]*)\.jsx\)\((?P<q1>[`'\"])iframe(?P=q1),\{"
    r"ref:(?P<ref>[A-Za-z_$][\w$]*),"
    r"src:(?P<src>[A-Za-z_$][\w$]*),"
    r"title:(?P<title>[A-Za-z_$][\w$]*),"
    r"sandbox:(?P<q2>[`'\"])allow-scripts allow-forms(?P=q2),"
    r"allow:(?P<q3>[`'\"])fullscreen(?P=q3),"
    r"loading:(?P<loading>[A-Za-z_$][\w$]*),"
    r"onLoad:(?P<onload>[A-Za-z_$][\w$]*),"
    r"className:(?P<classname>[A-Za-z_$][\w$]*),"
    r"style:(?P<style>[A-Za-z_$][\w$]*)"
    r"\}\)"
)

REACT_NS_RE = re.compile(r"([A-Za-z_$][\w$]*)\.useState")


def transform_html_render_open_link(code: str) -> str:
    """Intercept t3-thread:// ui/open-link requests and upgrade same-origin html_render iframes to srcDoc."""
    matches = list(HTML_OPEN_LINK_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected one html_render ui/open-link anchor in pageScrollController, found {len(matches)}"
        )
    match = matches[0]
    evt = match.group("evt")
    frame = match.group("frame")
    ack_fn = match.group("ack_fn")
    guard = (
        f"if(handleHtmlRenderOpenLinkMessage({evt},{frame},{{ackFn:{ack_fn}}})){{return}}"
    )
    code = code[: match.start()] + guard + match.group(0) + code[match.end() :]

    iframe_matches = list(HTML_RENDER_IFRAME_RE.finditer(code))
    if len(iframe_matches) != 1:
        raise ValueError(
            f"Expected one html_render iframe anchor in pageScrollController, found {len(iframe_matches)}"
        )
    react_match = REACT_NS_RE.search(code)
    if not react_match:
        raise ValueError("Expected React namespace (*.useState) in pageScrollController")
    im = iframe_matches[0]
    jsx = im.group("jsx")
    react_ns = react_match.group(1)
    replacement = (
        f"(0,{jsx}.jsx)(HtmlRenderThreadLinkIframe,{{"
        f"React:{react_ns},"
        f"jsx:{jsx}.jsx,"
        f"iframeRef:{im.group('ref')},"
        f"src:{im.group('src')},"
        f"title:{im.group('title')},"
        f"sandbox:`allow-scripts allow-forms`,"
        f"allow:`fullscreen`,"
        f"loading:{im.group('loading')},"
        f"onLoad:{im.group('onload')},"
        f"className:{im.group('classname')},"
        f"style:{im.group('style')}"
        f"}})"
    )
    return code[: im.start()] + replacement + code[im.end() :]


def patch_html_render_links(patch, add_module):
    add_module("html-render-thread-links.mjs", "html-render-thread-links.mjs")
    patch(
        "pageScrollController",
        [transform_html_render_open_link],
        prefix=IMPORTS,
    )
