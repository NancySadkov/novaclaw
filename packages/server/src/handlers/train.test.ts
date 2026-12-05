import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import type { Train } from "@novaclaw/core/train"
import { TrainRunDetail, TrainStatus } from "@novaclaw/protocol/groups/train"
import { statusView, summaryOf } from "./train"

const run: Train.Store.Run = {
  id: "run_1",
  agent: "agent_1",
  model: "spark/qwen",
  kind: "nightly",
  state: "running",
  step: "train",
  progress: 0.42,
  loss: 1.3,
  adapter: "nova-2026-11-24",
  log: "epoch 1\nepoch 2\n",
  materials: [{ topic: "Symta", text: "a long manual" }],
  cancelRequested: false,
  attempt: 1,
  started: 1_764_000_000_000,
}

const status: Train.Status = {
  pipelines: [
    {
      pipeline: {
        model: "spark/qwen",
        about: "DGX Spark",
        setup: "a venv",
        template: "qwen3.8-27b-24gb",
        steps: { train: "train #<DATASET>", wake: "wake" },
        values: { HOST: "spark" },
        servedModel: "spark/#<AGENT_SLUG>",
        stepMinutes: { train: 600 },
      },
      health: { checked: 5, alive: false, detail: "failed: missing: sparkrun" },
    },
  ],
  plans: [{ agent: "agent_1", agentName: "Nova", model: "spark/qwen", enabled: true, sleepAt: "03:00", identity: { born: "2026-11-01" } }],
  active: run,
  queued: [{ ...run, id: "run_2", state: "queued", progress: 0 }],
  recent: [run, { ...run, id: "run_0", state: "failed", message: "train exited 1", finished: 1_764_000_100_000 }],
}

describe("the train status a client reads", () => {
  test("runs in the status carry neither the log nor the materials they learn from", () => {
    const view = statusView(status, [{ id: "qwen3.8-27b-24gb", title: "Qwen", about: "", setup: "", values: { HOST: "spark" } }])
    expect("log" in (view.active ?? {})).toBe(false)
    expect([...view.recent, ...view.queued].every((item) => !("log" in item) && !("materials" in item))).toBe(true)
    const { log: _log, materials: _materials, ...summary } = run
    expect(summaryOf(run)).toStrictEqual(summary)
  })

  test("the core status encodes through the protocol schema unchanged", () => {
    const view = statusView(status, [{ id: "qwen3.8-27b-24gb", title: "Qwen", about: "", setup: "", values: { HOST: "spark" } }])
    expect(Schema.encodeUnknownSync(TrainStatus)(view)).toEqual(view)
  })

  test("one run's detail keeps its log", () => {
    const { materials: _materials, ...detail } = run
    expect(Schema.encodeUnknownSync(TrainRunDetail)(detail)).toEqual(detail)
  })
})
