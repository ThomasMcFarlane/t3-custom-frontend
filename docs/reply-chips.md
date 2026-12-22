# Agent-to-User Message Reply Chips

Assistant responses can reference one or more prior user messages with line-level reply markers. The custom frontend renders each marker as a clickable reply chip above the following markdown block. Clicking a resolved chip scrolls the timeline to the referenced user message and applies a 2-second highlight pulse.

## Marker Syntax

Place each marker on its own line outside fenced code blocks (` ``` ` or `~~~`):

```markdown
[[reply:id=<messageId>]]
[[reply:"<short quote>"]]
[[reply:id=<messageId> "<short quote>"]]
```

- `[[reply:id=<messageId>]]`: matches an exact prior user message ID in the timeline and displays the user message preview on the chip.
- `[[reply:"<short quote>"]]`: matches the newest prior user message whose normalised text contains `<short quote>` (case-insensitive, collapsed whitespace) and displays `<short quote>` verbatim on the chip. Escape double quotes inside the quote as `\"`.
- `[[reply:id=<messageId> "<short quote>"]]`: treats `<messageId>` as authoritative and displays `<short quote>` verbatim on the chip (both when resolved and as the fallback label when that message is outside loaded history).

Raw marker lines are removed from the rendered markdown. Markers inside fenced code blocks are ignored and stay literal. Incomplete trailing `[[reply:` lines are suppressed while the response streams.

## Behaviour and Fallbacks

- **Prior-only resolution**: lookups inspect only user messages before the current assistant message. If the assistant message index is unknown, all user messages are searched.
- **Excerpt display and sub-part highlighting**: when a marker includes a quote (`[[reply:"<excerpt>"]]` or `[[reply:id=<messageId> "<excerpt>"]]`), the chip displays that exact excerpt. Clicking the chip scrolls to the target user message and highlights the matched excerpt range via the CSS Custom Highlight API (`::highlight(t3-reply-excerpt)`). If the excerpt does not match rendered DOM text or `CSS.highlights` is unavailable, it falls back to pulsing the full user message (`data-trial-reply-highlight`).
- **Multiple interleaved replies**: one assistant message can include several markers to answer queued user messages or separate sub-parts of a single user message independently.
- **Unresolved targets**: if a message ID is truncated from history or a quote does not match, the chip still renders with the fallback quote (or ID) in a disabled, non-jumping state.

## Examples for `.ais`, `inbox`, and `momento-orchestrator`

### Single reply by quote

```markdown
[[reply:"Did the staging deploy finish?"]]
Yes. The rollout completed cleanly and readiness probes are green.
```

### Multiple queued user messages in one response

```markdown
[[reply:id=msg-101 "Check CI on PR #9"]]
CI is green on PR #9. All Node and Python tests passed.

[[reply:id=msg-102 "Should we defer the icon cleanup?"]]
Yes. I logged a deferred Momento issue for owner triage.
```

### Multiple sub-parts of one user message

```markdown
[[reply:"Alpha deploy"]]
Alpha finished rolling out cleanly.

[[reply:"Beta PR #9"]]
Beta PR #9 is green and ready to merge.

[[reply:"Gamma alerts"]]
No active alerts remain on Gamma.
```

### Fallback label when referencing older history

```markdown
[[reply:id=msg-014 "Keep the canary limit at 10%"]]
The updated rollout keeps the 10% canary stage intact.
```
