import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import { ConfigProviderPreset } from "@novaclaw/core/config/provider-preset"


describe("ConfigProviderPreset", () => {
  const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"])
  const isLocal = (host: string) =>
    LOCAL_HOSTS.has(host) ||
    host.endsWith(".local") ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)

  it("🔴 ships NO public-cloud destination and NO commercial key link", () => {
    for (const [id, preset] of Object.entries(ConfigProviderPreset.BUILTINS)) {
      expect(
        preset.keyURL,
        `built-in preset "${id}" links the user to buy an API key. NovaClaw does not ship a paid-API path (AGENTS.md, design principle 4).`,
      ).toBeUndefined()
      if (preset.baseURL === undefined) continue
      const host = new URL(preset.baseURL).hostname
      expect(
        isLocal(host),
        `built-in preset "${id}" points the session data plane at ${host}. A built-in is a first-party offer, and the data plane never egresses (AGENTS.md, design principle 4).`,
      ).toBe(true)
    }
  })

  it("the ratchet's own screen rejects a public host and accepts a local one", () => {
    expect(isLocal(new URL("https://api.openai.com/v1").hostname)).toBe(false)
    expect(isLocal(new URL("https://api.z.ai/api/paas/v4").hostname)).toBe(false)
    expect(isLocal(new URL("http://localhost:8000/v1").hostname)).toBe(true)
    expect(isLocal(new URL("http://10.0.0.5:8000/v1").hostname)).toBe(true)
    expect(isLocal(new URL("http://spark.local:8020/v1").hostname)).toBe(true)
  })

  it("effective() with no overrides returns the builtins", () => {
    expect(ConfigProviderPreset.effective()).toEqual(ConfigProviderPreset.BUILTINS)
    expect(ConfigProviderPreset.effective({})).toEqual(ConfigProviderPreset.BUILTINS)
  })

  it("merges an override field-wise: a baseURL fix keeps the rest of the entry", () => {
    const seeded = ConfigProviderPreset.Info.make({
      name: "Spark",
      keyURL: "http://10.0.0.5:8000/keys",
      baseURL: "http://10.0.0.5:8000/v1",
      api: "@ai-sdk/openai-compatible" as const,
      authStyle: "bearer" as const,
    })
    ConfigProviderPreset.BUILTINS["lan"] = seeded
    try {
      const merged = ConfigProviderPreset.effective({
        lan: ConfigProviderPreset.Info.make({ baseURL: "http://10.0.0.9:8000/v1" }),
      })
      expect(merged.lan?.baseURL).toBe("http://10.0.0.9:8000/v1")
      expect(merged.lan?.name).toBe("Spark")
      expect(merged.lan?.keyURL).toBe("http://10.0.0.5:8000/keys")
      expect(merged.lan?.api).toBe("@ai-sdk/openai-compatible")
      expect(merged.lan?.authStyle).toBe("bearer")
    } finally {
      delete ConfigProviderPreset.BUILTINS["lan"]
    }
    expect(Object.keys(ConfigProviderPreset.BUILTINS)).not.toContain("lan")
  })

  it("adds unknown ids as new presets and carries hidden through", () => {
    const merged = ConfigProviderPreset.effective({
      myproxy: ConfigProviderPreset.Info.make({ name: "My proxy", baseURL: "http://10.0.0.5:8000/v1" }),
      myproxy2: ConfigProviderPreset.Info.make({ name: "Second proxy", hidden: true }),
    })
    expect(merged.myproxy?.name).toBe("My proxy")
    expect(merged.myproxy?.baseURL).toBe("http://10.0.0.5:8000/v1")
    expect(merged.myproxy2?.hidden).toBe(true)
    expect(merged.myproxy2?.name).toBe("Second proxy")
  })

  it("decodes a sparse config fragment and rejects an out-of-set API channel", () => {
    const decoded = Schema.decodeUnknownSync(ConfigProviderPreset.Info)({ baseURL: "https://x.example/v1" })
    expect(decoded.baseURL).toBe("https://x.example/v1")
    expect(decoded.name).toBeUndefined()
    expect(() => Schema.decodeUnknownSync(ConfigProviderPreset.Info)({ api: "@ai-sdk/some-vendor" })).toThrow()
  })
})
