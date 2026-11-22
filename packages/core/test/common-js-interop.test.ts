import { describe, expect, test } from "bun:test"
import { Glob } from "bun"
import path from "node:path"
import { CommonJs } from "../src/util/common-js"

describe("a CommonJS package reads the same under Bun and under the desktop worker's Node", () => {
  test("🔴 a default-only module (Node's view of a bundled CommonJS chunk) still exposes its named exports", () => {
    class PhotonImage {}
    const nodeView = { default: { PhotonImage } }
    expect(CommonJs.interop<{ PhotonImage: unknown }>(nodeView).PhotonImage).toBe(PhotonImage)
  })

  test("a module.exports function keeps its attached names", () => {
    function Arborist() {}
    Arborist.Arborist = Arborist
    expect(CommonJs.interop<{ Arborist: unknown }>({ default: Arborist }).Arborist).toBe(Arborist)
  })

  test("Bun's view, with names already present, is unchanged, and named exports win over default's", () => {
    const own = () => "own"
    const view = CommonJs.interop<{ a: unknown; b: unknown }>({ a: own, default: { a: "inner", b: 2 } })
    expect(view.a).toBe(own)
    expect(view.b).toBe(2)
  })

  test("🔴 no core module dynamically imports a package by bare name without CommonJs.load", async () => {
    const root = path.resolve(import.meta.dir, "..", "src")
    const allowed = new Map([
      ["messenger/driver/telegram-user-mtcute.ts", "Bun-only ESM package, refused under Node before the import"],
      ["tool/webfetch.ts", "reads only `default`, which both runtimes provide"],
    ])
    const offenders: string[] = []
    for await (const file of new Glob("**/*.ts").scan(root)) {
      const name = file.replaceAll("\\", "/")
      if (name.includes(".test.") || allowed.has(name)) continue
      const text = await Bun.file(path.join(root, file)).text()
      for (const match of text.matchAll(/import\("([^"]+)"\)/g)) {
        const specifier = match[1]!
        if (/^(node:|bun:|\.|#|@novaclaw\/|effect$)/.test(specifier)) continue
        if (text.slice(match.index! + match[0].length).startsWith(".")) continue
        const before = text.slice(Math.max(0, match.index! - 40), match.index!)
        if (!before.includes("CommonJs.load(() => ")) offenders.push(`${name}: ${specifier}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
