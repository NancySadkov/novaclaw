import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { CatalogSeed } from "@novaclaw/core/catalog-seed"
import { Config } from "@novaclaw/core/config"


const decode = Schema.decodeUnknownSync(Config.Info)

const URL_A = "http://192.168.178.40:8000/v1"
const URL_B = "https://api.other.test/v1"

describe("providerIdForUrl", () => {
  test("uses the URL host (no slash → addressing stays intact)", () => {
    expect(CatalogSeed.providerIdForUrl(URL_A, "m")).toBe("192.168.178.40:8000")
    expect(CatalogSeed.providerIdForUrl(URL_B, "m")).toBe("api.other.test")
    expect(CatalogSeed.providerIdForUrl(URL_A, "m")).not.toContain("/")
  })
  test("falls back to the model id for a missing or malformed url", () => {
    expect(CatalogSeed.providerIdForUrl(undefined, "solo")).toBe("solo")
    expect(CatalogSeed.providerIdForUrl("not a url", "solo")).toBe("solo")
  })
})

describe("groupsFromModels", () => {
  test("groups entries by endpoint host and synthesizes an endpoint from a bare url", () => {
    const groups = CatalogSeed.groupsFromModels({
      qwen: { name: "Qwen", url: URL_A, taxonomy: "fast", request: { body: { temperature: 0.7 } } },
      "qwen-fp8": { name: "Qwen FP8", url: URL_A },
      other: { name: "Other", url: URL_B },
    })
    expect(groups).toEqual({
      "192.168.178.40:8000": {
        api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL_A },
        models: {
          qwen: { name: "Qwen", taxonomy: "fast", request: { body: { temperature: 0.7 } } },
          "qwen-fp8": { name: "Qwen FP8" },
        },
      },
      "api.other.test": {
        api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL_B },
        models: { other: { name: "Other" } },
      },
    })
  })

  test("an entry's own channel rides its fragment, so one gateway serves two wires", () => {
    const groups = CatalogSeed.groupsFromModels({
      chat: { url: "https://gw.test/v1" },
      responses: {
        url: "https://gw.test/v1",
        api: { type: "aisdk", package: "@ai-sdk/openai", url: "https://gw.test/v1" },
      },
    })
    expect(Object.keys(groups)).toEqual(["gw.test"])
    expect(groups["gw.test"]!.api).toEqual({
      type: "aisdk",
      package: "@ai-sdk/openai-compatible",
      url: "https://gw.test/v1",
    })
    expect((groups["gw.test"]!.models as Record<string, unknown>)["responses"]).toEqual({
      api: { type: "aisdk", package: "@ai-sdk/openai", url: "https://gw.test/v1" },
    })
  })

  test("an endpoint's name and env land on the GROUP, not on one of its models", () => {
    const groups = CatalogSeed.groupsFromModels({
      a: { url: URL_B, endpointName: "Vendor", env: ["VENDOR_KEY"] },
      b: { url: URL_B, env: ["VENDOR_ALT"] },
    })
    expect(groups["api.other.test"]!.name).toBe("Vendor")
    expect(groups["api.other.test"]!.env).toEqual(["VENDOR_KEY", "VENDOR_ALT"])
    expect((groups["api.other.test"]!.models as Record<string, unknown>)["a"]).toEqual({})
  })

  test("a url-less entry becomes its own endpoint rather than joining someone else's", () => {
    const groups = CatalogSeed.groupsFromModels({ solo: { name: "Solo" } })
    expect(Object.keys(groups)).toEqual(["solo"])
    expect(groups["solo"]!.api).toBeUndefined()
  })

  test("no models means no groups — never an invented empty endpoint", () => {
    expect(CatalogSeed.groupsFromModels(undefined)).toEqual({})
    expect(CatalogSeed.groupsFromModels({})).toEqual({})
  })
})

describe("modelsFromGroups", () => {
  test("a url-only entry round-trips BYTE-STABLE, without a channel nobody chose", () => {
    const models = { qwen: { name: "Qwen", url: URL_A } }
    expect(CatalogSeed.modelsFromGroups(CatalogSeed.groupsFromModels(models))).toEqual(models)
  })

  test("a non-default channel is emitted on the entry, because nothing may be inherited", () => {
    const groups = {
      "api.other.test": {
        api: { type: "aisdk", package: "@ai-sdk/anthropic", url: URL_B },
        name: "Vendor",
        env: ["VENDOR_KEY"],
        models: { m: { name: "M" } },
      },
    }
    expect(CatalogSeed.modelsFromGroups(groups)).toEqual({
      m: {
        name: "M",
        url: URL_B,
        api: { type: "aisdk", package: "@ai-sdk/anthropic", url: URL_B },
        endpointName: "Vendor",
        env: ["VENDOR_KEY"],
      },
    })
  })

  test("a model's own api wins over its endpoint's, field by field", () => {
    const groups = {
      "gw.test": {
        api: {
          type: "aisdk",
          package: "@ai-sdk/openai-compatible",
          url: "https://gw.test/v1",
          settings: { compatibility: "strict" },
        },
        models: { m: { api: { type: "aisdk", package: "@ai-sdk/openai", url: "https://gw.test/v1" } } },
      },
    }
    expect(CatalogSeed.modelsFromGroups(groups)["m"]!.api).toEqual({
      type: "aisdk",
      package: "@ai-sdk/openai",
      url: "https://gw.test/v1",
      settings: { compatibility: "strict" },
    })
  })

  test("THE ROUND TRIP HOLDS for a realistic authored entry", () => {
    const authored = {
      qwen: {
        name: "Qwen",
        url: URL_A,
        taxonomy: "fast",
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        request: { body: { temperature: 0.7, top_p: 0.8 } },
        variants: [{ id: "high", body: { reasoning_effort: "high" } }],
        limit: { context: 262144, output: 32768 },
      },
      other: { name: "Other", url: URL_B, disabled: true },
    }
    expect(CatalogSeed.modelsFromGroups(CatalogSeed.groupsFromModels(authored))).toEqual(authored)
  })
})

describe("derivedDefaultRef", () => {
  const models = { qwen: { url: URL_A } }

  test("re-keys a bare model id, and passes an already-derived ref through", () => {
    expect(CatalogSeed.derivedDefaultRef(models, "qwen")).toBe("192.168.178.40:8000/qwen")
    expect(CatalogSeed.derivedDefaultRef(models, "192.168.178.40:8000/qwen")).toBe("192.168.178.40:8000/qwen")
    expect(CatalogSeed.derivedDefaultRef(models, undefined)).toBeUndefined()
  })

  test("an unknown id is left ALONE rather than pointed at an endpoint that does not exist", () => {
    expect(CatalogSeed.derivedDefaultRef({}, "gone")).toBe("gone")
  })
})

describe("a document is decoded all-or-nothing", () => {
  test("one malformed model costs the WHOLE document, not just itself", () => {
    const good = Schema.decodeUnknownOption(Config.Info)({ models: { good: { url: URL_B } } })
    expect(good._tag, "the control must decode, or this test proves nothing").toBe("Some")

    const mixed = Schema.decodeUnknownOption(Config.Info)({
      models: { good: { url: URL_B }, bad: { api: 42 } },
    })
    expect(mixed._tag).toBe("None")
  })
})
