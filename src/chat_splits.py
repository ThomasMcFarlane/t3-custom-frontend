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
    # _F builds the sidebar thread menu. Only the sidebar call sets trialSplit.
    code = replace_once(
        code,
        '[...e.canPopout?[{id:`popout`,label:e.isPoppedOut?t(x(`Return to main window`)):t(x(`Pop out into window`))}]:[],',
        '[...e.canPopout?[{id:`popout`,label:e.isPoppedOut?t(x(`Return to main window`)):t(x(`Pop out into window`))}]:[],'
        '...e.trialSplit?[{id:`trial-split`,label:`Open in new panel`,'
        'children:[{id:`trial-split:left`,label:`Left`},{id:`trial-split:right`,label:`Right`},'
        '{id:`trial-split:top`,label:`Top`},{id:`trial-split:bottom`,label:`Bottom`}]}]:[],',
    )
    # oF lists the actions that need no operate permission.
    code = replace_once(
        code,
        'function oF(e){return![`find`,',
        'function oF(e){return!e.startsWith(`trial-split:`)&&![`find`,',
    )
    code = replace_once(
        code,
        'x=await a(()=>o.contextMenu.show(_F({canOperate:',
        'x=await a(()=>o.contextMenu.show(_F({trialSplit:!0,canOperate:',
    )
    return replace_once(
        code,
        'if(x._tag!==`Failure`&&x.value!==null&&(!oF(x.value)||VX([u],cF(x.value),i))){',
        'if(x._tag!==`Failure`&&x.value!==null&&(!oF(x.value)||VX([u],cF(x.value),i))){'
        'if(x.value.startsWith(`trial-split:`)){openChatInPane(`${u.environmentId}:${u.id}`,x.value.slice(12));return}',
    )


def patch_routes(code: str) -> str:
    # S and E are React and its JSX runtime. y is useNavigate, g is
    # ThreadRouteView, and d is SidebarInset. Preserve linked prompts and modals.
    code = replace_once(
        code,
        'import{dw as v,hw as y}from"./PierreEntryIcon-D4B9lXOK.js"',
        'import{Qr as ComposerContext,dw as v,hw as y}from"./PierreEntryIcon-D4B9lXOK.js"',
    )
    code = replace_once(
        code,
        'var E=e(r());function D()',
        'var E=e(r());'
        'const SplitWorkspace=createSplitWorkspace({React:S,jsx:E.jsx,SidebarInset:d,'
        'ThreadRouteView:g,useNavigate:y,ComposerContext});'
        'function D()',
    )
    code = replace_once(
        code,
        'i=t?(0,E.jsx)(g,{target:t,background:n}):n?(0,E.jsx)(d,{className:`h-dvh`}):(0,E.jsx)(u,{})',
        'i=(0,E.jsx)(SplitWorkspace,{target:t,modalOpen:n,'
        'fallback:t?.kind===`server`?null:t?(0,E.jsx)(g,{target:t,background:n}):'
        'n?(0,E.jsx)(d,{className:`h-dvh`}):(0,E.jsx)(u,{})})',
    )
    return 'import {createSplitWorkspace} from "./chat-splits.mjs";\n' + code


