import { createInterface } from "node:readline"
import childProcess from "node:child_process"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import { SessionSchema } from "@novaclaw/core/session/schema"

const mode = process.argv[2] ?? "settle"
const input = createInterface({ input: process.stdin })
let identity:
  | {
      readonly version: 1
      readonly sessionID: SessionSchema.ID
      readonly attemptID: string
      readonly generation: number
    }
  | undefined
let acknowledgements = 0
let deviceStage = 0
let generationReleased = false
let revocationAnswered = false
let blockingPermissionAnswered = false
let blockingPublishAnswered = false

const emit = (message: SessionWorkerProtocol.WorkerMessage) =>
  process.stdout.write(SessionWorkerProtocol.encodeLine(message))

input.on("line", (line) => {
  const decoded = SessionWorkerProtocol.decodeHostLine(line)
  if (!decoded.ok) process.exit(64)
  const message = decoded.message
  if (message.type === "start") {
    identity = {
      version: SessionWorkerProtocol.VERSION,
      sessionID: message.sessionID,
      attemptID: mode === "stale" ? `${message.attemptID}_stale` : message.attemptID,
      generation: message.generation,
    }
    if (mode === "unready") {
      setInterval(() => undefined, 1_000)
      return
    }
    emit({ ...identity, type: "ready", workerPID: process.pid })
    if (mode === "silent-provider" || mode === "token-provider" || mode === "settled-provider") {
      emit({
        ...identity,
        type: "execution-provider-started",
        requestID: "rpc_provider_start",
        recovery: {
          attemptID: "evt_fixture_provider" as never,
          assistantMessageID: "msg_fixture_provider" as never,
          model: { id: "fixture" as never, providerID: "fixture" as never },
          startedAt: Date.now(),
          toolProtocol: false,
        },
      })
      const heartbeat = setInterval(() => {
        emit({ ...identity!, type: "heartbeat", at: Date.now() })
        emit({ ...identity!, type: "publish-event", requestID: `rpc_noise_${Date.now()}`, eventType: "session.next.synthetic", data: {} })
      }, 40)
      if (mode === "token-provider") setTimeout(() => emit({
        ...identity!, type: "publish-event", requestID: "rpc_token", eventType: "session.next.text.delta", data: {},
      }), 170)
      if (mode === "settled-provider") setTimeout(() => emit({
        ...identity!, type: "execution-provider-settled", requestID: "rpc_provider_settled", providerAttemptID: "evt_fixture_provider",
      }), 120)
      if (mode !== "silent-provider") setTimeout(() => {
        clearInterval(heartbeat)
        emit({ ...identity!, type: "settled" })
      }, 420)
      return
    }
    if (mode === "revocation-cancel") {
      emit({ ...identity, type: "device-await-revocation", requestID: "rpc_wait", deviceKey: "gpu" })
      setTimeout(() => emit({ ...identity!, type: "rpc-cancel", requestID: "rpc_wait" }), 50)
      setTimeout(() => emit({ ...identity!, type: "settled" }), 400)
      return
    }
    if (mode === "settle") {
      emit({ ...identity, type: "settled" })
      return
    }
    if (mode === "fail") {
      emit({ ...identity, type: "failed", classification: "fixture-failure", detail: "deliberate" })
      return
    }
    if (mode === "crash") process.exit(42)
    if (mode === "signal") process.kill(process.pid, "SIGTERM")
    if (mode === "defect") {
      process.stdout.write("{not worker protocol}\n")
      return
    }
    if (mode === "late-stale") {
      emit({ ...identity, attemptID: `${identity.attemptID}_old`, type: "heartbeat", at: Date.now() })
      return
    }
    if (mode === "busy") {
      // Bounded by the host heartbeat deadline. Deliberately synchronous: this is the event-loop
      // wedge a same-process Effect fiber cannot contain and a worker process must contain.
      for (;;) Math.imul(17, 19)
    }
    if (mode === "bash-prelaunch-busy") {
      emit({
        ...identity,
        type: "execution-tool-dispatched",
        requestID: "rpc_bash_dispatch",
        callID: "call_bash_wedged",
        name: "bash",
        sideEffect: "external-unknown",
      })
      // The Daedalus shape: checkpoint publication succeeds, then synchronous command parsing
      // wedges before process creation and before another heartbeat can run.
      for (;;) Math.imul(23, 29)
    }
    if (mode === "stage-then-park") {
      process.stderr.write("[stage] mark:tool-settled-probe at=1 pid=0\n")
      process.stderr.write("[lock] taking stmt=update probe site=fixture\n")
      const beat = setInterval(() => emit({ ...identity!, type: "heartbeat", at: Date.now() }), 30)
      setTimeout(() => {
        clearInterval(beat)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
      }, 200)
      return
    }
    if (mode === "beat-then-wedge") {
      const beat = setInterval(() => emit({ ...identity!, type: "heartbeat", at: Date.now() }), 30)
      setTimeout(() => {
        clearInterval(beat)
        // Beat healthily for a while, then block the loop: the wedge the reap bound must catch, carrying
        // a recorded history of the gaps this worker SURVIVED - the distribution the bound comes from.
        for (;;) Math.imul(41, 43)
      }, 400)
      return
    }
    if (mode === "bash-running") {
      emit({
        ...identity,
        type: "execution-tool-dispatched",
        requestID: "rpc_bash_running_dispatch",
        callID: "call_bash_running",
        name: "bash",
        sideEffect: "external-unknown",
      })
      const heartbeat = setInterval(() => emit({ ...identity!, type: "heartbeat", at: Date.now() }), 50)
      setTimeout(() => {
        clearInterval(heartbeat)
        emit({
          ...identity!,
          type: "execution-tool-settled",
          requestID: "rpc_bash_running_settled",
          callID: "call_bash_running",
        })
        emit({ ...identity!, type: "settled" })
      }, 700)
      return
    }
    if (mode === "memory") {
      // A plain liveness receipt, carrying NO resource claim. It used to assert
      // `rssBytes: 2_000_000` here, and the supervisor used to kill on it — which is the defect this
      // fixture no longer participates in. The bound is read from outside now.
      emit({ ...identity, type: "heartbeat", at: Date.now() })
      return
    }
    if (mode === "child") {
      const marker = process.argv[3]
      if (!marker) process.exit(66)
      childProcess.spawn(
        process.execPath,
        [
          "-e",
          `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'leaked'), 1000); setInterval(() => {}, 1000)`,
        ],
        { stdio: "ignore", windowsHide: true },
      )
      setInterval(() => undefined, 1_000)
      return
    }
    if (mode === "publish") {
      for (const requestID of ["rpc_1", "rpc_2"])
        emit({
          ...identity,
          type: "publish-event",
          requestID,
          eventType: "session.next.synthetic",
          data: { sessionID: message.sessionID, requestID },
        })
      return
    }
    if (mode === "publish-rejected") {
      emit({
        ...identity,
        type: "publish-event",
        requestID: "rpc_reject",
        eventType: "session.next.synthetic",
        data: { sessionID: message.sessionID, requestID: "rpc_reject" },
      })
      return
    }
    if (mode === "device" || mode === "device-batch" || mode === "device-wait-overlap") {
      emit({
        ...identity,
        type: "device-admit",
        requestID: "rpc_admit",
        deviceKey: "provider/model",
        sessionClass: mode === "device" ? "interactive" : "goal-oriented",
        ...(mode === "device-wait-overlap" ? { concurrency: 1 } : {}),
      })
      return
    }
    if (mode === "interaction") {
      emit({
        ...identity,
        type: "access-check",
        requestID: "rpc_permission",
        input: { sessionID: message.sessionID, need: "read", subjects: ["README.md"] },
      })
      return
    }
    // A request the host can only answer by waiting on something outside this worker, issued
    // together with an ordered publication from what is, on the worker side, a different fiber.
    if (mode === "blocking-interaction") {
      emit({
        ...identity,
        type: "access-check",
        requestID: "rpc_permission",
        input: { sessionID: message.sessionID, need: "read", subjects: ["README.md"] },
      })
      emit({
        ...identity,
        type: "publish-event",
        requestID: "rpc_publish",
        eventType: "session.next.synthetic",
        data: { sessionID: message.sessionID, requestID: "rpc_publish" },
      })
      return
    }
    // `silent` stays alive but sends no heartbeat. This is a non-blocking hang fixture: it exercises
    // liveness without burning CPU or allocating memory in the test environment.
    setInterval(() => undefined, 1_000)
    return
  }
  if (!identity) process.exit(65)
  if (mode === "revocation-cancel" && "requestID" in message && message.requestID === "rpc_wait") {
    emit({ ...identity, type: "failed", classification: "worker-failure", detail: `cancelled request answered with ${message.type}` })
    return
  }
  if (mode === "blocking-interaction") {
    if (message.type === "access-result") blockingPermissionAnswered = true
    if (message.type === "event-published" || message.type === "event-rejected") blockingPublishAnswered = true
    if (blockingPermissionAnswered && blockingPublishAnswered) emit({ ...identity, type: "settled" })
    return
  }
  if (mode === "publish-rejected" && message.type === "event-rejected")
    emit({ ...identity, type: "failed", classification: "publish-rejected", detail: message.error })
  if (mode === "publish" && message.type === "event-published") {
    acknowledgements++
    if (acknowledgements === 2) emit({ ...identity, type: "settled" })
  }
  if (message.type === "device-admitted" && deviceStage === 0) {
    deviceStage = 1
    if (mode === "device-wait-overlap") {
      emit({
        ...identity,
        type: "device-await-revocation",
        requestID: "rpc_revocation",
        deviceKey: "provider/model",
      })
      emit({
        ...identity,
        type: "device-release",
        requestID: "rpc_release",
        deviceKey: "provider/model",
      })
      return
    }
    emit({
      ...identity,
      type: "device-report",
      requestID: "rpc_report",
      deviceKey: "provider/model",
      costTokens: 42,
    })
  } else if (message.type === "device-reported" && deviceStage === 1) {
    deviceStage = 2
    emit({
      ...identity,
      type: "device-release",
      requestID: "rpc_release",
      deviceKey: "provider/model",
    })
  } else if (message.type === "device-released" && deviceStage === 2) {
    emit({ ...identity, type: "settled" })
  } else if (mode === "device-wait-overlap" && message.type === "device-released") {
    generationReleased = true
    if (revocationAnswered) emit({ ...identity, type: "settled" })
  } else if (mode === "device-wait-overlap" && message.type === "device-revoked") {
    revocationAnswered = true
    if (generationReleased) emit({ ...identity, type: "settled" })
  }
  if (message.type === "access-result" && message.outcome === "allowed") {
    emit({ ...identity, type: "settled" })
  }
})
