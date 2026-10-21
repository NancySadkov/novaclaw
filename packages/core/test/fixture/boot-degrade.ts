import fsSync from "node:fs"
import path from "node:path"
import { Effect, Exit, Logger } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Global } from "@novaclaw/core/global"
import { Observability } from "@novaclaw/core/observability"
import { Logging } from "@novaclaw/core/observability/logging"

const report: Record<string, unknown> = {}

const paths = Global.make()
report["status"] = Global.directoryStatus()
report["data"] = paths.data
report["tmp"] = paths.tmp
report["log"] = paths.log

const original = process.env["NOVACLAW_HOME"]
report["unguarded"] = (original === undefined ? [] : [path.join(original, "data"), path.join(original, "data", "log")])
  .map((directory) => {
    try {
      fsSync.mkdirSync(directory, { recursive: true })
      return { directory, threw: false }
    } catch (cause) {
      return { directory, threw: true, message: cause instanceof Error ? cause.message : String(cause) }
    }
  })

const logFile = path.join(paths.log, "novaclaw.log")

const raw = await Effect.runPromise(
  Effect.exit(Logger.toFile(Logging.formatter(), logFile, { flag: "a" })).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.scoped,
  ),
)
report["unguardedLogger"] = Exit.isFailure(raw) ? "failed" : "opened"

const guarded = await Effect.runPromiseExit(
  Logging.fileLoggerOrStderr(logFile).pipe(
    Effect.map((logger) => (logger === Logging.stderrLogger ? "stderr" : "file")),
    Effect.provide(NodeFileSystem.layer),
    Effect.scoped,
  ),
)
report["guardedLogger"] = Exit.isSuccess(guarded) ? guarded.value : "DIED"

const booted = await Effect.runPromiseExit(
  Effect.logInfo("boot-degrade probe reached the logger").pipe(Effect.provide(Observability.layer), Effect.scoped),
)
report["booted"] = Exit.isSuccess(booted)

report["logFileContent"] = fsSync.existsSync(logFile) ? fsSync.readFileSync(logFile, "utf8") : null

process.stdout.write(JSON.stringify(report) + "\n")
