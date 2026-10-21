import fsSync from "node:fs"
import { Effect, Logger } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { LogFile } from "@novaclaw/core/observability/log-file"
import { Logging } from "@novaclaw/core/observability/logging"

const writerFile = process.argv[2]!
const controlFile = process.argv[3]!

const sizeOf = (file: string) => {
  try {
    return fsSync.statSync(file).size
  } catch {
    return -1
  }
}

const writer = LogFile.open({ file: writerFile })
await Effect.runPromise(
  Effect.logInfo("flush-on-exit probe").pipe(Effect.provide(Logger.layer([Logging.sink(writer, "exitrun")]))),
)

await Effect.gen(function* () {
  const logger = yield* Logger.toFile(Logging.formatter("exitrun"), controlFile, { flag: "a" })
  yield* Effect.logInfo("flush-on-exit control").pipe(Effect.provide(Logger.layer([logger])))

  process.stdout.write(
    JSON.stringify({ writerBeforeExit: sizeOf(writerFile), controlBeforeExit: sizeOf(controlFile) }) + "\n",
  )

  process.exit(0)
}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer), Effect.runPromise)
