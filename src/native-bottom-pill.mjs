/**
 * Native T3 Bottom Pill UI — 1:1 visual parity with Momento `/embed/pinned-feed`
 * (`task-feed-embed.tsx`, `QuestionList.tsx`, `StructuredApprovalCard.tsx`, `HostApprovalCard.tsx`).
 *
 * - Talks directly to Momento's REST & Fetch-SSE API via `createMomentoApiClient`.
 * - Self-contained DOM/CSS scoping (`data-pill-kind="native"` / `.t3-native-bottom-pill`) so it
 *   stacks cleanly alongside the original Momento iframe pill with zero DOM/CSS/event collision.
 * - Questions tab renders the FULL scrollable list of all open questions simultaneously (no stepper).
 * - Approvals tab renders native T3 host command approvals (`HostApprovalCard` parity with hidden-char
 *   scanner) and Momento structured approvals (including `duration_select` slider + custom duration
 *   input `mo-2qrref`) in the exact Momento monochrome `--ast-*` palette.
 * - Embeds T3's compact native voice dock inline directly right of Approvals and left of the
 *   collapse chevron.
 * - Zero `innerHTML`: all SVG icons and DOM nodes are created via React `jsx(...)`.
 * - Never double-submits questions and never sends duplicate user chat messages into the thread.
 */

import {
  DEFAULT_DURATION_STOPS_SECS,
  buildApprovalAnswerBody,
  buildStructuredAnswers,
  createMomentoApiClient,
  extractHostChatKey,
  filterIssuesByScope,
  filterQuestionsByScope,
  isApprovalQuestion,
  partitionScopedIssues,
  resolveApprovalOptions,
  resolveDurationControlSpec,
  validateQuestionDrafts,
} from "./momento-api-client.mjs";
import {
  executeOpenThreadRequest,
  getHostOpenThreadHandler,
} from "./t3-composer-bridge.mjs";
import {
  getHostApprovalsStore,
} from "./host-approvals.mjs";

export { DEFAULT_DURATION_STOPS_SECS, resolveDurationControlSpec };

const EMPTY_LIST = Object.freeze([]);
const MAX_SETTLED_QUESTION_IDS = 200;
const SETTLED_QUESTION_TTL_MS = 60_000;

export const PILL_TABS = Object.freeze(["own", "waiting", "input", "approval"]);

/* ---- Exact Momento SVG path constants (ProviderIcon.tsx & ModelIcons.tsx) ---- */
const CODEX_PATH = "M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z";
const CLAUDE_PATH = "m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z";
const OPENROUTER_PATH = "M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z";
const OLLAMA_PATH = "M16.361 10.26a.894.894 0 0 0-.558.47l-.072.148.001.207c0 .193.004.217.059.353.076.193.152.312.291.448.24.238.51.3.872.205a.86.86 0 0 0 .517-.436.752.752 0 0 0 .08-.498c-.064-.453-.33-.782-.724-.897a1.06 1.06 0 0 0-.466 0zm-9.203.005c-.305.096-.533.32-.65.639a1.187 1.187 0 0 0-.06.52c.057.309.31.59.598.667.362.095.632.033.872-.205.14-.136.215-.255.291-.448.055-.136.059-.16.059-.353l.001-.207-.072-.148a.894.894 0 0 0-.565-.472 1.02 1.02 0 0 0-.474.007Zm4.184 2c-.131.071-.223.25-.195.383.031.143.157.288.353.407.105.063.112.072.117.136.004.038-.01.146-.029.243-.02.094-.036.194-.036.222.002.074.07.195.143.253.064.052.076.054.255.059.164.005.198.001.264-.03.169-.082.212-.234.15-.525-.052-.243-.042-.28.087-.355.137-.08.281-.219.324-.314a.365.365 0 0 0-.175-.48.394.394 0 0 0-.181-.033c-.126 0-.207.03-.355.124l-.085.053-.053-.032c-.219-.13-.259-.145-.391-.143a.396.396 0 0 0-.193.032zm.39-2.195c-.373.036-.475.05-.654.086-.291.06-.68.195-.951.328-.94.46-1.589 1.226-1.787 2.114-.04.176-.045.234-.045.53 0 .294.005.357.043.524.264 1.16 1.332 2.017 2.714 2.173.3.033 1.596.033 1.896 0 1.11-.125 2.064-.727 2.493-1.571.114-.226.169-.372.22-.602.039-.167.044-.23.044-.523 0-.297-.005-.355-.045-.531-.288-1.29-1.539-2.304-3.072-2.497a6.873 6.873 0 0 0-.855-.031zm.645.937a3.283 3.283 0 0 1 1.44.514c.223.148.537.458.671.662.166.251.26.508.303.82.02.143.01.251-.043.482-.08.345-.332.705-.672.957a3.115 3.115 0 0 1-.689.348c-.382.122-.632.144-1.525.138-.582-.006-.686-.01-.853-.042-.57-.107-1.022-.334-1.35-.68-.264-.28-.385-.535-.45-.946-.03-.192.025-.509.137-.776.136-.326.488-.73.836-.963.403-.269.934-.46 1.422-.512.187-.02.586-.02.773-.002zm-5.503-11a1.653 1.653 0 0 0-.683.298C5.617.74 5.173 1.666 4.985 2.819c-.07.436-.119 1.04-.119 1.503 0 .544.064 1.24.155 1.721.02.107.031.202.023.208a8.12 8.12 0 0 1-.187.152 5.324 5.324 0 0 0-.949 1.02 5.49 5.49 0 0 0-.94 2.339 6.625 6.625 0 0 0-.023 1.357c.091.78.325 1.438.727 2.04l.13.195-.037.064c-.269.452-.498 1.105-.605 1.732-.084.496-.095.629-.095 1.294 0 .67.009.803.088 1.266.095.555.288 1.143.503 1.534.071.128.243.393.264.407.007.003-.014.067-.046.141a7.405 7.405 0 0 0-.548 1.873c-.062.417-.071.552-.071.991 0 .56.031.832.148 1.279L3.42 24h1.478l-.05-.091c-.297-.552-.325-1.575-.068-2.597.117-.472.25-.819.498-1.296l.148-.29v-.177c0-.165-.003-.184-.057-.293a.915.915 0 0 0-.194-.25 1.74 1.74 0 0 1-.385-.543c-.424-.92-.506-2.286-.208-3.451.124-.486.329-.918.544-1.154a.787.787 0 0 0 .223-.531c0-.195-.07-.355-.224-.522a3.136 3.136 0 0 1-.817-1.729c-.14-.96.114-2.005.69-2.834.563-.814 1.353-1.336 2.237-1.475.199-.033.57-.028.776.01.226.04.367.028.512-.041.179-.085.268-.19.374-.431.093-.215.165-.333.36-.576.234-.29.46-.489.822-.729.413-.27.884-.467 1.352-.561.17-.035.25-.04.569-.04.319 0 .398.005.569.04a4.07 4.07 0 0 1 1.914.997c.117.109.398.457.488.602.034.057.095.177.132.267.105.241.195.346.374.43.14.068.286.082.503.045.343-.058.607-.053.943.016 1.144.23 2.14 1.173 2.581 2.437.385 1.108.276 2.267-.296 3.153-.097.15-.193.27-.333.419-.301.322-.301.722-.001 1.053.493.539.801 1.866.708 3.036-.062.772-.26 1.463-.533 1.854a2.096 2.096 0 0 1-.224.258.916.916 0 0 0-.194.25c-.054.109-.057.128-.057.293v.178l.148.29c.248.476.38.823.498 1.295.253 1.008.231 2.01-.059 2.581a.845.845 0 0 0-.044.098c0 .006.329.009.732.009h.73l.02-.074.036-.134c.019-.076.057-.3.088-.516.029-.217.029-1.016 0-1.258-.11-.875-.295-1.57-.597-2.226-.032-.074-.053-.138-.046-.141.008-.005.057-.074.108-.152.376-.569.607-1.284.724-2.228.031-.26.031-1.378 0-1.628-.083-.645-.182-1.082-.348-1.525a6.083 6.083 0 0 0-.329-.7l-.038-.064.131-.194c.402-.604.636-1.262.727-2.04a6.625 6.625 0 0 0-.024-1.358 5.512 5.512 0 0 0-.939-2.339 5.325 5.325 0 0 0-.95-1.02 8.097 8.097 0 0 1-.186-.152.692.692 0 0 1 .023-.208c.208-1.087.201-2.443-.017-3.503-.19-.924-.535-1.658-.98-2.082-.354-.338-.716-.482-1.15-.455-.996.059-1.8 1.205-2.116 3.01a6.805 6.805 0 0 0-.097.726c0 .036-.007.066-.015.066a.96.96 0 0 1-.149-.078A4.857 4.857 0 0 0 12 3.03c-.832 0-1.687.243-2.456.698a.958.958 0 0 1-.148.078c-.008 0-.015-.03-.015-.066a6.71 6.71 0 0 0-.097-.725C8.997 1.392 8.337.319 7.46.048a2.096 2.096 0 0 0-.585-.041Zm.293 1.402c.248.197.523.759.682 1.388.03.113.06.244.069.292.007.047.026.152.041.233.067.365.098.76.102 1.24l.002.475-.12.175-.118.178h-.278c-.324 0-.646.041-.954.124l-.238.06c-.033.007-.038-.003-.057-.144a8.438 8.438 0 0 1 .016-2.323c.124-.788.413-1.501.696-1.711.067-.05.079-.049.157.013zm9.825-.012c.17.126.358.46.498.888.28.854.36 2.028.212 3.145-.019.14-.024.151-.057.144l-.238-.06a3.693 3.693 0 0 0-.954-.124h-.278l-.119-.178-.119-.175.002-.474c.004-.669.066-1.19.214-1.772.157-.623.434-1.185.68-1.382.078-.062.09-.063.159-.012z";
const ANTHROPIC_PATH = "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z";
const ANTIGRAVITY_ICON_DATA_URI = "data:image/png;base64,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";

const CLAUDE_MODEL_RE = /(?:claude|sonnet|opus|haiku|fable)/i;
const CODEX_MODEL_RE = /(?:codex|openai|gpt|\bsol\b|\bastra\b|\bluna\b)/i;
const GEMINI_MODEL_RE = /(?:antigravity|gemini|google|\bagy\b)/i;
const OPENROUTER_RE = /(?:openrouter|open[-_ ]router)/i;
const OLLAMA_RE = /ollama/i;
const ANTHROPIC_RE = /anthropic/i;

const PROVIDER_ALIASES = [
  ["claude", "claude"],
  ["sonnet", "claude"],
  ["opus", "claude"],
  ["haiku", "claude"],
  ["fable", "claude"],
  ["gpt", "openai"],
  ["openai", "openai"],
  ["codex", "openai"],
  ["sol", "openai"],
  ["astra", "openai"],
  ["luna", "openai"],
  ["antigravity", "gemini"],
  ["gemini", "gemini"],
  ["google", "gemini"],
  ["openrouter", "openrouter"],
  ["ollama", "ollama"],
  ["anthropic", "anthropic"],
  ["grok", "grok"],
  ["xai", "grok"],
  ["kimi", "kimi"],
  ["moonshot", "kimi"],
  ["z.ai", "zai"],
  ["zai", "zai"],
  ["glm", "zai"],
  ["qwen", "qwen"],
  ["deepseek", "deepseek"],
  ["mistral", "mistral"],
];

const PALETTE_HUES = [280, 248, 215, 190, 160, 140, 88, 52, 28, 350, 318, 265];

function normalizeProvider(provider, model) {
  const cleanProvider = typeof provider === "string" ? provider.trim() : "";
  const cleanModel = typeof model === "string" ? model.trim() : "";
  if (cleanProvider) {
    if (/(?:claudeagent|claude[-_ ]agent|claude)/i.test(cleanProvider)) return "claude";
    if (/(?:codex|openai)/i.test(cleanProvider)) return "codex";
    if (/(?:antigravity|gemini|google|\bagy\b)/i.test(cleanProvider)) return "antigravity";
    if (OPENROUTER_RE.test(cleanProvider)) return "openrouter";
    if (OLLAMA_RE.test(cleanProvider)) return "ollama";
    if (ANTHROPIC_RE.test(cleanProvider)) return CLAUDE_MODEL_RE.test(cleanModel) ? "claude" : "anthropic";
  }
  if (cleanModel) {
    if (CLAUDE_MODEL_RE.test(cleanModel)) return "claude";
    if (CODEX_MODEL_RE.test(cleanModel)) return "codex";
    if (GEMINI_MODEL_RE.test(cleanModel)) return "antigravity";
    if (OPENROUTER_RE.test(cleanModel)) return "openrouter";
    if (OLLAMA_RE.test(cleanModel)) return "ollama";
    if (ANTHROPIC_RE.test(cleanModel)) return "anthropic";
  }
  return null;
}

function resolveModelProvider(model, provider) {
  const t3Key = normalizeProvider(provider, model);
  if (t3Key === "claude") return "claude";
  if (t3Key === "codex") return "openai";
  if (t3Key === "antigravity") return "gemini";
  if (t3Key === "anthropic") return "anthropic";
  if (t3Key === "openrouter") return "openrouter";
  if (t3Key === "ollama") return "ollama";
  const haystack = `${model ?? ""} ${provider ?? ""}`.toLowerCase().trim();
  if (!haystack) return null;
  for (const [needle, key] of PROVIDER_ALIASES) {
    if (haystack.includes(needle)) return key;
  }
  return null;
}

function deterministicHue(seed) {
  const normalized = String(seed ?? "").trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return PALETTE_HUES[Math.abs(hash) % PALETTE_HUES.length] ?? 280;
}

function buildMonogram(name) {
  const clean = String(name ?? "").trim();
  if (!clean) return "?";
  const parts = clean
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return (parts[0] ?? clean).slice(0, 2).toUpperCase();
}

function sanitizeProjectIconUrl(url) {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://") || trimmed.startsWith("/") || trimmed.startsWith("data:image/")) {
    return trimmed;
  }
  return null;
}

/* ---- Hidden / control character scanner (verbatim from Momento HostApprovalCard.tsx) ---- */
const HIDDEN_OR_CONTROL_CHAR_RE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]$/u;

function isHiddenOrControlChar(code) {
  if (code === 0x000a || code === 0x0009) return false;
  if (code === 0x2800) return true;
  return HIDDEN_OR_CONTROL_CHAR_RE.test(String.fromCodePoint(code));
}

export function scanHiddenChars(text) {
  const str = typeof text === "string" ? text : "";
  const segments = [];
  let hasHiddenChars = false;
  let buffer = "";
  for (const ch of str) {
    const code = ch.codePointAt(0);
    if (code === undefined || !isHiddenOrControlChar(code)) {
      buffer += ch;
      continue;
    }
    hasHiddenChars = true;
    if (buffer.length > 0) {
      segments.push({ kind: "text", value: buffer });
      buffer = "";
    }
    const hex = code.toString(16).toUpperCase().padStart(4, "0");
    const label = `U+${hex}`;
    const token = code === 0x000d ? "[\\r]" : `[${label}]`;
    segments.push({ kind: "hidden", token, code: label });
  }
  if (buffer.length > 0) {
    segments.push({ kind: "text", value: buffer });
  }
  return { hasHiddenChars, segments };
}

function scannedTextToPlainString(scan) {
  if (!scan.hasHiddenChars) {
    return scan.segments[0]?.kind === "text" ? scan.segments[0].value : "";
  }
  return scan.segments.map((seg) => (seg.kind === "text" ? seg.value : seg.token)).join("");
}

function renderScannedText(jsx, scan) {
  if (!scan.hasHiddenChars) {
    return scan.segments[0]?.kind === "text" ? scan.segments[0].value : "";
  }
  return scan.segments.map((seg, idx) =>
    seg.kind === "text"
      ? seg.value
      : jsx("span", {
        className: "mo-host-ap-hidden-char",
        "data-hidden-char": seg.code,
        title: `Hidden or control character ${seg.code}`,
        children: seg.token,
      }, `hc-${idx}`),
  );
}

/* ---- Safe inline React SVG icon helpers (zero innerHTML) ---- */

function renderProviderIcon(jsx, { provider, model, size = 14, className = "" } = {}, key) {
  const k = normalizeProvider(provider, model);
  const baseClass = k ? "mo-provider-icon" : "mo-provider-icon is-fallback";
  const cls = className ? `${baseClass} ${className}` : baseClass;

  if (k === "codex") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "codex",
      width: size,
      height: size,
      preserveAspectRatio: "xMidYMid",
      viewBox: "100 100 411 411",
      fill: "currentColor",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { fillRule: "evenodd", clipRule: "evenodd", d: CODEX_PATH }, "p"),
    }, key);
  }
  if (k === "claude") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "claude",
      width: size,
      height: size,
      preserveAspectRatio: "xMidYMid",
      viewBox: "0 0 256 257",
      fill: "#d97757",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { d: CLAUDE_PATH }, "p"),
    }, key);
  }
  if (k === "antigravity") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "antigravity",
      width: size,
      height: size,
      viewBox: "0 0 128 128",
      fill: "none",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("image", { href: ANTIGRAVITY_ICON_DATA_URI, width: "128", height: "128" }, "img"),
    }, key);
  }
  if (k === "anthropic") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "anthropic",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { d: ANTHROPIC_PATH }, "p"),
    }, key);
  }
  if (k === "openrouter") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "openrouter",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { d: OPENROUTER_PATH }, "p"),
    }, key);
  }
  if (k === "ollama") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "ollama",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { d: OLLAMA_PATH }, "p"),
    }, key);
  }
  return jsx("svg", {
    className: cls,
    "data-provider-icon": "unknown",
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    focusable: "false",
    "aria-hidden": "true",
    children: [
      jsx("circle", { cx: "12", cy: "12", r: "8" }, "c1"),
      jsx("circle", { cx: "12", cy: "12", r: "2.5", fill: "currentColor", stroke: "none" }, "c2"),
    ],
  }, key);
}

