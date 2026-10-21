
import { Effect } from "effect"
import { FetchHttpClient, HttpClient } from "effect/unstable/http"
import { probeCapabilities, probeCompletion } from "../../src/server/routes/instance/httpapi/handlers/provider"

const BASE = process.env.PROBE_BASE ?? "http://127.0.0.1:11343/v1"
const MODEL = process.env.PROBE_MODEL ?? "qwen3.5-4b-q4-k-m"

const main = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient
  const input = { baseURL: BASE, modelID: MODEL, wire: "anthropic-messages" as const, headers: {} }

  const completion = yield* probeCompletion(client, input)
  console.log(`chat rung: ${completion.kind}${completion.kind === "failed" ? ` — ${completion.detail}` : ""}`)
  if (completion.kind !== "ok") {
    console.log("⛔ no completion, so the rungs are not asked. Is the sidecar running on", BASE, "?")
    return
  }

  const report = yield* probeCapabilities(client, { ...input, chat: { kind: "supported" } })
  for (const [rung, outcome] of Object.entries(report.outcomes)) {
    const detail = "detail" in outcome && outcome.detail ? ` — ${outcome.detail}` : ""
    const fault = "fault" in outcome && outcome.fault ? `/${outcome.fault}` : ""
    console.log(`  ${rung.padEnd(13)} ${outcome.kind}${fault}${detail}`)
  }
  console.log(`\nchoice: ${report.choice}  (${report.rationale ?? "no rationale"})`)
  console.log(`servedBy: ${report.servedBy ?? "(none reported — expected on this wire)"}`)
}).pipe(Effect.provide(FetchHttpClient.layer))

await Effect.runPromise(main)
