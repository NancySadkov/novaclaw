
export type FailureKind =
  | "unreachable"
  /** The instance answered and said no. Credentials, not connectivity — waiting will not fix it. */
  | "rejected"
  /** The instance answered with a fault of its own. */
  | "faulted"

export const classifyFailure = (error: unknown): FailureKind => {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  if (/\b(401|403|unauthor|forbidden|invalid (?:password|credential|token))\b/i.test(text)) return "rejected"
  if (/failed to fetch|networkerror|load failed|econnrefused|enotfound|etimedout|abort/i.test(text))
    return "unreachable"
  return "faulted"
}

export interface FailureCopy {
  readonly headline: string
  readonly remedy?: string
  readonly detail: string
}

export interface FailureContext {
  readonly operation?: string
  readonly target?: string
}

export const describeFailure = (error: unknown, context: FailureContext): FailureCopy => {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  const at = context.target ? ` on ${context.target}` : ""
  const did = context.operation ? `Could not ${context.operation}${at}` : `That request${at}`
  switch (classifyFailure(error)) {
    case "unreachable":
      return {
        headline: `${did} — the instance did not answer.`,
        remedy: context.target
          ? `The connection to ${context.target} is broken — check that it is running and reachable, then try again.`
          : "The connection to the instance is broken — check that it is running, then try again.",
        detail,
      }
    case "rejected":
      return {
        headline: `${did} — the instance refused the request.`,
        remedy: "This is a credentials problem, not a connection one. Check the server password in Settings.",
        detail,
      }
    case "faulted":
      return {
        headline: `${did}.`,
        detail,
      }
  }
}

export const failureDescription = (error: unknown): string => {
  const copy = describeFailure(error, {})
  if (copy.remedy) return copy.remedy
  return error instanceof Error && error.message ? error.message : copy.detail
}
