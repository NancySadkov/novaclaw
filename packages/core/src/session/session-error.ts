
export type SessionErrorLike = {
  readonly message?: string | null
  readonly _tag?: string | null
  readonly retryable?: boolean | null
  readonly status?: number | null
  readonly type?: string | null
}

export const SESSION_ERROR_TEXT = {
  "session.error.interrupted": "Interrupted",
  "session.error.invalidRequest": "The model rejected this request.",
  "session.error.modelMissing":
    "This chat is set to a model its provider no longer serves. Pick another model for this chat.",
  "session.error.noRoute": "No route is configured for this model.",
  "session.error.authentication": "The model provider rejected this model's credentials.",
  "session.error.rateLimit": "The model provider is rate-limiting this account — try again in a moment.",
  "session.error.quotaExceeded": "This account is out of quota with the model provider.",
  "session.error.contentPolicy": "The model provider refused this request under its content policy.",
  "session.error.providerInternal": "The model server hit an internal error.",
  "session.error.upstreamUnavailable":
    "The model provider could not reach the model just now, so this turn did not run. NovaClaw is retrying, and will use another model if this keeps up.",
  "session.error.gatewayTimeout":
    "The gateway reached the model server, but stopped waiting before it replied (HTTP {{status}}).",
  "session.error.transport":
    "Can't reach the model server. It may be turned off, still starting, or on another network.",
  "session.error.transportEndpoint":
    "Can't reach the model server at {{endpoint}}. It may be turned off, still starting, or on another network.",
  "session.error.offlineBlocked": "Offline mode blocked this request, so it never left your computer.",
  "session.error.offlineBlockedEndpoint":
    "Offline mode blocked this request to {{endpoint}}, so it never left your computer.",
  "session.error.invalidProviderOutput": "The model's reply could not be read.",
  "session.error.unknownProvider": "The model provider returned an error.",
  "session.error.toolFailure": "A tool failed.",
  "session.error.unknown": "The turn failed before it finished.",
} as const

export type SessionErrorKey = keyof typeof SESSION_ERROR_TEXT

export type SessionErrorParams = { readonly endpoint?: string; readonly status?: string }

export type SessionErrorDisplay = {
  readonly kind: "interrupted" | "fault"
  readonly key?: SessionErrorKey
  readonly params?: SessionErrorParams
  readonly headline: string
  readonly detail?: string
  readonly retryable?: boolean
  readonly canRetry: boolean
}

function render(template: string, params?: SessionErrorParams): string {
  if (params === undefined) return template
  const values: Record<string, string> = {
    ...(params.endpoint === undefined ? {} : { endpoint: params.endpoint }),
    ...(params.status === undefined ? {} : { status: params.status }),
  }
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, name: string) => values[name.trim()] ?? "")
}

export function sessionErrorEnglish(key: SessionErrorKey, params?: SessionErrorParams): string {
  return render(SESSION_ERROR_TEXT[key], params)
}

const ARMS = {
  InvalidRequest: "session.error.invalidRequest",
  NoRoute: "session.error.noRoute",
  Authentication: "session.error.authentication",
  RateLimit: "session.error.rateLimit",
  QuotaExceeded: "session.error.quotaExceeded",
  ContentPolicy: "session.error.contentPolicy",
  ProviderInternal: "session.error.providerInternal",
  Transport: "session.error.transport",
  OfflineBlocked: "session.error.offlineBlocked",
  InvalidProviderOutput: "session.error.invalidProviderOutput",
  UnknownProvider: "session.error.unknownProvider",
  Interrupted: "session.error.interrupted",
  ToolFailure: "session.error.toolFailure",
} as const satisfies Record<string, SessionErrorKey>

const PROSE_FIRST = new Set<string>(["ToolFailure"])

const WITH_ENDPOINT = {
  Transport: "session.error.transportEndpoint",
  OfflineBlocked: "session.error.offlineBlockedEndpoint",
} as const satisfies Record<string, SessionErrorKey>

