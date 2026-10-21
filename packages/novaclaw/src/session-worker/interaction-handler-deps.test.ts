import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")
const SOURCE = path.join(ROOT, "packages/novaclaw/src/session-worker/execution.ts")
const LOCATION_SERVICES_SOURCE = path.join(ROOT, "packages/core/src/location-services.ts")

const ALREADY_IN_THE_GRAPH = new Set([
  "AgentV2", // the authoritative colleague roster, explicitly listed in `locationServices`
  "PermissionV2", // the permission service every turn asserts through
  "Config", // the synthetic settings document, built per location for every session
])

export const resolvedServices = (source: string): ReadonlyArray<string> => {
  const start = source.indexOf("onInteractionRequest:")
  if (start === -1) return []
  const after = source.indexOf("onExecutionRequest:", start)
  const body = source.slice(start, after === -1 ? source.length : after)
  const code = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")
  return [...code.matchAll(/yield\*\s+([A-Za-z0-9_]+)\.Service\b/g)].map((match) => match[1]!)
}

describe("the interaction handler resolves only services the location graph already builds", () => {
  const source = fs.readFileSync(SOURCE, "utf8")
  const locationServicesSource = fs.readFileSync(LOCATION_SERVICES_SOURCE, "utf8")

  test("the sweep found the handler at all", () => {
    expect(source).toContain("onInteractionRequest:")
    expect(resolvedServices(source).length).toBeGreaterThan(0)
  })

  test("🔴 every service resolved there is on the allow-list", () => {
    expect(
      resolvedServices(source)
        .filter((name) => !ALREADY_IN_THE_GRAPH.has(name))
        .map(
          (name) =>
            `${name}.Service is resolved inside onInteractionRequest. If the location graph does not ` +
            `already build it, this abandons every tool-call turn in the instance (silently — it ` +
            `type-checks and every unit test passes). Build it from a value the handler already holds, ` +
            `the way SessionJoin.fromParts(...) does, or add it to ALREADY_IN_THE_GRAPH with the ` +
            `evidence that the graph constructs it for every session.`,
        ),
    ).toEqual([])
  })

  test("🔴 every allow-listed service is explicitly in the location graph", () => {
    const start = locationServicesSource.indexOf("export const locationServices = LayerNode.group([")
    const end = locationServicesSource.indexOf("\n])", start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const graph = locationServicesSource.slice(start, end)
    const graphServices = new Set([...graph.matchAll(/\b([A-Za-z0-9_]+)\.node\b/g)].map((match) => match[1]!))
    expect([...ALREADY_IN_THE_GRAPH].filter((name) => !graphServices.has(name))).toEqual([])
  })

  test("⚠️ the colleague hand-off is assembled from already-held parts", () => {
    expect(resolvedServices(source)).not.toContain("SessionJoin")
    expect(source).toContain("ColleagueHandoff.fromParts({")
  })

  test("the extractor bites (negative control)", () => {
    const synthetic = [
      "onInteractionRequest: (message) =>",
      "  runLocated(Effect.gen(function* () {",
      "    return yield* Bridge.handle({",
      "      permission: yield* PermissionV2.Service,",
      "      rogue: yield* SomethingNew.Service,",
      "    })",
      "  })),",
      "onExecutionRequest: (message) =>",
      "  yield* NotInTheHandler.Service,",
    ].join("\n")
    const found = resolvedServices(synthetic)
    expect(found).toContain("SomethingNew")
    expect(found).not.toContain("NotInTheHandler")
  })

  test("🔴 a MENTION in a comment is not a resolution (the bug this extractor shipped with)", () => {
    const commented = [
      "onInteractionRequest: (message) =>",
      "  // ⚠️ NOT `yield* Ghost.Service` — build it from what the handler holds",
      "  runLocated(Effect.gen(function* () {",
      "    /* also not yield* BlockGhost.Service */",
      "    return yield* Bridge.handle({ permission: yield* PermissionV2.Service })",
      "  })),",
      "onExecutionRequest: (message) =>",
    ].join("\n")
    expect(resolvedServices(commented)).toEqual(["PermissionV2"])
  })
})
