"""Preserve active voice input across transient server disconnects."""

import re

SPEECH_IMPORTS = (
    'import {shouldPreserveVoiceSession} from "./trial-voice-reconnect.mjs";\n'
)
COLLAPSIBLE_IMPORTS = (
    "import {matchVoiceSession,acquireVoiceSession,selectVoiceSession}"
    ' from "./trial-voice-reconnect.mjs";\n'
)

IDENT = r"[A-Za-z_$][\w$]*"

# useEnvironmentSpeechInput:
# (t!==e.ownerKey||e.disabled)&&(Fe.current=e.ownerKey,q.current+=1,t===e.ownerKey?H?.ownerKey===e.ownerKey&&H.cancel():H?.ownerChanged(t))
DISABLED_EFFECT_RE = re.compile(
    rf"\(({IDENT})!==({IDENT})\.ownerKey\|\|\2\.disabled\)&&\("
    rf"({IDENT})\.current=\2\.ownerKey,({IDENT})\.current\+=1,"
    rf"\1===\2\.ownerKey\?({IDENT})\?\.ownerKey===\2\.ownerKey&&\5\.cancel\(\):\5\?\.ownerChanged\(\1\)\)"
)

# useEnvironmentSpeechInput:
# commitDraft:(e,t)=>{i()?J.current.input.disabled||J.current.input.commitDraft(e,t):r?.commitStoredText(e)}
COMMIT_DRAFT_RE = re.compile(
    rf"commitDraft:\(({IDENT}),({IDENT})\)=>\{{({IDENT})\(\)\?"
    rf"({IDENT})\.current\.input\.disabled\|\|\4\.current\.input\.commitDraft\(\1,\2\):"
    rf"({IDENT})\?\.commitStoredText\(\1\)\}}"
)

# useEnvironmentSpeechInput:
# Ze=(u===null?!!s.offerFirstRunSetup&&e.offerSetup!==!1:l||c!==null&&(d!==void 0||A?.prepared===c&&A.value?.supported!==!1))&&!pe&&typeof navigator<`u`&&!!navigator.mediaDevices?.getUserMedia&&typeof AudioWorkletNode<`u`
AVAILABLE_RE = re.compile(
    rf"({IDENT})=\(({IDENT}===null\?!!{IDENT}\.offerFirstRunSetup[^;,]+?)\)&&(!{IDENT}&&typeof navigator<`u`&&!!navigator\.mediaDevices\?\.getUserMedia&&typeof AudioWorkletNode<`u`)"
)

# useEnvironmentSpeechInput:
# Locate the active speech session variable name (H=oe(V)) and input parameter (e)
SESSION_VAR_RE = re.compile(
    rf"({IDENT})=({IDENT})\((?:{IDENT})\),{IDENT}={IDENT}\(\1\),{IDENT}={IDENT}\.target\?\.ownerKey===({IDENT})\.ownerKey"
)

# collapsible:
# i=e.prepared?Rae({...r,prepared:e.prepared,cloudProvider:e.cloudProvider,cloudModel:e.cloudModel,
RAE_PREPARED_RE = re.compile(
    rf"prepared:({IDENT})\.prepared,cloudProvider:\1\.cloudProvider,cloudModel:\1\.cloudModel,"
)

# collapsible:
# function Wae(e,t){return e.key.prepared===t.prepared&&e.key.grantId===t.grantId&&e.key.cloudProvider===t.cloudProvider&&e.key.cloudModel===t.cloudModel}
MATCH_FN_RE = re.compile(
    rf"function ({IDENT})\(({IDENT}),({IDENT})\)\{{"
    rf"return \2\.key\.prepared===\3\.prepared&&\2\.key\.grantId===\3\.grantId&&"
    rf"\2\.key\.cloudProvider===\3\.cloudProvider&&\2\.key\.cloudModel===\3\.cloudModel\}}"
)