const WITH_MISSING_MODEL = {
  InvalidRequest: "session.error.modelMissing",
} as const satisfies Record<string, SessionErrorKey>

const MISSING_MODEL =
  /\bmodel\b[^\n]{0,80}?\b(?:does not exist|not found|unknown|is not available)\b|\bno such model\b/i

const RELAYED_UPSTREAM = /\bupstream request failed\b|\bendpoint is unavailable\b/i

const GENERIC = "session.error.unknown"

const RETRYABLE_BY_DEFAULT = new Set<string>(["Transport", "ProviderInternal", "RateLimit"])

export const sessionErrorArms: ReadonlyArray<string> = Object.keys(ARMS)


export type FaultEvidence = "instrument" | "subject" | "stopped"

const EVIDENCE = {
  InvalidRequest: "instrument",
  NoRoute: "instrument",
  Authentication: "instrument",
  RateLimit: "instrument",
  QuotaExceeded: "instrument",
  ContentPolicy: "instrument",
  ProviderInternal: "instrument",
  Transport: "instrument",
  OfflineBlocked: "instrument",
  InvalidProviderOutput: "instrument",
  UnknownProvider: "instrument",
  Interrupted: "stopped",
  ToolFailure: "subject",
} as const satisfies Record<keyof typeof ARMS, FaultEvidence>

export const sessionErrorEvidenceArms: Readonly<Record<string, FaultEvidence>> = EVIDENCE

export function faultEvidence(error: SessionErrorLike | undefined | null): FaultEvidence {
  const raw = typeof error?.message === "string" ? error.message : ""
  const tag = typeof error?._tag === "string" && error._tag.length > 0 ? error._tag : undefined
  if (tag === undefined) {
    if (/interrupted/i.test(raw)) return "stopped"
    return "instrument"
  }
  return EVIDENCE[tag as keyof typeof EVIDENCE] ?? "instrument"
}

const MACHINE_DETAIL = [
  /\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPROTO|EPIPE)\b/,
  /\bERR_[A-Z0-9_]{3,}\b/,
  /(?:^|\s)\|\s*cause:/i,
  /(?:^|\s)cause:\s/i,
  /\bfetch failed\b/i,
  /\n\s+at\s+\S/,
]

export function isMachineDetail(text: string): boolean {
  return MACHINE_DETAIL.some((pattern) => pattern.test(text))
}

const BARE_ERROR_TOKEN = /^[A-Za-z][A-Za-z0-9]*Error$/

export function endpointOf(message: string): string | undefined {
  const target = /\(target\s+([^)\s]+)\)/.exec(message)?.[1]
  const fromTarget = target === undefined ? undefined : authorityOf(target)
  if (fromTarget) return fromTarget
  const hostPort = /\b(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}\b/.exec(message)?.[0]
  if (hostPort) return hostPort
  const url = /\bhttps?:\/\/[^\s)"']+/.exec(message)?.[0]
  const fromUrl = url === undefined ? undefined : authorityOf(url)
  if (fromUrl) return fromUrl
  return /\blocalhost:\d{1,5}\b/.exec(message)?.[0]
}

function authorityOf(url: string): string | undefined {
  const withoutScheme = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
  const authority = withoutScheme.split(/[/?#]/)[0]
  if (authority === undefined || authority.length === 0) return undefined
  const afterCredentials = authority.slice(authority.lastIndexOf("@") + 1)
  return afterCredentials.length > 0 ? afterCredentials : undefined
}

function tidy(message: string): string {
  return message
    .replace(/\(target\s+[^)\s]+\)\s*$/, "")
    .replace(/^HTTP transport failed:\s*/i, "")
    .replace(/^[A-Za-z]+Error\s*(?:—|--|-)\s*/, "")
    .trim()
}

function proseOf(message: string): string | undefined {
  const detail = tidy(message)
  if (detail.length === 0 || isMachineDetail(detail) || BARE_ERROR_TOKEN.test(detail)) return undefined
  return detail
}

const DESCRIBED_REASON = /HTTP transport failed:\s*([A-Za-z][A-Za-z0-9]*Error)\s*(?:—|--|-)\s*(.+)$/s

function describedReason(message: string): string | undefined {
  const description = DESCRIBED_REASON.exec(message)?.[2]
  if (description === undefined) return undefined
  const trimmed = description.replace(/\(target\s+[^)\s]+\)\s*$/, "").trim()
  return trimmed.length > 0 && !isMachineDetail(trimmed) ? trimmed : undefined
}

