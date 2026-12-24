"""Render Markdown links cleanly inside collapsed cross-thread message snippets."""

import re

IMPORTS = (
    'import {renderCollapsedHeaderRow,renderCollapsedSummaryChildren} '
    'from "./trial-collapsed-snippet-links.mjs";\n'
)

COLLAPSED_HEADER_RE = re.compile(
    r"(?P<summary_prefix>"
    r"(?P<norm>[A-Za-z_$][\w$]*)=(?P<props>[A-Za-z_$][\w$]*)\.summary\.normalize\((?P<q1>[`'\"])NFC(?P=q1)\)"
    r"[^;]*;"
    r"(?:let\s+[A-Za-z_$][\w$]*;)?[^{;]*?"
    r"\(0,(?P<jsx>[A-Za-z_$][\w$]*)\.jsx\)\((?P<q2>[`'\"])span(?P=q2),\{"
    r"className:(?P<q3>[`'\"])min-w-0 flex-1 truncate(?P=q3),"
    r"children:)"
    r"(?P=norm)"
    r"(?P<between>\}\).*?)"
    r"\(0,(?P=jsx)\.jsxs\)\((?P<q4>[`'\"])button(?P=q4),\{"
    r"type:(?P<q5>[`'\"])button(?P=q5),"
    r"(?P<q6>[`'\"])aria-expanded(?P=q6):(?P<expanded>[A-Za-z_$][\w$]*),"
    r"(?P<q7>[`'\"])data-scroll-anchor-ignore(?P=q7):!0,"
    r"onClick:(?P<on_toggle>[A-Za-z_$][\w$]*),"
    r"className:(?P<class_name>(?P<q8>[`'\"])[^`'\"]*(?P=q8)),"
    r"children:\[(?P<icon>[A-Za-z_$][\w$]*),(?P<label_node>[A-Za-z_$][\w$]*),"
    r"(?P<summary_node>[A-Za-z_$][\w$]*),(?P<chevron>[A-Za-z_$][\w$]*)\]\}\)",
    re.DOTALL,
)


def transform_collapsed_summary_links(code: str) -> str:
    """Replace collapsed header <button> with a <div> row + sibling toggle <button> and formatted links."""
    matches = list(COLLAPSED_HEADER_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected one collapsed header anchor in ReadOnlyThreadTimeline, found {len(matches)}"
        )
    match = matches[0]
    if len(match.group("between")) > 600:
        raise ValueError(
            "Collapsed header anchor matched unexpectedly wide gap between summary span and button"
        )
    jsx = match.group("jsx")
    replacement = (
        f"{match.group('summary_prefix')}"
        f"renderCollapsedSummaryChildren({jsx},{match.group('norm')})"
        f"{match.group('between')}"
        f"renderCollapsedHeaderRow({jsx},{{"
        f"expanded:{match.group('expanded')},"
        f"onToggle:{match.group('on_toggle')},"
        f"label:{match.group('props')}.label,"
        f"icon:{match.group('icon')},"
        f"labelNode:{match.group('label_node')},"
        f"summaryNode:{match.group('summary_node')},"
        f"chevron:{match.group('chevron')},"
        f"className:{match.group('class_name')}"
        f"}})"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_collapsed_links(patch, add_module):
    add_module("collapsed-snippet-links.mjs", "trial-collapsed-snippet-links.mjs")
    patch(
        "ReadOnlyThreadTimeline",
        [transform_collapsed_summary_links],
        prefix=IMPORTS,
    )
