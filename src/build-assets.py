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

# Qoe is the compiled sidebar partition hook. YX is the scoped thread key,
# D_ is the existing effective-snooze predicate and yn is useLocalStorage.
# Pu(cd(environmentId, threadId)) is the scoped thread key that YX returns.
replace_once('function Qoe(e)', '''const trialOrchestratorSortDisabled = { draggable: true, droppable: true };
function trialPendingThreadKeys(requests) {
  return new Set(requests.map(({ ref }) => Pu(cd(ref.environmentId, ref.threadId))));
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
          || D_(thread, { now })) continue;
      const key = YX(thread);
      // Pending takes priority: a thread that waits for the user shows only there.
      if (pendingKeys.has(key)) continue;
      if (!orchestrators.has(key)) orchestrators.set(key, { thread, section });
    }
  }
  // "Everything else" leaves out the threads that Pending or Orchestrators show.
  const remaining = threads => orchestrators.size === 0 && pendingKeys.size === 0
    ? threads
    : threads.filter(thread => !orchestrators.has(YX(thread)) && !pendingKeys.has(YX(thread)));
  return { orchestrators, pinned: remaining(sections.pinned),
    active: remaining(sections.active), working: remaining(sections.working) };
}
function Qoe(e)''')
replace_once('_=Mte(s),[v,y]=yn', '_=Mte(s),[trialExpanded,trialSetExpanded]=yn("t3code:sidebar:orchestrator-expanded",true,qc),'
             'trialPendingRequests=trialUsePendingRequests(),trialSections=useSidebarSections(Q),[v,y]=yn')
replace_once(
    '{pinnedThreads:N,activeThreads:P,workingThreads:F,snoozedThreads:I,settledThreads:L}=M,R;',
    '''{snoozedThreads:I,settledThreads:L}=M,
    {orchestrators:trialOrchestrators,pinned:N,active:P,working:F}=trialSplitSidebarOrchestrators({
      pinned:M.pinnedThreads,active:M.activeThreads,working:M.workingThreads,
    },a,M.snoozeNow,trialPendingThreadKeys(trialPendingRequests)),
    trialVisible=trialExpanded?[...trialOrchestrators.values()]:[...trialOrchestrators].filter(([key])=>shownInView(key,l)).map(([,entry])=>entry),R;''',
)
replace_once('ie=[...N,...re===null?', 'ie=[...trialVisible.map(({thread})=>thread),...N,...re===null?')
replace_once(
    '{...M,threads:s,searchableThreads:[...N,...P,...F,...I,...L],',
    '''{...M,pinnedThreads:N,activeThreads:P,workingThreads:F,
    orchestratorCount:trialOrchestrators.size,orchestratorShelfExpanded:trialExpanded,
    toggleOrchestratorShelf:()=>trialSetExpanded(value=>!value),visibleOrchestrators:trialVisible,
    trialPendingRequests,trialSections,
    threads:s,searchableThreads:[...M.pinnedThreads,...M.activeThreads,...M.workingThreads,...I,...L],''',
)
replace_once(
    'snoozeNow:Bn,searchableThreads:Vn',
    'snoozeNow:Bn,orchestratorCount:trialCount,orchestratorShelfExpanded:trialExpanded,toggleOrchestratorShelf:trialToggle,'
    'visibleOrchestrators:trialVisible,trialPendingRequests:trialPending,trialSections,searchableThreads:Vn',
)
assert code.count('Pn.length+In.length+Ln.length+Rn.length') == 2
code = code.replace('Pn.length+In.length+Ln.length+Rn.length', 'trialCount+Pn.length+In.length+Ln.length+Rn.length')
replace_once('co=so.join(`\\0`)', 'co=[so[0],trialVisible.map(({thread})=>YX(thread)).join("\\n"),...so.slice(1)].join(`\\0`)')
replace_once('let go=ho.join(`:`)', 'let go=[trialExpanded,...ho].join(`:`)')
replace_once('s=r||!o?cX:lX,c;', 's=r==="all"?trialOrchestratorSortDisabled:r||!o?cX:lX,c;')
replace_once('t=(t,n,r)=>{let a=Pu(cd(t.environmentId,t.id)),s=n===`active`', 't=(t,n,r,inTrialShelf=false)=>{let a=Pu(cd(t.environmentId,t.id)),s=n===`active`')
# The thread context menu looks the thread up in the visible list (Vn). Pending and
# Orchestrators show threads that "Everything else" leaves out, so fall back to all threads (Wt).
replace_once('let l=ci.current.get(s)??Vn.find(e=>YX(e)===s);if(!l)return;',
             'let l=ci.current.get(s)??Vn.find(e=>YX(e)===s)??Wt.find(e=>YX(e)===s);if(!l)return;')
