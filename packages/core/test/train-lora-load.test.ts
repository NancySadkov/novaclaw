import { describe, expect } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { Database } from "@novaclaw/core/database/database"
import { LoraPackage } from "@novaclaw/core/train/lora-package"
import * as TrainService from "@novaclaw/core/train/service"
import * as TrainStore from "@novaclaw/core/train/store"
import { testEffect } from "./lib/effect"

const it = testEffect(Database.layerFromPath(":memory:"))
const MODEL = "spark/qwen-fake"

const forward = (file: string) => file.replaceAll("\\", "/")

const setup = (db: TrainStore.Db) =>
  Effect.gen(function* () {
    const root = mkdtempSync(path.join(os.tmpdir(), "lora-load-"))
    const box = path.join(root, "box")
    const weights = Buffer.alloc(300_000).map((_, index) => (index * 7) % 256)
    mkdirSync(path.join(box, "serve-files", "parent-a"), { recursive: true })
    writeFileSync(path.join(box, "serve-files", "parent-a", "adapter_config.json"), '{"r":16}')
    writeFileSync(path.join(box, "serve-files", "parent-a", "adapter_model.safetensors"), weights)
    const unpack = path.join(root, "unpack.sh")
    writeFileSync(
      unpack,
      [
        'name="$1"',
        `box="${forward(box)}"`,
        '[ -e "$box/serve-files/$name" ] && { echo \'{"event":"failed","detail":"the box already keeps an adapter named \'"$name"\'"}\'; exit 1; }',
        'stage=$(mktemp -d)',
        'tar -xf - -C "$stage" || exit 1',
        'source=$(ls "$stage/serve-files")',
        'mv "$stage/serve-files/$source" "$box/serve-files/$name"',
        'rm -rf "$stage"',
      ].join("\n"),
    )
    yield* TrainStore.savePipeline(
      db,
      {
        model: MODEL,
        about: "",
        setup: "",
        template: "",
        values: {},
        servedModel: "",
        stepMinutes: {},
        steps: {
          train: "train",
          rollback: "rollback #<PREVIOUS_ADAPTER>",
          pack: `tar -cf - -C "${forward(box)}" "serve-files/#<ADAPTER>"`,
          unpack: `bash "${forward(unpack)}" "#<ADAPTER>"`,
        },
      },
      0,
    )
    const agents = yield* AgentConfigStore.Service
    yield* agents.setLayers("agt_parent", [{ name: "Parent" }])
    yield* agents.setLayers("agt_child", [{ name: "Child" }])
    yield* TrainStore.savePlan(db, { agent: "agt_parent", model: MODEL, enabled: true, adapter: "parent-a" }, 0)
    yield* TrainStore.savePlan(db, { agent: "agt_child", model: MODEL, enabled: true, adapter: "child-a" }, 0)
    const dataset = path.join(root, "parent-set.jsonl")
    writeFileSync(dataset, '{"messages":[{"role":"user","content":"hi"}]}\n')
    for (const [agent, adapter, kept] of [["agt_parent", "parent-a", dataset], ["agt_child", "child-a", undefined]] as const) {
      const run = yield* TrainStore.enqueue(db, { id: `tr_${adapter}`, agent, model: MODEL, kind: "nightly", started: 1, adapter })
      yield* TrainStore.update(db, run.id, { state: "succeeded", finished: 2, loss: 0.37, validationLoss: 1.24, epochs: 2, examples: 343, ...(kept === undefined ? {} : { dataset: kept }) })
    }
    return { root, box, weights }
  })

const withTrain = <A, E>(body: (train: TrainService.Interface, db: TrainStore.Db) => Effect.Effect<A, E, AgentConfigStore.Service>) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const layers = Layer.mergeAll(AgentConfigStore.layer, CatalogStore.layer).pipe(Layer.provide(Layer.succeed(Database.Service, { db } as never)))
    return yield* Effect.gen(function* () {
      const train = yield* TrainService.Service
      return yield* body(train, db)
    }).pipe(Effect.provide(TrainService.layer.pipe(Layer.provideMerge(layers))))
  })

const loadedOf = (db: TrainStore.Db, agent: string) =>
  TrainStore.adapters(db, agent).pipe(Effect.map((all) => all.map((adapter) => adapter.name).filter((name) => name.endsWith("-loaded"))))

