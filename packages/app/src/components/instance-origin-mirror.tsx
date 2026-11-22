import { createEffect } from "solid-js"
import type { Component } from "solid-js"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { TICKET_REQUEST_HEADER, TICKET_REQUEST_HEADER_VALUE } from "@novaclaw/schema/ticket"
import { setAgentFilePlayerLabels } from "@/apps/agent-file-link"
import {
  setInstanceBase,
  setInstanceFileReader,
  setInstanceMediaNote,
  setInstanceTicketMinter,
} from "@/apps/instance-origin"

export const InstanceOriginMirror: Component = () => {
  const server = useServer()
  const global = useGlobal()
  const language = useLanguage()

  createEffect(() => {
    const conn = server.current
    setInstanceBase(conn?.http?.url)
    setInstanceFileReader(
      conn
        ? (directory, name) =>
            global
              .ensureServerCtx(conn)
              .sdk.client.file.read({ directory, path: name })
              .then((result) => result.data)
        : undefined,
    )
    setInstanceTicketMinter(
      conn
        ? async (directory, name) => {
            const result = await global
              .ensureServerCtx(conn)
              .sdk.client.v2.fs.readToken(
                { location: { directory }, path: name },
                { throwOnError: false, headers: { [TICKET_REQUEST_HEADER]: TICKET_REQUEST_HEADER_VALUE } },
              )
            return result.response.status === 200 ? result.data?.data.ticket : undefined
          }
        : undefined,
    )
  })

  createEffect(() => {
    setInstanceMediaNote(language.t("ui.fileMedia.state.unavailable", { kind: language.t("ui.fileMedia.kind.image") }))
    setAgentFilePlayerLabels({ save: language.t("session.media.save") })
  })

  return null
}
