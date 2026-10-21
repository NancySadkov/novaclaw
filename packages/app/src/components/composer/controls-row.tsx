import { createEffect, createMemo, onCleanup, Show } from "solid-js"
import { createSettledResource } from "@/utils/settled-resource"
import { projectsApi } from "@/utils/projects-api"
import type { WorkProject } from "@novaclaw/schema/work-project"
import { useTunePanelOpener, type ComposerFeaturesControlState } from "./features-control"
import { ComposerAgentControl } from "./agent-control"
import { useDirectoryPicker } from "@/components/directory-picker"
import { useLanguage } from "@/context/language"
import { useServer, type ServerConnection } from "@/context/server"
import { useGlobal } from "@/context/global"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import { failureDescription } from "@/utils/failure-copy"
import { canPickProject, type ComposerAgentControlState } from "./agent-option"
import { GOVERNING_ID } from "@/apps/contacts"

export type ComposerControlsRowState = {
  sessionControls: boolean
  agentVisible: boolean
  features: ComposerFeaturesControlState
  agent: ComposerAgentControlState
}

export function ComposerControlsRow(props: { state: ComposerControlsRowState }) {
  const tune = useTunePanelOpener(() => props.state.features)
  const language = useLanguage()
  const pickDirectory = useDirectoryPicker()
  const server = useServer()
  const global = useGlobal()
  const sync = useServerSync()
  const [projects, { refetch }] = createSettledResource<WorkProject.Snapshot, ServerConnection.Any>(
    () => (props.state.features.agent ? server.current : undefined),
    (connection, { signal }) => projectsApi(connection.http, signal).list(),
  )
  const project = createMemo(() => {
    const snapshot = projects()
    const assignment = snapshot?.officers.find((officer) => officer.id === props.state.features.agent)
    return snapshot?.projects.find((entry) => entry.id === assignment?.projectID)
  })
  createEffect(() => {
    if (!props.state.features.agent || !server.current) return
    const timer = setInterval(() => {
      if (!projects.loading) void refetch()
    }, 5000)
    onCleanup(() => clearInterval(timer))
  })

  const pickProject = () => {
    const conn = server.current
    const agentID = props.state.features.agent
    if (!conn || !agentID || agentID === GOVERNING_ID) return
    pickDirectory({
      server: conn,
      title: language.t("prompt.agent.project.pick"),
      onSelect: (result) => {
        const picked = Array.isArray(result) ? result[0] : result
        if (!picked) return
        void sync()
          .updateConfig({ agents: { [agentID]: { directory: picked } } } as never)
          /**
           * 🔴 **The WRITE is not the update** (owner, 2026-08-28: *"picking a new project folder by
           * clicking project button in the chat windows doesn't change the current project: it still
           * says 'No project'"*). The chip reads the shared roster resource, and a config PATCH does
           * not touch it — so the folder changed on the server and the control that changed it went
           * on reporting the old value. A picker that reports success and shows no change is
           * indistinguishable from one that is broken.
           *
           * ⚠️ The same two lines Tune runs after a save, for the same reason and against the same
           * resource. That is the tell: this was a THIRD writer of a value two other writers already
           * knew had to be re-read.
           */
          .then(() => {
            const current = server.current
            if (current) global.ensureServerCtx(current).agents.refetch()
          })
          .catch((error: unknown) => {
            showToast({ variant: "error", title: language.t("agentConfig.saveFailed"), description: failureDescription(error) })
          })
      },
    })
  }
  return (
    <>
      {/* ⚠️ Gated on `sessionControls` ALONE, not on `agentVisible`. The two differ on the
          NEW-SESSION composer — `agentVisible` is `!!sessionID()` while `sessionControls` is
          "new-session OR active session" — so requiring both would have removed the tuning panel from
          the composer where a chat is about to START, which is exactly where its per-chat switches are
          worth setting in advance. Retiring the Tune button made that gap possible, and it is the kind
          a diff does not show: the control simply stops being rendered. The chip carries its own
          `options.length > 0` guard, so it still shows nothing when no colleague has resolved. */}
      <Show when={props.state.sessionControls}>
        {/* WHOSE chat this is — the folder chip's replacement. A chat's folder is its colleague's
            folder now, so the question the composer can still usefully answer is who owns this work. */}
        <ComposerAgentControl
          state={{
            ...props.state.agent,
            project: project(),
            projectState: projects.failed ? "failed" : projects() ? "ready" : "loading",
            onOpenConfig: tune.open,
            onPickProject:
              props.state.features.agent === GOVERNING_ID || !canPickProject(props.state.agent)
                ? undefined
                : pickProject,
            modeSuffix: tune.modeSuffix,
            unattended: tune.unattended,
          }}
        />
      </Show>
    </>
  )
}
