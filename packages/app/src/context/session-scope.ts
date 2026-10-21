import { createContext, useContext, type Accessor } from "solid-js"
import { useParams } from "@solidjs/router"

export interface SessionScope {
  readonly sessionID: Accessor<string | undefined>
  readonly refresh: () => void
}

const SessionScopeContext = createContext<SessionScope>()

export const SessionScopeProvider = SessionScopeContext.Provider

export const useSessionScope = (): SessionScope | undefined => useContext(SessionScopeContext)

export const useResolvedSessionID = () => {
  const params = useParams<{ id?: string }>()
  const scope = useSessionScope()
  return (): string | undefined => (scope ? scope.sessionID() : params.id)
}
