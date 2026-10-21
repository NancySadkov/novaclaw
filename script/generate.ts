#!/usr/bin/env bun

import { $ } from "bun"
import { fileURLToPath } from "node:url"
import path from "node:path"

const root = fileURLToPath(new URL("..", import.meta.url))
const openapi = path.join(root, "packages", "sdk", "openapi.json")

await $`bun dev generate > ${openapi}`.cwd(path.join(root, "packages", "novaclaw"))
await $`bun ./packages/sdk/js/script/build.ts`.cwd(root)

await $`bun run prettier --ignore-unknown --write packages/sdk/openapi.json packages/sdk/js/src/v2/gen`.cwd(root)
