import assert from "node:assert/strict";
import test from "node:test";
import {
  isSystemEventMessage,
  parseSystemEventMessage,
  renderSystemEventOrUserRow,
  summariseAnswers,
  SystemEventRow,
} from "../src/system-event-rows.mjs";

function createFakeJsx() {
  return {
    jsx(type, props, key) {
      return { type, props, key };
    },
    jsxs(type, props, key) {
      return { type, props, key };
    },
  };
}

function createFakeReact(initialState = []) {
  const states = [...initialState];
  let cursor = 0;
  return {
    useState(init) {
      const idx = cursor++;
      if (idx >= states.length) {
        states[idx] = typeof init === "function" ? init() : init;
      }
      const setState = (next) => {
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    reset() {
      cursor = 0;
    },
    _states: states,
  };
}

function collectByClass(node, className, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) collectByClass(child, className, out);
    return out;
  }
  const cls = node.props?.className;
  if (typeof cls === "string" && cls.split(/\s+/).includes(className)) {
    out.push(node);
  }
  if (node.props?.children !== undefined) {
    collectByClass(node.props.children, className, out);
  }
  return out;
}

test("parseSystemEventMessage parses [momento-bridge] question.answered with multi-line JSON", () => {
  const raw = [
    "[momento-bridge] question.answered",
    "question_id: q_abc123",
    "title: Deploy strategy",
    "answered_by: Thomas",
    "answers:",
    '{"strategy": "canary", "rollback": true}',
  ].join("\n");

  const parsed = parseSystemEventMessage(raw);
  assert.ok(parsed);
  assert.equal(parsed.kind, "momento-question-answered");
  assert.equal(parsed.badge, "Momento");
  assert.equal(parsed.eventType, "question.answered");
  assert.equal(parsed.questionId, "q_abc123");
  assert.equal(parsed.title, "Deploy strategy");
  assert.equal(parsed.answeredBy, "Thomas");
  assert.deepEqual(parsed.answers, { strategy: "canary", rollback: true });
  assert.equal(parsed.answerSummary, "strategy: canary, rollback: true");
  assert.equal(parsed.answersJson, JSON.stringify({ strategy: "canary", rollback: true }, null, 2));
});

test("parseSystemEventMessage handles inline JSON answers and invalid JSON fallback", () => {
  const inline = [
    "[momento-bridge] question.answered",
    "question_id: mo-123456",
    "title: Choose env",
    "answered_by: owner",
    'answers: {"env": "staging"}',
  ].join("\n");
  const parsedInline = parseSystemEventMessage(inline);
  assert.equal(parsedInline.answerSummary, "env: staging");
  assert.equal(parsedInline.questionId, "mo-123456");

  const invalid = [
    "[momento-bridge] question.answered",
    "question_id: q_bad",
    "title: Broken payload",
    "answers:",
    "plain text answer here",
  ].join("\n");
  const parsedInvalid = parseSystemEventMessage(invalid);
  assert.equal(parsedInvalid.answers, null);
  assert.equal(parsedInvalid.answersJson, null);
  assert.equal(parsedInvalid.answerSummary, "plain text answer here");
});

test("parseSystemEventMessage handles leading whitespace and generic [momento-bridge] / [system-event]", () => {
  const genericMomento = parseSystemEventMessage("  \n[momento-bridge] question.dismissed\nquestion_id: q_99\n");
  assert.ok(genericMomento);
  assert.equal(genericMomento.kind, "momento-bridge");
  assert.equal(genericMomento.badge, "Momento");
  assert.equal(genericMomento.summary, "question.dismissed");

  const genericSystem = parseSystemEventMessage("[system-event] ci.completed\nstatus: green");
  assert.ok(genericSystem);
  assert.equal(genericSystem.kind, "system-event");
  assert.equal(genericSystem.badge, "System");
  assert.equal(genericSystem.summary, "ci.completed");
});

test("origin metadata gating respects creationSource and createdBy when present", () => {
  const systemText = "[system-event] ci.completed\nstatus: green";
  const momentoText = "[momento-bridge] question.answered\nquestion_id: q1\ntitle: T";

  // Forwarded non-human metadata matches
  assert.ok(parseSystemEventMessage(systemText, { message: { creationSource: "mcp" } }));
  assert.ok(parseSystemEventMessage(systemText, { message: { createdBy: "agent" } }));
  assert.ok(parseSystemEventMessage(systemText, { projectedItem: { item: { creationSource: "mcp" } } }));

  // Explicitly human metadata does NOT collapse into system row
  assert.equal(parseSystemEventMessage(systemText, { message: { creationSource: "user" } }), null);
  assert.equal(parseSystemEventMessage(systemText, { message: { createdBy: "human" } }), null);
  assert.equal(parseSystemEventMessage(momentoText, { message: { creationSource: "user" } }), null);

  // When metadata is absent (current ReadOnlyThreadTimeline), prefix fallback still works
  assert.ok(parseSystemEventMessage(systemText, { message: { id: "m1", role: "user", text: systemText } }));
  assert.ok(parseSystemEventMessage(momentoText, { message: { id: "m2", role: "user", text: momentoText } }));
});

