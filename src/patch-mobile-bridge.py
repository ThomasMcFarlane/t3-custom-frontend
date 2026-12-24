"""Wire the Android WebView shell bridge into the main T3 sidebar bundle."""


def patch_mobile_bridge(patch, add_module):
    add_module("mobile-bridge.mjs", "mobile-bridge.mjs")
    patch(
        "main",
        [
            (
                "let Fs=(Zt||Yt)?",
                "useAndroidShellBridge(Z,{"
                "threads:trialThreadByKey,"
                "pendingRequests:trialPending,"
                "customGroups:trialSections.customGroups.groups,"
                "customGroupThreads:trialCustomGroupThreads,"
                "activeThreadKey:Vt,"
                "connectedEnvironments:vf($d.connectedEnvironmentIdsAtom),"
                "getKey:RX,"
                "onOpenThread:({threadId,environmentId,threadKey})=>{"
                "const existing=trialThreadByKey.get(threadKey)"
                "??[...trialThreadByKey.values()].find(th=>th.id===threadId&&(environmentId==null||th.environmentId===environmentId));"
                "const envId=existing?.environmentId??environmentId;"
                "if(!envId)return!1;"
                "void Ii(Nd(envId,existing?.id??threadId));"
                "return!0;"
                "}"
                "});let Fs=(Zt||Yt)?",
            ),
        ],
        prefix='import {useAndroidShellBridge} from "./mobile-bridge.mjs";\n',
    )
