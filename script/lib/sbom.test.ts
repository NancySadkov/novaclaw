import { describe, expect, test } from "bun:test"
import { componentsFrom, emitSbom, parseIdent, parseLock, purlOf, type LockEntry } from "./sbom"

const STAMP = "2026-08-11T00:00:00.000Z"

describe("SBOM from bun.lock", () => {
  test("splits on the LAST @, so scoped names survive", () => {
    expect(parseIdent("@adobe/css-tools@4.5.0")).toEqual({ name: "@adobe/css-tools", version: "4.5.0" })
    expect(parseIdent("typescript@5.9.2")).toEqual({ name: "typescript", version: "5.9.2" })
    expect(parseIdent("@scope/n@1.0.0-beta.1")).toEqual({ name: "@scope/n", version: "1.0.0-beta.1" })
    expect(parseIdent("nonsense")).toBeUndefined()
    expect(parseIdent("@only-a-scope")).toBeUndefined()
  })

  test("splits a GIT ident on the version delimiter, not on an @ inside the version", () => {
    expect(parseIdent("ghostty-web@github:anomalyco/ghostty-web#513463a")).toEqual({
      name: "ghostty-web",
      version: "github:anomalyco/ghostty-web#513463a",
    })
    expect(parseIdent("@scope/n@git+ssh://git@github.com/o/r.git#abc123")).toEqual({
      name: "@scope/n",
      version: "git+ssh://git@github.com/o/r.git#abc123",
    })
  })

  test("percent-encodes the scope separator, per the purl spec", () => {
    expect(purlOf("@adobe/css-tools", "4.5.0")).toBe("pkg:npm/@adobe%2Fcss-tools@4.5.0")
    expect(purlOf("typescript", "5.9.2")).toBe("pkg:npm/typescript@5.9.2")
    expect(purlOf("@scope/n", "1.0.0-beta.1")).toBe("pkg:npm/@scope%2Fn@1.0.0-beta.1")
  })

  test("a git version does not become a malformed pkg:npm purl", () => {
    expect(purlOf("ghostty-web", "github:anomalyco/ghostty-web#513463a")).toBe(
      "pkg:github/anomalyco/ghostty-web@513463a",
    )
    const ssh = purlOf("@scope/n", "git+ssh://git@github.com/o/r.git#abc123")
    expect(ssh.startsWith("pkg:generic/")).toBe(true)
    expect(ssh).not.toContain("#")
    expect(ssh).not.toContain("pkg:npm/")
  })

  test("carries the sha512 integrity and drops its prefix", () => {
    const packages: Record<string, LockEntry> = {
      a: ["a@1.0.0", "", {}, "sha512-ABC=="],
      b: ["b@2.0.0", "", {}],
    }
    const [a, b] = componentsFrom(packages)
    expect(a).toMatchObject({ name: "a", version: "1.0.0", sha512: "ABC==" })
    expect(b!.sha512).toBeUndefined()
  })

  test("excludes workspace members — they are our code, not an inventory entry", () => {
    const packages: Record<string, LockEntry> = {
      "@novaclaw/core": ["@novaclaw/core@workspace:packages/core", "", {}],
      real: ["real@1.0.0", "", {}, "sha512-Z=="],
    }
    expect(componentsFrom(packages).map((c) => c.name)).toEqual(["real"])
  })

  test("is sorted, so two runs of one commit diff clean", () => {
    const packages: Record<string, LockEntry> = {
      z: ["z@1.0.0", "", {}],
      a: ["a@1.0.0", "", {}],
    }
    expect(componentsFrom(packages).map((c) => c.name)).toEqual(["a", "z"])
  })

  test("REFUSES an empty component list", () => {
    expect(() => emitSbom({ version: "0.1.59", components: [], timestamp: STAMP })).toThrow(/asserts nothing/)
  })

  test("states its own scope in the document, not in a comment someone must remember", () => {
    const out = JSON.parse(
      emitSbom({
        version: "0.1.59",
        components: [{ name: "a", version: "1", purl: purlOf("a", "1") }],
        timestamp: STAMP,
      }),
    )
    const scope = out.metadata.properties.find((p: { name: string }) => p.name === "novaclaw:scope")
    expect(scope.value).toContain("Electron")
    expect(scope.value).toContain("w64devkit")
    expect(scope.value).toContain("ripgrep")
    expect(out.bomFormat).toBe("CycloneDX")
    expect(out.metadata.component.version).toBe("0.1.59")
  })

  test("strips trailing commas WITHOUT touching a string that contains one", () => {
    const parsed = parseLock<{ a: unknown[] }>('{"a": ["x@1", "", {}, "sha512-A,}B=="],}')
    expect(parsed.a[3]).toBe("sha512-A,}B==")
  })

  test("an escaped quote does not end the string", () => {
    expect(parseLock<{ k: string }>('{"k":"a\\",}b",}').k).toBe('a",}b')
  })

  test("still removes the trailing commas it is there for", () => {
    expect(parseLock<{ a: number[]; b: number }>('{"a":[1,2,],"b":3,}')).toEqual({ a: [1, 2], b: 3 })
  })
})
