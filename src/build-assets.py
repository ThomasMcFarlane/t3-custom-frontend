"""Apply the trial sidebar patch to the matching upstream production distribution."""
import hashlib
import json
import re
import runpy
import shutil
import sys
from pathlib import Path

from chat_splits import apply_splits

release, output = map(Path, sys.argv[1:])
dist = output / "client"
if dist.exists():
    shutil.rmtree(dist)
shutil.copytree(release, dist)

main, = dist.glob("assets/main-*.js")
code = main.read_text()
original = code

def replace_once(old, new):
    global code
    assert code.count(old) == 1, (old, code.count(old))
    code = code.replace(old, new, 1)

# Yue is the compiled sidebar partition hook. RX is the scoped thread key,
# Ph is the existing effective-snooze predicate and ur is useLocalStorage.
# lc(Nd(environmentId, threadId)) is the scoped thread key that RX returns.
replace_once('function Yue(e)', '''const trialOrchestratorSortDisabled = { draggable: true, droppable: true };
function trialPendingThreadKeys(requests) {
  return new Set(requests.map(({ ref }) => lc(Nd(ref.environmentId, ref.threadId))));
}
function trialSplitSidebarOrchestrators(sections, environmentIds, now, pendingKeys) {
  const connected = new Set(environmentIds);
  const orchestrators = new Map();
  for (const section of ["pinned", "active", "working"]) {
    for (const thread of sections[section]) {
      if (!/orchestrator|coordinator/i.test(thread.title)
          || !connected.has(thread.environmentId)
          || thread.archivedAt !== null
          || thread.settledOverride === "settled"
          || Ph(thread, { now })) continue;
      const key = RX(thread);
      // Pending takes priority: a thread that waits for the user shows only there.
      if (pendingKeys.has(key)) continue;
      if (!orchestrators.has(key)) orchestrators.set(key, { thread, section });
    }
  }
  // "Everything else" leaves out the threads that Pending or Orchestrators show.
  const remaining = threads => orchestrators.size === 0 && pendingKeys.size === 0
    ? threads
    : threads.filter(thread => !orchestrators.has(RX(thread)) && !pendingKeys.has(RX(thread)));
  return { orchestrators, pinned: remaining(sections.pinned),
    active: remaining(sections.active), working: remaining(sections.working) };
}
function Yue(e)''')
replace_once('g=m1(s),[_,v]=ur', 'g=m1(s),[trialExpanded,trialSetExpanded]=ur("t3code:sidebar:orchestrator-expanded",true,Lf),'
             'trialPendingRequests=trialUsePendingRequests(),trialSections=useSidebarSections(Z),[_,v]=ur')