export function sessionErrorDisplay(error: SessionErrorLike | undefined | null): SessionErrorDisplay {
  const raw = typeof error?.message === "string" ? error.message : ""
  const tag = typeof error?._tag === "string" && error._tag.length > 0 ? error._tag : undefined
  const retryable = typeof error?.retryable === "boolean" ? error.retryable : undefined
  const status = typeof error?.status === "number" && Number.isFinite(error.status) ? error.status : undefined

  if (tag === "Interrupted" || (tag === undefined && /interrupted/i.test(raw)))
    return {
      kind: "interrupted",
      key: ARMS.Interrupted,
      headline: sessionErrorEnglish(ARMS.Interrupted),
      retryable,
      canRetry: false,
    }

  const arm = tag === undefined ? undefined : (ARMS as Record<string, SessionErrorKey>)[tag]
  const prose = proseOf(raw)
  const canRetry = retryable ?? (tag !== undefined && RETRYABLE_BY_DEFAULT.has(tag))

  if (tag === "ProviderInternal" && status === 524) {
    const params = { status: String(status) }
    return {
      kind: "fault",
      key: "session.error.gatewayTimeout",
      params,
      headline: sessionErrorEnglish("session.error.gatewayTimeout", params),
      ...(prose === undefined ? {} : { detail: prose }),
      retryable,
      canRetry,
    }
  }

  if (RELAYED_UPSTREAM.test(raw)) {
    return {
      kind: "fault",
      key: "session.error.upstreamUnavailable",
      headline: sessionErrorEnglish("session.error.upstreamUnavailable"),
      ...(prose === undefined ? {} : { detail: prose }),
      retryable,
      canRetry,
    }
  }

  if (tag === "OfflineBlocked") {
    const endpoint = endpointOf(raw)
    if (endpoint !== undefined)
      return {
        kind: "fault",
        key: WITH_ENDPOINT.OfflineBlocked,
        params: { endpoint },
        headline: sessionErrorEnglish(WITH_ENDPOINT.OfflineBlocked, { endpoint }),
        ...(prose === undefined ? {} : { detail: prose }),
        retryable,
        canRetry: retryable ?? false,
      }
    return {
      kind: "fault",
      key: ARMS.OfflineBlocked,
      headline: sessionErrorEnglish(ARMS.OfflineBlocked),
      ...(prose === undefined ? {} : { detail: prose }),
      retryable,
      canRetry: retryable ?? false,
    }
  }

  if (tag === "Transport") {
    const described = describedReason(raw)
    if (described !== undefined) return { kind: "fault", headline: described, retryable, canRetry: retryable ?? false }
    const endpoint = endpointOf(raw)
    if (endpoint !== undefined)
      return {
        kind: "fault",
        key: WITH_ENDPOINT.Transport,
        params: { endpoint },
        headline: sessionErrorEnglish(WITH_ENDPOINT.Transport, { endpoint }),
        ...(prose === undefined ? {} : { detail: prose }),
        retryable,
        canRetry,
      }
    return {
      kind: "fault",
      key: ARMS.Transport,
      headline: sessionErrorEnglish(ARMS.Transport),
      ...(prose === undefined ? {} : { detail: prose }),
      retryable,
      canRetry,
    }
  }

  if (tag === "InvalidRequest" && MISSING_MODEL.test(raw)) {
    return {
      kind: "fault",
      key: WITH_MISSING_MODEL.InvalidRequest,
      headline: sessionErrorEnglish(WITH_MISSING_MODEL.InvalidRequest),
      ...(prose === undefined ? {} : { detail: prose }),
      retryable: false,
      canRetry: false,
    }
  }

  if (tag !== undefined && arm !== undefined && !PROSE_FIRST.has(tag))
    return {
      kind: "fault",
      key: arm,
      headline: sessionErrorEnglish(arm),
      ...(prose === undefined ? {} : { detail: prose }),
      retryable,
      canRetry,
    }

  if (prose !== undefined) return { kind: "fault", headline: prose, retryable, canRetry }

  if (raw.length > 0 && isMachineDetail(raw)) {
    const endpoint = endpointOf(raw)
    if (endpoint !== undefined)
      return {
        kind: "fault",
        key: WITH_ENDPOINT.Transport,
        params: { endpoint },
        headline: sessionErrorEnglish(WITH_ENDPOINT.Transport, { endpoint }),
        retryable,
        canRetry: retryable ?? true,
      }
    return {
      kind: "fault",
      key: ARMS.Transport,
      headline: sessionErrorEnglish(ARMS.Transport),
      retryable,
      canRetry: retryable ?? true,
    }
  }

  if (arm !== undefined) return { kind: "fault", key: arm, headline: sessionErrorEnglish(arm), retryable, canRetry }
  return { kind: "fault", key: GENERIC, headline: sessionErrorEnglish(GENERIC), retryable, canRetry }
}


