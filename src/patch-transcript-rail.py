"""Wire the Ergon v6 left scroll-rail and project-icon timeline into ReadOnlyThreadTimeline."""

import re

IMPORTS = 'import {T3TranscriptRail} from "./t3-transcript-rail.mjs";\n'

PIERRE_IMPORT_RE = re.compile(r'import\{([^}]+)\}from"(\./PierreEntryIcon-[^"]+)"')
EDITOR_LABELS_IMPORT_RE = re.compile(r'import\{([^}]+)\}from"(\./editorLabels-[^"]+)"')
OWNER_IMPORT_RE = re.compile(r'import\{([^}]+)\}from"(\./ownerWindow-[^"]+)"')
HTML_RENDER_WRAP_RE = re.compile(
    r'className:`html-preview-lane min-w-0 px-1`,children:\(0,([A-Za-z_$][\w$]*)\.jsx\)\(Hy,'
)
HTML_RENDER_WRAP_RE_0119 = re.compile(
    r'className:`html-preview-lane relative min-w-0 px-1`,children:\[([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\]'
)
MINIMAP_RENDER_RE = re.compile(
    r'let ([A-Za-z_$][\w$]*);t\[471\]!==ys\|\|t\[472\]!==mi\|\|t\[473\]!==Ni\|\|t\[474\]!==Tr\|\|t\[475\]!==_n\|\|t\[476\]!==Fs\?'
    r'\(\1=\(0,([A-Za-z_$][\w$]*)\.jsx\)\(c1,\{ref:Fi,items:Tr,hasPersistentGutter:mi,hitStrip:Ni,stripMap:_n,onWheel:ys,onSelect:Fs\}\),'
    r't\[471\]=ys,t\[472\]=mi,t\[473\]=Ni,t\[474\]=Tr,t\[475\]=_n,t\[476\]=Fs,t\[477\]=\1\):\1=t\[477\];'
)
MINIMAP_RENDER_RE_0119 = re.compile(
    r'let ([A-Za-z_$][\w$]*);t\[\d+\]!==[^?]+\?'
    r'\(\1=([A-Za-z_$][\w$]*)\?\(0,([A-Za-z_$][\w$]*)\.jsx\)\(Py,\{ref:([A-Za-z_$][\w$]*),scrollNode:\2,items:([A-Za-z_$][\w$]*),hasPersistentGutter:([A-Za-z_$][\w$]*),hitStrip:([A-Za-z_$][\w$]*),stripMap:([A-Za-z_$][\w$]*),onSelect:([^}]+)\}\):null,'
    r'[^;]+\):\1=t\[\d+\];'
)


def _inject_named_import(code: str, pattern: re.Pattern[str], symbol: str, alias: str, label: str) -> str:
    match = pattern.search(code)
    if not match:
        raise ValueError(f"Unable to locate {label} import in ReadOnlyThreadTimeline bundle")
    existing = match.group(1)
    if re.search(rf'\b{re.escape(symbol)} as {re.escape(alias)}\b', existing):
        return code
    updated = f'import{{{existing},{symbol} as {alias}}}from"{match.group(2)}"'
    return code[: match.start()] + updated + code[match.end() :]


