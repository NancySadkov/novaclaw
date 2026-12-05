import { describe, expect, test } from "bun:test"
import { Glob } from "bun"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path, { join } from "node:path"
import { ProcessClaim } from "../src/util/process-claim"
import { InstanceLock } from "../src/database/instance-lock"

describe("a stored pid is only the same process within the boot that recorded it", () => {
  const booted = 1_000_000_000
  const probe = (alive: boolean, created?: number): ProcessClaim.Probe => ({
    alive: () => alive,
    bootedAt: booted,
    createdAt: () => created,
  })

  test("a live pid claimed in this boot is held", () => {
    expect(ProcessClaim.held({ pid: 42, startedAt: booted + 5_000 }, probe(true))).toBe(true)
    expect(ProcessClaim.held({ pid: 42, startedAt: booted + 5_000 }, probe(true, booted + 4_100))).toBe(true)
  })

  test("🔴 a claim from before the last boot is stale even though its pid number is alive again", () => {
    expect(ProcessClaim.held({ pid: 42, startedAt: booted - 25 * 86_400_000 }, probe(true))).toBe(false)
  })

  test("🔴 a claim is stale when its pid now belongs to a program started after the claim", () => {
    expect(ProcessClaim.held({ pid: 15884, startedAt: booted + 5_000 }, probe(true, booted + 5_000 + 9_000_000))).toBe(false)
  })

  test("a dead pid is never held", () => {
    expect(ProcessClaim.held({ pid: 42, startedAt: booted + 5_000 }, probe(false))).toBe(false)
  })

  test("this process is held by its own fresh claim, and its creation time is read from the system", () => {
    const created = ProcessClaim.createdAt(process.pid)
    expect(created).toBeDefined()
    expect(created!).toBeLessThanOrEqual(Date.now())
    expect(ProcessClaim.held(ProcessClaim.mine())).toBe(true)
  })

  test("a Linux stat line gives the start in clock ticks after boot", () => {
    const stat = "123 (bun (worker)) S 1 123 123 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 4500 0 0"
    expect(ProcessClaim.linuxCreatedAt(stat, booted)).toBe(booted + 45_000)
  })

  test("🔴 the instance lock is reclaimed after a reboot recycled the owner's pid", () => {
    const dir = mkdtempSync(join(tmpdir(), "process-claim-"))
    try {
      const databaseFile = join(dir, "novaclaw.db")
      const beforeBoot = ProcessClaim.bootedAt() - 25 * 86_400_000
      writeFileSync(InstanceLock.lockFileFor(databaseFile), JSON.stringify({ pid: process.pid, startedAt: beforeBoot }))
      InstanceLock.claim(databaseFile)()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("🔴 the instance lock is reclaimed when another program took the owner's pid in the same boot", () => {
    const dir = mkdtempSync(join(tmpdir(), "process-claim-"))
    try {
      const databaseFile = join(dir, "novaclaw.db")
      const created = ProcessClaim.createdAt(process.pid)!
      writeFileSync(InstanceLock.lockFileFor(databaseFile), JSON.stringify({ pid: process.pid, startedAt: created - 60_000 }))
      InstanceLock.claim(databaseFile)()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("🔴 no other module trusts a stored pid by probing it bare", async () => {
    const root = path.resolve(import.meta.dir, "..", "..")
    const allowed = new Map([
      ["core/src/util/process-claim.ts", "the one place a stored claim is judged"],
      ["core/src/util/child-liveness.ts", "probes children this process spawned and still holds"],
    ])
    const found: string[] = []
    for await (const file of new Glob("{core,desktop,novaclaw,server,watchdog}/src/**/*.ts").scan(root)) {
      const normalized = file.replaceAll("\\", "/")
      if (normalized.includes(".test.")) continue
      const text = await Bun.file(path.join(root, file)).text()
      if (/process\.kill\([^,()]+,\s*0\)/.test(text) && !allowed.has(normalized)) found.push(normalized)
    }
    expect(found).toEqual([])
  })
})
