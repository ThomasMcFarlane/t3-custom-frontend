"""Apply provider display ordering to the two compiled consumers."""

IMPORTS = (
    'import {useTrialProviderOrder,trialOrderProviders,trialProviderSettingsRow}'
    ' from "./trial-provider-order.js";\n'
)


def patch_provider_order(patch, add_module):
    add_module("provider-order.js", "trial-provider-order.js")
    patch("_chat.settings.providers", [
        ("function Qn(e){", "function trialProviderLabel(row){"
         "return row.explicitInstance?.displayName??be.get(row.driver)?.label??row.instanceId;}"
         "function Qn(e){"),
        ("let et=[],tt=new Set(He.map($n));",
         "const trialOrder=useTrialProviderOrder(Q,n);let et=[],tt=new Set(He.map($n));"),
        ("(nt?null:et[0]??null),at;", "(nt?null:et[0]??null),at;"
         "et=trialOrderProviders(et,trialOrder);"),
        ('et.map(e=>kt(e,`list`))',
         'et.map((row,index)=>trialProviderSettingsRow($,n,et,row,index,'
         'trialProviderLabel(row),kt))'),
    ], prefix=IMPORTS)
    patch("ProviderModelPicker", [
        ("modelOptionsByInstance:l,instanceEntries:u,getModelDisabledReason:d",
         "modelOptionsByInstance:l,instanceEntries:trialEntries,getModelDisabledReason:d"),
        ('onRequestClose:x,onOpenProviderSetup:S}=e,[C,w]',
         'onRequestClose:x,onOpenProviderSetup:S}=e,'
         'trialOrder=useTrialProviderOrder(Z,e.environmentId),'
         'u=(0,Z.useMemo)(()=>trialOrderProviders(trialEntries,trialOrder),[trialEntries,trialOrder]),[C,w]'),
    ], prefix=IMPORTS)
