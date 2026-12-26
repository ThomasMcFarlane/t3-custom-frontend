"""Route t3-thread:// ui/open-link messages from html_render iframes to T3's thread router."""

import re

IMPORTS = 'import {handleHtmlRenderOpenLinkMessage} from "./html-render-thread-links.mjs";\n'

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


def transform_html_render_open_link(code: str) -> str:
    """Intercept t3-thread:// ui/open-link requests before upstream http(s)-only parsing."""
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
    return code[: match.start()] + guard + match.group(0) + code[match.end() :]


def patch_html_render_links(patch, add_module):
    add_module("html-render-thread-links.mjs", "html-render-thread-links.mjs")
    patch(
        "pageScrollController",
        [transform_html_render_open_link],
        prefix=IMPORTS,
    )
