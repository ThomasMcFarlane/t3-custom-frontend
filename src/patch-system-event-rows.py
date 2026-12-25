"""Render MCP [momento-bridge] and [system-event] deliveries as compact system rows."""

import re

IMPORTS = (
    'import {renderSystemEventOrUserRow} '
    'from "./trial-system-event-rows.mjs";\n'
)

USER_MESSAGE_DISPATCH_RE = re.compile(
    r"(?P<attr_fn>[A-Za-z_$][\w$]*)\((?P<row_var>[A-Za-z_$][\w$]*)\.message\)\.attribution==="
    r"(?P<q>[`'\"])automation(?P=q)\?"
    r"\(0,(?P<jsx>[A-Za-z_$][\w$]*)\.jsx\)\((?P<auto_comp>[A-Za-z_$][\w$]*),"
    r"\{row:(?P=row_var),note:(?P<note_var>[A-Za-z_$][\w$]*)\}\):"
    r"\(0,(?P=jsx)\.jsx\)\((?P<user_comp>[A-Za-z_$][\w$]*),"
    r"\{row:(?P=row_var),note:(?P=note_var)\}\)"
)

REACT_USE_RE = re.compile(r"\(0,([A-Za-z_$][\w$]*)\.use\)\(")


def transform_system_event_rows(code: str) -> str:
    """Wrap the user message automation/user dispatch in ReadOnlyThreadTimeline."""
    matches = list(USER_MESSAGE_DISPATCH_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected one user message dispatch anchor in ReadOnlyThreadTimeline, found {len(matches)}"
        )
    match = matches[0]
    window_start = max(0, match.start() - 1200)
    use_matches = list(REACT_USE_RE.finditer(code, window_start, match.start()))
    if not use_matches:
        raise ValueError(
            "Could not locate React namespace via use() near user message dispatch anchor"
        )
    react_var = use_matches[-1].group(1)

    attr_fn = match.group("attr_fn")
    row_var = match.group("row_var")
    jsx_var = match.group("jsx")
    auto_comp = match.group("auto_comp")
    user_comp = match.group("user_comp")
    note_var = match.group("note_var")

    replacement = (
        f"renderSystemEventOrUserRow({{"
        f"React:{react_var},"
        f"jsx:{jsx_var},"
        f"row:{row_var},"
        f"note:{note_var},"
        f"parsedMessage:{attr_fn}({row_var}.message),"
        f"renderAutomation:()=>(0,{jsx_var}.jsx)({auto_comp},{{row:{row_var},note:{note_var}}}),"
        f"renderUser:()=>(0,{jsx_var}.jsx)({user_comp},{{row:{row_var},note:{note_var}}})"
        f"}})"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_system_event_rows(patch, add_module):
    add_module("system-event-rows.mjs", "trial-system-event-rows.mjs")
    add_module("system-event-rows.css", "system-event-rows.css")
    patch(
        "ReadOnlyThreadTimeline",
        [transform_system_event_rows],
        prefix=IMPORTS,
    )
