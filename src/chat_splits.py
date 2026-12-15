"""Connect the split workspace to the pinned T3 production client."""

import shutil
from pathlib import Path


def replace_once(text: str, old: str, new: str) -> str:
    if text.count(old) != 1:
        raise ValueError(f"Expected one T3 chat split anchor: {old}")
    return text.replace(old, new, 1)


def patch_main(code: str) -> str:
    """Add an "Open in new panel" submenu to the sidebar thread context menu."""
    code = 'import {openChatInPane} from "./chat-splits.mjs";\n' + code
    # BO builds the thread menu. Only the sidebar call sets trialSplit.
    code = replace_once(
        code,
        '`square-arrow-out-up-right`}]:[],',
        '`square-arrow-out-up-right`}]:[],...e.trialSplit?[{id:`trial-split`,label:`Open in new panel`,'
        'children:[{id:`trial-split:left`,label:`Left`},{id:`trial-split:right`,label:`Right`},'
        '{id:`trial-split:top`,label:`Top`},{id:`trial-split:bottom`,label:`Bottom`}]}]:[],',
    )
    # IO lists the actions that need no operate permission.
    code = replace_once(
        code,
        'function IO(e){return![`find`,',
        'function IO(e){return!e.startsWith(`trial-split:`)&&![`find`,',
    )
    code = replace_once(
        code,
        'O=await Io(()=>i.contextMenu.show(BO({canOperate:',
        'O=await Io(()=>i.contextMenu.show(BO({trialSplit:!0,canOperate:',
    )
    return replace_once(
        code,
        'IO(O.value)&&!QX([l],RO(O.value)))return;',
        'IO(O.value)&&!QX([l],RO(O.value)))return;'
        'if(O.value.startsWith(`trial-split:`)){openChatInPane(`${l.environmentId}:${l.id}`,O.value.slice(12));return}',
    )


def patch_routes(code: str) -> str:
    # x and T are React and its JSX runtime. v is useNavigate, h is
    # ThreadRouteView, and l is SidebarInset. Preserve linked prompts and modals.
    code = replace_once(
        code,
        'import{AS as _,PS as v}from"./collapsible-BqjXOvQR.js"',
        'import{AS as _,PS as v,uS as ComposerContext}from"./collapsible-BqjXOvQR.js"',
    )
    code = replace_once(
        code,
        'var T=e(o());function E()',
        'var T=e(o());'
        'const SplitWorkspace=createSplitWorkspace({React:x,jsx:T.jsx,SidebarInset:l,'
        'ThreadRouteView:h,useNavigate:v,ComposerContext});'
        'function E()',
    )
    code = replace_once(
        code,
        'i=t?(0,T.jsx)(h,{target:t,background:n}):n?(0,T.jsx)(l,{className:`h-dvh`}):(0,T.jsx)(p,{})',
        'i=(0,T.jsx)(SplitWorkspace,{target:t,modalOpen:n,'
        'fallback:t?.kind===`server`?null:t?(0,T.jsx)(h,{target:t,background:n}):'
        'n?(0,T.jsx)(l,{className:`h-dvh`}):(0,T.jsx)(p,{})})',
    )
    return 'import {createSplitWorkspace} from "./chat-splits.mjs";\n' + code


