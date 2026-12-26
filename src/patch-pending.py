"""Wire the Pending shelf and request navigation into the pinned client."""


def _replace_all(code, pairs, label):
    for old, new in pairs:
        assert code.count(old) == 1, (label, old, code.count(old))
        code = code.replace(old, new, 1)
    return code


def _patch_main(code):
    if "function oF(e){return!" in code:
        # 0.1.17
        return _replace_all(code, [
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
        ], "main")

    # 0.1.19
    return _replace_all(code, [
        ("function Ore(e){", "const trialPendingAtom=createTrialPendingAtom("
         "Vf,X,Qm.threadShellsAtom,yl.connectedEnvironmentIdsAtom,Gm.quietThreadAtom,yl.environmentIdsAtom,void 0,lg.projectsAtom);"
         "function trialUsePendingRequests(){return oi(trialPendingAtom);}"
         "function trialUseThreadShells(){return oi(Qm.threadShellsAtom);}"
         "function trialUseProjects(){return oi(lg.projectsAtom);}"
         "function Ore(e){"),
        ("function B5(e){return!e.startsWith(`trial-split:`)&&",
         "function B5(e){return!e.startsWith(`trial-split:`)&&!e.startsWith(`trial:`)&&"),
        ("a.contextMenu.show(nne({trialSplit:!0,",
         "a.contextMenu.show(appendCustomGroupContextMenu(nne({trialSplit:!0,"),
        ("confirmsDelete:E},i),t,n,{minWidth:176})",
         "confirmsDelete:E},i),s,{isInbox:isInboxThread(l),"
         "isThreadRunning:key=>{const th=Vi.current.get(key)??fr.find(e=>$Z(e)===key)??trialAllThreads.find(e=>$Z(e)===key);return Boolean(th&&!Jt(th.runtime));}"
         "}),t,n,{minWidth:176})"),
        ("if(b.value?.startsWith(`snooze:`)){",
         "if(b.value?.startsWith(`trial:move-to-group:`)){notifySidebarUserAction();assignThreadToCustomGroup(s,b.value.slice(20));return;}"
         "const trialResolveThread=key=>Vi.current.get(key)??fr.find(e=>$Z(e)===key)??trialAllThreads.find(e=>$Z(e)===key);"
         "if(await executeBulkContextMenuAction(b.value,{threadKey:s,"
         "resolveRef:key=>{const th=trialResolveThread(key);return th?C(th.environmentId,th.id):null;},"
         "isThreadRunning:key=>{const th=trialResolveThread(key);return Boolean(th&&!Jt(th.runtime));},"
         "canMutate:(keys,{isTriage})=>{const ths=keys.map(trialResolveThread).filter(Boolean);return ths.length>0&&nQ(ths,isTriage,i);},"
         "resolveSnoozeUntil:async preset=>preset===`custom`?await N5():R5(v,preset,k,l.environmentId,i),"
         "onBulkSnooze:async(keys,until)=>{const nowIso=new Date().toISOString();const ths=keys.map(trialResolveThread).filter(th=>th&&u.has(th.environmentId)&&$u(th,{now:nowIso}));for(const th of ths)await cs(C(th.environmentId,th.id),until);},"
         "onSnooze:(ref,until,opts)=>cs(ref,until,opts),onUnsnooze:ref=>Ma(ref),"
         "onBulkSettle:keys=>{const resolved=keys.map(k=>({k,th:trialResolveThread(k)})).filter(x=>x.th);const blocked=resolved.filter(x=>hasOpenPendingQuestion(x.th));const allowed=resolved.filter(x=>!hasOpenPendingQuestion(x.th)).map(x=>x.th);if(blocked.length>0)J.add(g1({type:`error`,title:blocked.length===1?`Cannot settle thread with open question`:`Skipped ${blocked.length} threads with open questions`,description:`Answer or close open questions before settling.`}));const ths=allowed.filter(th=>u.has(th.environmentId)&&th.settledOverride!==`settled`&&!Hi.current.has($Z(th)));if(ths.length===0)return;for(const th of ths)xa(C(th.environmentId,th.id));},"
         "onSettle:(ref,opts)=>{if(hasOpenPendingQuestion(ref??trialResolveThread(s))){J.add(g1({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));return;}return xa(ref,opts);},onUnsettle:ref=>Aa(ref),"
         "onArchive:async ref=>{let archived=!1,res=await ee(ref,{onArchived:()=>{archived=!0}});if(res&&res._tag===`Failure`){if(xc(res))return{ok:!1,cancelled:!0};let err=Ie(res);return{ok:!1,archived,error:Eu(err,i)??r({$_hash:`4f6f8b15315d1da7`,$_tree:`An error occurred.`})};}return{ok:!0};},"
         "onError:({failedKeys,firstError,reason})=>{J.add(g1({type:`error`,title:reason===`running`?`Cannot archive running threads`:failedKeys.length>0?(failedKeys.length===1?r({$_hash:`bce781677dec6069`,$_tree:`Failed to archive thread`}):`Failed to archive ${failedKeys.length} threads`):r({$_hash:`0b4cbe90b5ec4cd8`,$_tree:`Thread archived, but navigation failed`}),description:firstError??r({$_hash:`4f6f8b15315d1da7`,$_tree:`An error occurred.`})}));},"
         "confirmArchive:O?async count=>{const res=await zi(()=>a.dialogs.confirm(count===1?r({$_hash:`4bc62b1c19ddcfc8`,$_tree:[`Archive thread \"`,[`title`],`\"?`]},{title:l.title}):`Archive ${count} selected threads?`));return res._tag!==`Failure`&&Boolean(res.value);}:null}))return;"
         "if(b.value?.startsWith(`snooze:`)){"),
        ("case`ungroup`:Ur(E5([l]));return;",
         "case`trial:pin-in-group`:case`trial:unpin-in-group`:notifySidebarUserAction();toggleThreadPinInGroup(getSectionForThread(s),s);return;"
         "case`trial:unassign-custom-group`:notifySidebarUserAction();unassignThreadFromCustomGroup(s);return;case`ungroup`:Ur(E5([l]));return;"),
        ("xa=(e,t)=>{let n=t===void 0?{}:t;(async()=>{let t=Hn(e);if(yt.current.has(t))return;",
         "xa=(e,t)=>{let n=t===void 0?{}:t;(async()=>{let t=Hn(e);if(hasOpenPendingQuestion(e)||hasOpenPendingQuestion(t)){J.add(g1({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));return;}if(yt.current.has(t))return;"),
        ("switch(a.kind){case`settle`:{yt.current.add(l);",
         "switch(a.kind){case`settle`:{if(hasOpenPendingQuestion(u)||hasOpenPendingQuestion(l)){J.add(g1({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));return;}yt.current.add(l);"),
    ], "main (0.1.19)")


