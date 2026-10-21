import { createMemo, type Accessor } from "solid-js"
import { base64Encode } from "@novaclaw/core/util/encode"
import { useSDK } from "@/context/sdk"
import { useServerSDK } from "@/context/server-sdk"
import { useServerSync } from "@/context/server-sync"
import { Persist } from "@/utils/persist"
import { SessionRouteKey, SessionStateKey } from "@/utils/server-scope"

export function useSessionView(sessionID: Accessor<string | undefined>) {
  const sdk = useSDK()
  const serverSDK = useServerSDK()
  const serverSync = useServerSync()

  const scope = createMemo(() => serverSDK().scope)
  const directory = createMemo(() => sdk().directory)
  const sessionKey = createMemo(() =>
    SessionStateKey.from(scope(), SessionRouteKey.fromRoute(base64Encode(directory()), sessionID())),
  )
  const record = createMemo(() => {
    const id = sessionID()
    return id ? serverSync().session.get(id) : undefined
  })
  const working = createMemo(() => {
    const id = sessionID()
    return id ? serverSync().session.data.session_working(id) : false
  })
  const persistTarget = (key: string, legacy?: string[]) =>
    Persist.serverScoped(scope(), directory(), sessionID(), key, legacy)

  return { sessionID, scope, directory, sessionKey, record, working, persistTarget }
}

export type SessionView = ReturnType<typeof useSessionView>
