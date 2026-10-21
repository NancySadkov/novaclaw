import { useParams } from "@solidjs/router"
import { createMemo } from "solid-js"
import { useLayout } from "@/context/layout"
import { useResolvedSessionID } from "@/context/session-scope"
import { SessionRouteKey, SessionStateKey } from "@/utils/server-scope"
import { useSDK } from "@/context/sdk"
import { useServerSDK } from "@/context/server-sdk"
import { base64Encode } from "@novaclaw/core/util/encode"

export { useResolvedSessionID } from "@/context/session-scope"

export const useSessionKey = () => {
  const params = useParams()
  const sdk = useSDK()
  const serverSDK = useServerSDK()
  const serverScope = createMemo(() => serverSDK().scope)
  const directory = createMemo(() => base64Encode(sdk().directory))
  const workspaceKey = createMemo(() => SessionStateKey.from(serverScope(), SessionRouteKey.fromRoute(directory())))
  const sessionID = useResolvedSessionID()
  const scopedParams = new Proxy(params as Record<string, unknown>, {
    get: (target, key) => (key === "id" ? sessionID() : Reflect.get(target, key)),
  }) as typeof params
  const sessionKey = createMemo(() =>
    SessionStateKey.from(serverScope(), SessionRouteKey.fromRoute(directory(), sessionID())),
  )
  return { params: scopedParams, sessionKey, workspaceKey }
}

export const useSessionLayout = () => {
  const layout = useLayout()
  const { params, sessionKey, workspaceKey } = useSessionKey()
  return {
    params,
    sessionKey,
    workspaceKey,
    tabs: createMemo(() => layout.tabs(sessionKey)),
    view: createMemo(() => layout.view(sessionKey)),
  }
}
