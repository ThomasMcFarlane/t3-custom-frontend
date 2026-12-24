"""Render Markdown links cleanly inside collapsed cross-thread message snippets."""

import re

IMPORTS = 'import {renderCollapsedSummaryChildren} from "./trial-collapsed-snippet-links.mjs";\n'

SUMMARY_SPAN_RE = re.compile(
    r"(?P<prefix>"
    r"(?P<norm>[A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\.summary\.normalize\((?P<q1>[`'\"])NFC(?P=q1)\)"
    r"[^;]*;"
    r"(?:let\s+[A-Za-z_$][\w$]*;)?[^{;]*?"
    r"\(0,(?P<jsx>[A-Za-z_$][\w$]*)\.jsx\)\((?P<q2>[`'\"])span(?P=q2),\{"
    r"className:(?P<q3>[`'\"])min-w-0 flex-1 truncate(?P=q3),"
    r"children:)"
    r"(?P=norm)"
    r"(?P<suffix>\}\))"
)


def transform_collapsed_summary_links(code: str) -> str:
    """Replace raw collapsed summary text children with formatted inline link children."""
    matches = list(SUMMARY_SPAN_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected one collapsed summary span anchor in ReadOnlyThreadTimeline, found {len(matches)}"
        )
    match = matches[0]
    replacement = (
        f"{match.group('prefix')}"
        f"renderCollapsedSummaryChildren({match.group('jsx')},{match.group('norm')})"
        f"{match.group('suffix')}"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_collapsed_links(patch, add_module):
    add_module("collapsed-snippet-links.mjs", "trial-collapsed-snippet-links.mjs")
    patch(
        "ReadOnlyThreadTimeline",
        [transform_collapsed_summary_links],
        prefix=IMPORTS,
    )
