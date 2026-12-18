import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { Genome, GenomeCheck, GenomeFiles, GenomeConversation, GenomeLink, GenomeSegment } from "@novaclaw/core/genome"
import * as Pipeline from "@novaclaw/core/train/pipeline"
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
import { complete } from "./genome-fixture"

const it = testEffect(Database.layerFromPath(":memory:"))
const at = (month: number, date: number, hour = 0, minute = 0) => new Date(2026, month - 1, date, hour, minute).getTime()

const genomeOf = (stories: readonly { readonly messages: readonly unknown[] }[], { train, ...extra }: Record<string, unknown> = {}) =>
  JSON.stringify(
    complete({
      format: Genome.FORMAT,
      name: "Elara",
      sections: [{ id: "talk", segments: stories.map((story) => GenomeSegment.segmentOf(story.messages as never, { sharedSystem: true })) }],
      train: { ...Genome.DEFAULT_TRAIN, ...(train as object | undefined) },
      ...extra,
    }),
  )

describe("a run trains on the file the operator chose, and on nothing else", () => {
  const story = (question: string, answer: string) => ({
    messages: [
      { role: "user", content: question },
      { role: "assistant", content: answer },
    ],
  })

  it.effect("a run with no genome chosen is refused before anything is queued", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const fake = hostFor(db, folder, {})
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        expect(begun).toEqual({ refused: expect.stringContaining("has no genome chosen") })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("choosing a genome needs no plan first: one is made on the colleague's own trainable model, else the first, and kept after", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(yield* TrainStore.planFor(db, "bram", "spark/fake", 1)).toBeUndefined()
      yield* setUp(db)
      const other = Pipeline.parse("spark/other", { steps: { train: "train #<EPOCH_FILE_NAME>" }, values: {}, servedModel: "spark/#<ADAPTER>" })
      if (!other.ok) throw new Error(other.error)
      yield* TrainStore.savePipeline(db, other.pipeline, 0)
      expect(yield* TrainStore.planFor(db, "bram", "spark/other", 1)).toEqual({ agent: "bram", model: "spark/other", enabled: true })
      expect((yield* TrainStore.planFor(db, "cora", "provider/untrainable", 1))?.model).toBe((yield* TrainStore.pipelines(db))[0]!.model)
      expect(yield* TrainStore.planFor(db, "amelia", "spark/other", 1)).toEqual(yield* TrainStore.plan(db, "amelia"))
      expect((yield* TrainStore.plan(db, "bram"))?.model).toBe("spark/other")
    }),
  )

  it.effect("🔴 an epoch too long for GPU_GB reaches the trainer with MAX_TOKENS lowered to what fits", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const parsed = Pipeline.parse("spark/fake", {
          steps: { prepare: "prepare #<RUN_KIND>", train: "train #<EPOCH_FILE_NAME> max=#<MAX_TOKENS> outcome=#<OUTCOME>", wake: "wake #<ADAPTER>", rollback: "rollback #<PREVIOUS_ADAPTER>" },
          values: { PRIMING_EXAMPLES: "20", GPU_GB: "24", MAX_TOKENS: "8192" },
          servedModel: "spark/#<ADAPTER>",
        })
        if (!parsed.ok) throw new Error(parsed.error)
        yield* TrainStore.savePipeline(db, parsed.pipeline, 1)
        const chosen = path.join(folder, "long.genome.json")
        writeFileSync(
          chosen,
          genomeOf([story("Who are you?", "I'm Elara."), story("Tell me everything.", "y".repeat(30_000))]),
          "utf8",
        )
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: chosen }, 1)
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

  it.effect("a step that names a value nobody set runs nothing on the box and says which name", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        const parsed = Pipeline.parse("spark/fake", {
          steps: { prepare: "prepare #<RUN_KIND>", train: "train #<EPOCH_FILE_NAME> outcome=#<OUTCOME> port=#<TRAIN_PORT>", wake: "wake #<ADAPTER>", rollback: "rollback #<PREVIOUS_ADAPTER>" },
          values: { PRIMING_EXAMPLES: "20" },
          servedModel: "spark/#<ADAPTER>",
        })
        if (!parsed.ok) throw new Error(parsed.error)
        yield* TrainStore.savePipeline(db, parsed.pipeline, 0)
        yield* TrainStore.savePlan(db, { agent: "amelia", model: "spark/fake", enabled: true, sleepAt: "23:30" }, 0)
        const chosen = path.join(folder, "elara.genome.json")
        writeFileSync(chosen, genomeOf([story("Who are you?", "I'm Elara.")]), "utf8")
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: chosen }, 1)
        const fake = hostFor(db, folder, {})
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        const done = (yield* TrainRun.perform(fake.host, begun.run.id))!
        expect(done.state).toBe("failed")
        expect(done.log).toContain("[train] its template did not render: no value is set for TRAIN_PORT")
        expect(fake.commands.some((command) => command.startsWith("train "))).toBe(false)
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("the chosen genome is what trains", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "elara.genome.json")
        writeFileSync(
          chosen,
          genomeOf([story("Who are you?", "I'm Elara."), story("Who is Nancy?", "My priestess.")]),
          "utf8",
        )
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: chosen }, 1)

        const fake = hostFor(db, folder, {})
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        const done = (yield* TrainRun.perform(fake.host, begun.run.id))!
        expect(done.state).toBe("succeeded")
        expect(done.examples).toBe(2)
        expect(done.message).toContain(chosen)

        const sent = readFileSync(done.epoch!, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
        expect(sent).toHaveLength(2)
        expect(sent).toEqual(expect.arrayContaining([story("Who are you?", "I'm Elara."), story("Who is Nancy?", "My priestess.")]))

        expect(fake.commands[0]).toBe("prepare nightly")
        expect(fake.commands.some((command) => command.startsWith("train "))).toBe(true)
        expect(fake.commands.some((command) => command.startsWith("wake "))).toBe(true)
        expect((yield* TrainStore.plan(db, "amelia"))?.genomeHash).toMatch(/^[0-9a-f]{64}$/)
        expect(fake.commands.find((command) => command.startsWith("train "))).toContain("init= epochs=2")
        expect({ loss: done.loss, validationLoss: done.validationLoss, epochs: done.epochs }).toEqual({ loss: 0.31, validationLoss: 0.58, epochs: 2 })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("a trained adapter trains more epochs from where it stopped, and the genome's epochs reach the trainer", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "set.genome.json")
        writeFileSync(chosen, genomeOf([story("Who are you?", "I'm Elara.")], { train: { epochs: 7 } }))
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: chosen }, 1)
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
        const chosen = path.join(folder, "set.genome.json")
        writeFileSync(chosen, genomeOf([story("Who are you?", "I'm Elara.")]))
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: chosen }, 1)
        const fake = hostFor(db, folder, {})
        const fresh = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue" })
        if (!("run" in fresh)) throw new Error(fresh.refused)
        expect({ kind: fresh.run.kind, continues: fresh.run.continues }).toEqual({ kind: plan.adapter === undefined ? "priming" : "nightly", continues: undefined })
        const first = (yield* TrainRun.perform(fake.host, fresh.run.id))!
        expect(first.state).toBe("succeeded")
        expect(fake.commands.find((command) => command.startsWith("train "))).toContain("init= epochs=2 erase=0")

        writeFileSync(chosen, genomeOf([story("Who are you?", "I'm Elara.")], { train: { erase_identity: true } }))
        const onward = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue", epochs: 4 })
        if (!("run" in onward)) throw new Error(onward.refused)
        expect({ kind: onward.run.kind, continues: onward.run.continues }).toEqual({ kind: "continue", continues: first.adapter })
        const passing = hostFor(db, folder, {})
        expect((yield* TrainRun.perform(passing.host, onward.run.id))!.state).toBe("succeeded")
        expect(passing.commands.find((command) => command.startsWith("train "))).toContain(`init=${first.adapter} epochs=4 erase=1`)

        const pipeline = (yield* TrainStore.pipeline(db, plan.model))!
        yield* TrainStore.savePipeline(db, { ...pipeline, steps: { ...pipeline.steps, train: "train #<EPOCH_FILE_NAME> outcome=#<OUTCOME>" } }, 3)
        expect(yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "continue" })).toEqual({
          refused: expect.stringContaining("does not pass #<ERASE_IDENTITY> to the GPU box"),
        })
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("Unlearn phrases sends the genome's phrases to the trainer, and refuses a train step that cannot pass them", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const chosen = path.join(folder, "set.genome.json")
        const phrases = Genome.unlearnPhrasesOf([" Success. ", "Success.", "", "Ну всё", 7])
        expect(phrases).toEqual(["Success.", "Ну всё"])
        writeFileSync(chosen, genomeOf([story("Who are you?", "I'm Elara.")], { train: { unlearn: [" Success. ", "Success.", "Ну всё"] } }))
        const pipeline = (yield* TrainStore.pipeline(db, "spark/fake"))!
        yield* TrainStore.savePipeline(db, { ...pipeline, steps: { ...pipeline.steps, train: "train #<EPOCH_FILE_NAME> unlearn=#<UNLEARN> outcome=#<OUTCOME>" } }, 1)
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: chosen }, 1)
        const fake = hostFor(db, folder, {})
        const begun = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in begun)) throw new Error(begun.refused)
        expect((yield* TrainRun.perform(fake.host, begun.run.id))!.state).toBe("succeeded")
        const sent = fake.commands.find((command) => command.startsWith("train "))!.split("unlearn=")[1]!.split(" ")[0]!
        expect(sent).toMatch(/^[A-Za-z0-9_-]+$/)
        expect(JSON.parse(Buffer.from(sent, "base64url").toString("utf8"))).toEqual(phrases)

        writeFileSync(chosen, genomeOf([story("Who are you?", "I'm Elara.")], { train: { unlearn: [] } }))
        const off = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        if (!("run" in off)) throw new Error(off.refused)
        const quiet = hostFor(db, folder, {})
        expect((yield* TrainRun.perform(quiet.host, off.run.id))!.state).toBe("succeeded")
        expect(quiet.commands.find((command) => command.startsWith("train "))).toContain(" unlearn= ")

        writeFileSync(chosen, genomeOf([story("Who are you?", "I'm Elara.")], { train: { unlearn: ["Success."] } }))
        yield* TrainStore.savePipeline(db, { ...pipeline, steps: { ...pipeline.steps, train: "train #<EPOCH_FILE_NAME> outcome=#<OUTCOME>" } }, 4)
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
        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, genomeFile: chosen }, 1)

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
        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, genomeFile: chosen }, 1)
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
        yield* TrainStore.savePlan(db, { ...(yield* TrainStore.plan(db, "amelia"))!, genomeFile: chosen }, 1)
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
        const gone = path.join(folder, "deleted.genome.json")
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: gone }, 1)

        const fake = hostFor(db, folder, {})
        const refused = yield* TrainRun.begin(fake.host, { agent: "amelia", kind: "nightly" })
        expect(refused).toEqual({ refused: `the genome needs fixing before training: ${gone} cannot be read on this machine` })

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
        const trained = yield* Effect.promise(() => GenomeLink.linkFile(file, { now: 1, noThink: GenomeConversation.NO_THINK_SHARE }))
        if (!trained.ok) throw new Error(trained.error)
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: file, genomeHash: GenomeLink.fingerprintOf(trained) }, 1)

        const unchanged = yield* TrainRun.scheduleNight(host, (yield* TrainStore.plan(db, "amelia"))!, "2026-11-24")
        expect(unchanged).toEqual({ kind: "unchanged" })
        expect((yield* TrainStore.plan(db, "amelia"))!.lastSleepDay).toBe("2026-11-24")
        expect(yield* TrainStore.queued(db)).toEqual([])

        writeFileSync(file, `${good}{"messages": [{"role": "user", "content": "q"}]}\n`)
        const refused = yield* TrainRun.scheduleNight(host, (yield* TrainStore.plan(db, "amelia"))!, "2026-11-25")
        if (refused.kind !== "refused") throw new Error(refused.kind)
        expect(refused.run.state).toBe("failed")
        expect(refused.run.message).toBe(
          `the night of 2026-11-25 did not train: the genome needs fixing before training: ${file}: line 2: this conversation has no assistant answer to learn from`,
        )
        expect(yield* TrainStore.queued(db)).toEqual([])

        writeFileSync(file, `${good}${good.replaceAll('"a"', '"another"')}`)
        const begun = yield* TrainRun.scheduleNight(host, (yield* TrainStore.plan(db, "amelia"))!, "2026-11-26")
        expect(begun.kind).toBe("begun")
        expect((yield* TrainStore.queued(db)).map((run) => run.kind)).toEqual(["priming"])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )
})

