"""Wire the Pending shelf and request navigation into the pinned client."""


def patch_pending(patch, add_module):
    add_module("pending-requests.js", "trial-pending-requests.js")
    add_module("sidebar-sections.js", "trial-sidebar-sections.js")
    # The sidebar list renders Pending rows through its native row component.
    # y is useAtomValue at module scope. Qoe shadows it, so it calls this helper.
    patch("main", [
        ("pu as n0,px as r0", "pS as trialDetail,pu as n0,px as r0"),
        ("function Ese(e){", "const trialPendingAtom=createTrialPendingAtom("
         "kl,Y,w1.threadShellsAtom,oo.connectedEnvironmentIdsAtom,trialDetail.quietThreadAtom,oo.environmentIdsAtom);"
         "function trialUsePendingRequests(){return y(trialPendingAtom);}"
         "function Ese(e){"),
    ], prefix='import {createTrialPendingAtom,pendingThreadGroups,pendingFallbackRow,selectPendingThread}'
    ' from "./trial-pending-requests.js";\n'
    'import {useSidebarSections,toggleSection,sectionDragWrap,pinnedSection,orderSidebarSections,shownInView}'
    ' from "./trial-sidebar-sections.js";\n')

    patch("ChatView", [
        ("setThreadError:u}=e,d;t[0]", "setThreadError:u}=e,d;"
         "const trialRequest=useTrialPendingTarget(Z,`${n}:${r}`);"
         "watchTrialOpenCards(Z,n,r,i);t[0]"),
        ("if(t[7]!==r||t[8]!==n||t[9]!==E||t[10]!==i||t[11]!==a){let e=i",
         "if(t[87]!==trialRequest||t[7]!==r||t[8]!==n||t[9]!==E||t[10]!==i||t[11]!==a){"
         "t[87]=trialRequest;let e=i"),
        ("function B9(e){let t=(0,Q.c)(87)", "function B9(e){let t=(0,Q.c)(88)"),
        ("P=e.userInputs.length===0?j9:Hu(e.userInputs),j=P[0]",
         "P=e.userInputs.length===0?j9:prioritizeTrialQuestion(Hu(e.userInputs),trialRequest),j=P[0]"),
        ("onDismiss:d}=e,f=fo(),p=n.responseCapability",
         "onDismiss:d}=e;const trialQuestion=useTrialPendingTarget(Z,"
         "i==null?null:`${i.environmentId}:${i.threadId}`);"
         "focusTrialQuestion(Z,trialQuestion,n.requestId);let f=fo(),p=n.responseCapability"),
        ('"data-pending-user-input-options":V,onOpenChange:H',
         '"data-pending-user-input-options":V,"data-trial-question":trialQuestionKey(i,n.requestId),onOpenChange:H'),
    ], prefix='import {useTrialPendingTarget,watchTrialOpenCards,prioritizeTrialQuestion,'
    'focusTrialQuestion,trialQuestionKey} from "./trial-pending-requests.js";\n')

    patch("ReadOnlyThreadTimeline", [
        ("let Cr=Sr,wr=Ut&&Xn.length>0,Tr;",
         "const trialTarget=useTrialPendingTarget(Q,U);"
         "revealTrialTimelineRequest(Q,trialTarget,U,Xn,"
         "or.some(approval=>approval.requestId===trialTarget?.id),M,xr,_n);"
         "let Cr=Sr,wr=Ut&&Xn.length>0,Tr;"),
        ("e=(0,$.jsx)(pp,{approval:H})", "e=N4(H)"),
        ("e=(0,$.jsx)(pp,{approval:p})", "e=N4(p)"),
        ("function N4(e){return(0,$.jsx)(pp,{approval:e},e.requestId)}",
         'function N4(e){return(0,$.jsx)("div",{"data-trial-approval":e.requestId,'
         'children:(0,$.jsx)(pp,{approval:e})},e.requestId)}'),
    ], prefix='import {useTrialPendingTarget,revealTrialTimelineRequest}'
    ' from "./trial-pending-requests.js";\n')