test("normal user messages return null and pass through untouched", () => {
  assert.equal(parseSystemEventMessage("Hello, please fix the bug."), null);
  assert.equal(parseSystemEventMessage("Here is an example: [momento-bridge] mid-sentence"), null);
  assert.equal(parseSystemEventMessage("Quoted [system-event] text"), null);
  assert.equal(isSystemEventMessage({ role: "user", text: "Just a normal prompt" }), false);

  const jsx = createFakeJsx();
  const React = createFakeReact();
  const sentinelUser = { kind: "user-bubble" };
  const sentinelAuto = { kind: "auto-bubble" };

  const userOut = renderSystemEventOrUserRow({
    React,
    jsx,
    row: { message: { text: "Normal user message" } },
    parsedMessage: { text: "Normal user message", attribution: null },
    renderAutomation: () => sentinelAuto,
    renderUser: () => sentinelUser,
  });
  assert.equal(userOut, sentinelUser);

  const autoOut = renderSystemEventOrUserRow({
    React,
    jsx,
    row: { message: { text: "Scheduled task run" } },
    parsedMessage: { text: "Scheduled task run", attribution: "automation" },
    renderAutomation: () => sentinelAuto,
    renderUser: () => sentinelUser,
  });
  assert.equal(autoOut, sentinelAuto);
});

test("SystemEventRow renders compact single-line summary and toggles expanded details", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const raw = [
    "[momento-bridge] question.answered",
    "question_id: q_42",
    "title: Release target",
    "answered_by: Thomas",
    "answers:",
    '{"env": "prod", "region": "eu"}',
  ].join("\n");
  const parsed = parseSystemEventMessage(raw);

  // Collapsed render
  React.reset();
  const collapsed = SystemEventRow({ React, jsx, parsed, note: null });
  assert.equal(collapsed.props.className, "t3-system-event-row");
  assert.equal(collapsed.props["data-t3-system-event"], "momento-question-answered");

  const toggles = collectByClass(collapsed, "t3-system-event-toggle");
  assert.equal(toggles.length, 1);
  assert.equal(toggles[0].props["aria-expanded"], false);
  assert.equal(collectByClass(collapsed, "t3-system-event-badge")[0].props.children, "Momento");
  assert.equal(collectByClass(collapsed, "t3-system-event-summary")[0].props.children, "Release target");
  assert.equal(collectByClass(collapsed, "t3-system-event-id")[0].props.children, "q_42");
  assert.equal(collectByClass(collapsed, "t3-system-event-answer")[0].props.children, "env: prod, region: eu");
  assert.equal(collectByClass(collapsed, "t3-system-event-details").length, 0);

  // Click toggle to expand
  toggles[0].props.onClick();
  React.reset();
  const expanded = SystemEventRow({ React, jsx, parsed, note: null });
  const expandedToggle = collectByClass(expanded, "t3-system-event-toggle")[0];
  assert.equal(expandedToggle.props["aria-expanded"], true);

  const details = collectByClass(expanded, "t3-system-event-details");
  assert.equal(details.length, 1);
  const pre = collectByClass(details[0], "t3-system-event-raw")[0];
  assert.ok(pre.props.children.includes('"env": "prod"'));
  assert.ok(pre.props.children.includes('"region": "eu"'));

  const metaValues = collectByClass(details[0], "t3-system-event-meta-value").map((n) => n.props.children);
  assert.deepEqual(metaValues, ["q_42", "Thomas", "Release target"]);

  // Click toggle again to collapse
  expandedToggle.props.onClick();
  React.reset();
  const reCollapsed = SystemEventRow({ React, jsx, parsed, note: null });
  assert.equal(collectByClass(reCollapsed, "t3-system-event-details").length, 0);
});

test("summariseAnswers handles arrays, empty objects, primitives, and truncation", () => {
  assert.equal(summariseAnswers(["a", "b", "c"]), "a, b, c");
  assert.equal(summariseAnswers({}), "{}");
  assert.equal(summariseAnswers(true), "true");
  assert.equal(summariseAnswers(42), "42");
  const longText = "x".repeat(250);
  const truncated = summariseAnswers(longText);
  assert.ok(truncated.length <= 180);
  assert.ok(truncated.endsWith("…"));
});
