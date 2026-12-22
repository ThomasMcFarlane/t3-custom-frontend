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
# 0.1.16:
#   Ze=(u===null?!!s.offerFirstRunSetup&&e.offerSetup!==!1:l||c!==null&&(d!==void 0||A?.prepared===c&&A.value?.supported!==!1))&&!pe&&typeof navigator<`u`&&!!navigator.mediaDevices?.getUserMedia&&typeof AudioWorkletNode<`u`
# 0.1.17:
#   Tt=(W||St)&&!Ae&&typeof navigator<`u`&&!!navigator.mediaDevices?.getUserMedia&&typeof AudioWorkletNode<`u`
AVAILABLE_RE = re.compile(
    rf"({IDENT})=\(([^;,]+?)\)&&(!{IDENT}&&typeof navigator<`u`&&!!navigator\.mediaDevices\?\.getUserMedia&&typeof AudioWorkletNode<`u`)"
)

# useEnvironmentSpeechInput:
# Locate the active speech session variable name and input parameter (e):
# 0.1.16: H=oe(V),U=ae(H),W=U.target?.ownerKey===e.ownerKey
# 0.1.17: {session:z,destinationSession:B}=fe(R),V=se(z),H=V.target?.ownerKey===e.ownerKey
SESSION_VAR_RE = re.compile(
    rf"(?:\{{session:({IDENT}),destinationSession:{IDENT}\}}={IDENT}\({IDENT}\)|"
    rf"({IDENT})={IDENT}\({IDENT}\)),"
    rf"({IDENT})={IDENT}\((?:\1|\2)\),"
    rf"{IDENT}=\3\.target\?\.ownerKey===({IDENT})\.ownerKey"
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

# Session controller chunk (collapsible-* in 0.1.16, PierreEntryIcon-* in 0.1.17):
# 0.1.16:
#   s=()=>{if(o&&n&&typeof navigator<`u`)return Gae({prepared:a,grantId:n,cloudProvider:r,cloudModel:i})}
#   l=()=>o&&n?mX({prepared:a,grantId:n,cloudProvider:r,cloudModel:i}):null
# 0.1.17:
#   l=e.onDevice||c?e.grantId:null,u=l!==null||n===!0,...
#   d=()=>{if(u&&typeof navigator<`u`)return IR({prepared:c,grantId:l,cloudProvider:o,cloudModel:s})}
#   p=()=>u?FR({prepared:c,grantId:l,cloudProvider:o,cloudModel:s}):null
USE_SESSION_GRANT_RE = re.compile(
    rf"({IDENT})=({IDENT})\.onDevice\|\|({IDENT})\?\2\.grantId:null"
)

USE_SESSION_ACQUIRE_RE = re.compile(
    rf"if\(({IDENT})(?:&&({IDENT}))?&&typeof navigator<`u`\)return ({IDENT})\("
    rf"\{{prepared:({IDENT}),grantId:({IDENT}),cloudProvider:({IDENT}),cloudModel:({IDENT})\}}\)"
)

USE_SESSION_SELECT_RE = re.compile(
    rf"\(\)=>({IDENT})(?:&&({IDENT}))?\?({IDENT})\("
    rf"\{{prepared:({IDENT}),grantId:({IDENT}),cloudProvider:({IDENT}),cloudModel:({IDENT})\}}\):null"
)

# Locate sessions map name (fX in 0.1.16, AR in 0.1.17)
SESSIONS_MAP_RE = re.compile(
    rf"function {IDENT}\({IDENT}\)\{{for\(let ({IDENT}) of ({IDENT})\.keys\(\)\)if\({IDENT}\(\1,{IDENT}\)\)return \1;return null\}}"
)


def is_speech_input_bundle(code: str) -> bool:
    """Identify the chunk containing useEnvironmentSpeechInput by content."""
    return bool(DISABLED_EFFECT_RE.search(code) and COMMIT_DRAFT_RE.search(code))


def is_voice_session_bundle(code: str) -> bool:
    """Identify the chunk containing the shared voice session controller by content."""
    return bool(MATCH_FN_RE.search(code) and ACQUIRE_FN_RE.search(code))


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
    session_var = session_match.group(1) or session_match.group(2)
    input_var = session_match.group(4)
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

    use_acq = _match_once(USE_SESSION_ACQUIRE_RE, code, "voice session acquire")
    ready_var, cond_grant_var, acquire_call, prep_var, grant_var, provider_var, model_var = use_acq.groups()
    if cond_grant_var is not None and cond_grant_var != grant_var:
        raise ValueError(
            f"Mismatched grantId in voice session acquire: {cond_grant_var} != {grant_var}"
        )
    acq_cond = f"{ready_var}&&{cond_grant_var}" if cond_grant_var is not None else ready_var
    code = (
        code[: use_acq.start()]
        + f"if({acq_cond}&&typeof navigator<`u`)"
        + f"return {acquire_call}({{prepared:{prep_var},grantId:{grant_var},"
        + f"cloudProvider:{provider_var},cloudModel:{model_var},onDevice:{prep_var}===null}})"
        + code[use_acq.end() :]
    )

    # In 0.1.17+, `l = e.onDevice || c ? e.grantId : null` clears `l` when `prepared`
    # transiently becomes null. Pass `u ? l : e.grantId` to selectVoiceSession so:
    # - when ready (`u` is true), `grantId` matches `acquire` (`l`, including null for raw-audio)
    # - when offline (`u` is false), `e.grantId` selects the preserved voice session
    grant_matches = list(USE_SESSION_GRANT_RE.finditer(code))
    if len(grant_matches) > 1:
        raise ValueError(
            f"Expected at most one voice session grant binding, found {len(grant_matches)}"
        )
    props_var = grant_matches[0].group(2) if len(grant_matches) == 1 else None

    use_sel = _match_once(USE_SESSION_SELECT_RE, code, "voice session select")
    ready_var, cond_grant_var, _, prep_var, grant_var, provider_var, model_var = use_sel.groups()
    if cond_grant_var is not None and cond_grant_var != grant_var:
        raise ValueError(
            f"Mismatched grantId in voice session select: {cond_grant_var} != {grant_var}"
        )
    select_grant_expr = (
        f"{ready_var}?{grant_var}:{props_var}.grantId"
        if (cond_grant_var is None and props_var is not None)
        else grant_var
    )
    code = (
        code[: use_sel.start()]
        + f"()=>selectVoiceSession({sessions_map},"
        + f"{{prepared:{prep_var},grantId:{select_grant_expr},cloudProvider:{provider_var},"
        + f"cloudModel:{model_var},onDevice:{ready_var}&&{prep_var}===null}},{ready_var})"
        + code[use_sel.end() :]
    )
    return code


def patch_voice_reconnect(patch, add_module):
    add_module("voice-reconnect.mjs", "trial-voice-reconnect.mjs")
    patch(
        "voice-speech-input",
        [
            patch_speech_disabled_effect,
            patch_speech_commit_draft,
            patch_speech_available,
        ],
        prefix=SPEECH_IMPORTS,
        matcher=is_speech_input_bundle,
    )
    patch(
        "voice-session-controller",
        [
            patch_collapsible_live_prepared,
            patch_collapsible_session_lifecycle,
        ],
        prefix=COLLAPSIBLE_IMPORTS,
        matcher=is_voice_session_bundle,
    )
