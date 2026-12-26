"""Block automatic frontend reloads during active voice input or unsent composer drafts."""

import re

IDENT = r"[A-Za-z_$][\w$]*"

PRELOAD_IMPORTS = (
    'import {guardedReload as trialGuardedReload,getSharedReloadGuard as trialGetSharedReloadGuard,'
    'allowChunkReload as trialAllowChunkReload}'
    ' from "./reload-guard.mjs";\n'
)

ROUTER_IMPORTS = (
    'import {guardedReload as trialGuardedReload}'
    ' from "./reload-guard.mjs";\n'
)

# preload-helper-*.js:
# function d(){return t()?(i.reloadScheduled=!0,!0):!1}
# function f(){window.addEventListener(`vite:preloadError`,e=>{let t=e.payload;a>0&&typeof t==`object`&&t?setTimeout(()=>{(!o.has(t)||s.has(t))&&d()},0):d()&&e.preventDefault()})}
PRELOAD_RELOAD_RE = re.compile(
    rf"function ({IDENT})\(\)\{{return ({IDENT})\(\)\?\(({IDENT})\.reloadScheduled=!0,!0\):!1\}}"
    rf"function ({IDENT})\(\)\{{window\.addEventListener\(`vite:preloadError`,({IDENT})=>\{{"
    rf"let ({IDENT})=\5\.payload;"
    rf"({IDENT})>0&&typeof \6==`object`&&\6\?"
    rf"setTimeout\(\(\)=>\{{\(!({IDENT})\.has\(\6\)\|\|({IDENT})\.has\(\6\)\)&&\1\(\)\}},0\):"
    rf"\1\(\)&&\5\.preventDefault\(\)\}}\)\}}"
)

# preload-helper-*.js static version guard:
# var e=`t3code:chunk-load-reloaded`;function t(t=()=>window.sessionStorage,n=()=>window.location.reload(),r=`0.1.17-...`){let i;try{let n=t();i=n.getItem(e)===r,i||n.setItem(e,r)}catch{return!1}return!i&&(n(),!0)}
PRELOAD_VERSION_GUARD_RE = re.compile(
    rf"var ({IDENT})=`t3code:chunk-load-reloaded`;"
    rf"function ({IDENT})\(({IDENT})=\(\)=>window\.sessionStorage,({IDENT})=\(\)=>window\.location\.reload\(\),({IDENT})=`[^`]+`\)\{{"
    rf"let ({IDENT});try\{{let ({IDENT})=\3\(\);\6=\7\.getItem\(\1\)===\5,\6\|\|\7\.setItem\(\1,\5\)\}}catch\{{return!1\}}"
    rf"return!\6&&\(\4\(\),!0\)\}}"
)

# preload-helper-*.js vite:preloadError dispatch:
# function i(e){let t=new Event(`vite:preloadError`,{cancelable:!0});if(t.payload=e,window.dispatchEvent(t),!t.defaultPrevented)throw e}
PRELOAD_ERROR_DISPATCH_RE = re.compile(
    rf"function ({IDENT})\(({IDENT})\)\{{"
    rf"let ({IDENT})=new Event\(`vite:preloadError`,\{{cancelable:!0\}}\);"
    rf"if\(\3\.payload=\2,window\.dispatchEvent\(\3\),!\3\.defaultPrevented\)throw \2\}}"
)

# main-*.js (TanStack Router lazy route reload):
# let e=`tanstack_router_reload:${i.message}`;sessionStorage.getItem(e)||(sessionStorage.setItem(e,`1`),a=!0)}}),n),s=function(e){if(a)throw window.location.reload(),new Promise(()=>{});
ROUTER_RELOAD_RE = re.compile(
    rf"let ({IDENT})=`tanstack_router_reload:\$\{{({IDENT})\.message\}}`;"
    rf"sessionStorage\.getItem\(\1\)\|\|\(sessionStorage\.setItem\(\1,`1`\),({IDENT})=!0\)\}}\}}\),({IDENT})\),"
    rf"({IDENT})=function\(({IDENT})\)\{{"
    rf"if\(\3\)throw window\.location\.reload\(\),new Promise\(\(\)=>\{{}}\);"
)


def is_preload_helper_bundle(code: str) -> bool:
    """Identify the chunk containing the vite:preloadError auto-reload handler."""
    return bool(PRELOAD_RELOAD_RE.search(code))


def is_router_reload_bundle(code: str) -> bool:
    """Identify the main bundle containing the TanStack Router lazy-route reload."""
    return bool(ROUTER_RELOAD_RE.search(code))


