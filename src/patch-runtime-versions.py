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
    """Inject runtime version summary into the sidebar thread hover tooltip (lY in 0.1.17, MG in 0.1.19)."""
    if code.count(MAIN_TOOLTIP_DEF_ANCHOR) == 1:
        def_anchor = MAIN_TOOLTIP_DEF_ANCHOR
        def_replacement = MAIN_TOOLTIP_DEF_REPLACEMENT
    elif code.count("function MG(e){") == 1:
        def_anchor = "function MG(e){"
        def_replacement = (
            "const TrialRuntimeTooltipSummary=createRuntimeTooltipComponent(Z,Q.jsx);\n"
            "function MG(e){"
        )
    else:
        raise ValueError(
            f"Expected one tooltip definition anchor (lY or MG) in main bundle"
        )
    if code.count(MAIN_TOOLTIP_CHILDREN_ANCHOR) != 1:
        raise ValueError(
            f"Expected one tooltip children anchor in main bundle, found {code.count(MAIN_TOOLTIP_CHILDREN_ANCHOR)}"
        )
    code = code.replace(def_anchor, def_replacement, 1)
    code = code.replace(MAIN_TOOLTIP_CHILDREN_ANCHOR, MAIN_TOOLTIP_CHILDREN_REPLACEMENT, 1)
    return code


def transform_chat_details(code: str) -> str:
    """Inject Runtime section directly below Context in Thread Details (ChatView)."""
    if code.count(CHAT_DETAILS_DEF_ANCHOR) == 1 and code.count(CHAT_DETAILS_CONTEXT_ANCHOR) == 1:
        code = code.replace(CHAT_DETAILS_DEF_ANCHOR, CHAT_DETAILS_DEF_REPLACEMENT, 1)
        code = code.replace(CHAT_DETAILS_CONTEXT_ANCHOR, CHAT_DETAILS_CONTEXT_REPLACEMENT, 1)
        return code

    # 0.1.19: zF -> yF, _F -> KP, context block uses e/t
    def_0119 = "function yF(e){"
    ctx_0119 = "context:e.context&&t.usage.contextWindow?(0,$.jsx)(yF,{usage:t.usage.contextWindow}):null,"
    if code.count(def_0119) != 1 or code.count(ctx_0119) != 1:
        raise ValueError(
            "Expected one Thread Details Context anchor (zF/yF) in ChatView bundle"
        )
    if code.count("function KP(e){") != 1:
        raise ValueError(
            "Expected one Thread Details section component anchor (KP) in ChatView bundle"
        )
    code = code.replace(
        def_0119,
        f"const TrialRuntimeDetailsSection=createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,KP);\n{def_0119}",
        1,
    )
    code = code.replace(
        ctx_0119,
        "context:(0,$.jsxs)($.Fragment,{children:["
        "e.context&&t.usage.contextWindow?(0,$.jsx)(yF,{usage:t.usage.contextWindow}):null,"
        "!t.draftId&&t.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:t.threadId}):null"
        "]}),",
        1,
    )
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
