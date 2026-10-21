import { afterEach, describe, expect, test } from "bun:test"
import { ModelHealth } from "@novaclaw/core/session/runner/model-health"
import { healthyAlternative } from "@novaclaw/core/session/runner/model"
import { isModelMissing } from "@novaclaw/llm"


const m = (id: string) => ({ providerID: "p", id })
const all = () => true
const same = (a: { id: string }, b: { id: string }) => a.id === b.id

afterEach(() => {
  ModelHealth.reset()
})

describe("an endpoint that says it does not have the model", () => {
  test("🔴 is recognised from the provider's own words", () => {
    expect(
      isModelMissing('Provider request failed with HTTP 404: {"message":"The model `holo3.1` does not exist."}'),
    ).toBe(true)
    expect(isModelMissing("model gpt-9 not found")).toBe(true)
    expect(isModelMissing("no such model")).toBe(true)
  })

  test("CONTROL — an ordinary fault is not read as a missing model", () => {
    expect(isModelMissing("connect ECONNREFUSED 192.168.178.40:8010")).toBe(false)
    expect(isModelMissing("HTTP 400: temperature must be between 0 and 2")).toBe(false)
    expect(isModelMissing("HTTP 404: requested file was not found")).toBe(false)
  })

  test("🔴 counts IMMEDIATELY — one answer, no threshold, no window", () => {
    const at = 1_000
    ModelHealth.failed(m("gone"), at)
    expect(ModelHealth.sick(m("gone"), at)).toBe(false)

    ModelHealth.retired(m("gone"))
    expect(ModelHealth.sick(m("gone"), at)).toBe(true)
    expect(ModelHealth.isRetired(m("gone"))).toBe(true)
  })

  test("does not age out of the window the way a flaky turn does", () => {
    ModelHealth.retired(m("gone"))
    expect(ModelHealth.sick(m("gone"), ModelHealth.WINDOW_MS * 10)).toBe(true)
  })

  test("a turn that WORKS on it un-retires it — the endpoint served, so the fact is over", () => {
    ModelHealth.retired(m("gone"))
    ModelHealth.succeeded(m("gone"))
    expect(ModelHealth.isRetired(m("gone"))).toBe(false)
    expect(ModelHealth.sick(m("gone"), 1_000)).toBe(false)
  })

  test("retiring one model says nothing about another", () => {
    ModelHealth.retired(m("gone"))
    expect(ModelHealth.sick(m("other"), 1_000)).toBe(false)
  })
})

describe("the invariant: one available model is enough", () => {
  test("🔴 a retired model is replaced whenever anything else can serve", () => {
    const at = 1_000
    ModelHealth.retired(m("gone"))
    const chosen = healthyAlternative({
      selected: m("gone"),
      fallback: m("gone"), // the instance default is the dead one too — the nastier case
      available: [m("gone"), m("works")],
      supported: all,
      sick: (entry) => ModelHealth.sick(entry, at),
      same,
    })
    expect(chosen).toEqual(m("works"))
  })

  test("it never routes onto another model that is also gone", () => {
    const at = 1_000
    ModelHealth.retired(m("gone"))
    ModelHealth.retired(m("also-gone"))
    const chosen = healthyAlternative({
      selected: m("gone"),
      fallback: m("also-gone"),
      available: [m("gone"), m("also-gone"), m("works")],
      supported: all,
      sick: (entry) => ModelHealth.sick(entry, at),
      same,
    })
    expect(chosen).toEqual(m("works"))
  })

  test("CONTROL — with nothing else available it stays put and reports the real error", () => {
    const at = 1_000
    ModelHealth.retired(m("gone"))
    expect(
      healthyAlternative({
        selected: m("gone"),
        fallback: m("gone"),
        available: [m("gone")],
        supported: all,
        sick: (entry) => ModelHealth.sick(entry, at),
        same,
      }),
    ).toBeUndefined()
  })

  test("CONTROL — an available model this session cannot USE is not a destination", () => {
    const at = 1_000
    ModelHealth.retired(m("gone"))
    expect(
      healthyAlternative({
        selected: m("gone"),
        fallback: undefined,
        available: [m("gone"), m("text-only")],
        supported: (entry) => entry.id !== "text-only",
        sick: (entry) => ModelHealth.sick(entry, at),
        same,
      }),
    ).toBeUndefined()
  })
})
