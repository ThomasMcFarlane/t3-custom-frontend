// Compact, muted system/event row renderer for MCP and Momento bridge deliveries.

const MOMENTO_BRIDGE_PREFIX = "[momento-bridge]";
const SYSTEM_EVENT_PREFIX = "[system-event]";

const NON_HUMAN_CREATION_SOURCES = new Set(["mcp", "system", "automation", "bridge", "agent"]);
const NON_HUMAN_CREATED_BY = new Set(["agent", "system", "mcp", "automation", "bot"]);
const HUMAN_CREATION_SOURCES = new Set(["user", "human", "composer", "desktop", "web", "mobile"]);
const HUMAN_CREATED_BY = new Set(["user", "human"]);

const MAX_SUMMARY_LENGTH = 180;
const HEADER_KV_RE = /^([a-zA-Z0-9_-]+):\s*(.*)$/;

function normaliseLower(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function truncateInline(value, maxLen = MAX_SUMMARY_LENGTH) {
  const collapsed = String(value ?? "").replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatAnswerValue(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    return val.map((item) => formatAnswerValue(item)).filter(Boolean).join(", ");
  }
  if (typeof val === "object") {
    try {
      return JSON.stringify(val);
    } catch {
      return "[object]";
    }
  }
  return String(val);
}

/**
 * Summarise parsed JSON or raw answer content into a concise single-line string.
 */
export function summariseAnswers(answers, rawAnswers = "") {
  if (answers !== undefined && answers !== null) {
    if (typeof answers === "string") {
      return truncateInline(answers);
    }
    if (typeof answers === "number" || typeof answers === "boolean") {
      return String(answers);
    }
    if (Array.isArray(answers)) {
      const joined = answers.map((item) => formatAnswerValue(item)).filter(Boolean).join(", ");
      return truncateInline(joined || `${answers.length} items`);
    }
    if (typeof answers === "object") {
      const entries = Object.entries(answers);
      if (entries.length === 0) return "{}";
      const parts = entries.map(([k, v]) => {
        const formatted = formatAnswerValue(v);
        return formatted ? `${k}: ${formatted}` : `${k}: ""`;
      });
      return truncateInline(parts.join(", "));
    }
  }
  return truncateInline(rawAnswers);
}

/**
 * Extract origin metadata safely from either the message or projected timeline item.
 * Upstream ReadOnlyThreadTimeline does not always forward creationSource/createdBy.
 */
export function getMessageOriginMeta(message, projectedItem = null) {
  const item = projectedItem?.item ?? projectedItem ?? null;
  const creationSource = normaliseLower(message?.creationSource ?? item?.creationSource);
  const createdBy = normaliseLower(message?.createdBy ?? item?.createdBy);
  return {
    creationSource: creationSource || null,
    createdBy: createdBy || null,
  };
}

function isExplicitlyHuman(meta) {
  if (!meta) return false;
  if (meta.creationSource && HUMAN_CREATION_SOURCES.has(meta.creationSource)) return true;
  if (meta.createdBy && HUMAN_CREATED_BY.has(meta.createdBy)) return true;
  return false;
}

function isExplicitlyNonHuman(meta) {
  if (!meta) return false;
  if (meta.creationSource && NON_HUMAN_CREATION_SOURCES.has(meta.creationSource)) return true;
  if (meta.createdBy && NON_HUMAN_CREATED_BY.has(meta.createdBy)) return true;
  return false;
}

/**
 * Parse a user timeline message string as a system/event delivery.
 * Returns null if the message should render as a normal user chat bubble.
 */
export function parseSystemEventMessage(text, options = {}) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const isMomento = trimmed.startsWith(MOMENTO_BRIDGE_PREFIX);
  const isSystem = trimmed.startsWith(SYSTEM_EVENT_PREFIX);
  if (!isMomento && !isSystem) return null;

  const meta = getMessageOriginMeta(options.message ?? null, options.projectedItem ?? null);
  const hasOriginMeta = Boolean(meta.creationSource || meta.createdBy);

  // Never hide a genuine human message if upstream explicitly tags it as human.
  if (hasOriginMeta && isExplicitlyHuman(meta) && !isExplicitlyNonHuman(meta)) {
    return null;
  }

  // For [system-event], when origin metadata IS present, require a non-human origin.
  // When neither creationSource nor createdBy is forwarded to the DOM, safely match the prefix.
  if (isSystem && hasOriginMeta && !isExplicitlyNonHuman(meta)) {
    return null;
  }

  const prefix = isMomento ? MOMENTO_BRIDGE_PREFIX : SYSTEM_EVENT_PREFIX;
  const lines = trimmed.split(/\r?\n/);
  const firstLine = lines[0] ?? "";
  const restHeader = firstLine.slice(prefix.length).trim();
  const eventType = restHeader ? restHeader.split(/\s+/, 1)[0] : "";
  const bodyLines = lines.slice(1);

  const fields = {};
  let answersStartIndex = -1;
  let inlineAnswers = "";

  for (let i = 0; i < bodyLines.length; i += 1) {
    const line = bodyLines[i];
    const match = HEADER_KV_RE.exec(line);
    if (!match) {
      // Stop parsing top-level key: value fields once freeform text starts.
      if (line.trim() !== "") break;
      continue;
    }
    const key = match[1].toLowerCase();
    const value = match[2] ?? "";
    if (key === "answers") {
      answersStartIndex = i;
      inlineAnswers = value.trim();
      break;
    }
    fields[key] = value.trim();
  }

  if (isMomento && eventType === "question.answered") {
    const rawAnswersParts = [];
    if (inlineAnswers) rawAnswersParts.push(inlineAnswers);
    if (answersStartIndex >= 0 && answersStartIndex + 1 < bodyLines.length) {
      rawAnswersParts.push(bodyLines.slice(answersStartIndex + 1).join("\n"));
    }
    const rawAnswers = rawAnswersParts.join("\n").trim();
    let answers = null;
    let answersJson = null;
    if (rawAnswers) {
      try {
        answers = JSON.parse(rawAnswers);
        answersJson = JSON.stringify(answers, null, 2);
      } catch {
        answers = null;
        answersJson = null;
      }
    }

    const questionId = fields.question_id || fields.id || "";
    const title = fields.title || "";
    const answeredBy = fields.answered_by || "";
    const answerSummary = summariseAnswers(answers, rawAnswers);

    return {
      kind: "momento-question-answered",
      prefix,
      eventType,
      badge: "Momento",
      questionId,
      title,
      answeredBy,
      fields,
      answers,
      answersJson,
      rawAnswers,
      answerSummary,
      rawText: trimmed,
      meta,
    };
  }

  // Generic [momento-bridge] or [system-event] delivery
  const detailLines = bodyLines.filter((line) => line.trim().length > 0);
  const titleCandidate = fields.title || restHeader || (detailLines[0] ?? prefix);
  const summary = truncateInline(titleCandidate);
  const badge = isMomento ? "Momento" : "System";

  return {
    kind: isMomento ? "momento-bridge" : "system-event",
    prefix,
    eventType,
    badge,
    title: fields.title || "",
    fields,
    summary,
    rawText: trimmed,
    meta,
  };
}