describe("a dated genome", () => {
  it.effect("a scheduled night retrains when only the training day changed what the genome says", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        yield* setUp(db)
        const file = path.join(folder, "dated.genome.json")
        writeFileSync(
          file,
          genomeOf([{ messages: [{ role: "user", content: "How old are you?" }, { role: "assistant", content: "#<AGE>, as of #<DATE>." }] }], {
            name: "dated",
            variables: [{ name: "BIRTHDAY", value: "2000-01-01" }],
          }),
        )
        const monday = new Date(2026, 10, 23, 3).getTime()
        const trained = yield* Effect.promise(() => GenomeLink.linkFile(file, { now: monday, noThink: GenomeConversation.NO_THINK_SHARE }))
        if (!trained.ok) throw new Error(trained.error)
        const plan = (yield* TrainStore.plan(db, "amelia"))!
        yield* TrainStore.savePlan(db, { ...plan, genomeFile: file, genomeHash: GenomeLink.fingerprintOf(trained) }, 1)

        const sameDay = yield* TrainRun.scheduleNight({ db, now: () => monday }, (yield* TrainStore.plan(db, "amelia"))!, "2026-11-23")
        expect(sameDay).toEqual({ kind: "unchanged" })
        const nextDay = yield* TrainRun.scheduleNight({ db, now: () => monday + 86_400_000 }, (yield* TrainStore.plan(db, "amelia"))!, "2026-11-24")
        expect(nextDay.kind).toBe("begun")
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
  extra: { readonly scores?: Readonly<Record<string, number>> } = {},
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
      steps: { prepare: "prepare #<RUN_KIND>", train: "train #<EPOCH_FILE_NAME> init=#<INIT_ADAPTER> epochs=#<EPOCHS> erase=#<ERASE_IDENTITY> outcome=#<OUTCOME>", wake: "wake #<ADAPTER>", rollback: "rollback #<PREVIOUS_ADAPTER>" },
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
      steps: { train: "train #<EPOCH_FILE_NAME>", wake: "wake #<ADAPTER>", rollback: "rollback #<PREVIOUS_ADAPTER>", test: "test #<TEST_MODEL> #<TEST_TARGET>" },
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

describe("a genome's conversations are read whole, and every problem says where it is", () => {
  const example = (question: string, answer: string, thinking?: string) => ({
    messages: [
      { role: "user" as const, content: question },
      { role: "assistant" as const, content: answer, ...(thinking === undefined ? {} : { reasoning_content: thinking }) },
    ],
  })
  const said = (question: string, answer: string, ...meta: string[]) => [...meta, `mate:${question}`, `you:${answer}`]
  const genome = (segments: readonly unknown[], extra: Record<string, unknown> = {}) =>
    complete({
      format: Genome.FORMAT,
      name: "Elara",
      sections: [{ id: "talk", segments }],
      ...extra,
    })
  const examplesOf = (document: Record<string, unknown>) => {
    const read = Genome.sectionsRead(document, "Nancy")
    if (!read.ok) throw new Error(read.error)
    return read.value.sections[0]!.examples.map((each) => each.example)
  }
  const parsed = (source: string) => {
    const opened = Genome.parse(source)
    return opened.ok ? { ok: true } : opened
  }

  test("a key a genome does not know is refused where it is, naming the keys it knows", () => {
    for (const key of ["conversations", "memories", "identity", "memoryBudget", "personalityText", "agent_name"])
      expect(Genome.documentOf({ ...genome([said("q", "a")]), [key]: "x" })).toMatchObject({ ok: false, at: [key], error: expect.stringContaining(`${key} is not a setting here`) })
    expect(Genome.documentOf({ format: "something/1" })).toEqual({ ok: false, error: expect.stringContaining("not a NovaClaw genome"), at: ["format"] })
  })

  test("the system prompt trains with every segment that holds the system_prompt flag, and a segment may bring its own", () => {
    const system = "# Viscerals\n~calc <expression>~ computes arithmetic exactly."
    const examples = examplesOf(
      genome(
        [said("q1", "a1", "system_prompt"), said("Who are you?", "Elara."), said("q3", "a3", "system:Be brief."), said("q4", "a4", "note:plain", "system_prompt")],
        { system_prompt: system, description: "Nancy's companion" },
      ),
    )
    expect(examples.map((conversation) => conversation.system)).toEqual([system, undefined, "Be brief.", system])
    expect(JSON.parse(GenomeConversation.jsonl(examples).split("\n")[0]!).system).toContain("# Viscerals")
    expect(Genome.sectionsRead(genome([said("a", "b", "system_prompt", "system:own")]), "Nancy")).toMatchObject({
      ok: false,
      at: ["sections", 0, "segments", 0],
      error: expect.stringContaining("not both"),
    })
    const lines = GenomeConversation.readLines(`${JSON.stringify({ ...example("a", "b"), system_prompt: "Line prompt." })}\n`)
    expect(lines.ok && lines.examples[0]!.system).toBe("Line prompt.")
  })

  test("nothing is dropped quietly: every problem is refused with its line in the file", async () => {
    expect(Genome.sectionsRead(genome([said("a", "b"), ["mate:q", "assistant:no"]]), "Nancy")).toMatchObject({
      ok: false,
      at: ["sections", 0, "segments", 1, 1],
      error: expect.stringContaining('section talk: segment 2 element 2 "assistant:no" has no known tag'),
    })
    expect(Genome.sectionsRead(genome([["mate:q", "reason:dangling", "mate:again", "you:a"]]), "Nancy")).toMatchObject({
      ok: false,
      at: ["sections", 0, "segments", 0, 1],
      error: "section talk: segment 1: element 2: a reason comes right before the you: or call: it thinks toward",
    })
    expect(parsed(JSON.stringify([{ messages: [{ role: "user", content: "q" }] }]))).toEqual({
      ok: false,
      error: "line 1: conversation 1: this conversation has no assistant answer to learn from",
    })

    const folder = mkdtempSync(path.join(os.tmpdir(), "genome-"))
    try {
      const file = path.join(folder, "bad.genome.json")
      const source = JSON.stringify(genome([said("a", "b"), ["mate:q", "call:"]]), null, 2)
      writeFileSync(file, source)
      const line = source.split("\n").findIndex((text) => text.includes('"call:"')) + 1
      expect(await GenomeLink.linkFile(file)).toEqual({
        ok: false,
        error: `${file}: line ${line}: section talk: segment 2: element 2: a call names its tool, like call:websearch {"query": "news"}`,
      })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }

    expect(parsed('{\n  "format": "novaclaw.genome/2",\n  "sections": [\n    {"id": "a"}\n    {"id": "b"}\n  ]\n}')).toEqual({
      ok: false,
      error:
        "line 3: in the list sections, which begins on this line: found { on line 5 where , (another item follows) or ] (the list ends) was expected; a comma is probably missing at the end of line 4",
    })
    expect(parsed('{\n  "format": "x",\n  "name": "a\nb"\n}')).toEqual({
      ok: false,
      error: `line 1: in the file's top-level object, which begins on this line: the text that opens with " on line 3 reaches the end of that line; close it with ", or write a line break inside it as \\n`,
    })
    expect(parsed('{\n  "sections": [\n    {\n      "conversations": [\n        {"id": "a"},\n      ]\n    }\n  ]\n}')).toEqual({
      ok: false,
      error: "line 4: in the list sections[1].conversations, which begins on this line: line 5 has a comma right before the closing ] on line 6, and JSON allows none there; delete that comma",
    })
    expect(parsed('{\n  "a" 1\n}')).toEqual({
      ok: false,
      error: `line 1: in the file's top-level object, which begins on this line: found 1 on line 2 where : was expected after the name "a"`,
    })
    expect(parsed(`${JSON.stringify(example("a", "b"))}\n{broken\n`)).toEqual({
      ok: false,
      error: `line 2 is not valid JSON: in the file's top-level object, which begins on this line: found b on line 2 where a "quoted name" was expected`,
    })
    expect(parsed(`${JSON.stringify(example("a", "b"))}\n${JSON.stringify({ messages: [{ role: "tool", content: "x" }] })}\n`)).toEqual({
      ok: false,
      error: "line 2: this conversation has no assistant answer to learn from",
    })

    const gone = path.join(folder, "gone.json")
    expect(GenomeFiles.open(gone)).toEqual({ ok: false, error: `${gone} cannot be read on this machine` })
  })

  test("a conversation teaches real tool calls: the genome's tools reach every conversation that calls one", () => {
    const websearch = {
      type: "function" as const,
      function: { name: "websearch", description: "Search the web.", parameters: { type: "object", properties: { query: { type: "string" }, numResults: { type: "integer" } } } },
    }
    const segment = ["system_prompt", "mate:News?", "reason:Look it up.", 'call:websearch {"query":"news","numResults":3}', "tool:1. Headline", "you:The headline."]
    const [called, plain] = examplesOf(genome([segment, said("Hi", "Hello")], { tools: [websearch] }))
    expect(called!.tools).toEqual([websearch])
    expect(called!.messages[1]).toEqual({
      role: "assistant",
      content: "",
      reasoning_content: "Look it up.",
      tool_calls: [{ type: "function", function: { name: "websearch", arguments: { query: "news", numResults: 3 } } }],
    })
    expect(plain!.tools).toBeUndefined()
    expect(JSON.parse(GenomeConversation.jsonl([called!]).trim()).tools[0].function.name).toBe("websearch")

    expect(Genome.sectionsRead(genome([segment], { tools: [{ ...websearch, function: { ...websearch.function, name: "webfetch" } }] }), "Nancy")).toEqual({
      ok: false,
      at: ["sections", 0, "segments", 0, 3],
      error: "section talk: segment 1: it calls websearch, which its tools do not define",
    })
    expect(Genome.sectionsRead(genome([segment]), "Nancy")).toEqual({
      ok: false,
      at: ["sections", 0, "segments", 0, 3],
      error: "section talk: segment 1: it calls websearch, but no tools list defines it; add the tool's definition to the genome's tools, or a tooldef: to this segment",
    })
    const own = examplesOf(genome([["tooldef:" + JSON.stringify(websearch), ...segment.slice(1)]]))
    expect(own[0]!.tools).toEqual([websearch])
    expect(own[0]!.system).toBeUndefined()
    const muted = examplesOf(genome([["mate:q", "nolearn", 'call:websearch {"query":"x"}', "tool:r", "you:a"]]))
    expect(muted[0]!.messages[1]).toEqual({
      role: "assistant",
      content: "",
      learn: false,
      tool_calls: [{ type: "function", function: { name: "websearch", arguments: { query: "x" } } }],
    })
    expect(muted[0]!.tools).toBeUndefined()
    expect(GenomeSegment.segmentOf(called!.messages)).toEqual(segment.slice(1))
    const twice = [{ role: "user" as const, content: "q" }, { role: "assistant" as const, content: "", tool_calls: called!.messages[1]!.tool_calls }, { role: "assistant" as const, content: "", tool_calls: called!.messages[1]!.tool_calls }]
    const split = GenomeSegment.examplesOf([[...GenomeSegment.segmentOf(twice), "tool:r", "you:a"]], [websearch])
    expect(split.ok && split.examples[0]!.messages.slice(0, 3)).toEqual(twice)
    const unlearned = { messages: [{ role: "user", content: "q" }, { role: "assistant", content: "", learn: false, tool_calls: [{ function: { name: "visceral", arguments: { written: "~date~" } } }] }, { role: "tool", content: "r" }, { role: "assistant", content: "a" }] }
    expect(parsed(JSON.stringify([unlearned])).ok).toBe(true)
    const nameless = { messages: [{ role: "user", content: "q" }, { role: "assistant", content: "", tool_calls: [{ function: { arguments: {} } }] }] }
    expect(parsed(JSON.stringify([example("a", "b"), nameless]))).toEqual({ ok: false, error: "line 1: conversation 2: message 2: tool call 1 has no function name" })
    const notJson = { messages: [{ role: "user", content: "q" }, { role: "assistant", content: "", tool_calls: [{ function: { name: "websearch", arguments: "query=news" } }] }] }
    expect(parsed(JSON.stringify({ tools: [websearch], messages: notJson.messages }) + "\n")).toEqual({
      ok: false,
      error: expect.stringContaining("line 1: message 2: tool call 1 (websearch): its arguments are a string that is not JSON"),
    })
  })

  test("an epoch is measured against the usual sizes, and a strong narrow dose asks for rehearsal", () => {
    const talk = (index: number) => example(`q${index}`, `a${index}`, `t${index}`)
    const many = (count: number) => Array.from({ length: count }, (_, index) => talk(index))
    const levels = (check: ReturnType<typeof GenomeCheck.checked>) => check.warnings.map((warning) => warning.level)

    const tiny = GenomeCheck.checked(many(13), 2)
    expect({ conversations: tiny.conversations, thinking: tiny.thinking, passes: tiny.passes }).toEqual({ conversations: 13, thinking: 13, passes: 26 })
    expect(levels(tiny)).toEqual(["weak"])
    expect(levels(GenomeCheck.checked(many(120), 3))).toEqual(["info", "info"])
    expect(levels(GenomeCheck.checked(many(500), 3))).toEqual(["info"])
    expect(levels(GenomeCheck.checked(many(500), 6))).toEqual(["info", "strong"])
    expect(levels(GenomeCheck.checked(many(1200), 1))).toEqual(["strong"])

    const work = (index: number) => ({
      messages: [
        { role: "user" as const, content: `what is ${index} * 7?` },
        { role: "assistant" as const, content: "", tool_calls: [{ type: "function" as const, function: { name: "bash", arguments: { command: `echo $((${index} * 7))` } } }] },
        { role: "tool" as const, content: String(index * 7) },
        { role: "assistant" as const, content: `${index} * 7 = ${index * 7}` },
      ],
    })
    const rehearsed = GenomeCheck.checked([...many(900), ...Array.from({ length: 300 }, (_, index) => work(index))], 3)
    expect({ toolCalls: rehearsed.toolCalls, math: rehearsed.math }).toEqual({ toolCalls: 300, math: 300 })
    expect(levels(rehearsed)).toEqual([])
    expect(GenomeCheck.checked(many(1200), 1).warnings[0]!.text).toContain("0% call a tool, 0% have code and 0% have math")
    const dated = example("What happened on 2026-11-30 at 10:30?", "I searched news 2026-11-30.")
    expect(GenomeCheck.checked([dated, example("And 12 - 5?", "7.")], 1).math).toBe(1)
  })

  test("an ending most replies share is named as a habit in the making; one the harness writes is not, since training never learns it", () => {
    const signed = (index: number) => example(`q${index}`, `Answer ${index}. Talk soon!`)
    const varied = (index: number) => example(`v${index}`, `Reply number ${index}.`)
    const harness = (index: number) => example(`h${index}`, `Sending it now ~message whatsapp Bob \`hi ${index}\`~ Success.`)
    const set = [...Array.from({ length: 12 }, (_, index) => signed(index)), ...Array.from({ length: 60 }, (_, index) => varied(index)), ...Array.from({ length: 30 }, (_, index) => harness(index))]
    expect(GenomeCheck.repeatedEndings(set)).toEqual([{ ending: "Talk soon!", count: 12, of: 102 }])
    expect(GenomeCheck.checked(set, 1).warnings.find((warning) => warning.text.includes("Talk soon!"))?.text).toContain("ends 12 of 102 replies")
    expect(GenomeCheck.repeatedEndings(Array.from({ length: 4 }, (_, index) => signed(index)))).toEqual([])
  })

  test("a visceral handed to the shell is named, in every written form and as a native bash call; real commands and home paths are not", () => {
    const wrapped = [
      example("who is my family?", "~shell(~recall family~)~"),
      example("2^64?", "Checking. ~shell ~calc 2**64~"),
      example("time?", "~shell `~time~`~"),
      example("again", "Recall it.", "~shell(~recall family~)~"),
      {
        messages: [
          { role: "user" as const, content: "what is new?" },
          { role: "assistant" as const, content: "", tool_calls: [{ type: "function" as const, function: { name: "bash", arguments: { command: "~recent~" } } }] },
          { role: "tool" as const, content: "bash: ~recent: command not found" },
          { role: "assistant" as const, content: "Nothing new." },
        ],
      },
    ]
    const honest = [
      example("disk?", "~shell(du -sh ~/* | sort -h)~"),
      example("home?", "~shell `ls ~/train`~"),
      example("family?", "Here.", "~recall family~ Recalled `they live by the sea`."),
      example("user dir?", "~shell(ls ~nangl)~"),
    ]
    expect(GenomeCheck.shellWrappedViscerals(honest)).toEqual([])
    const found = GenomeCheck.shellWrappedViscerals([...wrapped, ...honest])
    expect(found).toEqual(["~shell(~recall family", "~shell ~calc 2**64", "~shell `~time", "bash ~recent~"])
    const warning = GenomeCheck.checked([...wrapped, ...honest], 1).warnings.find((each) => each.text.includes("visceral to bash"))
    expect(warning?.level).toBe("strong")
    expect(warning?.text).toContain('4 different shell calls hand a visceral to bash, such as "~shell(~recall family", "~shell ~calc 2**64", "~shell `~time"')
    expect(GenomeCheck.checked(honest, 1).warnings.some((each) => each.text.includes("visceral to bash"))).toBe(false)
  })

  test("a contact's message announced as a system note is named; real harness events are not", () => {
    const announced = [
      example("~system `a new contact wrote for the first time`~\n\nIt is me, new phone.", "Call me from the old number."),
      example("~system `a message arrived while you were idle`~", "Reading it."),
      example("~system `a new contact wrote for the first time`~", "Who?"),
    ]
    const harness = [
      example("~system `no operator activity for 24 h`~", "Quiet day."),
      example("~system `a background job ended`~", "Done."),
      example("~messenger signal anon_9931 `hi` first_contact~", "A stranger."),
    ]
    expect(GenomeCheck.systemSpokenMessages(harness)).toEqual([])
    expect(GenomeCheck.systemSpokenMessages([...announced, ...harness])).toEqual([
      "~system `a new contact wrote for the first time`~",
      "~system `a message arrived while you were idle`~",
    ])
    const warning = GenomeCheck.checked([...announced, ...harness], 1).warnings.find((each) => each.text.includes("system notes announce"))
    expect(warning?.level).toBe("strong")
    expect(warning?.text).toContain("first_contact")
    expect(GenomeCheck.checked(harness, 1).warnings.some((each) => each.text.includes("announce a message"))).toBe(false)
  })

  test("copies without thinking are added until the chosen share of the set answers with thinking off", () => {
    const thought = (index: number) => example(`q${index}`, `a${index}`, `t${index}`)
    const plain = (index: number) => example(`p${index}`, `b${index}`)
    const twelve = Array.from({ length: 12 }, (_, index) => thought(index))
    const mixed = GenomeConversation.mixedWithoutThinking(twelve, 20)
    expect(mixed.added).toBe(3)
    expect(mixed.examples).toHaveLength(15)
    expect(mixed.examples.slice(0, 12)).toEqual(twelve)
    expect(mixed.examples.slice(12)).toEqual([example("q0", "a0"), example("q4", "a4"), example("q8", "a8")])
    const unthinking = mixed.examples.filter((each) => each.messages.every((message) => message.reasoning_content === undefined)).length
    expect(unthinking / mixed.examples.length).toBe(0.2)

    expect(GenomeConversation.mixedWithoutThinking(twelve, 0)).toEqual({ examples: twelve, added: 0 })
    expect(GenomeConversation.mixedWithoutThinking([...twelve.slice(0, 8), plain(0), plain(1)], 20).added).toBe(0)
    expect(GenomeConversation.mixedWithoutThinking([...twelve.slice(0, 8), plain(0)], 25).added).toBe(2)
    expect(GenomeConversation.mixedWithoutThinking(twelve.slice(0, 2), 90).added).toBe(2)
    const called = { messages: [{ role: "user" as const, content: "q" }, { role: "assistant" as const, content: "", reasoning_content: "look", tool_calls: [{ type: "function" as const, function: { name: "websearch", arguments: { query: "x" } } }] }, { role: "tool" as const, content: "r" }, { role: "assistant" as const, content: "a" }], tools: [] }
    expect(GenomeConversation.mixedWithoutThinking([called], 50).examples[1]).toEqual({ ...called, messages: [called.messages[0], { role: "assistant", content: "", tool_calls: called.messages[1]!.tool_calls }, called.messages[2], called.messages[3]] })
  })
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
      const mod = path.join(box, "vllm_mod")
      expect(readdirSync(path.join(mod, "novaclaw_vllm_mod")).sort()).toEqual(["__init__.py", "check.py", "engine.py", "frontend.py", "hooks.py", "shares.py"])
      expect(readFileSync(path.join(mod, "novaclaw_vllm_mod-1.dist-info", "entry_points.txt"), "utf8")).toBe(
        "[vllm.general_plugins]\nnovaclaw = novaclaw_vllm_mod:register\n",
      )
      const common = readFileSync(path.join(box, "common.sh"), "utf8")
      expect(common).toContain('MOD="$HOME/.cache/huggingface/novaclaw/vllm-mod"')
      expect(common.indexOf("  install_mod\n")).toBeGreaterThan(common.indexOf("  stop_llm\n  install_mod"))
      for (const recipe of ["Qwen3.8-27B-Heretic-ARA-NVFP4-Base.yaml", "Qwen3.8-27B-Heretic-ARA-NVFP4-LoRA.yaml"])
        expect(readFileSync(path.join(box, recipe), "utf8")).toContain("  PYTHONPATH: /cache/huggingface/novaclaw/vllm-mod\n")
      const trainer = readFileSync(path.join(box, "train_lora.py"), "utf8")
      const shares = readFileSync(path.join(mod, "novaclaw_vllm_mod", "shares.py"), "utf8")
      for (const [written, read] of [
        ['GENE_PROBE_FORMAT = "novaclaw.geneprobe/1"', 'FORMAT = "novaclaw.geneprobe/1"'],
        ['GENE_PROBE_FEATURE = "lm_head_input"', 'FEATURE = "lm_head_input"'],
        ['GENE_PROBE_WEIGHTS = "geneprobe.safetensors"', 'PROBE_WEIGHTS = "geneprobe.safetensors"'],
        ['GENE_PROBE_FACTS = "geneprobe.json"', 'PROBE_FACTS = "geneprobe.json"'],
      ] as const) {
        expect(trainer).toContain(written)
        expect(shares).toContain(read)
      }
      const converter = readFileSync(path.join(box, "serve_adapter.py"), "utf8")
      for (const kept of ["genemap.json", "geneprobe.json", "geneprobe.safetensors"]) expect(converter).toContain(`"${kept}"`)
      expect(readFileSync(path.join(box, "train.sh"), "utf8")).toContain('--gene-map "$genemap"')
      expect(trainer).toContain("import geneprobe_base")
      const neutral = readFileSync(path.join(box, "geneprobe_base.py"), "utf8")
      expect(neutral).toContain('BASE_NAME = "_base"')
      expect(Genome.SECTION_ID.test("_base")).toBe(false)
      expect(readFileSync(path.join(box, "probe.sh"), "utf8")).toContain("--probe-only")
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
          mkdirSync(path.dirname(file), { recursive: true })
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

describe("a run outlives the computer that watches it: the GPU box keeps a step running, and the run picks it up again", () => {
  const story = (question: string, answer: string) => ({
    messages: [
      { role: "user", content: question },
      { role: "assistant", content: answer },
    ],
  })

  const nightly = (db: Parameters<typeof TrainStore.plans>[0], folder: string, steps: Record<string, string> = {}) =>
    Effect.gen(function* () {
      const parsed = Pipeline.parse("spark/fake", {
        steps: { prepare: "prepare #<RUN_KIND>", sleep: "sleep", train: "train #<EPOCH_FILE_NAME> #<ADAPTER> outcome=#<OUTCOME>", wake: "wake #<ADAPTER>", rollback: "rollback #<PREVIOUS_ADAPTER>", ...steps },
        values: { RELINK_SECONDS: "0", WAKE_RETRY_SECONDS: "0" },
        servedModel: "spark/#<ADAPTER>",
      })
      if (!parsed.ok) throw new Error(parsed.error)
      yield* TrainStore.savePipeline(db, parsed.pipeline, 0)
      const chosen = path.join(folder, "elara.genome.json")
      writeFileSync(chosen, genomeOf([story("Who are you?", "I'm Elara.")]), "utf8")
      yield* TrainStore.savePlan(db, { agent: "amelia", model: "spark/fake", enabled: true, adapter: "amelia-old", genomeFile: chosen, genomeHash: "before" }, 0)
      const begun = yield* TrainRun.begin({ db, now: () => at(11, 24, 23, 45) }, { agent: "amelia", kind: "nightly" })
      if (!("run" in begun)) throw new Error(begun.refused)
      return begun.run
    })

  it.effect("🔴 an instance that stopped mid-training picks the same run up at its step: same adapter, same epoch, no second prepare or sleep", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        const queued = yield* nightly(db, folder)
        const crashed = hostFor(db, folder, {})
        const crashing: TrainRun.Host = {
          ...crashed.host,
          exec: async (input) => {
            if (input.command.startsWith("train")) throw new Error("the laptop restarted")
            return crashed.host.exec(input)
          },
        }
        yield* TrainRun.perform(crashing, queued.id).pipe(Effect.ignore)
        yield* TrainStore.update(db, queued.id, { state: "running", step: "train" })
        const first = (yield* TrainStore.run(db, queued.id))!
        expect(first.adapter).toBeDefined()

        const resumed = yield* TrainStore.resumeInterrupted(db, at(11, 25, 8, 28))
        expect(resumed.map((run) => run.id)).toEqual([queued.id])
        const requeued = (yield* TrainStore.run(db, queued.id))!
        expect({ state: requeued.state, attempt: requeued.attempt }).toEqual({ state: "queued", attempt: 2 })

        const fake = hostFor(db, folder, {})
        const done = (yield* TrainRun.perform(fake.host, queued.id))!
        expect(done.state).toBe("succeeded")
        expect(done.adapter).toBe(first.adapter)
        expect(done.epoch).toBe(first.epoch)
        expect(fake.commands.map((command) => command.split(" ").slice(0, 3).join(" "))).toEqual([`train ${path.basename(first.epoch!)} ${first.adapter}`, `wake ${first.adapter}`])
        expect(done.log).toContain("[resume] picking")
        expect((yield* TrainStore.plan(db, "amelia"))?.adapter).toBe(first.adapter)
        expect((yield* TrainStore.plan(db, "amelia"))?.genomeHash).toBe("before")
        expect((yield* TrainStore.runs(db, "amelia", 10)).length).toBe(1)
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("🔴 a run interrupted too often fails with that reason instead of looping", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        const queued = yield* nightly(db, folder)
        yield* TrainStore.update(db, queued.id, { state: "running", step: "train" })
        for (let attempt = 1; attempt < TrainStore.MAX_ATTEMPTS; attempt++) {
          yield* TrainStore.resumeInterrupted(db, 1)
          yield* TrainStore.update(db, queued.id, { state: "running" })
        }
        yield* TrainStore.resumeInterrupted(db, 2)
        const gone = (yield* TrainStore.run(db, queued.id))!
        expect(gone.state).toBe("failed")
        expect(gone.message).toContain(`${TrainStore.MAX_ATTEMPTS} times`)
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("🔴 a lost connection to the GPU box connects again instead of failing the training", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        const queued = yield* nightly(db, folder)
        const fake = hostFor(db, folder, {})
        let trains = 0
        const flaky: TrainRun.Host = {
          ...fake.host,
          exec: async (input) => {
            if (input.command.startsWith("train") && ++trains === 1) {
              fake.commands.push(input.command)
              input.onLine('{"event":"progress","progress":0.3}')
              return { exitCode: TrainRun.LINK_LOST_EXIT, timedOut: false }
            }
            return fake.host.exec(input)
          },
        }
        const done = (yield* TrainRun.perform(flaky, queued.id))!
        expect(done.state).toBe("succeeded")
        expect(trains).toBe(2)
        expect(done.log).toContain("lost the connection to the GPU box")
        expect(fake.commands.filter((command) => command.startsWith("rollback"))).toEqual([])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  it.effect("🔴 a training step that stops reporting is stopped on the GPU box too, not left running there", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const folder = mkdtempSync(path.join(os.tmpdir(), "train-test-"))
      try {
        const queued = yield* nightly(db, folder, { abort: "abort #<RUN_ID> #<ADAPTER>" })
        const fake = hostFor(db, folder, {})
        const stuck: TrainRun.Host = {
          ...fake.host,
          exec: async (input) => {
            if (!input.command.startsWith("train")) return fake.host.exec(input)
            fake.commands.push(input.command)
            expect(input.stallMs).toBe(TrainRun.STALL_MINUTES * 60_000)
            expect(input.showsProgress?.('{"event": "progress", "step": 5, "progress": 0.01}')).toBe(true)
            input.onLine('{"event":"progress","progress":0.3}')
            return { exitCode: null, timedOut: true }
          },
        }
        const done = (yield* TrainRun.perform(stuck, queued.id))!
        expect(done.state).toBe("failed")
        expect(done.message).toContain(`reported no progress for ${TrainRun.STALL_MINUTES} minutes`)
        expect(fake.commands).toContain(`abort ${queued.id} ${done.adapter}`)
        expect(fake.commands.at(-1)).toBe("rollback amelia-old")
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }),
  )

  test("🔴 a step that keeps reporting progress is not cut off by its wall-clock limit, and one that goes quiet is", async () => {
    const { exec } = await import("@novaclaw/core/train/exec")
    const folder = mkdtempSync(path.join(os.tmpdir(), "train-exec-"))
    try {
      const run = (command: string) =>
        exec({
          command,
          cwd: folder,
          timeoutMs: 1500,
          stallMs: 1500,
          showsProgress: (line) => TrainRun.progressOf(line)?.progress !== undefined,
          signal: new AbortController().signal,
          onLine: () => undefined,
        })
      const beat = `printf '{"event":"progress","progress":0.1}\\n'`
      const steady = await run(`${beat}; sleep 1; ${beat}; sleep 1; ${beat}; sleep 1; ${beat}`)
      expect(steady).toEqual({ exitCode: 0, timedOut: false })
      const quiet = await run(`${beat}; sleep 6`)
      expect(quiet.timedOut).toBe(true)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }, 20_000)
})
