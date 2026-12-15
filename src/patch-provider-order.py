"""Apply provider display ordering to the two compiled consumers."""

IMPORTS = (
    'import {useTrialProviderOrder,trialOrderProviders,trialProviderSettingsRow}'
    ' from "./trial-provider-order.js";\n'
)


def patch_provider_order(patch, add_module):
    add_module("provider-order.js", "trial-provider-order.js")
    patch("_chat.settings.providers", [
        ("function Yn(e){", "function trialProviderLabel(row){"
         "return row.explicitInstance?.displayName??I.get(row.driver)?.label??row.instanceId;}"
         "function Yn(e){"),
        ("let Ze=[],Qe=new Set(Be.map(Xn));",
         "const trialOrder=useTrialProviderOrder(Q,n);let Ze=[],Qe=new Set(Be.map(Xn));"),
        ("($e?null:Ze[0]??null),nt;", "($e?null:Ze[0]??null),nt;"
         "Ze=trialOrderProviders(Ze,trialOrder);"),
        ('Ze.map(e=>wt(e,`list`))',
         'Ze.map((row,index)=>trialProviderSettingsRow($,n,Ze,row,index,'
         'trialProviderLabel(row),wt))'),
    ], prefix=IMPORTS)
    patch("ProviderModelPicker", [
        ("modelOptionsByInstance:h,instanceEntries:g,getModelDisabledReason:_",
         "modelOptionsByInstance:h,instanceEntries:trialEntries,getModelDisabledReason:_"),
        ('onRequestClose:b,onOpenProviderSetup:C}=e,[w,T]',
         'onRequestClose:b,onOpenProviderSetup:C}=e,'
         'trialOrder=useTrialProviderOrder(Q,e.environmentId),'
         'g=(0,Q.useMemo)(()=>trialOrderProviders(trialEntries,trialOrder),[trialEntries,trialOrder]),[w,T]'),
    ], prefix=IMPORTS)
