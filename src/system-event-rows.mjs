// Compact, muted system/event row renderer for MCP and Momento bridge deliveries.

const MOMENTO_BRIDGE_PREFIX = "[momento-bridge]";
const MOMENTO_BRIDGE_COLON_PREFIX = "[momento-bridge:";
const SYSTEM_EVENT_PREFIX = "[system-event]";

const MAX_SUMMARY_LENGTH = 180;
const MAX_ANSWER_DEPTH = 12;
const HEADER_KEY_RE = /^[a-zA-Z0-9_-]+$/;

function normaliseLower(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function parseHeaderLine(line) {
  if (typeof line !== "string") return null;
  const colonIdx = line.indexOf(":");
  if (colonIdx <= 0) return null;
  const rawKey = line.slice(0, colonIdx);
  if (!HEADER_KEY_RE.test(rawKey)) return null;
  return {
    key: rawKey.toLowerCase(),
    value: line.slice(colonIdx + 1).trim(),
  };
}

function truncateInline(value, maxLen = MAX_SUMMARY_LENGTH) {
  const collapsed = String(value ?? "").replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatAnswerValue(val, depth = 0) {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (depth >= MAX_ANSWER_DEPTH) return "[…]";
  if (Array.isArray(val)) {
    return val.map((item) => formatAnswerValue(item, depth + 1)).filter(Boolean).join(", ");
  }
  if (typeof val === "object") {
    const hasWidgetShape =
      Object.prototype.hasOwnProperty.call(val, "selected_labels") ||
      Object.prototype.hasOwnProperty.call(val, "selected_option_ids") ||
      Object.prototype.hasOwnProperty.call(val, "free_text");
    if (hasWidgetShape) {
      const labels = Array.isArray(val.selected_labels)
        ? val.selected_labels.map((item) => formatAnswerValue(item, depth + 1)).filter(Boolean)
        : [];
      const optionIds = labels.length === 0 && Array.isArray(val.selected_option_ids)
        ? val.selected_option_ids.map((item) => formatAnswerValue(item, depth + 1)).filter(Boolean)
        : [];
      const chosen = labels.length > 0 ? labels : optionIds;
      const freeText = typeof val.free_text === "string" ? val.free_text.trim() : "";
      const parts = [];
      if (chosen.length > 0) parts.push(chosen.join(", "));
      if (freeText) parts.push(freeText);
      return parts.join(" · ");
    }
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
      const joined = answers.map((item) => formatAnswerValue(item, 1)).filter(Boolean).join(", ");
      return truncateInline(joined || `${answers.length} items`);
    }
    if (typeof answers === "object") {
      const entries = Object.entries(answers);
      if (entries.length === 0) return "{}";
      const parts = entries.map(([k, v]) => {
        const formatted = formatAnswerValue(v, 1);
        return formatted ? `${k}: ${formatted}` : `${k}: ""`;
      });
      return truncateInline(parts.join(", "));
    }
  }
  return truncateInline(rawAnswers);
}

/**
 * Extract origin metadata safely from either the message or projected timeline item.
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

/**
 * Parse a user timeline message string as a system/event delivery.
 * Requires creationSource === "mcp" so human or optimistic messages can never be spoofed.
 * Returns null if the message should render as a normal user chat bubble.
 */
export function parseSystemEventMessage(text, options = {}) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const isMomentoBracket = trimmed.startsWith(MOMENTO_BRIDGE_PREFIX);
  const isMomentoColon = !isMomentoBracket && trimmed.startsWith(MOMENTO_BRIDGE_COLON_PREFIX);
  const isMomento = isMomentoBracket || isMomentoColon;
  const isSystem = trimmed.startsWith(SYSTEM_EVENT_PREFIX);
  if (!isMomento && !isSystem) return null;

  const meta = getMessageOriginMeta(options.message ?? null, options.projectedItem ?? null);
  if (meta.creationSource !== "mcp") {
    return null;
  }

  const lines = trimmed.split(/\r?\n/);
  const firstLine = lines[0] ?? "";
  let prefix = SYSTEM_EVENT_PREFIX;
  let restHeader = "";
  if (isMomentoBracket) {
    prefix = MOMENTO_BRIDGE_PREFIX;
    restHeader = firstLine.slice(prefix.length).trim();
  } else if (isMomentoColon) {
    const closeBracketIdx = firstLine.indexOf("]");
    if (closeBracketIdx > MOMENTO_BRIDGE_COLON_PREFIX.length) {
      prefix = firstLine.slice(0, closeBracketIdx + 1);
      restHeader = firstLine.slice(closeBracketIdx + 1).trim();
    } else {
      prefix = MOMENTO_BRIDGE_COLON_PREFIX;
      restHeader = firstLine.slice(prefix.length).trim();
    }
  } else {
    prefix = SYSTEM_EVENT_PREFIX;
    restHeader = firstLine.slice(prefix.length).trim();
  }
  const eventType = restHeader ? restHeader.split(/\s+/, 1)[0] : "";
  const bodyLines = lines.slice(1);

  const fields = {};
  let answersStartIndex = -1;
  let inlineAnswers = "";

  for (let i = 0; i < bodyLines.length; i += 1) {
    const line = bodyLines[i];
    const header = parseHeaderLine(line);
    if (!header) {
      // Stop parsing top-level key: value fields once freeform text starts.
      if (line.trim() !== "") break;
      continue;
    }
    if (header.key === "answers") {
      answersStartIndex = i;
      inlineAnswers = header.value;
      break;
    }
    fields[header.key] = header.value;
  }

  if (isMomento && eventType === "question.answered") {
    const rawAnswersParts = [];
    let hasTrailingSection = false;
    if (inlineAnswers) rawAnswersParts.push(inlineAnswers);
    if (answersStartIndex >= 0 && answersStartIndex + 1 < bodyLines.length) {
      const answerBlockLines = [];
      for (let i = answersStartIndex + 1; i < bodyLines.length; i += 1) {
        const line = bodyLines[i];
        if (answerBlockLines.length > 0 && line.startsWith("attachments:")) {
          hasTrailingSection = true;
          break;
        }
        answerBlockLines.push(line);
      }
      if (answerBlockLines.length > 0) {
        rawAnswersParts.push(answerBlockLines.join("\n"));
      }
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
    const decision = fields.decision || "";
    const answerSource = fields.answer_source || "";
    const parsedSummary = summariseAnswers(answers, rawAnswers);
    const answerSummary = decision && parsedSummary
      ? truncateInline(`${decision} · ${parsedSummary}`)
      : decision || parsedSummary;

    return {
      kind: "momento-question-answered",
      prefix,
      eventType,
      badge: "Momento",
      questionId,
      title,
      answeredBy,
      decision,
      answerSource,
      hasTrailingSection,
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
    if (parsed.decision) metaRows.push(["decision", parsed.decision]);
    if (parsed.answerSource) metaRows.push(["answer_source", parsed.answerSource]);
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
        children: parsed.hasTrailingSection
          ? parsed.rawText
          : parsed.answersJson || parsed.rawAnswers || parsed.rawText,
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
