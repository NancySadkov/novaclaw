import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Schema } from "effect"
import { ConfigProvider } from "@novaclaw/core/config/provider"
import { dict as en } from "@/i18n/en"

const source = fs.readFileSync(path.join(import.meta.dir, "dialog-model-config.tsx"), "utf8")
const caller = fs.readFileSync(path.join(import.meta.dir, "models.tsx"), "utf8")
const page = fs.readFileSync(path.join(import.meta.dir, "..", "..", "pages", "model-settings.tsx"), "utf8")
const host = fs.readFileSync(path.join(import.meta.dir, "..", "..", "pages", "models.tsx"), "utf8")
describe("Model Configure — Provider", () => {
  test("shows the resolved API path, wire model ID, and friendly name", () => {
    expect(source).toContain('apiPath: init.url ?? storedApiUrl(init) ?? props.providerApi?.url ?? ""')
    expect(source).toContain("modelID: init.api?.id ?? props.apiModelID")
    expect(source).toContain("modelName: init.name ?? props.modelName")
    expect(source).toContain("value={form.apiPath}")
    expect(source).toContain("value={form.modelID}")
    expect(source).toContain("value={form.modelName}")
    expect(page).toContain("apiModelID={")
    expect(page).toContain("providerApi={")
    expect(caller).toContain("props.onConfigure?.(key)")
    expect(host).toContain("navigate(`/models/configure?")
  })

  test("saves the wire ID and name without renaming the stable catalog key", () => {
    expect(source).toContain("name: form.modelName.trim() || props.modelName")
    expect(source).toContain("const wireID = form.modelID.trim() || props.apiModelID")
    expect(source).toContain("? { id: wireID }")
    expect(source).toContain("[props.modelID]: model")
    expect(source).not.toContain("[form.modelID]: model")
    expect(source).toContain("const defaultRef = () => `${props.providerID}/${props.modelID}`")
    expect(source).toContain("updateConfig({ model: defaultRef() }")
  })

  test("keeps the complete API channel when changing its URL", () => {
    expect(source).toContain("url: apiPath,")
    expect(source).toContain("package:")
    const decoded = Schema.decodeUnknownSync(ConfigProvider.ModelEntry)({
      name: "Friendly model",
      url: "https://llm.example/v1",
      api: {
        type: "aisdk",
        package: "@ai-sdk/openai-compatible",
        url: "https://llm.example/v1",
        settings: { timeout: 30 },
      },
    })
    expect(decoded.url).toBe("https://llm.example/v1")
    expect(decoded.name).toBe("Friendly model")
    expect(
      decoded.api !== undefined &&
        "type" in decoded.api &&
        decoded.api.type === "aisdk" &&
        decoded.api.package,
    ).toBe("@ai-sdk/openai-compatible")
  })

  test("🔴 the connection name is GONE — field, helpers and copy — so it cannot creep back", () => {
    expect(source).not.toContain("providerName")
    expect(source).not.toContain("customProviderName")
    expect(source).not.toContain("defaultProviderName")
    expect("settings.models.config.providerName.name" in en).toBe(false)
    expect("settings.models.config.providerName.desc" in en).toBe(false)
    expect("settings.models.config.providerName.desc.more" in en).toBe(false)
  })

  test("has human labels for all provider fields", () => {
    for (const key of ["apiPath", "modelID", "modelName", "deviceConcurrency", "prefillTimeout"])
      for (const suffix of ["name", "desc"]) expect(`settings.models.config.${key}.${suffix}` in en).toBe(true)
  })

  test("stores concurrency on the model's own row, like all scheduler tuning", () => {
    expect(source).toContain("const ownKey = `${props.providerID}/${props.modelID}`")
    expect(source).toContain("{ concurrency: Math.max(1, Math.floor(concurrency)) }")
    expect(source).not.toContain("availableDeviceID(")
    expect(en["settings.models.config.section.identity"]).toBe("Provider")
  })

  test("🔴 a duplicate display name refuses the save instead of creating two models under one name", () => {
    expect(source).toContain("holderOfName(")
    expect(source).toContain("settings.models.config.duplicateName")
    expect(en["settings.models.config.duplicateName"]).toContain("unique")
  })

  test("🔴 ONE key row for the model's endpoint, and one endpoint field — not a second override", () => {
    expect(source).toContain("value={form.apiPath}")
    expect(source).toContain("endpointCredentialPatch({")
    expect(source).toContain("endpoint_credentials: endpointCredentials")
    expect(source).toContain('models: { [props.modelID]: model }')
    expect(source).toContain('const base = ["models", props.modelID]')
    expect(source).not.toContain("apiKeyOverride")
    expect(source).not.toContain("apiPathOverride")
    expect(source).not.toContain("delete body.apiKey")
    for (const key of ["apiPath"])
      for (const suffix of ["name", "desc"]) expect(`settings.models.config.${key}.${suffix}` in en).toBe(true)
    expect("settings.models.config.apiKeyOverride.name" in en).toBe(false)
    expect("settings.models.config.apiPathOverride.name" in en).toBe(false)
  })
})

