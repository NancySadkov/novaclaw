export * as LogTool from "./log"

import { ToolFailure } from "@novaclaw/llm"
import { EVENTS, type EventKey, type Level, SUBSYSTEMS, type Subsystem } from "@novaclaw/schema/log-events"
import { Effect, Layer, Schema } from "effect"
import path from "node:path"
import { makeLocationNode } from "../effect/app-node"
import { Global } from "../global"
import { LogRead } from "../observability/log-read"
import { SessionOrigin } from "../session/origin"
import { displayPath } from "../util/path"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "log"

export const DEFAULT_LIMIT = 40
export const MAX_LIMIT = 200
export const MAX_LINE_CHARS = 2000
export const MAX_BUCKETS = 40
export const MAX_KEYS = 60

const LevelSchema = Schema.Literals(["debug", "info", "warn", "error"])
const PlaneSchema = Schema.Literals(["local", "maintenance"])

const Filters = {
  level: Schema.optional(LevelSchema).annotate({
    description: "Minimum severity — a floor. 'warn' returns warnings and errors.",
  }),
  key: Schema.optional(Schema.String).annotate({
    description: "An event key or a dotted prefix of one, e.g. 'session.' or 'mcp.server.spawn.failed'",
  }),
  subsystem: Schema.optional(Schema.String).annotate({
    description: "One subsystem name — the first segment of a key. See {op:'keys'}.",
  }),
  correlator: Schema.optional(Schema.String).annotate({
    description: "An exact id to follow across lines: a session id, a pty id, a workspace id.",
  }),
  match: Schema.optional(Schema.String).annotate({
    description: "Case-insensitive substring anywhere on the line. Use it to search error text.",
  }),
  since: Schema.optional(Schema.String).annotate({
    description: "Only lines newer than this age: '30m', '4h', '2d'.",
  }),
}

const ReadOp = Schema.Struct({
  op: Schema.Literal("read"),
  ...Filters,
  limit: Schema.optional(Schema.Finite).annotate({ description: `Newest matching lines (default ${DEFAULT_LIMIT})` }),
  plane: Schema.optional(PlaneSchema).annotate({
    description:
      "'local' (default) returns the lines in full — this instance's own log, for repairing it. " +
      "'maintenance' withholds every column that may not leave this machine, for a report you send onward.",
  }),
})

const CountOp = Schema.Struct({
  op: Schema.Literal("count"),
  ...Filters,
  by: Schema.optional(Schema.Literals(["event", "level", "subsystem"])).annotate({
    description: "Group by (default 'event')",
  }),
})

const KeysOp = Schema.Struct({
  op: Schema.Literal("keys"),
  subsystem: Schema.optional(Schema.String).annotate({ description: "Only this subsystem's events" }),
  level: Schema.optional(LevelSchema).annotate({ description: "Only events declared at this level or above" }),
  match: Schema.optional(Schema.String).annotate({ description: "Substring over the key and its message" }),
})

export const Input = Schema.Union([ReadOp, CountOp, KeysOp])

export const Output = Schema.Struct({ ok: Schema.Boolean, message: Schema.String })
export type Output = typeof Output.Type

export const description = [
  "Read THIS instance's own log — the record of what the OS actually did. Use it whenever something",
  "failed, hung, or behaved unexpectedly and you need the real cause rather than a guess, and before",
  "reporting that something is broken.",
  "Ops: {op:'keys',subsystem?,level?,match?} — the declared event vocabulary (start here);",
  "{op:'read',level?,key?,subsystem?,correlator?,match?,since?,limit?,plane?} — matching lines;",
  "{op:'count',by?,...same filters} — how often each event fired.",
  "Lines are logfmt: event=<subsystem.object.action> names the event, and values are named columns.",
].join("\n")


const DURATION = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i
const UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
}

export function durationMs(input: string): number | undefined {
  const parts = DURATION.exec(input.trim())
  if (!parts) return undefined
  return Number(parts[1]) * UNIT_MS[parts[2]!.toLowerCase()]!
}

const clamp = (value: number | undefined, fallback: number, max: number) => {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(max, Math.floor(value)))
}

const truncate = (line: string) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line)

export const FOREIGN_LABEL = "logged values from other programs"

export function formatLines(lines: ReadonlyArray<LogRead.Line>, plane: LogRead.Plane): string {
  const body = lines.map((line) => truncate(LogRead.project(line, plane))).join("\n")
  return lines.some((line) => LogRead.carriesForeign(line, plane))
    ? SessionOrigin.externalContentFrame(FOREIGN_LABEL) + body
    : body
}

const subsystemNames = () => Object.keys(SUBSYSTEMS).sort()

const unknownSubsystem = (given: string) =>
  new ToolFailure({
    message: `"${given}" is not a subsystem. Subsystems: ${subsystemNames().join(", ")}. A subsystem is the FIRST segment of an event key; use {op:'keys'} to see the events in one.`,
  })

