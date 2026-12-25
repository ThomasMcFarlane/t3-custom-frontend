"""Wire the Pending shelf and request navigation into the pinned client."""


def patch_pending(patch, add_module):
    add_module("pending-requests.js", "trial-pending-requests.js")
    add_module("host-approvals.mjs", "host-approvals.mjs")
    add_module("group-icons.mjs", "group-icons.mjs")
    add_module("sidebar-sections.js", "trial-sidebar-sections.js")
    add_module("sidebar-search.mjs", "trial-sidebar-search.mjs")
    # The sidebar list renders Pending rows through its native row component.
    # vf is useAtomValue at module scope.
    patch("main", [
        ("function Yae(e){", "const trialPendingAtom=createTrialPendingAtom("
         "oo,Y,km.threadShellsAtom,$d.connectedEnvironmentIdsAtom,E1.quietThreadAtom,$d.environmentIdsAtom,void 0,g_.projectsAtom);"
         "function trialUsePendingRequests(){return vf(trialPendingAtom);}"
         "function trialUseThreadShells(){return vf(km.threadShellsAtom);}"
         "function trialUseProjects(){return vf(g_.projectsAtom);}"
         "function Yae(e){"),
        ("function oF(e){return!e.startsWith(`trial-split:`)&&",
         "function oF(e){return!e.startsWith(`trial-split:`)&&!e.startsWith(`trial:`)&&"),
        ("o.contextMenu.show(_F({trialSplit:!0,",
         "o.contextMenu.show(appendCustomGroupContextMenu(_F({trialSplit:!0,"),
        ("confirmsDelete:T},i),t,n,{minWidth:176})",
         "confirmsDelete:T},i),c,{isInbox:isInboxThread(u),"
         "isThreadRunning:key=>{const th=Ci.current.get(key)??tr.find(e=>RX(e)===key)??$t.find(e=>RX(e)===key)??trialAllThreads.find(e=>RX(e)===key);return Boolean(th&&!be(th.runtime));}"
         "}),t,n,{minWidth:176})"),
        ("if(x.value?.startsWith(`snooze:`)){",
         "if(x.value?.startsWith(`trial:move-to-group:`)){notifySidebarUserAction();assignThreadToCustomGroup(c,x.value.slice(20));return;}"
         "const trialResolveThread=key=>Ci.current.get(key)??tr.find(e=>RX(e)===key)??$t.find(e=>RX(e)===key)??trialAllThreads.find(e=>RX(e)===key);"
         "if(await executeBulkContextMenuAction(x.value,{threadKey:c,"
         "resolveRef:key=>{const th=trialResolveThread(key);return th?Nd(th.environmentId,th.id):null;},"
         "isThreadRunning:key=>{const th=trialResolveThread(key);return Boolean(th&&!be(th.runtime));},"
         "canMutate:(keys,{isTriage})=>{const ths=keys.map(trialResolveThread).filter(Boolean);return ths.length>0&&VX(ths,isTriage,i);},"
         "resolveSnoozeUntil:async preset=>preset===`custom`?await u6():PU(y,preset,D,u.environmentId,i),"
         "onBulkSnooze:async(keys,until)=>{const nowIso=new Date().toISOString();const ths=keys.map(trialResolveThread).filter(th=>th&&d.has(th.environmentId)&&$p(th,{now:nowIso}));if(ths.length>0)await ts(ths,until);},"
         "onSnooze:(ref,until,opts)=>Xo(ref,until,opts),onUnsnooze:ref=>ga(ref),"
         "onBulkSettle:keys=>{const resolved=keys.map(k=>({k,th:trialResolveThread(k)})).filter(x=>x.th);const blocked=resolved.filter(x=>hasOpenPendingQuestion(x.th));const allowed=resolved.filter(x=>!hasOpenPendingQuestion(x.th)).map(x=>x.th);if(blocked.length>0)q.add(C_({type:`error`,title:blocked.length===1?`Cannot settle thread with open question`:`Skipped ${blocked.length} threads with open questions`,description:`Answer or close open questions before settling.`}));const ths=allowed.filter(th=>d.has(th.environmentId)&&th.settledOverride!==`settled`&&!wi.current.has(RX(th)));if(ths.length===0)return;const coKeys=new Set(ths.map(RX));for(const th of ths)ra(Nd(th.environmentId,th.id),{coSettlingKeys:coKeys});},"
         "onSettle:(ref,opts)=>{if(hasOpenPendingQuestion(ref??trialResolveThread(c))){q.add(C_({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));return;}return ra(ref,opts);},onUnsettle:ref=>ma(ref),"
         "onArchive:async ref=>{let archived=!1,res=await ee(ref,{onArchived:()=>{archived=!0}});if(res&&res._tag===`Failure`){if(ct(res))return{ok:!1,cancelled:!0};let err=ec(res);return{ok:!1,archived,error:sd(err,i)??r({$_hash:`4f6f8b15315d1da7`,$_tree:`An error occurred.`})};}return{ok:!0};},"
         "onError:({failedKeys,firstError,reason})=>{q.add(C_({type:`error`,title:reason===`running`?`Cannot archive running threads`:failedKeys.length>0?(failedKeys.length===1?r({$_hash:`bce781677dec6069`,$_tree:`Failed to archive thread`}):`Failed to archive ${failedKeys.length} threads`):r({$_hash:`0b4cbe90b5ec4cd8`,$_tree:`Thread archived, but navigation failed`}),description:firstError??r({$_hash:`4f6f8b15315d1da7`,$_tree:`An error occurred.`})}));},"
         "confirmArchive:E?async count=>{const res=await a(()=>o.dialogs.confirm(count===1?r({$_hash:`4bc62b1c19ddcfc8`,$_tree:[`Archive thread \"`,[`title`],`\"?`]},{title:u.title}):`Archive ${count} selected threads?`));return res._tag!==`Failure`&&Boolean(res.value);}:null}))return;"
         "if(x.value?.startsWith(`snooze:`)){"),
        ("case`ungroup`:jr(CU([u]));return;",
         "case`trial:pin-in-group`:case`trial:unpin-in-group`:notifySidebarUserAction();toggleThreadPinInGroup(getSectionForThread(c),c);return;"
         "case`trial:unassign-custom-group`:notifySidebarUserAction();unassignThreadFromCustomGroup(c);return;case`ungroup`:jr(CU([u]));return;"),
        ("na=(e,t)=>{let n=t===void 0?{}:t;(async()=>{let t=lc(e);if(vt.current.has(t))return;",
         "na=(e,t)=>{let n=t===void 0?{}:t;(async()=>{let t=lc(e);if(hasOpenPendingQuestion(e)||hasOpenPendingQuestion(t)){q.add(C_({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));return;}if(vt.current.has(t))return;"),
        ("switch(a.kind){case`settle`:{vt.current.add(l);",
         "switch(a.kind){case`settle`:{if(hasOpenPendingQuestion(u)||hasOpenPendingQuestion(l)){q.add(C_({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));return;}vt.current.add(l);"),
    ], prefix='import {createTrialPendingAtom,hasOpenPendingQuestion,pendingThreadGroups,pendingFallbackRow,selectPendingThread}'
    ' from "./trial-pending-requests.js";\n'
    'import {useSidebarSections,toggleSection,toggleCustomGroupExpanded,sectionDragWrap,'
    'sectionHeaderLabel,inboxTrayIcon,pinnedSection,orderSidebarSections,shownInView,'
    'partitionSidebarThreads,customSectionId,customHeaderKey,customGroupThreadRow,'
    'customGroupEmptyRow,customGroupCreatorRow,isOrchestratorThread,isForkThread,isSubagentThread,isInboxThread,'
    'getEffectiveSectionOrder,'
    'formatOrchestratorDisplayTitle,applyOrchestratorDisplayTitle,shouldHideOrchestratorSuffix,'
    'normaliseSectionId,applyPinnedAndManualThreadOrder,applySectionSortMode,inboxTopRow,isSectionCompact,'
    'orchestratorCardLayout,nestedChildCardLayout,isNestedChildShelf,orchestratorParentRow,'
    'orchestratorChildrenGroup,orchestratorChildRow,renderOrchestratorTree,shouldSuppressSubagentPending,shouldShowNeedsInputIndicator,'
    'appendCustomGroupContextMenu,assignThreadToCustomGroup,unassignThreadFromCustomGroup,'
    'toggleThreadPinInGroup,autoSeedOrchestratorThreads,isMultiSelectMode,toggleThreadSelected,'
    'executeBulkContextMenuAction,pruneSelectedThreadKeys,'
    'getSectionForThread,setNativeThreadDropHandler,setSidebarHoverFrozen,notifySidebarUserAction,'
    'freezeSidebarPendingGroups,buildPendingDisplayGroups,resolveActiveHighlightKey,'
    'getVisibleCustomGroupEntries,useDraftThreadKeys,mergeDraftVisibleThreads}'
    ' from "./trial-sidebar-sections.js";\n'
    'import {classifySidebarSearchMatches,collectNestedChildKeys,filterSearchCandidatePool,buildVisibleSearchNavThreads,renderSidebarSearchFooter}'
    ' from "./trial-sidebar-search.mjs";\n')

    patch("ChatView", [
        ("setThreadError:d}=e,f;t[0]", "setThreadError:d}=e,f;"
         "const trialRequest=useTrialPendingTarget(Z,`${r}:${i}`);"
         "watchTrialOpenCards(Z,r,i,a);"
         "const trialChatKey=i&&r?`${r}:${i}`:null;"
         "const trialPillHandlesApprovals=useHostApprovalsReady(Z,trialChatKey);t[0]"),
        ("if(t[7]!==i||t[8]!==r||t[9]!==O||t[10]!==a||t[11]!==o){let e=a",
         "if(t[95]!==trialRequest||t[96]!==trialPillHandlesApprovals||t[7]!==i||t[8]!==r||t[9]!==O||t[10]!==a||t[11]!==o){"
         "t[95]=trialRequest;t[96]=trialPillHandlesApprovals;let e=a"),
        ("function Bw(e){let t=(0,Q.c)(95)", "function Bw(e){let t=(0,Q.c)(97)"),
        ("I=e.userInputs.length===0?jw:gy(e.userInputs),N=I[0]",
         "I=e.userInputs.length===0?jw:prioritizeTrialQuestion(gy(e.userInputs),trialRequest),N=filterVisibleUserInputs(I,trialPillHandlesApprovals)[0]"),
        ("onDismiss:d}=e,f=mu(),p=n.responseCapability",
         "onDismiss:d}=e;const trialQuestion=useTrialPendingTarget(Z,"
         "i==null?null:`${i.environmentId}:${i.threadId}`);"
         "focusTrialQuestion(Z,trialQuestion,n.requestId);let f=mu(),p=n.responseCapability"),
        ('"data-pending-user-input-options":K,onOpenChange:te',
         '"data-pending-user-input-options":K,"data-trial-question":trialQuestionKey(i,n.requestId),onOpenChange:te'),
        ("let fe=Y(de),pe;return t[81]!==z||t[82]!==R||t[83]!==N",
         "let fe=Y(de),pe;"
         "const trialCanOperate=Ni(r,Xi);"
         "useRegisterGlobalApprovalResponders(Z,{respondToApproval:p,respondToUserInput:g,"
         "canOperateEnv:envId=>Boolean(envId&&He(envId,`orchestration:operate`))});"
         "usePublishThreadApprovals(Z,{chatKey:trialChatKey,environmentId:r,threadId:i,"
         "approvals:F,respondingRequestIds:T,userInputs:I,userInputRespondingRequestIds:O,"
         "canOperate:Boolean(r&&trialCanOperate),onRespond:V,onRespondUserInput:U});"
         "const trialVisibleUserInputs=Z.useMemo(()=>filterVisibleUserInputs(I,trialPillHandlesApprovals),[I,trialPillHandlesApprovals]);"
         "return t[81]!==z||t[82]!==R||t[83]!==N"),
        ("||t[91]!==F||t[92]!==I||t[93]!==T?(pe={pendingApprovals:F,pendingUserInputs:I,activePendingApproval:z,activePendingUserInput:N,activePendingIsResponding:R,",
         "||t[91]!==F||t[92]!==trialVisibleUserInputs||t[93]!==T?(pe={pendingApprovals:F,pendingUserInputs:trialVisibleUserInputs,activePendingApproval:z,activePendingUserInput:N,activePendingIsResponding:R,"),
        (",t[81]=z,t[82]=R,t[83]=N,t[84]=le,t[85]=ue,t[86]=se,t[87]=W,t[88]=fe,t[89]=V,t[90]=ne,t[91]=F,t[92]=I,t[93]=T,t[94]=pe)",
         ",t[81]=z,t[82]=R,t[83]=N,t[84]=le,t[85]=ue,t[86]=se,t[87]=W,t[88]=fe,t[89]=V,t[90]=ne,t[91]=F,t[92]=trialVisibleUserInputs,t[93]=T,t[94]=pe)"),
        ("function j5(e){let t=(0,Q.c)(6),{threadRef:n}=e,r;t[0]===n?r=t[1]:(r=ah(n),t[0]=n,t[1]=r);let i=hu(r);if(i.length===0)return null;",
         "const TRIAL_CHILD_APPROVAL_RPC_OPTS={reportFailure:!1};"
         "const trialUseChildOperate=envId=>Ni(envId,Xi);"
         "const trialFallbackChildOperate=envId=>Boolean(envId&&He(envId,`orchestration:operate`));"
         "function j5(e){let t=(0,Q.c)(6),{threadRef:n}=e,r;t[0]===n?r=t[1]:(r=ah(n),t[0]=n,t[1]=r);let i=hu(r);"
         "const trialParentKey=n?`${n.environmentId}:${n.threadId}`:null;"
         "const trialChildRespond=vl(Ig.respondToApproval,TRIAL_CHILD_APPROVAL_RPC_OPTS);"
         "const trialPillHandlesApprovals=useHostApprovalsReady(Z,trialParentKey);"
         "const trialGlobalEnvBridge=(0,$.jsx)(TrialGlobalEnvPermissionBridge,{React:Z,jsx:$.jsx,useCanOperate:trialUseChildOperate});"
         "if(i.length===0)return trialGlobalEnvBridge;"
         "const trialChildBridge=(0,$.jsx)(TrialChildApprovalsBridge,{React:Z,jsx:$.jsx,parentChatKey:trialParentKey,entries:i,"
         "useCanOperate:trialUseChildOperate,fallbackCanOperateEnv:trialFallbackChildOperate,respondRpc:trialChildRespond});"),
        ("return t[4]===a?o=t[5]:(o=(0,$.jsx)(`div`,{className:`mb-2 flex max-h-80 flex-col gap-2 overflow-auto`,children:a}),t[4]=a,t[5]=o),o}",
         "return t[4]===a?o=t[5]:(o=(0,$.jsx)(`div`,{className:`mb-2 flex max-h-80 flex-col gap-2 overflow-auto`,children:a}),t[4]=a,t[5]=o),"
         "(0,$.jsx)($.Fragment,{children:[trialGlobalEnvBridge,trialChildBridge,trialPillHandlesApprovals?null:o]})}"),
    ], prefix='import {useTrialPendingTarget,watchTrialOpenCards,prioritizeTrialQuestion,'
    'focusTrialQuestion,trialQuestionKey} from "./trial-pending-requests.js";\n'
    'import {filterVisibleUserInputs,useHostApprovalsReady,usePublishThreadApprovals,'
    'useRegisterGlobalApprovalResponders,TrialChildApprovalsBridge,TrialGlobalEnvPermissionBridge}'
    ' from "./host-approvals.mjs";\n')

    patch("ReadOnlyThreadTimeline", [
        ("let Wr=Ur,Gr=Xt&&or.length>0,Kr;",
         "const trialTarget=useTrialPendingTarget($,K);"
         "const trialPillHandlesApprovals=useHostApprovalsReady($,K);"
         "revealTrialTimelineRequest($,trialTarget,K,or,"
         "Cr.some(approval=>approval.requestId===trialTarget?.id),N,Br,On);"
         "let Wr=Ur,Gr=Xt&&or.length>0,Kr;"),
        ("let hs=Cr.length>0?",
         "let hs=!trialPillHandlesApprovals&&Cr.length>0?"),
        ("e=(0,Z.jsx)(Jm,{approval:te})", "e=_6(te)"),
        ("e=(0,Z.jsx)(Jm,{approval:p})", "e=_6(p)"),
        ("function _6(e){return(0,Z.jsx)(Jm,{approval:e},e.requestId)}",
         'function TrialApprovalCard({approval:e}){const {routeThreadKey}=($.use)($u);'
         'if(useHostApprovalsReady($,routeThreadKey))return null;'
         'return(0,Z.jsx)("div",{"data-trial-approval":e.requestId,children:(0,Z.jsx)(Jm,{approval:e})});}'
         'function _6(e){return(0,Z.jsx)(TrialApprovalCard,{approval:e},e.requestId)}'),
    ], prefix='import {useTrialPendingTarget,revealTrialTimelineRequest}'
    ' from "./trial-pending-requests.js";\n'
    'import {useHostApprovalsReady} from "./host-approvals.mjs";\n')
