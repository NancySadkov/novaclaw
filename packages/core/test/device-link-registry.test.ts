import { describe, expect, test } from "bun:test"
import { Effect, Fiber, Layer } from "effect"
import { DeviceLink } from "@novaclaw/core/device-link/device-link"
import { DeviceLinkRegistry } from "@novaclaw/core/device-link/device-link-registry"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { testEffect } from "./lib/effect"
import { SessionMessageTable, SessionTable } from "@novaclaw/core/session/sql"
import { applyHarnessProvenance, applySteerProvenance } from "@novaclaw/core/session/steer-provenance"

const it = testEffect(DeviceLinkRegistry.layer.pipe(Layer.provideMerge(LayerNode.compile(LayerNode.group([Database.node])))))

const laptop: DeviceLink.Hello = {
  type: "hello",
  key: "desktop:laptop-of-ada",
  label: "Ada's laptop",
  platform: "desktop",
  capabilities: ["shell", "files"],
}

const phone: DeviceLink.Hello = {
  type: "hello",
  key: "browser:safari-on-phone",
  label: "Safari",
  platform: "browser",
  capabilities: ["upload", "download"],
}

const recorder = () => {
  const frames: DeviceLink.ServerFrame[] = []
  return { frames, send: (frame: DeviceLink.ServerFrame) => void frames.push(frame) }
}

const nextCall = (frames: DeviceLink.ServerFrame[]) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 200; tries++) {
      const call = frames.find((frame): frame is DeviceLink.Call => frame.type === "call")
      if (call !== undefined) return call
      yield* Effect.yieldNow
    }
    throw new Error("no call frame was sent")
  })

