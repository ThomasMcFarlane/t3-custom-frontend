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


def add_web_app_manifest(dist, src_dir):
    """Copy PWA icons, emit manifest.webmanifest, and link them in index.html."""
    for name in ("icon-192.png", "icon-512.png"):
        source = src_dir / name
        if not source.is_file():
            raise FileNotFoundError(f"Missing required web app icon: {source}")
        shutil.copyfile(source, dist / name)

    manifest = {
        "name": "T3 Infinity",
        "short_name": "T3",
        "start_url": "/",
        "display": "standalone",
        "background_color": "#0b0d12",
        "theme_color": "#0b0d12",
        "icons": [
            {"src": "/icon-192.png", "sizes": "192x192", "type": "image/png"},
            {"src": "/icon-512.png", "sizes": "512x512", "type": "image/png"},
        ],
    }
    (dist / "manifest.webmanifest").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=True) + "\n"
    )

    index_path = dist / "index.html"
    if not index_path.is_file():
        return
    html = index_path.read_text()
    apple_icon_tag = '<link rel="apple-touch-icon" href="/icon-192.png">'
    apple_icon_re = re.compile(r'<link\b[^>]*\brel=["\']apple-touch-icon["\'][^>]*>', re.IGNORECASE)
    updated_html, replaced_apple = apple_icon_re.subn(apple_icon_tag, html)
    changed = replaced_apple > 0 and updated_html != html
    html = updated_html

    tags = [
        ('rel="manifest"', '<link rel="manifest" href="/manifest.webmanifest">'),
        ('rel="icon" type="image/png" href="/icon-192.png"', '<link rel="icon" type="image/png" href="/icon-192.png">'),
        ('rel="apple-touch-icon"', apple_icon_tag),
    ]
    missing = [tag for marker, tag in tags if marker not in html]
    if missing:
        if "</head>" not in html:
            raise ValueError("index.html is missing </head> anchor for manifest injection")
        injection = "".join(f"  {tag}\n" for tag in missing)
        html = html.replace("</head>", f"{injection}</head>", 1)
        changed = True
    if changed:
        index_path.write_text(html)


