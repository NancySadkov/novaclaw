import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AffectEngine } from "@novaclaw/core/affect/engine"
import { AffectRun } from "@novaclaw/core/affect/run"
import { AffectStore } from "@novaclaw/core/affect/store"
import { Database } from "@novaclaw/core/database/database"
import { Senses } from "@novaclaw/core/visceral/senses"
import { Touch } from "@novaclaw/core/visceral/touch"
import { TouchKinds } from "@novaclaw/core/visceral/touch-kinds"
import { testEffect } from "./lib/effect"

const it = testEffect(Database.layerFromPath(":memory:"))
const NOW = 1_800_000_000_000

const uncapped = (db: Database.Interface["db"], sessionID: string) =>
  AffectStore.save(db, sessionID, AffectEngine.create(NOW, { cap: 1 }), NOW)

describe("feelings stored per session", () => {
  it.effect("a stimulus waits in the queue, is absorbed once, and the state survives a save", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(AffectStore.stimulusOf({ emotion: "pain", strength: 0 })).toBeUndefined()
      expect(AffectStore.stimulusOf({ emotion: "", strength: 1 })).toBeUndefined()
      const stimulus = AffectStore.stimulusOf({ emotion: "Pain", strength: 3, subject: "  the   stove ", dynamics: { minGap: 4 } })!
      expect(stimulus).toEqual({ emotion: "pain", strength: 1, subject: "the stove", dynamics: { minGap: 4 } })
      expect(yield* AffectStore.enqueue(db, "ses_a", [stimulus], NOW)).toBe(1)
      const peeked = yield* AffectStore.peek(db, "ses_a", NOW)
      expect(AffectEngine.felt(peeked)[0]?.emotion).toBe("pain")
      const state = yield* AffectStore.load(db, "ses_a", NOW)
      expect(state.instances).toEqual([])
      expect(yield* AffectStore.absorb(db, "ses_a", state, NOW)).toBe(1)
      expect(yield* AffectStore.absorb(db, "ses_a", state, NOW)).toBe(0)
      expect(AffectEngine.find(state, "pain", "the stove")?.dynamics.minGap).toBe(4)
      yield* AffectStore.save(db, "ses_a", state, NOW)
      const back = yield* AffectStore.load(db, "ses_a", NOW)
      expect(AffectEngine.felt(back)[0]!.intensity).toBeCloseTo(AffectEngine.felt(state)[0]!.intensity, 9)
      expect((yield* AffectStore.load(db, "ses_other", NOW)).instances).toEqual([])
      yield* AffectStore.forget(db, "ses_a")
      expect((yield* AffectStore.load(db, "ses_a", NOW)).instances).toEqual([])
    }),
  )

  it.effect("a level the owner drags in, locked or not, travels through the queue to the running colleague", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(AffectStore.stimulusOf({ emotion: "Joy", set: 1.4, lock: true })).toEqual({
        emotion: "joy",
        strength: 0,
        set: 1,
        lock: true,
      })
      expect(AffectStore.stimulusOf({ emotion: "joy", lock: false })).toEqual({ emotion: "joy", strength: 0, lock: false })
      expect(AffectStore.stimulusOf({ emotion: "Joy", forget: true, subject: "Mira", set: 0.3 })).toEqual({ emotion: "joy", strength: 0, forget: true, subject: "Mira" })
      expect(AffectStore.stimulusOf({ emotion: "joy", strength: 0.5, manual: true })).toEqual({ emotion: "joy", strength: 0.5, manual: true })
      expect(AffectStore.stirs(AffectStore.stimulusOf({ emotion: "joy", forget: true })!)).toBe(false)
      yield* uncapped(db, "ses_lock")
      yield* AffectStore.enqueue(db, "ses_lock", [AffectStore.stimulusOf({ emotion: "joy", set: 0.4, lock: true })!], NOW)
      yield* AffectStore.enqueue(db, "ses_lock", [AffectStore.stimulusOf({ emotion: "joy", strength: -0.5 })!], NOW)
      const live = yield* AffectRun.begin(db, { sessionID: "ses_lock", sensitivity: undefined, now: NOW })
      yield* AffectRun.feed(db, live, { text: "x".repeat(4_000), channel: "thinking", now: NOW + 60_000 })
      yield* AffectRun.finish(db, live, NOW + 60_000)
      const peeked = yield* AffectStore.peek(db, "ses_lock", NOW + 3_600_000)
      expect(AffectEngine.felt(peeked)[0]!.intensity).toBeCloseTo(0.4, 5)
      expect(AffectEngine.felt(peeked)[0]!.locked).toBe(true)
    }),
  )

  it.effect("🔴 a feeling the owner drags to 0 while the colleague sleeps is still there when it wakes; letting go removes it", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* uncapped(db, "ses_zero")
      const manual = (raw: Record<string, unknown>) => AffectStore.stimulusOf({ ...raw, manual: true })!
      yield* AffectStore.enqueue(db, "ses_zero", [manual({ emotion: "longing", strength: 0.7, subject: "Nancy", dynamics: { threshold: 0.05 } })], NOW)
      yield* AffectStore.enqueue(db, "ses_zero", [manual({ emotion: "", closed: true })], NOW + 1_000)
      yield* AffectStore.enqueue(db, "ses_zero", [manual({ emotion: "longing", subject: "Nancy", set: 0 })], NOW + 9 * 3_600_000)
      const peeked = yield* AffectStore.peek(db, "ses_zero", NOW + 10 * 3_600_000)
      expect(AffectEngine.find(peeked, "longing", "Nancy")).toBeDefined()
      const live = yield* AffectRun.begin(db, { sessionID: "ses_zero", sensitivity: undefined, now: NOW + 10 * 3_600_000 })
      yield* AffectRun.finish(db, live, NOW + 10 * 3_600_000)
      const saved = yield* AffectStore.load(db, "ses_zero", NOW + 11 * 3_600_000)
      expect(AffectEngine.find(saved, "longing", "Nancy")?.dynamics.threshold).toBe(0.05)
      yield* AffectStore.enqueue(db, "ses_zero", [manual({ emotion: "longing", subject: "Nancy", forget: true })], NOW + 12 * 3_600_000)
      expect(AffectEngine.find(yield* AffectStore.peek(db, "ses_zero", NOW + 12 * 3_600_000), "longing", "Nancy")).toBeUndefined()
    }),
  )

  it.effect("a feeling fired while thinking is felt at once; one fired while replying waits for the next step", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* uncapped(db, "ses_b")
      yield* AffectStore.enqueue(db, "ses_b", [{ emotion: "surprise", strength: 1, subject: "the meteorite" }], NOW)
      const live = yield* AffectRun.begin(db, { sessionID: "ses_b", sensitivity: undefined, now: NOW })
      const thought = yield* AffectRun.feed(db, live, { text: "x".repeat(40), channel: "thinking", now: NOW + 500 })
      expect(thought.length).toBeGreaterThan(0)
      const felt = yield* Senses.take(db, "ses_b", NOW + 500)
      expect(felt.map((sensed) => sensed.source)).toEqual([AffectRun.sourceOf("surprise", true)])
      expect(felt.every((sensed) => AffectRun.isEmotionSource(sensed.source))).toBe(true)
      expect(felt[0]!.text).toContain("surprise at the meteorite")
      const spoken = yield* AffectRun.feed(db, live, { text: "y".repeat(400), channel: "speaking", now: NOW + 900 })
      expect(spoken.length).toBeGreaterThan(0)
      expect(yield* Senses.take(db, "ses_b", NOW + 900)).toEqual([])
      yield* AffectRun.finish(db, live, NOW + 1_000)
      const later = yield* Senses.take(db, "ses_b", NOW + 1_000)
      expect(later.length).toBe(1)
      expect(later[0]!.text.toLowerCase()).toContain("surprise")
      expect(later[0]!.text).not.toContain("meteorite")
      expect((yield* AffectStore.load(db, "ses_b", NOW + 1_000)).generated).toBe(live.state.generated)
    }),
  )

  it.effect("a reminder in the user's words stirs a lingering feeling once per message, and the mood is told", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* uncapped(db, "ses_c")
      yield* AffectStore.enqueue(
        db,
        "ses_c",
        [{ emotion: "grief", strength: 1, subject: "Mira" }, { emotion: "grief", strength: 0, subject: "Mira", realTime: true }],
        NOW,
      )
      yield* AffectRun.finish(db, yield* AffectRun.begin(db, { sessionID: "ses_c", sensitivity: undefined, now: NOW }), NOW)
      expect(yield* Senses.take(db, "ses_c", NOW)).toEqual([])
      const day = 24 * 3_600_000
      yield* AffectRun.finish(db, yield* AffectRun.begin(db, { sessionID: "ses_c", sensitivity: undefined, now: NOW + day }), NOW + day)
      const told = yield* Senses.take(db, "ses_c", NOW + day)
      expect(told.map((sensed) => sensed.source)).toEqual([AffectRun.MOOD_SOURCE])
      expect(told[0]!.text).toContain("grief for Mira")
      const first = yield* AffectRun.begin(db, { sessionID: "ses_c", sensitivity: undefined, cue: "Do you remember Mira?", now: NOW + day })
      const sharp = AffectEngine.felt(first.state)[0]!.phasic
      yield* AffectRun.finish(db, first, NOW + day)
      const again = yield* AffectRun.begin(db, { sessionID: "ses_c", sensitivity: undefined, cue: "Do you remember Mira?", now: NOW + day })
      expect(AffectEngine.felt(again.state)[0]!.phasic).toBeLessThanOrEqual(sharp)
      expect(sharp).toBeGreaterThan(0.1)
    }),
  )

  it.effect("only a colleague with Visceral mode and Emotions on feels", () =>
    Effect.sync(() => {
      expect(AffectRun.on({ visceralMode: true, emotions: true })).toBe(true)
      expect(AffectRun.on({ visceralMode: true })).toBe(false)
      expect(AffectRun.on({ emotions: true })).toBe(false)
      expect(AffectRun.on(undefined)).toBe(false)
    }),
  )
})

