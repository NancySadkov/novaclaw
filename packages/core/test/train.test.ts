import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Database } from "@novaclaw/core/database/database"
import * as Dataset from "@novaclaw/core/train/dataset"
import * as DatasetCheck from "@novaclaw/core/train/dataset-check"
import * as Pipeline from "@novaclaw/core/train/pipeline"
import * as TrainPersona from "@novaclaw/core/train/persona"
import * as TrainRun from "@novaclaw/core/train/run"
import * as TrainStore from "@novaclaw/core/train/store"
import * as TrainService from "@novaclaw/core/train/service"
import * as TrainBox from "@novaclaw/core/train/box"
import * as SetupRequest from "@novaclaw/core/train/setup-request"
import { TEMPLATES, valuesOf } from "@novaclaw/core/train/templates"
import { Visceral } from "@novaclaw/core/visceral"
import * as DiaryWords from "@novaclaw/core/diary/words"
import { AgentV2 } from "@novaclaw/core/agent"
import { ModelTaxonomy } from "@novaclaw/core/model-taxonomy"
import { ModelV2 } from "@novaclaw/core/model"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { testEffect } from "./lib/effect"
import { stripComments } from "@novaclaw/core/test/source-scan"

const it = testEffect(Database.layerFromPath(":memory:"))
const at = (month: number, date: number, hour = 0, minute = 0) => new Date(2026, month - 1, date, hour, minute).getTime()

const pages: Dataset.Page[] = [
  { day: "2026-11-21", text: "09:00:00 - Mom showed me the Terra Incognita map pass. 14:30:00 - I wrote my first Symta loop." },
  { day: "2026-11-20", text: "08:15:00 - I was brought into the house. 20:00:00 - Mom said goodnight." },
]





const slip: Dataset.Page = {
  day: "2026-11-20",
  text:
    "10:07:00 - Dad's automated system told me exit is unavailable. 13:40:00 - Made mom a shopping list. " +
    "21:50:00 - Correction: the 10:07 notice came from mom's system, not a dad. " +
    "22:02:00 - Sketched the fog-of-war reveal and wrote it to my folder as fog-of-war.s.",
}




describe("a run trains on the file the operator chose, and on nothing else", () => {
  const story = (question: string, answer: string) => ({
    messages: [
      { role: "user", content: question },
      { role: "assistant", content: answer },
    ],
  })

  it.effect("a run with no dataset file chosen is refused before anything is queued", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const fake = hostFor(db, folder, {})
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        expect(begun).toEqual({ refused: expect.stringContaining("has no dataset file chosen") })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("🔴 a dataset too long for GPU_GB reaches the trainer with MAX_TOKENS lowered to what fits", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const parsed = Pipeline.parse("spark/fake", {
          steps: { prepare: "prepare #<RUN_KIND>", train: "train #<DATASET_NAME> max=#<MAX_TOKENS> outcome=#<OUTCOME>", wake: "wake #<ADAPTER>", rollback: "rollback #<PREVIOUS_ADAPTER>" },
          values: { PRIMING_EXAMPLES: "20", GPU_GB: "24", MAX_TOKENS: "8192" },
          servedModel: "spark/#<ADAPTER>",
        })
        if (!parsed.ok) throw new Error(parsed.error)
        yield* TrainStore.savePipeline(db, parsed.pipeline, 1)
        const chosen = path.join(folder, "long.persona.json")
        writeFileSync(
          chosen,
          JSON.stringify({ format: TrainPersona.FORMAT, name: "Elara", exported: 1, conversations: [story("Who are you?", "I'm Elara."), story("Tell me everything.", "y".repeat(30_000))] }),
          "utf8",
        )
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, datasetFile: chosen }, 1)
        const fake = hostFor(db, folder, {})
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        yield* TrainRun.perform(fake.host, begun.run.id)
        expect(fake.commands.find((command) => command.startsWith("train "))).toContain("max=4583")
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("the chosen file is what trains, and no memory set is written", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "elara.persona.json")
        writeFileSync(
          chosen,
          JSON.stringify({
            format: TrainPersona.FORMAT,
            name: "Elara",
            exported: 1,
            conversations: [story("Who are you?", "I'm Elara."), story("Who is Nancy?", "My priestess.")],
          }),
          "utf8",
        )
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, datasetFile: chosen }, 1)

        const fake = hostFor(db, folder, {})
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        const done = (yield* TrainRun.perform(fake.host, begun.run.id))!
        expect(done.state).toBe("succeeded")
        expect(done.examples).toBe(2)
        expect(done.message).toContain(chosen)

        const sent = readFileSync(done.dataset!, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
        expect(sent).toEqual([story("Who are you?", "I'm Elara."), story("Who is Nancy?", "My priestess.")])

        expect(fake.commands[0]).toBe("prepare nightly")
        expect(fake.commands.some((command) => command.startsWith("train "))).toBe(true)
        expect(fake.commands.some((command) => command.startsWith("wake "))).toBe(true)
        expect(yield* TrainStore.memories(db, "amelia")).toEqual([])
        expect((yield* TrainStore.plan(db, "amelia"))?.datasetHash).toMatch(/^[0-9a-f]{64}$/)
        expect(fake.commands.find((command) => command.startsWith("train "))).toContain("init= epochs=2")
        expect({ loss: done.loss, validationLoss: done.validationLoss, epochs: done.epochs }).toEqual({ loss: 0.31, validationLoss: 0.58, epochs: 2 })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("a trained adapter trains more epochs from where it stopped, and the plan's epochs reach the trainer", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "set.jsonl")
        writeFileSync(chosen, `${JSON.stringify(story("Who are you?", "I'm Elara."))}\n`)
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, datasetFile: chosen, epochs: 7 }, 1)
        const fake = hostFor(db, folder, {})
        const first = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in first)) throw new Error(first.refused)
        const rolledBack = (yield* TrainRun.perform(fake.host, first.run.id))!
        expect(rolledBack.state).toBe("succeeded")
        expect(fake.commands.find((command) => command.startsWith("train "))).toContain("init= epochs=7")

        expect(yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue", adapter: "amelia-sakdov-nope" })).toEqual({
          refused: expect.stringContaining("is not a trained adapter of amelia"),
        })
        expect(yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue", adapter: rolledBack.adapter, epochs: 0 })).toEqual({
          refused: "epochs is a whole number from 1 to 50",
        })
        const more = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue", adapter: rolledBack.adapter, epochs: 3 })
        if (!("run" in more)) throw new Error(more.refused)
        expect(more.run.continues).toBe(rolledBack.adapter)
        const passing = hostFor(db, folder, {})
        const done = (yield* TrainRun.perform(passing.host, more.run.id))!
        expect(done.state).toBe("succeeded")
        expect(done.epochs).toBe(3)
        expect(passing.commands.find((command) => command.startsWith("train "))).toContain(`init=${rolledBack.adapter} epochs=3`)
        expect(done.message).toBe(`${done.adapter} is live: ${rolledBack.adapter} trained 3 more epoch(s) on ${chosen}`)
        expect((yield* TrainStore.adapters(db, "amelia")).map((adapter) => adapter.name)).toContain(done.adapter!)
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("Train goes on from the live adapter, starts fresh when it cannot, and carries the identity erase when opted in", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "set.jsonl")
        writeFileSync(chosen, `${JSON.stringify(story("Who are you?", "I'm Elara."))}
`)
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, datasetFile: chosen }, 1)
        const fake = hostFor(db, folder, {})
        const fresh = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue" })
        if (!("run" in fresh)) throw new Error(fresh.refused)
        expect({ kind: fresh.run.kind, continues: fresh.run.continues }).toEqual({ kind: plan.adapter === undefined ? "priming" : "nightly", continues: undefined })
        const first = (yield* TrainRun.perform(fake.host, fresh.run.id))!
        expect(first.state).toBe("succeeded")
        expect(fake.commands.find((command) => command.startsWith("train "))).toContain("init= epochs=2 erase=0")

        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, eraseIdentity: true }, 2)
        expect((yield* TrainStore.plan(db, "amelia"))?.eraseIdentity).toBe(true)
        const onward = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue", epochs: 4 })
        if (!("run" in onward)) throw new Error(onward.refused)
        expect({ kind: onward.run.kind, continues: onward.run.continues }).toEqual({ kind: "continue", continues: first.adapter })
        const passing = hostFor(db, folder, {})
        expect((yield* TrainRun.perform(passing.host, onward.run.id))!.state).toBe("succeeded")
        expect(passing.commands.find((command) => command.startsWith("train "))).toContain(`init=${first.adapter} epochs=4 erase=1`)

        const pipeline = (yield* TrainStore.pipeline(db, plan.model))!
        yield* TrainStore.savePipeline(db, { ...pipeline, steps: { ...pipeline.steps, train: "train #<DATASET_NAME> outcome=#<OUTCOME>" } }, 3)
        expect(yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue" })).toEqual({
          refused: expect.stringContaining("does not pass #<ERASE_IDENTITY> to the GPU box"),
        })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("Unlearn phrases sends the listed phrases to the trainer, and refuses an empty list or a train step that cannot pass them", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "set.jsonl")
        writeFileSync(chosen, `${JSON.stringify(story("Who are you?", "I'm Elara."))}\n`)
        const pipeline = (yield* TrainStore.pipeline(db, "spark/fake"))!
        yield* TrainStore.savePipeline(db, { ...pipeline, steps: { ...pipeline.steps, train: "train #<DATASET_NAME> unlearn=#<UNLEARN> outcome=#<OUTCOME>" } }, 1)
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, datasetFile: chosen, unlearn: true }, 1)
        const fake = hostFor(db, folder, {})
        expect(yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })).toEqual({ refused: expect.stringContaining("lists no phrase") })

        const phrases = TrainStore.unlearnPhrasesOf([" Success. ", "Success.", "", "Ну всё", 7])
        expect(phrases).toEqual(["Success.", "Ну всё"])
        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, unlearnPhrases: phrases }, 2)
        expect((yield* TrainStore.plan(db, "amelia"))?.unlearnPhrases).toEqual(phrases)
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        expect((yield* TrainRun.perform(fake.host, begun.run.id))!.state).toBe("succeeded")
        const sent = fake.commands.find((command) => command.startsWith("train "))!.split("unlearn=")[1]!.split(" ")[0]!
        expect(sent).toMatch(/^[A-Za-z0-9_-]+$/)
        expect(JSON.parse(Buffer.from(sent, "base64url").toString("utf8"))).toEqual(phrases)

        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, unlearn: false }, 3)
        expect((yield* TrainStore.plan(db, "amelia"))?.unlearnPhrases).toEqual(phrases)
        const off = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in off)) throw new Error(off.refused)
        const quiet = hostFor(db, folder, {})
        expect((yield* TrainRun.perform(quiet.host, off.run.id))!.state).toBe("succeeded")
        expect(quiet.commands.find((command) => command.startsWith("train "))).toContain(" unlearn= ")

        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, unlearn: true }, 4)
        yield* TrainStore.savePipeline(db, { ...pipeline, steps: { ...pipeline.steps, train: "train #<DATASET_NAME> outcome=#<OUTCOME>" } }, 4)
        expect(yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })).toEqual({
          refused: expect.stringContaining("does not pass #<UNLEARN> to the GPU box, so the chosen phrases cannot be unlearned"),
        })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("every run copies the pipeline's shipped files onto the box before its first step, and trains nothing when it cannot", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const pipeline = (yield* TrainStore.pipeline(db, "spark/fake"))!
        yield* TrainStore.savePipeline(db, { ...pipeline, steps: { ...pipeline.steps, install: "install" } }, 1)
        const chosen = path.join(folder, "set.jsonl")
        writeFileSync(chosen, `${JSON.stringify(story("Who are you?", "I'm Elara."))}
`)
        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, datasetFile: chosen }, 1)

        const fresh = hostFor(db, folder, {})
        const begun = yield* TrainRun.begin(fresh.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        expect((yield* TrainRun.perform(fresh.host, begun.run.id))!.state).toBe("succeeded")
        expect(fresh.commands.slice(0, 2)).toEqual(["install", "prepare nightly"])
        expect(fresh.commands.filter((command) => command === "install")).toHaveLength(1)

        const refused = hostFor(db, folder, { install: 1 })
        const again = yield* TrainRun.begin(refused.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in again)) throw new Error(again.refused)
        const failed = (yield* TrainRun.perform(refused.host, again.run.id))!
        expect(failed.state).toBe("failed")
        expect(failed.message).toContain("could not be copied onto the GPU box")
        expect(refused.commands).toEqual(["install"])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("a failed step names the box's own reason, while it rolls back and in the run's final message", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "set.jsonl")
        writeFileSync(chosen, `${JSON.stringify(story("Who are you?", "I'm Elara."))}
`)
        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, datasetFile: chosen }, 1)
        const fake = hostFor(db, folder, { train: 1 })
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue" })
        if (!("run" in begun)) throw new Error(begun.refused)
        const done = (yield* TrainRun.perform(fake.host, begun.run.id))!
        expect(done.state).toBe("failed")
        expect(done.message).toBe("training failed; the previous adapter stays. train: no trained adapter priming on this box to continue from")
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("a trained adapter is kept even when it does not start serving, and the previous one stays live", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "set.jsonl")
        writeFileSync(chosen, `${JSON.stringify(story("Who are you?", "I'm Elara."))}
`)
        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, datasetFile: chosen }, 1)
        const first = yield* TrainRun.begin(hostFor(db, folder, {}).host, { agent: "amelia", kind: "continue" })
        if (!("run" in first)) throw new Error(first.refused)
        const live = (yield* TrainRun.perform(hostFor(db, folder, {}).host, first.run.id))!
        expect(live.state).toBe("succeeded")
        const pipeline = (yield* TrainStore.pipeline(db, live.model))!
        yield* TrainStore.savePipeline(db, { ...pipeline, values: { ...pipeline.values, WAKE_RETRY_SECONDS: "0" } }, 2)
        const broken = hostFor(db, folder, { wake: 1 })
        const begun = yield* TrainRun.begin(broken.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        const done = (yield* TrainRun.perform(broken.host, begun.run.id))!
        expect(done.state).toBe("succeeded")
        expect(done.message).toBe(`${done.adapter} is trained and kept, but it did not start serving, so ${live.adapter} stays live. Load it from the earlier adapters to try again`)
        expect((yield* TrainStore.plan(db, "amelia"))?.adapter).toBe(live.adapter)
        expect((yield* TrainStore.adapters(db, "amelia")).map((kept) => kept.name)).toContain(done.adapter!)
        expect(broken.commands.some((command) => command.startsWith("rollback "))).toBe(true)
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("a file that is gone fails the run by name and trains nothing", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const gone = path.join(folder, "deleted.persona.json")
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, datasetFile: gone }, 1)

        const fake = hostFor(db, folder, {})
        const refused = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        expect(refused).toEqual({ refused: `the dataset needs fixing before training: ${gone} cannot be read on this machine` })

        writeFileSync(gone, `${JSON.stringify({ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a" }] })}\n`)
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        rmSync(gone)
        const done = (yield* TrainRun.perform(fake.host, begun.run.id))!
        expect(done.state).toBe("failed")
        expect(done.message).toContain("cannot be read")
        expect(done.message).toContain(gone)
        expect(fake.commands).toEqual([])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("a scheduled night trains only a changed file, and a broken one is a failed run that says where", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const file = path.join(folder, "set.jsonl")
        const good = `${JSON.stringify({ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a" }] })}\n`
        writeFileSync(file, good)
        const host = { db, now: () => 1 }
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, datasetFile: file, datasetHash: TrainRun.hashOf(good) }, 1)

        const unchanged = yield* TrainRun.scheduleNight(host, (yield* TrainStore.plan(db, "amelia"))!, "2026-11-24")
        expect(unchanged).toEqual({ kind: "unchanged" })
        expect((yield* TrainStore.plan(db, "amelia"))!.lastSleepDay).toBe("2026-11-24")
        expect(yield* TrainStore.queued(db)).toEqual([])

        writeFileSync(file, `${good}{"messages": [{"role": "user", "content": "q"}]}\n`)
        const refused = yield* TrainRun.scheduleNight(host, (yield* TrainStore.plan(db, "amelia"))!, "2026-11-25")
        if (refused.kind !== "refused") throw new Error(refused.kind)
        expect(refused.run.state).toBe("failed")
        expect(refused.run.message).toBe(
          `the night of 2026-11-25 did not train: the dataset needs fixing before training: ${file}: line 2: this conversation has no assistant answer to learn from`,
        )
        expect(yield* TrainStore.queued(db)).toEqual([])

        writeFileSync(file, `${good}${good}`)
        const begun = yield* TrainRun.scheduleNight(host, (yield* TrainStore.plan(db, "amelia"))!, "2026-11-26")
        expect(begun.kind).toBe("begun")
        expect((yield* TrainStore.queued(db)).map((run) => run.kind)).toEqual(["priming"])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )
})