describe("a colleague's LoRA is saved, and loaded onto another colleague", () => {
  it.effect("loading another colleague's adapter copies it on the box, records it with its training set, and serves the copy", () =>
    withTrain((train, db) =>
      Effect.gen(function* () {
        const { root, box, weights } = yield* setup(db)
        try {
          const pulled = yield* train.lever("agt_child", { kind: "load", adapter: "parent-a" })
          if (!pulled.ok) throw new Error(pulled.error)
          expect(pulled.message).toContain("Parent's parent-a")
          const [copy] = yield* loadedOf(db, "agt_child")
          expect(copy).toMatch(/^child-\d{8}-\d{4}-[a-z0-9]{4}-loaded$/)
          expect(readFileSync(path.join(box, "serve-files", copy!, "adapter_model.safetensors")).equals(weights)).toBe(true)
          expect(existsSync(path.join(box, "serve-files", "parent-a"))).toBe(true)
          const record = (yield* TrainStore.runs(db, "agt_child", 10)).find((run) => run.kind === "import")!
          expect(record).toMatchObject({ state: "succeeded", adapter: copy, previousAdapter: "child-a", loss: 0.37, epochs: 2, examples: 343 })
          expect(readFileSync(record.dataset!, "utf8")).toContain('"hi"')
          expect(pulled.run).toMatchObject({ kind: "restore", adapter: copy, state: "queued" })
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      }),
    ),
  )

  it.effect("a saved package loads onto another colleague; its manifest names the base model, the adapter and who trained it", () =>
    withTrain((train, db) =>
      Effect.gen(function* () {
        const { root, box, weights } = yield* setup(db)
        try {
          const exported = yield* train.exportLora("agt_parent", "parent-a")
          if (!exported.ok) throw new Error(exported.error)
          expect(exported.filename).toBe(`parent-a${LoraPackage.EXTENSION}`)
          const opened = yield* Effect.promise(() => LoraPackage.open(exported.file))
          if (!opened.ok) throw new Error(opened.error)
          expect(opened.manifest).toMatchObject({ adapter: "parent-a", model: MODEL, trainedBy: "Parent", loss: 0.37, examples: 343, dataset: "parent-set.jsonl" })
          const pulled = yield* train.loadLora("agt_child", { kind: "file", file: exported.file })
          if (!pulled.ok) throw new Error(pulled.error)
          expect(pulled.message).toContain("parent-a (trained by Parent) from a saved file")
          const [copy] = yield* loadedOf(db, "agt_child")
          expect(readFileSync(path.join(box, "serve-files", copy!, "adapter_model.safetensors")).equals(weights)).toBe(true)
          rmSync(exported.file, { force: true })
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      }),
    ),
  )

  it.effect("refuses its own adapter, a LoRA for another base model, a pipeline without unpack, and a damaged file, and leaves the box untouched", () =>
    withTrain((train, db) =>
      Effect.gen(function* () {
        const { root, box } = yield* setup(db)
        try {
          const own = yield* train.lever("agt_parent", { kind: "load", adapter: "parent-a" })
          expect(own.ok ? "" : own.error).toContain("already one of Parent's adapters")

          const exported = yield* train.exportLora("agt_parent", "parent-a")
          if (!exported.ok) throw new Error(exported.error)
          const stored = (yield* TrainStore.pipeline(db, MODEL))!
          yield* TrainStore.savePipeline(db, { ...stored, model: "spark/other" }, 1)
          yield* TrainStore.savePlan(db, { agent: "agt_child", model: "spark/other", enabled: true }, 1)
          const foreign = yield* train.loadLora("agt_child", { kind: "file", file: exported.file })
          expect(foreign.ok ? "" : foreign.error).toContain(`trained on ${MODEL}, and Child trains on spark/other`)

          const { unpack: _unpack, ...steps } = stored.steps
          yield* TrainStore.savePipeline(db, { ...stored, steps }, 2)
          yield* TrainStore.savePlan(db, { agent: "agt_child", model: MODEL, enabled: true }, 2)
          const noUnpack = yield* train.loadLora("agt_child", { kind: "file", file: exported.file })
          expect(noUnpack.ok ? "" : noUnpack.error).toContain("has no unpack step")

          yield* TrainStore.savePipeline(db, stored, 3)
          const damaged = path.join(root, "damaged.zip")
          writeFileSync(damaged, "not a zip")
          const broken = yield* train.loadLora("agt_child", { kind: "file", file: damaged })
          expect(broken.ok).toBe(false)

          expect(readdirSync(path.join(box, "serve-files"))).toEqual(["parent-a"])
          expect(yield* loadedOf(db, "agt_child")).toEqual([])
          rmSync(exported.file, { force: true })
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      }),
    ),
  )
})
