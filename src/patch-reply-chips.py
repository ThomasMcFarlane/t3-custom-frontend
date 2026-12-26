"""Wire agent-to-user reply chips into ReadOnlyThreadTimeline."""

import re

IMPORTS = 'import {AssistantReplyBlocks} from "./trial-reply-chips.mjs";\n'

ROW_COUNT_RE = re.compile(r"rowCount:([A-Za-z_$][\w$]*)\.length")
ROW_INDEX_ROWS_RE = re.compile(r"\.findIndex\([A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*\)\):-1")
ROW_INDEX_VAR_RE = re.compile(r"([A-Za-z_$][\w$]*)\.findIndex\(")
ROWS_LIST_REF_RE = re.compile(r"rowIndex:[A-Za-z_$][\w$]*,listRef:[A-Za-z_$][\w$]*")
SHARED_STATE_RE = re.compile(
    r"(pendingApprovals:[^,]+,"
    r"respondingRequestIds:[^,]+,"
    r"canOperateThread:[^,]+,"
    r"onRespondToApproval:[^,]+,"
    r"(?:onCiteAssistantText:[^,]+,"
    r"onAskAssistantTextInSideChat:[^,]+,)?"
    r"citationRequest:[^,]+,"
    r"onReplyToResponse:[^,]+,"
    r"listRef:[^,]+,)"
)
JSX_CALL_RE = re.compile(
    r"\(0,([A-Za-z_$][\w$]*)\.jsx\)\(([A-Za-z_$][\w$]*),\{"
)
IDENT_RE = re.compile(r"^[A-Za-z_$][\w$]*$")
TRUTHY_FLAG_VALUES = frozenset({"!0", "true"})
CTX_PROP_PATTERNS = (
    ("cwd", re.compile(r"^([A-Za-z_$][\w$]*)\.markdownCwd$")),
    ("skills", re.compile(r"^([A-Za-z_$][\w$]*)\.skills$")),
    ("onUseArtifactTemplate", re.compile(r"^([A-Za-z_$][\w$]*)\.onUseArtifactTemplate$")),
    ("onRunShellCommand", re.compile(r"^([A-Za-z_$][\w$]*)\.onRunShellCommand$")),
    ("onImageExpand", re.compile(r"^([A-Za-z_$][\w$]*)\.onImageExpand$")),
    ("threadRef", re.compile(r"^([A-Za-z_$][\w$]*)\.threadRef\b")),
)
BOOLEAN_CALL_RE = re.compile(r"^Boolean\([^()]+\)$")
MEMO_TERNARY_HEAD_RE = re.compile(r"\?\(([A-Za-z_$][\w$]*)=$")
MEMO_COND_START_RE = re.compile(r"^([A-Za-z_$][\w$]*)\[\d+\]\s*[!=]==")


def _find_matching_brace(code: str, open_index: int) -> int:
    """Return the index of the closing brace matching code[open_index] == '{'."""
    depth = 0
    quote = None
    escaped = False
    for index in range(open_index, len(code)):
        ch = code[index]
        if quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch in ("'", '"', "`"):
            quote = ch
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return index
    raise ValueError("Unbalanced braces while locating assistant ChatMarkdown props")


def _parse_top_level_props(props_literal: str) -> dict[str, str]:
    """Parse top-level key:value pairs from a JS object literal '{...}'."""
    if not (props_literal.startswith("{") and props_literal.endswith("}")):
        raise ValueError("Expected object literal starting with '{' and ending with '}'")
    inner = props_literal[1:-1]
    props: dict[str, str] = {}
    depth_brace = 0
    depth_paren = 0
    depth_bracket = 0
    quote = None
    escaped = False
    start = 0

    def record_entry(entry: str) -> None:
        entry = entry.strip()
        if not entry or entry.startswith("..."):
            return
        d_b = d_p = d_k = 0
        q = None
        esc = False
        colon_idx = -1
        for i, ch in enumerate(entry):
            if q is not None:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == q:
                    q = None
                continue
            if ch in ("'", '"', "`"):
                q = ch
            elif ch == "{":
                d_b += 1
            elif ch == "}":
                d_b -= 1
            elif ch == "(":
                d_p += 1
            elif ch == ")":
                d_p -= 1
            elif ch == "[":
                d_k += 1
            elif ch == "]":
                d_k -= 1
            elif ch == ":" and d_b == 0 and d_p == 0 and d_k == 0:
                colon_idx = i
                break
        if colon_idx == -1:
            if IDENT_RE.match(entry):
                props[entry] = entry
            return
        key = entry[:colon_idx].strip().strip("'\"")
        value = entry[colon_idx + 1 :].strip()
        if key:
            props[key] = value

    for idx, ch in enumerate(inner):
        if quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch in ("'", '"', "`"):
            quote = ch
        elif ch == "{":
            depth_brace += 1
        elif ch == "}":
            depth_brace -= 1
        elif ch == "(":
            depth_paren += 1
        elif ch == ")":
            depth_paren -= 1
        elif ch == "[":
            depth_bracket += 1
        elif ch == "]":
            depth_bracket -= 1
        elif ch == "," and depth_brace == 0 and depth_paren == 0 and depth_bracket == 0:
            record_entry(inner[start:idx])
            start = idx + 1

    record_entry(inner[start:])
    return props


