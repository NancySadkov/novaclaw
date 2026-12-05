import { Effect } from "effect"
import { resolveNetworkOptions } from "../network"
import { StartingResponder } from "@novaclaw/core/starting-responder"
import { StartupProgress } from "@novaclaw/core/startup-progress"
import type { NetworkOptions } from "../network-options"
import { DatabasePath } from "@novaclaw/core/database/db-path"
import { ServerLaunchCredential } from "@novaclaw/core/server-launch-credential"
import { memoMap } from "@novaclaw/core/effect/memo-map"
import { Shutdown } from "@novaclaw/core/shutdown"
import { OwnedProcesses } from "@novaclaw/core/util/owned-processes"
import { disposeAllInstances } from "@/project/instance-runtime"
import { AppRuntime } from "@/effect/app-runtime"
import { ProcessJob } from "@novaclaw/core/util/process-job"
import { ExitIntent } from "../exit-intent"
import { Database } from "@novaclaw/core/database/database"
import { InstanceClock } from "@novaclaw/core/instance-clock"

const SHUTDOWN_DEADLINE = "5 seconds"

export const run = (args: NetworkOptions, starting: StartingResponder.Responder) =>
  AppRuntime.runPromise(
    Effect.gen(function* () {
      const containment = ProcessJob.adopt()
      if (containment !== "adopted")
        console.error(
          `[instance-job] OS process containment is ${containment}: ancestors will still be reaped, ` +
            `but a hard stop relies on cooperative teardown. See core/util/process-job.ts.`,
        )
      const { Server } = yield* Effect.promise(() => import("../../server/server"))
      if (!ServerLaunchCredential.isSet()) {
        console.log(
          "note: no --password given and no stored token, so this instance accepts unauthenticated " +
            "requests on its bind address. Pass --password, or set one in Settings → Instances.",
        )
      }
      if (!InstanceClock.isAllowed()) yield* InstanceClock.set((yield* Database.Service).db, undefined)
      const opts = yield* resolveNetworkOptions(args)
      StartupProgress.beat("starting services")
      const server = yield* Effect.promise(() =>
        Server.listen({ ...opts, memoMap, beforeBind: () => starting.release() }),
      ).pipe(Effect.ensuring(Effect.promise(() => starting.release())))
      for (const line of DatabasePath.databaseNotice({ file: DatabasePath.path(), real: DatabasePath.realFile() }))
        console.log(line)
      console.log(`novaclaw server listening on http://${server.hostname}:${server.port}`)

      let settling = false
      const settle = (signal: string) => {
        if (settling) return
        settling = true
        void Effect.runPromise(
          Shutdown.settleAll(
            [
              { name: "commands", settle: Effect.promise(() => OwnedProcesses.killAll()) },
              { name: "http", settle: Effect.promise(() => server.stop(true)) },
              { name: "instances", settle: Effect.promise(() => disposeAllInstances()) },
            ],
            SHUTDOWN_DEADLINE,
          ),
        )
          .then((report) => {
            console.log(`novaclaw server stopping (${signal}). ${Shutdown.describe(report)}`)
            process.exit(ExitIntent.settle({ kind: "shutdown" }, 0))
          })
          // Never let the reporting itself hold the process: an exit that hangs is worse than one
          // that says less. The intent is still recorded — the operator asked to stop either way, and
          // a failure to DESCRIBE the shutdown is not a reason to let the watchdog call it a crash.
          .catch(() => process.exit(ExitIntent.settle({ kind: "shutdown" }, 0)))
      }
      process.on("SIGINT", () => settle("SIGINT"))
      process.on("SIGTERM", () => settle("SIGTERM"))

      yield* Effect.never
    }),
  )
