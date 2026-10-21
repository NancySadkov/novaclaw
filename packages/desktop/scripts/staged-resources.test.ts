import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import type { Configuration } from "electron-builder"
import { hostLibraryName, verifyStagedResources, type StagedResource } from "./staged-resources"


const PE = Buffer.from([0x4d, 0x5a, 0x90, 0x00])
const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46])

let root: string
const warnings: string[] = []

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "novaclaw-staged-"))
  warnings.length = 0
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const stage = (to: string, files: Record<string, Buffer | string> = {}) => {
  const directory = path.join(root, to)
  mkdirSync(directory, { recursive: true })
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true })
    writeFileSync(path.join(directory, name), body)
  }
  return directory
}

const verify = (
  resources: readonly StagedResource[],
  channel: "dev" | "beta" | "prod" = "prod",
  platform: NodeJS.Platform = "win32",
) =>
  verifyStagedResources({
    resources,
    channel,
    platform,
    label: "staged resources",
    resolve: (entry) => path.join(root, entry.to),
    warn: (message) => warnings.push(message),
  })

const HOST: StagedResource = { from: "../host/build/", to: "host/" }
const DHT: StagedResource = { from: "../dht/build/", to: "dht/" }
const WATCHDOG: StagedResource = { from: "../watchdog/build/", to: "watchdog/" }
const SERVER: StagedResource = { from: "../novaclaw/dist/novaclaw-windows-x64/bin/", to: "server/" }
const RIPGREP: StagedResource = { from: "resources/third-party/ripgrep/", to: "third-party/ripgrep/" }
const PORTABLE_GIT: StagedResource = { from: "resources/third-party/portable-git/", to: "third-party/portable-git/" }

test("Windows packages require embedded Bash, SSH and Git", () => {
  stage(PORTABLE_GIT.to, { "usr/bin/bash.exe": PE })
  expect(() => verify([PORTABLE_GIT])).toThrow(/usr\\bin\\ssh\.exe is missing/)
  stage(PORTABLE_GIT.to, { "usr/bin/ssh.exe": PE })
  expect(() => verify([PORTABLE_GIT])).toThrow(/cmd\\git\.exe is missing/)
  stage(PORTABLE_GIT.to, { "cmd/git.exe": PE })
  expect(verify([PORTABLE_GIT])).toEqual([{ to: PORTABLE_GIT.to, verdict: "verified" }])
})

test("the native host module must be present, non-empty and built for THIS platform", () => {
  expect(() => verify([HOST])).toThrow(/host\/.*REQUIRED/)

  stage("host/", { "README.txt": "not a library" })
  expect(() => verify([HOST])).toThrow(/host\.dll is missing/)

  stage("host/", { "host.dll": "" })
  expect(() => verify([HOST])).toThrow(/present but EMPTY/)

  stage("host/", { "host.dll": ELF })
  expect(() => verify([HOST])).toThrow(/not a Windows PE image/)

  stage("host/", { "host.dll": PE })
  expect(verify([HOST])).toEqual([{ to: "host/", verdict: "verified" }])
})

test("macOS has no host backend, so its absence is not a degradation there", () => {
  expect(hostLibraryName("darwin")).toBeUndefined()
  expect(hostLibraryName("win32")).toBe("host.dll")
  expect(hostLibraryName("linux")).toBe("host.so")
  expect(verify([HOST], "prod", "darwin")).toEqual([{ to: "host/", verdict: "not-applicable" }])
})

test("an EMPTY staged directory fails exactly like a missing one", () => {
  stage("third-party/ripgrep/")
  expect(() => verify([RIPGREP])).toThrow(/holds no non-empty file/)

  stage("third-party/ripgrep/", { "rg.exe": PE })
  expect(verify([RIPGREP])).toEqual([{ to: "third-party/ripgrep/", verdict: "verified" }])
})

test("the DHT keeps its development exemption and loses it on a release channel", () => {
  expect(verify([DHT], "dev")).toEqual([{ to: "dht/", verdict: "absent" }])
  expect(warnings.join("\n")).toContain("DEVELOPMENT ONLY")

  expect(() => verify([DHT], "beta")).toThrow(/dht\/.*REQUIRED/)
  expect(() => verify([DHT], "prod")).toThrow(/dht\/.*REQUIRED/)
})

test("the watchdog is required because the desktop service cannot run without it", () => {
  expect(() => verify([WATCHDOG], "prod")).toThrow(/watchdog\/.*REQUIRED/)

  stage("watchdog/", { "novaclaw-watchdog.exe": ELF })
  expect(() => verify([WATCHDOG], "prod")).toThrow(/not a Windows PE image/)

  stage("watchdog/", { "novaclaw-watchdog.exe": PE })
  expect(verify([WATCHDOG], "prod")).toEqual([{ to: "watchdog/", verdict: "verified" }])
})

test("the server executable requires its bundled code and non-empty assets", () => {
  stage(SERVER.to, { "novaclaw.exe": PE })
  expect(() => verify([SERVER])).toThrow(/server\.mjs.*missing/)
  stage(SERVER.to, { "server.mjs": "export {}" })
  expect(() => verify([SERVER])).toThrow(/assets.*missing/)
  stage(SERVER.to + "assets/")
  expect(() => verify([SERVER])).toThrow(/assets.*empty/i)
  stage(SERVER.to, { "assets/fixture.bin": PE })
  expect(verify([SERVER])).toEqual([{ to: "server/", verdict: "verified" }])
})

test("a staged resource nobody classified fails the build by name", () => {
  stage("gpu-shaders/", { "shader.bin": PE })
  expect(() => verify([{ from: "../gpu/build/", to: "gpu-shaders/" }])).toThrow(
    /nothing says whether "gpu-shaders\/" may be missing/,
  )
})

test("every entry the packager actually copies is classified", async () => {
  const module = await import(`../electron-builder.config.ts?staged=${Date.now()}`)
  const resources = (module.default as Configuration).extraResources as readonly StagedResource[]

  expect(resources.length).toBeGreaterThan(3)
  expect(resources).toContainEqual({ from: "../host/build/", to: "host/" })

  for (const entry of resources) {
    stage(entry.to, {
      "host.dll": PE,
      "novaclaw-watchdog.exe": PE,
      "novaclaw.exe": PE,
      "server.mjs": "export {}",
      "assets/fixture.bin": PE,
      "usr/bin/bash.exe": PE,
      "usr/bin/ssh.exe": PE,
      "cmd/git.exe": PE,
      "placeholder.bin": PE,
    })
    expect(() => verify([entry])).not.toThrow()
  }
})