def patch_chat(code: str) -> str:
    # K5 is ThreadRouteView. Workspace views let the workspace own navigation.
    code = replace_once(code, '{target:n,background:r}=e', '{target:n,background:r,split}=e')
    code = replace_once(
        code,
        't[32]!==n.kind||t[33]!==n.threadRef?',
        't[32]!==n.kind||t[33]!==n.threadRef||t[82]!==!!split?',
    )
    code = replace_once(
        code,
        '!i&&!s&&a({to:`/`,replace:!0})',
        '!split&&!i&&!s&&a({to:`/`,replace:!0})',
    )
    code = replace_once(
        code,
        't[33]=n.threadRef,t[34]=re',
        't[33]=n.threadRef,t[34]=re,t[82]=!!split',
    )
    code = replace_once(code, 'function K5(e){let t=(0,Q.c)(82)', 'function K5(e){let t=(0,Q.c)(83)')
    code = replace_once(
        code,
        'let oe;t[72]!==i||t[73]!==G?',
        '''if(split)return (0,$.jsx)(m0,{className:"min-h-0 overflow-hidden overscroll-y-none",
        children:(0,$.jsx)(X4,{value:i||split.inactive,
        children:(0,$.jsx)(V4,{value:i||split.hidden,
        children:G??(te==="missing"||ae!==null?(0,$.jsx)(X5,{}):null)})})});
        let oe;t[72]!==i||t[73]!==G?''',
    )
    # xF is ChatView. Distinguish its nearest workspace view from an upstream
    # side chat inside that view. D is the scoped thread key.
    code = replace_once(
        code,
        'reserveTitleBarControlInset:l,forceExpandedMobileComposer:d,embedded:f}=e',
        'reserveTitleBarControlInset:l,forceExpandedMobileComposer:d,embedded:f,splitPane}=e',
    )
    code = replace_once(
        code,
        'threadId:n.threadRef.threadId,routeKind:`server`},e),t[68]',
        'threadId:n.threadRef.threadId,routeKind:`server`,splitPane:!!split},e),t[68]',
    )
    code = replace_once(code, 'qb(la,Kn,!_,Lr.terminalOpen', 'qb(la,Kn,!_&&!splitPane,Lr.terminalOpen')
    code = replace_once(
        code, 'Ef=()=>_?void 0:a2(yf)',
        'Ef=()=>_?void 0:a2(()=>{if(!splitPane||ownsSplitEvent(D,null))yf()})',
    )
    code = replace_once(
        code, 'e=null,document.querySelector(`[data-mcp-app-fullscreen]`)===null',
        'e=null,(!splitPane||ownsSplitEvent(D,document.activeElement))&&'
        'document.querySelector(`[data-mcp-app-fullscreen]`)===null',
    )
    code = replace_once(code, 'Kb(_?null:ea,we)', 'Kb(_||rd?null:ea,we,splitPane?D:null)')
    code = replace_once(code, 'function Kb(e,t){', 'function Kb(e,t,splitKey){')
    code = replace_once(
        code, 'i=e=>{if(Mf()||E_(e.target)||lp()!==null||t.current?.isModelPickerOpen())return;',
        'i=e=>{if(splitKey&&!ownsSplitEvent(splitKey,e.target)||'
        'Mf()||E_(e.target)||lp()!==null||t.current?.isModelPickerOpen())return;',
    )
    code = replace_once(code, 'bS({enabled:', 'bS({splitKey:splitPane?D:null,enabled:')
    code = replace_once(
        code, 'if(t.target instanceof Element&&t.target.closest(`[data-keybinding-capture]`))return;',
        'if(e.splitKey&&(!e.enabled||!ownsSplitEvent(e.splitKey,t.target)))return;'
        'if(t.target instanceof Element&&t.target.closest(`[data-keybinding-capture]`))return;',
    )
    code = replace_once(
        code, 'if(t.key!==`Escape`||!e.threadFindActive',
        'if(e.splitKey&&(!e.enabled||!ownsSplitEvent(e.splitKey,t.target)))return;'
        'if(t.key!==`Escape`||!e.threadFindActive',
    )
    # RA is the thread breadcrumb. n and r are the environment and thread ids,
    # o marks a server thread and Z is React. The pane controls sit left of the project icon.
    code = replace_once(
        code, 't[83]=xe):xe=t[83],xe});function zA(e)',
        't[83]=xe):xe=t[83],o?splitBreadcrumb(Z,$.jsx,xe,n+":"+r):xe});function zA(e)',
    )
    return 'import {ownsSplitEvent,splitBreadcrumb} from "./chat-splits.mjs";\n' + code


def apply_splits(dist: Path, write_changed) -> None:
    assets = dist / "assets"
    for pattern, patch in (
        ("main-*.js", patch_main),
        ("_chat-*.js", patch_routes),
        ("ChatView-*.js", patch_chat),
    ):
        path, = assets.glob(pattern)
        write_changed(path, patch(path.read_text()).rstrip())
    for name in ("chat-splits.mjs", "chat-splits.css"):
        shutil.copyfile(Path(__file__).with_name(name), assets / name)
    index = dist / "index.html"
    index.write_text(replace_once(
        index.read_text(),
        "  </head>",
        '    <link rel="stylesheet" href="/assets/chat-splits.css">\n  </head>',
    ))
