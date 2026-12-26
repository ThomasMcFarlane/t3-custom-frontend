"""Connect the split workspace to the pinned T3 production client."""

import re
import shutil
from pathlib import Path

PIERRE_IMPORT_RE = re.compile(r'import\{([^}]+)\}from"(\./(?:PierreEntryIcon|editorLabels)-[^"]+)"')
OWNER_IMPORT_RE = re.compile(r'import\{([^}]+)\}from"(\./ownerWindow-[^"]+)"')


def _inject_named_import(code: str, pattern: re.Pattern[str], symbol: str, alias: str, label: str) -> str:
    match = pattern.search(code)
    if not match:
        raise ValueError(f"Unable to locate {label} import in ChatView bundle")
    existing = match.group(1)
    if re.search(rf'\b{re.escape(symbol)} as {re.escape(alias)}\b', existing):
        return code
    updated = f'import{{{existing},{symbol} as {alias}}}from"{match.group(2)}"'
    return code[: match.start()] + updated + code[match.end() :]


def replace_once(text: str, old: str, new: str) -> str:
    if text.count(old) != 1:
        raise ValueError(f"Expected one T3 chat split anchor: {old}")
    return text.replace(old, new, 1)


def patch_main(code: str) -> str:
    """Add an "Open in new panel" submenu to the sidebar thread context menu."""
    code = 'import {findSplitFocusPane,openChatInPane} from "./chat-splits.mjs";\n' + code
    if 'function oF(e){return![`find`,' in code:
        # 0.1.17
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
        code = replace_once(
            code,
            'if(x._tag!==`Failure`&&x.value!==null&&(!oF(x.value)||VX([u],cF(x.value),i))){',
            'if(x._tag!==`Failure`&&x.value!==null&&(!oF(x.value)||VX([u],cF(x.value),i))){'
            'if(x.value.startsWith(`trial-split:`)){openChatInPane(`${u.environmentId}:${u.id}`,x.value.slice(12));return}',
        )
    else:
        # 0.1.19
        code = replace_once(
            code,
            '[...e.canPopout?[{id:`popout`,label:e.isPoppedOut?t(q(`Return to main window`)):t(q(`Pop out into window`))}]:[],',
            '[...e.canPopout?[{id:`popout`,label:e.isPoppedOut?t(q(`Return to main window`)):t(q(`Pop out into window`))}]:[],'
            '...e.trialSplit?[{id:`trial-split`,label:`Open in new panel`,'
            'children:[{id:`trial-split:left`,label:`Left`},{id:`trial-split:right`,label:`Right`},'
            '{id:`trial-split:top`,label:`Top`},{id:`trial-split:bottom`,label:`Bottom`}]}]:[],',
        )
        code = replace_once(
            code,
            'function B5(e){return![`find`,',
            'function B5(e){return!e.startsWith(`trial-split:`)&&![`find`,',
        )
        code = replace_once(
            code,
            'b=await zi(()=>a.contextMenu.show(nne({canOperate:',
            'b=await zi(()=>a.contextMenu.show(nne({trialSplit:!0,canOperate:',
        )
        code = replace_once(
            code,
            'if(b._tag!==`Failure`&&b.value!==null&&(!B5(b.value)||nQ([l],H5(b.value),i))){',
            'if(b._tag!==`Failure`&&b.value!==null&&(!B5(b.value)||nQ([l],H5(b.value),i))){'
            'if(b.value.startsWith(`trial-split:`)){openChatInPane(`${l.environmentId}:${l.id}`,b.value.slice(12));return}',
        )
    # Reopen Closed Tab (b_e): restore custom-panel surfaces via openCustomPanel
    # instead of falling through to n.open(r, i.kind) which crashes on unknown kinds.
    code = replace_once(
        code,
        'case`workflow-run`:return!1;default:n.open(r,i.kind)',
        'case`workflow-run`:return!1;case`custom-panel`:n.openCustomPanel(r,{id:i.panelId,title:i.title});break;default:n.open(r,i.kind)',
    )
    # Scope offcanvas sidebar close focus restore (wie) to the active split pane
    # so closing the sidebar does not steal focus back to the top-left pane.
    return replace_once(
        code,
        'e&&t&&Array.from(t.querySelectorAll(`[data-sidebar="trigger"]`)).find(t=>!e.contains(t))?.focus({preventScroll:!0})',
        'e&&t&&((()=>{let p=findSplitFocusPane(document);return p&&Array.from(p.querySelectorAll(`[data-sidebar="trigger"]`)).find(n=>!e.contains(n))})()??Array.from(t.querySelectorAll(`[data-sidebar="trigger"]`)).find(t=>!e.contains(t)))?.focus({preventScroll:!0})',
    )


def patch_routes(code: str) -> str:
    # S and E are React and its JSX runtime. y is useNavigate, g is
    # ThreadRouteView, and d is SidebarInset. Preserve linked prompts and modals.
    if 'PierreEntryIcon-D4B9lXOK.js' in code:
        # 0.1.17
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
            'fallback:t?.kind===`server`||t?.kind===`draft`?null:t?(0,E.jsx)(g,{target:t,background:n}):'
            'n?(0,E.jsx)(d,{className:`h-dvh`}):(0,E.jsx)(u,{})})',
        )
    else:
        # 0.1.19
        code = _inject_named_import(code, PIERRE_IMPORT_RE, "gt", "ComposerContext", "editorLabels")
        code = replace_once(
            code,
            'var E=e(r());function D()',
            'var E=e(r());'
            'const SplitWorkspace=createSplitWorkspace({React:S,jsx:E.jsx,SidebarInset:d,'
            'ThreadRouteView:g,useNavigate:v,ComposerContext});'
            'function D()',
        )
        code = replace_once(
            code,
            'i=t?(0,E.jsx)(g,{target:t,background:n}):n?(0,E.jsx)(d,{className:`h-dvh`}):(0,E.jsx)(m,{})',
            'i=(0,E.jsx)(SplitWorkspace,{target:t,modalOpen:n,'
            'fallback:t?.kind===`server`||t?.kind===`draft`?null:t?(0,E.jsx)(g,{target:t,background:n}):'
            'n?(0,E.jsx)(d,{className:`h-dvh`}):(0,E.jsx)(m,{})})',
        )
    return 'import {createSplitWorkspace} from "./chat-splits.mjs";\n' + code