def _match_once(pattern: re.Pattern[str], code: str, label: str) -> re.Match[str]:
    matches = list(pattern.finditer(code))
    if len(matches) != 1:
        raise ValueError(f"Expected one {label} anchor, found {len(matches)}")
    return matches[0]


def patch_preload_helper_reload(code: str) -> str:
    """Guard vite:preloadError auto-reloads, replace static version key with cooldown, and keep prevented errors pending."""
    ver_match = _match_once(PRELOAD_VERSION_GUARD_RE, code, "preload-helper static version reload guard")
    key_var, fn_name, storage_arg, reload_arg, ver_arg, _flag_var, _store_var = ver_match.groups()
    ver_replacement = (
        f"var {key_var}=`t3code:chunk-load-reloaded`;"
        f"function {fn_name}({storage_arg}=()=>window.sessionStorage,"
        f"{reload_arg}=()=>window.location.reload(),{ver_arg}=``){{"
        f"return trialAllowChunkReload({storage_arg},{reload_arg},{key_var},{{chunkKey:{ver_arg}}})}}"
    )
    code = code[: ver_match.start()] + ver_replacement + code[ver_match.end() :]

    match = _match_once(PRELOAD_RELOAD_RE, code, "preload-helper vite:preloadError reload")
    trigger_fn, reload_once_fn, state_var, install_fn, ev_var, payload_var, depth_var, ignored_set, forced_set = (
        match.groups()
    )
    replacement = (
        f"function {trigger_fn}(trialPayload){{"
        f"const trialRes=trialGuardedReload(()=>({reload_once_fn}(void 0,void 0,trialPayload)?({state_var}.reloadScheduled=!0,!0):!1),{{reason:`vite:preloadError`,autoReload:!1}});"
        f"return Boolean(trialRes.reloaded&&trialRes.result)}}"
        f"function {install_fn}(){{"
        f"trialGetSharedReloadGuard();"
        f"window.addEventListener(`vite:preloadError`,{ev_var}=>{{"
        f"let {payload_var}={ev_var}.payload;"
        f"{depth_var}>0&&typeof {payload_var}==`object`&&{payload_var}?"
        f"setTimeout(()=>{{(!{ignored_set}.has({payload_var})||{forced_set}.has({payload_var}))&&{trigger_fn}({payload_var})}},0):"
        f"{trigger_fn}({payload_var})&&{ev_var}.preventDefault()}})}}"
    )
    code = code[: match.start()] + replacement + code[match.end() :]

    err_match = _match_once(PRELOAD_ERROR_DISPATCH_RE, code, "preload-helper vite:preloadError dispatch")
    err_fn, err_arg, err_ev = err_match.groups()
    err_replacement = (
        f"function {err_fn}({err_arg}){{"
        f"let {err_ev}=new Event(`vite:preloadError`,{{cancelable:!0}});"
        f"if({err_ev}.payload={err_arg},window.dispatchEvent({err_ev}),!{err_ev}.defaultPrevented)throw {err_arg};"
        f"return new Promise(()=>{{}})}}"
    )
    return code[: err_match.start()] + err_replacement + code[err_match.end() :]


def patch_router_lazy_reload(code: str) -> str:
    """Guard TanStack Router lazy-route chunk reload during voice input or unsent drafts."""
    match = _match_once(ROUTER_RELOAD_RE, code, "TanStack Router lazy-route reload")
    key_var, err_var, should_reload_var, promise_var, comp_var, props_var = match.groups()
    replacement = (
        f"let {key_var}=`tanstack_router_reload:${{{err_var}.message}}`;"
        f"sessionStorage.getItem({key_var})||(sessionStorage.setItem({key_var},`1`),{should_reload_var}=!0)}}}}),{promise_var}),"
        f"{comp_var}=function({props_var}){{"
        f"if({should_reload_var}){{"
        f"const trialRes=trialGuardedReload(()=>{{window.location.reload();return!0}},{{reason:`tanstack-router-reload`,autoReload:!1}});"
        f"if(trialRes.reloaded||trialRes.deferred)throw new Promise(()=>{{}});}}"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_reload_guard(patch, add_module):
    add_module("reload-guard.mjs", "reload-guard.mjs")
    add_module("reload-guard.css", "reload-guard.css")
    patch(
        "preload-helper-reload-guard",
        [patch_preload_helper_reload],
        prefix=PRELOAD_IMPORTS,
        matcher=is_preload_helper_bundle,
    )
    patch(
        "router-reload-guard",
        [patch_router_lazy_reload],
        prefix=ROUTER_IMPORTS,
        matcher=is_router_reload_bundle,
    )
