import { defineConfig } from "electron-vite"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import appPlugin from "@novaclaw/app/vite"

import { resolveChannel } from "@novaclaw/script/channel"
import { copyServerRuntime } from "./scripts/server-runtime-assets"

const NOVACLAW_SERVER_DIST = "../novaclaw/dist/node"

const channel = resolveChannel()

const nodePtyPkg = `@lydell/node-pty-${process.platform}-${process.arch}`

const themePreloadSha256 = createHash("sha256")
  .update(readFileSync(new URL("../app/public/oc-theme-preload.js", import.meta.url)))
  .digest("base64")

const configuration = defineConfig({
  main: {
    define: {
      "import.meta.env.NOVACLAW_CHANNEL": JSON.stringify(channel),
      "import.meta.env.NOVACLAW_THEME_PRELOAD_SHA256": JSON.stringify(themePreloadSha256),
    },
    build: {
      reportCompressedSize: false,
      rollupOptions: {
        input: { index: "src/main/index.ts", sidecar: "src/main/sidecar.ts" },
      },
      externalizeDeps: {
        include: [nodePtyPkg, "audio-decode", "jimp", "link-preview-js", "sharp", "@mtcute/bun"],
        exclude: ["@novaclaw/core"],
      },
    },
    plugins: [
      {
        name: "novaclaw:text-assets",
        enforce: "pre",
        load(id) {
          if (id.endsWith(".ps1")) return `export default ${JSON.stringify(readFileSync(id, "utf8"))}`
        },
      },
      {
        name: "novaclaw:node-pty-narrower",
        enforce: "pre",
        resolveId(s) {
          if (s === "@lydell/node-pty") return nodePtyPkg
        },
      },
      {
        name: "novaclaw:copy-server-assets",
        async writeBundle() {
          const output = "./out/main/server-runtime"
          await copyServerRuntime(NOVACLAW_SERVER_DIST, output)
        },
      },
    ],
  },
  preload: {
    build: {
      reportCompressedSize: false,
      rollupOptions: {
        input: { index: "src/preload/index.ts" },
        output: {
          format: "cjs",
          entryFileNames: "[name].js",
        },
      },
    },
  },
  renderer: {
    plugins: [appPlugin],
    publicDir: "../../../app/public",
    root: "src/renderer",
    build: {
      rollupOptions: {
        input: {
          main: "src/renderer/index.html",
        },
      },
    },
  },
})

export default defineConfig(({ command }) => {
  const stage = command === "build" ? process.env.NOVACLAW_ELECTRON_BUILD_STAGE : undefined
  if (stage === undefined) return configuration
  if (stage !== "main" && stage !== "preload" && stage !== "renderer")
    throw new Error(`Unknown Electron build stage: ${stage}`)
  return { [stage]: configuration[stage] }
})