/**
 * Convenience predicate for checking whether a timeline message row is a system event.
 */
export function isSystemEventMessage(message, projectedItem = null, parsedMessage = null) {
  const text = typeof parsedMessage?.text === "string"
    ? parsedMessage.text
    : typeof message?.text === "string"
      ? message.text
      : "";
  return parseSystemEventMessage(text, { message, projectedItem }) !== null;
}

function buildCompactSummaryText(parsed) {
  if (parsed.kind === "momento-question-answered") {
    const labelParts = [];
    if (parsed.title) labelParts.push(parsed.title);
    else if (parsed.questionId) labelParts.push(parsed.questionId);
    else labelParts.push("question.answered");
    return labelParts.join(" · ");
  }
  return parsed.summary || parsed.eventType || parsed.prefix;
}

/**
 * Render the compact, muted, expandable system/event row.
 */
export function SystemEventRow({
  React,
  jsx,
  parsed,
  note = null,
  defaultExpanded = false,
}) {
  const [expanded, setExpanded] = React.useState(Boolean(defaultExpanded));
  const jsxFn = jsx.jsx;
  const jsxsFn = jsx.jsxs ?? jsx.jsx;

  const isQuestionAnswered = parsed.kind === "momento-question-answered";
  const primarySummary = buildCompactSummaryText(parsed);
  const secondaryId = isQuestionAnswered && parsed.title && parsed.questionId
    ? parsed.questionId
    : "";
  const answerSummary = isQuestionAnswered ? parsed.answerSummary : "";

  const headerChildren = [
    jsxFn("span", {
      className: "t3-system-event-badge",
      children: parsed.badge,
    }),
    jsxFn("span", {
      className: "t3-system-event-summary",
      title: primarySummary,
      children: primarySummary,
    }),
  ];

  if (secondaryId) {
    headerChildren.push(
      jsxFn("span", {
        className: "t3-system-event-id",
        children: secondaryId,
      }),
    );
  }

  if (answerSummary) {
    headerChildren.push(
      jsxFn("span", {
        className: "t3-system-event-answer",
        title: answerSummary,
        children: answerSummary,
      }),
    );
  }

  headerChildren.push(
    jsxFn("span", {
      className: "t3-system-event-chevron",
      "aria-hidden": true,
      children: expanded ? "▾" : "▸",
    }),
  );

  const detailsChildren = [];
  if (isQuestionAnswered) {
    const metaRows = [];
    if (parsed.questionId) metaRows.push(["question_id", parsed.questionId]);
    if (parsed.answeredBy) metaRows.push(["answered_by", parsed.answeredBy]);
    if (parsed.title) metaRows.push(["title", parsed.title]);
    if (metaRows.length > 0) {
      detailsChildren.push(
        jsxsFn("dl", {
          className: "t3-system-event-meta",
          children: metaRows.map(([k, v]) =>
            jsxsFn("div", {
              className: "t3-system-event-meta-row",
              children: [
                jsxFn("dt", { className: "t3-system-event-meta-key", children: k }),
                jsxFn("dd", { className: "t3-system-event-meta-value", children: v }),
              ],
            }, k),
          ),
        }),
      );
    }
    detailsChildren.push(
      jsxFn("pre", {
        className: "t3-system-event-raw",
        children: parsed.answersJson || parsed.rawAnswers || parsed.rawText,
      }),
    );
  } else {
    detailsChildren.push(
      jsxFn("pre", {
        className: "t3-system-event-raw",
        children: parsed.rawText,
      }),
    );
  }

  const children = [
    jsxsFn("button", {
      type: "button",
      className: "t3-system-event-toggle",
      "aria-expanded": expanded,
      "data-scroll-anchor-ignore": true,
      onClick: () => setExpanded((prev) => !prev),
      children: headerChildren,
    }),
  ];

  if (expanded) {
    children.push(
      jsxsFn("div", {
        className: "t3-system-event-details",
        "data-thread-find-text": "true",
        children: detailsChildren,
      }),
    );
  }

  if (note) {
    children.push(
      jsxFn("div", {
        className: "t3-system-event-note",
        children: note,
      }),
    );
  }

  return jsxsFn("div", {
    className: "t3-system-event-row",
    "data-t3-system-event": parsed.kind,
    "data-user-message-attribution": "system-event",
    children,
  });
}

/**
 * Dispatcher called from ReadOnlyThreadTimeline's user message row component.
 * Normal user and automation messages pass through untouched.
 */
export function renderSystemEventOrUserRow({
  React,
  jsx,
  row,
  note = null,
  parsedMessage = null,
  renderAutomation,
  renderUser,
}) {
  const message = row?.message ?? null;
  const text = typeof parsedMessage?.text === "string"
    ? parsedMessage.text
    : typeof message?.text === "string"
      ? message.text
      : "";
  const parsed = parseSystemEventMessage(text, {
    message,
    projectedItem: row?.projectedItem ?? null,
  });

  if (parsed) {
    return jsx.jsx(SystemEventRow, {
      React,
      jsx,
      parsed,
      note,
    });
  }

  if (parsedMessage?.attribution === "automation") {
    return renderAutomation();
  }
  return renderUser();
}