def transform_timeline_bundle(code: str) -> str:
    """Mount T3TranscriptRail in ReadOnlyThreadTimeline and tag html-render rows."""
    is_0119 = PIERRE_IMPORT_RE.search(code) is None and EDITOR_LABELS_IMPORT_RE.search(code) is not None
    if is_0119:
        code = _inject_named_import(code, EDITOR_LABELS_IMPORT_RE, "Xm", "trialRailProjects", "editorLabels")
        code = _inject_named_import(code, EDITOR_LABELS_IMPORT_RE, "Nm", "trialRailThreads", "editorLabels")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "Aa", "trialRailFaviconCache", "ownerWindow")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "Dr", "trialRailFaviconAtom", "ownerWindow")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "pj", "trialRailAtomRegistry", "ownerWindow")
    else:
        code = _inject_named_import(code, PIERRE_IMPORT_RE, "db", "trialRailProjects", "PierreEntryIcon")
        code = _inject_named_import(code, PIERRE_IMPORT_RE, "Mb", "trialRailThreads", "PierreEntryIcon")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "qa", "trialRailFaviconCache", "ownerWindow")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "Zr", "trialRailFaviconAtom", "ownerWindow")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "aD", "trialRailAtomRegistry", "ownerWindow")

    # Tag html-render containers with attachmentId and rowId so postMessage timeline_marker
    # events from html-render iframes can be mapped back to their virtualized row.
    html_matches = list(HTML_RENDER_WRAP_RE.finditer(code))
    if len(html_matches) == 1:
        hm = html_matches[0]
        code = (
            code[: hm.start()]
            + f'className:`html-preview-lane min-w-0 px-1`,"data-html-render-row-id":n.id,"data-html-render-attachment-id":n.htmlRender.attachmentId,children:(0,{hm.group(1)}.jsx)(Hy,'
            + code[hm.end() :]
        )
    else:
        html_matches_19 = list(HTML_RENDER_WRAP_RE_0119.finditer(code))
        if len(html_matches_19) != 1:
            raise ValueError(
                f"Expected one html-preview-lane wrapper in ReadOnlyThreadTimeline, found {len(html_matches_19)}"
            )
        hm = html_matches_19[0]
        code = (
            code[: hm.start()]
            + f'className:`html-preview-lane relative min-w-0 px-1`,"data-html-render-row-id":n.id,"data-html-render-attachment-id":n.htmlRender.attachmentId,children:[{hm.group(1)},{hm.group(2)}]'
            + code[hm.end() :]
        )

    # Replace upstream minimap render with T3TranscriptRail while preserving the
    # imperative rail ref (turnNavigationRef) and React Compiler memo slot invariants.
    minimap_matches = list(MINIMAP_RENDER_RE.finditer(code))
    if len(minimap_matches) == 1:
        mm = minimap_matches[0]
        var_name = mm.group(1)
        jsx_ns = mm.group(2)
        replacement = (
            f"let {var_name}=(0,{jsx_ns}.jsx)(T3TranscriptRail,{{"
            f"React:$,jsx:{jsx_ns}.jsx,"
            f"railRef:Fi,containerRef:co,listRef:N,rows:or,"
            f'threadKey:(typeof e.displayThreadKey==="string"&&e.displayThreadKey)||(typeof e.routeThreadKey==="string"&&e.routeThreadKey)||(typeof K==="string"&&K)||"",'
            f"activeThreadEnvironmentId:e.activeThreadEnvironmentId,"
            f"projectsAtom:trialRailProjects.projectsAtom,threadShellsAtom:trialRailThreads.threadShellsAtom,"
            f"useAtomValue:sr,faviconCache:trialRailFaviconCache,"
            f"faviconAtomFamily:trialRailFaviconAtom,atomRegistry:trialRailAtomRegistry,"
            f"onBeforeJump:Wr,onWheel:ys}});"
        )
        code = code[: mm.start()] + replacement + code[mm.end() :]
        return code

    minimap_matches_19 = list(MINIMAP_RENDER_RE_0119.finditer(code))
    if len(minimap_matches_19) != 1:
        raise ValueError(
            f"Expected one minimap c1/Py render in ReadOnlyThreadTimeline, found {len(minimap_matches_19)}"
        )
    mm = minimap_matches_19[0]
    var_name = mm.group(1)
    scroll_node = mm.group(2)
    jsx_ns = mm.group(3)
    rail_ref = mm.group(4)
    # In 0.1.19, `pr` is the full row list, `j` is listRef, `W` is routeThreadKey,
    # `Ct` is useAtomValue (RM), `fi` is the scrollNode DOM element (keep a stable ref),
    # and `Xr` calls `Kr.current?.navigate({releasesFollow:!0})`.
    scroll_ref_anchor = "let[ui,di]=(0,$.useState)(null),[fi,pi]=(0,$.useState)(null),"
    if scroll_ref_anchor not in code:
        raise ValueError("Unable to locate [fi,pi] scrollNode state in ReadOnlyThreadTimeline")
    code = code.replace(
        scroll_ref_anchor,
        f"let[ui,di]=(0,$.useState)(null),[fi,pi]=(0,$.useState)(null);const trialRailContainerRef=(0,$.useRef)(null);trialRailContainerRef.current={scroll_node};let ",
        1,
    )
    minimap_matches_19 = list(MINIMAP_RENDER_RE_0119.finditer(code))
    mm = minimap_matches_19[0]
    replacement = (
        f"let {var_name}=(0,{jsx_ns}.jsx)(T3TranscriptRail,{{"
        f"React:$,jsx:{jsx_ns}.jsx,"
        f"railRef:{rail_ref},containerRef:trialRailContainerRef,listRef:j,rows:pr,"
        f'threadKey:(typeof e.displayThreadKey==="string"&&e.displayThreadKey)||(typeof e.routeThreadKey==="string"&&e.routeThreadKey)||(typeof W==="string"&&W)||"",'
        f"activeThreadEnvironmentId:e.activeThreadEnvironmentId,"
        f"projectsAtom:trialRailProjects.projectsAtom,threadShellsAtom:trialRailThreads.threadShellsAtom,"
        f"useAtomValue:Ct,faviconCache:trialRailFaviconCache,"
        f"faviconAtomFamily:trialRailFaviconAtom,atomRegistry:trialRailAtomRegistry,"
        f"onBeforeJump:Xr,onWheel:null}});"
    )
    code = code[: mm.start()] + replacement + code[mm.end() :]
    return code


def patch_transcript_rail(patch, add_module):
    add_module("transcript-rail-core.mjs", "transcript-rail-core.mjs")
    add_module("transcript-rail-view.mjs", "transcript-rail-view.mjs")
    add_module("transcript-rail.css", "transcript-rail.css")
    add_module("t3-transcript-rail.mjs", "t3-transcript-rail.mjs")

    patch("ReadOnlyThreadTimeline", [transform_timeline_bundle], prefix=IMPORTS)
