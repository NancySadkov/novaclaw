import { expect, test } from "bun:test"
import { locationServices } from "@novaclaw/core/location-services"
import { SessionWorkerRunnerLayer } from "./runner-layer"


type AnyNode = { readonly name: string; readonly service?: unknown; readonly dependencies: readonly AnyNode[] }

const closure = (roots: readonly AnyNode[]): Set<AnyNode> => {
  const seen = new Set<AnyNode>()
  const walk = (node: AnyNode) => {
    if (seen.has(node)) return
    seen.add(node)
    for (const dependency of node.dependencies) walk(dependency)
  }
  for (const node of roots) walk(node)
  return seen
}

const registrationNodes = (nodes: Iterable<AnyNode>) => [...nodes].filter((node) => node.service === undefined)

const hostGraph = closure((locationServices as unknown as AnyNode).dependencies)
const workerGraph = closure((SessionWorkerRunnerLayer.root as unknown as AnyNode).dependencies)

test("🔴 every registration node the host location graph builds is built in the isolated worker too", () => {
  const missing = registrationNodes(hostGraph)
    .filter((node) => !workerGraph.has(node))
    .map((node) => node.name)
    .toSorted()
  expect(missing).toEqual([])
})

test("the check can still see an offender — a control, so an empty answer means something", () => {
  const withoutPolicies = closure(
    (SessionWorkerRunnerLayer.root as unknown as AnyNode).dependencies.filter(
      (node) => node.name !== "tool-policy/builtin",
    ),
  )
  const missing = registrationNodes(hostGraph)
    .filter((node) => !withoutPolicies.has(node))
    .map((node) => node.name)
  expect(missing).toContain("tool-policy/builtin")
})

test("the four registration siblings are present by name, so the requirement reads", () => {
  const names = new Set(SessionWorkerRunnerLayer.root.dependencies.map((node) => node.name))
  expect(names).toContain("plugin-internal")
  expect(names).toContain("system-context-builtins")
  expect(names).toContain("built-in-tools")
  expect(names).toContain("tool-policy/builtin")
})