def patch_right_panel_store(code: str) -> str:
    """Register `custom-panel` surfaces in T3's native right-panel Zustand store and voice transcript routing."""
    code = (
        'import {findSplitFocusPane,isInSplitFocusScope} from "./chat-splits.mjs";\n'
        'import {beginActiveVoiceSession,endActiveVoiceSession,hasActiveVoiceSessionTarget,notifyActiveVoiceSessionState,routeActiveVoiceTranscript,updateActiveVoiceActivity}'
        ' from "./voice-dock.mjs";\n'
        + code
    )
    is_0117 = 'Lg=[`diff`,`files`,`file`,`preview`,`device`,`terminal`,`pull-request`,`pull-requests`,`subagents`,`issue`,`thread`,`linked-thread`,`workflow-run`]' in code
    if is_0117:
        code = replace_once(
            code,
            'Lg=[`diff`,`files`,`file`,`preview`,`device`,`terminal`,`pull-request`,`pull-requests`,`subagents`,`issue`,`thread`,`linked-thread`,`workflow-run`]',
            'Lg=[`diff`,`files`,`file`,`preview`,`device`,`terminal`,`pull-request`,`pull-requests`,`subagents`,`issue`,`thread`,`linked-thread`,`workflow-run`,`custom-panel`]',
        )
    else:
        code = replace_once(
            code,
            'm0=[`diff`,`files`,`file`,`preview`,`device`,`terminal`,`pull-request`,`pull-requests`,`subagents`,`issue`,`thread`,`linked-thread`,`workflow-run`]',
            'm0=[`diff`,`files`,`file`,`preview`,`device`,`terminal`,`pull-request`,`pull-requests`,`subagents`,`issue`,`thread`,`linked-thread`,`workflow-run`,`custom-panel`]',
        )
    code = replace_once(
        code,
        'if(e.kind!==`terminal`)return[e];',
        'if(e.kind===`custom-panel`){'
        'if(typeof e.panelId!=`string`||!e.panelId||typeof e.title!=`string`||!e.title)return[];'
        'return[{id:`custom-panel:${e.panelId}`,kind:`custom-panel`,panelId:e.panelId,title:e.title,...(typeof e.iconUrl==`string`&&e.iconUrl?{iconUrl:e.iconUrl}:{}),...(typeof e.url==`string`&&e.url?{url:e.url}:{})}]'
        '}'
        'if(e.kind!==`terminal`)return[e];',
    )
    if is_0117:
        code = replace_once(
            code,
            'openThread:(t,n)=>e(e=>m_(t).threadId===n?e:h_(e,W(t),e=>s_(e,Rg(n)))),',
            'openThread:(t,n)=>e(e=>m_(t).threadId===n?e:h_(e,W(t),e=>s_(e,Rg(n)))),'
            'openCustomPanel:(t,n)=>e(e=>!n||typeof n.id!=`string`||!n.id?e:'
            'h_(e,W(t),e=>s_(e,{id:`custom-panel:${n.id}`,kind:`custom-panel`,panelId:n.id,title:n.title||n.id,...(typeof n.iconUrl==`string`&&n.iconUrl?{iconUrl:n.iconUrl}:{}),...(typeof n.url==`string`&&n.url?{url:n.url}:{})}))),'
        )
        # Bind the active widget target (if any) to the voice session at start, force
        # transcription instead of raw-audio attachment when a widget target is bound,
        # route transcripts scoped to the session's ownerKey/chatKey, and emit a clean
        # t3:voice_state end signal on cancel, error, or empty/no-speech termination.
        code = replace_once(
            code,
            'if(this.transcriptionAbortController=r,this.recordingHandler=this.dependencies.getRecordingHandler?.()??null,',
            'if(this.transcriptionAbortController=r,beginActiveVoiceSession(e.ownerKey)?(this.recordingHandler=null,this.retryRecording&&(this.retryRecording=null,this.deleteOwnedRecordings())):this.recordingHandler=this.dependencies.getRecordingHandler?.()??null,',
        )
        code = replace_once(
            code,
            'if(this.recordingHandler&&i&&this.transcriptionAbortController){',
            'if(this.recordingHandler&&!hasActiveVoiceSessionTarget(this.capturedDraft?.ownerKey)&&i&&this.transcriptionAbortController){',
        )
        code = replace_once(
            code,
            'let u=s.trim()?this.dependencies.waitForDraft?.(a):void 0;if(u&&(await u,!this.isCurrent(n)))return;',
            'if(s.trim()&&routeActiveVoiceTranscript(s,{chatKey:o.ownerKey,final:!0})){endActiveVoiceSession(o.ownerKey,{phase:`idle`,reason:`completed`});this.setState(vI);return}'
            'let u=s.trim()?this.dependencies.waitForDraft?.(a):void 0;if(u&&(await u,!this.isCurrent(n)))return;',
        )
        code = replace_once(
            code,
            'getRecordingHandler:()=>{let e=this.target,t=e?.attachRecording;return!e||!t?null:async(n,r)=>{',
            'getRecordingHandler:()=>{let e=this.target,t=e?.attachRecording;return!e||!t||hasActiveVoiceSessionTarget(e.ownerKey)?null:async(n,r)=>{',
        )
        code = replace_once(
            code,
            'onLevel:e=>{this.levelHistory.copyWithin(0,1),this.levelHistory[511]=e;for(let e of this.levelListeners)e();this.publishActivity({...this.activity,level:e,levels:this.activity.levels+1})}',
            'onLevel:e=>{this.levelHistory.copyWithin(0,1),this.levelHistory[511]=e;for(let e of this.levelListeners)e();this.disposed||updateActiveVoiceActivity(this.target?.ownerKey??null,{level:e});this.publishActivity({...this.activity,level:e,levels:this.activity.levels+1})}',
        )
        code = replace_once(
            code,
            'onText:e=>{this.disposed||this.publishActivity({...this.activity,preview:e})}',
            'onText:e=>{this.disposed||(routeActiveVoiceTranscript(e,{chatKey:this.target?.ownerKey??null,final:!1}),updateActiveVoiceActivity(this.target?.ownerKey??null,{transcript:e}),this.publishActivity({...this.activity,preview:e}))}',
        )
        code = replace_once(
            code,
            'if(e.phase!==`recording`&&e.phase!==`transcribing`&&this.publishActivity(TR),e.phase===`error`)this.pendingSubmission=null;else if(e.phase===`idle`&&this.pendingSubmission!==null){let e=this.pendingSubmission;this.pendingSubmission=null,e.text!==void 0&&e.submit(e.text)}',
            'if(e.phase!==`recording`&&e.phase!==`transcribing`&&(updateActiveVoiceActivity(this.target?.ownerKey??null,{transcript:null,level:null}),this.publishActivity(TR)),e.phase===`recording`)notifyActiveVoiceSessionState(this.target?.ownerKey??null,{phase:`listening`});else if(e.phase===`error`){endActiveVoiceSession(this.target?.ownerKey??null,{phase:`idle`,reason:e.errorCode===`no-speech`?`no-speech`:`error`,errorCode:e.errorCode??null,error:e.error??null});this.pendingSubmission=null}else if(e.phase===`idle`){endActiveVoiceSession(this.target?.ownerKey??null,{phase:`idle`,reason:`cancelled`});if(this.pendingSubmission!==null){let e=this.pendingSubmission;this.pendingSubmission=null,e.text!==void 0&&e.submit(e.text)}}',
        )
        # Scope workspace focus manager (IB/VB) to the target or active split pane so
        # opening panels, closing popovers, or blur-to-body recovery never resets
        # focus to the first (top-left) split pane in DOM order.
        code = replace_once(
            code,
            'u=(t,n=!0,r,i=!1)=>{let a=Array.from(e.querySelectorAll(TB)).filter(jB),',
            'u=(t,n=!0,r,i=!1,scopeHint)=>{let scopePane=findSplitFocusPane(e,scopeHint),a=Array.from(e.querySelectorAll(TB)).filter(el=>jB(el)&&isInSplitFocusScope(el,scopePane)),',
        )
        code = replace_once(
            code,
            'c=e=>e.closest(`[data-side-chat-pane]`)===s,',
            'c=el=>el.closest(`[data-side-chat-pane]`)===s&&isInSplitFocusScope(el,findSplitFocusPane(e)),',
        )
        code = replace_once(
            code,
            'o&&(_?l(_,!0,!0,!0):u(o,!0,void 0,!0))||(r&&jB(r)&&r.focus({preventScroll:!0}),e.activeElement!==r&&u(`content`))',
            'o&&(_&&isInSplitFocusScope(_,findSplitFocusPane(e))?l(_,!0,!0,!0):u(o,!0,void 0,!0))||(r&&isInSplitFocusScope(r,findSplitFocusPane(e))&&jB(r)&&r.focus({preventScroll:!0}),e.activeElement!==r&&u(`content`))',
        )
        code = replace_once(
            code,
            'p&&u(p.area,p.restore,p.selector)&&y()',
            'p&&u(p.area,p.restore,p.selector,!1,p.chatKey)&&y()',
        )
        code = replace_once(
            code,
            'WB({area:`panel`},(e?Pi(e):void 0)?.document)',
            'WB({area:`panel`,chatKey:n},(e?Pi(e):void 0)?.document)',
        )
    else:
        # 0.1.19
        code = replace_once(
            code,
            'openThread:(t,n)=>e(e=>G0(t).threadId===n?e:$0(e,B(t),e=>R0(e,h0(n)))),',
            'openThread:(t,n)=>e(e=>G0(t).threadId===n?e:$0(e,B(t),e=>R0(e,h0(n)))),'
            'openCustomPanel:(t,n)=>e(e=>!n||typeof n.id!=`string`||!n.id?e:'
            '$0(e,B(t),e=>R0(e,{id:`custom-panel:${n.id}`,kind:`custom-panel`,panelId:n.id,title:n.title||n.id,...(typeof n.iconUrl==`string`&&n.iconUrl?{iconUrl:n.iconUrl}:{}),...(typeof n.url==`string`&&n.url?{url:n.url}:{})}))),'
        )
        code = replace_once(
            code,
            'if(this.transcriptionAbortController=r,this.recordingHandler=this.dependencies.getRecordingHandler?.()??null,',
            'if(this.transcriptionAbortController=r,beginActiveVoiceSession(e.ownerKey)?(this.recordingHandler=null,this.retryRecording&&(this.retryRecording=null,this.deleteOwnedRecordings())):this.recordingHandler=this.dependencies.getRecordingHandler?.()??null,',
        )
        code = replace_once(
            code,
            'if(this.recordingHandler&&o&&this.transcriptionAbortController){',
            'if(this.recordingHandler&&!hasActiveVoiceSessionTarget(this.capturedDraft?.ownerKey)&&o&&this.transcriptionAbortController){',
        )
        code = replace_once(
            code,
            'let p=l.trim()?this.dependencies.waitForDraft?.(s):void 0;if(p&&(await p,!this.isCurrent(n)))return;',
            'if(l.trim()&&routeActiveVoiceTranscript(l,{chatKey:c.ownerKey,final:!0})){endActiveVoiceSession(c.ownerKey,{phase:`idle`,reason:`completed`});this.setState(zV);return}'
            'let p=l.trim()?this.dependencies.waitForDraft?.(s):void 0;if(p&&(await p,!this.isCurrent(n)))return;',
        )
        code = replace_once(
            code,
            'getRecordingHandler:()=>{let e=this.target,t=e?.attachRecording;return!e||!t?null:async(n,r)=>{',
            'getRecordingHandler:()=>{let e=this.target,t=e?.attachRecording;return!e||!t||hasActiveVoiceSessionTarget(e.ownerKey)?null:async(n,r)=>{',
        )
        code = replace_once(
            code,
            'onLevel:e=>{this.levelHistory.copyWithin(0,1),this.levelHistory[511]=e;for(let e of this.levelListeners)e();this.publishActivity({...this.activity,level:e,levels:this.activity.levels+1})}',
            'onLevel:e=>{this.levelHistory.copyWithin(0,1),this.levelHistory[511]=e;for(let e of this.levelListeners)e();this.disposed||updateActiveVoiceActivity(this.target?.ownerKey??null,{level:e});this.publishActivity({...this.activity,level:e,levels:this.activity.levels+1})}',
        )
        code = replace_once(
            code,
            'onText:e=>{this.disposed||this.publishActivity({...this.activity,preview:e})}',
            'onText:e=>{this.disposed||(routeActiveVoiceTranscript(e,{chatKey:this.target?.ownerKey??null,final:!1}),updateActiveVoiceActivity(this.target?.ownerKey??null,{transcript:e}),this.publishActivity({...this.activity,preview:e}))}',
        )
        code = replace_once(
            code,
            'if(e.phase!==`recording`&&e.phase!==`transcribing`&&this.publishActivity(YU),e.phase===`error`)this.pendingSubmission=null;else if(e.phase===`idle`&&this.pendingSubmission!==null){let e=this.pendingSubmission;this.pendingSubmission=null,e.text!==void 0&&e.submit(e.text)}',
            'if(e.phase!==`recording`&&e.phase!==`transcribing`&&(updateActiveVoiceActivity(this.target?.ownerKey??null,{transcript:null,level:null}),this.publishActivity(YU)),e.phase===`recording`)notifyActiveVoiceSessionState(this.target?.ownerKey??null,{phase:`listening`});else if(e.phase===`error`){endActiveVoiceSession(this.target?.ownerKey??null,{phase:`idle`,reason:e.errorCode===`no-speech`?`no-speech`:`error`,errorCode:e.errorCode??null,error:e.error??null});this.pendingSubmission=null}else if(e.phase===`idle`){endActiveVoiceSession(this.target?.ownerKey??null,{phase:`idle`,reason:`cancelled`});if(this.pendingSubmission!==null){let e=this.pendingSubmission;this.pendingSubmission=null,e.text!==void 0&&e.submit(e.text)}}',
        )
        code = replace_once(
            code,
            'f=(t,n=!0,r,i=!1)=>{let a=Array.from(e.querySelectorAll(DW)).filter(NW),',
            'f=(t,n=!0,r,i=!1,scopeHint)=>{let scopePane=findSplitFocusPane(e,scopeHint),a=Array.from(e.querySelectorAll(DW)).filter(el=>NW(el)&&isInSplitFocusScope(el,scopePane)),',
        )
        code = replace_once(
            code,
            'u=e=>e.closest(`[data-side-chat-pane]`)===s,',
            'u=el=>el.closest(`[data-side-chat-pane]`)===s&&isInSplitFocusScope(el,findSplitFocusPane(e)),',
        )
        code = replace_once(
            code,
            'o&&(b?d(b,!0,!0,!0):f(o,!0,void 0,!0))||(r&&NW(r)&&r.focus({preventScroll:!0}),e.activeElement!==r&&f(`content`))',
            'o&&(b&&isInSplitFocusScope(b,findSplitFocusPane(e))?d(b,!0,!0,!0):f(o,!0,void 0,!0))||(r&&isInSplitFocusScope(r,findSplitFocusPane(e))&&NW(r)&&r.focus({preventScroll:!0}),e.activeElement!==r&&f(`content`))',
        )
        code = replace_once(
            code,
            'h&&f(h.area,h.restore,h.selector)&&x()',
            'h&&f(h.area,h.restore,h.selector,!1,h.chatKey)&&x()',
        )
        code = replace_once(
            code,
            'KW({area:`panel`},(e?dd(e):void 0)?.document)',
            'KW({area:`panel`,chatKey:n},(e?dd(e):void 0)?.document)',
        )
    return code


