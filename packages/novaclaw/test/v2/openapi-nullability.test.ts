import { describe, expect, test } from "bun:test"
import { OpenApi } from "effect/unstable/httpapi"
import { NovaClawHttpApi } from "../../src/server/routes/instance/httpapi/api"
import { PublicApi } from "../../src/server/routes/instance/httpapi/public"


type Schema = {
  $ref?: string
  additionalProperties?: Schema | boolean
  allOf?: Schema[]
  anyOf?: Schema[]
  items?: Schema
  oneOf?: Schema[]
  properties?: Record<string, Schema>
  required?: string[]
  type?: string
}

type Operation = {
  requestBody?: { content?: Record<string, { schema?: Schema }> }
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>
}

type Document = {
  components?: { schemas?: Record<string, Schema> }
  paths?: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>
}

const METHODS = ["get", "post", "put", "delete", "patch"] as const

const STREAMED_RESPONSES = new Set(["GET /event 200", "GET /global/event 200", "GET /api/event 200"])
const STREAMED_PAYLOADS = ["Event", "GlobalEvent", "V2Event"] as const

const raw = structuredClone(OpenApi.fromApi(NovaClawHttpApi)) as unknown as Document
const published = OpenApi.fromApi(PublicApi) as unknown as Document

function options(schema: Schema | undefined): Schema[] | undefined {
  return (schema?.anyOf ?? schema?.oneOf)?.flatMap((item) => options(item) ?? [item])
}

function nullArms(schema: Schema | undefined): number {
  const unwrapped = schema?.allOf?.length === 1 ? { ...schema, ...schema.allOf[0], allOf: undefined } : schema
  return options(unwrapped)?.filter((item) => item.type === "null").length ?? 0
}

function nullableCoordinates(document: Document, meaningfulOnly: boolean): Set<string> {
  const found = new Set<string>()
  const schemas = document.components?.schemas ?? {}
  const walked = new WeakMap<object, Set<string>>()

  function visit(schema: Schema | undefined, where: string, meaningful: boolean, refs: ReadonlySet<string>) {
    if (!schema || typeof schema !== "object") return
    if (schema.$ref) {
      const name = schema.$ref.replace("#/components/schemas/", "")
      if (refs.has(name)) return
      visit(schemas[name], where, meaningful, new Set([...refs, name]))
      return
    }
    const key = `${where}|${meaningful}`
    const seenHere = walked.get(schema)
    if (seenHere?.has(key)) return
    if (seenHere) seenHere.add(key)
    else walked.set(schema, new Set([key]))

    if (nullArms(schema) > 0 && (meaningful || !meaningfulOnly)) found.add(where)

    for (const arm of options(schema) ?? []) visit(arm, where, meaningful, refs)
    for (const member of schema.allOf ?? []) visit(member, where, meaningful, refs)
    if (schema.items) visit(schema.items, `${where}[]`, true, refs)
    if (schema.additionalProperties && typeof schema.additionalProperties === "object")
      visit(schema.additionalProperties, `${where}{}`, true, refs)
    if (schema.properties) {
      const required = new Set(schema.required ?? [])
      for (const [key, value] of Object.entries(schema.properties))
        visit(value, `${where}.${key}`, required.has(key) || nullArms(value) > 1, refs)
    }
  }

  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method]
      if (!operation) continue
      const route = `${method.toUpperCase()} ${path}`
      for (const [type, content] of Object.entries(operation.requestBody?.content ?? {}))
        visit(content.schema, `${route} body(${type})`, true, new Set())
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (STREAMED_RESPONSES.has(`${route} ${status}`)) continue
        for (const [type, content] of Object.entries(response.content ?? {}))
          visit(content.schema, `${route} ${status}(${type})`, true, new Set())
      }
    }
  }
  for (const name of STREAMED_PAYLOADS) visit(schemas[name], `component ${name}`, true, new Set([name]))
  return found
}

describe("the OpenAPI transform preserves meaningful nulls", () => {
  test("every null the HttpApi declares survives into the published document", () => {
    const contract = nullableCoordinates(raw, true)
    const surviving = nullableCoordinates(published, false)

    const eaten = [...contract].filter((coordinate) => !surviving.has(coordinate)).sort()

    expect(
      eaten,
      [
        `matchLegacyOpenApi deleted a \`null\` that packages/protocol declares, at ${eaten.length} coordinate(s).`,
        "",
        ...eaten.slice(0, 40).map((coordinate) => `  ${coordinate}`),
        eaten.length > 40 ? `  … and ${eaten.length - 40} more` : "",
        "",
        "`Schema.optional(T)` and `Schema.NullOr(T)` emit the SAME `anyOf:[T,{type:null}]`; only the",
        "enclosing `required` array (and, for `optional(NullOr(T))`, a doubled null arm) tells them apart.",
        "Fix `stripOptionalNull` in src/server/routes/instance/httpapi/public.ts — never by re-adding the",
        "field by hand downstream, which is the practice this test replaced.",
      ].join("\n"),
    ).toEqual([])

    expect(contract.size).toBeGreaterThan(30)
  })

  test("the per-session override endpoints can still say `null` (inherit)", () => {
    const overrides = [
      ["/api/session/{sessionID}/strict", "strict"],
      ["/api/session/{sessionID}/feature", "enabled"],
    ] as const

    for (const [path, field] of overrides) {
      const body = published.paths?.[path]?.post?.requestBody?.content?.["application/json"]?.schema
      expect(body?.required, `${path} must still require \`${field}\``).toContain(field)
      expect(
        nullArms(body?.properties?.[field]),
        `POST ${path} lost \`${field}: null\` — the SDK can no longer clear this override, so a session can never fall back to inheriting it from its parent chain.`,
      ).toBe(1)
    }
  })

  test("an optional field is still narrowed to its plain type", () => {
    const info = published.components?.schemas?.["SessionV2.Info"] ?? published.components?.schemas?.SessionV2Info
    expect(info, "SessionV2.Info should exist in the published document").toBeDefined()
    const required = new Set(info?.required ?? [])
    const optional = Object.entries(info?.properties ?? {}).filter(([key]) => !required.has(key))
    expect(optional.length, "SessionV2.Info should have optional fields to check").toBeGreaterThan(0)
    const leaked = optional.filter(([, schema]) => nullArms(schema) > 0).map(([key]) => key)
    expect(leaked, "`Schema.optional` fields must not carry a null arm — absence from `required` says it").toEqual([])
  })
})