def _patch_chat_view(code):
    if "function Bw(e){let t=(0,Q.c)(95)" in code:
        # 0.1.17
        return _replace_all(code, [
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
        ], "ChatView")

    # 0.1.19: inject unshadowed permission helpers from ownerWindow
    # (local `G` inside fR shadows imported `Ci as G`, and `Oi` is the reactive hook).
    code = _replace_all(code, [
        ("Ci as G,", "Ci as G,Ci as trialHasPermission,Oi as trialUseHasPermission,"),
        ("function fR(e){let t=(0,Q.c)(96),", "function fR(e){let t=(0,Q.c)(98),"),
        ("setThreadError:f}=e,p;t[0]", "setThreadError:f}=e,p;"
         "const trialRequest=useTrialPendingTarget(Z,`${r}:${i}`);"
         "watchTrialOpenCards(Z,r,i,a);"
         "const trialChatKey=i&&r?`${r}:${i}`:null;"
         "const trialPillHandlesApprovals=useHostApprovalsReady(Z,trialChatKey);t[0]"),
        ("t[9]!==i||t[10]!==r||t[11]!==M.userInputs||t[12]!==O||t[13]!==s?(R=M.userInputs.length===0?rR:Kh(M.userInputs),I=R[0]??null,",
         "t[96]!==trialRequest||t[97]!==trialPillHandlesApprovals||t[9]!==i||t[10]!==r||t[11]!==M.userInputs||t[12]!==O||t[13]!==s?(t[96]=trialRequest,t[97]=trialPillHandlesApprovals,"
         "R=M.userInputs.length===0?rR:prioritizeTrialQuestion(Kh(M.userInputs),trialRequest),I=filterVisibleUserInputs(R,trialPillHandlesApprovals)[0]??null,"),
        ("onDismiss:d}=e,f=Fn(),p=n.responseCapability",
         "onDismiss:d}=e;const trialQuestion=useTrialPendingTarget(Z,"
         "i==null?null:`${i.environmentId}:${i.threadId}`);"
         "focusTrialQuestion(Z,trialQuestion,n.requestId);let f=Fn(),p=n.responseCapability"),
        ('"data-pending-user-input-options":re,onOpenChange:ie',
         '"data-pending-user-input-options":re,"data-trial-question":trialQuestionKey(i,n.requestId),onOpenChange:ie'),
        ("let ge=J(he),_e;return t[82]!==V||t[83]!==B||t[84]!==I",
         "let ge=J(he),_e;"
         "const trialCanOperate=trialUseHasPermission(r,`orchestration:operate`);"
         "useRegisterGlobalApprovalResponders(Z,{respondToApproval:m,respondToUserInput:g,"
         "canOperateEnv:envId=>Boolean(envId&&trialHasPermission(envId,`orchestration:operate`))});"
         "usePublishThreadApprovals(Z,{chatKey:trialChatKey,environmentId:r,threadId:i,"
         "approvals:P,respondingRequestIds:T,userInputs:R,userInputRespondingRequestIds:O,"
         "canOperate:Boolean(r&&trialCanOperate),onRespond:U,onRespondUserInput:ee});"
         "const trialVisibleUserInputs=Z.useMemo(()=>filterVisibleUserInputs(R,trialPillHandlesApprovals),[R,trialPillHandlesApprovals]);"
         "return t[82]!==V||t[83]!==B||t[84]!==I"),
        ("||t[92]!==P||t[93]!==R||t[94]!==T?(_e={pendingApprovals:P,pendingUserInputs:R,activePendingApproval:V,activePendingUserInput:I,activePendingIsResponding:B,",
         "||t[92]!==P||t[93]!==trialVisibleUserInputs||t[94]!==T?(_e={pendingApprovals:P,pendingUserInputs:trialVisibleUserInputs,activePendingApproval:V,activePendingUserInput:I,activePendingIsResponding:B,"),
        (",t[92]=P,t[93]=R,t[94]=T,t[95]=_e)",
         ",t[92]=P,t[93]=trialVisibleUserInputs,t[94]=T,t[95]=_e)"),
        ("function c9(e){let t=(0,Q.c)(9),{threadRef:n,onOpenThread:r}=e,i;t[0]===n?i=t[1]:(i=s_(n),t[0]=n,t[1]=i);let a=kr(i);if(a.length===0)return null;",
         "const TRIAL_CHILD_APPROVAL_RPC_OPTS={reportFailure:!1};"
         "const trialUseChildOperate=envId=>trialUseHasPermission(envId,`orchestration:operate`);"
         "const trialFallbackChildOperate=envId=>Boolean(envId&&trialHasPermission(envId,`orchestration:operate`));"
         "function c9(e){let t=(0,Q.c)(9),{threadRef:n,onOpenThread:r}=e,i;t[0]===n?i=t[1]:(i=s_(n),t[0]=n,t[1]=i);let a=kr(i);"
         "const trialParentKey=n?`${n.environmentId}:${n.threadId}`:null;"
         "const trialChildRespond=Vo(v0.respondToApproval,TRIAL_CHILD_APPROVAL_RPC_OPTS);"
         "const trialPillHandlesApprovals=useHostApprovalsReady(Z,trialParentKey);"
         "const trialGlobalEnvBridge=(0,$.jsx)(TrialGlobalEnvPermissionBridge,{React:Z,jsx:$.jsx,useCanOperate:trialUseChildOperate});"
         "if(a.length===0)return trialGlobalEnvBridge;"
         "const trialChildBridge=(0,$.jsx)(TrialChildApprovalsBridge,{React:Z,jsx:$.jsx,parentChatKey:trialParentKey,entries:a,"
         "useCanOperate:trialUseChildOperate,fallbackCanOperateEnv:trialFallbackChildOperate,respondRpc:trialChildRespond});"),
        ("return t[7]===o?s=t[8]:(s=(0,$.jsx)(`div`,{className:`mb-2 flex max-h-80 flex-col gap-2 overflow-auto`,children:o}),t[7]=o,t[8]=s),s}",
         "return t[7]===o?s=t[8]:(s=(0,$.jsx)(`div`,{className:`mb-2 flex max-h-80 flex-col gap-2 overflow-auto`,children:o}),t[7]=o,t[8]=s),"
         "(0,$.jsx)($.Fragment,{children:[trialGlobalEnvBridge,trialChildBridge,trialPillHandlesApprovals?null:s]})}"),
    ], "ChatView (0.1.19)")
    return code