# inTrialShelf names the Pending or Orchestrators shelf. A thread can show in
# both, so shelf rows get their own React key and sortable id.
replace_once('sortableId:a,contextDrag:ca,', 'sortableId:inTrialShelf?inTrialShelf+":"+a:a,contextDrag:ca,')
replace_once('sortableDisabled:at===a||!Fn.has(a)||Ve!==null,', 'sortableDisabled:inTrialShelf?"all":at===a||!Fn.has(a)||Ve!==null,')
replace_once('navigationParent:d?.id??r??', 'navigationParent:(inTrialShelf?"shelf:"+inTrialShelf:undefined)??d?.id??r??')
replace_once('onThreadClick:zi,onThreadActivate:Si,',
             'onThreadClick:inTrialShelf==="pending"?(...x)=>(selectPendingThread(t),zi(...x)):zi,'
             'onThreadActivate:inTrialShelf==="pending"?(...x)=>(selectPendingThread(t),Si(...x)):Si,')
replace_once('onFileDropThreads:wi},a)},n=ca||e?', 'onFileDropThreads:wi},inTrialShelf?inTrialShelf+":"+a:a)},n=ca||e?')
# Every section header can be dragged to reorder the sections. Pn and In are the
# pinned and active rows, Gt is the route thread key and Vn lists the sidebar threads.
replace_once('children:[(()=>{let e=_t===null||ca?void 0:Ar.get(_t.activeKey)',
             'children:orderSidebarSections(Q,[(()=>{let e=_t===null||ca?void 0:Ar.get(_t.activeKey)')
replace_once(':null]})})}),ps;', ':null],trialSections.order)})})}),ps;')
replace_once('(0,Z.jsx)(BX,{marker:r,"data-testid":i,className:a,children:u})',
             '(0,Z.jsx)(BX,{marker:r,"data-testid":i,className:a,children:sectionDragWrap(Z.jsx,n,u)})')
replace_once('},`draft-sessions`)];for(let e of no)', '''},`draft-sessions`)];
    const trialHeader=(id,key,label,count,expanded,onToggle)=>(0,Z.jsx)("li",{
      "data-thread-selection-safe":true,className:"relative mx-0.5 h-8 list-none",
      children:sectionDragWrap(Z.jsx,id,(0,Z.jsx)(MC,{"data-sidebar-row":"shelf:"+id,
        expanded,onClick:onToggle,
        accessory:(0,Z.jsx)("span",{className:"font-normal tabular-nums",children:count}),
        children:label}))
    },key);
    const trialPendingExpanded=trialSections.expanded.pending!==false,
      trialThreadByKey=new Map(Wt.map(e=>[YX(e),e]));
    // A sub-thread is not a sidebar row of its own. Its Pending row starts with its top-level thread.
    const trialPendingThread=thread=>{
      let root=thread;
      for(let depth=0;depth<8&&root.lineage?.parentThreadId;depth++){
        const parent=trialThreadByKey.get(Pu(cd(root.environmentId,root.lineage.parentThreadId)));
        if(!parent)break;
        root=parent;
      }
      return root===thread?thread:{...thread,title:root.title+" / "+thread.title};
    };
    a.push(trialHeader("pending","trial-pending-header",
      r({$_hash:"ad1e0b7a93c4f268",$_tree:"Pending",context:"sidebar section"}),
      trialPending.length,trialPendingExpanded,()=>toggleSection("pending")));
    for(const group of pendingThreadGroups(trialPending)){
      const key=Pu(cd(group.ref.environmentId,group.ref.threadId)),thread=trialThreadByKey.get(key);
      if(!trialPendingExpanded&&!shownInView(key,Gt))continue;
      a.push(thread?t(trialPendingThread(thread),"active",undefined,"pending"):pendingFallbackRow({jsx:Z,group,
        labelsById:c,navigate:Si,current:key===Gt}));
    }
    if(trialCount>0){
      a.push(trialHeader("orchestrators","orchestrator-shelf-header",
        r({$_hash:"d20a07c5586c88aa",$_tree:"Orchestrators",context:"sidebar section"}),
        trialCount,trialExpanded,trialToggle));
      for(const {thread,section} of trialVisible)a.push(t(thread,section,undefined,"orchestrators"));
    }
    const trialEverythingExpanded=trialSections.expanded.everything!==false,
      trialPinnedExpanded=trialSections.expanded.pinned!==false;
    for(let e of pinnedSection(no,
      trialHeader("pinned","trial-pinned-header",
        r({$_hash:"b7c31e9a04d25f68",$_tree:"Pinned",context:"sidebar section"}),
        Pn.length,trialPinnedExpanded,()=>toggleSection("pinned")),
      trialPinnedExpanded,
      trialHeader("everything","everything-else-header",
        r({$_hash:"eb4f2c6e1a9d7035",$_tree:"Everything else",context:"sidebar section"}),
        In.length,trialEverythingExpanded,()=>toggleSection("everything")),
      trialEverythingExpanded,Gt))if(e.kind==="trial-header")a.push(e.element);else ''')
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
    bundle, = dist.glob(f"assets/{locale}-*.js")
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