def patch_right_panel_tabs(code: str) -> str:
    """Expose configured custom right panels natively in T3's 'Open a surface' picker, '+' menu, and tab bar."""
    code = (
        'import {findSplitScopedSelector} from "./chat-splits.mjs";\n'
        'import {createRightPanelSurfaceIcon,getRightPanelIconComponent} from "./right-panel-slot.mjs";\n'
        + code
    )
    # Scope right-panel unmount focus restore (yt) to the panel's own or active
    # split pane instead of document.querySelector (which always picks top-left).
    code = replace_once(
        code,
        'let r=n.querySelector(`[data-right-panel-toggle]`);',
        'let r=findSplitScopedSelector(n,`[data-right-panel-toggle]`,e);',
    )
    is_0117 = 'function bn(e){let n=(0,Z.c)(179),' in code
    if is_0117:
        code = replace_once(
            code,
            'var X=e(f(),1),',
            'var X=e(f(),1),TrialCustomPanelIcon=createRightPanelSurfaceIcon(X.jsxs,X.jsx),',
        )
        code = replace_once(
            code,
            'return e.find(e=>e.available&&e.shortcut.toLowerCase()===n)??null',
            'return e.find(e=>e.available&&e.shortcut&&e.shortcut.toLowerCase()===n)??null',
        )
        code = replace_once(
            code,
            't[0]===e.shortcut?o=t[1]:(o=(0,X.jsx)(c,{children:e.shortcut}),t[0]=e.shortcut,t[1]=o);',
            't[0]===e.shortcut?o=t[1]:(o=e.shortcut?(0,X.jsx)(c,{children:e.shortcut}):null,t[0]=e.shortcut,t[1]=o);',
        )
        code = replace_once(
            code,
            'disabled:a,"aria-keyshortcuts":e.shortcut,children:[e.children,o]',
            'disabled:a,"aria-keyshortcuts":e.shortcut||void 0,children:[e.children,o]',
        )
        code = replace_once(
            code,
            '...e.onAddSideChat?[{label:t(`Side chat`),description:t(`Ask a side question while this thread keeps working.`),icon:de,shortcut:`S`,available:e.sideChatAvailable&&!e.sideChatDisabledReason,disabledReason:e.sideChatDisabledReason??o($.sideChat),onClick:e.onAddSideChat}]:[]]',
            '...e.onAddSideChat?[{label:t(`Side chat`),description:t(`Ask a side question while this thread keeps working.`),icon:de,shortcut:`S`,available:e.sideChatAvailable&&!e.sideChatDisabledReason,disabledReason:e.sideChatDisabledReason??o($.sideChat),onClick:e.onAddSideChat}]:[],'
            '...Array.isArray(e.customPanels)?e.customPanels.map(p=>({menuKey:`custom-panel:${p.id}`,isCustomPanel:!0,label:p.title,description:`Open ${p.title}`,icon:getRightPanelIconComponent(X.jsxs,X.jsx,p),shortcut:p.shortcut??``,available:!0,onClick:()=>e.onAddCustomPanel?.(p)})):[]]',
        )
        code = replace_once(
            code,
            'className:i(`min-w-0 flex-1 truncate`,t.label===`Browser`&&e.browserProfiles.length>1&&`pr-7`)',
            'className:i(`min-w-0 flex-1 truncate`,!t.isCustomPanel&&t.label===`Browser`&&e.browserProfiles.length>1&&`pr-7`)',
        )
        code = replace_once(
            code,
            '(0,X.jsx)(nt,{children:t.shortcut})]}),t.label===`Browser`',
            't.shortcut?(0,X.jsx)(nt,{children:t.shortcut}):null]}),!t.isCustomPanel&&t.label===`Browser`',
        )
        code = replace_once(
            code,
            '):null]},t.label):(0,X.jsx)(Kt,',
            '):null]},t.menuKey??t.label):(0,X.jsx)(Kt,',
        )
        code = replace_once(
            code,
            'children:t.shortcut})]})},t.label)),A;',
            'children:t.shortcut})]})},t.menuKey??t.label)),A;',
        )
        code = replace_once(
            code,
            'case`subagents`:return i(t(`Subagents`));',
            'case`subagents`:return i(t(`Subagents`));case`custom-panel`:return e.title;',
        )
        code = replace_once(
            code,
            'case`diff`:{let e;return t[3]===Symbol.for(`react.memo_cache_sentinel`)?(e=(0,X.jsx)(Je,{className:`size-3 shrink-0`}),t[3]=e):e=t[3],e}',
            'case`custom-panel`:return(0,X.jsx)(TrialCustomPanelIcon,{className:`size-3 shrink-0`,panel:e});'
            'case`diff`:{let e;return t[3]===Symbol.for(`react.memo_cache_sentinel`)?(e=(0,X.jsx)(Je,{className:`size-3 shrink-0`}),t[3]=e):e=t[3],e}',
        )
        code = replace_once(
            code,
            'function bn(e){let n=(0,Z.c)(179),',
            'function bn(e){let n=(0,Z.c)(181),',
        )
        code = replace_once(
            code,
            '...l.onAddSideChat?[{label:t(`Side chat`),icon:de,shortcut:`S`,available:l.sideChatAvailable===!0&&!l.sideChatDisabledReason,disabledReason:l.sideChatDisabledReason??m(It.sideChat),onClick:l.onAddSideChat}]:[]]',
            '...l.onAddSideChat?[{label:t(`Side chat`),icon:de,shortcut:`S`,available:l.sideChatAvailable===!0&&!l.sideChatDisabledReason,disabledReason:l.sideChatDisabledReason??m(It.sideChat),onClick:l.onAddSideChat}]:[],'
            '...Array.isArray(l.customPanels)?l.customPanels.map(p=>({menuKey:`custom-panel:${p.id}`,isCustomPanel:!0,label:p.title,icon:getRightPanelIconComponent(X.jsxs,X.jsx,p),shortcut:p.shortcut??``,available:!0,onClick:()=>l.onAddCustomPanel?.(p)})):[]]',
        )
        code = replace_once(
            code,
            'let t=e.icon;return e.label===`Browser`&&e.available?',
            'let t=e.icon;return!e.isCustomPanel&&e.label===`Browser`&&e.available?',
        )
        code = replace_once(
            code,
            '},e.label):(0,X.jsxs)(qt,',
            '},e.menuKey??e.label):(0,X.jsxs)(qt,',
        )
        code = replace_once(
            code,
            'children:[(0,X.jsx)(t,{}),m(e.label)]},e.label)})',
            'children:[(0,X.jsx)(t,{}),m(e.label)]},e.menuKey??e.label)})',
        )
        code = replace_once(
            code,
            'n[159]!==l.subagentsAvailable||n[160]!==l.terminalAvailable?(Zt=l.activeSurfaceId===null?(0,X.jsx)(Jt,{',
            'n[159]!==l.subagentsAvailable||n[160]!==l.terminalAvailable||n[179]!==l.customPanels||n[180]!==l.onAddCustomPanel?'
            '(Zt=l.activeSurfaceId===null?(0,X.jsx)(Jt,{customPanels:l.customPanels,onAddCustomPanel:l.onAddCustomPanel,',
        )
        code = replace_once(
            code,
            'n[159]=l.subagentsAvailable,n[160]=l.terminalAvailable,n[161]=Zt):Zt=n[161]',
            'n[159]=l.subagentsAvailable,n[160]=l.terminalAvailable,n[179]=l.customPanels,n[180]=l.onAddCustomPanel,n[161]=Zt):Zt=n[161]',
        )
    else:
        # 0.1.19
        code = replace_once(
            code,
            'var Z=e(S(),1),',
            'var Z=e(S(),1),TrialCustomPanelIcon=createRightPanelSurfaceIcon(Z.jsxs,Z.jsx),',
        )
        code = replace_once(
            code,
            'return e.find(e=>e.available&&e.shortcut.toLowerCase()===n)??null',
            'return e.find(e=>e.available&&e.shortcut&&e.shortcut.toLowerCase()===n)??null',
        )
        code = replace_once(
            code,
            't[0]===e.shortcut?o=t[1]:(o=(0,Z.jsx)(h,{children:e.shortcut}),t[0]=e.shortcut,t[1]=o);',
            't[0]===e.shortcut?o=t[1]:(o=e.shortcut?(0,Z.jsx)(h,{children:e.shortcut}):null,t[0]=e.shortcut,t[1]=o);',
        )
        code = replace_once(
            code,
            'disabled:a,"aria-keyshortcuts":e.shortcut,children:[e.children,o]',
            'disabled:a,"aria-keyshortcuts":e.shortcut||void 0,children:[e.children,o]',
        )
        code = replace_once(
            code,
            '...e.onAddSideChat?[{label:w(`Side chat`),description:w(`Ask a side question while this thread keeps working.`),icon:G,shortcut:`S`,available:e.sideChatAvailable&&!e.sideChatDisabledReason,disabledReason:e.sideChatDisabledReason??i(Gt.sideChat),onClick:e.onAddSideChat}]:[]]',
            '...e.onAddSideChat?[{label:w(`Side chat`),description:w(`Ask a side question while this thread keeps working.`),icon:G,shortcut:`S`,available:e.sideChatAvailable&&!e.sideChatDisabledReason,disabledReason:e.sideChatDisabledReason??i(Gt.sideChat),onClick:e.onAddSideChat}]:[],'
            '...Array.isArray(e.customPanels)?e.customPanels.map(p=>({menuKey:`custom-panel:${p.id}`,isCustomPanel:!0,label:p.title,description:`Open ${p.title}`,icon:getRightPanelIconComponent(Z.jsxs,Z.jsx,p),shortcut:p.shortcut??``,available:!0,onClick:()=>e.onAddCustomPanel?.(p)})):[]]',
        )
        code = replace_once(
            code,
            'className:O(`min-w-0 flex-1 truncate`,t.label===`Browser`&&e.browserProfiles.length>1&&`pr-7`)',
            'className:O(`min-w-0 flex-1 truncate`,!t.isCustomPanel&&t.label===`Browser`&&e.browserProfiles.length>1&&`pr-7`)',
        )
        code = replace_once(
            code,
            '(0,Z.jsx)(et,{children:t.shortcut})]}),t.label===`Browser`',
            't.shortcut?(0,Z.jsx)(et,{children:t.shortcut}):null]}),!t.isCustomPanel&&t.label===`Browser`',
        )
        code = replace_once(
            code,
            '):null]},t.label):(0,Z.jsx)(en,',
            '):null]},t.menuKey??t.label):(0,Z.jsx)(en,',
        )
        code = replace_once(
            code,
            'children:t.shortcut})]})},t.label)),D;',
            'children:t.shortcut})]})},t.menuKey??t.label)),D;',
        )
        code = replace_once(
            code,
            'case`subagents`:return r(w(`Subagents`));',
            'case`subagents`:return r(w(`Subagents`));case`custom-panel`:return e.title;',
        )
        code = replace_once(
            code,
            'case`diff`:{let e;return t[3]===Symbol.for(`react.memo_cache_sentinel`)?(e=(0,Z.jsx)(',
            'case`custom-panel`:return(0,Z.jsx)(TrialCustomPanelIcon,{className:`size-3 shrink-0`,panel:e});'
            'case`diff`:{let e;return t[3]===Symbol.for(`react.memo_cache_sentinel`)?(e=(0,Z.jsx)(',
        )
        code = replace_once(
            code,
            'function Gn(e){let n=(0,Q.c)(179),',
            'function Gn(e){let n=(0,Q.c)(181),',
        )
        code = replace_once(
            code,
            '...s.onAddSideChat?[{label:w(`Side chat`),icon:G,shortcut:`S`,available:s.sideChatAvailable===!0&&!s.sideChatDisabledReason,disabledReason:s.sideChatDisabledReason??g(Ut.sideChat),onClick:s.onAddSideChat}]:[]]',
            '...s.onAddSideChat?[{label:w(`Side chat`),icon:G,shortcut:`S`,available:s.sideChatAvailable===!0&&!s.sideChatDisabledReason,disabledReason:s.sideChatDisabledReason??g(Ut.sideChat),onClick:s.onAddSideChat}]:[],'
            '...Array.isArray(s.customPanels)?s.customPanels.map(p=>({menuKey:`custom-panel:${p.id}`,isCustomPanel:!0,label:p.title,icon:getRightPanelIconComponent(Z.jsxs,Z.jsx,p),shortcut:p.shortcut??``,available:!0,onClick:()=>s.onAddCustomPanel?.(p)})):[]]',
        )
        code = replace_once(
            code,
            'let t=e.icon;return e.label===`Browser`&&e.available?',
            'let t=e.icon;return!e.isCustomPanel&&e.label===`Browser`&&e.available?',
        )
        code = replace_once(
            code,
            '},e.label):(0,Z.jsxs)(tn,',
            '},e.menuKey??e.label):(0,Z.jsxs)(tn,',
        )
        code = replace_once(
            code,
            'children:[(0,Z.jsx)(t,{}),g(e.label)]},e.label)})',
            'children:[(0,Z.jsx)(t,{}),g(e.label)]},e.menuKey??e.label)})',
        )
        code = replace_once(
            code,
            'n[159]!==s.subagentsAvailable||n[160]!==s.terminalAvailable?(Mt=s.activeSurfaceId===null?(0,Z.jsx)(nn,{',
            'n[159]!==s.subagentsAvailable||n[160]!==s.terminalAvailable||n[179]!==s.customPanels||n[180]!==s.onAddCustomPanel?'
            '(Mt=s.activeSurfaceId===null?(0,Z.jsx)(nn,{customPanels:s.customPanels,onAddCustomPanel:s.onAddCustomPanel,',
        )
        code = replace_once(
            code,
            'n[159]=s.subagentsAvailable,n[160]=s.terminalAvailable,n[161]=Mt):Mt=n[161]',
            'n[159]=s.subagentsAvailable,n[160]=s.terminalAvailable,n[179]=s.customPanels,n[180]=s.onAddCustomPanel,n[161]=Mt):Mt=n[161]',
        )
    return code