def _resolve_ctx_var(code: str, match_start: int, props: dict[str, str]) -> str:
    """Resolve the TimelineRowCtx variable name from ChatMarkdown props or prior bindings."""
    ctx_vars: set[str] = set()
    for prop_name, pattern in CTX_PROP_PATTERNS:
        value = props.get(prop_name)
        if value:
            prop_match = pattern.match(value)
            if prop_match:
                ctx_vars.add(prop_match.group(1))
    if len(ctx_vars) == 1:
        return next(iter(ctx_vars))
    if len(ctx_vars) > 1:
        raise ValueError(
            f"Ambiguous TimelineRowCtx variables in assistant ChatMarkdown props: {sorted(ctx_vars)}"
        )

    cwd_val = props.get("cwd", "")
    if IDENT_RE.match(cwd_val):
        window = code[max(0, match_start - 4000) : match_start]
        hoisted = list(
            re.finditer(
                rf"(?<![\w$.]){re.escape(cwd_val)}=([A-Za-z_$][\w$]*)\.markdownCwd\b",
                window,
            )
        )
        if hoisted:
            return hoisted[-1].group(1)

    raise ValueError("Could not locate TimelineRowCtx variable for assistant ChatMarkdown")


def _find_assistant_markdown_calls(code: str) -> list[tuple[int, int, str, str, str, dict[str, str]]]:
    """Locate assistant ChatMarkdown JSX calls using prop-order-independent matching."""
    found = []
    for match in JSX_CALL_RE.finditer(code):
        if "renderInsights:" not in code[match.end() : match.end() + 4000]:
            continue
        props_open = match.end() - 1
        try:
            props_close = _find_matching_brace(code, props_open)
        except ValueError:
            continue
        if props_close + 1 >= len(code) or code[props_close + 1] != ")":
            continue
        props_literal = code[props_open : props_close + 1]
        props = _parse_top_level_props(props_literal)
        if (
            props.get("renderInsights") in TRUTHY_FLAG_VALUES
            and props.get("previewMarkdownFences") in TRUTHY_FLAG_VALUES
            and "text" in props
            and "isStreaming" in props
            and "streamingId" in props
        ):
            jsx_var, md_comp = match.groups()
            found.append((match.start(), props_close + 2, jsx_var, md_comp, props_literal, props))
    return found


def _extend_react_compiler_memo(
    code: str, expr_start: int, expr_end: int, dep_exprs: list[str]
) -> str:
    """Include extra dependencies in a React Compiler memo ternary when present."""
    if not dep_exprs:
        return code
    head_window_start = max(0, expr_start - 64)
    head_match = MEMO_TERNARY_HEAD_RE.search(code[head_window_start:expr_start])
    if not head_match:
        return code
    if expr_end >= len(code) or code[expr_end] != ",":
        return code

    question_idx = head_window_start + head_match.start()
    cond_start = question_idx
    depth_paren = 0
    depth_bracket = 0
    depth_brace = 0
    while cond_start > 0:
        ch = code[cond_start - 1]
        if ch == ")":
            depth_paren += 1
        elif ch == "(":
            if depth_paren == 0:
                break
            depth_paren -= 1
        elif ch == "]":
            depth_bracket += 1
        elif ch == "[":
            if depth_bracket == 0:
                break
            depth_bracket -= 1
        elif ch == "}":
            depth_brace += 1
        elif ch == "{":
            if depth_brace == 0:
                break
            depth_brace -= 1
        elif ch == ";" and depth_paren == 0 and depth_bracket == 0 and depth_brace == 0:
            break
        cond_start -= 1

    while cond_start < question_idx and code[cond_start].isspace():
        cond_start += 1
    if code[cond_start:question_idx].startswith("return "):
        cond_start += len("return ")
        while cond_start < question_idx and code[cond_start].isspace():
            cond_start += 1

    cond_match = MEMO_COND_START_RE.match(code[cond_start:question_idx])
    if not cond_match:
        return code
    cache_var = cond_match.group(1)

    cache_decl_re = re.compile(
        rf"let\s+{re.escape(cache_var)}=\(0,[A-Za-z_$][\w$]*\.c\)\((\d+)\)"
    )
    decls = list(cache_decl_re.finditer(code, 0, cond_start))
    if not decls:
        raise ValueError(
            f"Could not locate React Compiler cache declaration for '{cache_var}'"
        )
    decl_match = decls[-1]
    base_slot = int(decl_match.group(1))
    new_size = base_slot + len(dep_exprs)

    dep_checks = "".join(
        f"{cache_var}[{base_slot + offset}]!=={dep}||"
        for offset, dep in enumerate(dep_exprs)
    )
    dep_assigns = "".join(
        f",{cache_var}[{base_slot + offset}]={dep}"
        for offset, dep in enumerate(dep_exprs)
    )

    # Apply edits from right to left so earlier indices remain valid.
    updated = code[:expr_end] + dep_assigns + code[expr_end:]
    updated = updated[:cond_start] + dep_checks + updated[cond_start:]
    size_start, size_end = decl_match.span(1)
    updated = updated[:size_start] + str(new_size) + updated[size_end:]
    return updated


