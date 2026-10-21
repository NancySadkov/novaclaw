import { $ } from "bun"

import { resolveChannel } from "./utils"

await $`bun ./scripts/copy-icons.ts ${resolveChannel()}`

await $`bun ../watchdog/build.ts`
await $`cd ../novaclaw && cmd /d /c script/build-node.bat`
