import { Show, createEffect, createSignal, type Accessor, type JSX } from "solid-js"
import { ModelsProvider } from "@/context/models"
import { SDKProvider } from "@/context/sdk"
import { useServerSDK } from "@/context/server-sdk"
import { useServerSync } from "@/context/server-sync"
import { SessionScopeProvider } from "@/context/session-scope"
import { cachedOfficerChat, rememberOfficerChat, resolveOfficerChat } from "@/apps/agent-list"
import { DirectoryDataProvider } from "@/pages/directory-layout"
import type { ServerConnection } from "@/context/server"

export function OfficerChatScope(props: {
  agentID: string
  serverKey: Accessor<ServerConnection.Key>
  create: boolean
  sessionID?: string
  pending: JSX.Element
  failed: (error: unknown) => JSX.Element
  absent: () => JSX.Element
  children: (sessionID: Accessor<string | undefined>) => JSX.Element
}) {
  const serverSDK = useServerSDK()
  const sync = useServerSync()
  const [revision, setRevision] = createSignal(0)
  const [chat, setChat] = createSignal<string>()
  const [directory, setDirectory] = createSignal<string>()
  const [failure, setFailure] = createSignal<unknown>()
  const [missing, setMissing] = createSignal(false)
  let run = 0

  const settle = async (mine: number, id: string, knownDirectory: string | undefined, rememberAs?: string) => {
    setChat(id)
    if (knownDirectory !== undefined) setDirectory(knownDirectory)
    const lineage = await sync()
      .session.lineage.resolve(id)
      .catch(() => undefined)
    if (mine !== run) return
    const resolved = lineage?.session.location.directory ?? knownDirectory
    if (resolved !== undefined) setDirectory(resolved)
    if (resolved !== undefined && rememberAs !== undefined) rememberOfficerChat(props.serverKey(), rememberAs, id, resolved)
  }

  createEffect(() => {
    const agent = props.agentID
    const key = props.serverKey()
    const pinned = props.sessionID
    revision()
    const mine = ++run
    setFailure(undefined)
    setMissing(false)
    if (pinned !== undefined) {
      setChat(pinned)
      setDirectory(sync().session.peek(pinned)?.location?.directory)
      void settle(mine, pinned, sync().session.peek(pinned)?.location?.directory).catch((error) => {
        if (mine === run) setFailure(error)
      })
      return
    }
    const known = cachedOfficerChat(key, agent)
    if (known !== undefined) {
      setChat(known.id)
      setDirectory(known.directory ?? sync().session.peek(known.id)?.location?.directory)
    } else {
      setChat(undefined)
      setDirectory(undefined)
    }
    void resolveOfficerChat(serverSDK().client.v2, { agentID: agent, create: props.create, serverKey: key })
      .then(async (id) => {
        if (mine !== run) return
        if (id === undefined) {
          setMissing(true)
          return
        }
        const cached = cachedOfficerChat(key, agent)
        const knownDirectory = cached?.directory ?? sync().session.peek(id)?.location?.directory
        if (knownDirectory === undefined && known?.id !== id) setDirectory(undefined)
        await settle(mine, id, knownDirectory, agent)
      })
      .catch((error) => {
        if (mine === run && known === undefined) setFailure(error)
      })
  })

  const sessionID = () => chat()
  return (
    <SessionScopeProvider value={{ sessionID, refresh: () => setRevision((n) => n + 1) }}>
      <Show when={!missing()} fallback={props.absent()}>
        <Show when={failure() === undefined} fallback={props.failed(failure())}>
          <Show when={directory()} fallback={props.pending}>
            <ModelsProvider directory={() => directory()!}>
              <SDKProvider directory={() => directory()!}>
                <DirectoryDataProvider directory={() => directory()!} server={props.serverKey}>
                  {props.children(sessionID)}
                </DirectoryDataProvider>
              </SDKProvider>
            </ModelsProvider>
          </Show>
        </Show>
      </Show>
    </SessionScopeProvider>
  )
}