describe("Model Configure — API type", () => {
  test("lists the API types and defaults to the provider's own channel", () => {
    expect(source).toContain(
      'const API_CHANNELS = ["@ai-sdk/openai-compatible", "@ai-sdk/openai", "@ai-sdk/anthropic"]',
    )
    expect(source).toContain("const API_TYPES: readonly ApiType[] = [INHERIT_CHANNEL, ...API_CHANNELS]")
    expect(source).toContain('data-action="settings-model-api-type"')
    expect(source).toContain("current={form.apiType}")
    for (const key of ["inherit", "openai", "openaiCompatible", "anthropic"])
      expect(typeof en[`settings.models.config.apiType.${key}` as keyof typeof en]).toBe("string")
    expect(en["settings.models.config.apiType.openai"]).toBe("OpenAI")
    expect(en["settings.models.config.apiType.desc.more"]).toContain("/responses")
  })

  test("🔴 a channel override is written onto the MODEL's api, and inherit removes it", () => {
    expect(source).toContain('type: "aisdk" as const')
    expect(source).toContain("package: form.apiType")
    expect(source).toContain('[...base, "api", "package"]')
    expect(source).toContain('[...base, "api", "type"]')
  })
})

describe("Model Configure — compact capability taxonomy", () => {
  test("puts modalities and limits in Capabilities and has no recovery or tool-channel section", () => {
    expect(source).toContain('data-settings-tab="identity"')
    expect(source).toContain('data-settings-tab="capabilities"')
    expect(source).toContain('data-settings-tab="scheduler"')
    expect(source).toContain("data-active-tab={tab()}")
    expect(source).not.toContain('{section("limits")}')
    expect(source).not.toContain('{section("modalities")}')
    expect(source).not.toContain('{section("reliability")}')
    expect(source).not.toContain('data-action="tool-channel-test"')
    expect(source).not.toContain('paramRow("retryAttempts")')
  })

  test("🔴 the Scheduler tab exposes the device cap, the minimum run window and the prefill ceiling", () => {
    expect(source).toContain("value={form.deviceConcurrency}")
    expect(source).toContain("value={form.minRunSeconds}")
    expect(source).toContain("value={form.prefillTimeoutSeconds}")
    expect(source).toContain("minRunMs")
    expect(source).toContain("prefillTimeoutMs")
    expect(source).toContain("const ownKey = `${props.providerID}/${props.modelID}`")
    expect(source).toContain("minRunMs === undefined && prefillTimeoutMs === undefined")
    expect(source).toContain('["devices", ownKey, "minRunMs"]')
    expect(source).toContain('["devices", ownKey, "prefillTimeoutMs"]')
    expect(source).toContain('[["devices", ownKey]]')
    expect(source).not.toContain('["devices", deviceID, "minRunMs"]')
    expect(source).not.toContain('["devices", deviceID, "prefillTimeoutMs"]')
    expect(en["settings.models.config.minRun.name"]).toContain("seconds")
    expect(en["settings.models.config.minRun.desc.more"]).toContain("prefills")
    expect(en["settings.models.config.prefillTimeout.name"]).toContain("seconds")
    expect(en["settings.models.config.prefillTimeout.desc.more"]).toContain("180")
  })

  test("the ordinary model Test negotiates and reports tool use", () => {
    expect(caller).toContain("capabilities: true")
    expect(caller).toContain("result.capabilities.choice")
    expect(en["settings.models.probe.tools.native"]).toBe("tools native")
  })
})

describe("Model Configure — thinking effort", () => {
  test("offers the effort list without an inert capability switch", () => {
    expect(source).toContain('const THINKING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]')
    expect(source).toContain('options={["", ...THINKING_EFFORTS]}')
    expect(source).not.toContain("form.reasoning")
    expect(source).toContain('data-action="settings-model-thinking-effort"')
  })

  test("round-trips through request.body.reasoning_effort, and unset CLEARS the key", () => {
    expect(source).toContain("reasoning_effort")
    expect(source).toContain("const value = bodyEffort(init)")
    expect(source).toContain("if (form.thinkingEffort) body.reasoning_effort = form.thinkingEffort")
    expect(source).toContain("else delete body.reasoning_effort")
  })

  test("every effort the list offers has a human label, and unset says whose default it is", () => {
    for (const effort of ["none", "minimal", "low", "medium", "high", "xhigh", "max"])
      expect(typeof en[`settings.models.config.thinkingEffort.value.${effort}` as keyof typeof en]).toBe("string")
    expect(en["settings.models.config.thinkingEffort.unset"]).toBe("Server default")
    expect(en["settings.models.config.thinkingEffort.desc.more"]).toContain("reasoning_effort")
    expect(en["settings.models.config.thinkingEffort.desc.more"]).toContain("Thinking budget")
  })
})
