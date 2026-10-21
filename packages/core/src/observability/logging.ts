import { Effect, Formatter, Logger, type LogLevel } from "effect"
import path from "path"
import { Log } from "@novaclaw/schema/log"
import { Global } from "../global"
import { LogFile } from "./log-file"
import { LogRead } from "./log-read"
import { LogSettings } from "./log-settings"
import { runID } from "./shared"

export function formatter(id: string = runID) {
  return Logger.map(Logger.formatStructured, (output) => {
    const messages = Array.isArray(output.message) ? output.message : [output.message]
    return [
      ["timestamp", output.timestamp],
      ["level", output.level],
      ["run", id],
      ...messages.flatMap((value) => (plain(value) ? flatten(value) : [["message", value] as const])),
      ...(output.cause === undefined ? [] : [["cause", output.cause] as const]),
      ...flatten(output.spans),
      ...flatten(output.annotations),
    ]
      .map(([key, value]) => `${key}=${format(value)}`)
      .join(" ")
  })
}

function flatten(
  input: Record<string, unknown>,
  prefix = "",
  seen = new WeakSet<object>(),
): Array<readonly [string, unknown]> {
  if (seen.has(input)) return [[prefix, "[Circular]"]]
  seen.add(input)
  const entries = Object.entries(input)
  if (entries.length === 0 && prefix) return [[prefix, input]]
  return entries.flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key
    return plain(value) ? flatten(value, path, seen) : [[path, value] as const]
  })
}

function plain(input: unknown): input is Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return false
  const prototype = Object.getPrototypeOf(input)
  return prototype === Object.prototype || prototype === null
}

function format(input: unknown) {
  const value = typeof input === "string" ? input : Formatter.format(input)
  return /^[^\s="\\]+$/.test(value) ? value : JSON.stringify(value)
}

export const defaultLogFile = () => path.join(Global.Path.log, "novaclaw.log")

const stderrSink = Logger.make<unknown, void>((options) => {
  process.stderr.write(formatter().log(options) + "\n")
})
export const stderrLogger = LogSettings.filter(stderrSink)

const mirrored = () => process.env.NOVACLAW_PRINT_LOGS === "1"

const IMMEDIATE = new Set<LogLevel.LogLevel>(["Error", "Fatal"])

export function writer(file = defaultLogFile(), options: Partial<LogFile.Options> = {}) {
  return Effect.acquireRelease(
    Effect.sync(() =>
      LogFile.open({
        file,
        mirrored: mirrored(),
        onDegrade: (reason, target) =>
          console.error(
            `[novaclaw] WARNING: could not write the log file ${target} (${reason}), so this run ` +
              `logs to stderr instead. Nothing else is disabled. Pass --home <dir> (or set ` +
              `NOVACLAW_HOME) to put the instance somewhere writable.`,
          ),
        ...options,
      }),
    ),
    (open) => Effect.sync(() => open.close()),
  )
}

export function sink(open: LogFile.Writer, id: string = runID) {
  const format = formatter(id)
  return LogSettings.filter(
    Logger.make<unknown, void>((options) => {
      const line = format.log(options) + "\n"
      if (!open.write(line, IMMEDIATE.has(options.logLevel)) && !mirrored()) process.stderr.write(line)
    }),
  )
}

export function fileLoggerOrStderr(file = defaultLogFile(), id: string = runID) {
  return writer(file).pipe(Effect.map((open) => (open.available ? sink(open, id) : stderrLogger)))
}

export function fileLogger(file = defaultLogFile(), id: string = runID) {
  return writer(file).pipe(Effect.map((open) => sink(open, id)))
}

export function reportUsage(file = defaultLogFile()) {
  return Effect.suspend(() => {
    const directory = path.dirname(file)
    const name = path.basename(file).replace(/\.log$/, "")
    const measured = LogRead.usage(directory, name)
    const size = Log.event("log.file.usage", {
      "log.bytes": measured.bytes,
      "log.active.bytes": measured.activeBytes,
      "log.segments": measured.segments,
    })
    if (measured.bytesPerHour === undefined || measured.spanHours === undefined) return size
    return Effect.flatMap(size, () =>
      Log.event("log.file.rate", {
        "log.bytes.per.hour": measured.bytesPerHour!,
        "log.active.bytes": measured.activeBytes,
        "log.span.hours": measured.spanHours!,
      }),
    )
  })
}

export function minimumLogLevel() {
  return "Debug" as const satisfies LogLevel.LogLevel
}

export function loggers() {
  return process.env.NOVACLAW_PRINT_LOGS === "1" ? [fileLoggerOrStderr(), stderrLogger] : [fileLoggerOrStderr()]
}

export * as Logging from "./logging"