function renderModelIcon(jsx, { model, provider, size = 12, className = "" } = {}, key) {
  const t3Key = normalizeProvider(provider, model);
  const resolved = resolveModelProvider(model, provider);
  const cls = className ? `r6-ico ${className}` : "r6-ico";
  if (t3Key !== null) {
    return renderProviderIcon(jsx, { provider, model, size, className: cls }, key);
  }
  if (resolved === "grok") {
    return jsx("svg", {
      className: cls,
      "data-ico": "grok",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      focusable: "false",
      children: jsx("path", {
        d: "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815",
      }, "p"),
    }, key);
  }
  if (resolved === "kimi") {
    return jsx("svg", {
      className: cls,
      "data-ico": "kimi",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      focusable: "false",
      children: [
        jsx("path", { d: "M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z", fill: "#1783FF" }, "p1"),
        jsx("path", { d: "M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" }, "p2"),
      ],
    }, key);
  }
  if (resolved === "zai") {
    return jsx("svg", {
      className: cls,
      "data-ico": "zai",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      focusable: "false",
      children: jsx("path", { d: "M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z" }, "p"),
    }, key);
  }
  if (resolved === "deepseek") {
    return jsx("svg", {
      className: cls,
      "data-ico": "deepseek",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
      focusable: "false",
      children: jsx("path", {
        d: "M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588z",
        fill: "#4D6BFE",
      }, "p"),
    }, key);
  }
  if (resolved === "mistral") {
    return jsx("svg", {
      className: cls,
      "data-ico": "mistral",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
      focusable: "false",
      children: [
        jsx("path", { d: "M3.428 3.4h3.429v3.428H3.428V3.4zm13.714 0h3.43v3.428h-3.43V3.4z", fill: "gold" }, "p1"),
        jsx("path", { d: "M3.428 6.828h6.857v3.429H3.429V6.828zm10.286 0h6.857v3.429h-6.857V6.828z", fill: "#FFAF00" }, "p2"),
        jsx("path", { d: "M3.428 10.258h17.144v3.428H3.428v-3.428z", fill: "#FF8205" }, "p3"),
        jsx("path", { d: "M3.428 13.686h3.429v3.428H3.428v-3.428zm6.858 0h3.429v3.428h-3.429v-3.428zm6.856 0h3.43v3.428h-3.43v-3.428z", fill: "#FA500F" }, "p4"),
        jsx("path", { d: "M0 17.114h10.286v3.429H0v-3.429zm13.714 0H24v3.429H13.714v-3.429z", fill: "#E10500" }, "p5"),
      ],
    }, key);
  }
  return jsx("svg", {
    className: cls,
    "data-ico": "agent",
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("path", { d: "M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.4l-1.9-5.3L5 10.2l5.1-1.9L12 3z" }, "p1"),
      jsx("path", { d: "M18.5 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z" }, "p2"),
    ],
  }, key);
}

function renderRunIcon(jsx, className = "c-green", key = "run-ico") {
  return jsx("svg", {
    className,
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M5 8l4 4-4 4M12 16h7" }, "p"),
  }, key);
}

function renderStepDoneIcon(jsx, key = "done-ico") {
  return jsx("svg", {
    width: "12",
    height: "12",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2.2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M5 12.5l4.5 4.5L19 7.5" }, "p"),
  }, key);
}

function renderStepPlanIcon(jsx, key = "plan-ico") {
  return jsx("svg", {
    width: "12",
    height: "12",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" }, "p"),
  }, key);
}

function renderClockIcon(jsx, key = "clk-ico") {
  return jsx("svg", {
    className: "c-muted",
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("circle", { cx: "12", cy: "12", r: "8" }, "c"),
      jsx("path", { d: "M12 8v4l2.5 2" }, "p"),
    ],
  }, key);
}

function renderQuestionIcon(jsx, key = "q-ico") {
  return jsx("svg", {
    className: "c-blue",
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("circle", { cx: "12", cy: "12", r: "9" }, "c1"),
      jsx("path", { d: "M9.5 9.2a2.5 2.5 0 0 1 4.8.8c0 1.6-2.3 2-2.3 3.2" }, "p"),
      jsx("circle", { cx: "12", cy: "17", r: ".6", fill: "currentColor" }, "c2"),
    ],
  }, key);
}

function renderApprovalIcon(jsx, key = "ap-ico") {
  return jsx("svg", {
    className: "c-amber",
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("path", { d: "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" }, "p1"),
      jsx("path", { d: "M12 8.5v4" }, "p2"),
      jsx("circle", { cx: "12", cy: "15.5", r: ".6", fill: "currentColor" }, "c"),
    ],
  }, key);
}

function renderCheckIcon(jsx, key = "chk-ico") {
  return jsx("svg", {
    width: "9",
    height: "9",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "3.2",
    strokeLinecap: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M5 12.5l4.5 4.5L19 7.5" }, "p"),
  }, key);
}

function renderDownChevIcon(jsx, key = "chev-ico") {
  return jsx("svg", {
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M6 9l6 6 6-6" }, "p"),
  }, key);
}

function renderPaperclipIcon(jsx, key = "clip-ico") {
  return jsx("svg", {
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", {
      d: "M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48",
    }, "p"),
  }, key);
}

function renderComposerMicIcon(jsx, key = "mic-ico") {
  return jsx("svg", {
    width: "18",
    height: "18",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("path", { d: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" }, "p1"),
      jsx("path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }, "p2"),
      jsx("path", { d: "M12 19v3" }, "p3"),
    ],
  }, key);
}

function renderMomentoIcon(jsx, key = "mo-ico") {
  return jsx("svg", {
    className: "mo-link-svg",
    viewBox: "0 0 64 64",
    width: "14",
    height: "14",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("rect", { width: "64", height: "64", rx: "14", fill: "#0E0F1A" }, "bg"),
      jsx("g", {
        transform: "translate(6 6.4) scale(.8)",
        children: [
          jsx("path", {
            d: "M48 29 L31 12 L11 32 L31 52 L48 35",
            fill: "none",
            stroke: "#F4F2EC",
            strokeWidth: "6",
            strokeLinecap: "round",
            strokeLinejoin: "round",
          }, "p"),
          jsx("circle", { cx: "31", cy: "12", r: "8", fill: "#F4F2EC" }, "c1"),
          jsx("circle", { cx: "11", cy: "32", r: "8", fill: "#F4F2EC" }, "c2"),
          jsx("circle", { cx: "31", cy: "52", r: "8", fill: "#F4F2EC" }, "c3"),
          jsx("circle", { cx: "50", cy: "32", r: "12", fill: "#FF5C39" }, "c4"),
        ],
      }, "g"),
    ],
  }, key);
}

function renderT3Icon(jsx, key = "t3-ico") {
  return jsx("svg", {
    className: "mo-link-svg",
    viewBox: "0 0 16 16",
    width: "14",
    height: "14",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", {
      d: "M2.25 4.25h5.25M4.875 4.25v7.5M9.25 4.75c.6-.55 1.4-.8 2.2-.8 1.25 0 2.15.65 2.15 1.65 0 .85-.55 1.4-1.35 1.65.95.2 1.55.85 1.55 1.8 0 1.2-1 2.05-2.45 2.05-.9 0-1.7-.3-2.25-.9",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "1.65",
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }, "p"),
  }, key);
}

function renderActiveAgentRing(jsx, { model, provider, paused = false } = {}, key = "ring") {
  return jsx("span", {
    className: paused ? "ast-ring is-paused" : "ast-ring",
    "aria-hidden": "true",
    children: [
      jsx("svg", {
        className: "ast-ring-svg",
        viewBox: "0 0 22 22",
        width: "22",
        height: "22",
        children: [
          jsx("circle", { className: "ast-ring-track", cx: "11", cy: "11", r: "10", fill: "none", strokeWidth: "1.5" }, "tr"),
          jsx("circle", {
            className: "ast-ring-arc",
            cx: "11",
            cy: "11",
            r: "10",
            fill: "none",
            strokeWidth: "1.5",
            strokeLinecap: "round",
            strokeDasharray: "16 48",
          }, "arc"),
        ],
      }, "svg"),
      jsx("span", {
        className: "ast-ring-mark",
        children: renderModelIcon(jsx, { model, provider, size: 12 }, "ico"),
      }, "mark"),
    ],
  }, key);
}

function renderProjectIcon(jsx, { projectKey, iconUrl = null, size = "xs", className = "ast-project-icon" } = {}, key = "proj-ico") {
  const cleanKey = typeof projectKey === "string" ? projectKey.trim() : "";
  const safeUrl = sanitizeProjectIconUrl(iconUrl);
  const shortName = formatShortProject(cleanKey) || cleanKey;
  const hue = deterministicHue(`project:${cleanKey}`);
  return jsx("span", {
    className: `entity-icon entity-icon-project entity-icon-${size}${safeUrl ? " has-image" : ""}${className ? ` ${className}` : ""}`,
    style: safeUrl ? undefined : { "--badge-hue": String(hue) },
    "aria-hidden": "true",
    children: safeUrl
      ? jsx("img", { src: safeUrl, alt: "", loading: "lazy" }, "img")
      : jsx("span", { className: "entity-icon-glyph", children: buildMonogram(shortName) }, "glyph"),
  }, key);
}

function renderMetaProjectLine(jsx, {
  projectKey,
  projectName = null,
  iconUrl = null,
  threadTitle = null,
  extraMeta = null,
  className = "",
  projectNameScan = null,
  projectTooltipScan = null,
  threadTitleScan = null,
} = {}, key = "meta-line") {
  const cleanProject = typeof projectKey === "string" && projectKey.trim() ? projectKey.trim() : null;
  const cleanProjectName = typeof projectName === "string" && projectName.trim() ? projectName.trim() : null;
  const fullProjectLabel = cleanProjectName || cleanProject;
  const displayProjectLabel = cleanProjectName && cleanProjectName !== cleanProject
    ? cleanProjectName
    : (cleanProject ? (formatShortProject(cleanProject) ?? cleanProject) : cleanProjectName);
  const cleanThread = typeof threadTitle === "string" && threadTitle.trim() ? threadTitle.trim() : null;
  const cleanExtra = typeof extraMeta === "string" && extraMeta.trim() ? extraMeta.trim() : null;
  if (!fullProjectLabel && !cleanThread && !cleanExtra && !projectNameScan && !threadTitleScan) return null;
  const parts = [cleanThread, cleanExtra].filter(Boolean);
  const hasProject = Boolean(fullProjectLabel || projectNameScan);
  const hasRightText = Boolean(threadTitleScan || parts.length > 0);
  const projectLabelContent = projectNameScan
    ? renderScannedText(jsx, projectNameScan)
    : displayProjectLabel;
  const projectTooltip = projectTooltipScan
    ? scannedTextToPlainString(projectTooltipScan)
    : (projectNameScan ? scannedTextToPlainString(projectNameScan) : fullProjectLabel);
  const threadContent = threadTitleScan
    ? (cleanExtra ? [...(Array.isArray(renderScannedText(jsx, threadTitleScan)) ? renderScannedText(jsx, threadTitleScan) : [renderScannedText(jsx, threadTitleScan)]), ` · ${cleanExtra}`] : renderScannedText(jsx, threadTitleScan))
    : parts.join(" · ");
  const threadTooltip = threadTitleScan
    ? (cleanExtra ? `${scannedTextToPlainString(threadTitleScan)} · ${cleanExtra}` : scannedTextToPlainString(threadTitleScan))
    : parts.join(" · ");
  return jsx("span", {
    className: className ? `ast-meta-line ${className}` : "ast-meta-line",
    children: [
      ...(hasProject
        ? [jsx("span", {
          className: "ast-meta-project",
          children: [
            renderProjectIcon(jsx, { projectKey: cleanProject ?? fullProjectLabel ?? "", iconUrl }, "pico"),
            ...(projectLabelContent
              ? [jsx("span", { className: "ast-meta-project-name", title: projectTooltip, children: projectLabelContent }, "pname")]
              : []),
          ],
        }, "proj")]
        : []),
      ...(hasProject && hasRightText
        ? [jsx("span", { className: "ast-meta-sep", "aria-hidden": "true", children: "·" }, "sep")]
        : []),
      ...(hasRightText
        ? [jsx("span", { className: `ast-meta-thread${threadTitleScan ? " mo-host-ap-thread" : ""}`, title: threadTooltip, children: threadContent }, "thr")]
        : []),
    ],
  }, key);
}

function renderRowIconLinks(jsx, { momentoHref = null, momentoLabel = "Open in Momento", threadTarget = null, t3Label = "Open thread in T3", onOpenThread } = {}, key = "links") {
  if (!momentoHref && !threadTarget) return null;
  return jsx("span", {
    className: "mo-row-links",
    children: [
      ...(momentoHref
        ? [jsx("a", {
          className: "mo-icon-link mo-icon-link-momento",
          href: momentoHref,
          target: "_blank",
          rel: "noopener noreferrer",
          "aria-label": momentoLabel,
          title: momentoLabel,
          onClick: (event) => { event?.stopPropagation?.(); },
          children: renderMomentoIcon(jsx, "mo"),
        }, "mo-link")]
        : []),
      ...(threadTarget
        ? [jsx("button", {
          type: "button",
          className: "mo-icon-link mo-icon-link-t3",
          "data-t3-pill-open-thread": "true",
          "aria-label": t3Label,
          title: t3Label,
          onClick: (event) => onOpenThread?.(threadTarget, event),
          children: renderT3Icon(jsx, "t3"),
        }, "t3-link")]
        : []),
    ],
  }, key);
}

/* ---- Duration helpers (mo-2qrref preserved 100%) ---- */

function formatDurationSecs(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return null;
  if (secs % 86400 === 0) return `${secs / 86400}d`;
  if (secs % 3600 === 0) return `${secs / 3600}h`;
  if (secs % 60 === 0) return `${secs / 60}m`;
  return `${secs}s`;
}

export function formatDurationLabel(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return "";
  const rounded = Math.round(secs);
  if (!Number.isSafeInteger(rounded) || rounded <= 0) return "";
  if (rounded < 60) return `${rounded} sec`;
  if (rounded < 3600) {
    const m = Math.floor(rounded / 60);
    const s = rounded % 60;
    return s === 0 ? `${m} min` : `${m}m ${s}s`;
  }
  if (rounded === 86400) return "24 hr";
  if (rounded < 86400) {
    if (rounded % 3600 === 0) return `${rounded / 3600} hr`;
    if (rounded % 1800 === 0) return `${rounded / 3600} hr`;
    const h = Math.floor(rounded / 3600);
    const rem = rounded % 3600;
    const m = Math.floor(rem / 60);
    const s = rem % 60;
    if (s === 0) return m > 0 ? `${h}h ${m}m` : `${h} hr`;
    return m > 0 ? `${h}h ${m}m ${s}s` : `${h}h ${s}s`;
  }
  if (rounded % 86400 === 0) return `${rounded / 86400}d`;
  if (rounded % 3600 === 0) return `${rounded / 3600} hr`;
  const d = Math.floor(rounded / 86400);
  const remAfterDay = rounded % 86400;
  const h = Math.floor(remAfterDay / 3600);
  const remAfterHour = remAfterDay % 3600;
  const m = Math.floor(remAfterHour / 60);
  const s = remAfterHour % 60;
  const parts = [`${d}d`];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0) parts.push(`${s}s`);
  return parts.join(" ");
}

export function formatDurationInput(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return "";
  const rounded = Math.round(secs);
  if (rounded > 86400 && rounded % 86400 === 0) return `${rounded / 86400}d`;
  if (rounded === 86400) return "24h";
  if (rounded >= 3600 && rounded % 3600 === 0) return `${rounded / 3600}h`;
  if (rounded >= 60 && rounded % 60 === 0) return `${rounded / 60}m`;
  return `${rounded}s`;
}

function durationUnitMultiplier(unitRaw) {
  if (unitRaw === "s" || unitRaw.startsWith("sec")) return 1;
  if (unitRaw === "m" || unitRaw.startsWith("min")) return 60;
  if (unitRaw === "h" || unitRaw.startsWith("hr") || unitRaw.startsWith("hour")) return 3600;
  if (unitRaw === "d" || unitRaw.startsWith("day")) return 86400;
  return 60;
}

const DURATION_BARE_NUM_RE = /^(\d+(?:\.\d+)?)$/;
const DURATION_COMPOUND_RE = /^(?:\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\s*)+$/i;
const DURATION_TOKEN_RE = /(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)/gi;

