export * as BrowserCdp from "./client"

export interface Cdp {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>
  on(method: string, handler: (params: any) => void): () => void
  close(): void
}

interface Pending {
  readonly resolve: (value: any) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export const connect = (url: string, timeoutMs = 10_000): Promise<Cdp> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const pending = new Map<number, Pending>()
    const listeners = new Map<string, Set<(params: any) => void>>()
    let nextId = 1
    let closed = false

    const failAll = (reason: string) => {
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer)
        entry.reject(new Error(`${reason} (waiting for response ${id})`))
      }
      pending.clear()
    }

    const handshake = setTimeout(() => {
      closed = true
      socket.close()
      reject(new Error(`no WebSocket connection to ${url} within ${timeoutMs} ms`))
    }, timeoutMs)

    socket.addEventListener("open", () => {
      clearTimeout(handshake)
      resolve({
        send<T>(method: string, params: Record<string, unknown> = {}) {
          if (closed) return Promise.reject(new Error("the browser connection is closed"))
          return new Promise<T>((settle, fail) => {
            const id = nextId++
            const timer = setTimeout(() => {
              pending.delete(id)
              fail(new Error(`${method} did not answer within ${timeoutMs} ms`))
            }, timeoutMs)
            pending.set(id, { resolve: settle as (value: any) => void, reject: fail, timer })
            socket.send(JSON.stringify({ id, method, params }))
          })
        },
        on(method: string, handler: (params: any) => void) {
          const set = listeners.get(method) ?? new Set()
          set.add(handler)
          listeners.set(method, set)
          return () => set.delete(handler)
        },
        close() {
          if (closed) return
          closed = true
          failAll("the browser connection closed")
          socket.close()
        },
      } satisfies Cdp)
    })

    socket.addEventListener("message", (event) => {
      let message: any
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (typeof message.id === "number") {
        const entry = pending.get(message.id)
        if (!entry) return
        pending.delete(message.id)
        clearTimeout(entry.timer)
        if (message.error) entry.reject(new Error(`${message.error.message ?? "protocol error"} (${message.error.code ?? "?"})`))
        else entry.resolve(message.result)
        return
      }
      if (typeof message.method === "string") for (const handler of listeners.get(message.method) ?? []) handler(message.params)
    })

    socket.addEventListener("error", () => {
      if (closed) return
      closed = true
      clearTimeout(handshake)
      failAll("the browser connection failed")
      reject(new Error(`cannot connect to ${url}`))
    })

    socket.addEventListener("close", () => {
      closed = true
      clearTimeout(handshake)
      failAll("the browser connection closed")
    })
  })
