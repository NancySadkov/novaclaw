#!/usr/bin/env bun
import { existsSync, mkdirSync } from "node:fs"
import path from "node:path"

import { prepareW64devkit, W64DEVKIT_RESOURCE, W64DEVKIT_VERSION } from "../desktop/scripts/prepare-w64devkit"

const root = path.dirname(Bun.fileURLToPath(import.meta.url))
const out = path.join(root, "build")
mkdirSync(out, { recursive: true })

const compiler = async (): Promise<{ cxx: string; bin?: string }> => {
  const explicit = process.env["HOST_CXX"]
  if (explicit) return path.isAbsolute(explicit) ? { cxx: explicit, bin: path.dirname(explicit) } : { cxx: explicit }
  if (process.platform !== "win32") return { cxx: "g++" }

  await prepareW64devkit()
  const bin = path.join(W64DEVKIT_RESOURCE, "bin")
  const cxx = path.join(bin, "g++.exe")
  if (existsSync(cxx)) return { cxx, bin }
  throw new Error(
    `host: the shipped w64devkit ${W64DEVKIT_VERSION} is not at ${bin}, and a system g++ is not an ` +
      "acceptable substitute — it would link against runtime DLLs that exist only on this machine. " +
      "Provisioning runs automatically here, so this means it failed: check the network and rerun, " +
      "or set HOST_CXX to another copy of the same kit.",
  )
}

const { cxx, bin } = await compiler()

const env = (() => {
  if (!bin) return undefined
  const scrubbed = { ...process.env }
  for (const key of Object.keys(scrubbed)) if (key.toLowerCase() === "path") delete scrubbed[key]
  scrubbed["PATH"] = bin
  return scrubbed
})()

const sources = [path.join(root, "src", process.platform === "win32" ? "watch_win32.cc" : "watch_linux.cc")]
const target = path.join(out, `host.${process.platform === "win32" ? "dll" : process.platform === "darwin" ? "dylib" : "so"}`)

const argv = [
  cxx,
  "-shared",
  "-std=c++17",
  "-O2",
  "-g",
  "-fno-omit-frame-pointer",
  "-Wall",
  "-Wextra",
  `-I${path.join(root, "include")}`,
  ...sources,
  "-o",
  target,
]
if (process.platform !== "win32") argv.push("-fPIC", "-pthread")
// ⚠️ Statically linked runtime on Windows: the DLL must not depend on a libstdc++/libwinpthread that
// only exists inside w64devkit's own bin directory, or it loads on the build machine and nowhere else.
else argv.push("-static", "-static-libgcc", "-static-libstdc++")

console.log(argv.join(" "))
const result = Bun.spawnSync(argv, { stdout: "inherit", stderr: "inherit", env })
if (result.exitCode !== 0) {
  console.error(`\nhost: build FAILED (exit ${result.exitCode})`)
  process.exit(result.exitCode ?? 1)
}
console.log(`host: built ${target}`)
