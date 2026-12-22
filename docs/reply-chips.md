# Agent-to-User Message Reply Chips

Assistant responses can reference one or more prior user messages with line-level reply markers. The custom frontend renders each marker as a clickable reply chip above the following markdown block. Clicking a resolved chip scrolls the timeline to the referenced user message and applies a 2-second highlight pulse.

## Marker Syntax

Place each marker on its own line outside fenced code blocks (` ``` ` or `~~~`):

```markdown
[[reply:id=<messageId>]]
[[reply:"<short quote>"]]
[[reply:id=<messageId> "<short quote>"]]
```

- `[[reply:id=<messageId>]]`: matches an exact prior user message ID in the timeline.
- `[[reply:"<short quote>"]]`: matches the newest prior user message whose normalised text contains `<short quote>` (case-insensitive, collapsed whitespace). Escape double quotes inside the quote as `\"`.
- `[[reply:id=<messageId> "<short quote>"]]`: treats `<messageId>` as authoritative and uses `<short quote>` as the fallback chip label if that message is outside loaded history.

Raw marker lines are removed from the rendered markdown. Markers inside fenced code blocks are ignored and stay literal. Incomplete trailing `[[reply:` lines are suppressed while the response streams.

## Behaviour and Fallbacks

- **Prior-only resolution**: lookups inspect only user messages before the current assistant message. If the assistant message index is unknown, all user messages are searched.
- **Multiple interleaved replies**: one assistant message can include several markers to answer queued user messages in order.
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

### Fallback label when referencing older history

```markdown
[[reply:id=msg-014 "Keep the canary limit at 10%"]]
The updated rollout keeps the 10% canary stage intact.
```
