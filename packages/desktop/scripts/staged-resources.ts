import { closeSync, existsSync, openSync, readdirSync, readSync, statSync, type Dirent } from "node:fs"
import path from "node:path"

import type { Channel } from "./utils"

export type StagingRequirement =
  | "required"
  /** Tolerated on the non-publishable development channel only — the DHT's existing exemption. */
  | "release-only"
  /** Legitimately absent on some machines; reported, never fatal. */
  | "optional"

export type StagedResource = { readonly from: string; readonly to: string }

type Policy = {
  readonly requirement: StagingRequirement
  readonly contents?: readonly string[]
  readonly binary?: (platform: NodeJS.Platform) => string | readonly string[] | undefined
}

export function hostLibraryName(platform: NodeJS.Platform): string | undefined {
  if (platform === "win32") return "host.dll"
  if (platform === "darwin") return undefined
  return "host.so"
}

const POLICIES: Readonly<Record<string, Policy>> = {
  "icons/": { requirement: "required" },
  "host/": {
    requirement: "required",
    binary: hostLibraryName,
  },
  "dht/": { requirement: "release-only" },
  "watchdog/": {
    requirement: "required",
    binary: (platform) => (platform === "win32" ? "novaclaw-watchdog.exe" : "novaclaw-watchdog"),
  },
  "third-party/ripgrep/": { requirement: "required" },
  "third-party/w64devkit/": { requirement: "required" },
  "third-party/portable-git/": {
    requirement: "required",
    binary: (platform) => (platform === "win32" ? ["usr/bin/bash.exe", "usr/bin/ssh.exe", "cmd/git.exe"] : undefined),
  },
  "third-party/imagemagick/": { requirement: "required" },
  "server/": {
    requirement: "release-only",
    contents: ["server.mjs", "assets"],
    binary: (platform) => (platform === "win32" ? "novaclaw.exe" : "novaclaw"),
  },
}

const MAGIC: Partial<Record<NodeJS.Platform, { readonly bytes: readonly number[]; readonly name: string }>> = {
  win32: { bytes: [0x4d, 0x5a], name: "a Windows PE image" },
  linux: { bytes: [0x7f, 0x45, 0x4c, 0x46], name: "an ELF image" },
}

function isRequired(policy: Policy, channel: Channel): boolean {
  if (policy.requirement === "required") return true
  if (policy.requirement === "optional") return false
  return channel !== "dev"
}

function firstFile(directory: string, depth = 3): string | undefined {
  let entries: Dirent<string>[]
  try {
    entries = readdirSync(directory, { withFileTypes: true, encoding: "utf8" })
  } catch {
    return undefined
  }
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isFile()) {
      try {
        if (statSync(full).size > 0) return full
      } catch {
        /* vanished between readdir and stat — not a file we can count on */
      }
      continue
    }
    if (entry.isDirectory() && depth > 0) {
      const found = firstFile(full, depth - 1)
      if (found) return found
    }
  }
  return undefined
}

function assertNativeBinary(file: string, platform: NodeJS.Platform, label: string) {
  const size = statSync(file).size
  if (size === 0) throw new Error(`${label}: ${file} is present but EMPTY — a zero-byte artifact is not a build`)
  const magic = MAGIC[platform]
  if (!magic) return
  const head = Buffer.alloc(magic.bytes.length)
  const handle = openSync(file, "r")
  try {
    readSync(handle, head, 0, head.length, 0)
  } finally {
    closeSync(handle)
  }
  for (const [index, byte] of magic.bytes.entries())
    if (head[index] !== byte)
      throw new Error(
        `${label}: ${file} is not ${magic.name} — this build targets ${platform}, so the staged artifact ` +
          `was built for something else (or is a placeholder). Rebuild it on this platform.`,
      )
}

export type StagedResourceVerdict = { readonly to: string; readonly verdict: "verified" | "absent" | "not-applicable" }

export function verifyStagedResources(input: {
  readonly resources: readonly StagedResource[]
  readonly channel: Channel
  readonly resolve: (entry: StagedResource) => string
  readonly platform?: NodeJS.Platform
  readonly label: string
  readonly warn?: (message: string) => void
}): readonly StagedResourceVerdict[] {
  const platform = input.platform ?? process.platform
  const warn = input.warn ?? ((message: string) => console.warn(message))
  return input.resources.map((entry): StagedResourceVerdict => {
    const policy = POLICIES[entry.to]
    if (!policy)
      throw new Error(
        `${input.label}: nothing says whether "${entry.to}" may be missing. Every extraResources entry ` +
          `needs a policy in scripts/staged-resources.ts — an unclassified native tree is exactly how ` +
          `a resource ships absent with the build log green.`,
      )

    const directory = input.resolve(entry)
    const required = isRequired(policy, input.channel)
    const binary = policy.binary?.(platform)
    if (policy.binary && !binary) return { to: entry.to, verdict: "not-applicable" }

    if (!existsSync(directory)) {
      if (required) throw new Error(`${input.label}: "${entry.to}" is REQUIRED and ${directory} does not exist`)
      warn(`DEVELOPMENT ONLY: packaging without "${entry.to}" (${directory} does not exist).`)
      return { to: entry.to, verdict: "absent" }
    }

    for (const name of policy.contents ?? []) {
      const file = path.join(directory, name)
      const present = existsSync(file) && (statSync(file).isFile() ? statSync(file).size > 0 : firstFile(file))
      if (!present) {
        if (required) throw new Error(`${input.label}: "${entry.to}" is REQUIRED and ${file} is missing or empty`)
        warn(`DEVELOPMENT ONLY: packaging without "${entry.to}" (${file} is missing or empty).`)
        return { to: entry.to, verdict: "absent" }
      }
    }
    if (binary) {
      for (const name of typeof binary === "string" ? [binary] : binary) {
        const file = path.join(directory, name)
        if (!existsSync(file)) {
          if (required)
            throw new Error(`${input.label}: "${entry.to}" is REQUIRED and ${file} is missing from ${directory}`)
          warn(`DEVELOPMENT ONLY: packaging without "${entry.to}" (${file} is missing).`)
          return { to: entry.to, verdict: "absent" }
        }
        assertNativeBinary(file, platform, input.label)
      }
      return { to: entry.to, verdict: "verified" }
    }

    if (!firstFile(directory)) {
      if (required)
        throw new Error(`${input.label}: "${entry.to}" is REQUIRED and ${directory} holds no non-empty file`)
      warn(`DEVELOPMENT ONLY: packaging without "${entry.to}" (${directory} is empty).`)
      return { to: entry.to, verdict: "absent" }
    }
    return { to: entry.to, verdict: "verified" }
  })
}

export function packagedResourcesDirectory(appOutDir: string, platform: NodeJS.Platform): string {
  if (platform !== "darwin") return path.join(appOutDir, "resources")
  const bundle = readdirSync(appOutDir).find((entry) => entry.toLowerCase().endsWith(".app"))
  if (!bundle) throw new Error(`packaged application: no .app bundle in ${appOutDir}`)
  return path.join(appOutDir, bundle, "Contents", "Resources")
}
