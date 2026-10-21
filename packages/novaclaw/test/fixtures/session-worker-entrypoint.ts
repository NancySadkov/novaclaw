import { SessionWorkerEntrypoint } from "../../src/session-worker/entrypoint"
import { DateTime, Effect } from "effect"
import { SessionMessage } from "@novaclaw/core/session/message"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"

const mode = process.argv[2] ?? "settle"

await SessionWorkerEntrypoint.run({
  heartbeatIntervalMs: 50,
  drain: async (context) => {
    if (mode === "cooperate" || mode === "cooperate-caught") {
      const handoff = Effect.runPromise(context.capabilities.execution.cooperate!())
      if (mode === "cooperate-caught") await handoff.catch(() => undefined)
      else await handoff
      return
    }
    if (mode === "publish") {
      await context.capabilities.publishEvent("session.next.synthetic", {
        sessionID: context.lease.sessionID,
        source: "entrypoint-fixture",
      })
      return
    }
    if (mode === "interrupt") {
      await new Promise<void>((resolve) => context.signal.addEventListener("abort", () => resolve(), { once: true }))
      return
    }
    if (mode === "command-stop") {
      await new Promise<void>((resolve, reject) => {
        const unregister = context.registerCommandStop(async (commandID, reason) => {
          unregister()
          if (commandID !== "job_fixture" || reason !== "Enough output") {
            reject(new Error(`unexpected command stop: ${commandID} / ${reason}`))
            return
          }
          resolve()
        })
      })
      return
    }
    if (mode === "execution") {
      await Effect.runPromise(
        context.capabilities.execution.toolDispatched({
          callID: "call_fixture",
          name: "write",
          sideEffect: "idempotent-write",
        }),
      )
      await Effect.runPromise(context.capabilities.execution.toolSettled("call_fixture"))
      await Effect.runPromise(context.capabilities.execution.advance("provider", "mark"))
      await Effect.runPromise(context.capabilities.execution.servedBy("vllm-fixture-a44fe734"))
      await Effect.runPromise(
        context.capabilities.execution.contextUpdated!({
          messageID: SessionMessage.ID.create(),
          timestamp: DateTime.makeUnsafe(1234),
          text: "context changed",
          snapshot: {},
        }),
      )
      await Bun.sleep(120)
      return
    }
    if (mode === "config-changed") {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const reloaded = yield* Effect.promise(async () => Promise.withResolvers<void>())
            yield* ConfigStoreWrite.registerReload("catalog", () => Effect.sync(() => reloaded.resolve()))
            yield* ConfigStoreWrite.refreshDomain("agents")
            yield* Effect.promise(() => reloaded.promise)
          }),
        ),
      )
      return
    }
    if (mode === "log") {
      console.log("worker diagnostic must not enter the protocol")
      return
    }
    if (mode === "fail") throw new Error("entrypoint fixture failed")
  },
})
