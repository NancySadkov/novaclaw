import fsSync from "node:fs"
import path from "node:path"
import { Effect, Layer, Logger, References } from "effect"
import { Global } from "@novaclaw/core/global"
import { Observability } from "@novaclaw/core/observability"
import { LogFile } from "@novaclaw/core/observability/log-file"
import { Logging } from "@novaclaw/core/observability/logging"

const paths = Global.make()
const logFile = path.join(paths.log, "novaclaw.log")

const doubled = Layer.unwrap(
  Effect.sync(() => {
    const forApp = Logger.layer([...Logging.loggers()], { mergeWithExisting: false }).pipe(
      Layer.merge(Layer.succeed(References.MinimumLogLevel, Logging.minimumLogLevel())),
    )
    const forReport = Logger.layer([...Logging.loggers()], { mergeWithExisting: false }).pipe(
      Layer.merge(Layer.succeed(References.MinimumLogLevel, Logging.minimumLogLevel())),
    )
    return Layer.merge(forApp, Layer.effectDiscard(Logging.reportUsage()).pipe(Layer.provide(forReport)))
  }),
)

const layer = process.env["NOVACLAW_LOG_DOUBLE"] === "1" ? doubled : Observability.layer

const writers = await Effect.runPromise(
  Effect.sync(() => LogFile.openWriters()).pipe(Effect.provide(layer), Effect.scoped),
)

process.stdout.write(
  JSON.stringify({
    log: paths.log,
    writers,
    content: fsSync.existsSync(logFile) ? fsSync.readFileSync(logFile, "utf8") : null,
  }) + "\n",
)