replace_once(
    '{pinnedThreads:M,activeThreads:N,workingThreads:P,snoozedThreads:F,settledThreads:I}=j,L;',
    '''{snoozedThreads:F,settledThreads:I}=j,
    {orchestrators:trialOrchestrators,pinned:M,active:N,working:P}=trialSplitSidebarOrchestrators({
      pinned:j.pinnedThreads,active:j.activeThreads,working:j.workingThreads,
    },a,j.snoozeNow,trialPendingThreadKeys(trialPendingRequests)),
    trialVisible=trialExpanded?[...trialOrchestrators.values()]:[...trialOrchestrators].filter(([key])=>shownInView(key,l)).map(([,entry])=>entry),L;''',
)
replace_once('ne=[...M,...te===null?', 'ne=[...trialVisible.map(({thread})=>thread),...M,...te===null?')
replace_once(
    '{...j,workingShelfEnabled:m,threads:s,searchableThreads:o===null?j.searchableThreads:[...M,...N,...P,...F,...I],',
    '''{...j,workingShelfEnabled:m,pinnedThreads:M,activeThreads:N,workingThreads:P,
    orchestratorCount:trialOrchestrators.size,orchestratorShelfExpanded:trialExpanded,
    toggleOrchestratorShelf:()=>trialSetExpanded(value=>!value),visibleOrchestrators:trialVisible,
    trialPendingRequests,trialSections,
    threads:s,searchableThreads:o===null?j.searchableThreads:[...j.pinnedThreads,...j.activeThreads,...j.workingThreads,...F,...I],''',
)
replace_once(
    'snoozeNow:er,searchableThreads:tr',
    'snoozeNow:er,orchestratorCount:trialCount,orchestratorShelfExpanded:trialExpanded,toggleOrchestratorShelf:trialToggle,'
    'visibleOrchestrators:trialVisible,trialPendingRequests:trialPending,trialSections,searchableThreads:tr',
)
assert code.count('Gn.length+qn.length+Jn.length+Yn.length') == 2
code = code.replace('Gn.length+qn.length+Jn.length+Yn.length', 'trialCount+Gn.length+qn.length+Jn.length+Yn.length')
replace_once('bo=yo.join(`\\0`)', 'bo=[yo[0],trialVisible.map(({thread})=>RX(thread)).join("\\n"),...yo.slice(1)].join(`\\0`)')
replace_once('let Do=Eo.join(`:`)', 'let Do=[trialExpanded,...Eo].join(`:`)')
replace_once('s=r||!o?hY:gY,c;', 's=r==="all"?trialOrchestratorSortDisabled:r||!o?hY:gY,c;')
replace_once('t=(t,n,r)=>{let i=lc(Nd(t.environmentId,t.id)),a=n===`active`', 't=(t,n,r,inTrialShelf=false)=>{let i=lc(Nd(t.environmentId,t.id)),a=n===`active`')
# The thread context menu looks the thread up in the visible list (tr). Pending and
# Orchestrators show threads that "Everything else" leaves out, so fall back to all threads ($t).
replace_once('let u=Ci.current.get(c)??tr.find(e=>RX(e)===c);if(!u)return;',
             'let u=Ci.current.get(c)??tr.find(e=>RX(e)===c)??$t.find(e=>RX(e)===c);if(!u)return;')
# inTrialShelf names the Pending or Orchestrators shelf. A thread can show in
# both, so shelf rows get their own React key and sortable id.
replace_once('sortableId:i,contextDrag:Ca,', 'sortableId:inTrialShelf?inTrialShelf+":"+i:i,contextDrag:Ca,')
replace_once('sortableDisabled:dt===i||!Kn.has(i)||Be!==null,', 'sortableDisabled:inTrialShelf?"all":dt===i||!Kn.has(i)||Be!==null,')
replace_once('navigationParent:o?.id??r??', 'navigationParent:(inTrialShelf?"shelf:"+inTrialShelf:undefined)??o?.id??r??')
replace_once('onThreadClick:ea,onThreadActivate:Ii,',
             'onThreadClick:inTrialShelf==="pending"?(...x)=>(selectPendingThread(t),ea(...x)):ea,'
             'onThreadActivate:inTrialShelf==="pending"?(...x)=>(selectPendingThread(t),Ii(...x)):Ii,')
replace_once('onFileDropThreads:Bi},i)},n=Ca||e?', 'onFileDropThreads:Bi},inTrialShelf?inTrialShelf+":"+i:i)},n=Ca||e?')
# Every section header can be dragged to reorder the sections. Gn and qn are the
# pinned and active rows, Vt is the route thread key and tr lists the sidebar threads.
replace_once('children:[(()=>{let e=Et===null||Ca?void 0:Ur.get(Et.activeKey)',
             'children:orderSidebarSections(Z,[(()=>{let e=Et===null||Ca?void 0:Ur.get(Et.activeKey)')
replace_once(':null]})})}):null,Is;', ':null],trialSections.order)})})}):null,Is;')
replace_once('(0,Q.jsx)(DX,{marker:r,"data-testid":i,className:a,children:u})',
             '(0,Q.jsx)(DX,{marker:r,"data-testid":i,className:a,children:sectionDragWrap(Q.jsx,n,u)})')
