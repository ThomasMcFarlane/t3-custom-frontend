"""Apply provider display ordering to the two compiled consumers."""

IMPORTS = (
    'import {useTrialProviderOrder,trialOrderProviders,trialProviderSettingsRow}'
    ' from "./trial-provider-order.js";\n'
)


def _patch_settings_providers(code):
    if "function Qn(e){" in code:
        # 0.1.17
        for old, new in (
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
        ):
            assert code.count(old) == 1, ("_chat.settings.providers", old, code.count(old))
            code = code.replace(old, new, 1)
        return code

    # 0.1.19
    for old, new in (
        ("Oe=Ke(m,L,a),ke;",
         "trialOrder=useTrialProviderOrder(Q,n),Oe=trialOrderProviders(Ke(m,L,a),trialOrder),ke;"),
        ("children:Oe.map(Qe)",
         "children:Oe.map((row,index)=>trialProviderSettingsRow($,n,Oe,row,index,"
         "row.explicitInstance?.displayName??row.driver??row.instanceId,Qe))"),
    ):
        assert code.count(old) == 1, ("_chat.settings.providers (0.1.19)", old, code.count(old))
        code = code.replace(old, new, 1)
    return code


def _patch_provider_model_picker(code):
    if "instanceEntries:u,getModelDisabledReason:d" in code:
        # 0.1.17
        for old, new in (
            ("modelOptionsByInstance:l,instanceEntries:u,getModelDisabledReason:d",
             "modelOptionsByInstance:l,instanceEntries:trialEntries,getModelDisabledReason:d"),
            ('onRequestClose:x,onOpenProviderSetup:S}=e,[C,w]',
             'onRequestClose:x,onOpenProviderSetup:S}=e,'
             'trialOrder=useTrialProviderOrder(Z,e.environmentId),'
             'u=(0,Z.useMemo)(()=>trialOrderProviders(trialEntries,trialOrder),[trialEntries,trialOrder]),[C,w]'),
        ):
            assert code.count(old) == 1, ("ProviderModelPicker", old, code.count(old))
            code = code.replace(old, new, 1)
        return code

    # 0.1.19
    for old, new in (
        ("modelOptionsByInstance:c,instanceEntries:l,getModelDisabledReason:d",
         "modelOptionsByInstance:c,instanceEntries:trialEntries,getModelDisabledReason:d"),
        ("onRequestClose:g,onOpenProviderSetup:v}=e,[y,b]",
         "onRequestClose:g,onOpenProviderSetup:v}=e,"
         "trialOrder=useTrialProviderOrder(Q,e.environmentId),"
         "l=(0,Q.useMemo)(()=>trialOrderProviders(trialEntries,trialOrder),[trialEntries,trialOrder]),[y,b]"),
    ):
        assert code.count(old) == 1, ("ProviderModelPicker (0.1.19)", old, code.count(old))
        code = code.replace(old, new, 1)
    return code


def patch_provider_order(patch, add_module):
    add_module("provider-order.js", "trial-provider-order.js")
    patch("_chat.settings.providers", [_patch_settings_providers], prefix=IMPORTS)
    patch("ProviderModelPicker", [_patch_provider_model_picker], prefix=IMPORTS)