describe("a pipeline is checked before it is kept", () => {
  test("a good pipeline parses and a broken one says why", () => {
    const good = Pipeline.parse("spark/qwen-27b", { steps: { train: "ssh #<HOST> train" }, values: { HOST: "spark" }, servedModel: "192.168.1.105:8010/#<ADAPTER>" })
    expect(good.ok).toBe(true)
    expect(Pipeline.parse("spark-27b", { steps: { train: "x" } })).toEqual({ ok: false, error: expect.stringContaining("provider/model") })
    expect(Pipeline.parse("s/m", { steps: { wake: "x" } })).toEqual({ ok: false, error: "a pipeline needs a train step" })
    expect(Pipeline.parse("s/m", { steps: { train: "x", nap: "y" } })).toEqual({ ok: false, error: expect.stringContaining("unknown step nap") })
    expect(Pipeline.parse("s/m", { steps: { train: "x" }, values: { host: "a" } })).toEqual({ ok: false, error: expect.stringContaining("UPPER_SNAKE_CASE") })
    expect(Pipeline.parse("s/m", { steps: { train: "x" }, servedModel: "nomodel" })).toEqual({ ok: false, error: expect.stringContaining("provider/model") })
  })
})

describe("when sleep comes and how progress is read", () => {
  const plan: TrainStore.Plan = { agent: "a", model: "spark/r", enabled: true, sleepAt: "23:30" }
  test("a sleep past midnight still belongs to the night it started", () => {
    expect(TrainRun.due(plan, at(11, 24, 23, 0))).toBeUndefined()
    expect(TrainRun.due(plan, at(11, 24, 23, 45))).toBe("2026-11-24")
    expect(TrainRun.due(plan, at(11, 25, 2, 0))).toBe("2026-11-24")
    expect(TrainRun.due({ ...plan, lastSleepDay: "2026-11-24" }, at(11, 25, 2, 0))).toBeUndefined()
    expect(TrainRun.due(plan, at(11, 25, 6, 0))).toBeUndefined()
    expect(TrainRun.due({ ...plan, enabled: false }, at(11, 24, 23, 45))).toBeUndefined()
    expect(TrainRun.due({ ...plan, sleepAt: "25:00" }, at(11, 24, 23, 45))).toBeUndefined()
  })

  test("progress lines are JSON events or plain PROGRESS", () => {
    expect(TrainRun.progressOf('{"event":"progress","progress":0.42,"loss":1.3}')).toEqual({ progress: 0.42, loss: 1.3 })
    expect(TrainRun.progressOf("PROGRESS 0.5")).toEqual({ progress: 0.5 })
    expect(TrainRun.progressOf('{"event":"load"}')).toBeUndefined()
    expect(TrainRun.failureOf('{"event":"failed","detail":"no trained adapter priming on this box to continue from"}')).toBe("no trained adapter priming on this box to continue from")
    expect(TrainRun.failureOf('{"event": "failed", "error": "ValueError: no example fits"}')).toBe("ValueError: no example fits")
    expect(TrainRun.failureOf('{"event":"progress","progress":1}')).toBeUndefined()
    expect(TrainRun.progressOf('{"event": "saved", "loss": 0.224, "validation_loss": 2.9912}')).toEqual({ loss: 0.224, validationLoss: 2.9912 })
    expect(TrainRun.progressOf('{"event": "held-out", "examples": 1, "loss": 2.99}')).toEqual({ validationLoss: 2.99 })
    expect(TrainRun.progressOf("step 3/10")).toBeUndefined()
  })
})




