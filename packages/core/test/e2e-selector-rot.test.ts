import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const ROOT = path.join(import.meta.dir, "..", "..", "..")
const E2E = path.join(ROOT, "packages", "app", "e2e")
const RENDER_ROOTS = ["packages/app/src", "packages/session-ui/src", "packages/ui/src"]

function walk(dir: string, out: string[] = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "test-results" || entry.name === "playwright-report") continue
      walk(full, out)
    } else out.push(full)
  }
  return out
}

const rel = (file: string) => path.relative(ROOT, file).replaceAll(path.sep, "/")

const tierExists = fs.existsSync(E2E)

const e2eFiles = tierExists ? walk(E2E).filter((file) => file.endsWith(".ts")) : []

const renderSource = RENDER_ROOTS.flatMap((root) => walk(path.join(ROOT, root)))
  .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => fs.readFileSync(file, "utf8"))
  .join("\n")

type Selector = { attribute: string; value?: string; where: string }

function selectorsIn(text: string, where: string): Selector[] {
  const found: Selector[] = []
  for (const match of text.matchAll(/\[data-([a-z-]+)(?:=["']([^"']*)["'])?\]/g))
    found.push({ attribute: `data-${match[1]}`, ...(match[2] === undefined ? {} : { value: match[2] }), where })
  for (const match of text.matchAll(/toHaveAttribute\(\s*["'`]data-([a-z-]+)["'`]/g))
    found.push({ attribute: `data-${match[1]}`, where })
  for (const match of text.matchAll(/getByTestId\(\s*["'`]([^"'`]+)["'`]/g))
    found.push({ attribute: "data-testid", value: match[1], where })
  return found
}

const selectors = e2eFiles.flatMap((file) => selectorsIn(fs.readFileSync(file, "utf8"), rel(file)))

const isDynamic = (value: string | undefined) => value === undefined || value.includes("${")

function isRendered(selector: Selector) {
  if (isDynamic(selector.value)) return renderSource.includes(selector.attribute)
  const value = selector.value!
  return (
    renderSource.includes(`"${value}"`) || renderSource.includes(`'${value}'`) || renderSource.includes(`\`${value}\``)
  )
}

describe("packages/app/e2e cannot rot unnoticed", () => {
  test("every selector an e2e file steers by is rendered by TS/TSX in app, session-ui or ui", () => {
    const dead = selectors
      .filter((selector) => !isRendered(selector))
      .map((selector) =>
        selector.value === undefined
          ? `[${selector.attribute}] (${selector.where})`
          : `[${selector.attribute}="${selector.value}"] (${selector.where})`,
      )
    expect(
      [...new Set(dead)].sort(),
      "These e2e selectors are rendered by nothing in packages/app/src, packages/session-ui/src or\n" +
        "packages/ui/src. The spec asserting on them CANNOT pass, and nothing else will tell you:\n" +
        "the Playwright tier is neither run nor typechecked by `bun run test`.\n" +
        "Fix by re-authoring the spec against what the UI renders now, or by deleting it.\n" +
        "⚠️ Do NOT relax the assertion to whatever the DOM happens to have — that turns a rotted\n" +
        "test into a vacuous one, which is worse. And a match in a .css file is NOT a renderer.",
    ).toEqual([])
  })

  test("no helper under e2e/ is orphaned — every module is reachable from a spec", () => {
    const specs = e2eFiles.filter((file) => file.endsWith(".spec.ts"))
    const reachable = new Set<string>()
    const visit = (file: string) => {
      if (reachable.has(file)) return
      reachable.add(file)
      const text = fs.readFileSync(file, "utf8")
      for (const match of text.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
        const target = path.resolve(path.dirname(file), match[1]!)
        for (const candidate of [target, `${target}.ts`, path.join(target, "index.ts")])
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            visit(candidate)
            break
          }
      }
    }
    specs.forEach(visit)
    const orphans = e2eFiles.filter((file) => !reachable.has(file) && !file.endsWith("playwright.config.ts")).map(rel)
    expect(
      orphans.sort(),
      "These files sit under packages/app/e2e but no spec imports them, directly or transitively.\n" +
        "A probe whose only benchmark was deleted is dead weight that still reads as coverage.",
    ).toEqual([])
  })

  test("the sweep is not vacuous", () => {
    if (!tierExists) {
      throw new Error(`packages/app/e2e no longer exists — delete ${rel(import.meta.path)} with it.`)
    }
    expect(e2eFiles.length).toBeGreaterThanOrEqual(10)
    expect(selectors.length).toBeGreaterThanOrEqual(28)
    expect(renderSource.length).toBeGreaterThan(1_000_000)
    expect(isRendered({ attribute: "data-component", value: "session-composer", where: "self-check" })).toBe(true)
    expect(isRendered({ attribute: "data-component", value: "task-tool-card", where: "self-check" })).toBe(false)
  })
})
