import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Recipe } from "@novaclaw/core/recipe"
import { RecipeBuiltin } from "@novaclaw/core/recipe-builtin"
import { tmpdir } from "./fixture/tmpdir"

const nothing = () => null
const everything = (candidate: string) => candidate

describe("JSON prerequisite declarations", () => {
  test("keeps each array entry intact, including punctuation", () => {
    const needs = ["a C compiler", "a compiler: gcc, clang"]
    expect(Recipe.parse(Recipe.render({ name: "Build", prompt: "Build", needs })).needs).toEqual(needs)
  })

  test("rejects ambiguous string declarations and empty entries", () => {
    for (const needs of ["gcc, python3", ["gcc", " "], [null]])
      expect(() => Recipe.parse(JSON.stringify({ version: 1, name: "X", prompt: "Build", needs }))).toThrow(/needs/)
  })

  test("allows omitted and empty declarations", () => {
    expect(Recipe.parse(Recipe.render({ name: "X", prompt: "Build" })).needs).toBeUndefined()
    expect(Recipe.parse(Recipe.render({ name: "X", prompt: "Build", needs: [] })).needs).toEqual([])
  })
})

describe("checkNeeds — ruling 2 lives in the `unknown` arm", () => {
  test("a fact NO probe recognises is `unknown`, never `absent`", () => {
    const [check] = Recipe.checkNeeds(["a quantum annealer"], nothing)
    expect(check!.status).toBe("unknown")
    expect(check!.looked).toEqual([])
  })

  test("a recognised fact with nothing on the host is `absent`, and reports what was tried", () => {
    const [check] = Recipe.checkNeeds(["a C compiler"], nothing)
    expect(check!.status).toBe("absent")
    for (const candidate of ["cc", "gcc", "clang"]) expect(check!.looked).toContain(candidate)
    expect(check!.looked).toContain("C:/soft/w64devkit/bin/gcc.exe")
    expect(check!.looked).toContain("C:/msys64/mingw64/bin/gcc.exe")
    expect(check!.looked).toContain("C:/mingw64/bin/gcc.exe")
    expect(check!.looked).toContain("C:/TDM-GCC-64/bin/gcc.exe")
  })

  test("a recognised fact the host satisfies is `present` and names what resolved", () => {
    const [check] = Recipe.checkNeeds(["a C compiler"], everything)
    expect(check!.status).toBe("present")
    expect(check!.found).toBe("cc")
    expect(check!.looked).toEqual(["cc"])
  })

  test("recognises the vocabulary ruling 14 documents, and the plain binary names", () => {
    for (const fact of ["a C compiler", "C99 compiler", "gcc", "clang", "python3", "python", "node", "git"])
      expect(Recipe.checkNeeds([fact], everything)[0]!.status).toBe("present")
  })

  test("does NOT claim to check a C++ compiler — we probe no g++", () => {
    expect(Recipe.checkNeeds(["a C++ compiler"], nothing)[0]!.status).toBe("unknown")
  })

  test("ONE fact naming TWO capabilities checks both", () => {
    const found = (candidate: string) => (candidate === "python3" ? candidate : null)
    const [check] = Recipe.checkNeeds(["python3 and a C compiler"], found)
    expect(check!.status).toBe("absent")
    expect(check!.looked).toContain("gcc")
  })
})


describe("a locked path is `unreadable`, never `absent`", () => {
  const blocked: Recipe.ResolveCommand = () => Recipe.UNREADABLE

  test("⭐ the regression: an unreadable candidate is NOT reported as missing, and does NOT block a cook", () => {
    const [check] = Recipe.checkNeeds(["a C compiler"], blocked)
    expect(check!.status).toBe("unreadable")
    expect(Recipe.unmetMessage("Hello, C", Recipe.checkNeeds(["a C compiler"], blocked))).toBeUndefined()
  })

  test("a hit later in the list wins — a blocked candidate is irrelevant once something resolves", () => {
    const resolve = (candidate: string) => (candidate === "gcc" ? candidate : Recipe.UNREADABLE)
    const [check] = Recipe.checkNeeds(["a C compiler"], resolve)
    expect(check!.status).toBe("present")
    expect(check!.found).toBe("gcc")
  })

  test("`absent` still dominates: a fact with one PROVABLY missing member is still a refusal", () => {
    const resolve = (candidate: string) =>
      candidate === "python3" || candidate === "python" ? null : Recipe.UNREADABLE
    const [check] = Recipe.checkNeeds(["python3 and a C compiler"], resolve)
    expect(check!.status).toBe("absent")
  })

  test("the refusal names it under “could not check”, never among the missing", () => {
    const resolve = (candidate: string) =>
      candidate === "node" ? null : candidate === "git" ? Recipe.UNREADABLE : null
    const message = Recipe.unmetMessage("Thing", Recipe.checkNeeds(["node", "git"], resolve))!
    expect(message).toContain("I could not check: git")
    expect(message.slice(0, message.indexOf("I could not check"))).not.toContain("git")
  })

  test("⭐ the REAL errno decision, not a stub: only ENOENT/ENOTDIR mean 'not there'", () => {
    for (const code of ["ENOENT", "ENOTDIR"])
      expect({ code, out: Recipe.fromStatError(code) }).toEqual({ code, out: null })
    for (const code of ["EACCES", "EPERM", "ELOOP", "EIO", "EBUSY", undefined, "SOMETHING_NEW"])
      expect({ code, out: Recipe.fromStatError(code) }).toEqual({ code, out: Recipe.UNREADABLE })
  })

  test("the PRODUCTION resolver on a real filesystem: found is found, and absent is still absent", async () => {
    await using dir = await tmpdir()
    const real = path.join(dir.path, "gcc.exe")
    await fs.writeFile(real, "not really a compiler")
    expect(Recipe.resolveCommand(real)).toBe(real)
    expect(Recipe.resolveCommand(path.join(dir.path, "nope", "gcc.exe"))).toBeNull()
    expect(Recipe.resolveCommand(path.join(real, "child.exe"))).toBeNull()
  })
})

