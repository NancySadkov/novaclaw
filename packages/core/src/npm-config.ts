export * as NpmConfig from "./npm-config"

import { fileURLToPath } from "url"
import { Effect } from "effect"
import { CommonJs } from "./util/common-js"

const npmPath = fileURLToPath(new URL("..", import.meta.url))

let depth = 0
let outerHad = false
let outerValue: string | undefined

const preservingNodeEnv = async <A>(read: () => Promise<A>): Promise<A> => {
  if (depth === 0) {
    outerHad = Object.hasOwn(process.env, "NODE_ENV")
    outerValue = process.env["NODE_ENV"]
  }
  depth++
  try {
    return await read()
  } finally {
    depth--
    if (depth === 0) {
      if (outerHad) process.env["NODE_ENV"] = outerValue as string
      else delete process.env["NODE_ENV"]
    }
  }
}

export const load = (dir: string) =>
  Effect.tryPromise({
    try: async () =>
      preservingNodeEnv(async () => {
        const [{ default: Config }, { definitions, flatten, nerfDarts, shorthands }] = await Promise.all([
          // @ts-expect-error npm does not publish types for this internal config API.
          CommonJs.load(() => import("@npmcli/config")),
          // @ts-expect-error npm does not publish types for this internal config API.
          CommonJs.load(() => import("@npmcli/config/lib/definitions/index.js")),
        ])
        const config = new Config({
          npmPath,
          cwd: dir,
          env: { ...process.env },
          argv: [process.execPath, process.execPath],
          execPath: process.execPath,
          platform: process.platform,
          definitions,
          flatten,
          nerfDarts,
          shorthands,
          warn: false,
        })
        await config.load()
        return config.flat as Record<string, unknown>
      }),
    catch: (cause) => cause,
  }).pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>))

export const registry = (dir: string) =>
  load(dir).pipe(
    Effect.map((config) => {
      const registry = typeof config.registry === "string" ? config.registry : "https://registry.npmjs.org"
      return registry.endsWith("/") ? registry.slice(0, -1) : registry
    }),
  )