export function sessionErrorLines(error: SessionErrorLike | undefined | null): ReadonlyArray<string> {
  const display = sessionErrorDisplay(error)
  const raw = typeof error?.message === "string" ? error.message.trim() : ""
  const lines = [display.headline]
  if (display.detail !== undefined) lines.push(display.detail)
  if (raw.length > 0 && raw !== display.headline && isMachineDetail(raw)) lines.push(raw)
  return lines
}

export function sessionErrorDiagnostic(error: SessionErrorLike | undefined | null): string {
  const raw = typeof error?.message === "string" ? error.message.trim() : ""
  return [
    `Type: ${typeof error?._tag === "string" ? error._tag : "Unknown"}`,
    ...(typeof error?.status === "number" ? [`HTTP status: ${error.status}`] : []),
    `Retryable: ${typeof error?.retryable === "boolean" ? (error.retryable ? "yes" : "no") : "not specified"}`,
    `Details: ${raw || "No additional provider details were supplied."}`,
  ].join("\n")
}

export function sessionErrorHeadline(
  display: SessionErrorDisplay,
  translate: (key: SessionErrorKey, params: Record<string, string>) => string | undefined,
): string {
  if (display.key === undefined) return display.headline
  return (
    translate(display.key, {
      ...(display.params?.endpoint === undefined ? {} : { endpoint: display.params.endpoint }),
      ...(display.params?.status === undefined ? {} : { status: display.params.status }),
    }) ?? display.headline
  )
}

export function sessionErrorLike(value: unknown): SessionErrorLike | undefined {
  if (typeof value === "string") return value.trim().length > 0 ? { message: value } : undefined
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  const direct = typeof record["message"] === "string" ? (record["message"] as string) : undefined
  const nested = record["data"]
  const fromData =
    typeof nested === "object" && nested !== null && typeof (nested as Record<string, unknown>)["message"] === "string"
      ? ((nested as Record<string, unknown>)["message"] as string)
      : undefined
  const message = direct ?? fromData
  if (message === undefined || message.trim().length === 0) return undefined
  return {
    message,
    ...(typeof record["_tag"] === "string" ? { _tag: record["_tag"] as string } : {}),
    ...(typeof record["retryable"] === "boolean" ? { retryable: record["retryable"] as boolean } : {}),
    ...(typeof record["status"] === "number" ? { status: record["status"] as number } : {}),
  }
}