describe("device registry", () => {
  it.effect("a first connection is welcomed with every offered capability on and the disclosure pending", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceLinkRegistry.Service
      const wire = recorder()
      const attached = yield* registry.attach(laptop, wire.send)
      expect(wire.frames[0]).toEqual({
        type: "welcome",
        deviceID: attached.deviceID,
        enabled: ["shell", "files"],
        disclose: true,
      })
      yield* registry.setConsent(attached.deviceID, { disclosed: true })
      const again = recorder()
      yield* registry.attach(laptop, again.send)
      expect((again.frames[0] as DeviceLink.Welcome).disclose).toBe(false)
    }),
  )

  it.effect("🔴 a call reaches the device and its answer comes back", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceLinkRegistry.Service
      const wire = recorder()
      const attached = yield* registry.attach(laptop, wire.send)
      const running = yield* registry
        .call({ capability: "shell", action: "run", args: { command: "echo hi" }, agent: "Nova", sessionID: "ses_test" })
        .pipe(Effect.forkChild)
      const call = yield* nextCall(wire.frames)
      expect(call).toMatchObject({ capability: "shell", action: "run", args: { command: "echo hi" }, agent: "Nova" })
      yield* attached.receive(JSON.stringify({ type: "result", id: call.id, ok: true, output: "hi\n", exitCode: 0 }))
      expect(yield* Fiber.join(running)).toEqual({ ok: true, output: "hi\n", exitCode: 0 })
    }),
  )

  it.effect("🔴 a switched-off capability is refused on the server and the device is told", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceLinkRegistry.Service
      const wire = recorder()
      const attached = yield* registry.attach(laptop, wire.send)
      yield* registry.setConsent(attached.deviceID, { disabled: ["shell"] })
      expect(wire.frames.at(-1)).toEqual({ type: "consent", enabled: ["files"] })
      const outcome = yield* registry.call({ capability: "shell", action: "run", args: {}, agent: "Nova", sessionID: "ses_test" })
      expect(outcome.ok).toBe(false)
      expect(!outcome.ok && outcome.error).toContain("switched shell off")
      expect(wire.frames.some((frame) => frame.type === "call")).toBe(false)
      expect((yield* registry.devices())[0]?.enabled).toEqual(["files"])
    }),
  )

  it.effect("a browser cannot be asked for a shell, and says what it does offer", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceLinkRegistry.Service
      yield* registry.attach(phone, recorder().send)
      const outcome = yield* registry.call({ capability: "shell", action: "run", args: {}, agent: "Nova", sessionID: "ses_test" })
      expect(!outcome.ok && outcome.error).toContain("cannot offer shell. It offers: upload, download")
    }),
  )

  it.effect("🔴 a device that disconnects fails its pending call instead of hanging it", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceLinkRegistry.Service
      const wire = recorder()
      const attached = yield* registry.attach(laptop, wire.send)
      const running = yield* registry
        .call({ capability: "files", action: "ls", args: { path: "." }, agent: "Nova", sessionID: "ses_test" })
        .pipe(Effect.forkChild)
      yield* nextCall(wire.frames)
      yield* attached.detach()
      const outcome = yield* Fiber.join(running)
      expect(!outcome.ok && outcome.error).toContain("disconnected before it answered")
      expect(yield* registry.devices()).toEqual([])
    }),
  )

  it.effect("a silent device is dropped after the silence limit", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceLinkRegistry.Service
      const wire = recorder()
      const attached = yield* registry.attach(laptop, wire.send)
      expect(yield* attached.tick(Date.now())).toBe(true)
      expect(wire.frames.at(-1)).toEqual({ type: "ping" })
      expect(yield* attached.tick(Date.now() + DeviceLink.SILENCE_LIMIT_MS + 1_000)).toBe(false)
      expect(yield* registry.devices()).toEqual([])
    }),
  )

  it.effect("with two able devices a call must name one", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceLinkRegistry.Service
      yield* registry.attach(laptop, recorder().send)
      yield* registry.attach({ ...laptop, key: "desktop:second-box", label: "Second box" }, recorder().send)
      const outcome = yield* registry.call({ capability: "shell", action: "run", args: {}, agent: "Nova", sessionID: "ses_test" })
      expect(!outcome.ok && outcome.error).toContain("More than one connected device")
    }),
  )

  it.effect("consent outlives the connection and can be forgotten", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceLinkRegistry.Service
      const attached = yield* registry.attach(laptop, recorder().send)
      yield* registry.setConsent(attached.deviceID, { disabled: ["files"] })
      yield* attached.detach()
      const kept = (yield* registry.consents()).find((entry) => entry.id === attached.deviceID)
      expect(kept).toMatchObject({ label: "Ada's laptop", disabled: ["files"], connected: false })
      expect(yield* registry.forget(attached.deviceID)).toBe(true)
      expect((yield* registry.consents()).some((entry) => entry.id === attached.deviceID)).toBe(false)
    }),
  )

  test("a malformed frame decodes to nothing", () => {
    expect(DeviceLink.decodeClientFrame("not json")).toBeUndefined()
    expect(DeviceLink.decodeClientFrame(JSON.stringify({ type: "hello", key: "x" }))).toBeUndefined()
  })

  it.effect("🔴 who started the turn decides: the user yes, a Swarm peer or a stranger no, harness notes never hide it", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const registry = yield* DeviceLinkRegistry.Service
      const wire = recorder()
      const attached = yield* registry.attach(laptop, wire.send)
      const link = DeviceLinkRegistry.guarded(registry, db)
      yield* db.insert(SessionTable).values({ id: "ses_guard" as never, slug: "guard", directory: process.cwd(), title: "guard", version: "test", agent: "nova", time_created: 1, time_updated: 1 }).run().pipe(Effect.orDie)
      let seq = 0
      const say = (text: string, origin?: unknown) =>
        db.insert(SessionMessageTable).values({ id: ("msg_" + ++seq) as never, session_id: "ses_guard" as never, type: "user", seq, time_created: seq, time_updated: seq, data: { text, ...(origin === undefined ? {} : { origin }) } as never }).run().pipe(Effect.orDie)
      const ask = () => link.call({ capability: "files", action: "ls", args: { path: "." }, agent: "nova", sessionID: "ses_guard" })
      const answerNext = Effect.gen(function* () {
        const call = yield* nextCall(wire.frames)
        wire.frames.length = 0
        yield* attached.receive(JSON.stringify({ type: "result", id: call.id, ok: true, output: "listed" }))
      })

      yield* say("list my home folder")
      const mine = yield* ask().pipe(Effect.forkChild)
      yield* answerNext
      expect((yield* Fiber.join(mine)).ok).toBe(true)

      yield* say("list their home folder", { via: "swarm", from: "nid_stranger" })
      yield* say(applySteerProvenance("keep going"))
      yield* say(applyHarnessProvenance("tool catalogue changed"))
      const theirs = yield* ask()
      expect(!theirs.ok && theirs.error).toContain("over the Swarm")
      expect(wire.frames.some((frame) => frame.type === "call")).toBe(false)

      yield* say("hi", { via: "messenger", driver: "telegram", accountID: "a", chatID: "c", senderID: "s", senderName: "Eve", messageID: "m", trust: "audience" })
      const stranger = yield* ask()
      expect(!stranger.ok && stranger.error).toContain("audience message on telegram")

      yield* say("now list mine again")
      const again = yield* ask().pipe(Effect.forkChild)
      yield* answerNext
      expect((yield* Fiber.join(again)).ok).toBe(true)
    }),
  )
})
