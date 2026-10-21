export * as OAuthLoopback from "./oauth-loopback"

import { spawn } from "node:child_process"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { Effect } from "effect"
import { ConnectError } from "./driver"
import { OauthCallbackPage } from "../oauth/page"


export interface Loopback {
  readonly redirectUri: string
  readonly waitForCode: Promise<string>
}

export interface LoopbackParams {
  readonly expectedState: string
  readonly provider?: string
  readonly timeoutMs?: number
  readonly port?: number
  readonly redirectUri?: string
}

export type LoopbackFactory = (
  params: LoopbackParams,
) => Effect.Effect<Loopback, ConnectError, import("effect").Scope.Scope>

export const startLoopback: LoopbackFactory = (params) =>
  Effect.gen(function* () {
    let resolveCode!: (code: string) => void
    let rejectCode!: (error: Error) => void
    let settled = false
    const codePromise = new Promise<string>((resolve, reject) => {
      resolveCode = (code) => {
        if (settled) return
        settled = true
        resolve(code)
      }
      rejectCode = (error) => {
        if (settled) return
        settled = true
        reject(error)
      }
    })

    const handler = (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.pathname !== "/") {
        res.writeHead(404)
        res.end("Not found")
        return
      }
      const code = url.searchParams.get("code")
      const state = url.searchParams.get("state")
      const error = url.searchParams.get("error")
      const errorDescription = url.searchParams.get("error_description")
      const page = (status: 200 | 400, html: string) => {
        res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" })
        res.end(html)
      }
      if (state !== params.expectedState) {
        page(
          400,
          OauthCallbackPage.error("This sign-in link doesn't match the request — start again.", {
            provider: params.provider,
          }),
        )
        return
      }
      if (error) {
        const message = errorDescription || error
        page(200, OauthCallbackPage.error(message, { provider: params.provider }))
        rejectCode(new Error(message))
        return
      }
      if (!code) {
        page(400, OauthCallbackPage.error("No authorization code in the redirect.", { provider: params.provider }))
        return
      }
      page(200, OauthCallbackPage.success({ provider: params.provider }))
      resolveCode(code)
    }

    const server = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          new Promise<ReturnType<typeof createServer>>((resolve, reject) => {
            const s = createServer(handler)
            s.once("error", reject)
            s.listen(params.port ?? 0, "127.0.0.1", () => resolve(s))
          }),
        catch: (error) => {
          const busy = (error as { code?: string })?.code === "EADDRINUSE" && params.port !== undefined
          return new ConnectError({
            reason: busy
              ? `The sign-in port ${params.port} is already in use — close whatever is using it (another sign-in, or another app) and try again.`
              : `Could not start the local sign-in listener: ${String(error)}`,
          })
        },
      }),
      (s) =>
        Effect.sync(() => {
          try {
            s.close()
          } catch {
            /* already closed */
          }
          rejectCode(new Error("Sign-in cancelled."))
        }),
    )

    const address = server.address()
    const port = typeof address === "object" && address !== null ? address.port : 0
    if (port === 0)
      return yield* Effect.fail(new ConnectError({ reason: "Could not bind the local sign-in listener." }))

    const timeoutMs = params.timeoutMs ?? 5 * 60 * 1000
    const timer = setTimeout(
      () => rejectCode(new Error("Timed out waiting for the browser sign-in — try again.")),
      timeoutMs,
    )
    yield* Effect.addFinalizer(() => Effect.sync(() => clearTimeout(timer)))

    return { redirectUri: params.redirectUri ?? `http://127.0.0.1:${port}/`, waitForCode: codePromise }
  })

export const openBrowser = (url: string): Effect.Effect<void> =>
  Effect.sync(() => {
    try {
      const platform = process.platform
      const [command, args] =
        platform === "win32"
          ? (["rundll32.exe", ["url.dll,FileProtocolHandler", url]] as const)
          : platform === "darwin"
            ? (["open", [url]] as const)
            : (["xdg-open", [url]] as const)
      const child = spawn(command, [...args], { detached: true, stdio: "ignore" })
      child.once("error", () => {
        /* no browser here — the user opens the URL from the instructions */
      })
      child.unref()
    } catch {
      /* ignore — the instructions carry the URL */
    }
  })