describe("unmetMessage — the refusal a normal person reads", () => {
  const checks = (resolve: (candidate: string) => string | null, facts: string[]) => Recipe.checkNeeds(facts, resolve)

  test("nothing missing means no refusal at all", () => {
    expect(Recipe.unmetMessage("Hello, C", checks(everything, ["a C compiler"]))).toBeUndefined()
    expect(Recipe.unmetMessage("Odd", checks(nothing, ["a quantum annealer"]))).toBeUndefined()
  })

  test("names the recipe, the recipe's own words, the search set, and the way past it", () => {
    const message = Recipe.unmetMessage("Hello, C", checks(nothing, ["a C compiler"]))!
    expect(message).toContain("Hello, C")
    expect(message).toContain("a C compiler")
    expect(message).toContain("gcc")
    expect(message).toContain("Install health check")
    expect(message).toContain("needs:")
    expect(message).toContain("I looked for")
    expect(message).not.toContain("you do not have")
  })

  test("says out loud what it could NOT check, rather than implying it verified everything", () => {
    const message = Recipe.unmetMessage("Mixed", checks(nothing, ["a C compiler", "a quantum annealer"]))!
    expect(message).toContain("I could not check: a quantum annealer")
    expect(message.slice(0, message.indexOf("I could not check"))).not.toContain("quantum")
  })

  test("clips a hostile `needs` entry instead of pasting a wall of text into a toast", () => {
    const message = Recipe.unmetMessage("Shared", checks(nothing, [`gcc ${"x".repeat(500)}`]))!
    expect(message.length).toBeLessThan(700)
    expect(message).toContain("…")
  })
})

describe("needsOf — end to end through a real folder on disk", () => {
  test("a declaration written by save is read back by needsOf", async () => {
    await using dir = await tmpdir()
    const options = { root: dir.path }
    await Recipe.save({ name: "Hello C", prompt: "Write hello.c", needs: ["a C compiler", "python3"] }, options)
    expect(await Recipe.needsOf("hello-c", options)).toEqual(["a C compiler", "python3"])
    const raw = await fs.readFile(path.join(dir.path, "hello-c", "recipe.json"), "utf8")
    expect(Recipe.parse(raw).needs).toEqual(["a C compiler", "python3"])
  })

  test("a hand-written recipe declaring nothing is unaffected, and an unknown slug declares nothing", async () => {
    await using dir = await tmpdir()
    const options = { root: dir.path }
    await fs.mkdir(path.join(dir.path, "bare"), { recursive: true })
    await fs.writeFile(
      path.join(dir.path, "bare", "recipe.json"),
      JSON.stringify({ version: 1, name: "Bare", prompt: "Build" }),
      "utf8",
    )
    expect(await Recipe.needsOf("bare", options)).toEqual([])
    expect(await Recipe.needsOf("ghost", options)).toEqual([])
    expect(await Recipe.needsOf("../../etc", options)).toEqual([])
  })
})

describe("the shipped set declares needs where they are true — and nowhere else", () => {
  const bySlug = (slug: string) => RecipeBuiltin.BUILTINS.find((builtin) => builtin.slug === slug)

  test("the two C recipes declare a compiler", () => {
    for (const slug of ["hello-c", "pi-100-machin"]) {
      const needs = bySlug(slug)?.needs ?? []
      expect(needs.length).toBeGreaterThan(0)
      expect(Recipe.checkNeeds(needs, everything).every((check) => check.status === "present")).toBe(true)
      expect(Recipe.checkNeeds(needs, nothing).some((check) => check.status === "absent")).toBe(true)
    }
  })

  test("`install-health-check` declares NOTHING — a gate on the diagnostic is the diagnostic failing", () => {
    expect(bySlug("install-health-check")?.needs).toBeUndefined()
  })

  test("no builtin declares something nothing can check", () => {
    for (const builtin of RecipeBuiltin.BUILTINS)
      for (const check of Recipe.checkNeeds(builtin.needs ?? [], everything))
        expect({ slug: builtin.slug, fact: check.fact, status: check.status }).toEqual({
          slug: builtin.slug,
          fact: check.fact,
          status: "present",
        })
  })

  test("seeding writes the declarations into the folder the door reads", async () => {
    await using dir = await tmpdir()
    const options = { root: dir.path }
    await RecipeBuiltin.seed(options)
    expect(await Recipe.needsOf("hello-c", options)).toEqual(["a C compiler"])
    expect(await Recipe.needsOf("install-health-check", options)).toEqual([])
  })
})