replace_once('},`draft-sessions`)];for(let e of mo)', '''},`draft-sessions`)];
    const trialHeader=(id,key,label,count,expanded,onToggle)=>(0,Q.jsx)("li",{
      "data-thread-selection-safe":true,className:"relative mx-0.5 h-8 list-none",
      children:sectionDragWrap(Q.jsx,id,(0,Q.jsx)(sz,{"data-sidebar-row":"shelf:"+id,
        expanded,onClick:onToggle,
        accessory:(0,Q.jsx)("span",{className:"font-normal tabular-nums",children:count}),
        children:label}))
    },key);
    const trialPendingExpanded=trialSections.expanded.pending!==false,
      trialThreadByKey=new Map($t.map(e=>[RX(e),e]));
    // A sub-thread is not a sidebar row of its own. Its Pending row starts with its top-level thread.
    const trialPendingThread=thread=>{
      let root=thread;
      for(let depth=0;depth<8&&root.lineage?.parentThreadId;depth++){
        const parent=trialThreadByKey.get(lc(Nd(root.environmentId,root.lineage.parentThreadId)));
        if(!parent)break;
        root=parent;
      }
      return root===thread?thread:{...thread,title:root.title+" / "+thread.title};
    };
    a.push(trialHeader("pending","trial-pending-header",
      r({$_hash:"ad1e0b7a93c4f268",$_tree:"Pending",context:"sidebar section"}),
      trialPending.length,trialPendingExpanded,()=>toggleSection("pending")));
    for(const group of pendingThreadGroups(trialPending)){
      const key=lc(Nd(group.ref.environmentId,group.ref.threadId)),thread=trialThreadByKey.get(key);
      if(!trialPendingExpanded&&!shownInView(key,Vt))continue;
      a.push(thread?t(trialPendingThread(thread),"active",undefined,"pending"):pendingFallbackRow({jsx:Q,group,
        labelsById:p,navigate:Ii,current:key===Vt}));
    }
    if(trialCount>0){
      a.push(trialHeader("orchestrators","orchestrator-shelf-header",
        r({$_hash:"d20a07c5586c88aa",$_tree:"Orchestrators",context:"sidebar section"}),
        trialCount,trialExpanded,trialToggle));
      for(const {thread,section} of trialVisible)a.push(t(thread,section,undefined,"orchestrators"));
    }
    const trialEverythingExpanded=trialSections.expanded.everything!==false,
      trialPinnedExpanded=trialSections.expanded.pinned!==false;
    for(let e of pinnedSection(mo,
      trialHeader("pinned","trial-pinned-header",
        r({$_hash:"b7c31e9a04d25f68",$_tree:"Pinned",context:"sidebar section"}),
        Gn.length,trialPinnedExpanded,()=>toggleSection("pinned")),
      trialPinnedExpanded,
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

write_changed(main, code)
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


def patch_bundle(name, replacements, *, prefix=""):
    bundle, = dist.glob(f"assets/{name}-*.js")
    contents = bundle.read_text()
    for old, new in replacements:
        assert contents.count(old) == 1, (name, old, contents.count(old))
        contents = contents.replace(old, new, 1)
    write_changed(bundle, (prefix + contents).rstrip())


def add_module(source, target):
    shutil.copyfile(Path(__file__).with_name(source), dist / "assets" / target)


for feature in ("pending", "provider-order"):
    patch = runpy.run_path(str(Path(__file__).with_name(f"patch-{feature}.py")))
    patch[f"patch_{feature.replace('-', '_')}"](patch_bundle, add_module)

encoded = encode_manifest()
digest = hashlib.sha256(encoded).hexdigest()
(output / "assets.json").write_bytes(encoded)
print(f"Prepared combined T3 frontend: {digest}")
