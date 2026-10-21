import { plugin } from "bun"
import { readFileSync } from "node:fs"
import { transformSync } from "@babel/core"
// @ts-expect-error — no types ship with the preset
import solid from "babel-preset-solid"
// @ts-expect-error — no types ship with the preset
import typescript from "@babel/preset-typescript"

plugin({
  name: "solid-tsx",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, (args) => {
      const source = readFileSync(args.path, "utf8")
      const result = transformSync(source, {
        filename: args.path,
        babelrc: false,
        configFile: false,
        sourceMaps: "inline",
        presets: [
          [typescript, {}],
          [solid, { generate: "dom", hydratable: false }],
        ],
      })
      return { contents: result?.code ?? source, loader: "js" }
    })
  },
})