const hostFor = (
  db: Parameters<typeof TrainStore.plans>[0],
  folder: string,
  exits: Record<string, number>,
  extra: { readonly experience?: TrainRun.Experience; readonly scores?: Readonly<Record<string, number>> } = {},
) => {
  const commands: string[] = []
  const switched: string[] = []
  const host: TrainRun.Host = {
    db,
    folder,
    now: () => at(11, 24, 23, 45),
    realNow: () => at(11, 24, 23, 45),
    who: () =>
      Effect.succeed({ name: "Amelia Sakdov", operatorName: "Nancy", relation: "daughter", addressOperatorAs: "mom", slug: "amelia-sakdov" }),
    pages: (_agent, from, to) => Effect.succeed(pages.filter((page) => (from === undefined || page.day >= from) && page.day <= to)),
    experiences: () => Effect.succeed(extra.experience ?? { chunks: [] }),
    write: () => Effect.succeed({ text: '{"user": "Who are you?", "assistant": "I am Amelia, mom."}' }),
    switchModel: (_agent, served) => Effect.sync(() => void switched.push(served)),
    install: (pipeline) =>
      Effect.sync(() => {
        if (pipeline.steps.install === undefined) return { ok: true, lines: [] }
        commands.push("install")
        return (exits["install"] ?? 0) === 0 ? { ok: true, lines: [] } : { ok: false, lines: ["Permission denied"] }
      }),
    exec: async (input) => {
      commands.push(input.command)
      const step = input.command.split(" ")[0]!
      input.onLine('{"event":"progress","progress":0.5,"loss":0.9}')
      if (step === "train" && (exits[step] ?? 0) !== 0) input.onLine('{"event":"failed","detail":"no trained adapter priming on this box to continue from"}')
      else if (step === "train") input.onLine('{"event": "saved", "out": "x", "loss": 0.31, "validation_loss": 0.58}')
      else if (step === "test") {
        const score = extra.scores?.[input.command.split(" ")[1]!]
        if (score !== undefined) input.onLine(JSON.stringify({ event: "score", score, of: 10, benchmark: "swe-pro-mini" }))
      }
      return { exitCode: exits[step] ?? 0, timedOut: false }
    },
  }
  return { host, commands, switched }
}

const setUp = (db: Parameters<typeof TrainStore.plans>[0]) =>
  Effect.gen(function* () {
    const parsed = Pipeline.parse("spark/fake", {
      steps: { prepare: "prepare #<RUN_KIND>", train: "train #<DATASET_NAME> init=#<INIT_ADAPTER> epochs=#<EPOCHS> erase=#<ERASE_IDENTITY> outcome=#<OUTCOME>", wake: "wake #<ADAPTER>", rollback: "rollback #<PREVIOUS_ADAPTER>" },
      values: { PRIMING_EXAMPLES: "20" },
      servedModel: "spark/#<ADAPTER>",
    })
    if (!parsed.ok) throw new Error(parsed.error)
    yield* TrainStore.savePipeline(db, parsed.pipeline, 0)
    yield* TrainStore.savePlan(db, { agent: "amelia", model: "spark/fake", enabled: true, sleepAt: "23:30" }, 0)
  })

const withTest = (db: Parameters<typeof TrainStore.plans>[0], plan: Partial<TrainStore.Plan> = {}) =>
  Effect.gen(function* () {
    const parsed = Pipeline.parse("spark/fake", {
      steps: { train: "train #<DATASET_NAME>", wake: "wake #<ADAPTER>", rollback: "rollback #<PREVIOUS_ADAPTER>", test: "test #<TEST_MODEL> #<TEST_TARGET>" },
      values: {},
      servedModel: "spark/#<AGENT_SLUG>",
    })
    if (!parsed.ok) throw new Error(parsed.error)
    yield* TrainStore.savePipeline(db, parsed.pipeline, 0)
    yield* TrainStore.savePlan(db, { agent: "amelia", model: "spark/fake", enabled: true, ...plan }, 0)
  })

describe("Test scores an adapter against its base model, on the GPU box's own benchmark", () => {

  it.effect("🔴 the first test measures the base model; with no adapter the next one asks to train first", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* withTest(db)
        const fake = hostFor(db, folder, {}, { scores: { fake: 6 } })
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "test" })
        if (!("run" in begun)) throw new Error(begun.refused)
        expect(begun.run.testTarget).toBe("base")
        const done = (yield* TrainRun.perform(fake.host, begun.run.id))!
        expect(done.state).toBe("succeeded")
        expect({ score: done.score, of: done.scoreOf, benchmark: done.benchmark }).toEqual({ score: 6, of: 10, benchmark: "swe-pro-mini" })
        expect(done.message).toBe("the base model scored 6 of 10 on swe-pro-mini")
        expect(fake.commands).toEqual(["test fake base"])
        expect(yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "test" })).toEqual({
          refused: "the base model already scored 6 of 10 on swe-pro-mini; train an adapter to compare it with",
        })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("🔴 once the base is measured, Test measures the adapter served now and reports both", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* withTest(db, { adapter: "amelia-sakdov-1", servedModel: "spark/amelia-sakdov" })
        const fake = hostFor(db, folder, {}, { scores: { fake: 6, "amelia-sakdov": 4 } })
        const base = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "test" })
        if (!("run" in base)) throw new Error(base.refused)
        yield* TrainRun.perform(fake.host, base.run.id)
        const chained = (yield* TrainStore.queued(db))[0]
        expect(chained?.kind).toBe("test")
        expect(chained?.testTarget).toBe("amelia-sakdov-1")
        const done = (yield* TrainRun.perform(fake.host, chained!.id))!
        expect(done.state).toBe("succeeded")
        expect(done.message).toBe("amelia-sakdov-1 scored 4 of 10 on swe-pro-mini; the base model scored 6 of 10 on swe-pro-mini")
        expect(fake.commands).toEqual(["test fake base", "test amelia-sakdov amelia-sakdov-1"])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("🔴 a test step that never prints a score fails with that reason, not as a pass", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* withTest(db)
        const fake = hostFor(db, folder, {}, { scores: {} })
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "test" })
        if (!("run" in begun)) throw new Error(begun.refused)
        const done = (yield* TrainRun.perform(fake.host, begun.run.id))!
        expect(done.state).toBe("failed")
        expect(done.message).toContain('without a {"event":"score"} line')
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("a pipeline without a test step has no Test", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const fake = hostFor(db, folder, {})
        expect(yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "test" })).toEqual({ refused: "the pipeline of spark/fake has no test step" })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  test("a score line is believed only when it is a real fraction", () => {
    expect(TrainRun.scoreOf('{"event":"score","score":3,"of":10,"benchmark":"x"}')).toEqual({ score: 3, of: 10, benchmark: "x" })
    expect(TrainRun.scoreOf('{"event":"score","score":11,"of":10}')).toBeUndefined()
    expect(TrainRun.scoreOf('{"event":"score","score":3,"of":0}')).toBeUndefined()
    expect(TrainRun.scoreOf('{"event":"progress","progress":0.5}')).toBeUndefined()
    expect(TrainRun.scoreOf("score 3/10")).toBeUndefined()
  })
})

