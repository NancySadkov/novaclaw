export * as ExitAnswer from "./exit-answer"

export const EXAMPLE = 'exit({"result":"The answer is 42."})'

export const RULE =
  "Call the `exit` tool with your answer in its `result` argument. This is the only way to give your final answer. " +
  `Example: \`${EXAMPLE}\`. Replace the example with your actual answer.`

export const DESCRIPTION =
  "Finish your task by calling this tool with your complete final answer in `result`. A plain text reply does not " +
  "finish the task and is not delivered as your final answer: the answer counts only when it is passed here. " +
  `Example: \`${EXAMPLE}\` - put your actual answer, not a status note such as "done". Call it when an ` +
  "autonomous or delegated task, or an interactive request, is genuinely finished; if work remains, finish it " +
  "first. NovaClaw reviews the result before the session ends."

export const RESULT_DESCRIPTION =
  "Required. Your complete final answer to the user, or the result for the agent awaiting this task: the answer " +
  "itself, not a note that it was given."

export const BLANK_REFUSAL = `Exiting is refused: \`result\` is empty. ${RULE}`
