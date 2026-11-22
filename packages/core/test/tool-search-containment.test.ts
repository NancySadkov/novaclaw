import { beforeEach, describe, expect } from "bun:test"
import path from "path"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Location } from "@novaclaw/core/location"
import { LocationMutation } from "@novaclaw/core/location-mutation"
import { Access } from "@novaclaw/core/access"
import { recording } from "./lib/access"
import { Ripgrep } from "@novaclaw/core/ripgrep"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { GlobTool } from "@novaclaw/core/tool/glob"
import { GrepTool } from "@novaclaw/core/tool/grep"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { executeTool, settleTool, toolDefinitions, toolIdentity } from "./lib/tool"


const HERE = AbsolutePath.make(process.cwd())
const OUTSIDE = path.resolve(process.cwd(), "..", "__outside_the_location__")

const globCalls: string[] = []
const grepCalls: string[] = []

const permissionAccess = recording()
const permission = permissionAccess.layer

const ripgrep = Layer.succeed(
  Ripgrep.Service,
  Ripgrep.Service.of({
    find: () => Effect.succeed([]),
    glob: (input) =>
      Effect.sync(() => {
        globCalls.push(input.cwd)
        return []
      }),
    grep: (input) =>
      Effect.sync(() => {
        grepCalls.push(input.cwd)
        return []
      }),
  }),
)

const locationLayer = Layer.succeed(Location.Service, Location.Service.of(location({ directory: HERE })))

const mutation = Layer.succeed(
  LocationMutation.Service,
  LocationMutation.Service.of({
    resolve: (input) => {
      const canonical = path.resolve(process.cwd(), input.path)
      const external = !FSUtil.contains(process.cwd(), canonical)
      const directory = canonical
      const externalResource = path.join(directory, "*").replaceAll("\\", "/")
      return Effect.succeed({
        canonical,
        resource: external ? canonical.replaceAll("\\", "/") : path.relative(process.cwd(), canonical) || ".",
        externalDirectory: external
          ? { action: "external_directory" as const, directory, resource: externalResource, save: externalResource }
          : undefined,
      })
    },
  }),
)

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([ToolRegistry.node, ToolRegistry.toolsNode, GlobTool.node, GrepTool.node]), [
    [Access.node, permission],
    [Ripgrep.node, ripgrep],
    [Location.node, locationLayer],
    [LocationMutation.node, mutation],
  ]),
)

const sessionID = SessionV2.ID.make("ses_search")
const externals = () =>
  permissionAccess.checks.filter((check) => check.subjects.some((subject) => !FSUtil.contains(process.cwd(), subject)))

beforeEach(() => {
  permissionAccess.reset()
  globCalls.length = 0
  grepCalls.length = 0
})

describe.each([
  { tool: "glob", input: { pattern: "**/*.ts" }, calls: () => globCalls },
  { tool: "grep", input: { pattern: "secret" }, calls: () => grepCalls },
])("$tool — external search root is classified", ({ tool, input, calls }) => {
  it.effect("an in-Location search checks only inside paths and runs", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      yield* executeTool(registry, {
        sessionID,
        ...toolIdentity,
        call: { type: "tool-call", id: `call-${tool}-inside`, name: tool, input: { ...input, path: "src" } },
      })
      expect(externals()).toEqual([])
      expect(calls()).toHaveLength(1)
      expect(FSUtil.contains(process.cwd(), calls()[0]!)).toBe(true)
    }),
  )

  it.effect("an ABSOLUTE outside path is checked as a read", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      yield* executeTool(registry, {
        sessionID,
        ...toolIdentity,
        call: { type: "tool-call", id: `call-${tool}-outside`, name: tool, input: { ...input, path: OUTSIDE } },
      })
      const external = externals()
      expect(external).toHaveLength(1)
      expect(external[0]!.need).toBe("read")
      expect(external[0]!.subjects[0]).toContain("__outside_the_location__")
    }),
  )

  it.effect("a `../..` escape is classified too — the RelativePath brand does not validate", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      yield* executeTool(registry, {
        sessionID,
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: `call-${tool}-dotdot`,
          name: tool,
          input: { ...input, path: "../__outside_the_location__" },
        },
      })
      expect(externals()).toHaveLength(1)
      expect(externals()[0]!.need).toBe("read")
    }),
  )

  it.effect("when the outside read is refused, ripgrep is never invoked", () =>
    Effect.gen(function* () {
      permissionAccess.state.allow = false
      const registry = yield* ToolRegistry.Service
      const settlement = yield* settleTool(registry, {
        sessionID,
        ...toolIdentity,
        call: { type: "tool-call", id: `call-${tool}-denied`, name: tool, input: { ...input, path: OUTSIDE } },
      })
      expect(externals()).toHaveLength(1)
      expect(calls()).toEqual([])
      expect(JSON.stringify(settlement.result)).toMatch(/Not allowed|outside the folders you may read/i)
    }),
  )
})