export interface Source {
  readonly directory: string
  readonly name: string
  readonly now: () => number
}

export const instanceSource = (): Source => ({ directory: Global.Path.log, name: "novaclaw", now: Date.now })

const filterOf = (
  input: { level?: Level; key?: string; subsystem?: string; correlator?: string; match?: string; since?: string },
  source: Source,
) => {
  const since = input.since === undefined ? undefined : durationMs(input.since)
  return {
    level: input.level,
    key: input.key,
    subsystem: input.subsystem as Subsystem | undefined,
    correlator: input.correlator,
    match: input.match,
    sinceMs: since === undefined ? undefined : source.now() - since,
  }
}

const declarationLine = (key: string) => {
  const declaration = EVENTS[key as EventKey]
  const attributes = Object.keys(declaration.attributes)
  return `${declaration.level.toUpperCase().padEnd(5)} ${key} — ${declaration.message}${
    attributes.length === 0 ? "" : ` [${attributes.join(" ")}]`
  }`
}

export function run(input: typeof Input.Type, source: Source): Output | ToolFailure {
  if (input.subsystem !== undefined && !(input.subsystem in SUBSYSTEMS)) return unknownSubsystem(input.subsystem)

  if (input.op === "keys") {
    const floor = input.level === undefined ? 0 : LogRead.LEVEL_ORDER[input.level]
    const needle = input.match?.toLowerCase()
    const selected = Object.keys(EVENTS)
      .filter((key) => {
        const declaration = EVENTS[key as EventKey]
        if (input.subsystem !== undefined && !key.startsWith(`${input.subsystem}.`)) return false
        if (LogRead.LEVEL_ORDER[declaration.level] < floor) return false
        if (needle !== undefined && !`${key} ${declaration.message}`.toLowerCase().includes(needle)) return false
        return true
      })
      .sort()
    if (selected.length === 0)
      return {
        ok: false,
        message: `No declared event matches. Subsystems: ${subsystemNames().join(", ")}.`,
      }
    const shown = selected.slice(0, MAX_KEYS)
    const rest = selected.length - shown.length
    return {
      ok: true,
      message: [
        `${selected.length} declared event${selected.length === 1 ? "" : "s"}` +
          (rest > 0 ? ` (showing ${shown.length}; narrow with subsystem/level/match)` : ""),
        ...shown.map(declarationLine),
      ].join("\n"),
    }
  }

  const filter = filterOf(input, source)
  if (input.since !== undefined && filter.sinceMs === undefined)
    return new ToolFailure({
      message: `"${input.since}" is not a duration. Use a number and a unit: '30m', '4h', '2d'.`,
    })

  if (input.op === "count") {
    const buckets = LogRead.tally(
      { ...filter, directory: source.directory, name: source.name, limit: 0 },
      input.by ?? "event",
    )
    if (buckets.length === 0) return { ok: true, message: "No lines match. Widen the filter, or check {op:'keys'}." }
    const shown = buckets.slice(0, MAX_BUCKETS)
    const total = buckets.reduce((sum, [, n]) => sum + n, 0)
    return {
      ok: true,
      message: [
        `${total} line${total === 1 ? "" : "s"} in ${buckets.length} bucket${buckets.length === 1 ? "" : "s"}, by ${input.by ?? "event"}:`,
        ...shown.map(([bucket, n]) => `${String(n).padStart(6)}  ${bucket}`),
      ].join("\n"),
    }
  }

  const plane = input.plane ?? "local"
  const result = LogRead.scan({
    ...filter,
    directory: source.directory,
    name: source.name,
    limit: clamp(input.limit, DEFAULT_LIMIT, MAX_LIMIT),
    plane,
  })
  if (result.lines.length === 0)
    return {
      ok: true,
      message:
        result.scanned === 0
          ? `No log lines found under ${displayPath(source.directory)}. A fresh instance may not have written one yet.`
          : `No line matches (examined ${result.scanned}). Widen the filter, or start from {op:'count'}.`,
    }
  const header =
    `${result.lines.length} line${result.lines.length === 1 ? "" : "s"}, oldest first` +
    (plane === "maintenance" ? " · maintenance plane: local-only columns are shown as ‹class›" : "") +
    (result.truncated ? " · scan ceiling reached, older history not examined" : "")
  return { ok: true, message: `${header}\n${formatLines(result.lines, plane)}` }
}

export const metadata = { description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
            execute: (input) =>
              Effect.try({
                try: () => run(input, instanceSource()),
                catch: (error) => new ToolFailure({ message: `Could not read the instance log: ${String(error)}` }),
              }).pipe(
                Effect.flatMap((result) =>
                  result instanceof ToolFailure ? Effect.fail(result) : Effect.succeed(result),
                ),
              ),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({ name: "tool/log", layer, deps: [ToolRegistry.node] })

export const activeSegment = () => path.join(Global.Path.log, "novaclaw.log")
