import { beforeAll, describe, expect, test } from "bun:test"
import { ServerScope } from "@/utils/server-scope"

const backing = new Map<string, string>()

let modelStoreTarget: typeof import("./models-store").modelStoreTarget

const REMOVED = "openai-compatible:qwen3-flash"
const OTHER = "anthropic:claude-opus-5"
const instance = (name: string) => `https://${name}.example` as ServerScope

beforeAll(async () => {
  modelStoreTarget = (await import("./models-store")).modelStoreTarget
})

function storeFor(scope: ServerScope) {
  const target = modelStoreTarget(scope)
  if (!target.storage) throw new Error("model store must name a storage")
  const slot = `${target.storage}|${target.key}`
  const covers = (): string[] => {
    const raw = backing.get(slot)
    if (raw === undefined) return []
    return ((JSON.parse(raw) as { removed?: string[] }).removed ?? []).slice()
  }
  const write = (removed: string[]) => backing.set(slot, JSON.stringify({ removed }))
  return {
    covers,
    remove: (key: string) => write([...covers(), key]),
    prune: (listed: readonly string[]) => write(covers().filter((key) => listed.includes(key))),
  }
}

describe("model preferences are per instance", () => {
  test("🔴 a cover written on one instance is invisible to another", () => {
    storeFor(instance("a1")).remove(REMOVED)
    expect(storeFor(instance("b1")).covers()).toEqual([])
  })

  test("NEGATIVE CONTROL: the SAME instance reads its own cover back", () => {
    storeFor(instance("a2")).remove(REMOVED)
    expect(storeFor(instance("a2")).covers()).toEqual([REMOVED])
  })

  test("🔴 the other instance's prune cannot erase it — the destructive half of the defect", () => {
    const a = instance("a3")
    storeFor(a).remove(REMOVED)
    storeFor(instance("b3")).prune([OTHER])
    expect(storeFor(a).covers()).toEqual([REMOVED])
  })

  test("NEGATIVE CONTROL: an instance's OWN prune still expires its OWN cover", () => {
    const a = instance("a4")
    storeFor(a).remove(REMOVED)
    storeFor(a).prune([OTHER])
    expect(storeFor(a).covers()).toEqual([])
  })

  test("the local instance keeps the key it already wrote under, so an upgrade loses nothing", () => {
    expect(modelStoreTarget(ServerScope.local).key).toBe("model")
    expect(modelStoreTarget(ServerScope.local).legacy).toEqual(["model.v1"])
    const remote = modelStoreTarget(instance("a5"))
    expect(remote.storage).toBe(modelStoreTarget(ServerScope.local).storage)
    expect(remote.key).not.toBe("model")
    expect(remote.key).toContain("https://a5.example")
  })
})
