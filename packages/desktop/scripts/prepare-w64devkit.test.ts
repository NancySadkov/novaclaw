import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import {
  resolveW64devkitArchive,
  resolveW64devkitSupplySource,
  W64DEVKIT_ARCHIVE,
  W64DEVKIT_SHA256,
  W64DEVKIT_SOURCE_ARCHIVE,
  W64DEVKIT_SOURCE_SHA256,
  W64DEVKIT_SUPPLY_ARCHIVE,
  W64DEVKIT_SUPPLY_SOURCE,
  W64DEVKIT_RESOURCE,
  W64DEVKIT_VERSION,
} from "./prepare-w64devkit"

test("pins both the embedded Windows archive and its exact corresponding source", () => {
  expect(W64DEVKIT_VERSION).toBe("2.9.0")
  expect(W64DEVKIT_ARCHIVE).toBe("w64devkit-x64-2.9.0.7z.exe")
  expect(W64DEVKIT_SHA256).toMatch(/^[0-9a-f]{64}$/)
  expect(W64DEVKIT_SUPPLY_ARCHIVE.replaceAll("\\", "/")).toEndWith("/supply/w64devkit-x64-2.9.0.7z.exe")
  expect(resolveW64devkitArchive(undefined)).toBe(W64DEVKIT_SUPPLY_ARCHIVE)
  expect(resolveW64devkitArchive("./explicit-runtime.exe")).toEndWith("explicit-runtime.exe")
  expect(W64DEVKIT_SOURCE_ARCHIVE).toBe("source.tar")
  expect(W64DEVKIT_SOURCE_SHA256).toMatch(/^[0-9a-f]{64}$/)
  expect(W64DEVKIT_SUPPLY_SOURCE.replaceAll("\\", "/")).toEndWith("/supply/w64devkit-2.9.0-source.tar")
  expect(resolveW64devkitSupplySource(undefined)).toBe(W64DEVKIT_SUPPLY_SOURCE)
  expect(resolveW64devkitSupplySource("./explicit-source.tar")).toEndWith("explicit-source.tar")
})

test("🔴 the shipped kit answers to bash with its own shell, passing arguments and exit codes through", () => {
  if (process.platform !== "win32") return
  const bash = path.join(W64DEVKIT_RESOURCE, "bin", "bash.exe")
  if (!existsSync(bash)) return
  const run = Bun.spawnSync([bash, "-c", 'echo "$1|$2"; [[ -n "$2" ]] && exit 7', "zero", "one", "two words"])
  expect(run.stdout.toString().trim()).toBe("one|two words")
  expect(run.exitCode).toBe(7)
})
