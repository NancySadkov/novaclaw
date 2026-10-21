import { describe, expect, test } from "bun:test"
import { Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Node } from "@novaclaw/core/effect/app-node"
import { EventV2 } from "@novaclaw/core/event"
import { Global } from "@novaclaw/core/global"
import { Offline } from "@novaclaw/core/offline"
import { AppProcess } from "@novaclaw/core/process"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { locationServices } from "@novaclaw/core/location-services"


type AnyNode = { readonly name: string; readonly dependencies: readonly AnyNode[] }

const insideHoistedSubtrees = (hoisted: AnyNode): ReadonlySet<AnyNode> => {
  const seen = new Set<AnyNode>()
  const stack: AnyNode[] = hoisted.dependencies.flatMap((root) => [...root.dependencies])
  while (stack.length > 0) {
    const item = stack.pop()!
    if (seen.has(item)) continue
    seen.add(item)
    for (const dependency of item.dependencies) stack.push(dependency)
  }
  return seen
}

const holdersOf = (hoisted: AnyNode, source: AnyNode): readonly string[] =>
  hoisted.dependencies.flatMap((root) => {
    const seen = new Set<AnyNode>()
    const stack: AnyNode[] = [...root.dependencies]
    while (stack.length > 0) {
      const item = stack.pop()!
      if (seen.has(item)) continue
      seen.add(item)
      if (item === source) return [root.name]
      for (const dependency of item.dependencies) stack.push(dependency)
    }
    return []
  })

const stub = (source: unknown) => [source, Layer.empty] as unknown as LayerNode.Replacement

const hoistWith = (replacements: readonly LayerNode.Replacement[]) =>
  LayerNode.hoist(locationServices, Node.tags.values.global, replacements as never) as unknown as {
    node: AnyNode
    hoisted: AnyNode
  }

const SHARED_GLOBALS = [
  { label: "Database (16 holders measured)", source: Database.node },
  { label: "Global (9 holders measured)", source: Global.node },
  { label: "Offline (6 holders measured)", source: Offline.node },
  { label: "AppProcess (4 holders measured)", source: AppProcess.node },
  { label: "SettingsConfigStore (2 holders measured)", source: SettingsConfigStore.node },
  { label: "Event (1 holder measured)", source: EventV2.node },
] as const

describe("location services hoist replacements", () => {
  for (const { label, source } of SHARED_GLOBALS) {
    test(`a replacement for ${label} reaches every hoisted global that depends on it`, () => {
      const control = hoistWith([])
      const holders = holdersOf(control.hoisted, source as unknown as AnyNode)
      expect(holders.length).toBeGreaterThan(0)

      const replaced = hoistWith([stub(source)])
      expect(holdersOf(replaced.hoisted, source as unknown as AnyNode)).toEqual([])
      expect(insideHoistedSubtrees(replaced.hoisted).has(source as unknown as AnyNode)).toBe(false)
      expect(replaced.hoisted.dependencies.some((item) => (item as unknown) === source)).toBe(false)
    })
  }

  test("the location half never holds a replaced global either", () => {
    const replaced = hoistWith(SHARED_GLOBALS.map((item) => stub(item.source)))
    const seen = new Set<AnyNode>()
    const stack: AnyNode[] = [replaced.node]
    while (stack.length > 0) {
      const item = stack.pop()!
      if (seen.has(item)) continue
      seen.add(item)
      for (const dependency of item.dependencies) stack.push(dependency)
    }
    for (const { label, source } of SHARED_GLOBALS) {
      expect([label, seen.has(source as unknown as AnyNode)]).toEqual([label, false])
    }
  })

  test("hoisting without replacements returns the original node objects untouched", () => {
    const { hoisted } = hoistWith([])
    const same = (source: unknown) => hoisted.dependencies.some((item) => (item as unknown) === source)
    expect(same(Database.node)).toBe(true)
    expect(same(Global.node)).toBe(true)
  })
})
