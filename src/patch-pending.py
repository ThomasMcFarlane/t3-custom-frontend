"""Wire the Pending shelf and request navigation into the pinned client."""


def patch_pending(patch, add_module):
    add_module("pending-requests.js", "trial-pending-requests.js")
    add_module("group-icons.mjs", "group-icons.mjs")
    add_module("sidebar-sections.js", "trial-sidebar-sections.js")
    # The sidebar list renders Pending rows through its native row component.
    # vf is useAtomValue at module scope.
    patch("main", [
        ("function Yae(e){", "const trialPendingAtom=createTrialPendingAtom("
         "oo,Y,km.threadShellsAtom,$d.connectedEnvironmentIdsAtom,E1.quietThreadAtom,$d.environmentIdsAtom);"
         "function trialUsePendingRequests(){return vf(trialPendingAtom);}"
         "function trialUseThreadShells(){return vf(km.threadShellsAtom);}"
         "function trialUseProjects(){return vf(g_.projectsAtom);}"
         "function Yae(e){"),
        ("function oF(e){return!e.startsWith(`trial-split:`)&&",
         "function oF(e){return!e.startsWith(`trial-split:`)&&!e.startsWith(`trial:`)&&"),
        ("o.contextMenu.show(_F({trialSplit:!0,",
         "o.contextMenu.show(appendCustomGroupContextMenu(_F({trialSplit:!0,"),
        ("confirmsDelete:T},i),t,n,{minWidth:176})",
         "confirmsDelete:T},i),c,{isInbox:isInboxThread(u)}),t,n,{minWidth:176})"),
        ("if(x.value?.startsWith(`snooze:`)){",
         "if(x.value?.startsWith(`trial:move-to-group:`)){notifySidebarUserAction();assignThreadToCustomGroup(c,x.value.slice(20));return;}"
         "if(await executeBulkContextMenuAction(x.value,{threadKey:c,"
         "resolveRef:key=>{const th=Ci.current.get(key)??tr.find(e=>RX(e)===key)??$t.find(e=>RX(e)===key)??trialAllThreads.find(e=>RX(e)===key);return th?Nd(th.environmentId,th.id):null;},"
         "resolveSnoozeUntil:async preset=>preset===`custom`?await u6():PU(y,preset,D,u.environmentId,i),"
         "onSnooze:(ref,until)=>Xo(ref,until),onUnsnooze:ref=>ga(ref),onSettle:ref=>ra(ref),onUnsettle:ref=>ma(ref),"
         "onArchive:async ref=>{await ee(ref,{onArchived:()=>{}});},"
         "confirmArchive:E?async count=>{const res=await a(()=>o.dialogs.confirm(count===1?r({$_hash:`4bc62b1c19ddcfc8`,$_tree:[`Archive thread \"`,[`title`],`\"?`]},{title:u.title}):`Archive ${count} selected threads?`));return res._tag!==`Failure`&&Boolean(res.value);}:null}))return;"
         "if(x.value?.startsWith(`snooze:`)){"),
        ("case`ungroup`:jr(CU([u]));return;",
         "case`trial:pin-in-group`:case`trial:unpin-in-group`:notifySidebarUserAction();toggleThreadPinInGroup(getSectionForThread(c),c);return;"
         "case`trial:unassign-custom-group`:notifySidebarUserAction();unassignThreadFromCustomGroup(c);return;case`ungroup`:jr(CU([u]));return;"),
    ], prefix='import {createTrialPendingAtom,pendingThreadGroups,pendingFallbackRow,selectPendingThread}'
    ' from "./trial-pending-requests.js";\n'
    'import {useSidebarSections,toggleSection,toggleCustomGroupExpanded,sectionDragWrap,'
    'sectionHeaderLabel,inboxTrayIcon,pinnedSection,orderSidebarSections,shownInView,'
    'partitionSidebarThreads,customSectionId,customHeaderKey,customGroupThreadRow,'
    'customGroupEmptyRow,customGroupCreatorRow,isOrchestratorThread,isInboxThread,'
    'formatOrchestratorDisplayTitle,applyOrchestratorDisplayTitle,shouldHideOrchestratorSuffix,'
    'normaliseSectionId,applyPinnedAndManualThreadOrder,applySectionSortMode,inboxTopRow,isSectionCompact,'
    'orchestratorCardLayout,nestedChildCardLayout,isNestedChildShelf,orchestratorParentRow,'
    'orchestratorChildrenGroup,orchestratorChildRow,renderOrchestratorTree,shouldSuppressSubagentPending,'
    'appendCustomGroupContextMenu,assignThreadToCustomGroup,unassignThreadFromCustomGroup,'
    'toggleThreadPinInGroup,autoSeedOrchestratorThreads,isMultiSelectMode,toggleThreadSelected,'
    'executeBulkContextMenuAction,'
    'getSectionForThread,setNativeThreadDropHandler,setSidebarHoverFrozen,notifySidebarUserAction,'
    'freezeSidebarPendingGroups,buildPendingDisplayGroups,resolveActiveHighlightKey}'
    ' from "./trial-sidebar-sections.js";\n')

    patch("ChatView", [
        ("setThreadError:d}=e,f;t[0]", "setThreadError:d}=e,f;"
         "const trialRequest=useTrialPendingTarget(Z,`${r}:${i}`);"
         "watchTrialOpenCards(Z,r,i,a);t[0]"),
        ("if(t[7]!==i||t[8]!==r||t[9]!==O||t[10]!==a||t[11]!==o){let e=a",
         "if(t[95]!==trialRequest||t[7]!==i||t[8]!==r||t[9]!==O||t[10]!==a||t[11]!==o){"
         "t[95]=trialRequest;let e=a"),
        ("function Bw(e){let t=(0,Q.c)(95)", "function Bw(e){let t=(0,Q.c)(96)"),
        ("I=e.userInputs.length===0?jw:gy(e.userInputs),N=I[0]",
         "I=e.userInputs.length===0?jw:prioritizeTrialQuestion(gy(e.userInputs),trialRequest),N=I[0]"),
        ("onDismiss:d}=e,f=mu(),p=n.responseCapability",
         "onDismiss:d}=e;const trialQuestion=useTrialPendingTarget(Z,"
         "i==null?null:`${i.environmentId}:${i.threadId}`);"
         "focusTrialQuestion(Z,trialQuestion,n.requestId);let f=mu(),p=n.responseCapability"),
        ('"data-pending-user-input-options":K,onOpenChange:te',
         '"data-pending-user-input-options":K,"data-trial-question":trialQuestionKey(i,n.requestId),onOpenChange:te'),
    ], prefix='import {useTrialPendingTarget,watchTrialOpenCards,prioritizeTrialQuestion,'
    'focusTrialQuestion,trialQuestionKey} from "./trial-pending-requests.js";\n')

    patch("ReadOnlyThreadTimeline", [
        ("let Wr=Ur,Gr=Xt&&or.length>0,Kr;",
         "const trialTarget=useTrialPendingTarget($,K);"
         "revealTrialTimelineRequest($,trialTarget,K,or,"
         "Cr.some(approval=>approval.requestId===trialTarget?.id),N,Br,On);"
         "let Wr=Ur,Gr=Xt&&or.length>0,Kr;"),
        ("e=(0,Z.jsx)(Jm,{approval:te})", "e=_6(te)"),
        ("e=(0,Z.jsx)(Jm,{approval:p})", "e=_6(p)"),
        ("function _6(e){return(0,Z.jsx)(Jm,{approval:e},e.requestId)}",
         'function _6(e){return(0,Z.jsx)("div",{"data-trial-approval":e.requestId,'
         'children:(0,Z.jsx)(Jm,{approval:e})},e.requestId)}'),
    ], prefix='import {useTrialPendingTarget,revealTrialTimelineRequest}'
    ' from "./trial-pending-requests.js";\n')