def patch_chat(code: str) -> str:
    # fC is ThreadRouteView. Workspace views let the workspace own navigation.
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
        't[33]=n.threadRef,t[34]=K',
        't[33]=n.threadRef,t[34]=K,t[82]=!!split',
    )
    code = replace_once(code, 'function fC(e){let t=(0,Q.c)(82)', 'function fC(e){let t=(0,Q.c)(83)')
    code = replace_once(
        code,
        'let q;t[72]!==i||t[73]!==ne?',
        '''if(split)return (0,$.jsx)(fd,{className:"min-h-0 overflow-hidden overscroll-y-none",
        children:(0,$.jsx)(Kb,{value:i||split.inactive,
        children:(0,$.jsx)(qb,{value:i||split.hidden,
        children:ne??(W==="missing"||re!==null?(0,$.jsx)(gC,{}):null)})})});
        let q;t[72]!==i||t[73]!==ne?''',
    )
    # HR is ChatView. Distinguish its nearest workspace view from an upstream
    # side chat inside that view. O is the scoped thread key.
    code = replace_once(
        code,
        'reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d}=e',
        'reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d,splitPane}=e',
    )
    code = replace_once(
        code,
        'threadId:n.threadRef.threadId,routeKind:`server`},e),t[68]',
        'threadId:n.threadRef.threadId,routeKind:`server`,splitPane:!!split},e),t[68]',
    )
    code = replace_once(code, 'B5(ia,Hn,!_,Or.terminalOpen', 'B5(ia,Hn,!_&&!splitPane,Or.terminalOpen')
    code = replace_once(
        code, 'vf=()=>_||y?void 0:Ep(mf)',
        'vf=()=>_||y?void 0:Ep(()=>{if(!splitPane||ownsSplitEvent(O,null))mf()})',
    )
    code = replace_once(
        code, 'e=null,t.querySelector(`[data-mcp-app-fullscreen]`)!==null',
        'e=null,splitPane&&!ownsSplitEvent(O,t.activeElement)||'
        't.querySelector(`[data-mcp-app-fullscreen]`)!==null',
    )
    code = replace_once(code, 'z5(_?null:Ji,we)', 'z5(_||ed?null:Ji,we,splitPane?O:null)')
    code = replace_once(code, 'function z5(e,t){', 'function z5(e,t,splitKey){')
    code = replace_once(
        code, 'if(r.current=0,Y0(i)||O3(e.target)||Sy(i.document)!==null||M0(i.document)||t.current?.isModelPickerOpen())return;',
        'if(r.current=0,splitKey&&!ownsSplitEvent(splitKey,e.target)||'
        'Y0(i)||O3(e.target)||Sy(i.document)!==null||M0(i.document)||t.current?.isModelPickerOpen())return;',
    )
    code = replace_once(code, 'xT({enabled:', 'xT({splitKey:splitPane?O:null,enabled:')
    code = replace_once(
        code, 'if(Wc(t.target)&&t.target.closest(`[data-keybinding-capture]`))return;',
        'if(e.splitKey&&(!e.enabled||!ownsSplitEvent(e.splitKey,t.target)))return;'
        'if(Wc(t.target)&&t.target.closest(`[data-keybinding-capture]`))return;',
    )
    code = replace_once(
        code, 'if(t.key!==`Escape`||!n&&!e.enabled',
        'if(e.splitKey&&(!e.enabled||!ownsSplitEvent(e.splitKey,t.target)))return;'
        'if(t.key!==`Escape`||!n&&!e.enabled',
    )
    # Mount the generic pinned-above-composer widget slot directly above the composer
    # inside ChatView's Xv memo block, extending HR's React Compiler cache so thread
    # and project metadata updates always invalidate Xv cleanly.
    code = replace_once(
        code,
        'function HR(e){let t=(0,Q.c)(901)',
        'function HR(e){let t=(0,Q.c)(907)',
    )
    code = replace_once(
        code,
        't[779]!==Tu||t[780]!==jv||t[781]!==Mv||t[782]!==qv?'
        '(Xv=(0,$.jsxs)(`div`,{ref:Tu,className:`relative z-10`,style:jv,children:[Mv,qv,Yv]}),'
        't[779]=Tu,t[780]=jv,t[781]=Mv,t[782]=qv,t[783]=Xv):Xv=t[783]',
        't[779]!==Tu||t[780]!==jv||t[781]!==Mv||t[782]!==qv||'
        't[901]!==O||t[902]!==a||t[903]!==o||t[904]!==ys||t[905]!==po||t[906]!==qr?'
        '(Xv=(0,$.jsxs)(`div`,{ref:Tu,className:`relative z-10`,style:jv,children:['
        '(0,$.jsx)(ComposerWidgetSlot,{React:Z,jsx:$.jsx,chatKey:O,environmentId:a,threadId:o,'
        'workspacePath:ys??qr?.worktreePath??po?.workspaceRoot??null,'
        'projectKey:po?.repositoryIdentity?.nameWithOwner??po?.repositoryIdentity?.slug??null,'
        'projectName:po?.title??null,threadTitle:qr?.title??null}),'
        '(0,$.jsx)(RightPanelHost,{React:Z,jsx:$.jsx,chatKey:O,environmentId:a,threadId:o,'
        'workspacePath:ys??qr?.worktreePath??po?.workspaceRoot??null,'
        'projectKey:po?.repositoryIdentity?.nameWithOwner??po?.repositoryIdentity?.slug??null,'
        'projectName:po?.title??null,threadTitle:qr?.title??null}),Mv,qv,Yv]}),'
        't[779]=Tu,t[780]=jv,t[781]=Mv,t[782]=qv,'
        't[901]=O,t[902]=a,t[903]=o,t[904]=ys,t[905]=po,t[906]=qr,t[783]=Xv):Xv=t[783]',
    )
    # tP is the thread breadcrumb. n and r are the environment and thread ids,
    # o marks a server thread and Z is React. The pane controls sit left of the project icon.
    code = replace_once(
        code, 't[101]=we):we=t[101],we});function nP(e)',
        't[101]=we):we=t[101],o?splitBreadcrumb(Z,$.jsx,we,n+":"+r):we});function nP(e)',
    )
    return (
        'import {ownsSplitEvent,splitBreadcrumb} from "./chat-splits.mjs";\n'
        'import {ComposerWidgetSlot} from "./composer-widget-slot.mjs";\n'
        'import {RightPanelHost} from "./right-panel-slot.mjs";\n'
        + code
    )


def apply_splits(dist: Path, write_changed) -> None:
    assets = dist / "assets"
    for pattern, patch in (
        ("main-*.js", patch_main),
        ("_chat-*.js", patch_routes),
        ("ChatView-*.js", patch_chat),
    ):
        path, = assets.glob(pattern)
        write_changed(path, patch(path.read_text()).rstrip())
    for name in (
        "chat-splits.mjs",
        "chat-splits.css",
        "reply-chips.css",
        "composer-widget-slot.mjs",
        "composer-widget-slot.css",
        "right-panel-slot.mjs",
        "right-panel-slot.css",
        "momento-bridge.mjs",
        "t3-composer-bridge.mjs",
        "widget-attention.mjs",
    ):
        shutil.copyfile(Path(__file__).with_name(name), assets / name)
    index = dist / "index.html"
    index.write_text(replace_once(
        index.read_text(),
        "  </head>",
        '    <link rel="stylesheet" href="/assets/chat-splits.css">\n'
        '    <link rel="stylesheet" href="/assets/reply-chips.css">\n'
        '    <link rel="stylesheet" href="/assets/composer-widget-slot.css">\n'
        '    <link rel="stylesheet" href="/assets/right-panel-slot.css">\n'
        '    <link rel="stylesheet" href="/assets/reload-guard.css">\n'
        '    <link rel="stylesheet" href="/assets/transcript-rail.css">\n'
        '  </head>',
    ))