# collapsible:
# function Gae(e){let t=mX(e)??new Hae(e);fX.set(t,(fX.get(t)??0)+1);for(let e of pX)e();let n=!1;return()=>{if(n)return;n=!0;let e=(fX.get(t)??1)-1;if(e>0)fX.set(t,e);else{fX.delete(t),t.dispose();for(let e of pX)e()}}}
ACQUIRE_FN_RE = re.compile(
    rf"function ({IDENT})\(({IDENT})\)\{{"
    rf"let ({IDENT})={IDENT}\(\2\)\?\?new ({IDENT})\(\2\);"
    rf"({IDENT})\.set\(\3,\(\5\.get\(\3\)\?\?0\)\+1\);"
    rf"for\(let {IDENT} of ({IDENT})\){IDENT}\(\);"
    rf"let ({IDENT})=!1;"
    rf"return\(\)=>\{{"
    rf"if\(\7\)return;\7=!0;"
    rf"let ({IDENT})=\(\5\.get\(\3\)\?\?1\)-1;"
    rf"if\(\8>0\)\5\.set\(\3,\8\);"
    rf"else\{{\5\.delete\(\3\),\3\.dispose\(\);for\(let {IDENT} of \6\){IDENT}\(\)\}}"
    rf"\}}\}}"
)

# collapsible:
# s=()=>{if(o&&n&&typeof navigator<`u`)return Gae({prepared:a,grantId:n,cloudProvider:r,cloudModel:i})}
# ...
# l=()=>o&&n?mX({prepared:a,grantId:n,cloudProvider:r,cloudModel:i}):null
USE_SESSION_ACQUIRE_RE = re.compile(
    rf"if\(({IDENT})&&({IDENT})&&typeof navigator<`u`\)return ({IDENT})\(\{{prepared:({IDENT}),grantId:\2,cloudProvider:({IDENT}),cloudModel:({IDENT})\}}\)"
)

USE_SESSION_SELECT_RE = re.compile(
    rf"\(\)=>({IDENT})&&({IDENT})\?({IDENT})\(\{{prepared:({IDENT}),grantId:\2,cloudProvider:({IDENT}),cloudModel:({IDENT})\}}\):null"
)

# Locate fX map name in collapsible (from ACQUIRE_FN_RE or lookup fn)
SESSIONS_MAP_RE = re.compile(
    rf"function {IDENT}\({IDENT}\)\{{for\(let ({IDENT}) of ({IDENT})\.keys\(\)\)if\({IDENT}\(\1,{IDENT}\)\)return \1;return null\}}"
)


def _match_once(pattern: re.Pattern[str], code: str, label: str) -> re.Match[str]:
    matches = list(pattern.finditer(code))
    if len(matches) != 1:
        raise ValueError(f"Expected one {label} anchor, found {len(matches)}")
    return matches[0]


