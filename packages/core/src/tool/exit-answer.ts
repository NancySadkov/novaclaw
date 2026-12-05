export * as ExitAnswer from "./exit-answer"

export const EXAMPLE = 'exit({"result":"The answer is 42."})'

export const RULE =
  "Call the `exit` tool with your answer in its `result` argument. This is the only way to give your final answer. " +
  `Example: \`${EXAMPLE}\`. Replace the example with your actual answer.`

export const VISCERAL_EXAMPLE = "~exit `The answer is 42.`~"

export const VISCERAL_RULE =
  "Write the exit visceral with your answer. This is the only way to give your final answer. " +
  `Example: ${VISCERAL_EXAMPLE}. Replace the example with your actual answer.`

export const ruleFor = (toolsAsViscerals: boolean): string => (toolsAsViscerals ? VISCERAL_RULE : RULE)

export const DESCRIPTION =
  "Finish task with complete final answer in `result`. Plain text reply does not finish task and is not delivered. " +
  `Example: \`${EXAMPLE}\`; real answer, not status note like "done". ` +
  "Call only when task truly finished. Result reviewed before session ends"

export const RESULT_DESCRIPTION =
  "Complete final answer for #<OPERATOR_NAME> or awaiting agent; answer itself, not note that it was given"

export const BLANK_REFUSAL =
  "Exiting is refused: the answer is empty. Exit again with your actual final answer, not a status note like \"done\"."
