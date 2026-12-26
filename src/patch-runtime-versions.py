"""Patch sidebar hover tooltip and Thread Details panel with runtime versions (mo-eqr79r)."""

MAIN_IMPORTS = (
    'import {createRuntimeTooltipComponent} from "./runtime-versions.mjs";\n'
)

CHAT_IMPORTS = (
    'import {createRuntimeDetailsComponent} from "./runtime-versions.mjs";\n'
)

# In main-*.js, lY renders the sidebar per-thread hover tooltip card.
# Anchor directly on the memoized JSX return inside lY where it builds the
# vertical list of metadata rows ([E,D,O,k,A,j,M,N,P,F]).
MAIN_TOOLTIP_DEF_ANCHOR = "function lY(e){"
MAIN_TOOLTIP_DEF_REPLACEMENT = (
    "const TrialRuntimeTooltipSummary=createRuntimeTooltipComponent(Z,Q.jsx);\n"
    "function lY(e){"
)

MAIN_TOOLTIP_CHILDREN_ANCHOR = (
    "(0,Q.jsxs)(w,{title:n.title,footer:T,children:[E,D,O,k,A,j,M,N,P,F]})"
)
MAIN_TOOLTIP_CHILDREN_REPLACEMENT = (
    "(0,Q.jsxs)(w,{title:n.title,footer:T,children:[E,D,O,k,A,j,M,N,P,F,"
    "(0,Q.jsx)(TrialRuntimeTooltipSummary,{threadId:n.id})]})"
)

# In ChatView-*.js, zF renders the Context section and iL renders the
# ordered Thread Details blocks. We render the Runtime section directly
# below the Context block (wrapping both in a fragment inside the same
# `context` slot so it always appears directly below `Context` regardless
# of upstream's saved block order).
CHAT_DETAILS_DEF_ANCHOR = "function zF(e){"
CHAT_DETAILS_DEF_REPLACEMENT = (
    "const TrialRuntimeDetailsSection=createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,_F);\n"
    "function zF(e){"
)

CHAT_DETAILS_CONTEXT_ANCHOR = (
    "context:n.context&&e.usage.contextWindow?(0,$.jsx)(zF,{usage:e.usage.contextWindow}):null,"
)
CHAT_DETAILS_CONTEXT_REPLACEMENT = (
    "context:(0,$.jsxs)($.Fragment,{children:["
    "n.context&&e.usage.contextWindow?(0,$.jsx)(zF,{usage:e.usage.contextWindow}):null,"
    "!e.draftId&&e.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:e.threadId}):null"
    "]}),"
)


def transform_main_tooltip(code: str) -> str:
    """Inject runtime version summary into the sidebar thread hover tooltip (lY)."""
    if code.count(MAIN_TOOLTIP_DEF_ANCHOR) != 1:
        raise ValueError(
            f"Expected one lY tooltip definition anchor in main bundle, found {code.count(MAIN_TOOLTIP_DEF_ANCHOR)}"
        )
    if code.count(MAIN_TOOLTIP_CHILDREN_ANCHOR) != 1:
        raise ValueError(
            f"Expected one lY tooltip children anchor in main bundle, found {code.count(MAIN_TOOLTIP_CHILDREN_ANCHOR)}"
        )
    code = code.replace(MAIN_TOOLTIP_DEF_ANCHOR, MAIN_TOOLTIP_DEF_REPLACEMENT, 1)
    code = code.replace(MAIN_TOOLTIP_CHILDREN_ANCHOR, MAIN_TOOLTIP_CHILDREN_REPLACEMENT, 1)
    return code


def transform_chat_details(code: str) -> str:
    """Inject Runtime section directly below Context in Thread Details (ChatView)."""
    if code.count(CHAT_DETAILS_DEF_ANCHOR) != 1:
        raise ValueError(
            f"Expected one zF Context definition anchor in ChatView bundle, found {code.count(CHAT_DETAILS_DEF_ANCHOR)}"
        )
    if code.count(CHAT_DETAILS_CONTEXT_ANCHOR) != 1:
        raise ValueError(
            f"Expected one Thread Details context block anchor in ChatView bundle, found {code.count(CHAT_DETAILS_CONTEXT_ANCHOR)}"
        )
    code = code.replace(CHAT_DETAILS_DEF_ANCHOR, CHAT_DETAILS_DEF_REPLACEMENT, 1)
    code = code.replace(CHAT_DETAILS_CONTEXT_ANCHOR, CHAT_DETAILS_CONTEXT_REPLACEMENT, 1)
    return code


def patch_runtime_versions(patch, add_module):
    add_module("runtime-versions.mjs", "runtime-versions.mjs")
    add_module("runtime-versions.css", "runtime-versions.css")
    patch(
        "main",
        [transform_main_tooltip],
        prefix=MAIN_IMPORTS,
    )
    patch(
        "ChatView",
        [transform_chat_details],
        prefix=CHAT_IMPORTS,
    )