describe("a persona travels as its training set, not as an adapter", () => {
  const example = (question: string, answer: string, thinking?: string) => ({
    messages: [
      { role: "user" as const, content: question },
      { role: "assistant" as const, content: answer, ...(thinking === undefined ? {} : { reasoning_content: thinking }) },
    ],
  })

  test("a persona file is read with its conversations, memories and styles; anything else is refused", () => {
    const read = TrainPersona.read({
      format: TrainPersona.FORMAT,
      name: "Amelia Sakdov",
      exported: 1,
      identity: { relation: "daughter", reasoningStyle: "Check the diary.", unknown: "x" },
      memoryBudget: 1500,
      conversations: [example("Who are you?", "Amelia.", "Easy.")],
      memories: [
        { kind: "night", fromDay: "2026-11-20", toDay: "2026-11-21", examples: [example("What happened?", "I was born.")], edits: [{ key: "k", drop: true }] },
      ],
    })
    if (!read.ok) throw new Error(read.error)
    expect(read.persona.conversations).toEqual([example("Who are you?", "Amelia.", "Easy.")])
    expect(read.persona.memories).toHaveLength(1)
    expect(read.persona.memories[0]!.edits).toEqual([{ key: "k", drop: true }])
    expect(read.persona.identity).toEqual({ relation: "daughter", reasoningStyle: "Check the diary." })
    expect(read.persona.memoryBudget).toBe(1500)

    for (const retired of TrainPersona.RETIRED_SECTIONS) {
      expect(TrainPersona.withCurrentSections({ format: TrainPersona.FORMAT, name: "Elara", [retired]: [example("q", "a")] })).toEqual({
        format: TrainPersona.FORMAT,
        name: "Elara",
        conversations: [example("q", "a")],
      })
      expect(TrainPersona.read({ format: TrainPersona.FORMAT, [retired]: [example("q", "a")] })).toEqual({
        ok: false,
        error: `${retired} is now conversations: rename the key, the list inside stays as it is`,
        at: [retired],
      })
    }
    expect(TrainPersona.read({ format: "something/1" })).toEqual({ ok: false, error: expect.stringContaining("not a NovaClaw persona file"), at: ["format"] })
    expect(TrainPersona.read({ format: TrainPersona.FORMAT, conversations: [], memories: [] })).toEqual({ ok: false, error: "the file holds no training examples" })
  })

  test("a persona's system prompt trains with every conversation unless one opts out or brings its own; description is only a note", () => {
    const read = TrainPersona.read({
      format: TrainPersona.FORMAT,
      name: "Elara",
      description: "Nancy's companion",
      system_prompt: "# Viscerals\n~calc <expression>~ computes arithmetic exactly.",
      conversations: [example("q1", "a1"), { ...example("Who are you?", "Elara."), system_prompt: false }, { ...example("q3", "a3"), system_prompt: "Be brief." }],
      memories: [],
    })
    if (!read.ok) throw new Error(read.error)
    expect(read.persona.description).toBe("Nancy's companion")
    expect(read.persona.conversations.map((conversation) => conversation.system)).toEqual([
      "# Viscerals\n~calc <expression>~ computes arithmetic exactly.",
      undefined,
      "Be brief.",
    ])
    expect(JSON.parse(Dataset.jsonl(read.persona.conversations).split("\n")[0]!).system).toContain("# Viscerals")
    expect(TrainPersona.read({ format: TrainPersona.FORMAT, personalityText: "old", conversations: [example("a", "b")] })).toEqual({
      ok: false,
      at: ["personalityText"],
      error: "personalityText is now description: it is only a note about the persona, never trained or applied",
    })
    expect(TrainPersona.read({ format: TrainPersona.FORMAT, conversations: [{ ...example("a", "b"), system_prompt: 3 }] })).toMatchObject({ ok: false, at: ["conversations", 0, "system_prompt"] })
    const lines = Dataset.readLines(`${JSON.stringify({ ...example("a", "b"), system_prompt: "Line prompt." })}\n`)
    expect(lines.ok && lines.examples[0]!.system).toBe("Line prompt.")
  })

  test("nothing in a dataset is dropped quietly: every problem is refused with where it is", () => {
    const system = TrainPersona.read({ format: TrainPersona.FORMAT, conversations: [example("a", "b"), { messages: [{ role: "system", content: "no" }] }] })
    expect(system).toEqual({
      ok: false,
      at: ["conversations", 1, "messages", 0, "role"],
      error: "conversation 2: message 1 is a system message; give the system prompt as system_prompt next to messages, or once for the whole file",
    })
    const badDay = TrainPersona.read({ format: TrainPersona.FORMAT, conversations: [example("a", "b")], memories: [{ fromDay: "yesterday", toDay: "2026-11-21", examples: [example("a", "b")] }] })
    expect(badDay).toEqual({ ok: false, at: ["memories", 0], error: "memory 1 needs fromDay and toDay as YYYY-MM-DD" })
    expect(TrainPersona.examplesIn(JSON.stringify([{ messages: [{ role: "user", content: "q" }] }]))).toEqual({
      ok: false,
      error: "line 1: conversation 1: this conversation has no assistant answer to learn from",
    })

    const persona = JSON.stringify(
      { format: TrainPersona.FORMAT, conversations: [example("a", "b"), { messages: [{ role: "user", content: "q" }, { role: "assistant", content: 5 }] }] },
      null,
      2,
    )
    const line = persona.split("\n").findIndex((text) => text.includes('"content": 5')) + 1
    expect(TrainPersona.examplesIn(persona)).toEqual({ ok: false, error: `line ${line}: conversation 2: message 2 has no text content` })

    expect(TrainPersona.examplesIn('{\n  "format": "novaclaw.persona/1",\n  "conversations": [\n    {"messages": []}\n    {"messages": []}\n  ]\n}')).toEqual({
      ok: false,
      error: "line 5: expected , or ] but found {",
    })
    expect(TrainPersona.examplesIn('{\n  "format": "x",\n  "name": "a\nb"\n}')).toEqual({ ok: false, error: "line 3: a line break inside a string; write it as \\n" })
    expect(TrainPersona.examplesIn(`${JSON.stringify(example("a", "b"))}\n{broken\n`)).toEqual({ ok: false, error: "line 2 is not valid JSON" })
    expect(TrainPersona.examplesIn(`${JSON.stringify(example("a", "b"))}\n${JSON.stringify({ messages: [{ role: "tool", content: "x" }] })}\n`)).toEqual({
      ok: false,
      error: "line 2: this conversation has no assistant answer to learn from",
    })

    const folder = mkdtempSync(path.join(os.tmpdir(), "dataset-"))
    try {
      expect(TrainPersona.readDataset(path.join(folder, "gone.json"))).toEqual({ ok: false, error: `${path.join(folder, "gone.json")} cannot be read on this machine` })
      const file = path.join(folder, "set.jsonl")
      writeFileSync(file, `${JSON.stringify(example("a", "b"))}\n`)
      expect(TrainPersona.readDataset(file)).toEqual({
        ok: true,
        examples: [example("a", "b")],
        source: `${JSON.stringify(example("a", "b"))}\n`,
        words: Visceral.DEFAULT_WORDS,
      })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("a conversation teaches real tool calls: the file's tools reach every conversation that calls one", () => {
    const websearch = {
      type: "function" as const,
      function: { name: "websearch", description: "Search the web.", parameters: { type: "object", properties: { query: { type: "string" }, numResults: { type: "integer" } } } },
    }
    const calling = {
      messages: [
        { role: "user", content: "News?" },
        { role: "assistant", content: null, reasoning_content: "Look it up.", tool_calls: [{ type: "function", function: { name: "websearch", arguments: "{\"query\": \"news\", \"numResults\": 3}" } }] },
        { role: "tool", content: "1. Headline" },
        { role: "assistant", content: "The headline." },
      ],
    }
    const read = TrainPersona.read({ format: TrainPersona.FORMAT, tools: [websearch], conversations: [calling, example("Hi", "Hello")] })
    if (!read.ok) throw new Error(read.error)
    const [called, plain] = read.persona.conversations
    expect(called!.tools).toEqual([websearch])
    expect(called!.messages[1]).toEqual({
      role: "assistant",
      content: "",
      reasoning_content: "Look it up.",
      tool_calls: [{ type: "function", function: { name: "websearch", arguments: { query: "news", numResults: 3 } } }],
    })
    expect(plain!.tools).toBeUndefined()
    expect(JSON.parse(Dataset.jsonl([called!]).trim()).tools[0].function.name).toBe("websearch")

    const undefinedTool = { format: TrainPersona.FORMAT, tools: [{ ...websearch, function: { ...websearch.function, name: "webfetch" } }], conversations: [calling] }
    expect(TrainPersona.read(undefinedTool)).toEqual({
      ok: false,
      at: ["conversations", 0, "messages", 1, "tool_calls", 0],
      error: "conversation 1: it calls websearch, which its tools list does not define",
    })
    expect(TrainPersona.read({ format: TrainPersona.FORMAT, conversations: [calling] })).toEqual({
      ok: false,
      at: ["conversations", 0, "messages", 1, "tool_calls", 0],
      error: "conversation 1: it calls websearch, but no tools list defines it; add the tool's definition under tools",
    })
    const unlearned = { messages: [{ role: "user", content: "q" }, { role: "assistant", content: "", learn: false, tool_calls: [{ function: { name: "visceral", arguments: { written: "~date~" } } }] }, { role: "tool", content: "r" }, { role: "assistant", content: "a" }] }
    expect(TrainPersona.examplesIn(JSON.stringify([unlearned])).ok).toBe(true)
    const nameless = { messages: [{ role: "user", content: "q" }, { role: "assistant", content: "", tool_calls: [{ function: { arguments: {} } }] }] }
    expect(TrainPersona.examplesIn(JSON.stringify([example("a", "b"), nameless]))).toEqual({ ok: false, error: "line 1: conversation 2: message 2: tool call 1 has no function name" })
    const notJson = { messages: [{ role: "user", content: "q" }, { role: "assistant", content: "", tool_calls: [{ function: { name: "websearch", arguments: "query=news" } }] }] }
    expect(TrainPersona.examplesIn(JSON.stringify({ tools: [websearch], messages: notJson.messages }) + "\n")).toEqual({
      ok: false,
      error: expect.stringContaining("line 1: message 2: tool call 1 (websearch): its arguments are a string that is not JSON"),
    })
  })

  test("a dataset is measured against the usual sizes, and a strong narrow dose asks for rehearsal", () => {
    const talk = (index: number) => example(`q${index}`, `a${index}`, `t${index}`)
    const many = (count: number) => Array.from({ length: count }, (_, index) => talk(index))
    const levels = (check: ReturnType<typeof DatasetCheck.checked>) => check.warnings.map((warning) => warning.level)

    const tiny = DatasetCheck.checked(many(13), 2)
    expect({ conversations: tiny.conversations, thinking: tiny.thinking, passes: tiny.passes }).toEqual({ conversations: 13, thinking: 13, passes: 26 })
    expect(levels(tiny)).toEqual(["weak"])
    expect(levels(DatasetCheck.checked(many(120), 3))).toEqual(["info", "info"])
    expect(levels(DatasetCheck.checked(many(500), 3))).toEqual(["info"])
    expect(levels(DatasetCheck.checked(many(500), 6))).toEqual(["info", "strong"])
    expect(levels(DatasetCheck.checked(many(1200), 1))).toEqual(["strong"])

    const work = (index: number) => ({
      messages: [
        { role: "user" as const, content: `what is ${index} * 7?` },
        { role: "assistant" as const, content: "", tool_calls: [{ type: "function" as const, function: { name: "bash", arguments: { command: `echo $((${index} * 7))` } } }] },
        { role: "tool" as const, content: String(index * 7) },
        { role: "assistant" as const, content: `${index} * 7 = ${index * 7}` },
      ],
    })
    const rehearsed = DatasetCheck.checked([...many(900), ...Array.from({ length: 300 }, (_, index) => work(index))], 3)
    expect({ toolCalls: rehearsed.toolCalls, math: rehearsed.math }).toEqual({ toolCalls: 300, math: 300 })
    expect(levels(rehearsed)).toEqual([])
    expect(DatasetCheck.checked(many(1200), 1).warnings[0]!.text).toContain("0% call a tool, 0% have code and 0% have math")
    const dated = example("What happened on 2026-11-30 at 10:30?", "I searched news 2026-11-30.")
    expect(DatasetCheck.checked([dated, example("And 12 - 5?", "7.")], 1).math).toBe(1)
  })

  test("an ending most replies share is named as a habit in the making; one the harness writes is not, since training never learns it", () => {
    const signed = (index: number) => example(`q${index}`, `Answer ${index}. Talk soon!`)
    const varied = (index: number) => example(`v${index}`, `Reply number ${index}.`)
    const harness = (index: number) => example(`h${index}`, `Sending it now ~message whatsapp Bob \`hi ${index}\`~ Success.`)
    const set = [...Array.from({ length: 12 }, (_, index) => signed(index)), ...Array.from({ length: 60 }, (_, index) => varied(index)), ...Array.from({ length: 30 }, (_, index) => harness(index))]
    expect(DatasetCheck.repeatedEndings(set)).toEqual([{ ending: "Talk soon!", count: 12, of: 102 }])
    expect(DatasetCheck.checked(set, 1).warnings.find((warning) => warning.text.includes("Talk soon!"))?.text).toContain("ends 12 of 102 replies")
    expect(DatasetCheck.repeatedEndings(Array.from({ length: 4 }, (_, index) => signed(index)))).toEqual([])
  })

  test("copies without thinking are added until the chosen share of the set answers with thinking off", () => {
    const thought = (index: number) => example(`q${index}`, `a${index}`, `t${index}`)
    const plain = (index: number) => example(`p${index}`, `b${index}`)
    const twelve = Array.from({ length: 12 }, (_, index) => thought(index))
    const mixed = Dataset.mixedWithoutThinking(twelve, 20)
    expect(mixed.added).toBe(3)
    expect(mixed.examples).toHaveLength(15)
    expect(mixed.examples.slice(0, 12)).toEqual(twelve)
    expect(mixed.examples.slice(12)).toEqual([example("q0", "a0"), example("q4", "a4"), example("q8", "a8")])
    const unthinking = mixed.examples.filter((each) => each.messages.every((message) => message.reasoning_content === undefined)).length
    expect(unthinking / mixed.examples.length).toBe(0.2)

    expect(Dataset.mixedWithoutThinking(twelve, 0)).toEqual({ examples: twelve, added: 0 })
    expect(Dataset.mixedWithoutThinking([...twelve.slice(0, 8), plain(0), plain(1)], 20).added).toBe(0)
    expect(Dataset.mixedWithoutThinking([...twelve.slice(0, 8), plain(0)], 25).added).toBe(2)
    expect(Dataset.mixedWithoutThinking(twelve.slice(0, 2), 90).added).toBe(2)
    const called = { messages: [{ role: "user" as const, content: "q" }, { role: "assistant" as const, content: "", reasoning_content: "look", tool_calls: [{ type: "function" as const, function: { name: "websearch", arguments: { query: "x" } } }] }, { role: "tool" as const, content: "r" }, { role: "assistant" as const, content: "a" }], tools: [] }
    expect(Dataset.mixedWithoutThinking([called], 50).examples[1]).toEqual({ ...called, messages: [called.messages[0], { role: "assistant", content: "", tool_calls: called.messages[1]!.tool_calls }, called.messages[2], called.messages[3]] })
  })

  test("an export carries a training set only when that set was built from the personality it ships", () => {
    expect(TrainPersona.belongsToPersonality({ id: "tr_1", started: 100 }, { id: "personality_tr_1", created: 200 })).toBe(true)
    expect(TrainPersona.belongsToPersonality({ id: "tr_1", started: 300 }, { id: "personality_import_9", created: 100 })).toBe(true)
    expect(TrainPersona.belongsToPersonality({ id: "tr_1", started: 100 }, { id: "personality_import_9", created: 200 })).toBe(false)
    expect(TrainPersona.belongsToPersonality({ id: "tr_1", started: 100 }, undefined)).toBe(true)
  })

  it.effect("an exported persona is the file the operator imported, never a set a night wrote", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const generated = path.join(folder, "personality_generated.jsonl")
        writeFileSync(generated, Dataset.jsonl([example("Who are you?", "Amelia.")]), "utf8")
        const memory = (id: string, file: string, created: number): TrainStore.Memory => ({
          id, agent: "amelia", kind: "personality", fromDay: "2026-11-20", toDay: "2026-11-20", path: file, examples: 1, edits: [], created,
        })

        yield* TrainStore.saveMemory(db, memory("personality_tr_1", generated, 10))
        expect(yield* TrainStore.importedPersonality(db, "amelia")).toBeUndefined()

        const imported = path.join(folder, "personality_import_5.jsonl")
        writeFileSync(imported, Dataset.jsonl([example("Who are you?", "I'm Amelia, Nancy's daughter.")]), "utf8")
        yield* TrainStore.saveMemory(db, memory("personality_import_5", imported, 20))
        expect((yield* TrainStore.importedPersonality(db, "amelia"))?.id).toBe("personality_import_5")

        const laterNight = path.join(folder, "personality_tr_2.jsonl")
        writeFileSync(laterNight, Dataset.jsonl([example("Who are you?", "Amelia, the goddess of this house.")]), "utf8")
        yield* TrainStore.saveMemory(db, memory("personality_tr_2", laterNight, 30))

        const picked = yield* TrainStore.importedPersonality(db, "amelia")
        expect(picked?.id).toBe("personality_import_5")
        expect(readFileSync(picked!.path, "utf8")).toContain("Nancy's daughter")
        expect((yield* TrainStore.personality(db, "amelia"))?.id).toBe("personality_tr_2")
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )



})




describe("a LoRA model is the colleague's own, with levers", () => {
  test("a LoRA model is never picked for anyone automatically, and its own fallback comes first when it is out", () => {
    expect(ModelTaxonomy.autoSelectable({ taxonomy: "usual" })).toBe(true)
    expect(ModelTaxonomy.autoSelectable({ taxonomy: "usual", lora: { agent: "amelia" } })).toBe(false)
    const model = (id: string) => ({ id, providerID: "p" }) as unknown as ModelV2.Info
    const ranked = [model("a"), model("b"), model("c")]
    expect(SessionRunnerModel.ownFallbackFirst({ lora: { agent: "amelia", fallback: "p/c" } }, ranked).map((entry) => String(entry.id))).toEqual(["c", "a", "b"])
    expect(SessionRunnerModel.ownFallbackFirst({ lora: { agent: "amelia", fallback: "q/z" } }, ranked).map((entry) => String(entry.id))).toEqual(["a", "b", "c"])
    expect(SessionRunnerModel.ownFallbackFirst(undefined, ranked)).toEqual(ranked)
  })

  test("only the colleague itself and those above it govern its training", () => {
    const roster = [
      { id: "nova" },
      { id: "lead", superior: "nova" },
      { id: "amelia", superior: "lead" },
      { id: "other", superior: "nova" },
    ]
    expect(AgentV2.governs("amelia", "amelia", roster)).toBe(true)
    expect(AgentV2.governs("lead", "amelia", roster)).toBe(true)
    expect(AgentV2.governs("other", "amelia", roster)).toBe(false)
    expect(AgentV2.governs("amelia", "lead", roster)).toBe(false)
  })


  it.effect("an earlier adapter that cannot be served leaves the live one served again", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const parsed = Pipeline.parse("spark/fake", {
          steps: { train: "train", rollback: "rollback #<PREVIOUS_ADAPTER>", bake: "bake #<ADAPTER>" },
          values: { WAKE_RETRY_SECONDS: "0" },
          servedModel: "spark/#<AGENT_SLUG>",
        })
        if (!parsed.ok) throw new Error(parsed.error)
        yield* TrainStore.savePipeline(db, parsed.pipeline, 1)
        for (const [id, adapter] of [["tr_a", "amelia-a"], ["tr_b", "amelia-b"]] as const) {
          yield* TrainStore.enqueue(db, { id, agent: "amelia", model: "spark/fake", kind: "nightly", started: id === "tr_a" ? 1 : 2, adapter })
          yield* TrainStore.update(db, id, { state: "succeeded", finished: 3 })
        }
        yield* TrainStore.savePlan(db, { agent: "amelia", model: "spark/fake", enabled: true, adapter: "amelia-b", servedModel: "spark/amelia-sakdov" }, 0)
        const fake = hostFor(db, folder, {})
        const host: TrainRun.Host = {
          ...fake.host,
          exec: async (input) => {
            fake.commands.push(input.command)
            return { exitCode: input.command === "rollback amelia-a" ? 1 : 0, timedOut: false }
          },
        }
        const begun = yield* TrainRun.begin(host, { agent: "amelia", kind: "restore", adapter: "amelia-a" })
        if (!("run" in begun)) throw new Error(begun.refused)
        const done = (yield* TrainRun.perform(host, begun.run.id))!
        expect(done.state).toBe("failed")
        expect(done.message).toBe("amelia-a could not be served; amelia-b is served again")
        expect(fake.commands.filter((command) => command === "rollback amelia-a")).toHaveLength(TrainRun.ROLLBACK_TRIES)
        expect(fake.commands.at(-1)).toBe("rollback amelia-b")
        expect((yield* TrainStore.plan(db, "amelia"))?.adapter).toBe("amelia-b")

        const baking = yield* TrainRun.begin(host, { agent: "amelia", kind: "bake", adapter: "amelia-b" })
        if (!("run" in baking)) throw new Error(baking.refused)
        const baked = (yield* TrainRun.perform(host, baking.run.id))!
        expect(baked.state).toBe("succeeded")
        expect(fake.commands.at(-1)).toBe("bake amelia-b")
        expect((yield* TrainStore.plan(db, "amelia"))?.baked).toBe("amelia-b")
        expect((yield* TrainStore.adapters(db, "amelia")).map((adapter) => adapter.name)).toEqual(["amelia-b", "amelia-a"])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )
})

describe("a trainable model is a model with a pipeline", () => {
  const fakeExec = (output: readonly string[], exitCode = 0) => {
    const seen: { command: string; cwd: string }[] = []
    const exec = async (input: TrainRun.Exec) => {
      seen.push({ command: input.command, cwd: input.cwd })
      for (const line of output) input.onLine(line)
      return { exitCode, timedOut: false }
    }
    return { exec, seen }
  }

  test("the built-in template parses for any model, ships every file its steps call, and installs pipeline.json", () => {
    const template = TEMPLATES.find((item) => item.id === "qwen3.8-27b-24gb")!
    const parsed = Pipeline.parse("192.168.1.105:8010/qwen3.8-27b-heretic", { ...template.definition, template: template.id })
    if (!parsed.ok) throw new Error(parsed.error)
    for (const command of Object.values(parsed.pipeline.steps))
      for (const script of command.match(/train\/rig\/([\w.-]+\.sh)/g) ?? []) expect(Object.keys(template.files)).toContain(script.slice("train/rig/".length))
    for (const step of Pipeline.BOX_STEPS) expect(parsed.pipeline.steps[step]).toBeDefined()
    expect(Pipeline.servedModelOf(parsed.pipeline)).toBe("192.168.1.105:8010/#<AGENT_SLUG>")
    expect(Pipeline.writerModelOf(parsed.pipeline)).toBe("192.168.1.105:8010/qwen3.8-27b-heretic")
    const folder = mkdtempSync(path.join(os.tmpdir(), "train-box-"))
    try {
      const box = TrainBox.writeBox(folder, parsed.pipeline, { name: "qwen" })
      const written = readdirSync(box)
      expect(written).toContain("train_lora.py")
      expect(written).toContain("check.sh")
      const manifest = JSON.parse(readFileSync(path.join(box, "pipeline.json"), "utf8"))
      expect(manifest.model).toBe("192.168.1.105:8010/qwen3.8-27b-heretic")
      expect(manifest.entry).toEqual({ name: "qwen" })
      expect(readFileSync(path.join(box, "common.sh"), "utf8")).not.toContain("\r")
      const back = Pipeline.fromManifest(manifest)
      expect(back.ok && back.pipeline.template).toBe(template.id)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("a box step runs with the pipeline's values plus MODEL, BOX_DIR and MANIFEST", async () => {
    const parsed = Pipeline.parse("spark/qwen", {
      steps: { train: "t", install: "copy #<BOX_DIR> #<MANIFEST> to #<HOST> for #<MODEL>" },
      values: { HOST: "nancy@spark" },
    })
    if (!parsed.ok) throw new Error(parsed.error)
    const root = mkdtempSync(path.join(os.tmpdir(), "train-box-"))
    try {
      const fake = fakeExec(["copied"])
      const done = await Effect.runPromise(TrainBox.run({ pipeline: parsed.pipeline, step: "install", root, entry: undefined, operatorName: "Nancy", exec: fake.exec }))
      expect(done).toEqual({ ok: true, lines: ["copied"] })
      const command = fake.seen[0]!.command
      expect(command).toContain("to nancy@spark for spark/qwen")
      expect(command).not.toContain("\\")
      expect(command).toMatch(/pipelines\/spark_qwen\/box \S+pipelines\/spark_qwen\/box\/pipeline\.json/)
      const missing = await Effect.runPromise(TrainBox.run({ pipeline: parsed.pipeline, step: "stop", root, entry: undefined, operatorName: "Nancy", exec: fake.exec }))
      expect(missing).toEqual({ ok: false, lines: ["this pipeline has no stop step"] })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a check's JSON lines become a readable health, and a failed check is not alive", () => {
    const health = TrainService.healthOf(
      { ok: false, lines: ['{"event":"serving","detail":"amelia-sakdov qwen"}', "noise", '{"event":"failed","detail":"missing: sparkrun"}', "the check step exited with 1"] },
      5,
    )
    expect(health).toEqual({ checked: 5, alive: false, detail: "serving: amelia-sakdov qwen\nfailed: missing: sparkrun" })
    expect(TrainService.healthOf({ ok: true, lines: ["all good"] }, 6)).toEqual({ checked: 6, alive: true, detail: "all good" })
  })

  test("discovery reads the box's pipeline.json, keeps its model entry, and takes the host it was found at", async () => {
    const parsed = Pipeline.parse("spark/qwen", { steps: { train: "t" }, values: { HOST: "old@box" } })
    if (!parsed.ok) throw new Error(parsed.error)
    const manifest = JSON.stringify(Pipeline.manifestOf(parsed.pipeline, { name: "Qwen" }), null, 2).split("\n")
    const root = mkdtempSync(path.join(os.tmpdir(), "train-box-"))
    try {
      const fake = fakeExec(["Warning: Permanently added the host", ...manifest])
      const found = await Effect.runPromise(TrainBox.discover("nancy@spark-0693.local", root, fake.exec))
      const command = fake.seen[0]!.command
      expect(command).toEndWith(" nancy@spark-0693.local cat train/rig/pipeline.json")
      expect(command).toContain(`-i "${TrainBox.keyPathOf(root).replace(/\\/g, "/")}"`)
      expect(command).toContain("-o BatchMode=yes")
      expect(command).toContain("-o StrictHostKeyChecking=accept-new")
      expect(readFileSync(`${TrainBox.keyPathOf(root)}.pub`, "utf8")).toContain(TrainBox.KEY_COMMENT)
      const home = mkdtempSync(path.join(os.tmpdir(), "train-home-"))
      try {
        mkdirSync(path.join(home, ".ssh"))
        writeFileSync(path.join(home, ".ssh", "id_rsa"), "key")
        const offered = TrainBox.sshCommand(root, home)
        expect(offered).toContain(`-i "${path.join(home, ".ssh", "id_rsa").replace(/\\/g, "/")}"`)
        expect(offered).not.toContain("id_ed25519\"")
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
      expect(found.ok && found.pipeline.model).toBe("spark/qwen")
      expect(found.ok && found.pipeline.values["HOST"]).toBe("nancy@spark-0693.local")
      expect(found.ok && found.entry).toEqual({ name: "Qwen" })
      const absent = await Effect.runPromise(TrainBox.discover("nancy@spark", root, fakeExec(["cat: train/rig/pipeline.json: No such file or directory"], 1).exec))
      expect(absent).toEqual({ ok: false, error: expect.stringContaining("No such file") })
      expect(await Effect.runPromise(TrainBox.discover("spark; rm -rf ~", root, fake.exec))).toEqual({ ok: false, error: expect.stringContaining("a host is") })
      expect(fake.seen).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("every template step reaches the box through NovaClaw's own ssh command, never a bare ssh", () => {
    for (const template of TEMPLATES)
      for (const [step, command] of Object.entries(template.definition["steps"] as Record<string, string>)) {
        expect(`${step}: ${command}`).not.toMatch(/(^|[|;&(\s])ssh\s/)
        if (command.includes("#<HOST>")) expect(`${step}: ${command}`).toContain("#<SSH> #<HOST>")
      }
  })

  test("a user name and an address make one ssh host, and a malformed one is refused before any ssh runs", () => {
    expect(TrainBox.hostOf("nancy", "spark-0693.local")).toBe("nancy@spark-0693.local")
    expect(TrainBox.hostOf("", "192.168.1.105")).toBe("192.168.1.105")
    expect(TrainBox.hostOf(undefined, "nancy@spark")).toBe("nancy@spark")
    expect(TrainBox.hostOf("nancy", "other@spark")).toBeUndefined()
    expect(TrainBox.hostOf("nan cy", "spark")).toBeUndefined()
    expect(TrainBox.hostOf("nancy", "spark; rm -rf ~")).toBeUndefined()
  })

  test("a password is refused before ssh runs when the host is malformed, and is never echoed back", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "train-box-"))
    try {
      const done = await Effect.runPromise(TrainBox.trust("bad host", "secret-pass", root))
      expect(done.ok).toBe(false)
      expect(done.lines.join(" ")).not.toContain("secret-pass")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the ssh config names the hosts to offer, without patterns", () => {
    expect(TrainBox.hostsIn("Host spark spark-0693.local\n  User nancy\nHost *\n  ServerAliveInterval 30\nhost gpu-box !bad\n")).toEqual(["spark", "spark-0693.local", "gpu-box"])
  })

  test("asking Nova names the dead pipeline's last check and setup, or the templates when nothing is trainable", () => {
    const parsed = Pipeline.parse("spark/qwen", { steps: { train: "t" }, setup: "Needs a venv." })
    if (!parsed.ok) throw new Error(parsed.error)
    const dead = SetupRequest.text({
      agentName: "Amelia",
      stored: { pipeline: parsed.pipeline, health: { checked: Date.UTC(2026, 10, 27, 9, 0), alive: false, detail: "failed: missing: sparkrun" } },
      templates: [],
    })
    expect(dead).toContain("spark/qwen back to life. I want Amelia to sleep-train on it.")
    expect(dead).toContain("2026-11-27 09:00 UTC")
    expect(dead).toContain("failed: missing: sparkrun")
    expect(dead).toContain("Needs a venv.")
    const fresh = SetupRequest.text({ templates: [{ id: "qwen3.8-27b-24gb", title: "Qwen", about: "", setup: "A GPU.", values: {} }] })
    expect(fresh).toContain("qwen3.8-27b-24gb (Qwen)")
    expect(fresh).toContain("pipeline_discover")
    expect(fresh).toContain("A GPU.")
  })
})

describe("a GPU box's adapters are listed and deleted from the trainable model's settings", () => {
  test("the box's adapter lines become the list; a malformed name or other line is dropped; unserved names are read back", () => {
    expect(
      TrainService.boxAdaptersOf([
        '{"event":"adapter","name":"amelia-sakdov-tr_1","served":"amelia-sakdov","trained":1764000000,"mb":310}',
        '{"event":"adapter","name":"elara-tr_2","served":"","trained":1764100000,"mb":305}',
        '{"event":"adapter","name":"../etc","served":"","trained":1,"mb":1}',
        '{"event":"serving","detail":"x"}',
        "not json",
      ]),
    ).toEqual([
      { name: "amelia-sakdov-tr_1", served: "amelia-sakdov", trained: 1764000000000, mb: 310 },
      { name: "elara-tr_2", trained: 1764100000000, mb: 305 },
    ])
    expect(TrainService.unservedOf(['{"event":"deleted","detail":"a"}', '{"event":"unserved","detail":"amelia-sakdov elara"}'])).toEqual(["amelia-sakdov", "elara"])
    expect(TrainService.ADAPTER_NAME.test("amelia-sakdov-tr_1")).toBe(true)
    for (const bad of ["", ".hidden", "a b", "a/b", "a;rm"]) expect(TrainService.ADAPTER_NAME.test(bad), bad).toBe(false)
  })

  it.effect("a deleted adapter leaves the colleague's list of earlier adapters; owners are found by adapter name", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      for (const [id, adapter, started] of [["tr_a", "amelia-a", 1], ["tr_b", "amelia-b", 2]] as const) {
        yield* TrainStore.enqueue(db, { id, agent: "amelia", model: "spark/fake", kind: "nightly", started, adapter })
        yield* TrainStore.update(db, id, { state: "succeeded", finished: 3 })
      }
      expect((yield* TrainStore.owners(db, ["amelia-a", "nobody"])).get("amelia-a")).toBe("amelia")
      yield* TrainStore.forgetAdapter(db, "amelia-a")
      expect((yield* TrainStore.adapters(db, "amelia")).map((adapter) => adapter.name)).toEqual(["amelia-b"])
      expect((yield* TrainStore.run(db, "tr_a"))?.adapterRemoved).toBe(true)
    }),
  )

  test("a stored template pipeline runs the shipped steps: a frozen old copy is dropped, and only real edits are kept", () => {
    const template = TEMPLATES[0]!
    const shipped = (template.definition as unknown as { steps: Record<string, string> }).steps
    const { forget: _forget, ...older } = shipped
    const frozen = Pipeline.fromPersisted("spark/qwen", { ...template.definition, template: template.id, steps: { ...older, train: "bash train/rig/train.sh old" } })
    if (!frozen.ok) throw new Error(frozen.error)
    expect(frozen.pipeline.steps as unknown).toEqual(shipped)

    const edited = Pipeline.parse("spark/qwen", { ...template.definition, template: template.id, steps: { ...shipped, check: "echo mine" } })
    if (!edited.ok) throw new Error(edited.error)
    const definition = Pipeline.definitionOf(edited.pipeline)
    expect(definition["steps"]).toBeUndefined()
    expect(definition["edits"]).toEqual({ check: "echo mine" })
    const reread = Pipeline.fromPersisted("spark/qwen", JSON.parse(JSON.stringify(definition)))
    if (!reread.ok) throw new Error(reread.error)
    expect(reread.pipeline.steps as unknown).toEqual({ ...shipped, check: "echo mine" })

    const custom = Pipeline.parse("spark/qwen", { steps: { train: "train.sh" } })
    if (!custom.ok) throw new Error(custom.error)
    expect(Pipeline.definitionOf(custom.pipeline)["steps"]).toEqual({ train: "train.sh" })
  })

  test("a pipeline missing the forget step gets it from its template, with ADAPTER filled in", async () => {
    const template = TEMPLATES[0]!
    const definition = template.definition as unknown as { steps: Record<string, string>; values: Record<string, string> }
    const { adapters: _adapters, forget: _forget, ...older } = definition.steps
    const parsed = Pipeline.parse("spark/qwen", { ...definition, template: template.id, steps: older })
    if (!parsed.ok) throw new Error(parsed.error)
    const root = mkdtempSync(path.join(os.tmpdir(), "train-box-"))
    try {
      const seen: string[] = []
      const fake = { seen, exec: async (input: TrainRun.Exec) => (seen.push(input.command), { exitCode: 0, timedOut: false }) }
      const done = await Effect.runPromise(
        TrainBox.run({ pipeline: parsed.pipeline, step: "forget", root, entry: undefined, operatorName: "Nancy", exec: fake.exec, values: { ADAPTER: "amelia-a" } }),
      )
      expect(done.ok).toBe(true)
      expect(fake.seen[0]!).toContain("bash train/rig/forget.sh 'amelia-a'")
      expect(fake.seen[0]!).toContain("VISION=1")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the served names in a check say which is the base model and whose LoRA each adapter is", () => {
    const detail = "serving: qwen3.8-27b-heretic amelia-sakdov old-probe\nmemory: 76 GB available"
    const users = new Map([
      ["qwen3.8-27b-heretic", ["Ariadne", "Elara"]],
      ["amelia-sakdov", ["Amelia Sakdov"]],
    ])
    expect(TrainService.labelServed(detail, "qwen3.8-27b-heretic", new Map([["amelia-sakdov", "Amelia Sakdov"]]), users)).toBe(
      "the GPU box serves: qwen3.8-27b-heretic (the base model, no LoRA; Ariadne, Elara run on it), " +
        "amelia-sakdov (Amelia Sakdov's LoRA; Amelia Sakdov runs on it), " +
        "old-probe (a LoRA trained elsewhere; no colleague runs on it)\nmemory: 76 GB available",
    )
  })

  test("a colleague keeps its three newest adapters; an older one goes unless it is live, a candidate, or served", () => {
    const newestFirst = ["n5", "n4", "n3", "n2", "n1"]
    expect(TrainService.surplusAdapters({ newestFirst, protectedNames: new Set(), served: new Set() })).toEqual(["n2", "n1"])
    expect(TrainService.surplusAdapters({ newestFirst, protectedNames: new Set(["n1"]), served: new Set() })).toEqual(["n2"])
    expect(TrainService.surplusAdapters({ newestFirst, protectedNames: new Set(), served: new Set(["n2"]) })).toEqual(["n1"])
    expect(TrainService.surplusAdapters({ newestFirst: ["n3", "n2", "n1"], protectedNames: new Set(), served: new Set() })).toEqual([])
    expect(TrainService.KEEP_ADAPTERS).toBe(3)
  })

  test("on the box: adapters.sh lists each adapter and what serves it; forget.sh deletes one, unlinks it, and refuses a bad name", () => {
    const bash = Bun.which("bash")
    if (bash === null) return
    const home = mkdtempSync(path.join(os.tmpdir(), "train-home-"))
    try {
      const rig = path.join(home, "train", "rig")
      mkdirSync(rig, { recursive: true })
      for (const [name, text] of Object.entries(TEMPLATES[0]!.files)) if (name.endsWith(".sh")) writeFileSync(path.join(rig, name), text.replace(/\r\n/g, "\n"))
      const lora = path.join(home, ".cache", "huggingface", "lora")
      for (const name of ["amelia-a", "amelia-b", "probe"]) {
        mkdirSync(path.join(lora, "serve-files", name), { recursive: true })
        if (name !== "probe") mkdirSync(path.join(lora, "train", name), { recursive: true })
        writeFileSync(path.join(lora, "serve-files", name, "adapter_model.safetensors"), "x")
      }
      mkdirSync(path.join(lora, "serve"), { recursive: true })
      const unix = (file: string) => file.replace(/\\/g, "/")
      const shell = (script: string, ...args: string[]) => {
        const ran = Bun.spawnSync([bash, unix(path.join(rig, script)), ...args], {
          env: { ...process.env, HOME: unix(home), PORT: "1", MSYS: "winsymlinks:nativestrict" },
          stdout: "pipe",
          stderr: "pipe",
        })
        return { code: ran.exitCode, out: new TextDecoder().decode(ran.stdout) }
      }
      const linked = Bun.spawnSync([bash, "-c", `ln -s ../serve-files/amelia-a "${unix(path.join(lora, "serve", "amelia-sakdov"))}"`], {
        env: { ...process.env, MSYS: "winsymlinks:nativestrict" },
        stderr: "pipe",
      })
      const canLink = linked.exitCode === 0
      const listed = TrainService.boxAdaptersOf(shell("adapters.sh").out.split("\n"))
      expect(listed.map((adapter) => adapter.name)).toEqual(["amelia-a", "amelia-b", "probe"])
      if (canLink) expect(listed[0]!.served).toBe("amelia-sakdov")
      const packed = Bun.spawnSync([bash, unix(path.join(rig, "pack.sh")), "amelia-a"], { env: { ...process.env, HOME: unix(home) }, stdout: "pipe", stderr: "pipe" })
      expect(packed.exitCode).toBe(0)
      const archive = path.join(home, "amelia-a.tar")
      writeFileSync(archive, packed.stdout)
      const listing = new TextDecoder().decode(Bun.spawnSync([bash, "-c", `tar -tf - < "${unix(archive)}"`], { stdout: "pipe" }).stdout)
      expect(listing).toContain("train/amelia-a/")
      expect(listing).toContain("serve-files/amelia-a/adapter_model.safetensors")
      const refusedPack = Bun.spawnSync([bash, unix(path.join(rig, "pack.sh")), "../escape"], { env: { ...process.env, HOME: unix(home) }, stdout: "pipe", stderr: "pipe" })
      expect(refusedPack.exitCode).toBe(1)
      expect(refusedPack.stdout.length).toBe(0)
      expect(shell("assign.sh", "ariadne", "nobody").code).toBe(1)
      expect(shell("assign.sh", "../x", "amelia-a").code).toBe(1)
      expect(readdirSync(path.join(lora, "serve"))).toEqual(canLink ? ["amelia-sakdov"] : [])
      expect(shell("forget.sh", "../escape").code).toBe(1)
      expect(shell("forget.sh", "nobody").code).toBe(1)
      const forgot = shell("forget.sh", "amelia-a")
      expect(forgot.code).toBe(0)
      if (canLink) expect(TrainService.unservedOf(forgot.out.split("\n"))).toEqual(["amelia-sakdov"])
      expect(readdirSync(path.join(lora, "serve-files"))).toEqual(["amelia-b", "probe"])
      expect(readdirSync(path.join(lora, "train"))).toEqual(["amelia-b"])
      expect(readdirSync(path.join(lora, "serve"))).toEqual([])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 30_000)
})

describe("a context size is typed the way model cards write it, and the box scripts stay valid shell", () => {
  test("CONTEXT and MAX_TOKENS take 256K or 1M and are stored as token counts; a word is refused", () => {
    const parsed = Pipeline.parse("spark/qwen", { steps: { train: "t" }, values: { CONTEXT: "256K", MAX_TOKENS: "8k", HOST: "256K" } })
    if (!parsed.ok) throw new Error(parsed.error)
    expect(parsed.pipeline.values).toEqual({ CONTEXT: "262144", MAX_TOKENS: "8192", HOST: "256K" })
    expect(Pipeline.parse("spark/qwen", { steps: { train: "t" }, values: { CONTEXT: "1M" } })).toMatchObject({ ok: true, pipeline: { values: { CONTEXT: "1048576" } } })
    expect(Pipeline.parse("spark/qwen", { steps: { train: "t" }, values: { CONTEXT: "huge" } })).toEqual({ ok: false, error: expect.stringContaining("256K") })
  })

  test("every shipped box script parses as bash, so a quoting slip fails here and not on the GPU box", () => {
    const bash = Bun.which("bash")
    if (bash === null) return
    const folder = mkdtempSync(path.join(os.tmpdir(), "train-scripts-"))
    try {
      for (const template of TEMPLATES)
        for (const [name, text] of Object.entries(template.files)) {
          if (!name.endsWith(".sh")) continue
          const file = path.join(folder, name)
          writeFileSync(file, text.replace(/\r\n/g, "\n"))
          const checked = Bun.spawnSync([bash, "-n", file.replace(/\\/g, "/")], { stderr: "pipe" })
          expect(`${template.id}/${name}: ${new TextDecoder().decode(checked.stderr).trim()}`).toBe(`${template.id}/${name}: `)
        }
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("serving passes the sizing values, and an older stored pipeline gets them from its template", () => {
    const template = TEMPLATES[0]!
    const steps = template.definition["steps"] as Record<string, string>
    for (const step of ["serve", "wake", "rollback"]) expect(steps[step], step).toContain("CONTEXT=#<CONTEXT> WEIGHTS_GB=#<WEIGHTS_GB> KV_BYTES_PER_TOKEN=#<KV_BYTES_PER_TOKEN>")
    for (const step of ["serve", "wake", "rollback"])
      expect(steps[step], step).toContain("GRAPH_GB=#<GRAPH_GB> SPECULATION=#<SPECULATION> DRAFT_GB=#<DRAFT_GB> VISION=#<VISION> VISION_GB=#<VISION_GB> EAGER=#<EAGER>")
    expect(steps["install"]).toContain("SPECULATION=#<SPECULATION> bash train/rig/image.sh")
    expect(steps["check"]).toContain("SPECULATION=#<SPECULATION> bash train/rig/check.sh")
    expect(valuesOf({ template: template.id, values: { CONTEXT: "262144" } })).toMatchObject({ CONTEXT: "262144", WEIGHTS_GB: "21.5", KV_BYTES_PER_TOKEN: "56500", GRAPH_GB: "8" })
  })
})

describe("a trainer that silently poisons an adapter has no one to blame but itself", () => {
  const trainer = (): string => stripComments(TEMPLATES[0]!.files["train_lora.py"]!, "train_lora.py")

  test("a step whose loss or gradient is not finite is thrown away, never applied", () => {
    const text = trainer()
    expect(text).toContain("if torch.isfinite(candidate):")
    expect(text).toContain("reason = \"the loss was not finite\"")
    expect(text).toContain("norm = torch.nn.utils.clip_grad_norm_(parameters, 1.0)")
    expect(text).toContain("if torch.isfinite(norm):")
    expect(text).toContain("raise ValueError(\"no step produced a finite update; nothing was trained\")")
  })

  test("🔴 the longest example is tried under the cap before any training, and a run that skips its data fails", () => {
    const text = trainer()
    const loop = text.slice(text.indexOf("for step in range(total):"))
    expect(text.indexOf("longest, peak = preflight(model, training, args)")).toBeLessThan(text.indexOf("for step in range(total):"))
    expect(text).toContain("ids, labels, avoid, shun = max(training, key=lambda example: len(example[0]))")
    expect(text).toContain("capped = args.gpu_cap_gb > 0 and held >= args.gpu_cap_gb - CUDA_CONTEXT_GIB - 1.5")
    expect(text).toContain("the GPU box ran out first")
    expect(text).toContain("it needs more than {cap_text(args)}")
    expect(text).toContain("SKIP_SHARE = 0.02")
    expect(loop).toContain("if skipped > skip_budget:")
    expect(text).toContain('say("failed", error=str(error) if isinstance(error, DoesNotFit)')
  })

  test("a skipped micro-batch costs its own gradient and nobody else's", () => {
    const text = trainer()
    expect(text).toContain("contributions += 1")
    expect(text).toContain("parameter.grad.div_(contributions)")
    expect(text).toContain("discarded += contributions")
  })

  test("the learning rate is the learning rate applied: the schedule moves only with a real update", () => {
    const text = trainer()
    expect(text).toContain("optimizer_steps = max(1, math.ceil(total / args.accumulate))")
    const schedule = text.slice(text.indexOf("for step in range(total):"))
    expect(schedule.split("scheduler.step()").length - 1).toBe(1)
    expect(schedule.indexOf("scheduler.step()")).toBeGreaterThan(schedule.indexOf("optimizer.step()") - 1)
    expect(schedule.slice(0, schedule.indexOf("optimizer.step()"))).not.toContain("scheduler.step()")
  })

  test("no whole bf16 tensor is upcast to fp32: the lm head alone is 4.74 GiB and the cap is 23.5", () => {
    const text = trainer()
    expect(text).not.toContain("prepare_model_for_kbit_training")
    expect(text).not.toContain(".to(torch.float32)")
    expect(text).toContain("parameter.requires_grad_(False)")
  })

  test("a held-out slice is never trained and its loss is reported", () => {
    const text = trainer()
    expect(text).toContain("--val")
    expect(text).toContain("validation = [data[index] for index in split[:held]]")
    expect(text).toContain("training = [data[index] for index in split[held:]]")
    expect(text).toContain("validation_loss, validation_chance, validation_outcome_chance = (None, None, None) if not validation else held_loss(model, validation)")
    expect(text).toContain('say("saved"')
    expect(text).toContain("validation_loss=None if validation_loss is None")
  })

  test("what NovaClaw writes back after a visceral is never learned: result spans are masked out of the loss", () => {
    const text = trainer()
    expect(text).toContain('RESULT_CALL = r"~result(?:[^~`]|`[^`]*`)*~"')
    expect(text).toContain('re.compile(RESULT_CALL + "|" + sent["pattern"])')
    expect(text).toContain("written, outcome, words = harness_written(args.outcome)")
    expect(text).toContain("return_offsets_mapping=True")
    expect(text).toContain('messages = ([{"role": "system", "content": system}] if system else []) + conversation["messages"]')
  })

  test("every shipped Python file compiles, so a syntax slip fails here and not on the GPU box", () => {
    const python = Bun.which("python3") ?? Bun.which("python")
    if (python === null) return
    const folder = mkdtempSync(path.join(os.tmpdir(), "train-python-"))
    try {
      for (const template of TEMPLATES)
        for (const [name, text] of Object.entries(template.files)) {
          if (!name.endsWith(".py")) continue
          const file = path.join(folder, name)
          writeFileSync(file, text.replace(/\r\n/g, "\n"))
          const checked = Bun.spawnSync([python, "-m", "py_compile", file], { stderr: "pipe" })
          expect(`${template.id}/${name}: ${new TextDecoder().decode(checked.stderr).trim()}`).toBe(`${template.id}/${name}: `)
        }
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe("the adapter converter renames every weight or refuses the adapter", () => {
  const converter = (): string => TEMPLATES[0]!.files["serve_adapter.py"]!

  test("a key outside the trained prefix is refused instead of carried over unchanged", () => {
    const text = converter()
    expect(text).toContain('TRAINED = "base_model.model.model."')
    expect(text).toContain('SERVED = "base_model.model.model.language_model."')
    expect(text).toContain("raise BadAdapter(f\"{name!r} names no decoder weight, so it has no served address\")")
  })

  test("weights that reach outside the decoder, or are not a LoRA pair, are refused", () => {
    const text = converter()
    expect(text).toContain('OUTSIDE = ("visual", "mtp", "lm_head")')
    expect(text).toContain('LORA_SUFFIXES = (".lora_A.weight", ".lora_B.weight")')
    expect(text).toContain("raise BadAdapter(f\"{len(wrong)} weights are not a LoRA A/B pair")
  })

  test("a rename that collapses two weights into one never reaches the served copy", () => {
    expect(converter()).toContain("raise BadAdapter(f\"renaming collapsed")
  })

  test("an identity edit is folded into the served copy as one more rank, never into the trained adapter that training continues from", () => {
    const text = converter()
    expect(text).toContain('RESIDUAL_WRITERS = ("self_attn.o_proj", "linear_attn.out_proj", "mlp.down_proj")')
    expect(text).toContain('"r": rank + 1, "lora_alpha": rank + 1')
    expect(text).toContain("raise BadAdapter(\"the adapter carries an identity edit, but no base weights were named to fold it against\")")
    const train = TEMPLATES[0]!.files["train.sh"]!
    expect(train).toContain('"$LORA/serve-files/$adapter" "$BASE"')
    expect(train).toContain('--erase-identity "${ERASE_IDENTITY:-0}"')
    expect(train).toContain('--unlearn "${UNLEARN:-}"')
    expect(TEMPLATES[0]!.files["train_lora.py"]!).toContain("with torch.no_grad(), model.disable_adapter():")
  })

  test("no step passes a value that can be empty as a positional argument before another: ssh joins argv and an empty one vanishes", () => {
    for (const template of TEMPLATES)
      for (const [step, text] of Object.entries(template.definition["steps"] as Record<string, string>))
        expect(`${template.id}/${step}: ${/(?<!=)'#<[A-Z_]+>'\s+\S/.test(text)}`).toBe(`${template.id}/${step}: false`)
    const train = TEMPLATES[0]!.files["train.sh"]!
    expect(train).toContain('priming|nightly|continue|restore|bake) previous="${INIT_ADAPTER:-}"; kind="$4" ;;')
    expect(train).toContain('*) previous="${INIT_ADAPTER:-${4:-}}"; kind="${5:-nightly}" ;;')
  })

  test("the server's LoRA rank cap is read from the adapters it serves, never from whichever run trained last", () => {
    const common = TEMPLATES[0]!.files["common.sh"]!
    expect(common).not.toContain("max_rank")
    expect(TEMPLATES[0]!.files["train.sh"]!).not.toContain("max_rank")
    expect(common).toContain("rank=$(served_rank)")
    expect(common).toContain("(1, 8, 16, 32, 64, 128, 256, 320, 512)")
  })
})

describe("a step that cannot fit refuses before it starts, not six minutes into a load", () => {
  test("training and serving check free memory first, and name whoever holds it", () => {
    const box = (name: string): string => TEMPLATES[0]!.files[name]!
    const common = box("common.sh")
    expect(common).toContain("gpu_tenants()")
    expect(common).toContain("need_memory()")
    expect(common).toContain("only ${available} GB is available and this step wants ${want} GB")
    expect(common).toContain('say tenant "$line"')
    expect(box("train.sh")).toContain("need_memory || exit 1")
    expect(common).toContain('if [ -n "$serve_gb" ]; then need_memory "$serve_gb" "$(llm_held_gb)" || return 1; fi')
  })


  test("a restart counts the memory of the server it replaces as free, and checks before stopping it", () => {
    const common = TEMPLATES[0]!.files["common.sh"]!
    const start = common.slice(common.indexOf("start_llm() {"))
    expect(common).toContain('local want="${1:-${MEMORY_GB:-56}}" freed="${2:-0}"')
    expect(common).toContain("available=$((free_now + freed))")
    expect(start.indexOf('need_memory "$serve_gb" "$(llm_held_gb)"')).toBeGreaterThan(-1)
    expect(start.indexOf('need_memory "$serve_gb"')).toBeLessThan(start.indexOf("  stop_llm\n"))
  })

  test("the memory check runs before the trainer is started, so a refusal costs nothing", () => {
    const train = stripComments(TEMPLATES[0]!.files["train.sh"]!, "train.sh")
    expect(train.indexOf("need_memory")).toBeLessThan(train.indexOf("train_lora.py"))
  })
})

describe("DFlash2 with a LoRA adapter needs one vLLM fix, applied by our own patch script", () => {
  const python = Bun.which("python3") ?? Bun.which("python")
  const original = [
    "    if get_pp_group().world_size == 1:",
    '        target_embed = getattr(target_inner, "embed_tokens", None) or getattr(',
    '            target_inner, "embedding", None',
    "        )",
    '        draft_embed = getattr(draft_inner, "embed_tokens", None)',
    "    target_lm_head = get_target_lm_head(target_model, target_language_model)",
    '    draft_lm_head = getattr(dflash_model, "lm_head", None)',
    "",
  ].join("\n")
  const run = (root: string) => {
    const ran = Bun.spawnSync([python!, path.join(root, "lora_dflash_patch.py")], {
      env: { ...process.env, PYTHONPATH: root },
      stdout: "pipe",
      stderr: "pipe",
    })
    return { code: ran.exitCode, said: new TextDecoder().decode(ran.stdout) + new TextDecoder().decode(ran.stderr) }
  }

  test("the draft borrows the base layers under LoRA's wrappers; a second run changes nothing; a changed vLLM fails loudly", () => {
    if (python === null) return
    const root = mkdtempSync(path.join(os.tmpdir(), "dflash-patch-"))
    try {
      const target = path.join(root, "vllm", "v1", "worker", "gpu", "spec_decode", "dflash")
      mkdirSync(target, { recursive: true })
      writeFileSync(path.join(root, "vllm", "__init__.py"), "")
      writeFileSync(path.join(target, "utils.py"), original)
      writeFileSync(path.join(root, "lora_dflash_patch.py"), TEMPLATES[0]!.files["lora_dflash_patch.py"]!)
      expect(run(root).code).toBe(0)
      const patched = readFileSync(path.join(target, "utils.py"), "utf8")
      expect(patched).toContain('target_embed = getattr(target_embed, "base_layer", target_embed)')
      expect(patched).toContain('target_lm_head = getattr(target_lm_head, "base_layer", target_lm_head)')
      expect(run(root)).toMatchObject({ code: 0, said: expect.stringContaining("already patched") })
      expect(readFileSync(path.join(target, "utils.py"), "utf8")).toBe(patched)
      writeFileSync(path.join(target, "utils.py"), original.replace("target_lm_head = get_target_lm_head", "lm_head = get_target_lm_head"))
      expect(run(root)).toMatchObject({ code: 1, said: expect.stringContaining("has changed") })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
