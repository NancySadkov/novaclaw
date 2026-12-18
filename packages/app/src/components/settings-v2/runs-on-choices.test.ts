import { describe, expect, test } from "bun:test"
import { configureHref, currentChoice, runsOnChoices } from "./runs-on-choices"

const view = {
  ok: true,
  base: "spark:8010/qwen",
  current: "spark:8010/qwen",
  served: [
    { model: "spark:8010/amelia-sakdov", name: "amelia-sakdov", owner: "amelia", ownerName: "Amelia" },
    { model: "spark:8010/ariadne", name: "ariadne", owner: "ariadne", ownerName: "Ariadne" },
    { model: "spark:8010/probe", name: "probe" },
  ],
  kept: [{ adapter: "old-night", trained: 5 }],
  canAssign: true,
}

describe("a colleague runs on the base model unless someone picks a LoRA for it", () => {
  test("the base model comes first, the colleague's own LoRA next, then everyone else's by name, then kept adapters", () => {
    expect(runsOnChoices(view, "ariadne").map((choice) => choice.key)).toEqual([
      "base:spark:8010/qwen",
      "served:spark:8010/ariadne",
      "served:spark:8010/amelia-sakdov",
      "served:spark:8010/probe",
      "adapter:old-night",
    ])
  })

  test("the current pick is found by model; a model off this box shows as other; kept adapters are offered only when assignable", () => {
    expect(currentChoice(runsOnChoices(view, "ariadne"), "spark:8010/qwen")?.kind).toBe("base")
    expect(currentChoice(runsOnChoices({ ...view, current: "spark:8010/amelia-sakdov" }, "ariadne"), "spark:8010/amelia-sakdov")?.key).toBe(
      "served:spark:8010/amelia-sakdov",
    )
    const elsewhere = runsOnChoices({ ...view, current: "deepseek/chat" }, "ariadne")
    expect(elsewhere.at(-1)).toEqual({ key: "other:deepseek/chat", kind: "other", model: "deepseek/chat" })
    expect(runsOnChoices({ ...view, canAssign: false }, "ariadne").some((choice) => choice.kind === "adapter")).toBe(false)
    expect(runsOnChoices({ ok: false, error: "no box" }, "ariadne")).toEqual([])
  })
})

test("Configure opens the settings of the model the colleague runs on, and comes back to the Genome tab", () => {
  const href = configureHref("192.168.1.105:8010/elara", "/officer/agt_1?tab=genome")
  const query = new URLSearchParams(href.slice(href.indexOf("?") + 1))
  expect(href.startsWith("/models/configure?")).toBe(true)
  expect(query.get("providerID")).toBe("192.168.1.105:8010")
  expect(query.get("modelID")).toBe("elara")
  expect(query.get("returnTo")).toBe("/officer/agt_1?tab=genome")
})
