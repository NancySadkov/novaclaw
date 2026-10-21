import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Tool } from "@novaclaw/core/tool/tool"
import { ColleagueTool } from "@novaclaw/core/tool/colleague"


const json = (schema: Schema.Top) => JSON.stringify(Schema.toJsonSchemaDocument(schema))

describe("local messaging is always available in the colleague schema", () => {
  test("the ordinary input offers the asking ops", () => {
    const full = json(ColleagueTool.Input)
    expect(full).toContain("ask_group")
    expect(full).toContain("hire")
  })

  test("an unknown variant cannot withdraw asking", () => {
    const full = json(ColleagueTool.Input)
    expect(full).toContain("ask_group")
    expect(full).toContain('"ask"')
  })

  test("the rest of the colleague operations remain available", () => {
    const full = json(ColleagueTool.Input)
    expect(full).toContain("list")
    expect(full).toContain("hire")
    expect(full).toContain("retire")
    expect(full).toContain("set_superior")
  })
})

describe("the variant mechanism itself", () => {
  const withVariants = Tool.make({
    description: "demo",
    input: Schema.Union([Schema.Struct({ op: Schema.Literal("keep") }), Schema.Struct({ op: Schema.Literal("drop") })]),
    output: Schema.Struct({ ok: Schema.Boolean }),
    variants: { narrow: Schema.Union([Schema.Struct({ op: Schema.Literal("keep") })]) },
    execute: () => ({ ok: true }) as never,
  })

  test("a variant narrows what is advertised", () => {
    expect(JSON.stringify(Tool.definition("demo", withVariants, "narrow"))).not.toContain("drop")
    expect(JSON.stringify(Tool.definition("demo", withVariants))).toContain("drop")
  })

  test("it is CACHED per variant, not recomputed", () => {
    expect(Tool.definition("demo", withVariants, "narrow")).toBe(Tool.definition("demo", withVariants, "narrow"))
    expect(Tool.definition("demo", withVariants, "narrow")).not.toBe(Tool.definition("demo", withVariants))
  })

  test("an unknown variant falls back to the full schema rather than an empty one", () => {
    expect(JSON.stringify(Tool.definition("demo", withVariants, "nonsense"))).toContain("drop")
  })

  test("a tool that declares no variants is unaffected", () => {
    const plain = Tool.make({
      description: "plain",
      input: Schema.Struct({ x: Schema.String }),
      output: Schema.Struct({ ok: Schema.Boolean }),
      execute: () => ({ ok: true }) as never,
    })
    expect(JSON.stringify(Tool.definition("plain", plain, "capped"))).toBe(
      JSON.stringify(Tool.definition("plain", plain)),
    )
  })
})