def inject_timeline_entries(code: str) -> str:
    """Expose timeline rows on TimelineRowCtx sharedState with single-anchor safety."""
    row_matches = list(ROW_COUNT_RE.finditer(code))
    if len(row_matches) == 1:
        rows_var = row_matches[0].group(1)
    elif len(row_matches) == 0:
        fallback_matches = [
            m for m in re.finditer(r"([A-Za-z_$][\w$]*)\.findIndex\([A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*\)\):-1", code)
        ]
        if len(fallback_matches) != 1:
            raise ValueError(
                f"Expected one ReadOnlyThreadTimeline rowCount or findIndex rows anchor, found {len(row_matches)}/{len(fallback_matches)}"
            )
        rows_var = fallback_matches[0].group(1)
    else:
        raise ValueError(
            f"Expected one ReadOnlyThreadTimeline rowCount anchor, found {len(row_matches)}"
        )

    state_matches = list(SHARED_STATE_RE.finditer(code))
    if len(state_matches) != 1:
        raise ValueError(
            f"Expected one ReadOnlyThreadTimeline sharedState anchor, found {len(state_matches)}"
        )
    match = state_matches[0]
    insertion = f"{match.group(1)}trialTimelineEntries:{rows_var},"
    updated = code[: match.start()] + insertion + code[match.end() :]
    if match.start() > 0 and updated[match.start() - 1] == "{":
        obj_start = match.start() - 1
        obj_end = _find_matching_brace(updated, obj_start) + 1
        updated = _extend_react_compiler_memo(updated, obj_start, obj_end, [rows_var])
    return updated


def wrap_assistant_markdown(code: str) -> str:
    """Wrap assistant ChatMarkdown in AssistantReplyBlocks with single-anchor safety."""
    matches = _find_assistant_markdown_calls(code)
    if len(matches) != 1:
        raise ValueError(
            f"Expected one assistant ChatMarkdown anchor, found {len(matches)}"
        )
    call_start, call_end, jsx_var, md_comp, props_literal, props = matches[0]
    ctx_var = _resolve_ctx_var(code, call_start, props)
    text_expr = props["text"]
    message_id_expr = props["streamingId"]
    is_streaming_expr = props["isStreaming"]
    is_streaming_prop = (
        is_streaming_expr
        if BOOLEAN_CALL_RE.match(is_streaming_expr)
        else f"Boolean({is_streaming_expr})"
    )

    replacement = (
        f"(0,{jsx_var}.jsx)(AssistantReplyBlocks,{{"
        f"jsx:{jsx_var},"
        f"text:{text_expr},"
        f"messageId:{message_id_expr},"
        f"isStreaming:{is_streaming_prop},"
        f"timelineEntries:{ctx_var}.trialTimelineEntries,"
        f"listRef:{ctx_var}.listRef,"
        f"chatKey:{ctx_var}.routeThreadKey,"
        f"renderMarkdown:trialReplyText=>(0,{jsx_var}.jsx)({md_comp},{{...({props_literal}),text:trialReplyText}})"
        f"}})"
    )
    updated = code[:call_start] + replacement + code[call_end:]
    new_call_end = call_start + len(replacement)
    return _extend_react_compiler_memo(
        updated,
        call_start,
        new_call_end,
        [f"{ctx_var}.trialTimelineEntries", f"{ctx_var}.listRef", f"{ctx_var}.routeThreadKey"],
    )


def patch_reply_chips(patch, add_module):
    add_module("reply-chips.mjs", "trial-reply-chips.mjs")
    patch(
        "ReadOnlyThreadTimeline",
        [
            inject_timeline_entries,
            wrap_assistant_markdown,
        ],
        prefix=IMPORTS,
    )
