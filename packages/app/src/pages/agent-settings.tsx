import { useNavigate, useParams, useSearchParams } from "@solidjs/router"
import { OfficerSettingsScreen } from "@/components/officer-settings-screen"
import { officerSettingsTabOf } from "@/apps/officer-settings-href"
import { useGlobal } from "@/context/global"
import { useServer } from "@/context/server"
import { AppPage } from "@/components/app-page"
import { Show } from "solid-js"

export function AgentSettingsPage() {
  const params = useParams<{ agentID: string }>()
  const [query] = useSearchParams<{ returnTo?: string; tab?: string; session?: string }>()
  const navigate = useNavigate()
  const global = useGlobal()
  const server = useServer()
  const dismiss = () => {
    const target = query.returnTo
    navigate(target?.startsWith("/") && !target.startsWith("//") ? target : "/tasks")
  }
  return (
    <AppPage class="flex flex-col overflow-clip">
      <Show when={`${server.key}\n${params.agentID}`} keyed>
        {(_identity) => (
          <OfficerSettingsScreen
            agentID={params.agentID}
            initialTab={officerSettingsTabOf(query.tab)}
            statsSession={query.session}
            onDismiss={dismiss}
            onChanged={() => {
              const conn = server.current ?? global.servers.list()[0]
              if (conn) global.ensureServerCtx(conn).agents.refetch()
            }}
          />
        )}
      </Show>
    </AppPage>
  )
}
