
export type IdleRequest = {
  readonly method?: string | undefined
  setTimeout: (ms: number, callback?: () => void) => unknown
  once: (event: string, listener: () => void) => unknown
}

export type IdleResponse = {
  readonly writableEnded: boolean
  destroy: () => unknown
}

export function armBodyIdle(req: IdleRequest, res: IdleResponse, idleMs: number): boolean {
  if (idleMs <= 0) return false
  if (req.method === "GET" || req.method === "HEAD") return false
  req.setTimeout(idleMs, () => {
    if (!res.writableEnded) res.destroy()
  })
  const clear = () => req.setTimeout(0)
  req.once("end", clear)
  req.once("close", clear)
  return true
}