def embed_build_version(dist, build_version):
    """Embed the build version meta tag in index.html for reload-guard baseline detection."""
    index_path = dist / "index.html"
    if not index_path.is_file():
        return
    html = index_path.read_text()
    meta_tag = f'<meta name="t3-infinity-build-version" content="{build_version}">'
    meta_re = re.compile(r'<meta\b[^>]*\bname=["\']t3-infinity-build-version["\'][^>]*>', re.IGNORECASE)
    if meta_re.search(html):
        updated_html = meta_re.sub(meta_tag, html)
    elif "</head>" in html:
        updated_html = html.replace("</head>", f"  {meta_tag}\n</head>", 1)
    else:
        raise ValueError("index.html is missing </head> anchor for build version injection")
    if updated_html != html:
        index_path.write_text(updated_html)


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

    is_0117 = 'function Yue(e)' in code
    if is_0117:
        # Yue is the compiled sidebar partition hook. RX is the scoped thread key,
        # Ph is the existing effective-snooze predicate and ur is useLocalStorage.
        # lc(Nd(environmentId, threadId)) is the scoped thread key that RX returns.
        replace_once('function Yue(e)', '''const trialOrchestratorSortDisabled = { draggable: true, droppable: true };
        function trialPendingThreadKeys(requests) {
          return new Set(requests.map(({ ref }) => lc(Nd(ref.environmentId, ref.threadId))));
        }
        function trialOpenQuestionThreadKeys(requests) {
          return new Set(
            requests
              .filter(item => !item?.synthetic && !String(item?.id ?? "").startsWith("shell-pending:") && (item?.kind === "widget_attention" || item?.kind === "question"))
              .map(({ ref }) => lc(Nd(ref.environmentId, ref.threadId))),
          );
        }
        function trialVisibleChildKeys(children) {
          if (!Array.isArray(children) || children.length === 0) return [];
          return children.flatMap(c => [c.key, ...trialVisibleChildKeys(c.visibleChildren)]);
        }
        function trialPartitionSidebar(sections, allThreads, projects, environmentIds, now, pendingKeys, openQuestionKeys, trialSections, routeKey, draftKeys) {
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
            openQuestionKeys,
            customGroups: trialSections.customGroups,
            sectionOrder: trialSections.order,
            pinnedGroups: trialSections.pinnedGroups,
            orchestratorExpanded: trialSections.orchestratorExpanded,
            subagentsExpanded: trialSections.subagentsExpanded,
            pinnedThreads: trialSections.pinnedThreads,
            threadOrder: trialSections.threadOrder,
            sectionSortModes: trialSections.sectionSortModes,
            hideOrchestratorSuffix: trialSections.hideOrchestratorSuffix,
            sectionInputLevels: trialSections.sectionInputLevels,
            routeKey,
            draftKeys,
            getKey: RX,
          });
        }
        function Yue(e)''')
        replace_once('g=m1(s),[_,v]=ur', 'g=m1(s),'
                     'trialPendingRequests=trialUsePendingRequests(),trialAllThreads=trialUseThreadShells(),trialProjects=trialUseProjects(),trialSections=useSidebarSections(Z),'
                     'trialDraftKeyForRef=(0,Z.useCallback)((envId,threadId)=>lc(Nd(envId,threadId)),[]),'
                     'trialDraftKeys=useDraftThreadKeys(Z,Xc,ri,trialDraftKeyForRef),'
                     '_trialSeeded=(0,Z.useEffect)(()=>{autoSeedOrchestratorThreads(trialAllThreads,{getKey:RX,isSnoozed:thread=>Ph(thread,{now:Date.now()})});},[trialAllThreads]),[_,v]=ur')
        replace_once(
            '{pinnedThreads:M,activeThreads:N,workingThreads:P,snoozedThreads:F,settledThreads:I}=j,L;',
            '''{orchestratorGroupsByKey:trialOrchestratorGroupsByKey,customGroupThreads:trialCustomGroupThreads,pinned:M,active:N,working:P,snoozed:F,settled:I,inboxThread:trialInboxThread,inboxKey:trialInboxKey,pendingKeys:trialPlacedPendingKeys,renderedThreadKeys:trialRenderedThreadKeys}=trialPartitionSidebar({
              pinned:j.pinnedThreads,active:j.activeThreads,working:j.workingThreads,snoozed:j.snoozedThreads,settled:j.settledThreads,
            },trialAllThreads,trialProjects,a,j.snoozeNow,trialPendingThreadKeys(trialPendingRequests),trialOpenQuestionThreadKeys(trialPendingRequests),trialSections,e.trialRouteThreadKey??l,trialDraftKeys),
            trialRouteKey=e.trialRouteThreadKey??l,
            trialActiveKey=resolveActiveHighlightKey(e.trialRouteThreadKey,l,{inboxKey:trialInboxKey,pendingKeys:trialPlacedPendingKeys,renderedThreadKeys:trialRenderedThreadKeys}),
            trialExpandOrch=thread=>{const grp=trialOrchestratorGroupsByKey.get(RX(thread));return grp?[thread,...grp.visibleChildren.map(c=>c.thread)]:[thread];},
            trialCustomVisible=trialSections.customGroups.groups.flatMap(g=>{const entries=trialCustomGroupThreads.get(g.id)??[];return getVisibleCustomGroupEntries(entries,g,{routeKey:trialRouteKey,orchestratorGroupsByKey:trialOrchestratorGroupsByKey,pendingKeys:trialPendingThreadKeys(trialPendingRequests),draftKeys:trialDraftKeys}).flatMap(({thread})=>trialExpandOrch(thread));}),
            _trialPruneSelected=(0,Z.useEffect)(()=>{pruneSelectedThreadKeys(trialRenderedThreadKeys);},[trialRenderedThreadKeys]),L;''',
        )
        replace_once(
            '{settledCount:H,hiddenSettledCount:ee,renderedSettledThreads:U,visibleSnoozedThreads:W,visibleWorkingThreads:G}=B,',
            '{settledCount:H,hiddenSettledCount:trialRawHiddenSettled,renderedSettledThreads:trialRawSettled,visibleSnoozedThreads:trialRawSnoozed,visibleWorkingThreads:trialRawWorking}=B,'
            'trialDraftVisOpts={draftKeys:trialDraftKeys,orchestratorGroupsByKey:trialOrchestratorGroupsByKey,getKey:RX},'
            'U=mergeDraftVisibleThreads(trialRawSettled,I,trialDraftVisOpts),'
            'W=mergeDraftVisibleThreads(trialRawSnoozed,F,trialDraftVisOpts),'
            'G=mergeDraftVisibleThreads(trialRawWorking,P,trialDraftVisOpts),'
            'ee=_?Math.max(0,H-U.length):trialRawHiddenSettled,',
        )
        replace_once(
            'a=i.filter(e=>RX(e)!==l),o=n||a.length===0;return{group:e.group,collapsed:t,threads:o?e.threads:[...e.threads.slice(0,r),...Jue(i,l)],hiddenThreads:o?NX:a,canShowLess:n&&a.length>0}}',
            'a=i.filter(e=>{const k=RX(e);return k!==l&&!trialDraftKeys.has(k)&&!trialOrchestratorGroupsByKey.get(k)?.hasDraftDescendant}),o=n||a.length===0;'
            'const trialFolderDrafts=i.filter(e=>{const k=RX(e);return k!==l&&(trialDraftKeys.has(k)||trialOrchestratorGroupsByKey.get(k)?.hasDraftDescendant)});'
            'return{group:e.group,collapsed:t,threads:o?e.threads:[...e.threads.slice(0,r),...Jue(i,l),...trialFolderDrafts],hiddenThreads:o?NX:a,canShowLess:n&&a.length>0}}',
        )
        replace_once('ne=[...M,...te===null?', 'ne=[...(trialInboxThread?[trialInboxThread]:[]),...trialCustomVisible,...M.flatMap(trialExpandOrch),...te===null?')
        replace_once(
            '{...j,workingShelfEnabled:m,threads:s,searchableThreads:o===null?j.searchableThreads:[...M,...N,...P,...F,...I],',
            '''{...j,workingShelfEnabled:m,pinnedThreads:M,activeThreads:N,workingThreads:P,snoozedThreads:F,settledThreads:I,
            trialOrchestratorGroupsByKey,trialInboxThread,trialInboxKey,trialPlacedPendingKeys,trialRenderedThreadKeys,trialActiveKey,
            trialCustomGroupThreads,trialPendingRequests,trialAllThreads,trialSections,trialDraftKeys,
            threads:s,searchableThreads:o===null?j.searchableThreads:[...j.pinnedThreads,...j.activeThreads,...j.workingThreads,...j.snoozedThreads,...j.settledThreads],''',
        )
        replace_once(
            'routeRowThreadKey:nn,',
            'routeRowThreadKey:nn,trialRouteThreadKey:Vt,',
        )
        replace_once(
            'snoozeNow:er,searchableThreads:tr',
            'snoozeNow:er,trialOrchestratorGroupsByKey,trialInboxThread,trialInboxKey,trialPlacedPendingKeys,trialRenderedThreadKeys,trialActiveKey,'
            'trialCustomGroupThreads,trialPendingRequests:trialPending,trialAllThreads,trialSections,trialDraftKeys,searchableThreads:tr',
        )
        assert code.count('Gn.length+qn.length+Jn.length+Yn.length') == 2
        code = code.replace('Gn.length+qn.length+Jn.length+Yn.length', '(trialInboxThread?1:0)+trialCustomGroupThreads.size+Gn.length+qn.length+Jn.length+Yn.length')
        replace_once(
            'ece({sections:Vr,routeKey:nn,threadKeys:Cr,settledThreads:Xn,loadedThreads:$t})',
            'ece({sections:Vr,routeKey:nn,threadKeys:Cr,settledThreads:Xn,loadedThreads:$t,draftKeys:trialDraftKeys,orchestratorGroupsByKey:trialOrchestratorGroupsByKey})',
        )
        replace_once(
            'function ece(e){let t=(0,$.c)(10),{routeKey:n,threadKeys:r}=e,[i,a]=ur(Zse,$se,Qse),o;t[0]===a?o=t[1]:(o=(e,t)=>{let n=CY(e,t);a(e=>e.includes(n)?e.filter(e=>e!==n):[...e,n].slice(-200))},t[0]=a,t[1]=o);let s=o,c;if(t[2]!==e.loadedThreads||t[3]!==e.sections||t[4]!==e.settledThreads||t[5]!==n||t[6]!==i||t[7]!==r||t[8]!==s){let a=Xse(e.sections,new Set(i),n,e.settledThreads,e.loadedThreads);c={outlines:a,groupOutlines:new Map([...a.values()].map(nce)),groupOutlinesByGroup:new Map([...a.values()].map(tce)),toggleGroup:s,orderedThreadKeys:r.filter(e=>e===n||!a.get(e)?.collapsed)},t[2]=e.loadedThreads,t[3]=e.sections,t[4]=e.settledThreads,t[5]=n,t[6]=i,t[7]=r,t[8]=s,t[9]=c}else c=t[9];return c}',
            'function ece(e){let t=(0,$.c)(12),{routeKey:n,threadKeys:r}=e,[i,a]=ur(Zse,$se,Qse),o;t[0]===a?o=t[1]:(o=(e,t)=>{let n=CY(e,t);a(e=>e.includes(n)?e.filter(e=>e!==n):[...e,n].slice(-200))},t[0]=a,t[1]=o);let s=o,c;if(t[2]!==e.loadedThreads||t[3]!==e.sections||t[4]!==e.settledThreads||t[5]!==n||t[6]!==i||t[7]!==r||t[8]!==s||t[10]!==e.draftKeys||t[11]!==e.orchestratorGroupsByKey){let a=Xse(e.sections,new Set(i),n,e.settledThreads,e.loadedThreads);c={outlines:a,groupOutlines:new Map([...a.values()].map(nce)),groupOutlinesByGroup:new Map([...a.values()].map(tce)),toggleGroup:s,orderedThreadKeys:r.filter(t=>t===n||!a.get(t)?.collapsed||Boolean(e.draftKeys?.has?.(t))||Boolean(e.orchestratorGroupsByKey?.get?.(t)?.hasDraftDescendant))},t[2]=e.loadedThreads,t[3]=e.sections,t[4]=e.settledThreads,t[5]=n,t[6]=i,t[7]=r,t[8]=s,t[10]=e.draftKeys,t[11]=e.orchestratorGroupsByKey,t[9]=c}else c=t[9];return c}',
        )
        replace_once(
            '...r.collapsed&&n!==nn?{hidden:!0}:{}',
            '...r.collapsed&&n!==nn&&!trialDraftKeys.has(n)&&!trialOrchestratorGroupsByKey.get(n)?.hasDraftDescendant?{hidden:!0}:{}',
        )
        replace_once(
            'if(mr!==null&&e.section===`active`)continue;e.hidden||a.push(t(wr.get(e.key),e.section))',
            'if(mr!==null&&trialEverythingExpanded&&e.section===`active`)continue;{const trialThread=wr.get(e.key)??qn.find(x=>RX(x)===e.key);e.hidden||!trialThread||a.push(t(trialThread,e.section))}',
        )
        replace_once('bo=yo.join(`\\0`)', 'bo=[yo[0],trialInboxKey??"",[...trialDraftKeys].sort().join(","),trialSections.hoverFlushNonce??0,trialSections.multiSelectMode?1:0,JSON.stringify(trialSections.selectedThreadKeys??[]),[...trialOrchestratorGroupsByKey.values()].flatMap(g=>[g.key+":"+g.children.length+":"+g.expanded+":"+g.subagentsExpanded,...trialVisibleChildKeys(g.visibleChildren)]).join("\\n"),JSON.stringify(trialSections.customGroups),JSON.stringify(trialSections.order),JSON.stringify(trialSections.pinnedGroups),JSON.stringify(trialSections.pinnedThreads),JSON.stringify(trialSections.threadOrder),JSON.stringify(trialSections.sectionSortModes),...yo.slice(1)].join(`\\0`)')
        replace_once('let Do=Eo.join(`:`)', 'let Do=[[...trialDraftKeys].sort().join(","),trialSections.hoverFlushNonce??0,trialSections.multiSelectMode?1:0,JSON.stringify(trialSections.selectedThreadKeys??[]),JSON.stringify(trialSections.expanded),JSON.stringify(trialSections.pinnedGroups),JSON.stringify(trialSections.orchestratorExpanded),JSON.stringify(trialSections.subagentsExpanded),JSON.stringify(trialSections.compactSections),JSON.stringify(trialSections.hideWhenEmpty),JSON.stringify(trialSections.hideOrchestratorSuffix),JSON.stringify(trialSections.sectionInputLevels),JSON.stringify(trialSections.customGroupIcons),JSON.stringify(trialSections.sectionSortModes),...Eo].join(`:`)')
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
        replace_once(
            '(0,Q.jsxs)(`li`,{"data-thread-item":O,"data-sidebar-section":e.section,',
            '(0,Q.jsxs)(`li`,{"data-thread-item":O,"data-sidebar-section":e.section,id:e.trialSearchOptionId,role:e.trialSearchOptionId?`option`:void 0,"aria-selected":e.trialSearchOptionId?Boolean(e.trialSearchHighlighted):void 0,"data-t3-search-highlighted":e.trialSearchHighlighted?`true`:void 0,',
        )
        replace_once(
            'return t[339]!==e.section||t[340]!==Vt||t[341]!==gr||t[342]!==yr||t[343]!==xr||t[344]!==Vr||t[345]!==O?(Ur=(0,Q.jsx)(`li`,{"data-thread-item":O,"data-sidebar-section":hr,...Vt,...gr,className:yr,style:xr,children:Vr}),t[339]=e.section,t[340]=Vt,t[341]=gr,t[342]=yr,t[343]=xr,t[344]=Vr,t[345]=O,t[346]=Ur):Ur=t[346],Ur',
            'return (0,Q.jsx)(`li`,{"data-thread-item":O,"data-sidebar-section":hr,id:e.trialSearchOptionId,role:e.trialSearchOptionId?`option`:void 0,"aria-selected":e.trialSearchOptionId?Boolean(e.trialSearchHighlighted):void 0,"data-t3-search-highlighted":e.trialSearchHighlighted?`true`:void 0,...Vt,...gr,className:yr,style:xr,children:Vr})',
        )
        replace_once('t=(t,n,r)=>{let i=lc(Nd(t.environmentId,t.id)),a=n===`active`', 'trialBaseRow=(t,n,r,inTrialShelf=false,trialLayout=void 0,trialHideSuffix=false,trialSuppressSubagentPending=false,trialForceNeedsInput=false)=>{let i=lc(Nd(t.environmentId,t.id)),a=n===`active`')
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
                     'trialNeedsInput:Boolean(trialForceNeedsInput)||shouldShowNeedsInputIndicator(i,trialAllPendingKeys,{inTrialShelf}),'
                     'trialSearchOptionId:trialSearchActive&&!isNestedChildShelf(inTrialShelf)&&trialSearchNav.keyToIndex.has(i)?GX(trialSearchNav.keyToIndex.get(i)):void 0,'
                     'trialSearchHighlighted:trialSearchActive&&!isNestedChildShelf(inTrialShelf)&&trialSearchNav.keyToIndex.get(i)===yi,')
        replace_once('onThreadClick:ea,onThreadActivate:Ii,onStartRename:Ji,',
                     'onThreadClick:(...x)=>{if(inTrialShelf!=="inbox"&&isMultiSelectMode()){x[0]?.preventDefault?.();toggleThreadSelected(i);return;}if(inTrialShelf==="pending"||inTrialShelf==="inbox"||trialAllPendingKeys.has(i))selectPendingThread(t);if(Yt){const ev=x[0];if(!ev||(!ev.metaKey&&!ev.ctrlKey&&!ev.shiftKey&&!ev.altKey)){Gi(t);return;}TJ.getState().remember(Ke);}return ea(...x);},'
                     'onThreadActivate:(...x)=>{if(inTrialShelf!=="inbox"&&isMultiSelectMode()){toggleThreadSelected(i);return;}if(inTrialShelf==="pending"||inTrialShelf==="inbox"||trialAllPendingKeys.has(i))selectPendingThread(t);if(Yt){Gi(t);return;}return Ii(...x);},'
                     'onStartRename:(ref,_title)=>Ji(ref,t.title),')
        replace_once('onSettle:ia,onActionSweepStart:Ka,onUnsettle:ma,onSnooze:Xo,onUnsnooze:ga,onUnpin:Xa,',
                     'onSettle:(...x)=>{if(hasOpenPendingQuestion(x[0]??t)){q.add(C_({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));return;}notifySidebarUserAction();return ia(...x);},'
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
            'const forceTopLevelNeedsInput=Boolean(isSectionTopLevelInputOnly(effSec,trialSections.sectionInputLevels)&&grp?.hasPendingDescendant&&!shouldSuppressSubagentPending(grp,trialAllPendingKeys));'
            'let el=trialBaseRow(thread,n,r,inTrialShelf,effectiveLayout,hideSuffix,suppressParentPending,forceTopLevelNeedsInput);'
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
        replace_once('style:Et===null?void 0:{"--sidebar-drag-reach":`${Et.reach}px`},children:[(()=>{let e=Et===null||Ca?void 0:Ur.get(Et.activeKey)',
                     'onPointerEnter:()=>setSidebarHoverFrozen(true),onPointerLeave:()=>setSidebarHoverFrozen(false),'
                     '...(()=>{const trialOrdered=orderSidebarSections(Z,[(()=>{let e=Et===null||Ca?void 0:Ur.get(Et.activeKey)')
        replace_once(':null]})})}):null,Is;', ':null],trialSections.order,trialSections.pinnedGroups,trialSections.customGroups.groups,trialSections.compactSections,trialSections.pinnedThreads,trialSections.hideWhenEmpty);return{style:Et===null?trialOrdered.stickyStyle:{...trialOrdered.stickyStyle,"--sidebar-drag-reach":`${Et.reach}px`},children:trialOrdered};})()})})}):null,Is;')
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
        # Left sidebar search overhaul (mo-vjkx3m): compute search classification and
        # visible keyboard-navigation order before `gi` so ArrowUp/ArrowDown/Enter and
        # aria-activedescendant operate strictly on visible rows in displayed order.
        replace_once(
            'gi=Xt?Je:pi.map(Hde)',
            '''trialSearchExtraState=(0,Z.useState)(!1),trialSearchShowExtra=trialSearchExtraState[0],setTrialSearchShowExtra=trialSearchExtraState[1],
            trialSearchCollapsedState=(0,Z.useState)(()=>new Set),trialSearchCollapsed=trialSearchCollapsedState[0],setTrialSearchCollapsed=trialSearchCollapsedState[1],
            _trialSearchReset=(0,Z.useEffect)(()=>{
              if(!Yt){
                setTrialSearchShowExtra(!1);
                setTrialSearchCollapsed(prev=>prev.size===0?prev:new Set);
              }
            },[Yt]),
            trialSearchSecExpanded=id=>!trialSearchCollapsed.has(id),
            trialToggleSearchSec=id=>setTrialSearchCollapsed(prev=>{const next=new Set(prev);next.has(id)?next.delete(id):next.add(id);return next;}),
            trialAllPendingKeys=trialPendingThreadKeys(trialPending),
            trialThreadByKey=new Map([...trialAllThreads,...$t].map(e=>[RX(e),e])),
            trialPendingDisplayGroups=buildPendingDisplayGroups(
              pendingThreadGroups(trialPending),
              trialPlacedPendingKeys,
              trialOrchestratorGroupsByKey,
              {inboxKey:trialInboxKey,getKey:ref=>lc(Nd(ref.environmentId,ref.threadId)),makeRef:t=>Nd(t.environmentId,t.id)},
            ),
            trialPendingGroupsAll=freezeSidebarPendingGroups(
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
            ),
            trialNestedChildKeys=Yt?collectNestedChildKeys(trialOrchestratorGroupsByKey):null,
            trialSearchPool=Yt?filterSearchCandidatePool($t,{scopedProjectKeys:En}):[],
            trialSearchState=Yt?classifySidebarSearchMatches({
              query:Ke,
              matchedThreads:pi,
              allThreads:trialSearchPool,
              settledKeys:Tr,
              contentMatchKeys:new Set(ui.keys),
              nestedChildKeys:trialNestedChildKeys,
              isOrchestrator:isOrchestratorThread,
              isFork:isForkThread,
              isSubagent:isSubagentThread,
              getKey:RX,
              getContentKey:e=>S1({environmentId:e.environmentId,threadId:e.id}),
              getProjectTitle:$r,
              getEnvironmentLabel:ni,
            }):null,
            trialSearchActive=Boolean(Yt&&trialSearchState),
            trialActiveMatchKeys=trialSearchActive?trialSearchState.activeTopLevelKeys:null,
            trialSearchPendingGroups=trialActiveMatchKeys
              ?trialPendingGroupsAll.filter(g=>trialActiveMatchKeys.has(lc(Nd(g.ref.environmentId,g.ref.threadId))))
              :trialPendingGroupsAll,
            trialSearchCustomByGroupId=trialSearchActive?new Map(trialSections.customGroups.groups.map(cg=>[cg.id,(trialCustomGroupThreads.get(cg.id)??[]).filter(entry=>trialActiveMatchKeys.has(entry.key))])):null,
            trialSearchEverythingBase=trialSearchActive?[...Gn,...qn].filter(th=>trialActiveMatchKeys.has(RX(th))):[],
            trialSearchWorking=trialSearchActive?Jn.filter(th=>trialActiveMatchKeys.has(RX(th))):[],
            trialSearchSnoozed=trialSearchActive?Yn.filter(th=>trialActiveMatchKeys.has(RX(th))):[],
            trialSearchFallbackActive=trialSearchActive?(()=>{
              const placed=new Set();
              if(trialInboxThread&&trialInboxKey&&trialActiveMatchKeys.has(trialInboxKey))placed.add(trialInboxKey);
              for(const g of trialSearchPendingGroups)placed.add(lc(Nd(g.ref.environmentId,g.ref.threadId)));
              for(const entries of trialSearchCustomByGroupId.values())for(const entry of entries)placed.add(entry.key);
              for(const th of trialSearchEverythingBase)placed.add(RX(th));
              for(const th of trialSearchWorking)placed.add(RX(th));
              for(const th of trialSearchSnoozed)placed.add(RX(th));
              return trialSearchState.activeTopLevel.filter(item=>!placed.has(item.key)).map(item=>item.thread);
            })():[],
            trialSearchEverything=trialSearchActive?[...trialSearchEverythingBase,...trialSearchFallbackActive]:[],
            trialSearchNav=trialSearchActive?(()=>{
              const secMap=new Map();
              if(trialSearchPendingGroups.length>0){
                secMap.set("pending",trialSearchPendingGroups.map(g=>{const k=lc(Nd(g.ref.environmentId,g.ref.threadId));const th=trialThreadByKey.get(k);return th?{key:k,thread:th}:null;}).filter(Boolean));
              }
              for(const cg of trialSections.customGroups.groups){
                const entries=trialSearchCustomByGroupId.get(cg.id)??[];
                if(entries.length>0)secMap.set(customSectionId(cg.id),entries);
              }
              if(trialSearchEverything.length>0)secMap.set("everything",trialSearchEverything);
              if(trialSearchWorking.length>0)secMap.set("working",trialSearchWorking);
              if(trialSearchSnoozed.length>0)secMap.set("snoozed",trialSearchSnoozed);
              return buildVisibleSearchNavThreads({
                sectionOrder:getEffectiveSectionOrder(trialSections.order,trialSections.pinnedGroups,trialSections.customGroups.groups),
                inboxThread:trialInboxThread&&trialInboxKey&&trialActiveMatchKeys.has(trialInboxKey)?trialInboxThread:null,
                inboxKey:trialInboxKey,
                sectionThreadsById:secMap,
                showExtra:trialSearchShowExtra,
                settled:trialSearchState.settled,
                subthreads:trialSearchState.subthreads,
                archived:trialSearchState.archived,
                isSectionExpanded:trialSearchSecExpanded,
                getKey:RX,
              });
            })():{threads:[],keyToIndex:new Map()},
            gi=Xt?Je:(trialSearchActive?trialSearchNav.threads:pi).map(Hde)''',
        )
        replace_once(
            'let t=pi[yi];t&&Gi(t)',
            'let t=(trialSearchActive?trialSearchNav.threads:pi)[yi];t&&Gi(t)',
        )
        replace_once(
            'let Ns=Yt?',
            '(0,Z.useEffect)(()=>{if(trialSearchActive&&$e&&yi>=0){document.getElementById(GX(yi))?.scrollIntoView({block:`nearest`});}},[trialSearchActive,$e,yi]);let Ns=!1&&Yt?',
        )
        replace_once(
            'cr&&or>0?(0,Q.jsx)',
            '!Yt&&cr&&or>0?(0,Q.jsx)',
        )
        replace_once(
            'ref:Sa,role:`presentation`,',
            'ref:Sa,id:Yt?`sidebar-thread-search-results`:void 0,role:Yt?`listbox`:`presentation`,',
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
                  if(hasOpenPendingQuestion(thread)){
                    q.add(C_({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));
                    return;
                  }
                  if(thread.settledOverride!=="settled")ia(ref);
                }else if(targetSec==="everything"||targetSec==="orchestrators"||targetSec==="working"){
                  if(thread.pinnedAt!=null)Xa(ref);
                  if(thread.settledOverride==="settled")ma(ref);
                  if(Ph(thread,{now:er}))ga(ref);
                }
              });
              return ()=>{setNativeThreadDropHandler(null);setSidebarHoverFrozen(false);};
            });
            let Fs=(Zt||Yt)?''',
        )
        replace_once('},`draft-sessions`)];for(let e of mo)', '''},`draft-sessions`)];
            let trialSearchRenderedActive=0;
            const trialHeader=(id,key,label,count,expanded,onToggle)=>(0,Q.jsx)("li",{
              "data-thread-selection-safe":true,"data-t3-section-count":count,className:"relative mx-0.5 h-8 list-none",
              children:sectionDragWrap(Q.jsx,id,(0,Q.jsx)(sz,{"data-sidebar-row":"shelf:"+id,
                expanded,onClick:onToggle,
                accessory:(0,Q.jsx)("span",{className:"font-normal tabular-nums",children:count}),
                children:sectionHeaderLabel(Q.jsx,id,label)}))
            },key);
            const trialPendingExpanded=trialSearchActive?trialSearchSecExpanded("pending"):trialSections.expanded.pending!==false;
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
            if(trialInboxThread&&trialInboxKey&&(!trialActiveMatchKeys||trialActiveMatchKeys.has(trialInboxKey))){
              if(trialSearchActive)trialSearchRenderedActive+=1;
              a.push(inboxTopRow(Q.jsx,trialInboxThread,{
                key:trialInboxKey,
                hasPending:shouldShowNeedsInputIndicator(trialInboxKey,trialAllPendingKeys,{inTrialShelf:"inbox"}),
                row:trialBaseRow(trialInboxThread,"active",undefined,"inbox",orchestratorCardLayout),
              }));
            }
            const trialPendingGroups=trialSearchPendingGroups;
            if(!trialSearchActive||trialPendingGroups.length>0){
              if(trialSearchActive)trialSearchRenderedActive+=trialPendingGroups.length;
              a.push(trialHeader("pending","trial-pending-header",
                r({$_hash:"ad1e0b7a93c4f268",$_tree:"Pending",context:"sidebar section"}),
                trialPendingGroups.length,trialPendingExpanded,
                trialSearchActive?()=>trialToggleSearchSec("pending"):()=>toggleSection("pending")));
              const trialPendingCompact=isSectionCompact("pending",trialSections.compactSections);
              const trialPendingLayout=trialPendingCompact?orchestratorCardLayout:void 0;
              for(const group of trialPendingGroups){
                const key=lc(Nd(group.ref.environmentId,group.ref.threadId)),thread=trialThreadByKey.get(key),orchGroup=trialOrchestratorGroupsByKey.get(key);
                if(!trialPendingExpanded&&!shownInView(key,Vt)&&!orchGroup?.hasActiveDescendant&&!trialDraftKeys.has(key)&&!orchGroup?.hasDraftDescendant)continue;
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
            }
            for(const customGroup of trialSections.customGroups.groups){
              const entries=trialSearchActive?(trialSearchCustomByGroupId.get(customGroup.id)??[]):(trialCustomGroupThreads.get(customGroup.id)??[]);
              if(trialSearchActive&&entries.length===0)continue;
              const customSecId=customSectionId(customGroup.id);
              const expanded=trialSearchActive?trialSearchSecExpanded(customSecId):customGroup.expanded!==false;
              const customCompact=isSectionCompact(customSecId,trialSections.compactSections);
              const customLayout=customCompact?orchestratorCardLayout:void 0;
              if(trialSearchActive)trialSearchRenderedActive+=entries.length;
              a.push(trialHeader(customSecId,customHeaderKey(customGroup.id),
                customGroup.name,entries.length,expanded,
                trialSearchActive?()=>trialToggleSearchSec(customSecId):()=>toggleCustomGroupExpanded(customGroup.id)));
              const visibleEntries=trialSearchActive
                ?(expanded?entries:[])
                :getVisibleCustomGroupEntries(entries,customGroup,{
                    routeKey:Vt,orchestratorGroupsByKey:trialOrchestratorGroupsByKey,pendingKeys:trialAllPendingKeys,draftKeys:trialDraftKeys,
                  });
              for(const entry of visibleEntries){
                const {key,thread,section}=entry;
                const orchGroup=trialOrchestratorGroupsByKey.get(key);
                const rowIsPending=Boolean(customGroup.keepPendingInGroup&&(entry.isPending||trialAllPendingKeys.has(key)||orchGroup?.isPending||orchGroup?.hasPendingDescendant));
                if(isOrchestratorThread(thread)||(orchGroup&&orchGroup.children.length>0)){
                  const suppressParentPending=shouldSuppressSubagentPending(orchGroup,trialAllPendingKeys);
                  a.push(orchestratorParentRow(Q.jsx,key,t(thread,section,undefined,customSecId,customLayout,suppressParentPending),{
                    expanded:Boolean(orchGroup?.expanded),childCount:orchGroup?.children.length??0,originalTitle:thread.title,customGroupId:customGroup.id,compact:customCompact,isActive:Boolean(orchGroup?.isActive),hasActiveDescendant:Boolean(orchGroup?.hasActiveDescendant),isPending:rowIsPending,
                  }));
                  const customTree=renderOrchestratorTree(Q.jsx,key,orchGroup,(child,pKey)=>t(child.thread,child.section,undefined,"custom-child:"+customGroup.id+":"+pKey,customCompact?nestedChildCardLayout:void 0,shouldSuppressSubagentPending(child,trialAllPendingKeys)),{compact:customCompact,pendingKeys:trialAllPendingKeys});
                  if(customTree)a.push(customTree);
                }else{
                  a.push(customGroupThreadRow(Q.jsx,key,t(thread,section,undefined,customSecId,customLayout),customGroup.id,{compact:customCompact,originalTitle:thread.title,isPending:rowIsPending}));
                }
              }
              if(!trialSearchActive&&expanded&&entries.length===0){
                a.push(customGroupEmptyRow(Q.jsx,customGroup.id));
              }
            }
            if(!trialSearchActive){
              a.push(customGroupCreatorRow(Q.jsx,Z,s6.createPortal));
            }
            if(trialSearchActive){
              if(trialSearchEverything.length>0){
                trialSearchRenderedActive+=trialSearchEverything.length;
                const exp=trialSearchSecExpanded("everything");
                a.push(trialHeader("everything","everything-else-header",
                  r({$_hash:"eb4f2c6e1a9d7035",$_tree:"Everything else",context:"sidebar section"}),
                  trialSearchEverything.length,exp,()=>trialToggleSearchSec("everything")));
                if(exp){for(const th of trialSearchEverything)a.push(t(th,"active"));}
              }
              if(trialSearchWorking.length>0){
                trialSearchRenderedActive+=trialSearchWorking.length;
                const exp=trialSearchSecExpanded("working");
                a.push(trialHeader("working","working-shelf-header",
                  r({$_hash:"abfca5724188e907",$_tree:"Working",context:"sidebar section"}),
                  trialSearchWorking.length,exp,()=>trialToggleSearchSec("working")));
                if(exp){for(const th of trialSearchWorking)a.push(t(th,"working"));}
              }
              if(trialSearchSnoozed.length>0){
                trialSearchRenderedActive+=trialSearchSnoozed.length;
                const exp=trialSearchSecExpanded("snoozed");
                a.push(trialHeader("snoozed","snoozed-shelf-header",
                  r({$_hash:"738ac7479292dfc6",$_tree:"Snoozed",context:"sidebar section"}),
                  trialSearchSnoozed.length,exp,()=>trialToggleSearchSec("snoozed")));
                if(exp){for(const th of trialSearchSnoozed)a.push(t(th,"snoozed"));}
              }
              a.push(...renderSidebarSearchFooter(Q.jsx,Q.jsxs,{
                activeCount:trialSearchRenderedActive,
                settled:trialSearchState.settled,
                subthreads:trialSearchState.subthreads,
                archived:trialSearchState.archived,
                showExtra:trialSearchShowExtra,
                onToggleShowExtra:()=>setTrialSearchShowExtra(v=>!v),
                isPending:On.isPending,
                failed:On.failed,
                isSectionExpanded:trialSearchSecExpanded,
                onToggleSection:trialToggleSearchSec,
                renderHeader:(id,key,label,count,exp,onTog)=>(0,Q.jsx)("li",{
                  "data-t3-search-footer":"true",
                  "data-thread-selection-safe":true,
                  "data-t3-section-count":count,
                  className:"relative mx-0.5 h-8 list-none t3-search-extra-section-header",
                  children:(0,Q.jsx)(sz,{
                    "data-sidebar-row":"shelf:"+id,
                    expanded:exp,
                    onClick:onTog,
                    accessory:(0,Q.jsx)("span",{className:"font-normal tabular-nums",children:count}),
                    children:label,
                  }),
                },key),
                renderSettledRow:th=>t(th,"settled",undefined,"search-settled"),
                renderSubthreadRow:th=>trialBaseRow(trialPendingThread(th),"active",undefined,"search-subthread"),
                renderArchivedRow:th=>trialBaseRow(th,"settled",undefined,"search-archived"),
              }));
            }
            const trialEverythingExpanded=trialSections.expanded.everything!==false;
            for(let e of trialSearchActive?[]:pinnedSection(mo,
              null,
              true,
              trialHeader("everything","everything-else-header",
                r({$_hash:"eb4f2c6e1a9d7035",$_tree:"Everything else",context:"sidebar section"}),
                qn.length,trialEverythingExpanded,()=>toggleSection("everything")),
              trialEverythingExpanded,Vt,{draftKeys:trialDraftKeys,orchestratorGroupsByKey:trialOrchestratorGroupsByKey}))if(e.kind==="trial-header")a.push(e.element);else ''')
    else:
        # 0.1.19 (main-E4sHkb8r.js): Ore is the compiled sidebar partition hook.
        # Inject unshadowed AM (threadRef) and ko (hasDraftContent) from ownerWindow.
        # qc (ownerWindow ib) is the boolean snooze predicate; Lo (_b) is wokeAt.
        replace_once('AM as C,', 'AM as C,AM as trialDraftKeyRef,ko as trialHasDraftContent,')
        replace_once('function Ore(e)', '''const trialOrchestratorSortDisabled = { draggable: true, droppable: true };
    function trialPendingThreadKeys(requests) {
      return new Set(requests.map(({ ref }) => Hn(C(ref.environmentId, ref.threadId))));
    }
    function trialOpenQuestionThreadKeys(requests) {
      return new Set(
        requests
          .filter(item => !item?.synthetic && !String(item?.id ?? "").startsWith("shell-pending:") && (item?.kind === "widget_attention" || item?.kind === "question"))
          .map(({ ref }) => Hn(C(ref.environmentId, ref.threadId))),
      );
    }
    function trialVisibleChildKeys(children) {
      if (!Array.isArray(children) || children.length === 0) return [];
      return children.flatMap(c => [c.key, ...trialVisibleChildKeys(c.visibleChildren)]);
    }
    function trialPartitionSidebar(sections, allThreads, projects, environmentIds, now, pendingKeys, openQuestionKeys, trialSections, routeKey, draftKeys) {
      return partitionSidebarThreads({
        pinned: sections.pinned,
        active: sections.active,
        working: sections.working,
        snoozed: sections.snoozed,
        settled: sections.settled,
        allThreads,
        projects,
        connectedEnvironmentIds: environmentIds,
        isSnoozed: thread => qc(thread, { now }),
        pendingKeys,
        openQuestionKeys,
        customGroups: trialSections.customGroups,
        sectionOrder: trialSections.order,
        pinnedGroups: trialSections.pinnedGroups,
        orchestratorExpanded: trialSections.orchestratorExpanded,
        subagentsExpanded: trialSections.subagentsExpanded,
        pinnedThreads: trialSections.pinnedThreads,
        threadOrder: trialSections.threadOrder,
        sectionSortModes: trialSections.sectionSortModes,
        hideOrchestratorSuffix: trialSections.hideOrchestratorSuffix,
        sectionInputLevels: trialSections.sectionInputLevels,
        routeKey,
        draftKeys,
        getKey: $Z,
      });
    }
    function Ore(e)''')
        replace_once('g=vh(s),[_,v]=W', 'g=vh(s),'
                     'trialPendingRequests=trialUsePendingRequests(),trialAllThreads=trialUseThreadShells(),trialProjects=trialUseProjects(),trialSections=useSidebarSections(Z),'
                     'trialDraftKeyForRef=(0,Z.useCallback)((envId,threadId)=>Hn(trialDraftKeyRef(envId,threadId)),[]),'
                     'trialDraftKeys=useDraftThreadKeys(Z,Ys,trialHasDraftContent,trialDraftKeyForRef),'
                     '_trialSeeded=(0,Z.useEffect)(()=>{autoSeedOrchestratorThreads(trialAllThreads,{getKey:$Z,isSnoozed:thread=>qc(thread,{now:Date.now()})});},[trialAllThreads]),[_,v]=W')
        replace_once(
            '{pinnedThreads:M,activeThreads:N,workingThreads:P,snoozedThreads:F,settledThreads:I}=j,L;',
            '''{orchestratorGroupsByKey:trialOrchestratorGroupsByKey,customGroupThreads:trialCustomGroupThreads,pinned:M,active:N,working:P,snoozed:F,settled:I,inboxThread:trialInboxThread,inboxKey:trialInboxKey,pendingKeys:trialPlacedPendingKeys,renderedThreadKeys:trialRenderedThreadKeys}=trialPartitionSidebar({
              pinned:j.pinnedThreads,active:j.activeThreads,working:j.workingThreads,snoozed:j.snoozedThreads,settled:j.settledThreads,
            },trialAllThreads,trialProjects,a,j.snoozeNow,trialPendingThreadKeys(trialPendingRequests),trialOpenQuestionThreadKeys(trialPendingRequests),trialSections,e.trialRouteThreadKey??l,trialDraftKeys),
            trialRouteKey=e.trialRouteThreadKey??l,
            trialActiveKey=resolveActiveHighlightKey(e.trialRouteThreadKey,l,{inboxKey:trialInboxKey,pendingKeys:trialPlacedPendingKeys,renderedThreadKeys:trialRenderedThreadKeys}),
            trialExpandOrch=thread=>{const grp=trialOrchestratorGroupsByKey.get($Z(thread));return grp?[thread,...grp.visibleChildren.map(c=>c.thread)]:[thread];},
            trialCustomVisible=trialSections.customGroups.groups.flatMap(g=>{const entries=trialCustomGroupThreads.get(g.id)??[];return getVisibleCustomGroupEntries(entries,g,{routeKey:trialRouteKey,orchestratorGroupsByKey:trialOrchestratorGroupsByKey,pendingKeys:trialPendingThreadKeys(trialPendingRequests),draftKeys:trialDraftKeys}).flatMap(({thread})=>trialExpandOrch(thread));}),
            _trialPruneSelected=(0,Z.useEffect)(()=>{pruneSelectedThreadKeys(trialRenderedThreadKeys);},[trialRenderedThreadKeys]),L;''',
        )
        replace_once(
            '{settledCount:H,hiddenSettledCount:U,renderedSettledThreads:ee,visibleSnoozedThreads:te,visibleWorkingThreads:G}=B,',
            '{settledCount:H,hiddenSettledCount:trialRawHiddenSettled,renderedSettledThreads:trialRawSettled,visibleSnoozedThreads:trialRawSnoozed,visibleWorkingThreads:trialRawWorking}=B,'
            'trialDraftVisOpts={draftKeys:trialDraftKeys,orchestratorGroupsByKey:trialOrchestratorGroupsByKey,getKey:$Z},'
            'ee=mergeDraftVisibleThreads(trialRawSettled,I,trialDraftVisOpts),'
            'te=mergeDraftVisibleThreads(trialRawSnoozed,F,trialDraftVisOpts),'
            'G=mergeDraftVisibleThreads(trialRawWorking,P,trialDraftVisOpts),'
            'U=_?Math.max(0,H-ee.length):trialRawHiddenSettled,',
        )
        replace_once(
            'a=i.filter(e=>$Z(e)!==l),o=n||a.length===0;return{group:e.group,collapsed:t,threads:o?e.threads:[...e.threads.slice(0,r),...Dre(i,l)],hiddenThreads:o?JZ:a,canShowLess:n&&a.length>0}}',
            'a=i.filter(e=>{const k=$Z(e);return k!==l&&!trialDraftKeys.has(k)&&!trialOrchestratorGroupsByKey.get(k)?.hasDraftDescendant}),o=n||a.length===0;'
            'const trialFolderDrafts=i.filter(e=>{const k=$Z(e);return k!==l&&(trialDraftKeys.has(k)||trialOrchestratorGroupsByKey.get(k)?.hasDraftDescendant)});'
            'return{group:e.group,collapsed:t,threads:o?e.threads:[...e.threads.slice(0,r),...Dre(i,l),...trialFolderDrafts],hiddenThreads:o?JZ:a,canShowLess:n&&a.length>0}}',
        )
        replace_once('re=[...M,...ne===null?', 're=[...(trialInboxThread?[trialInboxThread]:[]),...trialCustomVisible,...M.flatMap(trialExpandOrch),...ne===null?')
        replace_once(
            '{...j,workingShelfEnabled:m,threads:s,searchableThreads:o===null?j.searchableThreads:[...M,...N,...P,...F,...I],',
            '''{...j,workingShelfEnabled:m,pinnedThreads:M,activeThreads:N,workingThreads:P,snoozedThreads:F,settledThreads:I,
            trialOrchestratorGroupsByKey,trialInboxThread,trialInboxKey,trialPlacedPendingKeys,trialRenderedThreadKeys,trialActiveKey,
            trialCustomGroupThreads,trialPendingRequests,trialAllThreads,trialSections,trialDraftKeys,
            threads:s,searchableThreads:o===null?j.searchableThreads:[...j.pinnedThreads,...j.activeThreads,...j.workingThreads,...j.snoozedThreads,...j.settledThreads],''',
        )
        replace_once(
            'routeRowThreadKey:ln,',
            'routeRowThreadKey:ln,trialRouteThreadKey:Ht,',
        )
        replace_once(
            'snoozeNow:dr,searchableThreads:fr',
            'snoozeNow:dr,trialOrchestratorGroupsByKey,trialInboxThread,trialInboxKey,trialPlacedPendingKeys,trialRenderedThreadKeys,trialActiveKey,'
            'trialCustomGroupThreads,trialPendingRequests:trialPending,trialAllThreads,trialSections,trialDraftKeys,searchableThreads:fr',
        )
        assert code.count('tr.length+rr.length+ir.length+ar.length') == 2
        code = code.replace('tr.length+rr.length+ir.length+ar.length', '(trialInboxThread?1:0)+trialCustomGroupThreads.size+tr.length+rr.length+ir.length+ar.length')
        replace_once(
            '_q({sections:$r,routeKey:ln,threadKeys:Pr,settledThreads:or,loadedThreads:an})',
            '_q({sections:$r,routeKey:ln,threadKeys:Pr,settledThreads:or,loadedThreads:an,draftKeys:trialDraftKeys,orchestratorGroupsByKey:trialOrchestratorGroupsByKey})',
        )
        replace_once(
            'function _q(e){let t=(0,$.c)(10),{routeKey:n,threadKeys:r}=e,[i,a]=W(mq,gq,hq),o;t[0]===a?o=t[1]:(o=yq(a),t[0]=a,t[1]=o);let s=o,c;if(t[2]!==e.loadedThreads||t[3]!==e.sections||t[4]!==e.settledThreads||t[5]!==n||t[6]!==i||t[7]!==r||t[8]!==s){let a=pq(e.sections,new Set(i),n,e.settledThreads,e.loadedThreads);c={outlines:a,groupOutlines:new Map([...a.values()].map(xq)),groupOutlinesByGroup:new Map([...a.values()].map(bq)),toggleGroup:s,orderedThreadKeys:r.filter(vq(n,a))},t[2]=e.loadedThreads,t[3]=e.sections,t[4]=e.settledThreads,t[5]=n,t[6]=i,t[7]=r,t[8]=s,t[9]=c}else c=t[9];return c}',
            'function _q(e){let t=(0,$.c)(12),{routeKey:n,threadKeys:r}=e,[i,a]=W(mq,gq,hq),o;t[0]===a?o=t[1]:(o=yq(a),t[0]=a,t[1]=o);let s=o,c;if(t[2]!==e.loadedThreads||t[3]!==e.sections||t[4]!==e.settledThreads||t[5]!==n||t[6]!==i||t[7]!==r||t[8]!==s||t[10]!==e.draftKeys||t[11]!==e.orchestratorGroupsByKey){let a=pq(e.sections,new Set(i),n,e.settledThreads,e.loadedThreads);c={outlines:a,groupOutlines:new Map([...a.values()].map(xq)),groupOutlinesByGroup:new Map([...a.values()].map(bq)),toggleGroup:s,orderedThreadKeys:r.filter(t=>t===n||!a.get(t)?.collapsed||Boolean(e.draftKeys?.has?.(t))||Boolean(e.orchestratorGroupsByKey?.get?.(t)?.hasDraftDescendant))},t[2]=e.loadedThreads,t[3]=e.sections,t[4]=e.settledThreads,t[5]=n,t[6]=i,t[7]=r,t[8]=s,t[10]=e.draftKeys,t[11]=e.orchestratorGroupsByKey,t[9]=c}else c=t[9];return c}',
        )
        replace_once(
            '...r.collapsed&&n!==ln?{hidden:!0}:{}',
            '...r.collapsed&&n!==ln&&!trialDraftKeys.has(n)&&!trialOrchestratorGroupsByKey.get(n)?.hasDraftDescendant?{hidden:!0}:{}',
        )
        replace_once(
            'if(Dr!==null&&e.section===`active`)continue;e.hidden||a.push(t(Fr.get(e.key),e.section))',
            'if(Dr!==null&&trialEverythingExpanded&&e.section===`active`)continue;{const trialThread=Fr.get(e.key)??rr.find(x=>$Z(x)===e.key);e.hidden||!trialThread||a.push(t(trialThread,e.section))}',
        )
        replace_once('let Fo=Po.join(`\\0`)', 'let Fo=[Po[0],trialInboxKey??"",[...trialDraftKeys].sort().join(","),trialSections.hoverFlushNonce??0,trialSections.multiSelectMode?1:0,JSON.stringify(trialSections.selectedThreadKeys??[]),[...trialOrchestratorGroupsByKey.values()].flatMap(g=>[g.key+":"+g.children.length+":"+g.expanded+":"+g.subagentsExpanded,...trialVisibleChildKeys(g.visibleChildren)]).join("\\n"),JSON.stringify(trialSections.customGroups),JSON.stringify(trialSections.order),JSON.stringify(trialSections.pinnedGroups),JSON.stringify(trialSections.pinnedThreads),JSON.stringify(trialSections.threadOrder),JSON.stringify(trialSections.sectionSortModes),...Po.slice(1)].join(`\\0`)')
        replace_once('let Vo=Bo.join(`:`)', 'let Vo=[[...trialDraftKeys].sort().join(","),trialSections.hoverFlushNonce??0,trialSections.multiSelectMode?1:0,JSON.stringify(trialSections.selectedThreadKeys??[]),JSON.stringify(trialSections.expanded),JSON.stringify(trialSections.pinnedGroups),JSON.stringify(trialSections.orchestratorExpanded),JSON.stringify(trialSections.subagentsExpanded),JSON.stringify(trialSections.compactSections),JSON.stringify(trialSections.hideWhenEmpty),JSON.stringify(trialSections.hideOrchestratorSuffix),JSON.stringify(trialSections.sectionInputLevels),JSON.stringify(trialSections.customGroupIcons),JSON.stringify(trialSections.sectionSortModes),...Bo].join(`:`)')
        replace_once('s=r||!o?qG:JG,c;', 's=r==="all"?trialOrchestratorSortDisabled:r||!o?qG:JG,c;')
        replace_once(
            't[9]!==y||t[10]!==a.thread?(b=y===null?a.thread:a.thread.runtime===null?y:to(y),t[9]=y,t[10]=a.thread,t[11]=b):b=t[11];let x=b,S;',
            't[9]!==y||t[10]!==a.thread?(b=y===null?a.thread:a.thread.runtime===null?y:to(y),t[9]=y,t[10]=a.thread,t[11]=b):b=t[11];'
            'let x=b;'
            'if(a.trialSuppressSubagentPending&&x.pendingSubagentRequest)x={...x,pendingSubagentRequest:null};'
            'if(a.trialNeedsInput&&!x.hasPendingApprovals&&!x.hasPendingUserInput)x={...x,hasPendingUserInput:!0};'
            'if(a.trialHideOrchestratorSuffix&&isOrchestratorThread(x))x={...x,title:formatOrchestratorDisplayTitle(x.title)};let S;',
        )
        replace_once(
            'f=o||!wr(`projectIcon`)?null:(0,Q.jsx)(`span`,{className:Y(`flex shrink-0 items-center transition-opacity`,(!e.isActive||T===`unsettle`)&&AG),children:e.project?(0,Q.jsx)(rp,{project:e.project,fallbackProjects:Ve,className:`size-4`}):null})',
            'f=o||e.trialRowIcon===null||!wr(`projectIcon`)?null:(0,Q.jsx)(`span`,{className:Y(`flex shrink-0 items-center transition-opacity`,(!e.isActive||T===`unsettle`)&&AG),children:e.trialRowIcon!==void 0?e.trialRowIcon:e.project?(0,Q.jsx)(rp,{project:e.project,fallbackProjects:Ve,className:`size-4`}):null})',
        )
        replace_once(
            '(o||De)&&Te',
            '(o||De||(e.trialRowIcon===null&&Te&&(Te.icon===`approval`||Te.icon===`input`||Te.icon===`action`)))&&Te',
        )
        replace_once(
            '(0,Q.jsxs)(`li`,{"data-thread-item":O,"data-sidebar-section":e.section,',
            '(0,Q.jsxs)(`li`,{"data-thread-item":O,"data-sidebar-section":e.section,id:e.trialSearchOptionId,role:e.trialSearchOptionId?`option`:void 0,"aria-selected":e.trialSearchOptionId?Boolean(e.trialSearchHighlighted):void 0,"data-t3-search-highlighted":e.trialSearchHighlighted?`true`:void 0,',
        )
        replace_once(
            'return t[356]!==e.section||t[357]!==Ut||t[358]!==Er||t[359]!==kr||t[360]!==jr||t[361]!==Qr||t[362]!==O?($r=(0,Q.jsx)(`li`,{"data-thread-item":O,"data-sidebar-section":Tr,...Ut,...Er,className:kr,style:jr,children:Qr}),t[356]=e.section,t[357]=Ut,t[358]=Er,t[359]=kr,t[360]=jr,t[361]=Qr,t[362]=O,t[363]=$r):$r=t[363],$r',
            'return (0,Q.jsx)(`li`,{"data-thread-item":O,"data-sidebar-section":Tr,id:e.trialSearchOptionId,role:e.trialSearchOptionId?`option`:void 0,"aria-selected":e.trialSearchOptionId?Boolean(e.trialSearchHighlighted):void 0,"data-t3-search-highlighted":e.trialSearchHighlighted?`true`:void 0,...Ut,...Er,className:kr,style:jr,children:Qr})',
        )
        replace_once('t=(t,n,r)=>{let i=Hn(C(t.environmentId,t.id)),a=n===`active`', 'trialBaseRow=(t,n,r,inTrialShelf=false,trialLayout=void 0,trialHideSuffix=false,trialSuppressSubagentPending=false,trialForceNeedsInput=false)=>{let i=Hn(C(t.environmentId,t.id)),a=n===`active`')
        replace_once('isActive:ln===i,revealRef:ln===i?Sn:void 0,isRouteThread:Ht===i,', 'isActive:trialActiveKey===i,revealRef:trialActiveKey===i?Sn:void 0,isRouteThread:Ht===i,')
        replace_once('let l=Vi.current.get(s)??fr.find(e=>$Z(e)===s);if(!l)return;',
                     'let l=Vi.current.get(s)??fr.find(e=>$Z(e)===s)??an.find(e=>$Z(e)===s)??trialAllThreads.find(e=>$Z(e)===s);if(!l)return;')
        replace_once('sortableId:i,contextDrag:za,', 'sortableId:inTrialShelf?inTrialShelf+":"+i:i,contextDrag:za,')
        replace_once('sortableDisabled:mt===i||!nr.has(i)||We!==null,', 'sortableDisabled:"all",')
        replace_once('groupTint:ye?Vg(o?.group.icon):void 0,layout:Mn,section:n,', 'groupTint:ye?Vg(o?.group.icon):void 0,layout:trialLayout??Mn,section:n,')
        replace_once('navigationParent:o?.id??r??', 'navigationParent:(inTrialShelf?"shelf:"+inTrialShelf:undefined)??o?.id??r??')
        replace_once('pinningSupported:u.has(t.environmentId),multiplePullRequestsSupported:u.has(t.environmentId),isPinned:t.pinnedAt!=null,',
                     'pinningSupported:!1,multiplePullRequestsSupported:u.has(t.environmentId),isPinned:!1,'
                     'trialRowIcon:inTrialShelf==="inbox"?inboxTrayIcon(Q.jsx):isNestedChildShelf(inTrialShelf)?null:void 0,trialHideOrchestratorSuffix:trialHideSuffix,'
                     'trialSuppressSubagentPending:Boolean(trialSuppressSubagentPending),'
                     'trialNeedsInput:Boolean(trialForceNeedsInput)||shouldShowNeedsInputIndicator(i,trialAllPendingKeys,{inTrialShelf}),'
                     'trialSearchOptionId:trialSearchActive&&!isNestedChildShelf(inTrialShelf)&&trialSearchNav.keyToIndex.has(i)?nZ(trialSearchNav.keyToIndex.get(i)):void 0,'
                     'trialSearchHighlighted:trialSearchActive&&!isNestedChildShelf(inTrialShelf)&&trialSearchNav.keyToIndex.get(i)===Ni(),')
        replace_once('onThreadClick:ya,onThreadActivate:ta,onStartRename:pa,',
                     'onThreadClick:(...x)=>{if(inTrialShelf!=="inbox"&&isMultiSelectMode()){x[0]?.preventDefault?.();toggleThreadSelected(i);return;}if(inTrialShelf==="pending"||inTrialShelf==="inbox"||trialAllPendingKeys.has(i))selectPendingThread(t);if($t){const ev=x[0];if(!ev||(!ev.metaKey&&!ev.ctrlKey&&!ev.shiftKey&&!ev.altKey)){ua(t);return;}FU.getState().remember(Ze);}return ya(...x);},'
                     'onThreadActivate:(...x)=>{if(inTrialShelf!=="inbox"&&isMultiSelectMode()){toggleThreadSelected(i);return;}if(inTrialShelf==="pending"||inTrialShelf==="inbox"||trialAllPendingKeys.has(i))selectPendingThread(t);if($t){ua(t);return;}return ta(...x);},'
                     'onStartRename:(ref,_title)=>pa(ref,t.title),')
        replace_once('onSettle:Sa,onActionSweepStart:so,onUnsettle:Aa,onSnooze:cs,onUnsnooze:Ma,onUnpin:fo,',
                     'onSettle:(...x)=>{if(hasOpenPendingQuestion(x[0]??t)){J.add(g1({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));return;}notifySidebarUserAction();return Sa(...x);},'
                     'onActionSweepStart:so,'
                     'onUnsettle:(...x)=>(notifySidebarUserAction(),Aa(...x)),'
                     'onSnooze:(...x)=>(notifySidebarUserAction(),cs(...x)),'
                     'onUnsnooze:(...x)=>(notifySidebarUserAction(),Ma(...x)),'
                     'onUnpin:(...x)=>(notifySidebarUserAction(),fo(...x)),')
        replace_once(
            'onFileDropThreads:aa},i)},n=za||e?',
            'onFileDropThreads:aa},inTrialShelf?inTrialShelf+":"+i:i)},'
            't=(thread,n,r,inTrialShelf=false,trialLayout=void 0,trialSuppressSubagentPending=false)=>{'
            'const effSec=typeof inTrialShelf==="string"'
            '?(inTrialShelf.startsWith("custom:")?inTrialShelf:inTrialShelf==="pending"||inTrialShelf.startsWith("pending-child:")?"pending":inTrialShelf==="orchestrators"||inTrialShelf.startsWith("orch-child:")?"orchestrators":inTrialShelf.startsWith("custom-child:")?customSectionId(inTrialShelf.split(":")[1]):normaliseSectionId(n))'
            ':normaliseSectionId(n);'
            'const hideSuffix=shouldHideOrchestratorSuffix(effSec,trialSections.hideOrchestratorSuffix);'
            'const rowCompact=!inTrialShelf&&isSectionCompact(n,trialSections.compactSections);'
            'const effectiveLayout=trialLayout??(rowCompact?orchestratorCardLayout:void 0);'
            'const key=$Z(thread),grp=trialOrchestratorGroupsByKey.get(key);'
            'const suppressParentPending=Boolean(trialSuppressSubagentPending||(!inTrialShelf&&isOrchestratorThread(thread)&&shouldSuppressSubagentPending(grp,trialAllPendingKeys)));'
            'const forceTopLevelNeedsInput=Boolean(isSectionTopLevelInputOnly(effSec,trialSections.sectionInputLevels)&&grp?.hasPendingDescendant&&!shouldSuppressSubagentPending(grp,trialAllPendingKeys));'
            'let el=trialBaseRow(thread,n,r,inTrialShelf,effectiveLayout,hideSuffix,suppressParentPending,forceTopLevelNeedsInput);'
            'if(!isOrchestratorThread(thread))return el;'
            'if(hideSuffix)el=applyOrchestratorDisplayTitle(Z,el,thread,true);'
            'if(inTrialShelf)return el;'
            'const parent=orchestratorParentRow(Q.jsx,key,el,{expanded:Boolean(grp?.expanded),childCount:grp?.children.length??0,originalTitle:thread.title,sectionId:effSec,compact:rowCompact,isActive:Boolean(grp?.isActive),hasActiveDescendant:Boolean(grp?.hasActiveDescendant)});'
            'const tree=renderOrchestratorTree(Q.jsx,key,grp,(child,pKey)=>trialBaseRow(child.thread,child.section,undefined,"orch-child:"+pKey,rowCompact?nestedChildCardLayout:void 0,hideSuffix,shouldSuppressSubagentPending(child,trialAllPendingKeys)),{compact:rowCompact,pendingKeys:trialAllPendingKeys});'
            'if(!tree)return parent;'
            'return [parent,tree];'
            '},n=za||e?',
        )
        replace_once('style:Ot===null?void 0:{"--sidebar-drag-reach":`${Ot.reach}px`},children:[(()=>{let e=Ot===null||za?void 0:ri.get(Ot.activeKey)',
                     'onPointerEnter:()=>setSidebarHoverFrozen(true),onPointerLeave:()=>setSidebarHoverFrozen(false),'
                     '...(()=>{const trialOrdered=orderSidebarSections(Z,[(()=>{let e=Ot===null||za?void 0:ri.get(Ot.activeKey)')
        replace_once(':null]})})}):null,Vs;',
                     ':null],trialSections.order,trialSections.pinnedGroups,trialSections.customGroups.groups,trialSections.compactSections,trialSections.pinnedThreads,trialSections.hideWhenEmpty);return{style:Ot===null?trialOrdered.stickyStyle:{...trialOrdered.stickyStyle,"--sidebar-drag-reach":`${Ot.reach}px`},children:trialOrdered};})()})})}):null,Vs;')
        replace_once('accessory:d,children:e.label})', 'accessory:d,children:sectionHeaderLabel(Q.jsx,n,e.label)})')
        replace_once(
            'let p;return t[12]!==e.marker||t[13]!==i||t[14]!==a||t[15]!==f?(p=(0,Q.jsx)(UZ,{marker:r,"data-testid":i,className:a,children:f}),t[12]=e.marker,t[13]=i,t[14]=a,t[15]=f,t[16]=p):p=t[16],p}',
            'return (0,Q.jsx)(UZ,{marker:r,"data-testid":i,className:a,style:e.style,"data-t3-section-compact":e["data-t3-section-compact"],"data-t3-section-pinned":e["data-t3-section-pinned"],"data-t3-sticky-kind":e["data-t3-sticky-kind"],children:sectionDragWrap(Q.jsx,n,f)})}',
        )
        replace_once(
            'let _;return t[23]!==e.children||t[24]!==a||t[25]!==g||t[26]!==d||t[27]!==f?(_=(0,Q.jsx)(`li`,{ref:a,"data-thread-selection-safe":!0,"data-testid":d,className:f,style:g,children:e.children}),t[23]=e.children,t[24]=a,t[25]=g,t[26]=d,t[27]=f,t[28]=_):_=t[28],_',
            'const trialStyle=e.style?{...e.style,...g}:g;return (0,Q.jsx)(`li`,{ref:a,"data-thread-selection-safe":!0,"data-testid":d,className:f,style:trialStyle,"data-t3-section-compact":e["data-t3-section-compact"],"data-t3-section-pinned":e["data-t3-section-pinned"],"data-t3-sticky-kind":e["data-t3-sticky-kind"],children:e.children})',
        )
        replace_once(
            'ki=en?$e:Ei.map(Gae)',
            '''trialSearchExtraState=(0,Z.useState)(!1),trialSearchShowExtra=trialSearchExtraState[0],setTrialSearchShowExtra=trialSearchExtraState[1],
            trialSearchCollapsedState=(0,Z.useState)(()=>new Set),trialSearchCollapsed=trialSearchCollapsedState[0],setTrialSearchCollapsed=trialSearchCollapsedState[1],
            _trialSearchReset=(0,Z.useEffect)(()=>{
              if(!$t){
                setTrialSearchShowExtra(!1);
                setTrialSearchCollapsed(prev=>prev.size===0?prev:new Set);
              }
            },[$t]),
            trialSearchSecExpanded=id=>!trialSearchCollapsed.has(id),
            trialToggleSearchSec=id=>setTrialSearchCollapsed(prev=>{const next=new Set(prev);next.has(id)?next.delete(id):next.add(id);return next;}),
            trialAllPendingKeys=trialPendingThreadKeys(trialPending),
            trialThreadByKey=new Map([...trialAllThreads,...an].map(e=>[$Z(e),e])),
            trialPendingDisplayGroups=buildPendingDisplayGroups(
              pendingThreadGroups(trialPending),
              trialPlacedPendingKeys,
              trialOrchestratorGroupsByKey,
              {inboxKey:trialInboxKey,getKey:ref=>Hn(C(ref.environmentId,ref.threadId)),makeRef:t=>C(t.environmentId,t.id)},
            ),
            trialPendingGroupsAll=freezeSidebarPendingGroups(
              applySectionSortMode(trialPendingDisplayGroups,"pending",{
                sectionSortModes:trialSections.sectionSortModes,
                pinnedThreads:trialSections.pinnedThreads,
                threadOrder:trialSections.threadOrder,
                pendingKeys:trialPlacedPendingKeys,
                hideOrchestratorSuffix:shouldHideOrchestratorSuffix("pending",trialSections.hideOrchestratorSuffix),
                getKey:g=>Hn(C(g.ref.environmentId,g.ref.threadId)),
                getThread:g=>trialThreadByKey.get(Hn(C(g.ref.environmentId,g.ref.threadId))),
              }),
              g=>Hn(C(g.ref.environmentId,g.ref.threadId)),
            ),
            trialNestedChildKeys=$t?collectNestedChildKeys(trialOrchestratorGroupsByKey):null,
            trialSearchPool=$t?filterSearchCandidatePool(an,{scopedProjectKeys:Qe}):[],
            trialSearchState=$t?classifySidebarSearchMatches({
              query:Ze,
              matchedThreads:Ei,
              allThreads:trialSearchPool,
              settledKeys:Ir,
              contentMatchKeys:new Set(Oi.keys()),
              nestedChildKeys:trialNestedChildKeys,
              isOrchestrator:isOrchestratorThread,
              isFork:isForkThread,
              isSubagent:isSubagentThread,
              getKey:$Z,
              getContentKey:e=>Yg({environmentId:e.environmentId,threadId:e.id}),
              getProjectTitle:pi,
              getEnvironmentLabel:hi,
            }):null,
            trialSearchActive=Boolean($t&&trialSearchState),
            trialActiveMatchKeys=trialSearchActive?trialSearchState.activeTopLevelKeys:null,
            trialSearchPendingGroups=trialActiveMatchKeys
              ?trialPendingGroupsAll.filter(g=>trialActiveMatchKeys.has(Hn(C(g.ref.environmentId,g.ref.threadId))))
              :trialPendingGroupsAll,
            trialSearchCustomByGroupId=trialSearchActive?new Map(trialSections.customGroups.groups.map(cg=>[cg.id,(trialCustomGroupThreads.get(cg.id)??[]).filter(entry=>trialActiveMatchKeys.has(entry.key))])):null,
            trialSearchEverythingBase=trialSearchActive?[...nr,...rr].filter(th=>trialActiveMatchKeys.has($Z(th))):[],
            trialSearchWorking=trialSearchActive?ir.filter(th=>trialActiveMatchKeys.has($Z(th))):[],
            trialSearchSnoozed=trialSearchActive?ar.filter(th=>trialActiveMatchKeys.has($Z(th))):[],
            trialSearchFallbackActive=trialSearchActive?(()=>{
              const placed=new Set();
              if(trialInboxThread&&trialInboxKey&&trialActiveMatchKeys.has(trialInboxKey))placed.add(trialInboxKey);
              for(const g of trialSearchPendingGroups)placed.add(Hn(C(g.ref.environmentId,g.ref.threadId)));
              for(const entries of trialSearchCustomByGroupId.values())for(const entry of entries)placed.add(entry.key);
              for(const th of trialSearchEverythingBase)placed.add($Z(th));
              for(const th of trialSearchWorking)placed.add($Z(th));
              for(const th of trialSearchSnoozed)placed.add($Z(th));
              return trialSearchState.activeTopLevel.filter(item=>!placed.has(item.key)).map(item=>item.thread);
            })():[],
            trialSearchEverything=trialSearchActive?[...trialSearchEverythingBase,...trialSearchFallbackActive]:[],
            trialSearchNav=trialSearchActive?(()=>{
              const secMap=new Map();
              if(trialSearchPendingGroups.length>0){
                secMap.set("pending",trialSearchPendingGroups.map(g=>{const k=Hn(C(g.ref.environmentId,g.ref.threadId));const th=trialThreadByKey.get(k);return th?{key:k,thread:th}:null;}).filter(Boolean));
              }
              for(const cg of trialSections.customGroups.groups){
                const entries=trialSearchCustomByGroupId.get(cg.id)??[];
                if(entries.length>0)secMap.set(customSectionId(cg.id),entries);
              }
              if(trialSearchEverything.length>0)secMap.set("everything",trialSearchEverything);
              if(trialSearchWorking.length>0)secMap.set("working",trialSearchWorking);
              if(trialSearchSnoozed.length>0)secMap.set("snoozed",trialSearchSnoozed);
              return buildVisibleSearchNavThreads({
                sectionOrder:getEffectiveSectionOrder(trialSections.order,trialSections.pinnedGroups,trialSections.customGroups.groups),
                inboxThread:trialInboxThread&&trialInboxKey&&trialActiveMatchKeys.has(trialInboxKey)?trialInboxThread:null,
                inboxKey:trialInboxKey,
                sectionThreadsById:secMap,
                showExtra:trialSearchShowExtra,
                settled:trialSearchState.settled,
                subthreads:trialSearchState.subthreads,
                archived:trialSearchState.archived,
                isSectionExpanded:trialSearchSecExpanded,
                getKey:$Z,
              });
            })():{threads:[],keyToIndex:new Map()},
            ki=en?$e:(trialSearchActive?trialSearchNav.threads:Ei).map(Gae)''',
        )
        replace_once(
            'let t=Ei[n];t&&ua(t)',
            'let t=(trialSearchActive?trialSearchNav.threads:Ei)[n];t&&ua(t)',
        )
        replace_once(
            'TO,{className:`flex-1`,role:`presentation`,',
            'TO,{className:`flex-1`,id:$t?`sidebar-thread-search-results`:void 0,role:$t?`listbox`:`presentation`,',
        )
        replace_once(
            'let Rs=$t?Ei.length>0?',
            '''(0,Z.useEffect)(()=>{
              if(!tn){setNativeThreadDropHandler(null);setSidebarHoverFrozen(false);return;}
              const dropThreadByKey=new Map([...trialAllThreads,...an].map(e=>[$Z(e),e]));
              setNativeThreadDropHandler((threadKey,targetSec)=>{
                const thread=dropThreadByKey.get(threadKey);
                if(!thread)return;
                const ref=C(thread.environmentId,thread.id);
                if(targetSec==="settled"){
                  if(hasOpenPendingQuestion(thread)){
                    J.add(g1({type:`error`,title:`Cannot settle thread with open question`,description:`Answer or close the open question before settling this thread.`}));
                    return;
                  }
                  if(thread.settledOverride!=="settled")xa(ref);
                }else if(targetSec==="everything"||targetSec==="orchestrators"||targetSec==="working"){
                  if(thread.pinnedAt!=null)fo(ref);
                  if(thread.settledOverride==="settled")Aa(ref);
                  if(qc(thread,{now:dr}))Ma(ref);
                }
              });
              return ()=>{setNativeThreadDropHandler(null);setSidebarHoverFrozen(false);};
            });
            let Rs=!1&&$t?Ei.length>0?''',
        )
        replace_once(
            'let Bs=tn?',
            'let Bs=(tn||$t)?',
        )
        replace_once(
            'br&&vr>0?(0,Q.jsx)',
            '!en&&br&&vr>0?(0,Q.jsx)',
        )
        replace_once('},`draft-sessions`)];for(let e of Oo)', '''},`draft-sessions`)];
        let trialSearchRenderedActive=0;
        const trialHeader=(id,key,label,count,expanded,onToggle)=>(0,Q.jsx)("li",{
          "data-thread-selection-safe":true,"data-t3-section-count":count,className:"relative mx-0.5 h-8 list-none",
          children:sectionDragWrap(Q.jsx,id,(0,Q.jsx)(eF,{"data-sidebar-row":"shelf:"+id,
            expanded,onClick:onToggle,
            accessory:(0,Q.jsx)("span",{className:"font-normal tabular-nums",children:count}),
            children:sectionHeaderLabel(Q.jsx,id,label)}))
        },key);
        const trialPendingExpanded=trialSearchActive?trialSearchSecExpanded("pending"):trialSections.expanded.pending!==false;
        const trialPendingThread=thread=>{
          let root=thread;
          for(let depth=0;depth<8&&root.lineage?.parentThreadId;depth++){
            const parent=trialThreadByKey.get(Hn(C(root.lineage?.parentEnvironmentId??root.delegatedFrom?.environmentId??root.environmentId,root.lineage.parentThreadId)));
            if(!parent)break;
            root=parent;
          }
          return root===thread?thread:{...thread,title:root.title+" / "+thread.title};
        };
        if(trialInboxThread&&trialInboxKey&&(!trialActiveMatchKeys||trialActiveMatchKeys.has(trialInboxKey))){
          if(trialSearchActive)trialSearchRenderedActive+=1;
          a.push(inboxTopRow(Q.jsx,trialInboxThread,{
            key:trialInboxKey,
            hasPending:shouldShowNeedsInputIndicator(trialInboxKey,trialAllPendingKeys,{inTrialShelf:"inbox"}),
            row:trialBaseRow(trialInboxThread,"active",undefined,"inbox",orchestratorCardLayout),
          }));
        }
        const trialPendingGroups=trialSearchPendingGroups;
        if(!trialSearchActive||trialPendingGroups.length>0){
          if(trialSearchActive)trialSearchRenderedActive+=trialPendingGroups.length;
          a.push(trialHeader("pending","trial-pending-header",
            r({$_hash:"ad1e0b7a93c4f268",$_tree:"Pending",context:"sidebar section"}),
            trialPendingGroups.length,trialPendingExpanded,
            trialSearchActive?()=>trialToggleSearchSec("pending"):()=>toggleSection("pending")));
          const trialPendingCompact=isSectionCompact("pending",trialSections.compactSections);
          const trialPendingLayout=trialPendingCompact?orchestratorCardLayout:void 0;
          for(const group of trialPendingGroups){
            const key=Hn(C(group.ref.environmentId,group.ref.threadId)),thread=trialThreadByKey.get(key),orchGroup=trialOrchestratorGroupsByKey.get(key);
            if(!trialPendingExpanded&&!shownInView(key,Ht)&&!orchGroup?.hasActiveDescendant&&!trialDraftKeys.has(key)&&!orchGroup?.hasDraftDescendant)continue;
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
              a.push(pendingFallbackRow({jsx:Q,group,labelsById:f,navigate:ta,current:key===Ht}));
            }
          }
        }
        for(const customGroup of trialSections.customGroups.groups){
          const entries=trialSearchActive?(trialSearchCustomByGroupId.get(customGroup.id)??[]):(trialCustomGroupThreads.get(customGroup.id)??[]);
          if(trialSearchActive&&entries.length===0)continue;
          const customSecId=customSectionId(customGroup.id);
          const expanded=trialSearchActive?trialSearchSecExpanded(customSecId):customGroup.expanded!==false;
          const customCompact=isSectionCompact(customSecId,trialSections.compactSections);
          const customLayout=customCompact?orchestratorCardLayout:void 0;
          if(trialSearchActive)trialSearchRenderedActive+=entries.length;
          a.push(trialHeader(customSecId,customHeaderKey(customGroup.id),
            customGroup.name,entries.length,expanded,
            trialSearchActive?()=>trialToggleSearchSec(customSecId):()=>toggleCustomGroupExpanded(customGroup.id)));
          const visibleEntries=trialSearchActive
            ?(expanded?entries:[])
            :getVisibleCustomGroupEntries(entries,customGroup,{
                routeKey:Ht,orchestratorGroupsByKey:trialOrchestratorGroupsByKey,pendingKeys:trialAllPendingKeys,draftKeys:trialDraftKeys,
              });
          for(const entry of visibleEntries){
            const {key,thread,section}=entry;
            const orchGroup=trialOrchestratorGroupsByKey.get(key);
            const rowIsPending=Boolean(customGroup.keepPendingInGroup&&(entry.isPending||trialAllPendingKeys.has(key)||orchGroup?.isPending||orchGroup?.hasPendingDescendant));
            if(isOrchestratorThread(thread)||(orchGroup&&orchGroup.children.length>0)){
              const suppressParentPending=shouldSuppressSubagentPending(orchGroup,trialAllPendingKeys);
              a.push(orchestratorParentRow(Q.jsx,key,t(thread,section,undefined,customSecId,customLayout,suppressParentPending),{
                expanded:Boolean(orchGroup?.expanded),childCount:orchGroup?.children.length??0,originalTitle:thread.title,customGroupId:customGroup.id,compact:customCompact,isActive:Boolean(orchGroup?.isActive),hasActiveDescendant:Boolean(orchGroup?.hasActiveDescendant),isPending:rowIsPending,
              }));
              const customTree=renderOrchestratorTree(Q.jsx,key,orchGroup,(child,pKey)=>t(child.thread,child.section,undefined,"custom-child:"+customGroup.id+":"+pKey,customCompact?nestedChildCardLayout:void 0,shouldSuppressSubagentPending(child,trialAllPendingKeys)),{compact:customCompact,pendingKeys:trialAllPendingKeys});
              if(customTree)a.push(customTree);
            }else{
              a.push(customGroupThreadRow(Q.jsx,key,t(thread,section,undefined,customSecId,customLayout),customGroup.id,{compact:customCompact,originalTitle:thread.title,isPending:rowIsPending}));
            }
          }
          if(!trialSearchActive&&expanded&&entries.length===0){
            a.push(customGroupEmptyRow(Q.jsx,customGroup.id));
          }
        }
        if(!trialSearchActive){
          a.push(customGroupCreatorRow(Q.jsx,Z,S3.createPortal));
        }
        if(trialSearchActive){
          if(trialSearchEverything.length>0){
            trialSearchRenderedActive+=trialSearchEverything.length;
            const exp=trialSearchSecExpanded("everything");
            a.push(trialHeader("everything","everything-else-header",
              r({$_hash:"eb4f2c6e1a9d7035",$_tree:"Everything else",context:"sidebar section"}),
              trialSearchEverything.length,exp,()=>trialToggleSearchSec("everything")));
            if(exp){for(const th of trialSearchEverything)a.push(t(th,"active"));}
          }
          if(trialSearchWorking.length>0){
            trialSearchRenderedActive+=trialSearchWorking.length;
            const exp=trialSearchSecExpanded("working");
            a.push(trialHeader("working","working-shelf-header",
              r({$_hash:"abfca5724188e907",$_tree:"Working",context:"sidebar section"}),
              trialSearchWorking.length,exp,()=>trialToggleSearchSec("working")));
            if(exp){for(const th of trialSearchWorking)a.push(t(th,"working"));}
          }
          if(trialSearchSnoozed.length>0){
            trialSearchRenderedActive+=trialSearchSnoozed.length;
            const exp=trialSearchSecExpanded("snoozed");
            a.push(trialHeader("snoozed","snoozed-shelf-header",
              r({$_hash:"738ac7479292dfc6",$_tree:"Snoozed",context:"sidebar section"}),
              trialSearchSnoozed.length,exp,()=>trialToggleSearchSec("snoozed")));
            if(exp){for(const th of trialSearchSnoozed)a.push(t(th,"snoozed"));}
          }
          a.push(...renderSidebarSearchFooter(Q.jsx,Q.jsxs,{
            activeCount:trialSearchRenderedActive,
            settled:trialSearchState.settled,
            subthreads:trialSearchState.subthreads,
            archived:trialSearchState.archived,
            showExtra:trialSearchShowExtra,
            onToggleShowExtra:()=>setTrialSearchShowExtra(v=>!v),
            isPending:Fn.isPending,
            failed:Fn.failed,
            isSectionExpanded:trialSearchSecExpanded,
            onToggleSection:trialToggleSearchSec,
            renderHeader:(id,key,label,count,exp,onTog)=>(0,Q.jsx)("li",{
              "data-t3-search-footer":"true",
              "data-thread-selection-safe":true,
              "data-t3-section-count":count,
              className:"relative mx-0.5 h-8 list-none t3-search-extra-section-header",
              children:(0,Q.jsx)(eF,{
                "data-sidebar-row":"shelf:"+id,
                expanded:exp,
                onClick:onTog,
                accessory:(0,Q.jsx)("span",{className:"font-normal tabular-nums",children:count}),
                children:label,
              }),
            },key),
            renderSettledRow:th=>t(th,"settled",undefined,"search-settled"),
            renderSubthreadRow:th=>trialBaseRow(trialPendingThread(th),"active",undefined,"search-subthread"),
            renderArchivedRow:th=>trialBaseRow(th,"settled",undefined,"search-archived"),
          }));
        }
        const trialEverythingExpanded=trialSections.expanded.everything!==false;
        for(let e of trialSearchActive?[]:pinnedSection(Oo,
          null,
          true,
          trialHeader("everything","everything-else-header",
            r({$_hash:"eb4f2c6e1a9d7035",$_tree:"Everything else",context:"sidebar section"}),
            rr.length,trialEverythingExpanded,()=>toggleSection("everything")),
          trialEverythingExpanded,Ht,{draftKeys:trialDraftKeys,orchestratorGroupsByKey:trialOrchestratorGroupsByKey}))if(e.kind==="trial-header")a.push(e.element);else ''')
    # The trial's changed modules no longer correspond to upstream source maps.
    source_map = re.compile(r"\n//# sourceMappingURL=[^\n]+$")
    def write_changed(path, text):
        updated, count = source_map.subn("", text)
        if count:
            path.with_name(path.name + ".map").unlink(missing_ok=True)
        path.write_text(updated + "\n")

    write_changed(main_bundle, code)
    translations = {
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
    for locale in translations["ad1e0b7a93c4f268"]:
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


    for feature in ("pending", "provider-order", "reply-chips", "voice-reconnect", "reload-guard", "transcript-rail", "collapsed-links", "system-event-rows", "runtime-versions", "html-render-links"):
        patch = runpy.run_path(str(Path(__file__).with_name(f"patch-{feature}.py")))
        patch[f"patch_{feature.replace('-', '_')}"](patch_bundle, add_module)

    add_web_app_manifest(dist, Path(__file__).resolve().parent)

    build_version = hashlib.sha256(encode_manifest()).hexdigest()
    embed_build_version(dist, build_version)

    encoded = encode_manifest()
    digest = hashlib.sha256(encoded).hexdigest()
    (output / "assets.json").write_bytes(encoded)
    print(f"Prepared combined T3 frontend: {digest} (build version: {build_version})")


if __name__ == "__main__":
    main()
