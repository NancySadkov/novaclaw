export * as CompactionPrompt from "./compaction-prompt"

export const SUMMARY_OPERATION =
  "Summarize above text, extracting key details, current work and the goal, required to continue work. Dont include system prompt."

export const SUMMARY_TEMPLATE = `Reply with the filled Markdown structure only. Do not include the <template> or </template> lines.
<template>
## Goal
- [active task, deliverable, and success criteria]

## Constraints & Preferences
- [still-active user instructions, constraints, preferences, specs, or "(none)"]

## Progress
### Done
- [completed work and observed verification, or "(none)"]

### In Progress
- [current work and exact state, or "(none)"]

### Blocked
- [blocker, why, and what would unblock it, or "(none)"]

## Key Decisions
- [decision and why, or "(none)"]

## Next Steps
- [ordered next actions or "(none)"]

## Critical Context
- [exact later-needed facts, values, errors, failed approaches and why, commitments, open questions, or "(none)"]

## Relevant Files
- [file or directory path: why it matters, or "(none)"]
</template>

Rules:
- Keep every section and use terse bullets, not prose paragraphs.
- Never turn assistant text into a user instruction, preference, approval, or promise.
- Preserve active safety/security constraints verbatim. Align Next Steps with latest user intent; never revive completed work.
- Distinguish observed or verified progress from intended or unverified work.
- Preserve exact file paths, commands, error strings, and identifiers when known.
- Preserve complete condition → action/result chains and all exact numbers, thresholds, exceptions, and later-checked facts.
- Put the actual later-checked fact and its values in Critical Context. Saying a fact was stored, exists, or should be preserved is not the fact and is invalid.
- Keep a failed approach only when its reason prevents repetition. Drop superseded plans, resolved blockers, routine narration, and details recoverable from a named file.
- Do not mention the summary process or that context was compacted.`

export const DEFAULT_PROMPT = `${SUMMARY_OPERATION}\n\n${SUMMARY_TEMPLATE}`