describe("touches and the feelings they stir", () => {
  it.effect("a touch has no feelings of its own: the classifier picks them each time", () =>
    Effect.sync(() => {
      for (const kind of Touch.PALETTE) expect(kind).not.toHaveProperty("feelings")
      expect(Touch).not.toHaveProperty("FEELINGS")
      expect(Touch).not.toHaveProperty("stimuliOf")
    }),
  )

  it.effect("the operator changes a built-in touch, makes a new one, and takes both back", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const builtins = yield* TouchKinds.list(db)
      expect(builtins.length).toBe(Touch.PALETTE.length)
      expect(builtins.every((kind) => kind.builtin && !kind.changed)).toBe(true)
      const changed = yield* TouchKinds.put(db, "poke", { given: "jabs you", manner: "Roughly", feelings: [{ emotion: "pain", gain: 0.4 }] }, NOW)
      expect(typeof changed === "string" ? changed : [changed.given, changed.manner]).toEqual(["jabs you", "roughly"])
      expect(changed, "old feelings sent by an older client are dropped").not.toHaveProperty("feelings")
      expect(typeof changed === "string" ? changed : changed.label).toBe("Poke")
      const picture = "data:image/png;base64,iVBORw0KGgo="
      const made = yield* TouchKinds.put(db, "Pat back", { label: "Pat back", image: picture, given: "pats your back", felt: "patted your back", intensity: 0.9 }, NOW)
      expect(typeof made === "string" ? made : [made.id, made.builtin, made.image, made.manner]).toEqual(["pat_back", false, picture, "gently"])
      expect(made, "a number scale sent by an older client is dropped").not.toHaveProperty("intensity")
      expect(yield* TouchKinds.put(db, "x", { label: "X", image: "data:image/svg+xml;base64,PHN2Zz4=" }, NOW)).toBe("invalid_image")
      expect(yield* TouchKinds.put(db, "  ", { label: "X" }, NOW)).toBe("invalid_id")
      expect((yield* TouchKinds.get(db, "pat_back"))?.felt).toBe("patted your back")
      expect((yield* TouchKinds.list(db)).length).toBe(Touch.PALETTE.length + 1)
      yield* TouchKinds.remove(db, "poke")
      yield* TouchKinds.remove(db, "pat_back")
      const back = yield* TouchKinds.list(db)
      expect(back.length).toBe(Touch.PALETTE.length)
      expect(back.find((kind) => kind.id === "poke")!.given).toBe(Touch.named("poke")!.given)
      const unknown = yield* TouchKinds.put(db, "hug", { manner: "0.7" }, NOW)
      expect(typeof unknown === "string" ? unknown : unknown.manner, "an unknown manner keeps the touch's own").toBe("gently")
    }),
  )

  it.effect("a touch is offered to colleagues unless the operator marks it User Only", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* TouchKinds.put(db, "pat_back", { label: "Pat back", given: "pats your back", felt: "patted your back" }, NOW)
      const marked = yield* TouchKinds.put(db, "secret_handshake", { label: "Secret handshake", userOnly: true }, NOW)
      expect(typeof marked === "string" ? marked : marked.userOnly).toBe(true)
      yield* TouchKinds.put(db, "kiss_lips", { userOnly: true }, NOW)
      const offered = (yield* TouchKinds.offered(db)).map((kind) => kind.id)
      expect(offered).toContain("pat_back")
      expect(offered).toContain("wave")
      expect(offered).not.toContain("secret_handshake")
      expect(offered).not.toContain("kiss_lips")
      expect((yield* TouchKinds.list(db)).map((kind) => kind.id)).toEqual(expect.arrayContaining(["secret_handshake", "kiss_lips"]))
      const unmarked = yield* TouchKinds.put(db, "secret_handshake", { label: "Secret handshake", userOnly: false }, NOW)
      expect(unmarked).not.toHaveProperty("userOnly")
      expect((yield* TouchKinds.offered(db)).map((kind) => kind.id)).toContain("secret_handshake")
      yield* TouchKinds.remove(db, "pat_back")
      yield* TouchKinds.remove(db, "secret_handshake")
      yield* TouchKinds.remove(db, "kiss_lips")
    }),
  )
})