def patch_chat(code: str) -> str:
    # Expose projectsAtom and project-favicon helpers to ComposerWidgetSlot so
    # bottom-pill widgets receive live human-readable thread titles and project icons.
    is_0117 = 'function HR(e){let t=(0,Q.c)(901)' in code
    if is_0117:
        code = _inject_named_import(code, PIERRE_IMPORT_RE, "db", "trialSlotProjects", "PierreEntryIcon")
        code = _inject_named_import(code, PIERRE_IMPORT_RE, "Mb", "trialSlotThreads", "PierreEntryIcon")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "qa", "trialSlotFaviconCache", "ownerWindow")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "Zr", "trialSlotFaviconAtom", "ownerWindow")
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
        children:(0,$.jsxs)($.Fragment,{children:[handleSplitNavigate(Z,$.jsx,re,split.key??(n.kind==="draft"?"draft:"+n.draftId:n.kind==="server"?n.threadRef.environmentId+":"+n.threadRef.threadId:null),i||split.inactive),ne??(n.kind!=="draft"&&(W==="missing"||re!==null)?(0,$.jsx)(gC,{}):null)]})})})});
        let q;t[72]!==i||t[73]!==ne?''',
        )
        # HR is ChatView. Distinguish its nearest workspace view from an upstream
        # side chat inside that view. O is the scoped thread key.
        code = replace_once(
            code,
            'reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d}=e',
            'reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d,splitPane}=e,trialSplitCtx=(0,Z.useContext)(getSplitPaneContext(Z))',
        )
        code = replace_once(
            code,
            'threadId:n.threadRef.threadId,routeKind:`server`},e),t[68]',
            'threadId:n.threadRef.threadId,routeKind:`server`,splitPane:!!split},e),t[68]',
        )
        code = replace_once(code, 'B5(ia,Hn,!_,Or.terminalOpen', 'B5(ia,Hn,!_&&!resolveSplitEventKey(d,splitPane,trialSplitCtx,null),Or.terminalOpen')
        code = replace_once(
            code, 'vf=()=>_||y?void 0:Ep(mf)',
            'vf=()=>_||y?void 0:Ep(()=>{let sk=resolveSplitEventKey(d,splitPane,trialSplitCtx,O);if(!sk||ownsSplitEvent(sk,null))mf()})',
        )
        code = replace_once(
            code, 'e=null,t.querySelector(`[data-mcp-app-fullscreen]`)!==null',
            'e=null,((sk)=>sk&&!ownsSplitEvent(sk,t.activeElement))(resolveSplitEventKey(d,splitPane,trialSplitCtx,O))||'
            't.querySelector(`[data-mcp-app-fullscreen]`)!==null',
        )
        code = replace_once(code, 'z5(_?null:Ji,we)', 'z5(_||ed?null:Ji,we,resolveSplitEventKey(d,splitPane,trialSplitCtx,O))')
        code = replace_once(code, 'function z5(e,t){', 'function z5(e,t,splitKey){')
        code = replace_once(
            code, 'if(r.current=0,Y0(i)||O3(e.target)||Sy(i.document)!==null||M0(i.document)||t.current?.isModelPickerOpen())return;',
            'if(r.current=0,splitKey&&!ownsSplitEvent(splitKey,e.target)||'
            'Y0(i)||O3(e.target)||Sy(i.document)!==null||M0(i.document)||t.current?.isModelPickerOpen())return;',
        )
        code = replace_once(code, 'xT({enabled:', 'xT({splitKey:resolveSplitEventKey(d,splitPane,trialSplitCtx,O),enabled:')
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
            'projectName:po?.title??null,threadTitle:qr?.title??null,'
            'activeProject:po??null,projectsAtom:trialSlotProjects.projectsAtom,'
            'threadShellsAtom:trialSlotThreads.threadShellsAtom,useAtomValue:hu,'
            'faviconCache:trialSlotFaviconCache,faviconAtomFamily:trialSlotFaviconAtom,atomRegistry:Sa}),Mv,qv,Yv]}),'
            't[779]=Tu,t[780]=jv,t[781]=Mv,t[782]=qv,'
            't[901]=O,t[902]=a,t[903]=o,t[904]=ys,t[905]=po,t[906]=qr,t[783]=Xv):Xv=t[783]',
        )
        # Wire configured custom right panels natively into T3's built-in right panel
        # ("Open a surface" picker, '+' menu, and tab body renderer Tw), and register
        # T3's native startTurn RPC (H) for reliable direct widget message delivery.
        code = replace_once(
            code,
            'let f0=d0;if(!qr){',
            'let f0=d0;const trialRightPanels=useConfiguredRightPanels({React:Z,threadTitle:qr?.title??null});'
            '(0,Z.useEffect)(()=>{const disposeDraft=s===`draft`?registerHostDraftChatKey(O):null;'
            'const disposeSend=setHostDirectSendHandler(async({environmentId:envId,threadId:tid,text,commandId:cid,messageId:mid})=>{'
            'if(s===`draft`&&envId===a&&tid===o)return{ok:!1,fallbackToDom:!0};'
            'const res=await H({environmentId:envId,input:{threadId:tid,...(cid?{commandId:cid}:{}),message:{messageId:mid||ce(),role:`user`,text,attachments:[]},dispatchMode:`queue`}});'
            'if(res&&res._tag===`Failure`){const err=ho(res);const tag=err&&typeof err===`object`?err._tag:null;return{ok:!1,error:err instanceof Error?err.message:`Could not send message.`,...(tag===`RpcClientError`||tag===`EnvironmentRpcUnavailableError`?{ambiguous:!0}:{})}}'
            'return{ok:!0,action:`send`}});'
            'const disposePanelOpener=registerRightPanelOpener(O,p=>{if(!ia)return!1;ih.getState().openCustomPanel(ia,p);return!0});'
            'return()=>{disposeDraft?.();disposeSend();disposePanelOpener()}},[H,O,a,o,s,ia]);if(!qr){',
        )
        code = replace_once(
            code,
            'let p0=ia?(0,$.jsx)(Tw,{surface:$a,',
            'let p0=ia?(0,$.jsx)(RightPanelErrorBoundary,{React:Z,jsx:$.jsx,jsxs:$.jsxs,Component:Tw,surface:$a,'
            'customPanelContext:{chatKey:O,environmentId:a,threadId:o,'
            'workspacePath:ys??qr?.worktreePath??po?.workspaceRoot??null,'
            'projectKey:po?.repositoryIdentity?.nameWithOwner??po?.repositoryIdentity?.slug??null,'
            'projectName:po?.title??null,threadTitle:qr?.title??null,theme:jt,panels:trialRightPanels.allPanels,panelsLoaded:trialRightPanels.loaded},',
        )
        code = replace_once(
            code,
            'onAddSideChat:u_?x_:void 0,',
            'onAddSideChat:u_?x_:void 0,'
            'customPanels:trialRightPanels.visiblePanels,'
            'onAddCustomPanel:p=>{ia&&ih.getState().openCustomPanel(ia,p)},',
        )
        code = replace_once(
            code,
            'case`subagents`:{let e;t[96]===r?e=t[97]:(e=xo(r),t[96]=r,t[97]=e);',
            'case`custom-panel`:return(0,$.jsx)(RightPanelSurfaceFrame,{React:Z,jsx:$.jsx,surface:n,visible:i,...e.customPanelContext},n.id);'
            'case`subagents`:{let e;t[96]===r?e=t[97]:(e=xo(r),t[96]=r,t[97]=e);',
        )
        # Dock voice dictation pill and voice status/error pill into the right side of
        # the shared bottom pill container (ComposerWidgetSlot) and expose the voice
        # controller so verified widget embeds can toggle/start/stop dictation.
        code = replace_once(
            code,
            'var vM=(0,Z.memo)(function(e){let t=(0,Q.c)(1445),',
            'var vM=(0,Z.memo)(function(e){let t=(0,Q.c)(1447),',
        )
        code = replace_once(
            code,
            'let Su=xu,Cu=Gl.state.phase===`idle`?Gl.download??null:null,wu=Gl.available||Cu||Gl.busyElsewhere,Tu;',
            'let Su=xu,Cu=Gl.state.phase===`idle`?Gl.download??null:null,wu=Gl.available||Cu||Gl.busyElsewhere;'
            'const trialVoiceStore=getVoiceDockStore(),'
            'trialVoiceChatKey=m?xo(m):b?`${o}:${b}`:vt,'
            'trialVoiceOwnerKey=Gt??vt,'
            'trialVoiceDockActive=isVoiceDockPhase(Gl.state.phase,Cu!==null)&&!cu,'
            'trialVoiceGlRef=(0,Z.useRef)(Gl);'
            'trialVoiceGlRef.current=Gl;'
            'const trialVoiceDockHost=(0,Z.useSyncExternalStore)('
            'trialVoiceStore.subscribe,()=>trialVoiceStore.getDockHost(trialVoiceChatKey),()=>null),'
            'trialVoiceActiveDockHost=trialVoiceDockActive?trialVoiceDockHost:null;'
            '(0,Z.useLayoutEffect)(()=>{if(!trialVoiceChatKey)return;'
            'trialVoiceStore.setVoiceDockActive(trialVoiceChatKey,trialVoiceDockActive);'
            'trialVoiceStore.setVoiceStatus(trialVoiceChatKey,{active:trialVoiceDockActive,state:Gl.state,download:Cu,available:Gl.available,recordingStartedAt:Gl.recordingStartedAt??null})},'
            '[trialVoiceStore,trialVoiceChatKey,trialVoiceDockActive,Gl.state,Cu,Gl.available,Gl.recordingStartedAt]);'
            '(0,Z.useLayoutEffect)(()=>{if(!trialVoiceChatKey)return;'
            'return()=>{trialVoiceStore.setVoiceDockActive(trialVoiceChatKey,!1);trialVoiceStore.setVoiceStatus(trialVoiceChatKey,{active:!1,state:{phase:`idle`},download:null,available:!1})}},'
            '[trialVoiceStore,trialVoiceChatKey]);'
            '(0,Z.useEffect)(()=>{if(!trialVoiceChatKey)return;'
            'return trialVoiceStore.registerVoiceController(trialVoiceChatKey,{'
            'ownerKey:trialVoiceOwnerKey,'
            'getPhase:()=>trialVoiceGlRef.current.state.phase,'
            'start:()=>trialVoiceGlRef.current.start(),'
            'stop:()=>trialVoiceGlRef.current.stop(),'
            'cancel:()=>trialVoiceGlRef.current.cancel(),'
            'skipPostProcessing:()=>trialVoiceGlRef.current.skipPostProcessing?.(),'
            'cancelDownload:()=>trialVoiceGlRef.current.setup?.cancelDownload?.()})},'
            '[trialVoiceStore,trialVoiceChatKey,trialVoiceOwnerKey]);'
            'let Tu;',
        )
        code = replace_once(
            code,
            't[514]!==Ll||t[515]!==fu||t[516]!==wu||t[517]!==Cu||t[518]!==Gl?'
            '(Tu=wu||Gl.state.phase===`error`?(0,$.jsxs)($.Fragment,{children:['
            '(0,$.jsx)(fx,{state:Gl.state,download:Cu,disabled:Ll||!Gl.available&&Gl.state.errorAction!==`settings`,'
            'onStart:()=>void Gl.start(),onCancel:()=>Gl.cancel(),onCancelDownload:()=>void Gl.setup.cancelDownload(),'
            'onSkipPostProcessing:()=>Gl.skipPostProcessing()}),',
            't[514]!==Ll||t[515]!==fu||t[516]!==wu||t[517]!==Cu||t[518]!==Gl||t[1445]!==trialVoiceActiveDockHost?'
            '(Tu=wu||Gl.state.phase===`error`?(0,$.jsxs)($.Fragment,{children:['
            '(trialVoiceStatusEl=>trialVoiceActiveDockHost?(0,CE.createPortal)((0,$.jsx)(`div`,{"data-t3-voice-status-docked":`true`,children:trialVoiceStatusEl}),trialVoiceActiveDockHost):trialVoiceStatusEl)('
            '(0,$.jsx)(fx,{state:Gl.state,download:Cu,disabled:Ll||!Gl.available&&Gl.state.errorAction!==`settings`,'
            'onStart:()=>void Gl.start(),onCancel:()=>Gl.cancel(),onCancelDownload:()=>void Gl.setup.cancelDownload(),'
            'onSkipPostProcessing:()=>Gl.skipPostProcessing()})),',
        )
        code = replace_once(
            code,
            't[514]=Ll,t[515]=fu,t[516]=wu,t[517]=Cu,t[518]=Gl,t[519]=Tu):Tu=t[519];',
            't[514]=Ll,t[515]=fu,t[516]=wu,t[517]=Cu,t[518]=Gl,t[1445]=trialVoiceActiveDockHost,t[519]=Tu):Tu=t[519];',
        )
        code = replace_once(
            code,
            'let Xm;t[1142]!==cu||t[1143]!==Su||t[1144]!==_u?(Xm=Su===null||cu?null:_u?(0,CE.createPortal)(Su,_u):(0,$.jsx)(`div`,{className:`relative`,children:Su}),t[1142]=cu,t[1143]=Su,t[1144]=_u,t[1145]=Xm):Xm=t[1145];',
            'let Xm;t[1142]!==cu||t[1143]!==Su||t[1144]!==_u||t[1446]!==trialVoiceActiveDockHost?(Xm=Su===null||cu?null:trialVoiceActiveDockHost?(0,CE.createPortal)(Su,trialVoiceActiveDockHost):_u?(0,CE.createPortal)(Su,_u):(0,$.jsx)(`div`,{className:`relative`,children:Su}),t[1142]=cu,t[1143]=Su,t[1144]=_u,t[1446]=trialVoiceActiveDockHost,t[1145]=Xm):Xm=t[1145];',
        )
        # tP is the thread breadcrumb. n and r are the environment and thread ids,
        # o marks a server thread and Z is React. The pane controls sit left of the project icon.
        code = replace_once(
            code, 't[101]=we):we=t[101],we});function nP(e)',
            't[101]=we):we=t[101],splitBreadcrumb(Z,$.jsx,we,o?n+":"+r:null)});function nP(e)',
        )
    else:
        # 0.1.19
        code = _inject_named_import(code, PIERRE_IMPORT_RE, "Xm", "trialSlotProjects", "editorLabels")
        code = _inject_named_import(code, PIERRE_IMPORT_RE, "Nm", "trialSlotThreads", "editorLabels")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "Aa", "trialSlotFaviconCache", "ownerWindow")
        code = _inject_named_import(code, OWNER_IMPORT_RE, "Dr", "trialSlotFaviconAtom", "ownerWindow")
        # iO is ThreadRouteView.
        code = replace_once(code, '{target:n,background:r}=e', '{target:n,background:r,split}=e')
        code = replace_once(
            code,
            't[32]!==n.kind||t[33]!==n.threadRef?',
            't[32]!==n.kind||t[33]!==n.threadRef||t[86]!==!!split?',
        )
        code = replace_once(
            code,
            're=aO(n,S,G,i,s,a)',
            're=aO(n,S,G,i,s,a,split)',
        )
        code = replace_once(
            code,
            'function aO(e,t,n,r,i,a){',
            'function aO(e,t,n,r,i,a,split){',
        )
        code = replace_once(
            code,
            '!r&&!i&&a({to:`/`,replace:!0})',
            '!split&&!r&&!i&&a({to:`/`,replace:!0})',
        )
        code = replace_once(
            code,
            't[33]=n.threadRef,t[34]=re',
            't[33]=n.threadRef,t[34]=re,t[86]=!!split',
        )
        code = replace_once(code, 'function iO(e){let t=(0,Q.c)(86)', 'function iO(e){let t=(0,Q.c)(87)')
        code = replace_once(
            code,
            'let se;t[76]!==i||t[77]!==ae?',
            '''if(split)return (0,$.jsx)(B4,{className:"h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh",
        children:(0,$.jsx)(Y8,{value:i||split.inactive,
        children:(0,$.jsx)(J8,{value:i||split.hidden,
        children:(0,$.jsxs)($.Fragment,{children:[handleSplitNavigate(Z,$.jsx,oe,split.key??(n.kind==="draft"?"draft:"+n.draftId:n.kind==="server"?n.threadRef.environmentId+":"+n.threadRef.threadId:null),i||split.inactive),ae??(n.kind!=="draft"&&(G==="missing"||oe!==null)?(0,$.jsx)(u$,{}):null)]})})})});
        let se;t[76]!==i||t[77]!==ae?''',
        )
        # $$ is ChatView.
        code = replace_once(
            code,
            'reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d}=e',
            'reserveTitleBarControlInset:l,forceExpandedMobileComposer:u,embedded:d,splitPane}=e,trialSplitCtx=(0,Z.useContext)(getSplitPaneContext(Z))',
        )
        code = replace_once(
            code,
            'threadId:n.threadRef.threadId,routeKind:`server`},e),t[72]',
            'threadId:n.threadRef.threadId,routeKind:`server`,splitPane:!!split},e),t[72]',
        )
        code = replace_once(code, 'g9(ea,Jn,!m,Fr.terminalOpen', 'g9(ea,Jn,!m&&!resolveSplitEventKey(d,splitPane,trialSplitCtx,null),Fr.terminalOpen')
        code = replace_once(
            code, 'e=null,t.querySelector(`[data-mcp-app-fullscreen]`)!==null',
            'e=null,((sk)=>sk&&!ownsSplitEvent(sk,t.activeElement))(resolveSplitEventKey(d,splitPane,trialSplitCtx,na))||'
            't.querySelector(`[data-mcp-app-fullscreen]`)!==null',
        )
        code = replace_once(code, 'h9(m?null:Gi,Ie)', 'h9(m?null:Gi,Ie,resolveSplitEventKey(d,splitPane,trialSplitCtx,na))')
        code = replace_once(code, 'function h9(e,t){', 'function h9(e,t,splitKey){')
        code = replace_once(
            code, 'if(r.current=0,Ip(i)||J_(e.target)||Jf(i.document)!==null||If(i.document)||t.current?.isModelPickerOpen())return;',
            'if(r.current=0,splitKey&&!ownsSplitEvent(splitKey,e.target)||'
            'Ip(i)||J_(e.target)||Jf(i.document)!==null||If(i.document)||t.current?.isModelPickerOpen())return;',
        )
        code = replace_once(code, 'Ez({enabled:', 'Ez({splitKey:resolveSplitEventKey(d,splitPane,trialSplitCtx,na),enabled:')
        code = replace_once(
            code, 'if(El(i.target)&&i.target.closest(`[data-keybinding-capture]`))return;',
            'if(e.splitKey&&(!e.enabled||!ownsSplitEvent(e.splitKey,i.target)))return;'
            'if(El(i.target)&&i.target.closest(`[data-keybinding-capture]`))return;',
        )
        code = replace_once(
            code, 'if(i.key!==`Escape`||!e&&!t.enabled',
            'if(t.splitKey&&(!t.enabled||!ownsSplitEvent(t.splitKey,i.target)))return;'
            'if(i.key!==`Escape`||!e&&!t.enabled',
        )
        # Mount ComposerWidgetSlot above composer shell (outside Gv.Shell/Kv.Host border) in $$
        code = replace_once(
            code,
            'function $$(e){let n=(0,Q.c)(918)',
            'function $$(e){let n=(0,Q.c)(924)',
        )
        code = replace_once(
            code,
            'n[782]!==Su||n[783]!==Uv||n[784]!==Wv||n[785]!==ny?(iy=(0,$.jsxs)(`div`,{ref:Su,className:Uv,children:[Wv,ny,ry]}),n[782]=Su,n[783]=Uv,n[784]=Wv,n[785]=ny,n[786]=iy):iy=n[786]',
            'n[782]!==Su||n[783]!==Uv||n[784]!==Wv||n[785]!==ny||'
            'n[918]!==na||n[919]!==a||n[920]!==Gi||n[921]!==ds||n[922]!==oo||n[923]!==ri?'
            '(iy=(0,$.jsxs)(`div`,{ref:Su,className:Uv,children:['
            '(0,$.jsx)(ComposerWidgetSlot,{React:Z,jsx:$.jsx,chatKey:na,environmentId:a,threadId:Gi,'
            'workspacePath:ds??ri?.worktreePath??oo?.workspaceRoot??null,'
            'projectKey:oo?.repositoryIdentity?.nameWithOwner??oo?.repositoryIdentity?.slug??null,'
            'projectName:oo?.title??null,threadTitle:ri?.title??null,'
            'activeProject:oo??null,projectsAtom:trialSlotProjects.projectsAtom,'
            'threadShellsAtom:trialSlotThreads.threadShellsAtom,useAtomValue:kr,'
            'faviconCache:trialSlotFaviconCache,faviconAtomFamily:trialSlotFaviconAtom,atomRegistry:cl}),Wv,ny,ry]}),'
            'n[782]=Su,n[783]=Uv,n[784]=Wv,n[785]=ny,'
            'n[918]=na,n[919]=a,n[920]=Gi,n[921]=ds,n[922]=oo,n[923]=ri,n[786]=iy):iy=n[786]',
        )
        # Wire custom right panels and startTurn RPC in $$
        code = replace_once(
            code,
            'let D0=E0;if(!ri){',
            'let D0=E0;const trialRightPanels=useConfiguredRightPanels({React:Z,threadTitle:ri?.title??null});'
            '(0,Z.useEffect)(()=>{const disposeDraft=s===`draft`?registerHostDraftChatKey(na):null;'
            'const disposeSend=setHostDirectSendHandler(async({environmentId:envId,threadId:tid,text,commandId:cid,messageId:mid})=>{'
            'if(s===`draft`&&envId===a&&tid===Gi)return{ok:!1,fallbackToDom:!0};'
            'const res=await U({environmentId:envId,input:{threadId:tid,...(cid?{commandId:cid}:{}),message:{messageId:mid||_d(),role:`user`,text,attachments:[]},dispatchMode:`queue`}});'
            'if(res&&res._tag===`Failure`){const err=K(res);const tag=err&&typeof err===`object`?err._tag:null;return{ok:!1,error:err instanceof Error?err.message:`Could not send message.`,...(tag===`RpcClientError`||tag===`EnvironmentRpcUnavailableError`?{ambiguous:!0}:{})}}'
            'return{ok:!0,action:`send`}});'
            'const disposePanelOpener=registerRightPanelOpener(na,p=>{if(!ea)return!1;yh.getState().openCustomPanel(ea,p);return!0});'
            'return()=>{disposeDraft?.();disposeSend();disposePanelOpener()}},[U,na,a,Gi,s,ea]);if(!ri){',
        )
        code = replace_once(
            code,
            'let k0=ea?(0,$.jsx)(YL,{surface:Ga,',
            'let k0=ea?(0,$.jsx)(RightPanelErrorBoundary,{React:Z,jsx:$.jsx,jsxs:$.jsxs,Component:YL,surface:Ga,'
            'customPanelContext:{chatKey:na,environmentId:a,threadId:Gi,'
            'workspacePath:ds??ri?.worktreePath??oo?.workspaceRoot??null,'
            'projectKey:oo?.repositoryIdentity?.nameWithOwner??oo?.repositoryIdentity?.slug??null,'
            'projectName:oo?.title??null,threadTitle:ri?.title??null,theme:It,panels:trialRightPanels.allPanels,panelsLoaded:trialRightPanels.loaded},',
        )
        code = replace_once(
            code,
            'onAddSideChat:C_?M_:void 0,',
            'onAddSideChat:C_?M_:void 0,'
            'customPanels:trialRightPanels.visiblePanels,'
            'onAddCustomPanel:p=>{ea&&yh.getState().openCustomPanel(ea,p)},',
        )
        code = replace_once(
            code,
            'case`subagents`:{let e;t[97]===r?e=t[98]:(e=hn(r),t[97]=r,t[98]=e);',
            'case`custom-panel`:return(0,$.jsx)(RightPanelSurfaceFrame,{React:Z,jsx:$.jsx,surface:n,visible:i,...e.customPanelContext},n.id);'
            'case`subagents`:{let e;t[97]===r?e=t[98]:(e=hn(r),t[97]=r,t[98]=e);',
        )
        # Voice dock in Xq
        code = replace_once(
            code,
            'var Xq=(0,Z.memo)(function(e){let t=(0,Q.c)(1500),',
            'var Xq=(0,Z.memo)(function(e){let t=(0,Q.c)(1502),',
        )
        code = replace_once(
            code,
            'let Il=Fl,Ll=cl.state.phase===`idle`?cl.download??null:null,Rl;',
            'let Il=Fl,Ll=cl.state.phase===`idle`?cl.download??null:null;'
            'const trialVoiceStore=getVoiceDockStore(),'
            'trialVoiceChatKey=p?hn(p):v?`${a}:${v}`:dt,'
            'trialVoiceOwnerKey=Ft??dt,'
            'trialVoiceDockActive=isVoiceDockPhase(cl.state.phase,Ll!==null)&&!Tl,'
            'trialVoiceClRef=(0,Z.useRef)(cl);'
            'trialVoiceClRef.current=cl;'
            'const trialVoiceDockHost=(0,Z.useSyncExternalStore)('
            'trialVoiceStore.subscribe,()=>trialVoiceStore.getDockHost(trialVoiceChatKey),()=>null),'
            'trialVoiceActiveDockHost=trialVoiceDockActive?trialVoiceDockHost:null;'
            '(0,Z.useLayoutEffect)(()=>{if(!trialVoiceChatKey)return;'
            'trialVoiceStore.setVoiceDockActive(trialVoiceChatKey,trialVoiceDockActive);'
            'trialVoiceStore.setVoiceStatus(trialVoiceChatKey,{active:trialVoiceDockActive,state:cl.state,download:Ll,available:cl.available,recordingStartedAt:cl.recordingStartedAt??null})},'
            '[trialVoiceStore,trialVoiceChatKey,trialVoiceDockActive,cl.state,Ll,cl.available,cl.recordingStartedAt]);'
            '(0,Z.useLayoutEffect)(()=>{if(!trialVoiceChatKey)return;'
            'return()=>{trialVoiceStore.setVoiceDockActive(trialVoiceChatKey,!1);trialVoiceStore.setVoiceStatus(trialVoiceChatKey,{active:!1,state:{phase:`idle`},download:null,available:!1})}},'
            '[trialVoiceStore,trialVoiceChatKey]);'
            '(0,Z.useEffect)(()=>{if(!trialVoiceChatKey)return;'
            'return trialVoiceStore.registerVoiceController(trialVoiceChatKey,{'
            'ownerKey:trialVoiceOwnerKey,'
            'getPhase:()=>trialVoiceClRef.current.state.phase,'
            'start:()=>trialVoiceClRef.current.start(),'
            'stop:()=>trialVoiceClRef.current.stop(),'
            'cancel:()=>trialVoiceClRef.current.cancel(),'
            'skipPostProcessing:()=>trialVoiceClRef.current.skipPostProcessing?.(),'
            'cancelDownload:()=>trialVoiceClRef.current.setup?.cancelDownload?.()})},'
            '[trialVoiceStore,trialVoiceChatKey,trialVoiceOwnerKey]);'
            'let Rl;',
        )
        code = replace_once(
            code,
            't[542]!==$c||t[543]!==kl||t[544]!==Gl||t[545]!==Ll||t[546]!==cl?'
            '(Kl=Gl||cl.state.phase===`error`?(0,$.jsxs)($.Fragment,{children:['
            '(0,$.jsx)(B5,{state:cl.state,download:Ll,disabled:$c||!cl.available&&cl.state.errorAction!==`settings`,'
            'onStart:lX(cl),onCancel:uX(cl),onCancelDownload:dX(cl),onSkipPostProcessing:fX(cl)}),',
            't[542]!==$c||t[543]!==kl||t[544]!==Gl||t[545]!==Ll||t[546]!==cl||t[1500]!==trialVoiceActiveDockHost?'
            '(Kl=Gl||cl.state.phase===`error`?(0,$.jsxs)($.Fragment,{children:['
            '(trialVoiceStatusEl=>trialVoiceActiveDockHost?(0,uM.createPortal)((0,$.jsx)(`div`,{"data-t3-voice-status-docked":`true`,children:trialVoiceStatusEl}),trialVoiceActiveDockHost):trialVoiceStatusEl)('
            '(0,$.jsx)(B5,{state:cl.state,download:Ll,disabled:$c||!cl.available&&cl.state.errorAction!==`settings`,'
            'onStart:lX(cl),onCancel:uX(cl),onCancelDownload:dX(cl),onSkipPostProcessing:fX(cl)})),',
        )
        code = replace_once(
            code,
            't[542]=$c,t[543]=kl,t[544]=Gl,t[545]=Ll,t[546]=cl,t[547]=Kl):Kl=t[547];',
            't[542]=$c,t[543]=kl,t[544]=Gl,t[545]=Ll,t[546]=cl,t[1500]=trialVoiceActiveDockHost,t[547]=Kl):Kl=t[547];',
        )
        code = replace_once(
            code,
            'let dm;t[1209]!==Tl||t[1210]!==Il||t[1211]!==jl?(dm=Il===null||Tl?null:jl?(0,uM.createPortal)(Il,jl):(0,$.jsx)(`div`,{className:`relative`,children:Il}),t[1209]=Tl,t[1210]=Il,t[1211]=jl,t[1212]=dm):dm=t[1212];',
            'let dm;t[1209]!==Tl||t[1210]!==Il||t[1211]!==jl||t[1501]!==trialVoiceActiveDockHost?(dm=Il===null||Tl?null:trialVoiceActiveDockHost?(0,uM.createPortal)(Il,trialVoiceActiveDockHost):jl?(0,uM.createPortal)(Il,jl):(0,$.jsx)(`div`,{className:`relative`,children:Il}),t[1209]=Tl,t[1210]=Il,t[1211]=jl,t[1501]=trialVoiceActiveDockHost,t[1212]=dm):dm=t[1212];',
        )
        # Breadcrumb
        code = replace_once(
            code, 't[114]=Ve):Ve=t[114],Ve});function NQ(e)',
            't[114]=Ve):Ve=t[114],splitBreadcrumb(Z,$.jsx,Ve,o?n+":"+r:null)});function NQ(e)',
        )
    return (
        'import {getSplitPaneContext,handleSplitNavigate,ownsSplitEvent,resolveSplitEventKey,splitBreadcrumb} from "./chat-splits.mjs";\n'
        'import {ComposerWidgetSlot} from "./composer-widget-slot.mjs";\n'
        'import {RightPanelErrorBoundary,RightPanelSurfaceFrame,registerRightPanelOpener,useConfiguredRightPanels} from "./right-panel-slot.mjs";\n'
        'import {setHostDirectSendHandler,registerHostDraftChatKey} from "./t3-composer-bridge.mjs";\n'
        'import {getVoiceDockStore,isVoiceDockPhase} from "./voice-dock.mjs";\n'
        + code
    )


def patch_speech_button(code: str) -> str:
    """Request streaming partial transcripts for inline bottom-pill voice display without enabling composer activity re-renders."""
    if 'cleanup:e.input.cleanup!==!1,cleanupPrepared:e.cleanupPrepared,partialText:e.input.readsActivity!==!1' in code:
        return replace_once(
            code,
            'cleanup:e.input.cleanup!==!1,cleanupPrepared:e.cleanupPrepared,partialText:e.input.readsActivity!==!1',
            'cleanup:e.input.cleanup!==!1,cleanupPrepared:e.cleanupPrepared,partialText:!0',
        )
    return replace_once(
        code,
        'cleanup:t.input.cleanup!==!1,cleanupPrepared:t.cleanupPrepared,partialText:t.input.readsActivity!==!1',
        'cleanup:t.input.cleanup!==!1,cleanupPrepared:t.cleanupPrepared,partialText:!0',
    )


def apply_splits(dist: Path, write_changed) -> None:
    assets = dist / "assets"
    store_pattern = "PierreEntryIcon-*.js" if list(assets.glob("PierreEntryIcon-*.js")) else "editorLabels-*.js"
    for pattern, patch in (
        ("main-*.js", patch_main),
        ("_chat-*.js", patch_routes),
        (store_pattern, patch_right_panel_store),
        ("RightPanelTabs-*.js", patch_right_panel_tabs),
        ("ComposerSpeechButton-*.js", patch_speech_button),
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
        "html-render-thread-links.mjs",
        "momento-api-client.mjs",
        "native-bottom-pill.mjs",
        "native-bottom-pill.css",
        "right-panel-slot.mjs",
        "right-panel-slot.css",
        "momento-bridge.mjs",
        "t3-composer-bridge.mjs",
        "widget-attention.mjs",
        "voice-dock.mjs",
    ):
        shutil.copyfile(Path(__file__).with_name(name), assets / name)
    index = dist / "index.html"
    index.write_text(replace_once(
        index.read_text(),
        "  </head>",
        '    <link rel="stylesheet" href="/assets/chat-splits.css">\n'
        '    <link rel="stylesheet" href="/assets/reply-chips.css">\n'
        '    <link rel="stylesheet" href="/assets/composer-widget-slot.css">\n'
        '    <link rel="stylesheet" href="/assets/native-bottom-pill.css">\n'
        '    <link rel="stylesheet" href="/assets/right-panel-slot.css">\n'
        '    <link rel="stylesheet" href="/assets/reload-guard.css">\n'
        '    <link rel="stylesheet" href="/assets/transcript-rail.css">\n'
        '    <link rel="stylesheet" href="/assets/system-event-rows.css">\n'
        '    <link rel="stylesheet" href="/assets/runtime-versions.css">\n'
        '  </head>',
    ))
