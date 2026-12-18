export * as FailureCause from "./failure-cause"

const MAX_CAUSE_LENGTH = 300

const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" && key in value ? (value as Record<string, unknown>)[key] : undefined

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "")

const spokenTag = (tag: string): string =>
  (tag.split(".").pop() ?? tag)
    .replace(/Error$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()

const httpStatus = (status: number): string => {
  if (status === 401 || status === 403)
    return `the site answered HTTP ${status}: it refuses this reader. Record it as inaccessible; retrying will not help`
  if (status === 404 || status === 410) return `the site answered HTTP ${status}: no such page there`
  if (status === 429) return "the site answered HTTP 429: it is rate-limiting. Wait before asking it again"
  if (status >= 500) return `the site answered HTTP ${status}: its server is failing. It may work later`
  return `the site answered HTTP ${status}`
}

const httpClientCause = (error: unknown): string | undefined => {
  if (field(error, "_tag") !== "HttpClientError") return undefined
  const reason = field(error, "reason")
  const tag = field(reason, "_tag")
  if (tag === "StatusCodeError") {
    const status = field(field(reason, "response"), "status")
    if (typeof status === "number") return httpStatus(status)
  }
  if (tag === "TransportError") {
    const detail = text(field(reason, "description")) || text(field(field(reason, "cause"), "message"))
    return `could not reach the site${detail === "" ? "" : ` (${detail})`}`
  }
  if (tag === "InvalidUrlError") return "the address is not a valid web address"
  return text(field(reason, "message")) || undefined
}

const describe = (error: unknown): string => {
  const http = httpClientCause(error)
  if (http !== undefined) return http
  if (typeof error === "string") return error.trim()
  const message = text(field(error, "message"))
  const reason = text(field(error, "reason"))
  const cause = text(field(field(error, "cause"), "message"))
  const parts = [message, reason, cause].filter((part, index, all) => part !== "" && all.indexOf(part) === index)
  if (parts.length > 0) return parts.join(": ")
  const tag = text(field(error, "_tag")) || (error instanceof Error ? error.name : "")
  return tag === "" || tag === "Error" ? String(error) : spokenTag(tag)
}

export const of = (error: unknown): string => {
  const cause = describe(error).replace(/[.\s]+$/, "")
  if (cause === "" || cause === "[object Object]") return "an unexplained internal error"
  return cause.length <= MAX_CAUSE_LENGTH ? cause : `${cause.slice(0, MAX_CAUSE_LENGTH - 3)}...`
}

export const sentence = (action: string, error: unknown): string => `${action}: ${of(error)}.`
