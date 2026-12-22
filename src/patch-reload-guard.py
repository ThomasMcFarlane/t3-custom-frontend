"""Block automatic frontend reloads during active voice input or unsent composer drafts."""

import re

IDENT = r"[A-Za-z_$][\w$]*"

PRELOAD_IMPORTS = (
    'import {guardedReload as trialGuardedReload,getSharedReloadGuard as trialGetSharedReloadGuard}'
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
    """Guard vite:preloadError auto-reloads and install the shared reload guard on boot."""
    match = _match_once(PRELOAD_RELOAD_RE, code, "preload-helper vite:preloadError reload")
    trigger_fn, reload_once_fn, state_var, install_fn, ev_var, payload_var, depth_var, ignored_set, forced_set = (
        match.groups()
    )
    replacement = (
        f"function {trigger_fn}(){{"
        f"const trialRes=trialGuardedReload(()=>({reload_once_fn}()?({state_var}.reloadScheduled=!0,!0):!1),{{reason:`vite:preloadError`}});"
        f"return trialRes.reloaded?Boolean(trialRes.result):trialRes.deferred}}"
        f"function {install_fn}(){{"
        f"trialGetSharedReloadGuard();"
        f"window.addEventListener(`vite:preloadError`,{ev_var}=>{{"
        f"let {payload_var}={ev_var}.payload;"
        f"{depth_var}>0&&typeof {payload_var}==`object`&&{payload_var}?"
        f"setTimeout(()=>{{(!{ignored_set}.has({payload_var})||{forced_set}.has({payload_var}))&&{trigger_fn}()}},0):"
        f"{trigger_fn}()&&{ev_var}.preventDefault()}})}}"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_router_lazy_reload(code: str) -> str:
    """Guard TanStack Router lazy-route chunk reload during voice input or unsent drafts."""
    match = _match_once(ROUTER_RELOAD_RE, code, "TanStack Router lazy-route reload")
    key_var, err_var, should_reload_var, promise_var, comp_var, props_var = match.groups()
    replacement = (
        f"let {key_var}=`tanstack_router_reload:${{{err_var}.message}}`;"
        f"sessionStorage.getItem({key_var})||(sessionStorage.setItem({key_var},`1`),{should_reload_var}=!0)}}}}),{promise_var}),"
        f"{comp_var}=function({props_var}){{"
        f"if({should_reload_var}){{"
        f"const trialRes=trialGuardedReload(()=>{{window.location.reload();return!0}},{{reason:`tanstack-router-reload`}});"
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
