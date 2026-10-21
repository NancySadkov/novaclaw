import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { dict as en } from "@/i18n/en"

const tab = fs.readFileSync(path.join(import.meta.dir, "models.tsx"), "utf8")
const context = fs.readFileSync(path.join(import.meta.dir, "..", "..", "context", "models.tsx"), "utf8")
const dialog = fs.readFileSync(path.join(import.meta.dir, "dialog-model-config.tsx"), "utf8")
const styles = fs.readFileSync(path.join(import.meta.dir, "settings-v2.css"), "utf8")

describe("Models tab — enablement is a server fact, not a browser preference", () => {
  test("🔴 the switch reads and writes ENABLEMENT, not picker visibility", () => {
    expect(tab).toContain("checked={models.enabled(key)}")
    expect(tab).toContain(".setEnabled(key, checked)")
    expect(tab).not.toContain("models.setVisibility(key, checked)")
  })

  test("🔴 the write is a config write of `disabled`, and the catalog is refetched after it", () => {
    expect(context).toContain("updateConfig({")
    expect(context).toContain("disabled: on ? false : true")
    expect(context).toContain("models: { [model.modelID]")
    expect(context).toContain("refetchProviders()")
    expect(context).toContain("...entry,")
  })

  test("🔴 a switched-off model leaves the picker, because offering it would be a lie", () => {
    expect(context).toContain("if (disabledInConfig(model)) return false")
    const at = context.indexOf("if (disabledInConfig(model)) return false")
    const preference = context.indexOf("const state = visibility().get(key)")
    expect(at).toBeGreaterThan(-1)
    expect(preference).toBeGreaterThan(at)
  })

  test("the two stores stay separate: visibility is still a client preference for the picker", () => {
    expect(context).toContain("setVisibility")
    expect(context).toContain('update(model, state ? "show" : "hide")')
  })

  test("the switch says what it did, including that agents now resolve something else", () => {
    expect(en["settings.models.enable.toast.on"]).toContain("{{model}}")
    expect(en["settings.models.enable.toast.off"]).toContain("{{model}}")
    expect(en["settings.models.enable.toast.failed"]).toContain("{{error}}")
  })

  test("🔴 a clone mints a display name no model already uses", () => {
    expect(tab).toContain("uniqueName(takenNames(models)")
    expect(tab).toContain("`${name} (copy)`")
  })
})

describe("Model Configure — the default model finally has a writer", () => {
  test("🔴 Make Default writes config's `model` key, which is the instance default", () => {
    expect(dialog).toContain("updateConfig({ model:")
    expect(dialog).toContain("const defaultRef = () => `${props.providerID}/${props.modelID}`")
    expect(dialog).toContain("updateConfig({ model: defaultRef() }")
    expect(dialog).toContain("refetchProviders()")
    expect(dialog).toContain("disabled={isDefault()}")
    expect(en["settings.models.config.default.make"]).toBeTruthy()
    expect(en["settings.models.config.default.isDefault"]).toBeTruthy()
    expect(en["settings.models.config.toast.defaultSet"]).toContain("{{model}}")
  })
})

describe("A switched-off model is not a resolution anywhere", () => {
  const local = fs.readFileSync(path.join(import.meta.dir, "..", "..", "context", "local.tsx"), "utf8")
  const ctxTab = fs.readFileSync(path.join(import.meta.dir, "..", "session", "session-context-tab.tsx"), "utf8")
  const officerDialog = fs.readFileSync(path.join(import.meta.dir, "..", "officer-settings-screen.tsx"), "utf8")

  test("the composer's resolution chain rejects a switched-off model", () => {
    expect(local).toContain("models.enabled(model)")
  })

  test("the context indicator names the model that will run, not the switched-off one", () => {
    expect(ctxTab).toContain("models.enabled({ providerID: historical.providerID, modelID: historical.id })")
  })

  test("the officer's model picker does not offer a switched-off model", () => {
    expect(officerDialog).toContain("models.list().filter((item) => models.enabled({ providerID: item.provider.id, modelID: item.id }))")
  })
})

describe("Models tab — quiet overview, details on demand", () => {
  test("moves measured quality and prefix diagnostics into Configure and keeps endpoint URLs out of the list", () => {
    expect(tab).not.toContain("<DialogModelTier")
    expect(dialog).toContain("settings.models.config.taxonomy.name")
    expect(dialog).toContain("prefixCacheEnabled")
    expect(tab).toContain("<DialogModelStats")
    expect(tab).toContain("description={modelProviderLabel(props.item.provider.name)}")
    expect(tab).toContain("return /^https?:\\/\\//i.test")
  })

  test("the model name is the legible drag target, with a roomy one-line control bar", () => {
    expect(tab).toContain('class="settings-v2-models-drag-target"')
    expect(tab).not.toContain('name="dot-grid"')
    expect(en["settings.models.order.hint"]).toContain("model name")
    expect(styles).toContain("@container (min-width: 46rem)")
    expect(styles).toMatch(/\.settings-v2-models-row-controls\s*\{\s*flex-wrap: nowrap;/)
  })

  test("🔴 a long probe detail cannot collapse the model name", () => {
    expect(styles).toMatch(
      /\.settings-v2-models \[data-slot="settings-v2-row-control"\]\s*\{\s*min-width: 0;\s*flex-shrink: 1;/,
    )
    expect(styles).toMatch(/\.settings-v2-models-row-actions\s*\{[^}]*flex: 0 1 auto;[^}]*align-items: stretch;/)
    expect(styles).toMatch(/\.settings-v2-models-probe-result\s*\{[^}]*align-self: stretch;/)
  })
})
