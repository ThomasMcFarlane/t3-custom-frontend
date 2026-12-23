"""Apply the trial sidebar patch to the matching upstream production distribution."""
import hashlib
import json
import re
import runpy
import shutil
import sys
from pathlib import Path

from chat_splits import apply_splits


def find_bundle_by_signature(dist_dir, matcher, label):
    matches = [
        path for path in sorted(dist_dir.glob("assets/*.js"))
        if matcher(path.read_text())
    ]
    if len(matches) != 1:
        raise ValueError(
            f"Expected one {label} bundle matching signature, found {len(matches)}: "
            f"{[p.name for p in matches]}"
        )
    return matches[0]


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    release, output = map(Path, args)
    dist = output / "client"
    if dist.exists():
        shutil.rmtree(dist)
    shutil.copytree(release, dist)

    main_bundle, = dist.glob("assets/main-*.js")
    code = main_bundle.read_text()

    def replace_once(old, new):
        nonlocal code
        assert code.count(old) == 1, (old, code.count(old))
        code = code.replace(old, new, 1)

    # Yue is the compiled sidebar partition hook. RX is the scoped thread key,
    # Ph is the existing effective-snooze predicate and ur is useLocalStorage.
    # lc(Nd(environmentId, threadId)) is the scoped thread key that RX returns.
    replace_once('function Yue(e)', '''const trialOrchestratorSortDisabled = { draggable: true, droppable: true };
    function trialPendingThreadKeys(requests) {
      return new Set(requests.map(({ ref }) => lc(Nd(ref.environmentId, ref.threadId))));
    }
    function trialVisibleChildKeys(children) {
      if (!Array.isArray(children) || children.length === 0) return [];
      return children.flatMap(c => [c.key, ...trialVisibleChildKeys(c.visibleChildren)]);
    }
    function trialPartitionSidebar(sections, allThreads, projects, environmentIds, now, pendingKeys, trialSections, routeKey) {
      return partitionSidebarThreads({
        pinned: sections.pinned,
        active: sections.active,
        working: sections.working,
        snoozed: sections.snoozed,
        settled: sections.settled,
        allThreads,
        projects,
        connectedEnvironmentIds: environmentIds,
        isSnoozed: thread => Ph(thread, { now }),
        pendingKeys,
        customGroups: trialSections.customGroups,
        sectionOrder: trialSections.order,
        pinnedGroups: trialSections.pinnedGroups,
        orchestratorExpanded: trialSections.orchestratorExpanded,
        subagentsExpanded: trialSections.subagentsExpanded,
        pinnedThreads: trialSections.pinnedThreads,
        threadOrder: trialSections.threadOrder,
        sectionSortModes: trialSections.sectionSortModes,
        hideOrchestratorSuffix: trialSections.hideOrchestratorSuffix,
        routeKey,
        getKey: RX,
      });
    }
    function Yue(e)''')
    replace_once('g=m1(s),[_,v]=ur', 'g=m1(s),[trialExpanded,trialSetExpanded]=ur("t3code:sidebar:orchestrator-expanded",true,Lf),'
                 'trialPendingRequests=trialUsePendingRequests(),trialAllThreads=trialUseThreadShells(),trialProjects=trialUseProjects(),trialSections=useSidebarSections(Z),'
                 '_trialSeeded=(0,Z.useEffect)(()=>{autoSeedOrchestratorThreads(trialAllThreads,{getKey:RX,isSnoozed:thread=>Ph(thread,{now:Date.now()})});},[trialAllThreads]),[_,v]=ur')
    replace_once(
        '{pinnedThreads:M,activeThreads:N,workingThreads:P,snoozedThreads:F,settledThreads:I}=j,L;',
        '''{orchestratorGroups:trialOrchestratorGroups,orchestratorGroupsByKey:trialOrchestratorGroupsByKey,customGroupThreads:trialCustomGroupThreads,pinned:M,active:N,working:P,snoozed:F,settled:I,inboxThread:trialInboxThread,inboxKey:trialInboxKey,pendingKeys:trialPlacedPendingKeys,renderedThreadKeys:trialRenderedThreadKeys}=trialPartitionSidebar({
          pinned:j.pinnedThreads,active:j.activeThreads,working:j.workingThreads,snoozed:j.snoozedThreads,settled:j.settledThreads,
        },trialAllThreads,trialProjects,a,j.snoozeNow,trialPendingThreadKeys(trialPendingRequests),trialSections,e.trialRouteThreadKey??l),
        trialRouteKey=e.trialRouteThreadKey??l,
        trialActiveKey=resolveActiveHighlightKey(e.trialRouteThreadKey,l,{inboxKey:trialInboxKey,pendingKeys:trialPlacedPendingKeys,renderedThreadKeys:trialRenderedThreadKeys}),
        trialVisible=trialExpanded?trialOrchestratorGroups:trialOrchestratorGroups.map(g=>({...g,visibleChildren:g.visibleChildren.filter(c=>shownInView(c.key,trialRouteKey)||c.hasActiveDescendant)})).filter(g=>shownInView(g.key,trialRouteKey)||g.visibleChildren.length>0),
        trialExpandOrch=thread=>{const grp=trialOrchestratorGroupsByKey.get(RX(thread));return grp?[thread,...grp.visibleChildren.map(c=>c.thread)]:[thread];},
        trialCustomVisible=trialSections.customGroups.groups.flatMap(g=>{const entries=trialCustomGroupThreads.get(g.id)??[];return (g.expanded!==false?entries:entries.filter(({key})=>shownInView(key,trialRouteKey)||Boolean(trialOrchestratorGroupsByKey.get(key)?.hasActiveDescendant))).flatMap(({thread})=>trialExpandOrch(thread));}),L;''',
    )
    replace_once('ne=[...M,...te===null?', 'ne=[...(trialInboxThread?[trialInboxThread]:[]),...trialVisible.flatMap(g=>[g.thread,...g.visibleChildren.map(c=>c.thread)]),...trialCustomVisible,...M.flatMap(trialExpandOrch),...te===null?')
    replace_once(
        '{...j,workingShelfEnabled:m,threads:s,searchableThreads:o===null?j.searchableThreads:[...M,...N,...P,...F,...I],',
        '''{...j,workingShelfEnabled:m,pinnedThreads:M,activeThreads:N,workingThreads:P,snoozedThreads:F,settledThreads:I,
        orchestratorCount:trialOrchestratorGroups.length,orchestratorShelfExpanded:trialExpanded,
        toggleOrchestratorShelf:()=>trialSetExpanded(value=>!value),visibleOrchestrators:trialVisible,
        trialOrchestratorGroupsByKey,trialInboxThread,trialInboxKey,trialPlacedPendingKeys,trialRenderedThreadKeys,trialActiveKey,
        trialCustomGroupThreads,trialPendingRequests,trialAllThreads,trialSections,
        threads:s,searchableThreads:o===null?j.searchableThreads:[...j.pinnedThreads,...j.activeThreads,...j.workingThreads,...j.snoozedThreads,...j.settledThreads],''',
    )
    replace_once(
        'routeRowThreadKey:nn,',
        'routeRowThreadKey:nn,trialRouteThreadKey:Vt,',
    )
    replace_once(
        'snoozeNow:er,searchableThreads:tr',
        'snoozeNow:er,orchestratorCount:trialCount,orchestratorShelfExpanded:trialExpanded,toggleOrchestratorShelf:trialToggle,'
        'visibleOrchestrators:trialVisible,trialOrchestratorGroupsByKey,trialInboxThread,trialInboxKey,trialPlacedPendingKeys,trialRenderedThreadKeys,trialActiveKey,'
        'trialCustomGroupThreads,trialPendingRequests:trialPending,trialAllThreads,trialSections,searchableThreads:tr',
    )
    assert code.count('Gn.length+qn.length+Jn.length+Yn.length') == 2
    code = code.replace('Gn.length+qn.length+Jn.length+Yn.length', '(trialInboxThread?1:0)+trialCount+trialCustomGroupThreads.size+Gn.length+qn.length+Jn.length+Yn.length')
    replace_once('bo=yo.join(`\\0`)', 'bo=[yo[0],trialInboxKey??"",trialSections.hoverFlushNonce??0,[...trialOrchestratorGroupsByKey.values()].flatMap(g=>[g.key+":"+g.children.length+":"+g.expanded+":"+g.subagentsExpanded,...trialVisibleChildKeys(g.visibleChildren)]).join("\\n"),JSON.stringify(trialSections.customGroups),JSON.stringify(trialSections.order),JSON.stringify(trialSections.pinnedGroups),JSON.stringify(trialSections.pinnedThreads),JSON.stringify(trialSections.threadOrder),JSON.stringify(trialSections.sectionSortModes),...yo.slice(1)].join(`\\0`)')
    replace_once('let Do=Eo.join(`:`)', 'let Do=[trialExpanded,trialSections.hoverFlushNonce??0,JSON.stringify(trialSections.expanded),JSON.stringify(trialSections.pinnedGroups),JSON.stringify(trialSections.orchestratorExpanded),JSON.stringify(trialSections.subagentsExpanded),JSON.stringify(trialSections.compactSections),JSON.stringify(trialSections.hideOrchestratorSuffix),JSON.stringify(trialSections.customGroupIcons),JSON.stringify(trialSections.sectionSortModes),...Eo].join(`:`)')
    replace_once('s=r||!o?hY:gY,c;', 's=r==="all"?trialOrchestratorSortDisabled:r||!o?hY:gY,c;')
    # In xse, apply per-group "Hide 'Orchestrator' suffix" and widget_attention needs_input
    # pending indicator AFTER dg() resolves the live store thread so rows staying in a
    # higher-placed section still display their native pending/needs-input indicator.
    replace_once(
        't[9]!==y||t[10]!==a.thread?(b=y===null?a.thread:a.thread.runtime===null?y:Vv(y),t[9]=y,t[10]=a.thread,t[11]=b):b=t[11];let x=b,S;',
        't[9]!==y||t[10]!==a.thread?(b=y===null?a.thread:a.thread.runtime===null?y:Vv(y),t[9]=y,t[10]=a.thread,t[11]=b):b=t[11];'
        'let x=b;'
        'if(a.trialSuppressSubagentPending&&x.pendingSubagentRequest)x={...x,pendingSubagentRequest:null};'
        'if(a.trialNeedsInput&&!x.hasPendingApprovals&&!x.hasPendingUserInput)x={...x,hasPendingUserInput:!0};'
        'if(a.trialHideOrchestratorSuffix&&isOrchestratorThread(x))x={...x,title:formatOrchestratorDisplayTitle(x.title)};let S;',
    )
    # In xY, allow a dedicated row icon override (used by the top Inbox row, or null to omit
    # the project icon on nested child rows in both card and slim modes) while keeping the
    # native right-side status indicator.
    replace_once('t[187]=gn):gn=t[187];let _n=gn,vn;', 't[187]=gn):gn=t[187];let _n=e.trialRowIcon!==void 0?e.trialRowIcon:gn,vn;')
    replace_once(
        'f=o?null:(0,Q.jsx)(`span`,{className:K(`flex shrink-0 items-center transition-opacity`,(!e.isActive||T===`unsettle`)&&sY),children:e.project?(0,Q.jsx)(Zf,{project:e.project,fallbackProjects:He,className:`size-4`}):null})',
        'f=o||e.trialRowIcon===null?null:(0,Q.jsx)(`span`,{className:K(`flex shrink-0 items-center transition-opacity`,(!e.isActive||T===`unsettle`)&&sY),children:e.trialRowIcon!==void 0?e.trialRowIcon:e.project?(0,Q.jsx)(Zf,{project:e.project,fallbackProjects:He,className:`size-4`}):null})',
    )
    replace_once(
        '(o||Oe)&&Ee',
        '(o||Oe||(e.trialRowIcon===null&&Ee&&(Ee.icon===`approval`||Ee.icon===`input`||Ee.icon===`action`)))&&Ee',
    )
    replace_once('t=(t,n,r)=>{let i=lc(Nd(t.environmentId,t.id)),a=n===`active`', 'trialAllPendingKeys=trialPendingThreadKeys(trialPending),trialBaseRow=(t,n,r,inTrialShelf=false,trialLayout=void 0,trialHideSuffix=false,trialSuppressSubagentPending=false)=>{let i=lc(Nd(t.environmentId,t.id)),a=n===`active`')
    replace_once('isActive:nn===i,revealRef:nn===i?pn:void 0,isRouteThread:Vt===i,', 'isActive:trialActiveKey===i,revealRef:trialActiveKey===i?pn:void 0,isRouteThread:Vt===i,')
    replace_once('routeThreadKey:nn,', 'routeThreadKey:trialActiveKey,')
    # The thread context menu looks the thread up in the visible list (tr). Pending,
    # Orchestrators, and nested subagents show threads that "Everything else" leaves out,
    # so fall back to all sidebar threads ($t) and threadShellsAtom (trialAllThreads).
    replace_once('let u=Ci.current.get(c)??tr.find(e=>RX(e)===c);if(!u)return;',
                 'let u=Ci.current.get(c)??tr.find(e=>RX(e)===c)??$t.find(e=>RX(e)===c)??trialAllThreads.find(e=>RX(e)===c);if(!u)return;')
    # inTrialShelf names the Pending or Orchestrators shelf. A thread can show in
    # both, so shelf rows get their own React key and sortable id.
    replace_once('sortableId:i,contextDrag:Ca,', 'sortableId:inTrialShelf?inTrialShelf+":"+i:i,contextDrag:Ca,')
    replace_once('sortableDisabled:dt===i||!Kn.has(i)||Be!==null,', 'sortableDisabled:"all",')
    replace_once('groupTint:he?pm(o?.group.icon):void 0,layout:Cn,section:n,', 'groupTint:he?pm(o?.group.icon):void 0,layout:trialLayout??Cn,section:n,')
    replace_once('navigationParent:o?.id??r??', 'navigationParent:(inTrialShelf?"shelf:"+inTrialShelf:undefined)??o?.id??r??')
    replace_once('pinningSupported:d.has(t.environmentId),multiplePullRequestsSupported:d.has(t.environmentId),isPinned:t.pinnedAt!=null,',
                 'pinningSupported:!1,multiplePullRequestsSupported:d.has(t.environmentId),isPinned:!1,'
                 'trialRowIcon:inTrialShelf==="inbox"?inboxTrayIcon(Q.jsx):isNestedChildShelf(inTrialShelf)?null:void 0,trialHideOrchestratorSuffix:trialHideSuffix,'
                 'trialSuppressSubagentPending:Boolean(trialSuppressSubagentPending),'
                 'trialNeedsInput:trialAllPendingKeys.has(i),')
    replace_once('onThreadClick:ea,onThreadActivate:Ii,onStartRename:Ji,',
                 'onThreadClick:(inTrialShelf==="pending"||inTrialShelf==="inbox"||trialAllPendingKeys.has(i))?(...x)=>(selectPendingThread(t),ea(...x)):ea,'
                 'onThreadActivate:(inTrialShelf==="pending"||inTrialShelf==="inbox"||trialAllPendingKeys.has(i))?(...x)=>(selectPendingThread(t),Ii(...x)):Ii,'
                 'onStartRename:(ref,_title)=>Ji(ref,t.title),')
    replace_once('onSettle:ia,onActionSweepStart:Ka,onUnsettle:ma,onSnooze:Xo,onUnsnooze:ga,onUnpin:Xa,',
                 'onSettle:(...x)=>(notifySidebarUserAction(),ia(...x)),'
                 'onActionSweepStart:Ka,'
                 'onUnsettle:(...x)=>(notifySidebarUserAction(),ma(...x)),'
                 'onSnooze:(...x)=>(notifySidebarUserAction(),Xo(...x)),'
                 'onUnsnooze:(...x)=>(notifySidebarUserAction(),ga(...x)),'
                 'onUnpin:(...x)=>(notifySidebarUserAction(),Xa(...x)),')
    replace_once(
        'onFileDropThreads:Bi},i)},n=Ca||e?',
        'onFileDropThreads:Bi},inTrialShelf?inTrialShelf+":"+i:i)},'
        't=(thread,n,r,inTrialShelf=false,trialLayout=void 0,trialSuppressSubagentPending=false)=>{'
        'const effSec=typeof inTrialShelf==="string"'
        '?(inTrialShelf.startsWith("custom:")?inTrialShelf:inTrialShelf==="pending"||inTrialShelf.startsWith("pending-child:")?"pending":inTrialShelf==="orchestrators"||inTrialShelf.startsWith("orch-child:")?"orchestrators":inTrialShelf.startsWith("custom-child:")?customSectionId(inTrialShelf.split(":")[1]):normaliseSectionId(n))'
        ':normaliseSectionId(n);'
        'const hideSuffix=shouldHideOrchestratorSuffix(effSec,trialSections.hideOrchestratorSuffix);'
        'const rowCompact=!inTrialShelf&&isSectionCompact(n,trialSections.compactSections);'
        'const effectiveLayout=trialLayout??(rowCompact?orchestratorCardLayout:void 0);'
        'const key=RX(thread),grp=trialOrchestratorGroupsByKey.get(key);'
        'const suppressParentPending=Boolean(trialSuppressSubagentPending||(!inTrialShelf&&isOrchestratorThread(thread)&&shouldSuppressSubagentPending(grp,trialAllPendingKeys)));'
        'let el=trialBaseRow(thread,n,r,inTrialShelf,effectiveLayout,hideSuffix,suppressParentPending);'
        'if(!isOrchestratorThread(thread))return el;'
        'if(hideSuffix)el=applyOrchestratorDisplayTitle(Z,el,thread,true);'
        'if(inTrialShelf)return el;'
        'const parent=orchestratorParentRow(Q.jsx,key,el,{expanded:Boolean(grp?.expanded),childCount:grp?.children.length??0,originalTitle:thread.title,sectionId:effSec,compact:rowCompact,isActive:Boolean(grp?.isActive),hasActiveDescendant:Boolean(grp?.hasActiveDescendant)});'
        'const tree=renderOrchestratorTree(Q.jsx,key,grp,(child,pKey)=>trialBaseRow(child.thread,child.section,undefined,"orch-child:"+pKey,rowCompact?nestedChildCardLayout:void 0,hideSuffix,shouldSuppressSubagentPending(child,trialAllPendingKeys)),{compact:rowCompact,pendingKeys:trialAllPendingKeys});'
        'if(!tree)return parent;'
        'return [parent,tree];'
        '},n=Ca||e?',
    )
    # Every section header can be dragged to reorder the sections. Gn and qn are the
    # pinned and active rows, Vt is the route thread key and tr lists the sidebar threads.
    replace_once('children:[(()=>{let e=Et===null||Ca?void 0:Ur.get(Et.activeKey)',
                 'onPointerEnter:()=>setSidebarHoverFrozen(true),onPointerLeave:()=>setSidebarHoverFrozen(false),'
                 'children:orderSidebarSections(Z,[(()=>{let e=Et===null||Ca?void 0:Ur.get(Et.activeKey)')
    replace_once(':null]})})}):null,Is;', ':null],trialSections.order,trialSections.pinnedGroups,trialSections.customGroups.groups,trialSections.compactSections,trialSections.pinnedThreads)})})}):null,Is;')
    # Render built-in grey line-art icons inside AX shelf headers and forward sticky style + data-t3-* props through AX -> DX -> li.
    replace_once('accessory:l,children:e.label})', 'accessory:l,children:sectionHeaderLabel(Q.jsx,n,e.label)})')
    replace_once(
        'let d;return t[12]!==e.marker||t[13]!==i||t[14]!==a||t[15]!==u?(d=(0,Q.jsx)(DX,{marker:r,"data-testid":i,className:a,children:u}),t[12]=e.marker,t[13]=i,t[14]=a,t[15]=u,t[16]=d):d=t[16],d}',
        'return (0,Q.jsx)(DX,{marker:r,"data-testid":i,className:a,style:e.style,"data-t3-section-compact":e["data-t3-section-compact"],"data-t3-section-pinned":e["data-t3-section-pinned"],"data-t3-sticky-kind":e["data-t3-sticky-kind"],children:sectionDragWrap(Q.jsx,n,u)})}',
    )
    replace_once(
        'let _;return t[23]!==e.children||t[24]!==a||t[25]!==g||t[26]!==d||t[27]!==f?(_=(0,Q.jsx)(`li`,{ref:a,"data-thread-selection-safe":!0,"data-testid":d,className:f,style:g,children:e.children}),t[23]=e.children,t[24]=a,t[25]=g,t[26]=d,t[27]=f,t[28]=_):_=t[28],_',
        'const trialStyle=e.style?{...e.style,...g}:g;return (0,Q.jsx)(`li`,{ref:a,"data-thread-selection-safe":!0,"data-testid":d,className:f,style:trialStyle,"data-t3-section-compact":e["data-t3-section-compact"],"data-t3-section-pinned":e["data-t3-section-pinned"],"data-t3-sticky-kind":e["data-t3-sticky-kind"],children:e.children})',
    )
    # Register the native thread drop handler in an unconditional effect at the component
    # top level so it never mutates module state during render and cleans up on unmount.
    replace_once(
        'let Fs=Zt?',
        '''(0,Z.useEffect)(()=>{
          if(!Zt){setNativeThreadDropHandler(null);setSidebarHoverFrozen(false);return;}
          const trialThreadByKey=new Map([...trialAllThreads,...$t].map(e=>[RX(e),e]));
          setNativeThreadDropHandler((threadKey,targetSec)=>{
            const thread=trialThreadByKey.get(threadKey);
            if(!thread)return;
            const ref=Nd(thread.environmentId,thread.id);
            if(targetSec==="settled"){
              if(thread.settledOverride!=="settled")ia(ref);
            }else if(targetSec==="everything"||targetSec==="orchestrators"||targetSec==="working"){
              if(thread.pinnedAt!=null)Xa(ref);
              if(thread.settledOverride==="settled")ma(ref);
              if(Ph(thread,{now:er}))ga(ref);
            }
          });
          return ()=>{setNativeThreadDropHandler(null);setSidebarHoverFrozen(false);};
        });
        let Fs=Zt?''',
    )
    replace_once('},`draft-sessions`)];for(let e of mo)', '''},`draft-sessions`)];
        const trialHeader=(id,key,label,count,expanded,onToggle)=>(0,Q.jsx)("li",{
          "data-thread-selection-safe":true,className:"relative mx-0.5 h-8 list-none",
          children:sectionDragWrap(Q.jsx,id,(0,Q.jsx)(sz,{"data-sidebar-row":"shelf:"+id,
            expanded,onClick:onToggle,
            accessory:(0,Q.jsx)("span",{className:"font-normal tabular-nums",children:count}),
            children:sectionHeaderLabel(Q.jsx,id,label)}))
        },key);
        const trialPendingExpanded=trialSections.expanded.pending!==false,
          trialThreadByKey=new Map([...trialAllThreads,...$t].map(e=>[RX(e),e]));
        // A sub-thread is not a sidebar row of its own. Its Pending row starts with its top-level thread.
        const trialPendingThread=thread=>{
          let root=thread;
          for(let depth=0;depth<8&&root.lineage?.parentThreadId;depth++){
            const parent=trialThreadByKey.get(lc(Nd(root.lineage?.parentEnvironmentId??root.delegatedFrom?.environmentId??root.environmentId,root.lineage.parentThreadId)));
            if(!parent)break;
            root=parent;
          }
          return root===thread?thread:{...thread,title:root.title+" / "+thread.title};
        };
        if(trialInboxThread&&trialInboxKey){
          a.push(inboxTopRow(Q.jsx,trialInboxThread,{
            key:trialInboxKey,
            row:trialBaseRow(trialInboxThread,"active",undefined,"inbox",orchestratorCardLayout),
          }));
        }
        const trialPendingDisplayGroups=buildPendingDisplayGroups(
          pendingThreadGroups(trialPending),
          trialPlacedPendingKeys,
          trialOrchestratorGroupsByKey,
          {inboxKey:trialInboxKey,getKey:ref=>lc(Nd(ref.environmentId,ref.threadId)),makeRef:t=>Nd(t.environmentId,t.id)},
        );
        const trialPendingGroups=freezeSidebarPendingGroups(
          applySectionSortMode(trialPendingDisplayGroups,"pending",{
            sectionSortModes:trialSections.sectionSortModes,
            pinnedThreads:trialSections.pinnedThreads,
            threadOrder:trialSections.threadOrder,
            pendingKeys:trialPlacedPendingKeys,
            hideOrchestratorSuffix:shouldHideOrchestratorSuffix("pending",trialSections.hideOrchestratorSuffix),
            getKey:g=>lc(Nd(g.ref.environmentId,g.ref.threadId)),
            getThread:g=>trialThreadByKey.get(lc(Nd(g.ref.environmentId,g.ref.threadId))),
          }),
          g=>lc(Nd(g.ref.environmentId,g.ref.threadId)),
        );
        a.push(trialHeader("pending","trial-pending-header",
          r({$_hash:"ad1e0b7a93c4f268",$_tree:"Pending",context:"sidebar section"}),
          trialPendingGroups.length,trialPendingExpanded,()=>toggleSection("pending")));
        const trialPendingCompact=isSectionCompact("pending",trialSections.compactSections);
        const trialPendingLayout=trialPendingCompact?orchestratorCardLayout:void 0;
        for(const group of trialPendingGroups){
          const key=lc(Nd(group.ref.environmentId,group.ref.threadId)),thread=trialThreadByKey.get(key),orchGroup=trialOrchestratorGroupsByKey.get(key);
          if(!trialPendingExpanded&&!shownInView(key,Vt)&&!orchGroup?.hasActiveDescendant)continue;
          if(thread){
            const pendingThread=trialPendingThread(thread);
            if(isOrchestratorThread(pendingThread)||(orchGroup&&orchGroup.children.length>0)){
              const suppressParentPending=shouldSuppressSubagentPending(orchGroup,trialAllPendingKeys);
              a.push(orchestratorParentRow(Q.jsx,key,t(pendingThread,"active",undefined,"pending",trialPendingLayout,suppressParentPending),{
                expanded:Boolean(orchGroup?.expanded),childCount:orchGroup?.children.length??0,originalTitle:pendingThread.title,sectionId:"pending",compact:trialPendingCompact,isActive:Boolean(orchGroup?.isActive),hasActiveDescendant:Boolean(orchGroup?.hasActiveDescendant),
              }));
              const pendingTree=renderOrchestratorTree(Q.jsx,key,orchGroup,(child,pKey)=>t(child.thread,child.section,undefined,"pending-child:"+pKey,trialPendingCompact?nestedChildCardLayout:void 0,shouldSuppressSubagentPending(child,trialAllPendingKeys)),{compact:trialPendingCompact,pendingKeys:trialAllPendingKeys});
              if(pendingTree)a.push(pendingTree);
            }else{
              a.push(t(pendingThread,"active",undefined,"pending",trialPendingLayout));
            }
          }else if(!group.requests.every(r=>r.kind==="widget_attention")){
            a.push(pendingFallbackRow({jsx:Q,group,labelsById:p,navigate:Ii,current:key===Vt}));
          }
        }
        for(const customGroup of trialSections.customGroups.groups){
          const entries=trialCustomGroupThreads.get(customGroup.id)??[];
          const expanded=customGroup.expanded!==false;
          const customSecId=customSectionId(customGroup.id);
          const customCompact=isSectionCompact(customSecId,trialSections.compactSections);
          const customLayout=customCompact?orchestratorCardLayout:void 0;
          a.push(trialHeader(customSecId,customHeaderKey(customGroup.id),
            customGroup.name,entries.length,expanded,()=>toggleCustomGroupExpanded(customGroup.id)));
          const visibleEntries=expanded?entries:entries.filter(({key})=>shownInView(key,Vt)||Boolean(trialOrchestratorGroupsByKey.get(key)?.hasActiveDescendant));
          for(const {key,thread,section} of visibleEntries){
            if(isOrchestratorThread(thread)){
              const orchGroup=trialOrchestratorGroupsByKey.get(key);
              const suppressParentPending=shouldSuppressSubagentPending(orchGroup,trialAllPendingKeys);
              a.push(orchestratorParentRow(Q.jsx,key,t(thread,section,undefined,customSecId,customLayout,suppressParentPending),{
                expanded:Boolean(orchGroup?.expanded),childCount:orchGroup?.children.length??0,originalTitle:thread.title,customGroupId:customGroup.id,compact:customCompact,isActive:Boolean(orchGroup?.isActive),hasActiveDescendant:Boolean(orchGroup?.hasActiveDescendant),
              }));
              const customTree=renderOrchestratorTree(Q.jsx,key,orchGroup,(child,pKey)=>t(child.thread,child.section,undefined,"custom-child:"+customGroup.id+":"+pKey,customCompact?nestedChildCardLayout:void 0,shouldSuppressSubagentPending(child,trialAllPendingKeys)),{compact:customCompact,pendingKeys:trialAllPendingKeys});
              if(customTree)a.push(customTree);
            }else{
              a.push(customGroupThreadRow(Q.jsx,key,t(thread,section,undefined,customSecId,customLayout),customGroup.id,{compact:customCompact,originalTitle:thread.title}));
            }
          }
          if(expanded&&entries.length===0){
            a.push(customGroupEmptyRow(Q.jsx,customGroup.id));
          }
        }
        if(trialCount>0){
          const trialOrchCompact=isSectionCompact("orchestrators",trialSections.compactSections);
          const trialOrchLayout=trialOrchCompact?orchestratorCardLayout:void 0;
          a.push(trialHeader("orchestrators","orchestrator-shelf-header",
            r({$_hash:"d20a07c5586c88aa",$_tree:"Orchestrators",context:"sidebar section"}),
            trialCount,trialExpanded,trialToggle));
          for(const group of trialVisible){
            const suppressParentPending=shouldSuppressSubagentPending(group,trialAllPendingKeys);
            a.push(orchestratorParentRow(Q.jsx,group.key,t(group.thread,group.section,undefined,"orchestrators",trialOrchLayout,suppressParentPending),{
              expanded:group.expanded,childCount:group.children.length,originalTitle:group.thread.title,compact:trialOrchCompact,isActive:Boolean(group.isActive),hasActiveDescendant:Boolean(group.hasActiveDescendant),
            }));
            const orchTree=renderOrchestratorTree(Q.jsx,group.key,group,(child,pKey)=>t(child.thread,child.section,undefined,"orch-child:"+pKey,trialOrchCompact?nestedChildCardLayout:void 0,shouldSuppressSubagentPending(child,trialAllPendingKeys)),{compact:trialOrchCompact,pendingKeys:trialAllPendingKeys});
            if(orchTree)a.push(orchTree);
          }
        }
        a.push(customGroupCreatorRow(Q.jsx,Z,s6.createPortal));
        const trialEverythingExpanded=trialSections.expanded.everything!==false;
        for(let e of pinnedSection(mo,
          null,
          true,
          trialHeader("everything","everything-else-header",
            r({$_hash:"eb4f2c6e1a9d7035",$_tree:"Everything else",context:"sidebar section"}),
            qn.length,trialEverythingExpanded,()=>toggleSection("everything")),
          trialEverythingExpanded,Vt))if(e.kind==="trial-header")a.push(e.element);else ''')
    # The trial's changed modules no longer correspond to upstream source maps.
    source_map = re.compile(r"\n//# sourceMappingURL=[^\n]+$")
    def write_changed(path, text):
        updated, count = source_map.subn("", text)
        if count:
            path.with_name(path.name + ".map").unlink(missing_ok=True)
        path.write_text(updated + "\n")

    write_changed(main_bundle, code)
    translations = {
        "d20a07c5586c88aa": {
            "de": "Orchestratoren", "en": "Orchestrators", "es": "Orquestadores",
            "fr": "Orchestrateurs", "ja": "オーケストレーター", "ko": "오케스트레이터",
            "pl": "Orkiestratorzy", "pt-BR": "Orquestradores", "ru": "Оркестраторы",
            "sv": "Orkestrerare", "zh": "编排器",
        },
        "ad1e0b7a93c4f268": {
            "de": "Ausstehend", "en": "Pending", "es": "Pendiente", "fr": "En attente",
            "ja": "保留中", "ko": "대기 중", "pl": "Oczekujące", "pt-BR": "Pendente",
            "ru": "Ожидают", "sv": "Väntande", "zh": "待处理",
        },
        "eb4f2c6e1a9d7035": {
            "de": "Alles andere", "en": "Everything else", "es": "Todo lo demás",
            "fr": "Tout le reste", "ja": "その他すべて", "ko": "기타 모두",
            "pl": "Wszystko inne", "pt-BR": "Todo o resto", "ru": "Всё остальное",
            "sv": "Allt annat", "zh": "其他全部",
        },
    }
    for locale in translations["d20a07c5586c88aa"]:
        candidates = [
            path for path in dist.glob(f"assets/{locale}-*.js")
            if "fffe0c4762768026" in path.read_text()
        ]
        bundle, = candidates
        text = bundle.read_text()
        for index, (key, labels) in enumerate(translations.items()):
            assert key not in text, (bundle, key)
            message = json.dumps(labels[locale], ensure_ascii=False)
            text += f"\nconst trialSectionLabel{index} = {message};\nexport {{ trialSectionLabel{index} as {key} }};"
        write_changed(bundle, text)


    def sha(file):
        with file.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()

    def encode_manifest():
        manifest = [
            [file.relative_to(dist).as_posix(), file.stat().st_size, sha(file)]
            for file in sorted(dist.rglob("*"))
            if file.is_file()
        ]
        return json.dumps(manifest, separators=(",", ":"), ensure_ascii=True).encode()


    apply_splits(dist, write_changed)


    def patch_bundle(name, replacements, *, prefix="", matcher=None):
        if matcher is not None:
            bundle = find_bundle_by_signature(dist, matcher, name)
        else:
            bundle, = dist.glob(f"assets/{name}-*.js")
        contents = bundle.read_text()
        for replacement in replacements:
            if callable(replacement):
                contents = replacement(contents)
            else:
                old, new = replacement
                assert contents.count(old) == 1, (name, old, contents.count(old))
                contents = contents.replace(old, new, 1)
        write_changed(bundle, (prefix + contents).rstrip())


    def add_module(source, target):
        shutil.copyfile(Path(__file__).with_name(source), dist / "assets" / target)


    for feature in ("pending", "provider-order", "reply-chips", "voice-reconnect", "reload-guard", "transcript-rail"):
        patch = runpy.run_path(str(Path(__file__).with_name(f"patch-{feature}.py")))
        patch[f"patch_{feature.replace('-', '_')}"](patch_bundle, add_module)

    encoded = encode_manifest()
    digest = hashlib.sha256(encoded).hexdigest()
    (output / "assets.json").write_bytes(encoded)
    print(f"Prepared combined T3 frontend: {digest}")


if __name__ == "__main__":
    main()