def _patch_read_only_timeline(code):
    if "let Wr=Ur,Gr=Xt&&or.length>0,Kr;" in code:
        # 0.1.17
        return _replace_all(code, [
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
        ], "ReadOnlyThreadTimeline")

    # 0.1.19
    return _replace_all(code, [
        ("let Mo=jo,",
         "const trialTarget=useTrialPendingTarget($,W);"
         "const trialPillHandlesApprovals=useHostApprovalsReady($,W);"
         "revealTrialTimelineRequest($,trialTarget,W,pr,"
         "kr.some(approval=>approval.requestId===trialTarget?.id),j,Kr,Mn);"
         "let Mo=jo,"),
        ("children:(0,Z.jsx)(wm,{children:kr.map(YS)})",
         "children:trialPillHandlesApprovals?null:(0,Z.jsx)(wm,{children:kr.map(YS)})"),
        ("e=(0,Z.jsx)(r1,{approval:oe})", "e=YS(oe)"),
        ("e=(0,Z.jsx)(r1,{approval:p})", "e=YS(p)"),
        ("function YS(e){return(0,Z.jsx)(r1,{approval:e},e.requestId)}",
         'function TrialApprovalCard({approval:e}){const {routeThreadKey}=($.use)(Rf);'
         'if(useHostApprovalsReady($,routeThreadKey))return null;'
         'return(0,Z.jsx)("div",{"data-trial-approval":e.requestId,children:(0,Z.jsx)(r1,{approval:e})});}'
         'function YS(e){return(0,Z.jsx)(TrialApprovalCard,{approval:e},e.requestId)}'),
    ], "ReadOnlyThreadTimeline (0.1.19)")


