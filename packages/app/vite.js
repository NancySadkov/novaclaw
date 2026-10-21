import { readFileSync } from "node:fs"
import { HTML_EMBED_CSP, HTML_EMBED_PATH } from "@novaclaw/schema/html-embed"
import { htmlEmbedBootstrap } from "@novaclaw/schema/html-embed-bootstrap"
import solidPlugin from "vite-plugin-solid"
import tailwindcss from "@tailwindcss/vite"
import { sequentialAssets } from "./build-assets.js"
import { serialMinification } from "./build-minify.js"
import { syntaxLanguages } from "./build-syntax.js"
import { fileURLToPath } from "url"

const theme = fileURLToPath(new URL("./public/oc-theme-preload.js", import.meta.url))
const slimShiki = fileURLToPath(new URL("./src/vendor/slim-shiki.js", import.meta.url))
const customThemesOnly = fileURLToPath(new URL("./src/vendor/custom-syntax-themes.js", import.meta.url))

const channel = (() => {
  const raw = process.env.NOVACLAW_CHANNEL
  if (raw === "dev" || raw === "beta" || raw === "prod") return raw
  if (process.env.NOVACLAW_CHANNEL === "latest") return "prod"
  return "dev"
})()

/**
 * @type {import("vite").PluginOption}
 */
export default [
  syntaxLanguages(),
  sequentialAssets(),
  serialMinification(),
  {
    name: "novaclaw:syntax-theme-boundary",
    enforce: "pre",
    resolveId(source) {
      if (source === "shiki") return slimShiki
      if (source === "@pierre/theming/themes") return customThemesOnly
    },
  },
  {
    name: "novaclaw-desktop:config",
    config() {
      return {
        build: {
          sourcemap: channel !== "prod",
          reportCompressedSize: false,
          rollupOptions: { maxParallelFileOps: 16 },
        },
        resolve: {
          alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
          },
        },
        define: {
          "import.meta.env.VITE_NOVACLAW_CHANNEL": JSON.stringify(channel),
        },
        worker: {
          format: "es",
        },
      }
    },
  },
  {
    name: "novaclaw-desktop:theme-preload",
    transformIndexHtml(html) {
      return html.replace(
        '<script id="oc-theme-preload-script" src="/oc-theme-preload.js"></script>',
        `<script id="oc-theme-preload-script">${readFileSync(theme, "utf8")}</script>`,
      )
    },
  },
  {
    name: "novaclaw:canvas-embed",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || req.url.replace(/^\/+/, "").split("?")[0] !== HTML_EMBED_PATH) return next()
        res.setHeader("content-type", "text/html; charset=utf-8")
        res.setHeader("content-security-policy", HTML_EMBED_CSP)
        res.end(htmlEmbedBootstrap())
      })
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: HTML_EMBED_PATH, source: htmlEmbedBootstrap() })
    },
  },
  tailwindcss(),
  solidPlugin(),
]
