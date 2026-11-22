import { Show, createMemo } from "solid-js"
import { SessionContextTab } from "@/components/session"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { ServerConnection, useServer } from "@/context/server"
import { OfficerChatScope } from "@/pages/officer-chat-scope"
import { describeFailure } from "@/utils/failure-copy"

export function OfficerStatsPanel(props: { agentID: string; sessionID?: string }) {
  const language = useLanguage()
  const global = useGlobal()
  const server = useServer()
  const serverKey = createMemo(() => {
    const connection = server.current ?? global.servers.list()[0]
    return connection ? ServerConnection.key(connection) : undefined
  })
  const note = (text: string) => (
    <p data-slot="officer-stats-note" class="px-4 py-6 text-center text-xs text-v2-text-text-muted">
      {text}
    </p>
  )
  return (
    <Show when={serverKey()} keyed>
      {(key) => (
        <OfficerChatScope
          agentID={props.agentID}
          serverKey={() => key}
          create={false}
          sessionID={props.sessionID}
          pending={
            <div class="flex h-full items-center justify-center p-8" aria-busy="true" data-slot="officer-stats-loading">
              <span class="size-2 animate-pulse rounded-full bg-v2-text-text-muted" />
            </div>
          }
          failed={(error) => note(describeFailure(error, { operation: "load these stats" }).detail)}
          absent={() => note(language.t("context.officerStats.noChat"))}
        >
          {() => <SessionContextTab />}
        </OfficerChatScope>
      )}
    </Show>
  )
}
