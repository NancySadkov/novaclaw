import { describe, expect, test } from "bun:test"
import { SelfTool } from "@novaclaw/core/tool/self"


describe("the lines a colleague reads about itself", () => {
  test("every line states the CONSEQUENCE, not the value", () => {
    const text = SelfTool.toModelOutput({
      title: "Bookkeeper",
      model: "spark-holo/holo3.1",
      pinnedModel: "spark-holo/holo3.1",
      canAddressColleagues: false,
      workingInOwnScratch: false,
    })
    expect(text).toContain("Bookkeeper")
    expect(text).toContain("spark-holo/holo3.1")
    expect(text).toContain("cannot address other colleagues")
  })

  test("no line promises a memory or an archive — there is none to search", () => {
    const text = SelfTool.toModelOutput({ title: "Bookkeeper", canAddressColleagues: true, workingInOwnScratch: false })
    expect(text).not.toMatch(/memor|archiv/i)
  })

  test("NAME and FOLDER are never repeated — they are in the system prompt", () => {
    const text = SelfTool.toModelOutput({
      title: "Bookkeeper",
      model: "m",
      canAddressColleagues: true,
      workingInOwnScratch: true,
    })
    expect(text).not.toContain("Your name")
    expect(text).toContain("own scratch folder")
    expect(text).not.toMatch(/[A-Za-z]:[\/]/)
  })

  test("an unpinned colleague is told the exact model resolved for this turn", () => {
    const text = SelfTool.toModelOutput({
      model: "Qwen3-Coder (spark/qwen3-coder-30b)",
      canAddressColleagues: false,
      workingInOwnScratch: false,
    })
    expect(text).toContain("Qwen3-Coder (spark/qwen3-coder-30b)")
    expect(text).toContain("no model pin")
    expect(text).toContain("current default model")
    expect(text).toContain("resolved for this turn")
  })

  test("a runtime fallback names both the running model and the different roster pin", () => {
    const text = SelfTool.toModelOutput({
      model: "local/qwen",
      pinnedModel: "local/llama",
      canAddressColleagues: false,
      workingInOwnScratch: false,
    })
    expect(text).toContain("currently think with local/qwen")
    expect(text).toContain("roster pins local/llama")
    expect(text).toContain("different model")
  })

  test("a step budget appears only when there is one", () => {
    const withBudget = SelfTool.toModelOutput({
      steps: 12,
      canAddressColleagues: false,
      workingInOwnScratch: false,
    })
    expect(withBudget).toContain("up to 12 steps")
    const without = SelfTool.toModelOutput({ canAddressColleagues: false, workingInOwnScratch: false })
    expect(without).not.toContain("steps")
  })

  test("appearance is part of the model-facing self description", () => {
    expect(
      SelfTool.toModelOutput({
        portraitGlyph: "🦊",
          canAddressColleagues: false,
        workingInOwnScratch: false,
      } as never),
    ).toContain("portrait is the glyph 🦊")
  })

  test("an uploaded portrait is a file part, while structured output can stay content-free", () => {
    const content = SelfTool.toModelContent({
      portrait: { mime: "image/png", data: "aW1hZ2U=", hash: "a".repeat(64) },
      canAddressColleagues: false,
      workingInOwnScratch: false,
    } as never)
    expect(content[1]).toEqual({ type: "file", data: "aW1hZ2U=", mime: "image/png", name: "your-portrait" })
  })
})