export function parseCustomDurationInput(raw, {
  minSecs = 60,
  maxSecs = null,
  allowCustom = true,
  allowedSecs = null,
} = {}) {
  const str = typeof raw === "string" ? raw.trim() : (typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "");
  if (!str) {
    return { ok: false, error: "Enter a duration (e.g. 30, 90m, 2h, 1d)." };
  }

  let totalRawSecs = 0;
  const bareMatch = str.match(DURATION_BARE_NUM_RE);
  if (bareMatch) {
    const value = Number.parseFloat(bareMatch[1]);
    if (value === 0) return { ok: false, error: "Duration must be greater than 0." };
    if (!Number.isFinite(value)) return { ok: false, error: "Duration is out of range." };
    totalRawSecs = value * 60;
  } else if (DURATION_COMPOUND_RE.test(str)) {
    let sawToken = false;
    let sawPositive = false;
    DURATION_TOKEN_RE.lastIndex = 0;
    let token;
    while ((token = DURATION_TOKEN_RE.exec(str)) !== null) {
      sawToken = true;
      const value = Number.parseFloat(token[1]);
      if (!Number.isFinite(value)) return { ok: false, error: "Duration is out of range." };
      if (value < 0) return { ok: false, error: "Duration must be greater than 0." };
      if (value > 0) sawPositive = true;
      totalRawSecs += value * durationUnitMultiplier(token[2].toLowerCase());
      if (!Number.isFinite(totalRawSecs)) return { ok: false, error: "Duration is out of range." };
    }
    if (!sawToken) return { ok: false, error: "Invalid duration. Use e.g. 45, 90m, 2h 30m, or 1d." };
    if (!sawPositive) return { ok: false, error: "Duration must be greater than 0." };
  } else {
    return { ok: false, error: "Invalid duration. Use e.g. 45, 90m, 2h 30m, or 1d." };
  }

  if (!Number.isFinite(totalRawSecs)) return { ok: false, error: "Duration is out of range." };
  const secs = Math.round(totalRawSecs);
  if (!Number.isSafeInteger(secs)) return { ok: false, error: "Duration is out of range." };
  if (secs <= 0) return { ok: false, error: "Duration must be greater than 0." };
  if (typeof minSecs === "number" && Number.isFinite(minSecs) && minSecs > 0 && secs < minSecs) {
    return { ok: false, error: `Minimum duration is ${formatDurationLabel(minSecs)}.` };
  }
  if (typeof maxSecs === "number" && Number.isFinite(maxSecs) && maxSecs > 0 && secs > maxSecs) {
    return { ok: false, error: `Maximum duration is ${formatDurationLabel(maxSecs)}.` };
  }
  if (allowCustom === false && Array.isArray(allowedSecs) && allowedSecs.length > 0 && !allowedSecs.includes(secs)) {
    return { ok: false, error: "Select one of the allowed duration options." };
  }
  return { ok: true, secs };
}

export function validateDurationValue(secs, spec) {
  if (!spec) return null;
  if (typeof secs !== "number" || !Number.isFinite(secs) || !Number.isSafeInteger(secs) || secs <= 0) {
    return "Duration must be a positive whole number of seconds.";
  }
  if (typeof spec.minSecs === "number" && Number.isFinite(spec.minSecs) && spec.minSecs > 0 && secs < spec.minSecs) {
    return `Minimum duration is ${formatDurationLabel(spec.minSecs)}.`;
  }
  if (typeof spec.maxSecs === "number" && Number.isFinite(spec.maxSecs) && spec.maxSecs > 0 && secs > spec.maxSecs) {
    return `Maximum duration is ${formatDurationLabel(spec.maxSecs)}.`;
  }
  if (!spec.allowCustom && Array.isArray(spec.stops) && spec.stops.length > 0 && !spec.stops.includes(secs)) {
    return "Select one of the allowed duration options.";
  }
  return null;
}

