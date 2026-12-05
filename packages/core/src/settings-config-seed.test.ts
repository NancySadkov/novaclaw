import { describe, expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { Config } from "./config"
import { settingsInfoFromStore, settingsKeys } from "./settings-config-seed"


const DECODE_OPTIONS = { errors: "all", onExcessProperty: "ignore", propertyOrder: "original" } as const

const wholeDocumentDecode = (values: Record<string, unknown>) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Config.Info, DECODE_OPTIONS)(values))

const VALID: Record<string, unknown> = {
  model_order: ["spark-holo/holo3.1"],
  officer_order: ["theron", "aris"],
  expertise: "normal",
  folder_bookmarks: ["/home/nancy/code"],
  instances: [{ name: "spark", url: "http://127.0.0.1:4097" }],
  server: {},
  snapshots: false,
  novagarb: { enabled: true, url: "http://192.168.1.20:7862", token: "abc" },
  compaction: { everyToolCalls: 40, prompt: "Summarize the work so far." },
  emotionDictionary: { custom: [{ word: "being watched" }] },
  watcher: {},
  formatter: {},
  attachments: {},
  log: { level: "info", retention_days: 30, subsystems: { mcp: "debug" } },
  trash: { retention_days: 30 },
  tool_output: {},
  tool_routing: { rules: [{ provider: "qwen", tools: { edit: true, write: false } }] },
  resource_pressure: { warning: { memory_used_fraction: 0.75 }, floor: { disk_free_bytes: 512 * 1024 * 1024 } },
  mcp: {},
  capability_services: {
    parser: {
      capabilities: ["parse"],
      transport: { type: "streamable-http", url: "http://127.0.0.1:4310/mcp" },
      locality: "local",
      resources: { estimated_resident_bytes: 256 * 1024 * 1024, estimated_peak_bytes: 512 * 1024 * 1024 },
    },
  },
  computer: { display: ":99" },
  community: { consented: true },
  provider_capability: {
    "spark-holo/holo3.1": {
      choice: "native",
      rationale: "a well-formed native tool call",
      measuredAt: 1,
      fingerprint: "f",
    },
  },
  provider_media_limit: { "spark-holo/holo3.1": 3 },
  provider_reasoning_efforts: { "spark-holo/holo3.1": ["minimal", "low"] },
  provider_repetition_floor: { "https://gateway.example/v1": true },
  provider_session_affinity: { "https://gateway.example/v1": "x-session-id" },
  provider_route_profile: {
    '["spark-holo","holo3.1","http://127.0.0.1:8010/v1","openai-chat","openai-chat"]': {
      promptRatios: [1.02, 1.08],
      promptResidualRatios: [0.99, 1.01],
      imagePatchPixels: 32,
      prefixCacheRetentionTokens: 130_000,
      servedBy: "process-a",
    },
  },
  provider_recovery: {
    "spark-holo/holo3.1": { failures: 2, next: 20_000 },
  },
  provider_connection: { stall_timeout_ms: 800_000 },
  harness_drives: { children: true, imageShortcut: true },
  offline: true,
  storage: { max_database_mib: 2048, prune_interval_hours: 3 },
  web_search: { timeoutMs: 8000 },
  tool_policy: { "acme.no-secrets": { enabled: false } },
  provider_presets: {},
  local_model_catalog: {},
  devices: { spark: { endpoints: ["http://192.168.178.40:8010"] } },
  experimental: {},
  max_officers: 8,
  provider_unsupported_parameters: { "spark-holo/holo3.1": ["top_k"] },
  scheduler_slice_book: { "spark|ses_a": 1200 },
  interactive_priority: false,
}

const present = (info: Config.Info | undefined, key: string) =>
  (info as unknown as Record<string, unknown> | undefined)?.[key] !== undefined

describe("settingsInfoFromStore — per-key fallback (B5)", () => {
  test("an empty snapshot yields no document and nothing skipped", () => {
    expect(settingsInfoFromStore({})).toEqual({ skipped: [] })
    expect(settingsInfoFromStore({ agents: { build: { description: "x" } } })).toEqual({ skipped: [] })
  })

  test("an all-valid snapshot decodes every settings key, with nothing skipped", () => {
    expect(Object.keys(VALID).sort()).toEqual([...settingsKeys()].sort())

    const { info, skipped } = settingsInfoFromStore({ ...VALID, ignored_unknown_key: 1 })
    expect(skipped).toEqual([])
    for (const key of settingsKeys()) expect(present(info, key)).toBe(true)
    expect(wholeDocumentDecode({ ...VALID })).toBeDefined()
  })

  test("one bad key is dropped and NAMED; every sibling still applies", () => {
    const input = { ...VALID, mcp: "not-a-valid-mcp-config" }

    expect(wholeDocumentDecode(input)).toBeUndefined()

    const { info, skipped } = settingsInfoFromStore(input)
    expect(info).toBeDefined()
    expect(present(info, "mcp")).toBe(false)
    for (const key of settingsKeys()) if (key !== "mcp") expect(present(info, key)).toBe(true)
    expect(info?.offline).toBe(true)
    expect(info?.snapshots).toBe(false)

    expect(skipped.map((entry) => entry.key)).toEqual(["mcp"])
    expect(skipped[0]?.source).toBe("settings store")
    expect(skipped[0]?.reason.length).toBeGreaterThan(0)
  })

  test("an all-bad snapshot yields no document and names every key — never a silent empty", () => {
    const input = { mcp: "nope", watcher: 7 }
    expect(wholeDocumentDecode(input)).toBeUndefined()

    const { info, skipped } = settingsInfoFromStore(input)
    expect(info).toBeUndefined()
    expect(skipped.map((entry) => entry.key).sort()).toEqual(["mcp", "watcher"])
    expect(skipped.every((entry) => entry.reason.length > 0)).toBe(true)
  })
})
