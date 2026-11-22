import { onCleanup, onMount } from "solid-js"
import type { ServerConnection } from "@/context/server"
import { useServerSDK } from "@/context/server-sdk"
import { createSettledResource } from "@/utils/settled-resource"
import { novaGarbCan, novaGarbCheck, novaGarbStatus, type NovaGarbKind, type NovaGarbStatus } from "@/utils/novagarb-api"

const POLL_MS = 30_000

export function useNovaGarbStatus() {
  const sdk = useServerSDK()
  const server = () => sdk().server.http
  const [status, { refetch, mutate }] = createSettledResource<NovaGarbStatus, ServerConnection.HttpBase>(
    () => server(),
    (http, info) => novaGarbStatus(http, info.signal),
  )

  onMount(() => {
    const unsubscribe = sdk().event.listen((event) => {
      if ((event.details.type as string) === "novagarb.status.changed") void refetch()
    })
    const timer = setInterval(() => void refetch(), POLL_MS)
    onCleanup(() => {
      unsubscribe()
      clearInterval(timer)
    })
  })

  return {
    status: (): NovaGarbStatus | undefined => status(),
    can: (kind: NovaGarbKind) => novaGarbCan(status(), kind),
    refetch: () => void refetch(),
    check: () =>
      novaGarbCheck(server()).then((fresh) => {
        mutate(fresh)
        return fresh
      }),
  }
}
