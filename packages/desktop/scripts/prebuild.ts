#!/usr/bin/env bun
import { $ } from "bun"

import { buildMemoryBoundary } from "../../../script/lib/build-memory"
import { enforce } from "../../../script/lib/heavy-guard"
import { MINIMUM_COMMIT_BYTES } from "./build-memory"
import { sweepStrayServers } from "../../../script/lib/stray-servers"
import { resolveChannel } from "./utils"
import { prepareW64devkit } from "./prepare-w64devkit"
import { preparePortableGit } from "./prepare-portable-git"
import { prepareImageMagick } from "./prepare-imagemagick"
import { prepareRipgrep } from "./prepare-ripgrep"

const boundary = await buildMemoryBoundary()
if (!boundary.inherited)
  enforce("a desktop prebuild", process.argv, {
    minimumCommitBytes: MINIMUM_COMMIT_BYTES,
    committedReservationBytes: MINIMUM_COMMIT_BYTES,
    requireMeasurement: true,
  })
sweepStrayServers({ reason: "a desktop build" })

const channel = resolveChannel()

await prepareRipgrep()
await prepareW64devkit()
await preparePortableGit()
await prepareImageMagick()

await import("../../host/build").catch((error) => {
  const detail = String(error?.stderr?.toString().trim() || error)
  if (process.platform === "win32") {
    console.error(`the host module FAILED to build — refusing to package a Windows build without it.`)
    console.error(detail)
    process.exit(1)
  }
  console.warn(`WARNING: could not build the host module — the Bun runtime will have no file watcher here.`)
  console.warn(detail)
})
await $`bun --smol ./scripts/copy-icons.ts ${channel}`
await $`bun --smol ./scripts/copy-metainfo.ts ${channel}`

await (await import("../../dht/build")).buildDht({ development: channel === "dev" })

await import("../../watchdog/build")
