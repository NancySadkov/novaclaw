import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { digestOf, parseArgs, renderManifest, splitManifestArg } from "./release-hashes"

const dir = mkdtempSync(join(tmpdir(), "novaclaw-hashes-"))

describe("release digests", () => {
  test("hashes a file and reports its size", async () => {
    const path = join(dir, "artifact.7z")
    writeFileSync(path, "novaclaw")
    const digest = await digestOf(path)
    expect(digest.sha256).toBe(new Bun.CryptoHasher("sha256").update("novaclaw").digest("hex"))
    expect(digest.bytes).toBe(8)
    expect(digest.name).toBe("artifact.7z")
  })

  test("renders coreutils format: two spaces, sorted, trailing newline", () => {
    const out = renderManifest([
      { name: "z.7z", sha256: "b".repeat(64), bytes: 1 },
      { name: "a.dmg", sha256: "a".repeat(64), bytes: 1 },
    ])
    expect(out).toBe(`${"a".repeat(64)}  a.dmg\n${"b".repeat(64)}  z.7z\n`)
  })

  test("REFUSES an empty manifest instead of writing one that verifies vacuously", () => {
    expect(() => renderManifest([])).toThrow(/verifies vacuously/)
  })

  test("refuses two artifacts sharing a basename", () => {
    expect(() =>
      renderManifest([
        { name: "same.7z", sha256: "a".repeat(64), bytes: 1 },
        { name: "same.7z", sha256: "b".repeat(64), bytes: 2 },
      ]),
    ).toThrow(/duplicate artifact name/)
  })

  test("the rendered manifest is stable across input order — a rebuild must diff clean", () => {
    const one = { name: "one.7z", sha256: "1".repeat(64), bytes: 1 }
    const two = { name: "two.dmg", sha256: "2".repeat(64), bytes: 2 }
    expect(renderManifest([one, two])).toBe(renderManifest([two, one]))
  })

  test("keeps EVERY artifact when --out is absent", () => {
    expect(parseArgs(["a.7z", "b.dmg"])).toEqual({ inputs: ["a.7z", "b.dmg"] })
  })

  test("takes --out's value and nothing else", () => {
    expect(parseArgs(["--out", "S", "a.7z"])).toEqual({ out: "S", inputs: ["a.7z"] })
    expect(parseArgs(["a.7z", "--out", "S", "b.dmg"])).toEqual({ out: "S", inputs: ["a.7z", "b.dmg"] })
  })
})

describe("splitting --manifest off the artifact list", () => {
  test("🔴 with NO flag every artifact survives — the first one used to vanish", () => {
    const argv = ["a.7z", "b.7z", "c.tar"]
    expect(splitManifestArg(argv)).toEqual({ rest: argv })
  })

  test("with the flag, both its tokens come out and the artifacts stay", () => {
    const split = splitManifestArg(["--manifest", "out.json", "a.7z", "b.7z"])
    expect(split.manifest).toBe("out.json")
    expect(split.rest).toEqual(["a.7z", "b.7z"])
  })

  test("the flag is honoured wherever it sits, not only first", () => {
    const split = splitManifestArg(["a.7z", "--manifest", "out.json", "b.7z"])
    expect(split.manifest).toBe("out.json")
    expect(split.rest).toEqual(["a.7z", "b.7z"])
  })

  test("a trailing flag with no value takes no artifact with it", () => {
    const split = splitManifestArg(["a.7z", "--manifest"])
    expect(split.manifest).toBeUndefined()
    expect(split.rest).toEqual(["a.7z"])
  })

  test("an empty argv stays empty rather than answering with a phantom", () => {
    expect(splitManifestArg([])).toEqual({ rest: [] })
  })
})
