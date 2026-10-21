import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const HERE = import.meta.dir
const selectModel = fs.readFileSync(path.join(HERE, "dialog-select-model.tsx"), "utf8")

describe("model picker routing", () => {
  test("the obsolete Manage-models dialog no longer exists", () => {
    expect(fs.existsSync(path.join(HERE, "dialog-manage-models.tsx"))).toBe(false)
  })

  test("nothing imports or renders it any more", () => {
    expect(selectModel).not.toContain("dialog-manage-models")
    expect(selectModel).not.toMatch(/<\s*[\w.]*DialogManageModels/)
  })

  test("both Manage-models handlers open the Models app", () => {
    const opens = selectModel.match(/navigate\("\/models"\)/g) ?? []
    expect(opens.length).toBeGreaterThanOrEqual(2)
    expect(selectModel).not.toContain('defaultTab="models"')
    const managers = selectModel.match(/const (handleManage|manage) = \(\) => \{/g) ?? []
    expect(managers.length).toBe(2)
  })

  test("an empty model list short-circuits to the add-model flow", () => {
    expect(selectModel).toContain("noModels()")
    expect(selectModel).toMatch(/if \(next && noModels\(\)\) \{[\s\S]{0,120}handleConnectProvider\(\)/)
    expect(selectModel).toMatch(/onMount\(\(\) => \{[\s\S]{0,220}openAddModel\(/)
  })

  test("emptiness is judged on models CONFIGURED, not models visible", () => {
    expect(selectModel).toMatch(/noModels = \(\) => \(props\.model \?\? local\.model\)\.list\(\)\.length === 0/)
  })
})

describe("model picker row shows the model, not its endpoint", () => {
  test("the row does not render provider.name", () => {
    expect(selectModel).not.toMatch(/\{\s*i\.provider\.name\s*\}/)
  })

  test("provider is still a SEARCH key, so typing a host narrows the list", () => {
    expect(selectModel).toMatch(/filterKeys=\{\[[^\]]*"provider\.name"/)
  })

  test("context renders from the declared limit, not only from a successful probe", () => {
    expect(selectModel).toMatch(/const context = \(\) => window\(\) \?\? i\.limit\?\.context/)
  })

  test("a declared context is distinguishable from a measured one", () => {
    expect(selectModel).toMatch(/data-measured=\{window\(\) === undefined \? "false" : "true"\}/)
    expect(selectModel).toMatch(/measured=\{window\(\) !== undefined\}/)
    const tooltip = fs.readFileSync(path.join(HERE, "model-tooltip.tsx"), "utf8")
    expect(tooltip).toContain("model.tooltip.context.measured")
  })

  test("the tooltip reads the probe through an ACCESSOR, so it is not stale on the first open", () => {
    expect(selectModel).toMatch(/const window = \(\) => probeResult\(item\.provider\.id, item\.id\)\?\.window/)
    expect(selectModel).not.toMatch(/const window = probeResult\(/)
    expect(selectModel).toMatch(/model=\{tooltipModel\(\)\}/)
  })
})

describe("add-model provider order", () => {
  const newModel = fs.readFileSync(path.join(HERE, "settings-v2", "dialog-new-model.tsx"), "utf8")

  test("Custom endpoint is rendered BEFORE the branded presets", () => {
    const custom = newModel.indexOf('data-action="new-model-custom"')
    const presets = newModel.indexOf("<For each={visiblePresets()}>")
    expect(custom).toBeGreaterThan(-1)
    expect(presets).toBeGreaterThan(-1)
    expect(custom).toBeLessThan(presets)
  })

  test("the usable dialog mounts before provider discovery settles", () => {
    expect(newModel).not.toContain("createResource")
    expect(newModel).toMatch(/onMount\(\(\) => \{[\s\S]{0,300}providerPresets\(/)
  })
})
