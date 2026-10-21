import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { OpenApi } from "effect/unstable/httpapi"
import { EventManifest } from "@novaclaw/schema/event-manifest"
import { ServerEvent } from "@novaclaw/schema/server-event"
import { PublicApi } from "../../src/server/routes/instance/httpapi/public"


type OpenApiSchema = {
  readonly $ref?: string
  readonly anyOf?: ReadonlyArray<OpenApiSchema>
  readonly enum?: readonly unknown[]
  readonly properties?: Record<string, OpenApiSchema>
}
type OpenApiSpec = {
  readonly paths: Record<string, { readonly get?: { readonly responses?: Record<string, unknown> } }>
  readonly components: { readonly schemas: Record<string, OpenApiSchema> }
}

const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")

function specEventTypes(): ReadonlySet<string> {
  const spec = OpenApi.fromApi(PublicApi) as unknown as OpenApiSpec
  const schemas = spec.components.schemas
  const arms = schemas.V2Event?.anyOf
  if (arms === undefined || arms.length === 0) throw new Error("the spec has no V2Event union to compare")
  return new Set(
    arms.map((arm) => {
      const resolved = arm.$ref === undefined ? arm : schemas[arm.$ref.slice(arm.$ref.lastIndexOf("/") + 1)]
      const literal = resolved?.properties?.type?.enum?.[0]
      if (typeof literal !== "string") throw new Error(`a V2Event arm carries no type literal: ${JSON.stringify(arm)}`)
      return literal
    }),
  )
}

const deliverableTypes: ReadonlySet<string> = new Set([
  "server.connected",
  ...EventManifest.ServerDefinitions.map((definition) => definition.type),
])

const HANDLER = "packages/server/src/handlers/event.ts"

describe("the /api/event contract equals what the route can deliver", () => {
  test("the mirror is anchored: the handler still derives its wire set from ServerDefinitions", () => {
    const source = fs.readFileSync(path.join(ROOT, HANDLER), "utf8")
    const declaration = source
      .split(/\r?\n/)
      .find((line) => line.includes("const wireTypes") && line.includes("new Set"))
    expect(declaration).toBeDefined()
    expect(declaration).toContain("EventManifest.ServerDefinitions")
    expect(declaration).toContain('"server.connected"')
  })

  test("🔴 the gap is CLOSED: every type the bus carries is deliverable, and the wire adds only its opener", () => {
    const onTheBus = new Set<string>(EventManifest.Definitions.map((definition) => definition.type))
    expect([...onTheBus].filter((type) => !deliverableTypes.has(type)).sort()).toEqual([])
    expect([...deliverableTypes].filter((type) => !onTheBus.has(type)).sort()).toEqual(["server.connected"])
    expect(onTheBus.has(ServerEvent.Disposed.type)).toBe(false)
    expect(deliverableTypes.has(ServerEvent.Disposed.type)).toBe(false)
  })

  test("🔴 the spec promises exactly the arms the handler emits — no more", () => {
    const declared = specEventTypes()

    expect([...declared].filter((type) => !deliverableTypes.has(type)).sort()).toEqual([])
    expect([...deliverableTypes].filter((type) => !declared.has(type)).sort()).toEqual([])
    expect(declared.size).toBe(deliverableTypes.size)
  })
})