export function nearestStopIndex(stops, secs) {
  if (!Array.isArray(stops) || stops.length === 0) return 0;
  let bestIdx = 0;
  let bestDiff = Math.abs(stops[0] - secs);
  for (let i = 1; i < stops.length; i += 1) {
    const diff = Math.abs(stops[i] - secs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function getDurationControl(approval) {
  if (!approval || !Array.isArray(approval.controls)) return null;
  for (const control of approval.controls) {
    if (control?.type === "duration_select") return control;
  }
  return null;
}

function formatBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  if (bytes >= gib) return `${(bytes / gib).toFixed(bytes % gib === 0 ? 0 : 1)} GiB`;
  if (bytes >= mib) return `${(bytes / mib).toFixed(bytes % mib === 0 ? 0 : 1)} MiB`;
  return `${bytes} B`;
}

function formatApprovalFieldValue(val) {
  if (val == null) return null;
  if (typeof val === "string") return val.trim() || null;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    const parts = val.map((item) => formatApprovalFieldValue(item)).filter(Boolean);
    return parts.length > 0 ? parts.join(", ") : null;
  }
  if (typeof val === "object") {
    const parts = [];
    for (const [k, v] of Object.entries(val)) {
      const formatted = formatApprovalFieldValue(v);
      if (formatted) parts.push(`${k}: ${formatted}`);
    }
    return parts.length > 0 ? parts.join(" · ") : null;
  }
  return null;
}

function formatCpuLabel(milli) {
  if (typeof milli !== "number" || !Number.isFinite(milli) || milli <= 0) return null;
  if (milli >= 1000 && milli % 1000 === 0) return `${milli / 1000} ${milli === 1000 ? "core" : "cores"}`;
  if (milli >= 1000) return `${(milli / 1000).toFixed(1)} cores`;
  return `${Math.round(milli)}m`;
}

function isOpaqueThreadId(val) {
  if (typeof val !== "string") return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
    || /^(?:hq\d*|eu\d*):[0-9a-f-]{16,}$/i.test(trimmed)
    || /^mcp:launch:[0-9a-f]{16,}$/i.test(trimmed);
}

function formatDetailKey(key) {
  const cleaned = String(key ?? "").replace(/[_-]+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function summariseApprovalSubject(subject) {
  if (!subject) return EMPTY_LIST;
  if (typeof subject === "string") {
    const trimmed = subject.trim();
    return trimmed ? [{ label: "Subject", value: trimmed }] : EMPTY_LIST;
  }
  if (typeof subject !== "object") return EMPTY_LIST;
  const rows = [];
  const used = new Set(["kind"]);
  const push = (key, label) => {
    used.add(key);
    const val = formatApprovalFieldValue(subject[key]);
    if (val) rows.push({ label, value: val });
  };
  push("node", "Node");
  push("host", "Host");
  push("pod", "Pod");
  push("namespace", "Namespace");
  push("unit", "Unit");
  push("session_id", "Session");
  for (const [k, v] of Object.entries(subject)) {
    if (used.has(k)) continue;
    const formatted = formatApprovalFieldValue(v);
    if (formatted) rows.push({ label: formatDetailKey(k), value: formatted });
  }
  return rows;
}

function summariseApprovalTarget(target) {
  if (!target) return EMPTY_LIST;
  if (typeof target === "string") {
    const trimmed = target.trim();
    return trimmed ? [{ label: "Target", value: trimmed }] : EMPTY_LIST;
  }
  if (typeof target !== "object") return EMPTY_LIST;
  const rows = [];
  const used = new Set();
  const push = (key, label, formatter = formatApprovalFieldValue) => {
    used.add(key);
    const val = formatter(target[key]);
    if (val) rows.push({ label, value: val });
  };
  push("host", "Host");
  push("hosts", "Hosts");
  push("node", "Node");
  push("service", "Service");
  push("resource", "Resource");
  push("memory_bytes", "Memory", formatBytes);
  push("cpu_milli", "CPU", formatCpuLabel);
  push("secret_name", "Secret");
  push("secret", "Secret");
  push("scope", "Scope");
  push("action", "Action");
  for (const [k, v] of Object.entries(target)) {
    if (used.has(k)) continue;
    const formatted = formatApprovalFieldValue(v);
    if (formatted) rows.push({ label: formatDetailKey(k), value: formatted });
  }
  return rows;
}

function extractApprovalDetails(approval, askedBy = null) {
  if (!approval || typeof approval !== "object") return EMPTY_LIST;
  const rows = [];
  const cleanAskedBy = typeof askedBy === "string" && askedBy.trim() && !isOpaqueThreadId(askedBy)
    ? askedBy.trim()
    : null;
  if (cleanAskedBy) {
    rows.push({ label: "Asked by", value: cleanAskedBy });
  }
  rows.push(...summariseApprovalSubject(approval.subject));
  rows.push(...summariseApprovalTarget(approval.target));
  return rows;
}

function extractHostApprovalDetails(approval) {
  if (!approval || typeof approval !== "object") return EMPTY_LIST;
  const rows = [];
  const pushRow = (label, value, mono = false) => {
    const formatted = formatApprovalFieldValue(value);
    if (formatted) rows.push({ label, value: formatted, ...(mono ? { mono: true } : {}) });
  };
  if (approval.appName && approval.appName !== approval.title) {
    pushRow("App", approval.appName);
  }
  if (approval.fullAccessOverride) {
    pushRow("Access", "Full-access override");
  }
  return rows;
}

const DEFAULT_HOST_DECISION_META = Object.freeze({
  accept: { label: "Approve", variant: "primary", order: 0 },
  acceptForSession: { label: "This session", variant: "secondary", order: 1 },
  acceptAlways: { label: "Always", variant: "secondary", order: 2 },
  decline: { label: "Deny", variant: "danger", order: 3 },
  cancel: { label: "Cancel", variant: "danger", order: 4 },
});

function resolveHostApprovalActions(item) {
  const fromOptions = Array.isArray(item?.options) && item.options.length > 0
    ? item.options
      .filter((opt) => opt && typeof opt.decision === "string" && opt.decision.trim())
      .map((opt) => {
        const decision = opt.decision.trim();
        const meta = DEFAULT_HOST_DECISION_META[decision] ?? { label: decision, variant: "secondary", order: 9 };
        const label = typeof opt.label === "string" && opt.label.trim() ? opt.label.trim() : meta.label;
        const scope = typeof opt.scope === "string" && opt.scope.trim() ? opt.scope.trim() : null;
        const warning = typeof opt.warning === "string" && opt.warning.trim() ? opt.warning.trim() : null;
        return { decision, label, variant: meta.variant, order: meta.order, scope, warning };
      })
    : [];

  if (fromOptions.length > 0) {
    return fromOptions.sort((a, b) => a.order - b.order);
  }

  const rawDecisions = Array.isArray(item?.decisions) && item.decisions.length > 0
    ? item.decisions
    : ["accept", ...(item?.allowSession ? ["acceptForSession"] : []), "decline"];

  const seen = new Set();
  const resolved = [];
  for (const raw of rawDecisions) {
    if (typeof raw !== "string") continue;
    const decision = raw.trim();
    if (!decision || seen.has(decision)) continue;
    seen.add(decision);
    const meta = DEFAULT_HOST_DECISION_META[decision] ?? { label: decision, variant: "secondary", order: 9 };
    resolved.push({ decision, label: meta.label, variant: meta.variant, order: meta.order, scope: null, warning: null });
  }
  return resolved.sort((a, b) => a.order - b.order);
}

function formatHostApprovalKindBadge(requestKind) {
  const labels = {
    command: "Command Approval",
    "file-change": "File Approval",
    "file-read": "Read Approval",
    permission: "Permission Approval",
    "mcp-elicitation": "App Approval",
  };
  return labels[requestKind] ?? "Host approval";
}

const APPROVAL_ACTION_LABELS = Object.freeze({
  pod_raise: "Pod raise",
  host_raise: "Host raise",
  ssh_lease: "SSH lease",
  access_grant: "Access grant",
  secret_request: "Secret request",
});

const GRANT_SCOPE_LABELS = Object.freeze({
  one_shot: "One-shot",
  same_thread: "Same thread",
  thread_tree: "Thread tree",
});

export function formatActionBadge(action) {
  if (typeof action !== "string" || !action.trim()) return "Approval";
  const key = action.trim();
  if (APPROVAL_ACTION_LABELS[key]) return APPROVAL_ACTION_LABELS[key];
  const cleaned = key.replace(/[._-]+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatGrantScope(scope) {
  if (typeof scope !== "string" || !scope.trim()) return null;
  const key = scope.trim();
  if (GRANT_SCOPE_LABELS[key]) return GRANT_SCOPE_LABELS[key];
  const cleaned = key.replace(/[._-]+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatExpiryCountdown(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) {
    return { label: "No expiry", expired: false, urgent: false, remainingMs: null };
  }
  const expiresMs = typeof expiresAt === "number" ? expiresAt : Date.parse(String(expiresAt));
  if (!Number.isFinite(expiresMs)) {
    return { label: "No expiry", expired: false, urgent: false, remainingMs: null };
  }
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return { label: "Expired", expired: true, urgent: false, remainingMs: 0 };
  }
  const totalSecs = Math.ceil(remainingMs / 1000);
  const urgent = remainingMs <= 120_000;
  if (totalSecs < 60) {
    return { label: `Expires in ${totalSecs}s`, expired: false, urgent, remainingMs };
  }
  if (totalSecs < 3600) {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return {
      label: secs > 0 ? `Expires in ${mins}m ${secs}s` : `Expires in ${mins}m`,
      expired: false,
      urgent,
      remainingMs,
    };
  }
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  return {
    label: mins > 0 ? `Expires in ${hours}h ${mins}m` : `Expires in ${hours}h`,
    expired: false,
    urgent: false,
    remainingMs,
  };
}

function buildPlanSegments(doneCount, totalCount, progressFallback) {
  if (totalCount > 0) {
    const segCount = Math.max(1, Math.min(8, totalCount));
    const doneSegs = totalCount <= 8 ? doneCount : Math.round((doneCount / totalCount) * segCount);
    return Array.from({ length: segCount }, (_, idx) => idx < doneSegs);
  }
  const pct = typeof progressFallback === "number" && Number.isFinite(progressFallback)
    ? Math.max(0, Math.min(100, progressFallback))
    : 50;
  const doneSegs = Math.max(0, Math.min(4, Math.round((pct / 100) * 4)));
  return Array.from({ length: 4 }, (_, idx) => idx < doneSegs);
}

function waitingBarsForProgress(progress) {
  const total = 6;
  const pct = typeof progress === "number" && Number.isFinite(progress)
    ? Math.max(0, Math.min(100, progress))
    : 50;
  const onCount = Math.max(1, Math.min(total, Math.round((pct / 100) * total)));
  return Array.from({ length: total }, (_, idx) => idx < onCount);
}

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86_400;
const SECONDS_PER_WEEK = 604_800;
const SECONDS_PER_MONTH = 2_592_000;
const SECONDS_PER_YEAR = 31_536_000;

export function formatElapsedClock(startedAt, nowMs = Date.now()) {
  if (!startedAt) return null;
  const ms = typeof startedAt === "number" ? startedAt : Date.parse(String(startedAt));
  if (!Number.isFinite(ms)) return null;
  const spanMs = Math.max(0, nowMs - ms);
  const totalSeconds = Math.floor(spanMs / 1000);
  if (totalSeconds < SECONDS_PER_MINUTE) {
    return `${totalSeconds}s`;
  }
  if (totalSeconds < SECONDS_PER_HOUR) {
    const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
    const seconds = totalSeconds % SECONDS_PER_MINUTE;
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  if (totalSeconds < SECONDS_PER_DAY) {
    const hours = Math.floor(totalSeconds / SECONDS_PER_HOUR);
    const minutes = Math.floor((totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  if (totalSeconds < SECONDS_PER_WEEK) {
    const days = Math.floor(totalSeconds / SECONDS_PER_DAY);
    const hours = Math.floor((totalSeconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (totalSeconds < SECONDS_PER_MONTH) {
    const weeks = Math.floor(totalSeconds / SECONDS_PER_WEEK);
    const days = Math.floor((totalSeconds % SECONDS_PER_WEEK) / SECONDS_PER_DAY);
    return days > 0 ? `${weeks}w ${days}d` : `${weeks}w`;
  }
  if (totalSeconds < SECONDS_PER_YEAR) {
    const rawMonths = Math.floor(totalSeconds / SECONDS_PER_MONTH);
    if (rawMonths >= 12) return "11mo 4w";
    const weeks = Math.floor((totalSeconds % SECONDS_PER_MONTH) / SECONDS_PER_WEEK);
    return weeks > 0 ? `${rawMonths}mo ${weeks}w` : `${rawMonths}mo`;
  }
  const years = Math.floor(totalSeconds / SECONDS_PER_YEAR);
  const months = Math.min(11, Math.floor((totalSeconds % SECONDS_PER_YEAR) / SECONDS_PER_MONTH));
  return months > 0 ? `${years}y ${months}mo` : `${years}y`;
}

function shallowEqualArray(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const clientCache = new Map();

export function getSharedMomentoApiClient(origin, options = {}) {
  const key = String(origin ?? "").trim();
  if (!key) return null;
  if (!clientCache.has(key)) {
    clientCache.set(key, createMomentoApiClient({ origin: key, ...options }));
  }
  return clientCache.get(key);
}

export function clearSharedMomentoApiClients() {
  clientCache.clear();
}

function createInitialDrafts(question) {
  const drafts = {};
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  for (const prompt of prompts) {
    if (prompt && typeof prompt.id === "string") {
      drafts[prompt.id] = { selectedOptionIds: [], freeText: "" };
    }
  }
  return drafts;
}

function formatShortProject(projectKey) {
  if (typeof projectKey !== "string" || !projectKey.trim()) return null;
  const trimmed = projectKey.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : trimmed;
}

function resolveQuestionThreadTarget(question) {
  if (!question || typeof question !== "object") return null;
  const hostChatKey = extractHostChatKey(question);
  const threadKey = typeof question.thread_key === "string" && question.thread_key.trim()
    ? question.thread_key.trim()
    : null;
  const href = typeof question.thread_link === "string" && question.thread_link.trim()
    ? question.thread_link.trim()
    : null;
  if (!hostChatKey && !threadKey && !href) return null;
  return {
    ...(hostChatKey ? { chatKey: hostChatKey } : {}),
    ...(threadKey ? { threadKey } : {}),
    ...(href ? { href } : {}),
  };
}

function resolveQuestionThreadLabel(question, threadTitles = {}) {
  const hostChatKey = extractHostChatKey(question);
  const threadKey = typeof question?.thread_key === "string" ? question.thread_key.trim() : "";
  if (hostChatKey && threadTitles?.[hostChatKey]) return threadTitles[hostChatKey];
  if (threadKey && threadTitles?.[threadKey]) return threadTitles[threadKey];
  if (typeof question?.thread_title === "string" && question.thread_title.trim()) {
    return question.thread_title.trim();
  }
  if (typeof question?.asked_by === "string" && question.asked_by.trim()) {
    return question.asked_by.trim();
  }
  return null;
}

function buildCanonicalQuestionUrl(momentoOrigin, questionId) {
  if (!momentoOrigin || !questionId) return null;
  try {
    return `${String(momentoOrigin).replace(/\/+$/, "")}/questions/${encodeURIComponent(questionId)}`;
  } catch {
    return null;
  }
}

export function buildCanonicalIssueUrl(momentoOrigin, projectKey, issueId) {
  if (!momentoOrigin || !projectKey || !issueId) return null;
  try {
    const base = String(momentoOrigin).replace(/\/+$/, "");
    const cleanProject = String(projectKey).trim();
    const cleanIssue = String(issueId).trim();
    if (!cleanProject || !cleanIssue) return null;
    return `${base}/p/${encodeURIComponent(cleanProject)}/issues/${encodeURIComponent(cleanIssue)}`;
  } catch {
    return null;
  }
}

function resolveIssueThreadTarget(issue, fallbackContext = null) {
  const href = typeof issue?.lease_thread_link === "string" && issue.lease_thread_link.trim()
    ? issue.lease_thread_link.trim()
    : (typeof issue?.thread_link === "string" && issue.thread_link.trim()
      ? issue.thread_link.trim()
      : (typeof fallbackContext?.orchestratorThreadLink === "string" && fallbackContext.orchestratorThreadLink.trim()
        ? fallbackContext.orchestratorThreadLink.trim()
        : null));
  const chatKey = typeof issue?.chat_key === "string" && issue.chat_key.trim()
    ? issue.chat_key.trim()
    : (typeof issue?.thread_key === "string" && issue.thread_key.trim()
      ? issue.thread_key.trim()
      : (typeof fallbackContext?.chatKey === "string" && fallbackContext.chatKey.trim()
        ? fallbackContext.chatKey.trim()
        : null));
  const threadId = typeof issue?.thread_id === "string" && issue.thread_id.trim()
    ? issue.thread_id.trim()
    : (typeof fallbackContext?.threadId === "string" && fallbackContext.threadId.trim()
      ? fallbackContext.threadId.trim()
      : null);
  if (!href && !chatKey && !threadId) return null;
  return {
    ...(href ? { href } : {}),
    ...(chatKey ? { chatKey } : {}),
    ...(threadId ? { threadId } : {}),
  };
}

function resolveIssueThreadLabel(issue, threadTitles = {}, fallbackThreadTitle = null) {
  const keys = [
    issue?.chat_key,
    issue?.thread_key,
    issue?.thread_id,
  ].filter((v) => typeof v === "string" && v.trim());
  for (const k of keys) {
    const found = threadTitles?.[k.trim()];
    if (typeof found === "string" && found.trim() && !isOpaqueThreadId(found)) {
      return found.trim();
    }
  }
  if (typeof issue?.thread_title === "string" && issue.thread_title.trim() && !isOpaqueThreadId(issue.thread_title)) {
    return issue.thread_title.trim();
  }
  if (typeof fallbackThreadTitle === "string" && fallbackThreadTitle.trim() && !isOpaqueThreadId(fallbackThreadTitle)) {
    return fallbackThreadTitle.trim();
  }
  return null;
}

const HEIGHT_TRANSITION_FALLBACK_MS = 280;

function prefersReducedMotion() {
  try {
    return typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function stopEvent(event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();
}

/**
 * Pure helper to compute the next default tab when expanding or when counts change.
 */
export function selectDefaultPillTab({
  currentTab = null,
  approvalCount = 0,
  questionCount = 0,
  activeCount = 0,
  waitingCount = 0,
} = {}) {
  const counts = {
    approval: approvalCount,
    input: questionCount,
    own: activeCount,
    waiting: waitingCount,
  };
  if (currentTab && counts[currentTab] > 0) return currentTab;
  if (approvalCount > 0) return "approval";
  if (questionCount > 0) return "input";
  if (activeCount > 0) return "own";
  if (waitingCount > 0) return "waiting";
  return currentTab ?? "input";
}

/**
 * NativeBottomPill React component (hook-compatible with T3's React + jsx runtime).
 */
export function NativeBottomPill({
  React,
  jsx,
  widgetId = "momento-dock",
  momentoOrigin,
  context = {},
  apiClient: explicitClient = null,
  hostApprovalsStore = getHostApprovalsStore(),
  onApprovalDecision = null,
  openThread = undefined,
  voiceDockActive = false,
  voiceDockRef = null,
  transcriptOpen = false,
  onVoiceDockKeyDown = null,
  onVisibilityChange = null,
  initialExpanded = false,
  initialTab = null,
  initialQuestions = null,
  initialIssues = null,
  disableLiveUpdates = false,
}) {
  const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React;
  const useMemoHook = typeof React.useMemo === "function" ? React.useMemo : (factory) => factory();
  const useLayoutEffectHook = typeof React.useLayoutEffect === "function" ? React.useLayoutEffect : useEffect;

  const chatKey = context.chatKey ?? null;
  const scope = context.scope ?? "thread";
  const projectKey = context.projectKey ?? null;
  const threadId = context.threadId ?? null;
  const environmentId = context.environmentId ?? null;
  const threadTitles = context.threadTitles ?? {};
  const projectIconUrls = context.projectIconUrls ?? {};
  const defaultProjectIconUrl = context.projectIconUrl ?? null;

  const resolveProjectIconUrl = (projKey) => {
    if (projKey && projectIconUrls && typeof projectIconUrls[projKey] === "string") {
      return projectIconUrls[projKey];
    }
    if (projKey && projKey === projectKey && defaultProjectIconUrl) {
      return defaultProjectIconUrl;
    }
    return null;
  };

  const client = useMemoHook(() => {
    if (explicitClient) return explicitClient;
    if (!momentoOrigin) return null;
    try {
      return getSharedMomentoApiClient(momentoOrigin);
    } catch {
      return null;
    }
  }, [explicitClient, momentoOrigin]);

  const [expanded, setExpanded] = useState(Boolean(initialExpanded));
  const [activeTab, setActiveTab] = useState(initialTab);
  const [rawQuestions, setRawQuestions] = useState(() => (Array.isArray(initialQuestions) ? initialQuestions : EMPTY_LIST));
  const [rawIssues, setRawIssues] = useState(() => (Array.isArray(initialIssues) ? initialIssues : EMPTY_LIST));
  const [draftsByQuestionId, setDraftsByQuestionId] = useState(() => ({}));
  const [errorByQuestionId, setErrorByQuestionId] = useState(() => ({}));
  const [approvalReasonsById, setApprovalReasonsById] = useState(() => ({}));
  const [durationSecsById, setDurationSecsById] = useState(() => ({}));
  const [durationInputById, setDurationInputById] = useState(() => ({}));
  const [durationErrorById, setDurationErrorById] = useState(() => ({}));
  const [submittingById, setSubmittingById] = useState(() => ({}));
  const [errorMessage, setErrorMessage] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [retrying, setRetrying] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isHeightAnim, setIsHeightAnim] = useState(false);
  const [isCollapsing, setIsCollapsing] = useState(false);

  // Synchronous in-flight submission guard so rapid double-clicks or Enter+click
  // can NEVER fire duplicate POST /api/v1/questions/{id}/answer requests.
  const inFlightSubmitIdsRef = useRef(new Set());
  const refreshSeqRef = useRef(0);
  const lastAppliedSeqRef = useRef(0);
  const lastSettledSeqRef = useRef(0);
  const settledQuestionIdsRef = useRef(new Map());
  const approvalsSnapshotRef = useRef(EMPTY_LIST);
  const activeChatKeyRef = useRef(chatKey);
  activeChatKeyRef.current = chatKey;
  const approvalFrameIdRef = useRef(`native-bottom-pill:${widgetId}:${chatKey ?? "global"}`);
  const prevChatKeyRef = useRef(chatKey);
  const retryGenRef = useRef(0);

  // Height expand/collapse animation refs (ported verbatim from Momento task-feed-embed.tsx).
  const shellRef = useRef(null);
  const prevExpandedRef = useRef(null);
  const skipNextTransitionRef = useRef(false);
  const pendingFromHeightRef = useRef(null);
  const lastRenderedShellHeightRef = useRef(0);
  const lastCollapsedShellHeightRef = useRef(0);
  const lastOpenTabRef = useRef(null);
  const lastOpenIsWideRef = useRef(false);
  const heightTransitionCleanupRef = useRef(null);
  const animTimerRef = useRef(null);

  const captureLiveShellHeight = useCallback(() => {
    const shellNode = shellRef.current;
    if (!shellNode || typeof shellNode.getBoundingClientRect !== "function") return;
    const h = shellNode.getBoundingClientRect().height;
    if (Number.isFinite(h) && h > 0) {
      pendingFromHeightRef.current = h;
    }
  }, []);

  const cancelHeightTransition = useCallback(() => {
    if (heightTransitionCleanupRef.current) {
      heightTransitionCleanupRef.current();
      heightTransitionCleanupRef.current = null;
    }
    if (animTimerRef.current !== null && typeof clearTimeout === "function") {
      clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
    setIsCollapsing(false);
    setIsHeightAnim(false);
    const shellNode = shellRef.current;
    if (shellNode) {
      shellNode.classList?.remove?.("is-height-anim");
      if (shellNode.style) {
        shellNode.style.height = "";
      }
    }
  }, []);

  const recordSettledQuestion = useCallback((questionId) => {
    if (!questionId) return;
    const nowMs = Date.now();
    const map = settledQuestionIdsRef.current;
    map.delete(questionId);
    map.set(questionId, nowMs);
    while (map.size > MAX_SETTLED_QUESTION_IDS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
    lastSettledSeqRef.current = ++refreshSeqRef.current;
  }, []);

  const filterOutSettledQuestions = useCallback((questions) => {
    const map = settledQuestionIdsRef.current;
    if (map.size === 0) return questions;
    const nowMs = Date.now();
    for (const [id, settledAt] of map.entries()) {
      if (nowMs - settledAt > SETTLED_QUESTION_TTL_MS) {
        map.delete(id);
      }
    }
    if (map.size === 0) return questions;
    return questions.filter((q) => !q?.id || !map.has(q.id));
  }, []);

  // Reset popover expansion and errors on thread switch.
  useEffect(() => {
    if (prevChatKeyRef.current !== chatKey) {
      prevChatKeyRef.current = chatKey;
      lastSettledSeqRef.current = ++refreshSeqRef.current;
      retryGenRef.current += 1;
      skipNextTransitionRef.current = true;
      pendingFromHeightRef.current = null;
      lastOpenTabRef.current = null;
      lastOpenIsWideRef.current = false;
      lastRenderedShellHeightRef.current = 0;
      cancelHeightTransition();
      setExpanded(false);
      setErrorByQuestionId({});
      setErrorMessage(null);
      setLoadError(null);
      setRetrying(false);
    }
  }, [chatKey, cancelHeightTransition]);

  // Register with hostApprovalsStore so T3's native approval drawer knows this
  // native pill handles host approvals for the current chatKey.
  useEffect(() => {
    const frameId = approvalFrameIdRef.current;
    if (!hostApprovalsStore?.setFrameStatus || !chatKey) return undefined;
    hostApprovalsStore.setFrameStatus(frameId, {
      chatKey,
      ready: true,
      active: true,
    });
    return () => {
      hostApprovalsStore?.removeFrame?.(frameId);
    };
  }, [hostApprovalsStore, chatKey]);

  const subscribeApprovals = useCallback(
    (listener) => (hostApprovalsStore?.subscribeApprovals ? hostApprovalsStore.subscribeApprovals(listener) : () => {}),
    [hostApprovalsStore],
  );
  const getApprovalsSnapshot = useCallback(() => {
    if (!hostApprovalsStore || !chatKey) return EMPTY_LIST;
    const raw = typeof hostApprovalsStore.getApprovalsForScope === "function"
      ? (hostApprovalsStore.getApprovalsForScope(chatKey, scope) ?? EMPTY_LIST)
      : (hostApprovalsStore.getApprovalsForChat?.(chatKey) ?? EMPTY_LIST);
    const next = Array.isArray(raw) ? raw : EMPTY_LIST;
    if (shallowEqualArray(approvalsSnapshotRef.current, next)) {
      return approvalsSnapshotRef.current;
    }
    approvalsSnapshotRef.current = next;
    return next;
  }, [hostApprovalsStore, chatKey, scope]);
  const hostApprovals = useSyncExternalStore(subscribeApprovals, getApprovalsSnapshot, getApprovalsSnapshot);

  // Fetch questions and issues from Momento API.
  const refreshData = useCallback(async (signal) => {
    if (!client) return;
    const seq = ++refreshSeqRef.current;
    const opChatKey = chatKey;
    const queryProject = scope === "project" && projectKey ? projectKey : null;
    const issueProject = (scope === "project" || scope === "thread") && projectKey ? projectKey : null;
    const queryThreadKey = scope === "thread"
      ? (chatKey || (environmentId && threadId ? `${environmentId}:${threadId}` : threadId) || null)
      : null;

    const issuesPromise = typeof client.listActiveAndWaitingIssues === "function"
      ? client.listActiveAndWaitingIssues({ project: issueProject }, signal)
      : (typeof client.listIssues === "function"
        ? client.listIssues({ project: issueProject }, signal)
        : Promise.resolve(EMPTY_LIST));

    const questionsPromise = scope === "thread" && typeof client.listQuestionsForThread === "function"
      ? client.listQuestionsForThread({ status: "open", project: null, chatKey, threadId, environmentId }, signal)
      : (typeof client.listQuestions === "function"
        ? client.listQuestions({ status: "open", project: queryProject, threadKey: queryThreadKey }, signal)
        : Promise.resolve(EMPTY_LIST));

    const [qResult, iResult] = await Promise.allSettled([questionsPromise, issuesPromise]);
    if (
      signal?.aborted
      || activeChatKeyRef.current !== opChatKey
      || seq <= lastSettledSeqRef.current
      || seq <= lastAppliedSeqRef.current
    ) {
      return;
    }
    lastAppliedSeqRef.current = seq;

    const qOk = qResult.status === "fulfilled" && Array.isArray(qResult.value);
    const iOk = iResult.status === "fulfilled" && Array.isArray(iResult.value);
    let firstErr = null;
    if (qOk) {
      setRawQuestions(filterOutSettledQuestions(qResult.value));
    } else if (qResult.status === "rejected") {
      firstErr = qResult.reason;
    }
    if (iOk) {
      setRawIssues(iResult.value);
    } else if (iResult.status === "rejected" && !firstErr) {
      firstErr = iResult.reason;
    }

    if (qOk) {
      setLoadError(null);
    } else if (firstErr) {
      const msg = firstErr instanceof Error && firstErr.message
        ? firstErr.message
        : "Unable to load Momento updates.";
      setLoadError(msg);
    }
  }, [client, scope, projectKey, chatKey, threadId, environmentId, filterOutSettledQuestions]);

  useEffect(() => {
    if (!client || disableLiveUpdates) return undefined;
    const ac = new AbortController();
    void refreshData(ac.signal);
    const stopLive = client.startLiveUpdates({
      onRefresh: () => {
        void refreshData(ac.signal);
      },
    });
    return () => {
      ac.abort();
      stopLive?.();
    };
  }, [client, refreshData, disableLiveUpdates]);

  // Apply fail-closed scoping to questions and issues.
  const scopedQuestionsAll = useMemoHook(
    () => filterQuestionsByScope(rawQuestions, { scope, projectKey, threadId, chatKey, environmentId })
      .filter((q) => !q?.status || q.status === "open"),
    [rawQuestions, scope, projectKey, threadId, chatKey, environmentId],
  );

  const regularQuestions = useMemoHook(
    () => scopedQuestionsAll.filter((q) => !isApprovalQuestion(q)),
    [scopedQuestionsAll],
  );

  const momentoApprovals = useMemoHook(
    () => scopedQuestionsAll.filter((q) => isApprovalQuestion(q)),
    [scopedQuestionsAll],
  );

  const scopedIssues = useMemoHook(
    () => filterIssuesByScope(rawIssues, { scope, projectKey, threadId, chatKey, environmentId }),
    [rawIssues, scope, projectKey, threadId, chatKey, environmentId],
  );

  const { active: activeTasks, waiting: waitingTasks } = useMemoHook(
    () => partitionScopedIssues(scopedIssues),
    [scopedIssues],
  );

  const hostApprovalCount = Array.isArray(hostApprovals) ? hostApprovals.length : 0;
  const questionCount = regularQuestions.length;
  const approvalCount = hostApprovalCount + momentoApprovals.length;
  const activeCount = activeTasks.length;
  const waitingCount = waitingTasks.length;
  const totalCount = questionCount + approvalCount + activeCount + waitingCount;
  const hasMomentoItems = questionCount > 0 || momentoApprovals.length > 0 || activeCount > 0 || waitingCount > 0;
  const isMomentoUnavailable = Boolean(loadError) && !hasMomentoItems;
  const isDegradedOnly = isMomentoUnavailable && hostApprovalCount === 0;
  const isVisible = totalCount > 0 || Boolean(voiceDockActive) || Boolean(loadError);
  const effectiveExpanded = isDegradedOnly ? false : expanded;

  useEffect(() => {
    if (isDegradedOnly && expanded) {
      setExpanded(false);
    }
  }, [isDegradedOnly, expanded]);

  useEffect(() => {
    onVisibilityChange?.(widgetId, isVisible, chatKey);
  }, [onVisibilityChange, widgetId, isVisible, chatKey]);

  const effectiveTab = selectDefaultPillTab({
    currentTab: activeTab,
    approvalCount,
    questionCount,
    activeCount,
    waitingCount,
  });

  // Live 1s clock for active elapsed seconds and approval expiry countdowns.
  const needsLiveTick = isVisible
    && !disableLiveUpdates
    && (activeCount > 0 || waitingCount > 0 || momentoApprovals.length > 0);
  useEffect(() => {
    if (!needsLiveTick || typeof window === "undefined" || typeof window.setInterval !== "function") {
      return undefined;
    }
    const timer = window.setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) {
        setNowMs(Date.now());
      }
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [needsLiveTick]);

  // Animate .ast-shell height smoothly on expand and collapse (matching Momento task-feed-embed.tsx).
  useLayoutEffectHook(() => {
    const prevExpanded = prevExpandedRef.current;
    prevExpandedRef.current = effectiveExpanded;

    const shellNode = shellRef.current;
    if (
      skipNextTransitionRef.current
      || !isVisible
      || !shellNode
      || typeof shellNode.getBoundingClientRect !== "function"
      || prevExpanded === null
    ) {
      skipNextTransitionRef.current = false;
      cancelHeightTransition();
      if (shellNode && typeof shellNode.getBoundingClientRect === "function") {
        const h = shellNode.getBoundingClientRect().height;
        if (Number.isFinite(h) && h > 0) {
          lastRenderedShellHeightRef.current = h;
          if (!effectiveExpanded) lastCollapsedShellHeightRef.current = h;
        }
      }
      return undefined;
    }

    if (prevExpanded === effectiveExpanded) {
      if (!heightTransitionCleanupRef.current) {
        const h = shellNode.getBoundingClientRect().height;
        if (Number.isFinite(h) && h > 0) {
          lastRenderedShellHeightRef.current = h;
          if (!effectiveExpanded) lastCollapsedShellHeightRef.current = h;
        }
      }
      return undefined;
    }

    const shellStyle = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(shellNode)
      : null;
    const borderVertical = shellStyle
      ? (parseFloat(shellStyle.borderTopWidth) || 0) + (parseFloat(shellStyle.borderBottomWidth) || 0)
      : 2;
    const tabsWrap = shellNode.querySelector?.(".ast-tabs-wrap") ?? null;
    const tabsHeight = tabsWrap
      ? Math.max(tabsWrap.getBoundingClientRect?.().height ?? 0, tabsWrap.offsetHeight ?? 0, tabsWrap.scrollHeight ?? 0)
      : 0;

    const capturedFromHeight = pendingFromHeightRef.current;
    pendingFromHeightRef.current = null;
    const isInFlight = heightTransitionCleanupRef.current !== null;
    const currentVisualHeight = shellNode.getBoundingClientRect().height;
    const fromShellHeight = capturedFromHeight !== null && capturedFromHeight > 0
      ? capturedFromHeight
      : isInFlight && currentVisualHeight > 0
        ? currentVisualHeight
        : lastRenderedShellHeightRef.current > 0
          ? lastRenderedShellHeightRef.current
          : !prevExpanded
            ? Math.max(tabsHeight + borderVertical, 36)
            : 0;

    cancelHeightTransition();

    if (prefersReducedMotion()) {
      const settledHeight = shellNode.getBoundingClientRect().height;
      if (Number.isFinite(settledHeight) && settledHeight > 0) {
        lastRenderedShellHeightRef.current = settledHeight;
      }
      return undefined;
    }

    const collapsingNow = !effectiveExpanded;
    if (collapsingNow) {
      const toShellHeight = tabsHeight > 0
        ? Math.ceil(tabsHeight + borderVertical)
        : lastCollapsedShellHeightRef.current > 0
          ? Math.ceil(lastCollapsedShellHeightRef.current)
          : 36;

      if (fromShellHeight <= 0 || Math.abs(fromShellHeight - toShellHeight) < 2) {
        lastRenderedShellHeightRef.current = toShellHeight;
        return undefined;
      }

      setIsCollapsing(true);
      setIsHeightAnim(true);
      shellNode.classList?.remove?.("is-height-anim");
      shellNode.style.height = `${Math.ceil(fromShellHeight)}px`;
      void shellNode.getBoundingClientRect();
      shellNode.classList?.add?.("is-height-anim");
      shellNode.style.height = `${Math.ceil(toShellHeight)}px`;

      let finished = false;
      const finalize = () => {
        if (finished) return;
        finished = true;
        cancelHeightTransition();
        lastRenderedShellHeightRef.current = toShellHeight;
        lastCollapsedShellHeightRef.current = toShellHeight;
      };
      const onTransitionEnd = (event) => {
        if (event.target !== shellNode || event.propertyName !== "height") return;
        finalize();
      };
      shellNode.addEventListener?.("transitionend", onTransitionEnd);
      heightTransitionCleanupRef.current = () => {
        shellNode.removeEventListener?.("transitionend", onTransitionEnd);
      };
      animTimerRef.current = setTimeout(finalize, HEIGHT_TRANSITION_FALLBACK_MS);
      return undefined;
    }

    // Expanding: measure natural expanded height, then transition from collapsed height.
    shellNode.style.height = "";
    const toShellHeight = Math.ceil(shellNode.getBoundingClientRect().height);
    if (fromShellHeight <= 0 || toShellHeight <= 0 || Math.abs(fromShellHeight - toShellHeight) < 2) {
      if (toShellHeight > 0) {
        lastRenderedShellHeightRef.current = toShellHeight;
      }
      return undefined;
    }

    setIsCollapsing(false);
    setIsHeightAnim(true);
    shellNode.classList?.remove?.("is-height-anim");
    shellNode.style.height = `${Math.ceil(fromShellHeight)}px`;
    void shellNode.getBoundingClientRect();
    shellNode.classList?.add?.("is-height-anim");
    shellNode.style.height = `${toShellHeight}px`;

    let finished = false;
    const finalize = () => {
      if (finished) return;
      finished = true;
      cancelHeightTransition();
      lastRenderedShellHeightRef.current = toShellHeight;
    };
    const onTransitionEnd = (event) => {
      if (event.target !== shellNode || event.propertyName !== "height") return;
      finalize();
    };
    shellNode.addEventListener?.("transitionend", onTransitionEnd);
    heightTransitionCleanupRef.current = () => {
      shellNode.removeEventListener?.("transitionend", onTransitionEnd);
    };
    animTimerRef.current = setTimeout(finalize, HEIGHT_TRANSITION_FALLBACK_MS);
    return undefined;
  }, [effectiveExpanded, isVisible, chatKey, cancelHeightTransition]);

  useEffect(() => () => {
    cancelHeightTransition();
  }, [cancelHeightTransition]);

  const handleOpenThread = useCallback((target, event) => {
    stopEvent(event);
    if (!target) return;
    const handler = typeof openThread === "function" ? openThread : getHostOpenThreadHandler();
    if (typeof handler === "function") {
      void executeOpenThreadRequest(target, { openThread: handler });
    }
  }, [openThread]);

  const handleSelectTab = useCallback((tab, event) => {
    stopEvent(event);
    setErrorMessage(null);
    captureLiveShellHeight();
    if (effectiveExpanded && effectiveTab === tab) {
      setExpanded(false);
    } else {
      setActiveTab(tab);
      setExpanded(true);
    }
  }, [effectiveExpanded, effectiveTab, captureLiveShellHeight]);

  const handleToggleExpanded = useCallback((event) => {
    stopEvent(event);
    setErrorMessage(null);
    captureLiveShellHeight();
    setExpanded((prev) => !prev);
  }, [captureLiveShellHeight]);

  const getDraftForQuestion = (question) => {
    if (!question?.id) return {};
    return draftsByQuestionId[question.id] ?? createInitialDrafts(question);
  };

  const handleOptionToggle = useCallback((question, prompt, optionId, event) => {
    stopEvent(event);
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id)) return;
    setErrorMessage(null);
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    setDraftsByQuestionId((prev) => {
      const existing = prev[question.id] ?? createInitialDrafts(question);
      const prevPromptDraft = existing[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
      let nextSelected;
      if (prompt.multi_select) {
        nextSelected = prevPromptDraft.selectedOptionIds.includes(optionId)
          ? prevPromptDraft.selectedOptionIds.filter((id) => id !== optionId)
          : [...prevPromptDraft.selectedOptionIds, optionId];
      } else {
        nextSelected = prevPromptDraft.selectedOptionIds.includes(optionId) ? [] : [optionId];
      }
      return {
        ...prev,
        [question.id]: {
          ...existing,
          [prompt.id]: {
            ...prevPromptDraft,
            selectedOptionIds: nextSelected,
          },
        },
      };
    });
  }, []);

  const handleFreeTextChange = useCallback((question, prompt, nextValue) => {
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id)) return;
    setErrorMessage(null);
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    setDraftsByQuestionId((prev) => {
      const existing = prev[question.id] ?? createInitialDrafts(question);
      const prevPromptDraft = existing[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
      return {
        ...prev,
        [question.id]: {
          ...existing,
          [prompt.id]: {
            ...prevPromptDraft,
            freeText: typeof nextValue === "string" ? nextValue : "",
          },
        },
      };
    });
  }, []);

  const handleSubmitQuestion = useCallback(async (question, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    if (inFlightSubmitIdsRef.current.has(question.id)) return;

    const drafts = getDraftForQuestion(question);
    const validation = validateQuestionDrafts(question, drafts);
    if (!validation.valid) {
      setErrorByQuestionId((prev) => ({ ...prev, [question.id]: validation.error }));
      return;
    }

    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    try {
      const answers = buildStructuredAnswers(question, drafts);
      // ONLY call Momento's answer endpoint; NEVER send a duplicate user chat message.
      await client.answerQuestion(question.id, { answers, answer_source: null });
      recordSettledQuestion(question.id);
      setRawQuestions((prev) => prev.filter((item) => item?.id !== question.id));
      setDraftsByQuestionId((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        const msg = err instanceof Error ? err.message : "Failed to submit answer.";
        setErrorByQuestionId((prev) => ({ ...prev, [question.id]: msg }));
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, draftsByQuestionId, recordSettledQuestion]);

  const handleDismissQuestion = useCallback(async (question, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    if (inFlightSubmitIdsRef.current.has(question.id)) return;
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    try {
      await client.dismissQuestion(question.id);
      recordSettledQuestion(question.id);
      setRawQuestions((prev) => prev.filter((item) => item?.id !== question.id));
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        const msg = err instanceof Error ? err.message : "Failed to dismiss question.";
        setErrorByQuestionId((prev) => ({ ...prev, [question.id]: msg }));
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, recordSettledQuestion]);

  const handleHostApprovalClick = useCallback(async (approval, decision, event) => {
    stopEvent(event);
    if (!approval?.requestId) return;
    const key = `host:${approval.requestId}`;
    if (inFlightSubmitIdsRef.current.has(key)) return;
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(key);
    setSubmittingById((prev) => ({ ...prev, [key]: true }));
    setErrorMessage(null);
    try {
      const targetChatKey = approval.chatKey ?? chatKey;
      const rawFeedback = approvalReasonsById[key] ?? "";
      const trimmedFeedback = typeof rawFeedback === "string" ? rawFeedback.trim() : "";
      const feedbackToSend = decision === "decline" && trimmedFeedback ? trimmedFeedback : undefined;
      const payload = {
        owningChatKey: chatKey,
        owningScope: scope,
        targetChatKey,
        requestId: approval.requestId,
        decision,
        chatKey: targetChatKey,
        ...(feedbackToSend ? { feedback: feedbackToSend } : {}),
      };
      if (typeof onApprovalDecision === "function") {
        await onApprovalDecision(payload);
      } else if (typeof hostApprovalsStore?.submitApprovalDecision === "function") {
        const result = await hostApprovalsStore.submitApprovalDecision({
          owningChatKey: chatKey,
          owningScope: scope,
          targetChatKey,
          requestId: approval.requestId,
          decision,
          ...(feedbackToSend ? { feedback: feedbackToSend } : {}),
        });
        if (result && result.ok === false && result.error && activeChatKeyRef.current === opChatKey) {
          setErrorMessage(result.error);
        } else if (feedbackToSend) {
          setApprovalReasonsById((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to submit approval decision.");
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(key);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }, [chatKey, scope, onApprovalDecision, hostApprovalsStore, approvalReasonsById]);

  const handleMomentoApprovalClick = useCallback(async (question, decision, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    if (inFlightSubmitIdsRef.current.has(question.id)) return;
    const durationControl = getDurationControl(question.approval);
    const durationSpec = durationControl ? resolveDurationControlSpec(durationControl) : null;
    const selectedDurationSecs = durationSpec
      ? (durationSecsById[question.id] ?? durationSpec.requestedSecs)
      : null;
    const activeDurationError = durationSpec
      ? (question.id in durationErrorById
        ? durationErrorById[question.id]
        : validateDurationValue(selectedDurationSecs, durationSpec))
      : null;
    if (decision === "approved" && question.approval) {
      const currentExpiry = formatExpiryCountdown(question.approval.expires_at ?? question.approval.expiry, Date.now());
      if (currentExpiry.expired) {
        setErrorMessage("This approval request has expired. You can still decline it.");
        return;
      }
    }
    if (decision === "approved" && durationSpec && activeDurationError) {
      return;
    }
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setErrorMessage(null);
    try {
      const reason = approvalReasonsById[question.id] ?? "";
      const body = buildApprovalAnswerBody(question, {
        decision,
        reason,
        ...(decision === "approved" && selectedDurationSecs != null
          ? { grantedOverrides: { duration_seconds: selectedDurationSecs } }
          : {}),
      });
      await client.answerQuestion(question.id, body);
      recordSettledQuestion(question.id);
      setRawQuestions((prev) => prev.filter((item) => item?.id !== question.id));
      setApprovalReasonsById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setDurationSecsById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setDurationInputById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setDurationErrorById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to submit approval.");
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, approvalReasonsById, durationSecsById, durationErrorById, recordSettledQuestion]);

  const handleRetryLoad = useCallback(async (event) => {
    stopEvent(event);
    if (retrying || !client) return;
    const gen = ++retryGenRef.current;
    setRetrying(true);
    client.resetAuthBackoff?.();
    try {
      await refreshData();
    } finally {
      if (retryGenRef.current === gen) {
        setRetrying(false);
      }
    }
  }, [retrying, client, refreshData]);

  const handleContainerKeyDown = useCallback((event) => {
    event?.stopPropagation?.();
    if (event?.key === "Escape" && effectiveExpanded) {
      event?.preventDefault?.();
      captureLiveShellHeight();
      setExpanded(false);
    }
  }, [effectiveExpanded, captureLiveShellHeight]);

  const handleContainerStopPropagation = useCallback((event) => {
    event?.stopPropagation?.();
  }, []);

  if (!isVisible) {
    return null;
  }

  const isWideTab = effectiveTab === "input" || effectiveTab === "approval";
  const holdOpen = isCollapsing || (
    !effectiveExpanded
    && prevExpandedRef.current === true
    && Boolean(shellRef.current)
    && !skipNextTransitionRef.current
    && !prefersReducedMotion()
  );
  const visuallyClosed = !effectiveExpanded && !holdOpen;
  const renderTab = effectiveExpanded ? effectiveTab : (holdOpen ? lastOpenTabRef.current : null);
  const renderIsWide = !effectiveExpanded && holdOpen ? lastOpenIsWideRef.current : isWideTab;
  if (effectiveExpanded) {
    lastOpenTabRef.current = effectiveTab;
    lastOpenIsWideRef.current = isWideTab;
  }

  const primaryTask = activeTasks[0] ?? null;
  const primaryElapsed = primaryTask ? formatElapsedClock(primaryTask.started_at ?? primaryTask.updated_at, nowMs) : null;
  const ownLabel = primaryTask?.title || "Running";
  const headAgentLabel = primaryTask?.model || primaryTask?.provider || primaryTask?.title || "Running";

  const panelAriaLabel = renderTab === "own"
    ? "Active agent"
    : renderTab === "waiting"
      ? "Waiting agents"
      : renderTab === "approval"
        ? "Approvals"
        : "Needs you";

  const staleBanner = loadError && hasMomentoItems
    ? jsx("div", {
      className: "mo-stale t3-np-load-error",
      role: "status",
      "data-t3-pill-load-error": "true",
      children: [
        jsx("span", { className: "mo-stale-text t3-np-load-error-text", title: loadError, children: "Momento sync paused" }, "txt"),
        jsx("button", {
          type: "button",
          className: "t3-np-inline-retry",
          "data-t3-pill-retry": "true",
          disabled: retrying,
          onClick: handleRetryLoad,
          children: retrying ? "Retrying…" : "Retry",
        }, "retry"),
      ],
    }, "stale")
    : null;

  /* ---- Render Expanded Panel Content ---- */
  let panelChildren = null;
  if (!visuallyClosed) {

    if (renderTab === "input") {
      /* FULL SCROLLABLE LIST OF ALL OPEN QUESTIONS (no one-at-a-time stepper) */
      if (regularQuestions.length === 0) {
        panelChildren = [
          ...(staleBanner ? [staleBanner] : []),
          jsx("div", { className: "ast-empty", children: "No open questions in this scope." }, "q-empty"),
        ];
      } else {
        panelChildren = [
          ...(staleBanner ? [staleBanner] : []),
          jsx("div", {
            className: "ast-qlist mo-questions-section",
            "data-t3-pill-questions-list": "true",
            children: regularQuestions.map((question) => {
              const qDrafts = getDraftForQuestion(question);
              const qPrompts = Array.isArray(question.prompts) ? question.prompts : EMPTY_LIST;
              const isSubmitting = Boolean(submittingById[question.id]);
              const qError = errorByQuestionId[question.id] ?? null;
              const threadTarget = resolveQuestionThreadTarget(question);
              const threadLabel = resolveQuestionThreadLabel(question, threadTitles);
              const qProject = question.project ?? projectKey ?? null;
              const qMomentoHref = buildCanonicalQuestionUrl(momentoOrigin, question.id);
              const validation = validateQuestionDrafts(question, qDrafts);

              return jsx("form", {
                className: "ast-qview mo-question-card",
                "data-t3-pill-question-id": question.id,
                onSubmit: (event) => void handleSubmitQuestion(question, event),
                children: [
                  jsx("div", {
                    className: "ast-qmeta",
                    children: [
                      jsx("div", {
                        className: "ast-qmeta-row",
                        children: [
                          jsx("span", {
                            className: "ast-qmeta-title",
                            title: question.title || "Question",
                            children: question.title || "Question",
                          }, "title"),
                          jsx("span", {
                            className: "ast-qmeta-links",
                            children: renderRowIconLinks(jsx, {
                              momentoHref: qMomentoHref,
                              momentoLabel: "Open question in Momento",
                              threadTarget,
                              t3Label: "Open thread in T3",
                              onOpenThread: handleOpenThread,
                            }, "links"),
                          }, "qlinks"),
                        ],
                      }, "row"),
                      renderMetaProjectLine(jsx, {
                        projectKey: qProject,
                        iconUrl: resolveProjectIconUrl(qProject),
                        threadTitle: threadLabel,
                        className: "ast-qmeta-sub",
                      }, "sub"),
                    ],
                  }, "meta"),
                  jsx("div", {
                    className: "ast-qbody",
                    children: [
                      ...(question.context
                        ? [jsx("div", { className: "ast-qcontext", children: String(question.context) }, "ctx")]
                        : []),
                      ...qPrompts.map((prompt) => {
                        const promptDraft = qDrafts[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
                        const options = Array.isArray(prompt.options) ? prompt.options : EMPTY_LIST;
                        const allowFreeText = prompt.allow_free_text !== false;
                        return jsx("div", {
                          className: "ast-qprompt",
                          "data-t3-pill-prompt-id": prompt.id,
                          children: [
                            jsx("div", {
                              className: "ast-qtitle is-plain",
                              children: prompt.prompt || "",
                            }, "pt"),
                            ...(prompt.multi_select
                              ? [jsx("div", { className: "ast-qsub", children: "Select all that apply." }, "psub")]
                              : []),
                            ...(options.length > 0
                              ? [jsx("div", {
                                className: "ast-qopts",
                                role: prompt.multi_select ? "group" : "radiogroup",
                                "aria-label": prompt.prompt || undefined,
                                children: options.map((opt) => {
                                  const picked = promptDraft.selectedOptionIds.includes(opt.id);
                                  return jsx("button", {
                                    type: "button",
                                    role: prompt.multi_select ? "checkbox" : "radio",
                                    "aria-checked": picked ? "true" : "false",
                                    className: `ast-qopt${picked ? " is-picked" : ""}`,
                                    "data-t3-pill-option-id": opt.id,
                                    disabled: isSubmitting,
                                    onClick: (event) => handleOptionToggle(question, prompt, opt.id, event),
                                    children: jsx("span", {
                                      className: "ast-qopt-main",
                                      children: [
                                        jsx("span", {
                                          className: `ast-qind${prompt.multi_select ? " is-box" : ""}`,
                                          "aria-hidden": "true",
                                          children: picked ? renderCheckIcon(jsx, "chk") : null,
                                        }, "ind"),
                                        jsx("span", {
                                          className: "ast-qopt-text",
                                          children: [
                                            jsx("span", {
                                              className: "ast-qopt-label",
                                              children: opt.description
                                                ? [
                                                  opt.label,
                                                  jsx("span", { className: "ast-qopt-desc is-plain", children: opt.description }, "desc"),
                                                ]
                                                : opt.label,
                                            }, "lbl"),
                                            ...(opt.recommended
                                              ? [jsx("span", { className: "ast-qopt-rec", children: "Recommended" }, "rec")]
                                              : []),
                                          ],
                                        }, "txt"),
                                      ],
                                    }, "main"),
                                  }, opt.id);
                                }),
                              }, "opts")]
                              : []),
                            ...(allowFreeText
                              ? [jsx("div", {
                                className: "mo-composer",
                                children: [
                                  jsx("textarea", {
                                    className: "mo-composer-input",
                                    "data-t3-pill-free-text": "true",
                                    rows: 1,
                                    disabled: isSubmitting,
                                    "aria-label": prompt.prompt ? `Reply for ${prompt.prompt}` : "Reply",
                                    placeholder: options.length === 0
                                      ? "Type a reply... (Shift+Enter for new line)"
                                      : prompt.multi_select
                                        ? "Add another... (Shift+Enter for new line)"
                                        : "Other... (Shift+Enter for new line)",
                                    value: promptDraft.freeText,
                                    onChange: (event) => handleFreeTextChange(question, prompt, event?.target?.value ?? ""),
                                    onKeyDown: (event) => {
                                      event?.stopPropagation?.();
                                      if (event?.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                                        void handleSubmitQuestion(question, event);
                                      }
                                    },
                                  }, "ta"),
                                  jsx("div", {
                                    className: "mo-composer-toolbar",
                                    children: [
                                      jsx("div", {
                                        className: "mo-composer-tools-left",
                                        children: jsx("button", {
                                          type: "button",
                                          className: "mo-composer-icon-btn mo-composer-attach-btn",
                                          "data-t3-composer-attach": "true",
                                          "aria-label": "Attach file",
                                          title: "Attach file",
                                          disabled: isSubmitting,
                                          onClick: (event) => { stopEvent(event); },
                                          children: renderPaperclipIcon(jsx, "clip"),
                                        }, "attach"),
                                      }, "left"),
                                      jsx("div", {
                                        className: "mo-composer-tools-right",
                                        children: context.voiceSupported !== false
                                          ? jsx("button", {
                                            type: "button",
                                            className: "mo-composer-icon-btn mo-composer-voice-btn",
                                            "data-t3-composer-voice": "true",
                                            "aria-label": "Voice input",
                                            title: "Voice input",
                                            disabled: isSubmitting,
                                            onMouseDown: (event) => { event?.preventDefault?.(); },
                                            onClick: (event) => { stopEvent(event); },
                                            children: renderComposerMicIcon(jsx, "mic"),
                                          }, "voice")
                                          : null,
                                      }, "right"),
                                    ],
                                  }, "toolbar"),
                                ],
                              }, "composer")]
                              : []),
                          ],
                        }, prompt.id);
                      }),
                    ],
                  }, "body"),
                  ...(qError
                    ? [jsx("div", { className: "ast-qerror", role: "alert", children: qError }, "err")]
                    : []),
                  jsx("div", {
                    className: "ast-qfoot",
                    children: [
                      jsx("button", {
                        type: "button",
                        className: "ast-btn is-ghost",
                        "data-t3-pill-action": "dismiss",
                        disabled: isSubmitting,
                        onClick: (event) => void handleDismissQuestion(question, event),
                        children: "Dismiss",
                      }, "dismiss"),
                      jsx("div", {
                        className: "ast-qfoot-btns",
                        children: jsx("button", {
                          type: "submit",
                          className: "ast-btn is-primary",
                          "data-t3-pill-action": "submit",
                          disabled: isSubmitting || !validation.valid,
                          children: isSubmitting ? "Submitting…" : "Submit",
                        }, "submit"),
                      }, "btns"),
                    ],
                  }, "foot"),
                ],
              }, `q-form-${question.id}`);
            }),
          }, "qlist"),
        ];
      }
    } else if (renderTab === "approval") {
      const hostItems = Array.isArray(hostApprovals) ? hostApprovals : EMPTY_LIST;
      if (hostItems.length === 0 && momentoApprovals.length === 0) {
        panelChildren = [
          ...(staleBanner ? [staleBanner] : []),
          jsx("div", { className: "ast-empty", children: "No pending approvals in this scope." }, "a-empty"),
        ];
      } else {
        panelChildren = [
          ...(staleBanner ? [staleBanner] : []),
          jsx("div", {
            className: "ast-qlist",
            "data-t3-pill-approvals-list": "true",
            children: [
              ...(errorMessage
                ? [jsx("div", { className: "ast-qerror", role: "alert", children: errorMessage }, "a-err")]
                : []),
              ...(hostItems.length > 0
                ? [jsx("div", {
                  className: "mo-host-ap-list",
                  children: hostItems.map((item) => {
                    const key = `host:${item.requestId}`;
                    const busy = Boolean(submittingById[key]) || Boolean(item.isResponding);
                    const unavailable = item.canRespond === false;
                    const controlsDisabled = busy || unavailable;
                    const actions = resolveHostApprovalActions(item);
                    const showDenyReasonInput = Boolean(item.supportsFeedback) && !unavailable;
                    const reasonVal = approvalReasonsById[key] ?? "";
                    const details = extractHostApprovalDetails(item);
                    const itemProject = item.projectKey ?? projectKey ?? null;
                    const rawProjectName = typeof item.projectName === "string" && item.projectName.trim()
                      ? item.projectName.trim()
                      : null;
                    const fullProjectLabel = rawProjectName || itemProject || null;
                    const displayProjectLabel = rawProjectName && rawProjectName !== itemProject
                      ? rawProjectName
                      : formatShortProject(itemProject ?? rawProjectName);
                    const rawThreadTitle = item.threadTitle ?? (item.chatKey ? threadTitles?.[item.chatKey] : null) ?? null;
                    const itemThreadTitle = typeof rawThreadTitle === "string" && rawThreadTitle.trim() && !isOpaqueThreadId(rawThreadTitle)
                      ? rawThreadTitle.trim()
                      : null;
                    const hostTarget = item.chatKey || item.threadId
                      ? { ...(item.chatKey ? { chatKey: item.chatKey } : {}), ...(item.threadId ? { threadId: item.threadId } : {}) }
                      : null;

                    const isDuplicateDetail = Boolean(
                      item.detail && item.command && String(item.detail).trim() === String(item.command).trim(),
                    );
                    const kindBadge = formatHostApprovalKindBadge(item.requestKind);
                    const rawTitle = typeof item.title === "string" ? item.title.trim() : "";
                    const isGenericTitle = !rawTitle || rawTitle.toLowerCase() === kindBadge.toLowerCase();
                    const visibleTitleText = !isGenericTitle ? rawTitle : "";
                    const titleScan = visibleTitleText ? scanHiddenChars(visibleTitleText) : null;
                    const appNameScan = item.appName ? scanHiddenChars(item.appName) : null;
                    const projectNameScan = displayProjectLabel ? scanHiddenChars(displayProjectLabel) : null;
                    const projectTooltipScan = fullProjectLabel ? scanHiddenChars(fullProjectLabel) : null;
                    const threadTitleScan = itemThreadTitle ? scanHiddenChars(itemThreadTitle) : null;
                    const detailScan = item.detail && !isDuplicateDetail ? scanHiddenChars(item.detail) : null;
                    const reasonScan = item.reason ? scanHiddenChars(item.reason) : null;
                    const commandScan = item.command ? scanHiddenChars(item.command) : null;
                    const renderedActions = actions.map((act) => {
                      const displayLabel = act.scope && !act.label.toLowerCase().includes(act.scope.toLowerCase())
                        ? `${act.label} (${act.scope})`
                        : act.label;
                      const labelScan = scanHiddenChars(displayLabel);
                      const rawBtnTitle = act.scope && act.warning
                        ? `Scope: ${act.scope} - ${act.warning}`
                        : act.scope
                          ? `Scope: ${act.scope}`
                          : act.warning ?? null;
                      const btnTitleScan = rawBtnTitle ? scanHiddenChars(rawBtnTitle) : null;
                      return { act, labelScan, btnTitleScan };
                    });
                    const optionWarnings = actions
                      .filter((act) => act.warning)
                      .map((act) => ({
                        decision: act.decision,
                        labelScan: scanHiddenChars(act.label),
                        scan: scanHiddenChars(act.warning),
                      }));
                    const hasHiddenChars = Boolean(titleScan?.hasHiddenChars)
                      || Boolean(appNameScan?.hasHiddenChars)
                      || Boolean(projectNameScan?.hasHiddenChars)
                      || Boolean(projectTooltipScan?.hasHiddenChars)
                      || Boolean(threadTitleScan?.hasHiddenChars)
                      || Boolean(detailScan?.hasHiddenChars)
                      || Boolean(reasonScan?.hasHiddenChars)
                      || Boolean(commandScan?.hasHiddenChars)
                      || renderedActions.some((entry) => entry.labelScan.hasHiddenChars || Boolean(entry.btnTitleScan?.hasHiddenChars))
                      || optionWarnings.some((w) => w.scan.hasHiddenChars || w.labelScan.hasHiddenChars);

                    return jsx("div", {
                      className: "ast-qview mo-ap-card mo-host-ap-card",
                      "data-t3-host-approval-id": item.requestId,
                      "data-approval-card": "1",
                      children: [
                        jsx("div", {
                          className: "ast-qmeta",
                          children: [
                            jsx("div", {
                              className: "ast-qmeta-row",
                              children: [
                                jsx("span", {
                                  className: "ast-qmeta-title",
                                  title: titleScan ? scannedTextToPlainString(titleScan) : kindBadge,
                                  children: [
                                    jsx("span", {
                                      className: "mo-ap-badge is-action",
                                      "data-t3-approval-kind-badge": "true",
                                      children: kindBadge,
                                    }, "kind"),
                                    ...(appNameScan
                                      ? [jsx("span", {
                                        className: "mo-host-ap-app",
                                        title: scannedTextToPlainString(appNameScan),
                                        children: renderScannedText(jsx, appNameScan),
                                      }, "app")]
                                      : []),
                                  ],
                                }, "title"),
                                ...(hostTarget
                                  ? [jsx("span", {
                                    className: "ast-qmeta-links",
                                    children: renderRowIconLinks(jsx, {
                                      threadTarget: hostTarget,
                                      t3Label: "Open thread in T3",
                                      onOpenThread: handleOpenThread,
                                    }, "links"),
                                  }, "hlinks")]
                                  : []),
                              ],
                            }, "row"),
                            renderMetaProjectLine(jsx, {
                              projectKey: itemProject,
                              projectName: rawProjectName,
                              iconUrl: item.projectIconUrl ?? resolveProjectIconUrl(itemProject),
                              threadTitle: itemThreadTitle,
                              projectNameScan,
                              projectTooltipScan,
                              threadTitleScan,
                              className: "mo-host-ap-meta-line",
                            }, "meta-line"),
                          ],
                        }, "meta"),
                        jsx("div", {
                          className: "ast-qbody mo-ap-body",
                          children: [
                            ...(titleScan || detailScan || reasonScan
                              ? [jsx("div", {
                                className: "mo-ap-heading",
                                children: [
                                  ...(titleScan
                                    ? [jsx("div", {
                                      className: "mo-ap-title mo-host-ap-title",
                                      children: renderScannedText(jsx, titleScan),
                                    }, "t")]
                                    : []),
                                  ...(detailScan
                                    ? [jsx("div", {
                                      className: "mo-ap-summary mo-host-ap-detail",
                                      children: renderScannedText(jsx, detailScan),
                                    }, "d")]
                                    : []),
                                  ...(reasonScan
                                    ? [jsx("div", {
                                      className: "mo-ap-reason mo-host-ap-reason",
                                      children: renderScannedText(jsx, reasonScan),
                                    }, "r")]
                                    : []),
                                ],
                              }, "head")]
                              : []),
                            ...(commandScan
                              ? [jsx("pre", {
                                className: "ast-code mo-host-ap-command",
                                "data-t3-host-approval-command": "true",
                                children: jsx("code", { children: renderScannedText(jsx, commandScan) }, "c"),
                              }, "cmd")]
                              : []),
                            ...(details.length > 0
                              ? [jsx("dl", {
                                className: "mo-ap-meta-grid",
                                "data-t3-approval-details": "true",
                                children: details.map((row) => jsx("div", {
                                  className: "mo-ap-meta-item",
                                  children: [
                                    jsx("dt", { children: row.label }, "dt"),
                                    jsx("dd", { children: row.value }, "dd"),
                                  ],
                                }, row.label)),
                              }, "details")]
                              : []),
                            ...(hasHiddenChars
                              ? [jsx("div", {
                                className: "mo-host-ap-warning mo-host-ap-hidden-warning",
                                role: "alert",
                                children: "Contains hidden or control characters. Inspect carefully before approving.",
                              }, "hc-warn")]
                              : []),
                            ...optionWarnings.map(({ decision, labelScan, scan }) => {
                              const labelNodes = renderScannedText(jsx, labelScan);
                              const warnNodes = renderScannedText(jsx, scan);
                              const children = labelScan.hasHiddenChars || scan.hasHiddenChars
                                ? [
                                  ...(Array.isArray(labelNodes) ? labelNodes : [labelNodes]),
                                  ": ",
                                  ...(Array.isArray(warnNodes) ? warnNodes : [warnNodes]),
                                ]
                                : `${scannedTextToPlainString(labelScan)}: ${scannedTextToPlainString(scan)}`;
                              return jsx("div", {
                                className: "mo-host-ap-warning",
                                role: "note",
                                "data-t3-approval-warning-for": decision,
                                children,
                              }, `warn-${decision}`);
                            }),
                            ...(showDenyReasonInput
                              ? [jsx("div", {
                                className: "mo-ap-note-wrap",
                                children: jsx("input", {
                                  type: "text",
                                  className: "mo-ap-input",
                                  "data-t3-approval-reason": item.requestId,
                                  disabled: controlsDisabled,
                                  placeholder: "Reason if you deny...",
                                  value: reasonVal,
                                  onChange: (event) => {
                                    const val = event?.target?.value ?? "";
                                    setApprovalReasonsById((prev) => ({ ...prev, [key]: val }));
                                  },
                                  onKeyDown: (event) => { event?.stopPropagation?.(); },
                                }, "reason"),
                              }, "note-wrap")]
                              : []),
                          ],
                        }, "body"),
                        jsx("div", {
                          className: `ast-qfoot${unavailable ? "" : " ast-qfoot-end"}`,
                          children: [
                            ...(unavailable
                              ? [jsx("span", {
                                className: "mo-host-ap-unavailable",
                                "data-t3-approval-unavailable": "true",
                                children: "Provider process is gone. Interrupt or restart the run to respond.",
                              }, "unavail")]
                              : []),
                            jsx("div", {
                              className: "ast-qfoot-btns",
                              children: renderedActions.map(({ act, labelScan, btnTitleScan }) => {
                                const btnClass = act.variant === "primary"
                                  ? "ast-btn is-primary"
                                  : act.variant === "danger"
                                    ? "ast-btn is-danger"
                                    : "ast-btn";
                                return jsx("button", {
                                  type: "button",
                                  className: btnClass,
                                  "data-t3-approval-decision": act.decision,
                                  "data-t3-approval-scope": act.scope ?? undefined,
                                  title: btnTitleScan ? scannedTextToPlainString(btnTitleScan) : undefined,
                                  disabled: controlsDisabled,
                                  onClick: (event) => void handleHostApprovalClick(item, act.decision, event),
                                  children: renderScannedText(jsx, labelScan),
                                }, act.decision);
                              }),
                            }, "btns"),
                          ],
                        }, "foot"),
                      ],
                    }, key);
                  }),
                }, "host-list")]
                : []),
              ...momentoApprovals.map((q) => {
                const busy = Boolean(submittingById[q.id]);
                const reasonVal = approvalReasonsById[q.id] ?? "";
                const resolvedOptions = resolveApprovalOptions(q);
                const approveOption = resolvedOptions?.approveOption ?? null;
                const denyOption = resolvedOptions?.denyOption ?? null;
                const approveLabel = approveOption?.label || "Approve";
                const denyLabel = denyOption?.label || (q.approval ? "Decline" : "Deny");
                const details = extractApprovalDetails(q.approval, q.asked_by);
                const durationControl = getDurationControl(q.approval);
                const durationSpec = durationControl ? resolveDurationControlSpec(durationControl) : null;
                const selectedDurationSecs = durationSpec
                  ? (durationSecsById[q.id] ?? durationSpec.requestedSecs)
                  : null;
                const durationInputText = durationSpec
                  ? (q.id in durationInputById ? durationInputById[q.id] : formatDurationInput(selectedDurationSecs))
                  : "";
                const durationError = durationSpec
                  ? (q.id in durationErrorById ? durationErrorById[q.id] : validateDurationValue(selectedDurationSecs, durationSpec))
                  : null;
                const sliderIndex = durationSpec
                  ? nearestStopIndex(durationSpec.stops, selectedDurationSecs)
                  : 0;
                const binaryPromptText = !q.approval && typeof q.prompts?.[0]?.prompt === "string" && q.prompts[0].prompt.trim()
                  ? q.prompts[0].prompt.trim()
                  : "";
                const cardTitle = q.approval?.title || q.title || "Approval required";
                const summaryText = q.approval?.summary || q.context || "";
                const approvalReasonText = typeof q.approval?.reason === "string" && q.approval.reason.trim()
                  ? q.approval.reason.trim()
                  : "";
                const optionDescriptions = !q.approval
                  ? [
                    ...(approveOption?.description ? [{ label: approveLabel, description: approveOption.description }] : []),
                    ...(denyOption?.description ? [{ label: denyLabel, description: denyOption.description }] : []),
                  ]
                  : EMPTY_LIST;
                const qProject = q.project ?? projectKey ?? null;
                const qThreadTitle = resolveQuestionThreadLabel(q, threadTitles);
                const qThreadTarget = resolveQuestionThreadTarget(q);
                const qMomentoHref = buildCanonicalQuestionUrl(momentoOrigin, q.id);
                const actionBadge = q.approval?.action ? formatActionBadge(q.approval.action) : "Approval";
                const scopeLabel = q.approval
                  ? formatGrantScope(q.approval.grant_scope ?? q.approval.scope)
                  : null;
                const expiry = q.approval
                  ? formatExpiryCountdown(q.approval.expires_at ?? q.approval.expiry, nowMs)
                  : null;

                return jsx("div", {
                  className: "ast-qview mo-ap-card",
                  "data-t3-momento-approval-id": q.id,
                  "data-approval-card": "1",
                  children: [
                    jsx("div", {
                      className: "ast-qmeta",
                      children: [
                        jsx("div", {
                          className: "ast-qmeta-row",
                          children: [
                            jsx("span", {
                              className: "ast-qmeta-title",
                              title: cardTitle,
                              children: cardTitle,
                            }, "title"),
                            jsx("span", {
                              className: "ast-qmeta-links",
                              children: renderRowIconLinks(jsx, {
                                momentoHref: qMomentoHref,
                                momentoLabel: "Open approval in Momento",
                                threadTarget: qThreadTarget,
                                t3Label: "Open thread in T3",
                                onOpenThread: handleOpenThread,
                              }, "links"),
                            }, "mlinks"),
                          ],
                        }, "row"),
                        renderMetaProjectLine(jsx, {
                          projectKey: qProject,
                          iconUrl: resolveProjectIconUrl(qProject),
                          threadTitle: qThreadTitle,
                          className: "mo-ap-meta-line",
                        }, "meta-line"),
                      ],
                    }, "meta"),
                    jsx("div", {
                      className: "ast-qbody mo-ap-body",
                      children: [
                        ...(q.approval
                          ? [jsx("div", {
                            className: "mo-ap-badges",
                            children: [
                              jsx("span", { className: "mo-ap-badge is-action", children: actionBadge }, "action"),
                              ...(scopeLabel
                                ? [jsx("span", { className: "mo-ap-badge", "data-ap-scope": "1", children: scopeLabel }, "scope")]
                                : []),
                              ...(expiry
                                ? [jsx("span", {
                                  className: `mo-ap-expiry${expiry.expired ? " is-expired" : expiry.urgent ? " is-urgent" : ""}`,
                                  "data-ap-expiry": "1",
                                  children: expiry.label,
                                }, "expiry")]
                                : []),
                            ],
                          }, "badges")]
                          : []),
                        jsx("div", {
                          className: "mo-ap-heading",
                          children: [
                            jsx("div", { className: "mo-ap-title", children: cardTitle }, "t"),
                            ...(summaryText
                              ? [jsx("div", { className: "mo-ap-summary", children: summaryText }, "s")]
                              : []),
                            ...(approvalReasonText
                              ? [jsx("div", { className: "mo-ap-reason", children: approvalReasonText }, "r")]
                              : []),
                            ...(binaryPromptText
                              ? [jsx("div", {
                                className: "mo-ap-summary",
                                "data-t3-approval-prompt": "true",
                                children: binaryPromptText,
                              }, "bp")]
                              : []),
                          ],
                        }, "head"),
                        ...(optionDescriptions.length > 0
                          ? [jsx("dl", {
                            className: "mo-ap-meta-grid",
                            "data-t3-approval-option-descriptions": "true",
                            children: optionDescriptions.map((opt) => jsx("div", {
                              className: "mo-ap-meta-item",
                              children: [
                                jsx("dt", { children: opt.label }, "dt"),
                                jsx("dd", { children: opt.description }, "dd"),
                              ],
                            }, opt.label)),
                          }, "opt-descs")]
                          : []),
                        ...(details.length > 0
                          ? [jsx("dl", {
                            className: "mo-ap-meta-grid",
                            "data-t3-approval-details": "true",
                            children: details.map((row) => jsx("div", {
                              className: "mo-ap-meta-item",
                              children: [
                                jsx("dt", { children: row.label }, "dt"),
                                jsx("dd", { children: row.value }, "dd"),
                              ],
                            }, row.label)),
                          }, "details")]
                          : []),
                        ...(durationSpec
                          ? [jsx("div", {
                            className: "mo-ap-controls",
                            children: jsx("div", {
                              className: "mo-ap-control",
                              "data-t3-duration-control": q.id,
                              onClick: (event) => { event?.stopPropagation?.(); },
                              onKeyDown: (event) => { event?.stopPropagation?.(); },
                              children: [
                                jsx("div", {
                                  className: "mo-ap-control-head",
                                  children: [
                                    jsx("span", { className: "mo-ap-control-label", children: durationSpec.label }, "dlbl"),
                                    jsx("span", {
                                      className: "mo-ap-control-readout",
                                      children: [
                                        jsx("span", {
                                          className: "mo-ap-control-val",
                                          "data-t3-duration-badge": q.id,
                                          "data-t3-duration-value": String(selectedDurationSecs),
                                          children: formatDurationLabel(selectedDurationSecs),
                                        }, "dval"),
                                        ...(durationSpec.allowCustom
                                          ? [jsx("input", {
                                            type: "text",
                                            className: `mo-ap-input mo-ap-duration-input${durationError ? " is-invalid" : ""}`,
                                            "data-t3-duration-input": q.id,
                                            "aria-label": "Custom duration",
                                            disabled: busy,
                                            placeholder: "e.g. 90m",
                                            value: durationInputText,
                                            onChange: (event) => {
                                              const val = event?.target?.value ?? "";
                                              setDurationInputById((prev) => ({ ...prev, [q.id]: val }));
                                              const parsed = parseCustomDurationInput(val, {
                                                minSecs: durationSpec.minSecs,
                                                maxSecs: durationSpec.maxSecs,
                                                allowCustom: durationSpec.allowCustom,
                                                allowedSecs: durationSpec.stops,
                                              });
                                              if (parsed.ok) {
                                                setDurationSecsById((prev) => ({ ...prev, [q.id]: parsed.secs }));
                                                setDurationErrorById((prev) => ({ ...prev, [q.id]: null }));
                                              } else {
                                                setDurationErrorById((prev) => ({ ...prev, [q.id]: parsed.error }));
                                              }
                                            },
                                            onKeyDown: (event) => { event?.stopPropagation?.(); },
                                          }, "custom-input")]
                                          : []),
                                      ],
                                    }, "readout"),
                                  ],
                                }, "dur-header"),
                                jsx("input", {
                                  type: "range",
                                  className: "mo-ap-range",
                                  "data-t3-duration-slider": q.id,
                                  "aria-label": "Duration slider",
                                  "aria-valuetext": formatDurationLabel(selectedDurationSecs),
                                  min: 0,
                                  max: Math.max(0, durationSpec.stops.length - 1),
                                  step: 1,
                                  disabled: busy,
                                  value: sliderIndex,
                                  onChange: (event) => {
                                    const rawIdx = Number.parseInt(String(event?.target?.value ?? ""), 10);
                                    const clampedIdx = Number.isFinite(rawIdx)
                                      ? Math.max(0, Math.min(durationSpec.stops.length - 1, rawIdx))
                                      : 0;
                                    const nextSecs = durationSpec.stops[clampedIdx];
                                    if (typeof nextSecs === "number" && Number.isFinite(nextSecs)) {
                                      setDurationSecsById((prev) => ({ ...prev, [q.id]: nextSecs }));
                                      setDurationInputById((prev) => ({ ...prev, [q.id]: formatDurationInput(nextSecs) }));
                                      setDurationErrorById((prev) => ({ ...prev, [q.id]: null }));
                                    }
                                  },
                                  onKeyDown: (event) => { event?.stopPropagation?.(); },
                                }, "dur-slider"),
                                jsx("div", {
                                  className: "mo-ap-range-meta",
                                  children: [
                                    jsx("span", { children: formatDurationLabel(durationSpec.sliderMinSecs) }, "min"),
                                    jsx("span", { children: `Requested: ${formatDurationLabel(durationSpec.requestedSecs)}` }, "req"),
                                    jsx("span", { children: formatDurationLabel(durationSpec.sliderMaxSecs) }, "max"),
                                  ],
                                }, "dur-bounds"),
                                ...(durationError
                                  ? [jsx("div", {
                                    className: "mo-ap-control-error",
                                    role: "alert",
                                    "data-t3-duration-error": q.id,
                                    children: durationError,
                                  }, "dur-err")]
                                  : []),
                              ],
                            }, "duration-control"),
                          }, "controls")]
                          : []),
                        jsx("div", {
                          className: "mo-ap-note-wrap",
                          children: jsx("input", {
                            type: "text",
                            className: "mo-ap-input",
                            "data-t3-approval-reason": q.id,
                            disabled: busy,
                            placeholder: "Optional note or reason...",
                            value: reasonVal,
                            onChange: (event) => {
                              const val = event?.target?.value ?? "";
                              setApprovalReasonsById((prev) => ({ ...prev, [q.id]: val }));
                            },
                            onKeyDown: (event) => { event?.stopPropagation?.(); },
                          }, "reason"),
                        }, "note-wrap"),
                      ],
                    }, "body"),
                    jsx("div", {
                      className: "ast-qfoot ast-qfoot-end",
                      children: jsx("div", {
                        className: "ast-qfoot-btns",
                        children: [
                          jsx("button", {
                            type: "button",
                            className: "ast-btn is-danger",
                            "data-t3-momento-decision": "declined",
                            disabled: busy,
                            onClick: (event) => void handleMomentoApprovalClick(q, "declined", event),
                            children: denyLabel,
                          }, "deny"),
                          jsx("button", {
                            type: "button",
                            className: "ast-btn is-primary",
                            "data-t3-momento-decision": "approved",
                            disabled: busy || Boolean(expiry?.expired) || Boolean(durationError),
                            onClick: (event) => void handleMomentoApprovalClick(q, "approved", event),
                            children: approveLabel,
                          }, "approve"),
                        ],
                      }, "btns"),
                    }, "foot"),
                  ],
                }, `momento:${q.id}`);
              }),
            ],
          }, "approvals-list"),
        ];
      }
    } else if (renderTab === "own") {
      if (activeTasks.length === 0) {
        panelChildren = [
          ...(staleBanner ? [staleBanner] : []),
          jsx("div", { className: "ast-empty", children: "No active tasks in this scope." }, "own-empty"),
        ];
      } else {
        const doneCount = activeTasks.filter((t) => t?.status === "done").length;
        const segments = buildPlanSegments(doneCount, activeTasks.length, primaryTask?.progress);
        const primaryProj = primaryTask?.project_key ?? primaryTask?.project ?? projectKey ?? null;
        const headerMomentoHref = buildCanonicalIssueUrl(momentoOrigin, primaryProj, primaryTask?.id);
        const headerThreadTarget = resolveIssueThreadTarget(primaryTask, context);
        panelChildren = [
          ...(staleBanner ? [staleBanner] : []),
          jsx("div", {
            className: "ast-head mo-project-header",
            children: [
              renderModelIcon(jsx, { model: primaryTask?.model, provider: primaryTask?.provider, size: 14, className: "ast-head-ico" }, "ico"),
              jsx("span", { className: "ast-head-title", title: headAgentLabel, children: headAgentLabel }, "title"),
              jsx("span", { className: "n", children: `${activeTasks.length} active` }, "n"),
              ...(headerMomentoHref || headerThreadTarget
                ? [jsx("span", {
                  className: "ast-qmeta-links",
                  children: renderRowIconLinks(jsx, {
                    momentoHref: headerMomentoHref,
                    momentoLabel: "Open in Momento",
                    threadTarget: headerThreadTarget,
                    t3Label: "Open thread in T3",
                    onOpenThread: handleOpenThread,
                  }, "hlinks"),
                }, "links")]
                : []),
            ],
          }, "head"),
          jsx("div", {
            className: "ast-bar",
            "aria-hidden": "true",
            children: segments.map((isDone, idx) => jsx("i", { className: isDone ? "done" : undefined }, `seg-${idx}`)),
          }, "bar"),
          jsx("ol", {
            className: "ast-steps",
            "data-t3-pill-tasks-list": "own",
            children: activeTasks.map((issue, idx) => {
              const isLive = issue.status === "in_progress" || issue.status === "running" || issue.status === "working" || idx === 0;
              const isDone = issue.status === "done";
              const isFirst = idx === 0;
              const isLast = idx === activeTasks.length - 1;
              const issueProj = issue.project_key ?? issue.project ?? projectKey ?? null;
              const elapsed = formatElapsedClock(issue.started_at ?? issue.updated_at, nowMs);
              const issueHref = buildCanonicalIssueUrl(momentoOrigin, issueProj, issue.id);
              const issueThreadTarget = resolveIssueThreadTarget(issue, context);
              const issueThreadTitle = resolveIssueThreadLabel(issue, threadTitles, context.threadTitle);
              return jsx("li", {
                className: "ast-step-item",
                "data-t3-pill-issue-id": issue.id,
                children: jsx("details", {
                  className: `ast-step${isLive ? " is-live" : ""}`,
                  children: [
                    jsx("summary", {
                      className: "ast-step-row",
                      children: [
                        jsx("span", {
                          className: "ast-step-rail",
                          "aria-hidden": "true",
                          children: [
                            jsx("span", { className: `ast-step-line${isFirst ? " is-hidden" : ""}${isDone ? " is-done" : ""}` }, "top"),
                            jsx("span", {
                              className: "ast-step-ico",
                              children: isDone
                                ? renderStepDoneIcon(jsx, "d")
                                : isLive
                                  ? renderRunIcon(jsx, "c-green", "r")
                                  : renderStepPlanIcon(jsx, "p"),
                            }, "ico"),
                            jsx("span", { className: `ast-step-line${isLast ? " is-hidden" : ""}${isDone ? " is-done" : ""}` }, "bot"),
                          ],
                        }, "rail"),
                        jsx("span", {
                          className: "ast-step-text",
                          children: [
                            jsx("span", { className: "lbl", title: issue.title || issue.id, children: issue.title || issue.id }, "lbl"),
                            renderMetaProjectLine(jsx, {
                              projectKey: issueProj,
                              iconUrl: resolveProjectIconUrl(issueProj),
                              threadTitle: issueThreadTitle,
                              className: "ast-step-meta-line",
                            }, "meta"),
                          ],
                        }, "txt"),
                        ...(elapsed ? [jsx("time", { children: elapsed }, "time")] : []),
                        ...(issueHref || issueThreadTarget
                          ? [renderRowIconLinks(jsx, {
                            momentoHref: issueHref,
                            momentoLabel: `Open ${issue.id} in Momento`,
                            threadTarget: issueThreadTarget,
                            t3Label: "Open thread in T3",
                            onOpenThread: handleOpenThread,
                          }, "ilinks")]
                          : []),
                      ],
                    }, "sum"),
                    jsx("div", {
                      className: "ast-step-detail-row",
                      children: [
                        jsx("span", {
                          className: "ast-step-detail-rail",
                          "aria-hidden": "true",
                          children: jsx("span", { className: `ast-step-line${isLast ? " is-hidden" : ""}` }, "line"),
                        }, "drail"),
                        jsx("div", {
                          className: "mo-detail",
                          children: [
                            jsx("div", {
                              className: "mo-kv",
                              children: [
                                jsx("span", { className: "mo-k", children: "ID" }, "k"),
                                jsx("span", { className: "mo-v mo-id", children: issue.id }, "v"),
                              ],
                            }, "kv-id"),
                            ...(issue.status
                              ? [jsx("div", {
                                className: "mo-kv",
                                children: [
                                  jsx("span", { className: "mo-k", children: "Status" }, "k"),
                                  jsx("span", { className: "mo-v", children: String(issue.status) }, "v"),
                                ],
                              }, "kv-st")]
                              : []),
                          ],
                        }, "detail"),
                      ],
                    }, "drow"),
                  ],
                }, "det"),
              }, issue.id);
            }),
          }, "steps"),
        ];
      }
    } else {
      /* Waiting tab */
      if (waitingTasks.length === 0) {
        panelChildren = [
          ...(staleBanner ? [staleBanner] : []),
          jsx("div", { className: "ast-empty", children: "No waiting tasks in this scope." }, "w-empty"),
        ];
      } else {
        panelChildren = [
          ...(staleBanner ? [staleBanner] : []),
          jsx("div", {
            className: "ast-head mo-project-header",
            children: [
              renderClockIcon(jsx, "ico"),
              jsx("span", { className: "ast-head-title", children: "Waiting" }, "title"),
              jsx("span", { className: "n", children: String(waitingTasks.length) }, "n"),
            ],
          }, "head"),
          jsx("div", {
            className: "ast-list",
            "data-t3-pill-tasks-list": "waiting",
            children: waitingTasks.map((issue) => {
              const issueProj = issue.project_key ?? issue.project ?? projectKey ?? null;
              const bars = waitingBarsForProgress(issue.progress);
              const issueHref = buildCanonicalIssueUrl(momentoOrigin, issueProj, issue.id);
              const issueThreadTarget = resolveIssueThreadTarget(issue, context);
              const issueThreadTitle = resolveIssueThreadLabel(issue, threadTitles, context.threadTitle);
              return jsx("div", {
                className: "ast-row",
                "data-t3-pill-issue-id": issue.id,
                children: [
                  jsx("span", {
                    className: "ast-row-ico",
                    "aria-hidden": "true",
                    children: renderModelIcon(jsx, { model: issue.model, provider: issue.provider, size: 15 }, "ico"),
                  }, "ico"),
                  jsx("span", {
                    className: "ast-row-main",
                    children: [
                      jsx("b", { title: issue.title || issue.id, children: issue.title || issue.id }, "b"),
                      renderMetaProjectLine(jsx, {
                        projectKey: issueProj,
                        iconUrl: resolveProjectIconUrl(issueProj),
                        threadTitle: issueThreadTitle,
                      }, "meta"),
                    ],
                  }, "main"),
                  jsx("span", {
                    className: "ast-row-bars",
                    "aria-hidden": "true",
                    children: bars.map((on, idx) => jsx("i", { className: on ? "on" : undefined }, `b-${idx}`)),
                  }, "bars"),
                  ...(issueHref || issueThreadTarget
                    ? [renderRowIconLinks(jsx, {
                      momentoHref: issueHref,
                      momentoLabel: `Open ${issue.id} in Momento`,
                      threadTarget: issueThreadTarget,
                      t3Label: "Open thread in T3",
                      onOpenThread: handleOpenThread,
                    }, "links")]
                    : []),
                ],
              }, issue.id);
            }),
          }, "list"),
        ];
      }
    }
  }

  /* ---- Render Bottom Pill Tab Strip (1:1 Momento + inline voice dock + degraded-only) ---- */
  const voiceDockNode = jsx("div", {
    ref: voiceDockRef,
    className: "t3-composer-voice-dock t3-np-voice-dock",
    "data-t3-voice-dock-slot": chatKey ?? "",
    "data-t3-native-voice-dock": "true",
    "data-voice-dock-active": voiceDockActive ? "true" : "false",
    "data-transcript-open": voiceDockActive && transcriptOpen ? "true" : "false",
    tabIndex: voiceDockActive ? 0 : undefined,
    "aria-expanded": voiceDockActive ? transcriptOpen : undefined,
    "aria-label": voiceDockActive ? "Toggle live voice transcript" : undefined,
    title: voiceDockActive ? (transcriptOpen ? "Hide live transcript" : "Click to show live transcript") : undefined,
    onKeyDown: onVoiceDockKeyDown,
  }, "inline-voice-dock");

  const hasRunning = !isMomentoUnavailable && activeCount > 0;
  const hasWaiting = !isMomentoUnavailable && waitingCount > 0;
  const hasInput = !isMomentoUnavailable && questionCount > 0;
  const hasApproval = approvalCount > 0;
  const hasExtra = hasWaiting || hasInput || hasApproval;

  const tabItems = [];
  if (hasRunning) {
    tabItems.push(
      jsx("div", {
        className: `ast-tab-group is-own${renderTab === "own" ? " is-selected" : ""}`,
        children: jsx("button", {
          type: "button",
          className: `ast-tab is-own${renderTab === "own" ? " is-selected" : ""}`,
          "data-t": "own",
          "data-segment": "active",
          "data-t3-pill-tab": "own",
          role: "tab",
          "aria-selected": renderTab === "own" ? "true" : "false",
          "aria-label": visuallyClosed
            ? (primaryElapsed ? `${ownLabel} ${primaryElapsed}, expand agent status` : `${ownLabel}, expand agent status`)
            : (primaryElapsed ? `${ownLabel} ${primaryElapsed}` : ownLabel),
          onClick: (event) => handleSelectTab("own", event),
          children: [
            renderActiveAgentRing(jsx, { model: primaryTask?.model, provider: primaryTask?.provider, paused: false }, "ring"),
            renderRunIcon(jsx, "c-green", "run"),
            ...(!visuallyClosed
              ? [jsx("span", { className: "lbl", title: ownLabel, children: ownLabel }, "lbl")]
              : []),
            ...(primaryElapsed ? [jsx("time", { children: primaryElapsed }, "time")] : []),
          ],
        }, "btn-own"),
      }, "tab-own"),
    );
  }
  if (hasRunning && hasExtra) {
    tabItems.push(jsx("span", { className: "ast-div", "aria-hidden": "true" }, "div"));
  }
  if (hasWaiting) {
    tabItems.push(
      jsx("button", {
        type: "button",
        className: `ast-tab${renderTab === "waiting" ? " is-selected" : ""}`,
        "data-t": "waiting",
        "data-segment": "waiting",
        "data-t3-pill-tab": "waiting",
        role: "tab",
        "aria-selected": renderTab === "waiting" ? "true" : "false",
        "aria-label": `${waitingCount} waiting`,
        title: `${waitingCount} waiting`,
        onClick: (event) => handleSelectTab("waiting", event),
        children: [
          renderClockIcon(jsx, "ico"),
          jsx("b", { children: String(waitingCount) }, "cnt"),
        ],
      }, "tab-waiting"),
    );
  }
  if (hasInput) {
    tabItems.push(
      jsx("button", {
        type: "button",
        className: `ast-tab${renderTab === "input" ? " is-selected" : ""}`,
        "data-t": "input",
        "data-segment": "needs",
        "data-t3-pill-tab": "input",
        role: "tab",
        "aria-selected": renderTab === "input" ? "true" : "false",
        "aria-label": `${questionCount} needs you`,
        title: `${questionCount} needs you`,
        onClick: (event) => handleSelectTab("input", event),
        children: [
          renderQuestionIcon(jsx, "ico"),
          jsx("b", { children: String(questionCount) }, "cnt"),
        ],
      }, "tab-input"),
    );
  }
  if (hasApproval) {
    tabItems.push(
      jsx("button", {
        type: "button",
        className: `ast-tab${renderTab === "approval" ? " is-selected" : ""}`,
        "data-t": "approval",
        "data-segment": "approval",
        "data-t3-pill-tab": "approval",
        "data-t3-pill-approval-amber": "true",
        role: "tab",
        "aria-selected": renderTab === "approval" ? "true" : "false",
        "aria-label": `${approvalCount} needs approval`,
        title: `${approvalCount} needs approval`,
        onClick: (event) => handleSelectTab("approval", event),
        children: [
          renderApprovalIcon(jsx, "ico"),
          jsx("b", { children: String(approvalCount) }, "cnt"),
        ],
      }, "tab-approval"),
    );
  }

  const barChildren = isDegradedOnly
    ? [
      jsx("div", {
        className: "t3-np-degraded-status",
        role: "status",
        "data-t3-pill-load-error": "true",
        children: [
          jsx("span", { className: "t3-np-degraded-dot", "aria-hidden": "true" }, "dot"),
          jsx("span", { className: "t3-np-degraded-label", title: loadError, children: "Momento unavailable" }, "lbl"),
          jsx("button", {
            type: "button",
            className: "t3-np-inline-retry",
            "data-t3-pill-retry": "true",
            disabled: retrying,
            onClick: handleRetryLoad,
            children: retrying ? "Retrying…" : "Retry",
          }, "retry"),
        ],
      }, "degraded-status"),
      voiceDockNode,
    ]
    : [
      ...tabItems,
      ...(isMomentoUnavailable
        ? [jsx("button", {
          type: "button",
          className: "t3-np-inline-retry",
          "data-t3-pill-load-error": "true",
          "data-t3-pill-retry": "true",
          disabled: retrying,
          title: `Momento unavailable: ${loadError}`,
          onClick: handleRetryLoad,
          children: retrying ? "Retrying…" : "Retry Momento",
        }, "inline-retry-momento")]
        : []),
      // Inline compact native voice dock: ALWAYS directly right of Approvals and left of collapse chevron.
      voiceDockNode,
      ...(!visuallyClosed
        ? [jsx("button", {
          type: "button",
          className: "ast-chev",
          "data-close": "1",
          "data-t3-pill-toggle": "true",
          "aria-expanded": "true",
          "aria-label": "Collapse",
          title: "Collapse",
          onClick: handleToggleExpanded,
          children: renderDownChevIcon(jsx, "chev"),
        }, "pill-chevron")]
        : []),
    ];

  return jsx("div", {
    className: `t3-native-bottom-pill${effectiveExpanded ? " is-expanded" : " is-collapsed"}`,
    "data-t3-native-bottom-pill": "true",
    "data-pill-kind": "native",
    "data-t3-pill-container": `native:${widgetId}`,
    "data-t3-pill-widget-id": widgetId,
    "data-t3-pill-scope": scope,
    "data-expanded": effectiveExpanded ? "true" : "false",
    "data-voice-dock-active": voiceDockActive ? "true" : "false",
    onClick: handleContainerStopPropagation,
    onKeyDown: handleContainerKeyDown,
    onKeyUp: handleContainerStopPropagation,
    children: jsx("div", {
      ref: shellRef,
      className: `ast-shell${visuallyClosed ? " is-closed" : ""}${isHeightAnim ? " is-height-anim" : ""}${!effectiveExpanded && holdOpen ? " is-collapsing" : ""}${!visuallyClosed && renderIsWide ? " is-wide" : ""}`,
      children: [
        ...(visuallyClosed && staleBanner ? [staleBanner] : []),
        ...(!visuallyClosed
          ? [jsx("div", {
            className: `ast-panel${renderIsWide ? " is-qview" : " is-fixed-h"} is-fade`,
            role: "region",
            "aria-label": panelAriaLabel,
            "aria-hidden": !effectiveExpanded && holdOpen ? "true" : undefined,
            "data-t3-pill-popover": "true",
            "data-t3-pill-active-tab": renderTab,
            children: panelChildren,
          }, "pill-panel")]
          : []),
        jsx("div", {
          className: "ast-tabs-wrap",
          children: jsx("div", {
            className: `ast-tabs${isDegradedOnly ? " is-degraded" : ""}`,
            role: isDegradedOnly ? undefined : "tablist",
            "aria-label": isDegradedOnly ? undefined : "Agent status",
            "data-t3-pill-bar": "true",
            "data-t3-pill-degraded": isDegradedOnly ? "true" : undefined,
            children: barChildren,
          }, "pill-bar"),
        }, "tabs-wrap"),
      ],
    }, "ast-shell"),
  });
}
