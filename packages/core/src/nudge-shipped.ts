export const SHIPPED_TEXTS: Readonly<Record<string, readonly string[]>> = {
  "builtin-textual-call": ["#<TEXTUAL_CALL>"],
  "builtin-goal-drive": ["#<GOAL_DRIVE>"],
  "builtin-cut-reply": ["#<CUT_REPLY>"],
  "builtin-unfinished-shell": ["#<UNFINISHED_SHELLS>"],
  "builtin-finish-audit": ["#<FINISH_AUDIT>"],
  "builtin-quality-failed": ["#<QUALITY_FAILURE>"],
  "builtin-empty-turn-warning": [
    "The model produced two turns in a row with no reply and no tool call. This usually means the model server is dropping tool calls emitted on the reasoning channel — enable a reasoning parser (e.g. vLLM `--reasoning-parser`) or disable thinking for tool turns.",
  ],
  "builtin-model-substituted": ["#<SUBSTITUTION>"],
  "builtin-model-fit": ["#<MODEL_FIT>"],
  "builtin-quality-unprovisioned": ["#<QUALITY_PROVISION>"],
  "builtin-announced-tool": [
    "Your last turn said what you were about to do but did not actually call a tool, so nothing ran. Issue that tool call now as a real tool call — do not describe it, and do not restate the plan.",
    "Your last turn said what you were about to do, but saying it runs nothing. Make that call now — the call itself, not a description of it — and do not restate the plan.",
  ],
  "builtin-bloated-todo": [
    "Bloated - reduce $(absolute_file_path) to 40kb, remove completed items and cruft, use simple direct concise language.",
    "The $(absolute_file_path) got bloated - reduce to 30kb, remove completed items and cruft, use simple direct concise language.",
    "Bloated - reduce #<ABSOLUTE_FILE_PATH> to 40kb, remove completed items and cruft, use simple direct concise language.",
  ],
  "builtin-delegate-check": [
    "What are you doing right now? Is this related to your explicit job instructions? If it is substantial work - delegate it.",
  ],
  "builtin-doom-loop": [
    "Last 3 tool calls were the same call. Don't loop - do better. Now is $(date '+%Y-%m-%d %A %H:%M:%S').",
    "Last 3 bash calls got same result. Don't loop - do better. Now is $(date '+%Y-%m-%d %A %H:%M:%S').",
    "Last 3 tool calls were the same call. Don't loop - do better. Now is #<DATE>, #<WEEKDAY> #<TIME>.",
  ],
  "builtin-empty-turn": [
    "Your last turn ended with no reply and no tool call. If you meant to call a tool and it did not run, issue it again now as a proper tool call. Otherwise finish with a short, verified summary.",
    "Your last turn ended with no reply and nothing ran. If you meant to call a tool, make that call again now. Otherwise finish with a short, verified summary.",
  ],
  "builtin-failure-streak": [
    "The last few tool calls to the same target failed the same way. Stop repeating it — read the error, change your approach, or tell the operator what's blocking you.",
    "The last few tool calls to the same target failed the same way. Stop repeating it — read the error, change your approach, or tell the user what's blocking you.",
    "The last few tool calls to the same target failed the same way. Stop repeating it — read the error, change your approach, or tell #<OPERATOR_NAME> what's blocking you.",
  ],
  "builtin-javascript-time-safety": [
    "You are editing JavaScript/TypeScript time code. Before continuing, verify every value's runtime shape at its transport/schema boundary and normalize it before subtraction or formatting. Guard non-finite results so an invalid conversion can never render NaN.",
  ],
  "builtin-low-resources": [
    "This instance is low on memory or disk headroom. Use tool_search for resource status, then resource_status for the live figures.",
    "This instance is low on memory or disk headroom. Avoid starting memory- or disk-intensive work. Use tool_search for resource status, then resource_status for the live figures and confirm recovery before resuming heavy work.",
  ],
  "builtin-markdown-budget": [
    "Project already has <COUNT> .md files. Either create under ./tmp or prune the existing ones.",
    "Project already has #<COUNT> .md files. Either create under ./tmp or prune the existing ones.",
  ],
  "builtin-new-day": [
    "Today is $(date '+%Y-%m-%d %A').",
    "A new local calendar day has begun. If the exact date matters, read the clock with a tool instead of relying on prompt context.",
    "Today is #<DATE>, #<WEEKDAY>.",
  ],
  "builtin-project-cleanup": [
    "1. Clean up all files in ./tmp, older than 3 days.\n2. Move files from ./attic to ./tmp\n3. Review project files, then move the obsolete/temporary/unrelated-to-project files to ./attic.",
  ],
  "builtin-project-optimization": [
    "Review the current work on the project, then optimize the workflow where possible: eliminate progress blocking issues, recuce friction; create/install missing tools.",
  ],
  "builtin-scratch-cleanup": [
    "Files in your scratch folder that stayed unchanged for a while are now listed in its trash-list.txt. They will be deleted at the next cleanup if they are still unchanged. Move anything you want to keep for good into the saved folder inside your scratch folder (./saved): it is never cleaned up. You do not need to delete anything yourself.",
  ],
  "builtin-session-restart": [
    "Recover and proceed.",
    "Session restarted. Recover and proceed.",
  ],
  "builtin-step-answer": [
    "This step's reply has grown very long. Stop and end the step now: give the conclusion and the single next action, and put the detail in a file or the next step instead of this answer.",
  ],
  "builtin-step-reasoning": [
    "This one step has spent a very large amount of reasoning and started repeating itself. Stop re-deriving: state the best conclusion you have, then act on it or answer.",
  ],
  "builtin-step-tool": [
    "This step is producing an extremely large tool call. Stop and end the step: make a smaller, targeted call, or write the content across separate steps.",
  ],
  "builtin-stuck": [
    "This did not change the result. Use other tool / command / rethink. Now is $(date '+%Y-%m-%d %A %H:%M:%S').",
    "This did not change the result. Use other tool / command / rethink. Now is #<DATE>, #<WEEKDAY> #<TIME>.",
  ],
  "builtin-working-folder": [
    "<WORKING_FOLDER>\nKeep project writes inside the working folder unless the operator explicitly approves a different location.",
    "<WORKING_FOLDER>\nKeep project writes inside the working folder unless the user explicitly approves a different location.",
    "#<WORKING_FOLDER_LISTING>\nKeep project writes inside the working folder unless #<OPERATOR_NAME> explicitly approves a different location.",
  ],
}
