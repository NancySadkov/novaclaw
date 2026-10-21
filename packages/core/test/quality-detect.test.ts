import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { QualityDetect } from "@novaclaw/core/session/runner/quality-detect"
import { QualityProvision } from "@novaclaw/core/session/runner/quality-provision"
import { tmpdir } from "./fixture/tmpdir"

describe("detecting quality commands from a project's own manifests", () => {
  test("it reads the manifest and proposes what the project declares", async () => {
    const dir = await tmpdir()
    try {
      await fs.writeFile(
        path.join(dir.path, "package.json"),
        JSON.stringify({ name: "fixture", scripts: { typecheck: "tsc -b --noEmit", test: "bun test" } }),
      )
      const proposal = await Effect.runPromise(QualityDetect.detect(dir.path))

      expect(proposal.commands.typecheck, "the manifest declares a typecheck script").toBeTruthy()
      expect(proposal.commands.test, "the manifest declares a test script").toBeTruthy()
      expect(proposal.evidence.length).toBeGreaterThan(0)
      expect(proposal.evidence.join("\n")).toContain("package.json")
    } finally {
      await dir[Symbol.asyncDispose]()
    }
  })

  test("an empty directory proposes nothing — it does not guess", async () => {
    const dir = await tmpdir()
    try {
      const proposal = await Effect.runPromise(QualityDetect.detect(dir.path))
      expect(Object.values(proposal.commands).filter(Boolean)).toEqual([])
      expect(proposal.evidence).toEqual([])
    } finally {
      await dir[Symbol.asyncDispose]()
    }
  })

  test("a directory that does not exist answers empty rather than failing the request", async () => {
    const proposal = await Effect.runPromise(QualityDetect.detect(path.join("does", "not", "exist")))
    expect(Object.values(proposal.commands).filter(Boolean)).toEqual([])
  })

  test("it reads exactly the files the manifest table declares, and no others", async () => {
    const dir = await tmpdir()
    try {
      const decoy = "not-a-manifest.json"
      expect(QualityProvision.MANIFEST_READS).not.toContain(decoy)
      await fs.writeFile(path.join(dir.path, decoy), JSON.stringify({ scripts: { test: "should-not-appear" } }))
      const proposal = await Effect.runPromise(QualityDetect.detect(dir.path))
      expect(proposal.evidence.join("\n")).not.toContain("should-not-appear")
      expect(QualityProvision.MANIFEST_READS.length).toBeGreaterThan(0)
    } finally {
      await dir[Symbol.asyncDispose]()
    }
  })
})
