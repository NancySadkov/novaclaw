import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { ConfigLocalRuntime } from "@novaclaw/core/config/local-runtime"
import { dict as en } from "@/i18n/en"
import { providerIDFromEndpoint } from "./dialog-new-model"


const HERE = import.meta.dir
const dialog = fs.readFileSync(path.join(HERE, "dialog-new-model.tsx"), "utf8")

const code = dialog.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "")

describe("Add-models — the local-runtime probe wiring", () => {
  test("the sweep runs on dialog open, not at import and not at boot", () => {
    expect(dialog).toContain("ConfigLocalRuntime.sweep({")
    const sweepAt = dialog.indexOf("ConfigLocalRuntime.sweep({")
    const componentAt = dialog.indexOf("export const DialogNewModel")
    expect(sweepAt).toBeGreaterThan(componentAt)
    expect(dialog).toMatch(/onMount\(\(\) => \{[\s\S]{0,1200}ConfigLocalRuntime\.sweep\(\{/)
    expect(code).not.toContain("createResource")
    expect(dialog).toContain("onCleanup(() => abort.abort())")
    expect(code).not.toContain("setInterval")
  })

  test("the probe goes through the server-side endpoint, never a browser fetch to localhost", () => {
    expect(dialog).toMatch(/probe: \(localCandidate\) =>\s*\n?\s*providerProbe\(props\.http, \{/)
    expect(code).not.toMatch(/fetch\(/)
    expect(code).not.toMatch(/localhost:\d{2,5}|127\.0\.0\.1|\[::1\]|http:\/\/localhost/)
  })

  test("only ADOPTABLE outcomes reach the screen — an unidentified port is never offered", () => {
    expect(dialog).toContain("ConfigLocalRuntime.excludeConfigured(result.adoptable, configuredURLs())")
    expect(code).not.toContain(".outcomes")
  })

  test("'couldn't check' is bound to ran===false, not to an empty result", () => {
    expect(dialog).toMatch(
      /localUnavailable = \(\) => \{[\s\S]{0,120}const result = localSweep\(\)[\s\S]{0,100}!result\.ran/,
    )
    expect(dialog).toMatch(/<Show when=\{localUnavailable\(\)\}>[\s\S]{0,200}settings\.models\.new\.local\.unavailable/)
  })

  test("the card asserts the ADDRESS and only hints at the runtime", () => {
    expect(dialog).toContain("{`localhost:${outcome.candidate.port}`}")
    expect(dialog).toMatch(/settings\.models\.new\.local\.usually", \{ runtime: outcome\.candidate\.usually \}/)
  })

  test("the sweep probes under a FREE provider id — probing under a taken one leaks its API key", () => {
    expect(dialog).toContain("providerID: freeProviderID(localCandidate.id)")
    expect(code).not.toMatch(/providerID: localCandidate\.id/)
    expect(dialog).toContain("ConfigLocalRuntime.uniqueProviderID(base, configuredIDs())")
    expect(dialog).toContain("providerID: freeProviderID(found.id)")
    expect(code).not.toMatch(/probe: \(localCandidate\)[\s\S]{0,400}apiKey/)
  })

  test("adopts the URL the probe actually used, not the line the user typed", () => {
    expect(dialog).toContain('if (r.baseURL && r.baseURL !== form.baseURL.trim()) setForm("baseURL", r.baseURL)')
  })

  test("every translation key this dialog uses exists in en.ts", () => {
    const keys = [...dialog.matchAll(/t\(\s*"([a-zA-Z0-9_.]+)"/g)].map((match) => match[1]!)
    expect(keys.length).toBeGreaterThan(10)
    const missing = [...new Set(keys)].filter((key) => !(key in en))
    expect(missing).toEqual([])
    for (const key of ["checking", "title", "models", "needsKey", "usually", "unavailable"])
      expect(`settings.models.new.local.${key}` in en, key).toBe(true)
  })
})

describe("Add-models — the default selection is the FIRST model, not the whole catalog", () => {
  test("🔴 a probe preselects exactly one model", () => {
    expect(dialog).toContain("const pickFirst = (models: readonly string[])")
    expect(dialog).toMatch(/pickFirst\(r\.models\)/)
    expect(code).not.toMatch(/for \(const id of r\.models\) setPicked\(id, true\)/)
    expect(code).not.toMatch(/for \(const id of outcome\.models\) setPicked\(id, true\)/)
  })

  test("the local sweep's adopt uses the same one-model default", () => {
    expect(dialog).toMatch(/pickFirst\(outcome\.models\)/)
  })

  test("a huge list is searchable and bulk-toggleable", () => {
    expect(dialog).toContain("visibleModels")
    expect(dialog).toContain("selectAllVisible")
    expect(dialog).toContain("clearPicked")
    expect(dialog).toContain('t("settings.models.new.filter")')
    expect(dialog).toContain('t("settings.models.new.selected"')
  })
})

describe("Add-models — the module the dialog imports is browser-safe", () => {
  test("`@novaclaw/core/config/local-runtime` loads under the app's conditions and pulls no node builtins", () => {
    expect(typeof ConfigLocalRuntime.sweep).toBe("function")
    const source = fs.readFileSync(
      path.join(HERE, "..", "..", "..", "..", "core", "src", "config", "local-runtime.ts"),
      "utf8",
    )
    expect(source).not.toMatch(/^import .*/m)
  })
})

describe("Add-models — safe limits for discovered models", () => {
  test("persists each model's advertised limits and falls back field by field", () => {
    expect(dialog).toContain("const limits = input.limits[id]")
    expect(dialog).toContain("context: limits?.context ?? ModelV2.DEFAULT_LIMIT.context")
    expect(dialog).toContain("output: limits?.output ?? ModelV2.DEFAULT_LIMIT.output")
    expect(dialog).not.toContain("context: result()?.window")
  })

  test("tells the user when either limit was not reported", () => {
    expect(dialog).toContain('t("settings.models.new.limits.contextOnly"')
    expect(dialog).toContain('t("settings.models.new.limits.outputOnly"')
    expect(dialog).toContain('t("settings.models.new.limits.unknown"')
    expect(dialog).toContain("{limitDescription(id)}")
  })
})

describe("Add-models — endpoint identity", () => {
  test("generates hidden config keys from serving URLs", () => {
    expect(providerIDFromEndpoint("https://llm.example:8443/v1/")).toBe("llm-example-8443-v1")
    expect(providerIDFromEndpoint("http://localhost:8080/v1")).toBe("localhost-8080-v1")
  })

  test("writes MODELS with their address, and never asks for an internal id or a display name", () => {
    expect(code).not.toContain('<Field field="providerID"')
    expect(code).not.toContain('<Field field="name"')
    expect(code).not.toContain("providers: {")
    expect(code).toContain("models: modelsObj")
    expect(code).toContain("url: input.baseURL")
    expect(code).toContain("providerIdForUrl(input.baseURL, input.ids[0] ?? providerID)")
  })
})

describe("Add-models — managed local model", () => {
  test("is a first-class Local Model choice, not a terminal instruction", () => {
    expect(dialog).toContain('data-action="new-model-local"')
    expect(dialog).toContain('setStep("local")')
    expect(dialog).toContain("localModelInstall(props.http")
    expect(dialog).not.toMatch(/powershell|llama-server\.exe|huggingface\.co/)
  })

  test("keeps the user informed while the instance-owned job runs", () => {
    expect(dialog).toContain("status().message")
    expect(dialog).toContain("status().detail")
    expect(dialog).toContain("status().preflight?.issues")
    expect(dialog).toContain("progress()")
    expect(dialog).toContain("localModelStatus(props.http")
    expect(dialog).toContain("if (!managed()) void refreshManaged()")
    expect(dialog).toContain('error() ?? t("settings.models.new.managed.checking")')
    expect(dialog).toContain(
      "if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))",
    )
  })

  test("registers the installed model without requiring the sidecar to stay loaded", () => {
    expect(dialog).toContain('status.stage === "installed" || status.stage === "ready"')
    expect(dialog).toContain('freeProviderID("local")')
    expect(dialog).toContain("baseURL: status.baseURL")
    expect(dialog).toContain("[status.modelID]: { context: status.context, output: status.output }")
    expect(dialog).toContain("serverSync().updateConfig")
  })

  test("exposes a real stop action while the instance-owned acquisition is busy", () => {
    expect(dialog).toContain("localModelStop(props.http")
    expect(dialog).toContain('t("settings.models.new.managed.cancel")')
    expect(dialog).toContain("managedBusy() && status().profileID === profile.id")
  })

  test("a DERIVED provider id is not held to the slug — the kernel files an endpoint under its HOST", () => {
    expect(code).not.toContain("PROVIDER_ID.test(effectiveProviderID())")
    expect(code).toContain('if (effectiveProviderID().trim() === "") return false')
    expect(code).toContain('return presetID() !== "custom" || typed === "" || PROVIDER_ID.test(typed)')
  })
})
