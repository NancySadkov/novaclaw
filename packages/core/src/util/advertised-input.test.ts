import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { AdvertisedInput } from "./advertised-input"
import { SessionComponentRegistry } from "../session/component-registry"

const Step = Schema.Struct({
  text: Schema.String,
  priority: Schema.optional(Schema.String),
  verdict: Schema.NullOr(Schema.String),
})

const run = (value: unknown) => Effect.runSync(Effect.result(AdvertisedInput.decode(Step)(value)))

describe("input decoded against the schema we advertise", () => {
  test("the advertised schema offers null for an optional field", () => {
    const rendered = JSON.stringify(Schema.toJsonSchemaDocument(Step).schema)
    expect(rendered).toContain('"priority":{"anyOf":[{"type":"string"},{"type":"null"}]}')
  })

  test("a null in an optional field is read as absent, a real null stays", () => {
    const decoded = run({ text: "write", priority: null, verdict: "ok" })
    expect(decoded._tag).toBe("Success")
    if (decoded._tag === "Success") expect(decoded.success).toEqual({ text: "write", verdict: "ok" })
    const kept = run({ text: "write", verdict: null })
    expect(kept._tag).toBe("Success")
    if (kept._tag === "Success") expect(kept.success).toEqual({ text: "write", verdict: null })
  })

  test("an optional null and a required null in the same call: only the optional one is dropped", () => {
    const both = run({ text: "write", priority: null, verdict: null })
    expect(both._tag).toBe("Success")
    if (both._tag === "Success") expect(both.success).toEqual({ text: "write", verdict: null })
    const List = Schema.Struct({ todos: Schema.Array(Step) })
    const nested = Effect.runSync(
      Effect.result(AdvertisedInput.decode(List)({ todos: [{ text: "a", priority: null, verdict: null }] })),
    )
    expect(nested._tag).toBe("Success")
  })

  test("a plan step written with priority null and verdict null is stored", () => {
    const step = { position: 0, text: "Write three blurbs", status: "done", priority: null, verdict: null }
    const decoded = Effect.runSync(Effect.result(AdvertisedInput.decode(SessionComponentRegistry.PlanStep)(step)))
    expect(decoded._tag).toBe("Success")
  })

  test("a wrong value still fails with the first error", () => {
    const failed = run({ text: 5, priority: null, verdict: null })
    expect(failed._tag).toBe("Failure")
  })
})
