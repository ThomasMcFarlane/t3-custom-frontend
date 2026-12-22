"""Wire agent-to-user reply chips into ReadOnlyThreadTimeline."""

import re

IMPORTS = 'import {AssistantReplyBlocks} from "./trial-reply-chips.mjs";\n'

ROW_COUNT_RE = re.compile(r"rowCount:([A-Za-z_$][\w$]*)\.length")
SHARED_STATE_RE = re.compile(
    r"(pendingApprovals:[^,]+,"
    r"respondingRequestIds:[^,]+,"
    r"canOperateThread:[^,]+,"
    r"onRespondToApproval:[^,]+,"
    r"citationRequest:[^,]+,"
    r"onReplyToResponse:[^,]+,"
    r"listRef:[^,]+,)"
)
CHAT_MARKDOWN_HEAD_RE = re.compile(
    r"\(0,([A-Za-z_$][\w$]*)\.jsx\)\(([A-Za-z_$][\w$]*),\{text:([^,]+),"
    r"renderInsights:(?:!0|true),previewMarkdownFences:(?:!0|true),"
    r"cwd:([A-Za-z_$][\w$]*)\.markdownCwd,"
)
STREAMING_ID_RE = re.compile(r"streamingId:([A-Za-z_$][\w$]*)\.message\.id\b")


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


def inject_timeline_entries(code: str) -> str:
    """Expose timeline rows on TimelineRowCtx sharedState with single-anchor safety."""
    row_matches = list(ROW_COUNT_RE.finditer(code))
    if len(row_matches) != 1:
        raise ValueError(
            f"Expected one ReadOnlyThreadTimeline rowCount anchor, found {len(row_matches)}"
        )
    rows_var = row_matches[0].group(1)

    state_matches = list(SHARED_STATE_RE.finditer(code))
    if len(state_matches) != 1:
        raise ValueError(
            f"Expected one ReadOnlyThreadTimeline sharedState anchor, found {len(state_matches)}"
        )
    match = state_matches[0]
    insertion = f"{match.group(1)}trialTimelineEntries:{rows_var},"
    return code[: match.start()] + insertion + code[match.end() :]


def wrap_assistant_markdown(code: str) -> str:
    """Wrap assistant ChatMarkdown in AssistantReplyBlocks with single-anchor safety."""
    matches = list(CHAT_MARKDOWN_HEAD_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected one assistant ChatMarkdown anchor, found {len(matches)}"
        )
    match = matches[0]
    jsx_var, md_comp, text_expr, ctx_var = match.groups()
    props_open = code.index("{", match.start())
    props_close = _find_matching_brace(code, props_open)
    if props_close + 1 >= len(code) or code[props_close + 1] != ")":
        raise ValueError("Expected ')' immediately after assistant ChatMarkdown props")

    props_literal = code[props_open : props_close + 1]
    streaming_matches = list(STREAMING_ID_RE.finditer(props_literal))
    if len(streaming_matches) != 1:
        raise ValueError(
            f"Expected one streamingId anchor in assistant ChatMarkdown props, found {len(streaming_matches)}"
        )
    row_var = streaming_matches[0].group(1)

    replacement = (
        f"(0,{jsx_var}.jsx)(AssistantReplyBlocks,{{"
        f"jsx:{jsx_var},"
        f"text:{text_expr},"
        f"messageId:{row_var}.message.id,"
        f"isStreaming:Boolean({row_var}.message.streaming),"
        f"timelineEntries:{ctx_var}.trialTimelineEntries,"
        f"listRef:{ctx_var}.listRef,"
        f"renderMarkdown:trialReplyText=>(0,{jsx_var}.jsx)({md_comp},{{...({props_literal}),text:trialReplyText}})"
        f"}})"
    )
    return code[: match.start()] + replacement + code[props_close + 2 :]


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
