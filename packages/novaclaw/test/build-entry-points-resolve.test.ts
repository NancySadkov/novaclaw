import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

const packageRoot = path.resolve(import.meta.dir, "..")

const plan = () => readFileSync(path.join(packageRoot, "script", "build-node.ts"), "utf8")

test("every esbuild entry point the Node sidecar build names resolves", () => {
  const entries = [...plan().matchAll(/"(\.\/src\/[^"]+\.ts)"/g)].map((match) => match[1]!)
  expect(entries.length, "the entry list moved — repoint this scan").toBeGreaterThan(1)
  for (const entry of entries)
    expect(existsSync(path.join(packageRoot, entry)), `${entry} is named as an entry point but does not exist`).toBe(
      true,
    )
})

test("the artifacts the build checks for afterwards are the ones its entries emit", () => {
  const source = plan()
  const emitted = [...source.matchAll(/"(\.\/src\/[^"]+\.ts)"/g)].map(
    (match) => `${path.basename(match[1]!, ".ts")}.js`,
  )
  const checked = [...source.matchAll(/"([a-z-]+-?node\.js|node\.js)"/g)].map((match) => match[1]!)
  for (const name of emitted)
    expect(checked, `${name} is emitted but the post-build check does not look for it`).toContain(name)
  for (const name of checked)
    expect(emitted, `${name} is checked for but no entry emits it`).toContain(name)
})
