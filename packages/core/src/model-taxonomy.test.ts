import { describe, expect, test } from "bun:test"
import { ModelV2 } from "./model"
import { ModelTaxonomy } from "./model-taxonomy"
import { ProviderV2 } from "./provider"


const model = (id: string, taxonomy?: ModelV2.Taxonomy): ModelV2.Info =>
  ModelV2.Info.make({
    id: ModelV2.ID.make(id),
    providerID: ProviderV2.ID.make("p"),
    name: id,
    api: { id: ModelV2.ID.make(id), type: "native", settings: {} },
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    request: { headers: {}, body: {} },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: { context: 100, output: 20 },
    ...(taxonomy === undefined ? {} : { taxonomy }),
  })

describe("the class a model is rated as", () => {
  test("an unrated model IS Usual — the default, not a missing value", () => {
    expect(ModelTaxonomy.of({ taxonomy: undefined })).toBe("usual")
    expect(ModelTaxonomy.of({ taxonomy: "fast" })).toBe("fast")
    expect(ModelTaxonomy.of({ taxonomy: "smart" })).toBe("smart")
  })

  test("label is the human word for each classification", () => {
    expect(ModelTaxonomy.label("smart")).toBe("Smart")
    expect(ModelTaxonomy.label("usual")).toBe("Usual")
    expect(ModelTaxonomy.label("fast")).toBe("Fast")
    expect(ModelTaxonomy.label("special")).toBe("Special")
  })
})

describe("satisfies — capability is a floor", () => {
  test("the class or above can serve the request", () => {
    expect(ModelTaxonomy.satisfies("smart", "smart")).toBe(true)
    expect(ModelTaxonomy.satisfies("smart", "usual")).toBe(true)
    expect(ModelTaxonomy.satisfies("smart", "fast")).toBe(true)
    expect(ModelTaxonomy.satisfies("usual", "usual")).toBe(true)
    expect(ModelTaxonomy.satisfies("usual", "fast")).toBe(true)
  })

  test("beneath the request cannot, at every rung", () => {
    expect(ModelTaxonomy.satisfies("usual", "smart")).toBe(false)
    expect(ModelTaxonomy.satisfies("fast", "smart")).toBe(false)
    expect(ModelTaxonomy.satisfies("fast", "usual")).toBe(false)
  })
})

describe("fit — exact first, then above, then the shortfall", () => {
  test("an exact match outranks both directions", () => {
    expect(ModelTaxonomy.fit("usual", "usual")).toBeGreaterThan(ModelTaxonomy.fit("smart", "usual"))
    expect(ModelTaxonomy.fit("usual", "usual")).toBeGreaterThan(ModelTaxonomy.fit("fast", "usual"))
  })

  test("over-provisioned is better than under-provisioned, and the nearer is better", () => {
    expect(ModelTaxonomy.fit("usual", "fast")).toBeGreaterThan(ModelTaxonomy.fit("smart", "fast"))
    expect(ModelTaxonomy.fit("usual", "fast")).toBeGreaterThan(ModelTaxonomy.fit("fast", "usual"))
    expect(ModelTaxonomy.fit("smart", "usual")).toBeGreaterThan(ModelTaxonomy.fit("fast", "usual"))
  })
})

describe("requestModel — the general 'give me a model for this job'", () => {
  const pool = [model("s", "smart"), model("u", "usual"), model("f", "fast"), model("x", "special"), model("none")]

  test("an undefined request asks nothing, so every AUTO-SELECTABLE candidate is adequate", () => {
    expect(ModelTaxonomy.requestModel({ taxonomy: undefined, available: pool }).map((m) => String(m.id))).toEqual([
      "s",
      "u",
      "f",
      "none",
    ])
  })

  test("a class request returns only what can serve it, unrated models included as Usual", () => {
    const ids = (taxonomy: ModelV2.Requirement | undefined) =>
      ModelTaxonomy.requestModel({ taxonomy, available: pool }).map((m) => String(m.id))
    expect(ids("smart")).toEqual(["s"])
    expect(ids("usual")).toEqual(["s", "u", "none"])
    expect(ids("fast")).toEqual(["s", "u", "f", "none"])
  })

  test("an EMPTY pool is a real answer the caller must handle, not a crash", () => {
    expect(ModelTaxonomy.requestModel({ taxonomy: "smart", available: [model("f", "fast")] })).toEqual([])
  })
})

describe("special — UNRANKED, not a low rank", () => {
  test("it has no rank at all, which is the owner's word for it", () => {
    expect(ModelTaxonomy.rankOf({ taxonomy: "special" })).toBeUndefined()
    for (const rank of ["smart", "usual", "fast"] as const) expect(ModelTaxonomy.rankOf({ taxonomy: rank })).toBe(rank)
    expect(ModelTaxonomy.rankOf({ taxonomy: undefined })).toBe("usual")
  })

  test("the rank order only knows the three ranks", () => {
    expect(ModelTaxonomy.rank("fast")).toBeLessThan(ModelTaxonomy.rank("usual"))
    expect(ModelTaxonomy.rank("usual")).toBeLessThan(ModelTaxonomy.rank("smart"))
    expect(ModelTaxonomy.RANKS).toEqual(["smart", "usual", "fast"])
    expect(ModelTaxonomy.RANKS).not.toContain("special")
  })

  test("it satisfies NOTHING, at every rung", () => {
    for (const want of ["smart", "usual", "fast"] as const) {
      const have = ModelTaxonomy.rankOf({ taxonomy: "special" })
      expect(have === undefined, `special must have no rank to compare against ${want}`).toBe(true)
    }
  })

  test("`fitOf` answers -Infinity for it, so a sort stays total without inventing a rank", () => {
    for (const want of ["smart", "usual", "fast"] as const) {
      const special = ModelTaxonomy.fitOf({ taxonomy: "special" }, want)
      expect(special).toBe(Number.NEGATIVE_INFINITY)
      for (const have of ["smart", "usual", "fast"] as const)
        expect(special, `special vs ${have} for a ${want} request`).toBeLessThan(ModelTaxonomy.fit(have, want))
    }
  })

  test("autoSelectable is false for special alone, and it is what every pool asks", () => {
    expect(ModelTaxonomy.autoSelectable({ taxonomy: "special" })).toBe(false)
    for (const taxonomy of ["smart", "usual", "fast"] as const)
      expect(ModelTaxonomy.autoSelectable({ taxonomy })).toBe(true)
    expect(ModelTaxonomy.autoSelectable({ taxonomy: undefined })).toBe(true)
  })

  test("`of` never materialises special from an absent classification", () => {
    expect(ModelTaxonomy.of({ taxonomy: undefined })).toBe("usual")
    expect(ModelTaxonomy.of({ taxonomy: "special" })).toBe("special")
  })
})