def patch_speech_disabled_effect(code: str) -> str:
    """Keep active/retryable voice sessions alive when disabled flips true."""
    match = _match_once(DISABLED_EFFECT_RE, code, "useEnvironmentSpeechInput disabled effect")
    prev_var, input_var, ref_var, token_var, session_var = match.groups()
    replacement = (
        f"({prev_var}!=={input_var}.ownerKey?"
        f"({ref_var}.current={input_var}.ownerKey,{token_var}.current+=1,{session_var}?.ownerChanged({prev_var})):"
        f"{input_var}.disabled&&!shouldPreserveVoiceSession({session_var},{input_var}.ownerKey)&&"
        f"({ref_var}.current={input_var}.ownerKey,{token_var}.current+=1,"
        f"{session_var}?.ownerKey==={input_var}.ownerKey&&{session_var}.cancel()))"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_speech_commit_draft(code: str) -> str:
    """Allow committing transcripts to the local draft while server is reconnecting."""
    match = _match_once(COMMIT_DRAFT_RE, code, "useEnvironmentSpeechInput commitDraft")
    text_arg, sel_arg, active_fn, ref_var, persistent_var = match.groups()
    replacement = (
        f"commitDraft:({text_arg},{sel_arg})=>{{"
        f"{active_fn}()?{ref_var}.current.input.commitDraft({text_arg},{sel_arg}):"
        f"{persistent_var}?.commitStoredText({text_arg})}}"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_speech_available(code: str) -> str:
    """Keep the voice pill mounted while an active or retryable session is preserved."""
    session_match = _match_once(SESSION_VAR_RE, code, "useEnvironmentSpeechInput session binding")
    session_var, _, input_var = session_match.groups()
    match = _match_once(AVAILABLE_RE, code, "useEnvironmentSpeechInput available")
    avail_var, expr, tail = match.groups()
    replacement = (
        f"{avail_var}=(shouldPreserveVoiceSession({session_var},{input_var}.ownerKey)||({expr}))&&{tail}"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_collapsible_live_prepared(code: str) -> str:
    """Read session.key.prepared dynamically so reconnected handles are used for transcription."""
    match = _match_once(RAE_PREPARED_RE, code, "collapsible Rae prepared prop")
    key_var = match.group(1)
    replacement = (
        f"get prepared(){{return {key_var}.prepared}},"
        f"cloudProvider:{key_var}.cloudProvider,cloudModel:{key_var}.cloudModel,"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_collapsible_session_lifecycle(code: str) -> str:
    """Preserve active/retryable speech sessions when prepared transiently becomes null."""
    map_match = _match_once(SESSIONS_MAP_RE, code, "collapsible speech sessions map")
    sessions_map = map_match.group(2)

    match_fn = _match_once(MATCH_FN_RE, code, "collapsible matchVoiceSession")
    fn_name, sess_arg, key_arg = match_fn.groups()
    code = (
        code[: match_fn.start()]
        + f"function {fn_name}({sess_arg},{key_arg}){{return matchVoiceSession({sess_arg},{key_arg})}}"
        + code[match_fn.end() :]
    )

    acq_fn = _match_once(ACQUIRE_FN_RE, code, "collapsible acquireVoiceSession")
    acq_name, key_param, _, cls_name, map_var, listeners_var, _, _ = acq_fn.groups()
    code = (
        code[: acq_fn.start()]
        + f"function {acq_name}({key_param}){{"
        + f"return acquireVoiceSession({map_var},{listeners_var},{key_param},trialKey=>new {cls_name}(trialKey))"
        + "}"
        + code[acq_fn.end() :]
    )

    use_acq = _match_once(USE_SESSION_ACQUIRE_RE, code, "collapsible useSpeechSession acquire")
    ready_var, grant_var, acquire_call, prep_var, provider_var, model_var = use_acq.groups()
    code = (
        code[: use_acq.start()]
        + f"if({ready_var}&&{grant_var}&&typeof navigator<`u`)"
        + f"return {acquire_call}({{prepared:{prep_var},grantId:{grant_var},"
        + f"cloudProvider:{provider_var},cloudModel:{model_var},onDevice:{prep_var}===null}})"
        + code[use_acq.end() :]
    )

    use_sel = _match_once(USE_SESSION_SELECT_RE, code, "collapsible useSpeechSession select")
    ready_var, grant_var, _, prep_var, provider_var, model_var = use_sel.groups()
    code = (
        code[: use_sel.start()]
        + f"()=>selectVoiceSession({sessions_map},"
        + f"{{prepared:{prep_var},grantId:{grant_var},cloudProvider:{provider_var},"
        + f"cloudModel:{model_var},onDevice:{ready_var}&&{prep_var}===null}},{ready_var})"
        + code[use_sel.end() :]
    )
    return code


def patch_voice_reconnect(patch, add_module):
    add_module("voice-reconnect.mjs", "trial-voice-reconnect.mjs")
    patch(
        "useEnvironmentSpeechInput",
        [
            patch_speech_disabled_effect,
            patch_speech_commit_draft,
            patch_speech_available,
        ],
        prefix=SPEECH_IMPORTS,
    )
    patch(
        "collapsible",
        [
            patch_collapsible_live_prepared,
            patch_collapsible_session_lifecycle,
        ],
        prefix=COLLAPSIBLE_IMPORTS,
    )
