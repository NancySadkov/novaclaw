import { LogRead } from "@novaclaw/core/observability/log-read"
import { LogTool } from "@novaclaw/core/tool/log"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import { MAX_FILTER_CHARS } from "@novaclaw/protocol/groups/log"
import { SUBSYSTEMS, type Subsystem } from "@novaclaw/schema/log-events"
import { Effect, Stream } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { LogApi, handlerLayer } from "../handler-api"


export const LOG_UNKNOWN_SUBSYSTEM_KIND = "log-unknown-subsystem"
export const LOG_BAD_DURATION_KIND = "log-bad-duration"
export const LOG_FILTER_TOO_LONG_KIND = "log-filter-too-long"

const DIAGNOSTIC_CHUNK_BYTES = 64 * 1024

export function diagnosticArchive(source: LogTool.Source) {
  const result = read({ plane: "maintenance", since: "1d", limit: LogTool.MAX_LIMIT }, source)
  const bytes = new TextEncoder().encode(
    [
      "# NovaClaw instance diagnostics",
      "# projection=maintenance source=instance-log window=1d",
      `# lines=${result.lines} scanned=${result.scanned} truncated=${result.truncated}`,
      result.text,
    ].join("\n"),
  )
  const chunks: Uint8Array[] = []
  for (let offset = 0; offset < bytes.length; offset += DIAGNOSTIC_CHUNK_BYTES)
    chunks.push(bytes.subarray(offset, offset + DIAGNOSTIC_CHUNK_BYTES))
  return Stream.fromIterable(chunks)
}

const subsystemNames = () => Object.keys(SUBSYSTEMS).sort().join(", ")

const BOUNDED_FIELDS = ["key", "subsystem", "correlator", "match", "since"] as const

export function refuse(payload: {
  readonly key?: string
  readonly subsystem?: string
  readonly correlator?: string
  readonly match?: string
  readonly since?: string
}): InvalidRequestError | undefined {
  for (const field of BOUNDED_FIELDS) {
    const value = payload[field]
    if (value !== undefined && value.length > MAX_FILTER_CHARS)
      return new InvalidRequestError({
        kind: LOG_FILTER_TOO_LONG_KIND,
        field,
        message: `"${field}" is ${value.length} characters; the limit is ${MAX_FILTER_CHARS}. A filter is not a payload.`,
      })
  }
  if (payload.subsystem !== undefined && !(payload.subsystem in SUBSYSTEMS))
    return new InvalidRequestError({
      kind: LOG_UNKNOWN_SUBSYSTEM_KIND,
      field: "subsystem",
      message: `"${payload.subsystem}" is not a subsystem. A subsystem is the FIRST segment of an event key. Subsystems: ${subsystemNames()}.`,
    })
  if (payload.since !== undefined && LogTool.durationMs(payload.since) === undefined)
    return new InvalidRequestError({
      kind: LOG_BAD_DURATION_KIND,
      field: "since",
      message: `"${payload.since}" is not a duration. Use a number and a unit: '30m', '4h', '2d'.`,
    })
  return undefined
}

export const clampLimit = (limit: number | undefined) => {
  if (limit === undefined || !Number.isFinite(limit)) return LogTool.DEFAULT_LIMIT
  return Math.max(1, Math.min(LogTool.MAX_LIMIT, Math.floor(limit)))
}

export function read(
  payload: {
    readonly level?: "debug" | "info" | "warn" | "error"
    readonly key?: string
    readonly subsystem?: string
    readonly correlator?: string
    readonly match?: string
    readonly since?: string
    readonly limit?: number
    readonly plane?: LogRead.Plane
  },
  source: LogTool.Source,
) {
  const plane = payload.plane ?? "local"
  const since = payload.since === undefined ? undefined : LogTool.durationMs(payload.since)
  const result = LogRead.scan({
    level: payload.level,
    key: payload.key,
    subsystem: payload.subsystem as Subsystem | undefined,
    correlator: payload.correlator,
    match: payload.match,
    sinceMs: since === undefined ? undefined : source.now() - since,
    directory: source.directory,
    name: source.name,
    limit: clampLimit(payload.limit),
    plane,
  })
  return {
    text: LogTool.formatLines(result.lines, plane),
    lines: result.lines.length,
    scanned: result.scanned,
    truncated: result.truncated,
    plane,
  }
}

export const LogHandler = handlerLayer(
  HttpApiBuilder.group(LogApi, "server.log", (handlers) =>
    handlers
      .handle(
        "log.read",
        Effect.fn(function* (ctx) {
          const refusal = refuse(ctx.payload)
          if (refusal !== undefined) return yield* refusal
          return read(ctx.payload, LogTool.instanceSource())
        }),
      )
      .handle("log.export", () => Effect.succeed(diagnosticArchive(LogTool.instanceSource()))),
  ),
)
