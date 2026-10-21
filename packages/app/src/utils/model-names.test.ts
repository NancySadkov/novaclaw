import { describe, expect, test } from "bun:test"
import { endpointPeerClaims, foldName, holderOfName, takenNames, uniqueName } from "./model-names"

const catalog = {
  qwen: { name: "Qwen 3.8" },
  copy: { name: "Qwen 3.8 (copy)" },
  same: { name: "Qwen 3.8" },
  unnamed: {},
  blank: { name: "  " },
}

describe("holderOfName", () => {
  test("finds a holder anywhere in the catalog — uniqueness is global, not per endpoint", () => {
    expect(holderOfName(catalog, { modelID: "qwen" }, "Qwen 3.8")).toEqual({ modelID: "same" })
  })

  test("ignores case and surrounding space, and skips the entry being saved", () => {
    expect(holderOfName(catalog, { modelID: "fresh" }, "  qwen 3.8 ")).toEqual({ modelID: "qwen" })
    expect(holderOfName(catalog, { modelID: "qwen" }, "Qwen 3.8")).toEqual({ modelID: "same" })
    expect(holderOfName(catalog, { modelID: "copy" }, "qwen 3.8 (copy)")).toBeUndefined()
  })

  test("unnamed, blank and missing entries hold nothing, and a blank want is free", () => {
    expect(holderOfName(catalog, { modelID: "y" }, "No Such Model")).toBeUndefined()
    expect(holderOfName(catalog, { modelID: "y" }, "   ")).toBeUndefined()
    expect(holderOfName(undefined, { modelID: "y" }, "Qwen 3.8")).toBeUndefined()
  })
})

describe("uniqueName", () => {
  test("a free base is returned unchanged", () => {
    expect(uniqueName(takenNames(catalog), "Brand New")).toBe("Brand New")
  })

  test("a taken base takes the first free numbered suffix", () => {
    const taken = takenNames(catalog)
    expect(uniqueName(taken, "Qwen 3.8 (copy)")).toBe("Qwen 3.8 (copy) (2)")
    const grown = new Set([...taken, "qwen 3.8 (copy) (2)"])
    expect(uniqueName(grown, "Qwen 3.8 (copy)")).toBe("Qwen 3.8 (copy) (3)")
  })
})

describe("endpointPeerClaims", () => {
  const models = {
    qwen: { name: "Qwen", url: "http://192.168.178.40:8010/v1" },
    vip: { name: "VIP", url: "http://192.168.178.40:8010/v1" },
    bare: { url: "http://192.168.178.40:8010/v1" },
    cloud: { name: "Cloud", url: "https://cloud.example/v1" },
  }
  const call = (
    devices: Record<string, { endpoints?: string[]; concurrency?: unknown }>,
    self = { modelID: "vip" },
  ) => endpointPeerClaims({ models, devices, self, url: "http://192.168.178.40:8010/v1" })

  test("lists same-endpoint siblings with effective slots, self excluded, sorted", () => {
    expect(call({ "spark-device": { endpoints: ["http://192.168.178.40:8010"], concurrency: 1 } })).toEqual([
      { name: "bare", slots: 1 },
      { name: "Qwen", slots: 1 },
    ])
  })

  test("an own row wins over the shared row, and unset means default", () => {
    expect(
      call({
        "spark-device": { endpoints: ["http://192.168.178.40:8010"], concurrency: 1 },
        "192.168.178.40:8010/qwen": { endpoints: [], concurrency: 5 },
      }),
    ).toEqual([
      { name: "bare", slots: 1 },
      { name: "Qwen", slots: 5 },
    ])
    expect(call({})).toEqual([
      { name: "bare", slots: undefined },
      { name: "Qwen", slots: undefined },
    ])
  })

  test("other endpoints and bad urls contribute nothing", () => {
    expect(endpointPeerClaims({ models, devices: {}, self: { modelID: "vip" }, url: "not a url" })).toEqual([])
    expect(
      endpointPeerClaims({
        models,
        devices: {},
        self: { modelID: "cloud" },
        url: "https://cloud.example/v1",
      }),
    ).toEqual([])
  })

  test("a model whose endpoint differs is not a peer of the one asked about", () => {
    const moved = {
      qwen: { name: "Qwen", url: "http://192.168.178.40:8010/v1" },
      vip: { name: "VIP", url: "http://192.168.178.40:8011/v1" },
    }
    expect(
      endpointPeerClaims({ models: moved, devices: {}, self: { modelID: "qwen" }, url: "http://192.168.178.40:8010/v1" }),
    ).toEqual([])
    expect(
      endpointPeerClaims({ models: moved, devices: {}, self: { modelID: "qwen" }, url: "http://192.168.178.40:8011/v1" }),
    ).toEqual([{ name: "VIP", slots: undefined }])
  })
})
