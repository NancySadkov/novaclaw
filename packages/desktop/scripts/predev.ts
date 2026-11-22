import { $ } from "bun"
import path from "node:path"

import { resolveChannel } from "./utils"

await $`bun ./scripts/copy-icons.ts ${resolveChannel()}`

await $`bun ../watchdog/build.ts`
await $`cmd /d /c ${path.join("script", "build-node.bat")}`.cwd("../novaclaw")
