
export const TRUNCATED_ARGS_SENTINEL = "__novaclaw_truncated_tool_args__"

export const truncatedArgsInput = (parseError: string): Record<string, string> => ({
  [TRUNCATED_ARGS_SENTINEL]: parseError,
})

export const truncatedArgsMessage = (input: unknown): string | undefined => {
  if (input === null || typeof input !== "object") return undefined
  const value = (input as Record<string, unknown>)[TRUNCATED_ARGS_SENTINEL]
  return typeof value === "string" ? value : undefined
}

export const truncatedArgsResult = (name: string, parseError: string): string =>
  `The arguments for this \`${name}\` call were not valid JSON (${parseError}). This almost always means ` +
  `the content was too large and the model server truncated the call at its output-token limit. Do NOT ` +
  `retry the same whole-file write — you will hit the same wall. Instead build the file in chunks with ` +
  `bash heredoc appends: \`cat > path <<'EOF'\` … \`EOF\` for the first part, then \`cat >> path <<'EOF'\` ` +
  `… \`EOF\` for each following part, then verify with \`wc -c path\`.`

export * as TruncatedArgs from "./truncated-args"
