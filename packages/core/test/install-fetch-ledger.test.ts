import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const root = path.resolve(import.meta.dir, "..", "..", "..")
const store = path.join(root, "node_modules", ".bun")
const installed = fs.existsSync(store)

const packageDir = (name: string): string | undefined => {
  const scoped = name.startsWith("@") ? name.replace("/", "+") : name
  const entry = fs
    .readdirSync(store)
    .filter((dir) => dir.startsWith(`${scoped}@`))
    .sort()
    .at(-1)
  if (entry === undefined) return undefined
  const resolved = path.join(store, entry, "node_modules", ...name.split("/"))
  return fs.existsSync(resolved) ? resolved : undefined
}

const read = (dir: string, file: string) => {
  const target = path.join(dir, file)
  return fs.existsSync(target) ? fs.readFileSync(target, "utf8") : undefined
}

describe.skipIf(!installed)("install-time network fetches", () => {
  test("the ledger can see the dependency store at all", () => {
    expect(installed).toBe(true)
    expect(packageDir("electron")).toBeDefined()
    expect(packageDir("esbuild")).toBeDefined()
  })

  test("electron's artifact is verified against checksums SHIPPED IN THE PACKAGE, not fetched", () => {
    const dir = packageDir("electron")!
    const install = read(dir, "install.js")
    expect(install).toBeDefined()
    expect(install).toContain("@electron/get")
    expect(install).toContain("require('./checksums.json')")
    const checksums = read(dir, "checksums.json")
    expect(checksums).toBeDefined()
    expect(Object.keys(JSON.parse(checksums!)).length).toBeGreaterThan(10)
  })

  test("nothing in this repo sets the env that downgrades that pin to a remote fetch", () => {
    const roots = ["package.json", "script", "packages/desktop/package.json"]
    const offenders: string[] = []
    const walk = (target: string) => {
      if (!fs.existsSync(target)) return
      const info = fs.statSync(target)
      if (info.isDirectory()) {
        for (const entry of fs.readdirSync(target)) walk(path.join(target, entry))
        return
      }
      if (!/\.(json|ts|js|yml|yaml|cmd|sh|ps1)$/.test(target)) return
      const body = fs.readFileSync(target, "utf8")
      if (/electron_use_remote_checksums/i.test(body)) offenders.push(path.relative(root, target))
    }
    for (const entry of roots) walk(path.join(root, entry))
    expect(offenders).toEqual([])
  })

  test("esbuild's unverified fallback stays unreachable — the platform package is a real dependency", () => {
    const dir = packageDir("esbuild")!
    const install = read(dir, "install.js")
    expect(install).toBeDefined()
    expect(install).toContain("registry.npmjs.org")
    const manifest = JSON.parse(read(dir, "package.json")!) as { optionalDependencies?: Record<string, string> }
    const platforms = Object.keys(manifest.optionalDependencies ?? {})
    expect(platforms.length).toBeGreaterThan(5)
    const key = `@esbuild/${process.platform}-${process.arch}`
    expect(platforms).toContain(key)
    expect(packageDir(key)).toBeDefined()
  })

  test("protobufjs's postinstall touches no network", () => {
    const dir = packageDir("protobufjs")
    if (dir === undefined) return
    const script = read(dir, "scripts/postinstall.js")
    expect(script).toBeDefined()
    expect(script).not.toContain("https")
    expect(script).not.toContain('require("http')
  })

  test("trustedDependencies is exactly the packages whose install scripts we audited", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      trustedDependencies?: string[]
    }
    expect([...(manifest.trustedDependencies ?? [])].sort()).toEqual(["electron", "esbuild", "protobufjs"])
  })
})