def patch_pending(patch, add_module):
    add_module("pending-requests.js", "trial-pending-requests.js")
    add_module("host-approvals.mjs", "host-approvals.mjs")
    add_module("group-icons.mjs", "group-icons.mjs")
    add_module("sidebar-sections.js", "trial-sidebar-sections.js")
    add_module("sidebar-search.mjs", "trial-sidebar-search.mjs")
    patch("main", [_patch_main], prefix='import {createTrialPendingAtom,hasOpenPendingQuestion,pendingThreadGroups,pendingFallbackRow,selectPendingThread}'
    ' from "./trial-pending-requests.js";\n'
    'import {useSidebarSections,toggleSection,toggleCustomGroupExpanded,sectionDragWrap,'
    'sectionHeaderLabel,inboxTrayIcon,pinnedSection,orderSidebarSections,shownInView,'
    'partitionSidebarThreads,customSectionId,customHeaderKey,customGroupThreadRow,'
    'customGroupEmptyRow,customGroupCreatorRow,isOrchestratorThread,isForkThread,isSubagentThread,isInboxThread,'
    'getEffectiveSectionOrder,'
    'formatOrchestratorDisplayTitle,applyOrchestratorDisplayTitle,shouldHideOrchestratorSuffix,isSectionTopLevelInputOnly,'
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

    patch("ChatView", [_patch_chat_view], prefix='import {useTrialPendingTarget,watchTrialOpenCards,prioritizeTrialQuestion,'
    'focusTrialQuestion,trialQuestionKey} from "./trial-pending-requests.js";\n'
    'import {filterVisibleUserInputs,useHostApprovalsReady,usePublishThreadApprovals,'
    'useRegisterGlobalApprovalResponders,TrialChildApprovalsBridge,TrialGlobalEnvPermissionBridge}'
    ' from "./host-approvals.mjs";\n')

    patch("ReadOnlyThreadTimeline", [_patch_read_only_timeline], prefix='import {useTrialPendingTarget,revealTrialTimelineRequest}'
    ' from "./trial-pending-requests.js";\n'
    'import {useHostApprovalsReady} from "./host-approvals.mjs";\n')
