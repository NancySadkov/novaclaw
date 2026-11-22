export * as SessionWorkerCommand from "./command"

import path from "node:path"
import { fileURLToPath } from "node:url"

declare const NOVACLAW_STANDALONE_BINARY: boolean | undefined

export interface Command {
  readonly command: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  readonly workerPath: string
}

export function make(input: {
  readonly moduleURL: string
  readonly execPath: string
  readonly electron: boolean
  readonly standalone?: boolean
}): Command {
  const serverPath = fileURLToPath(input.moduleURL)
  const basename = path.basename(serverPath)
  const workerPath =
    input.standalone
      ? "__session-worker"
      : basename === "novaclaw-server.js"
      ? path.join(path.dirname(serverPath), "novaclaw-session-worker.js")
      : basename === "command.ts"
        ?
          path.join(path.dirname(serverPath), "..", "session-worker-node.ts")
        : path.join(path.dirname(serverPath), "session-worker-node.js")
  return {
    command: [input.execPath, workerPath],
    env: { ...(input.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}), NOVACLAW_SKIP_MIGRATE: "1" },
    workerPath,
  }
}

export interface NodeWorker {
  readonly runtime: string
  readonly entry: string
}

let nodeWorker: NodeWorker | undefined

export const useNodeWorker = (worker: NodeWorker | undefined): void => {
  nodeWorker = worker
}

export const forNodeWorker = (worker: NodeWorker): Command => ({
  command: [worker.runtime, worker.entry],
  env: { ELECTRON_RUN_AS_NODE: "1", NOVACLAW_SKIP_MIGRATE: "1" },
  workerPath: worker.entry,
})

export const current = (): Command =>
  nodeWorker !== undefined
    ? forNodeWorker(nodeWorker)
    : make({
        moduleURL: import.meta.url,
        execPath: process.execPath,
        electron: process.versions.electron !== undefined,
        standalone: typeof NOVACLAW_STANDALONE_BINARY === "boolean" && NOVACLAW_STANDALONE_BINARY,
      })
