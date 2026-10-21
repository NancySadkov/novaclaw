import type { CommunityDht } from "@novaclaw/core/community/dht"

export const scripted = (replies: ReadonlyArray<string | undefined>) => {
  const state = {
    starts: 0,
    written: [] as Array<string>,
    stopped: 0,
    kill: undefined as undefined | (() => void),
  }
  const start = () => {
    state.starts += 1
    let onLine: ((line: string) => void) | undefined
    let onExit: (() => void) | undefined
    state.kill = () => onExit?.()
    const node: CommunityDht.Node = {
      write: (line) => {
        state.written.push(line.trim())
        const reply = replies[state.written.length - 1]
        if (reply !== undefined) queueMicrotask(() => onLine?.(reply))
      },
      onLine: (handler) => {
        onLine = handler
      },
      onExit: (handler) => {
        onExit = handler
      },
      stop: () => {
        state.stopped += 1
      },
    }
    return node
  }
  return { state, start }
}

export const absent = () => undefined

export const peers = (addresses: ReadonlyArray<string>) => JSON.stringify({ peers: addresses })
