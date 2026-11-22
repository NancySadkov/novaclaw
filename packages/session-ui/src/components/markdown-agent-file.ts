import { AGENT_FILE_PATH_ATTRIBUTE, AGENT_MEDIA_ATTRIBUTE, type HostFileResolver } from "@novaclaw/ui/context/marked"

export function handleAgentFileClick(event: MouseEvent, getResolver: () => HostFileResolver | undefined): boolean {
  const target = event.target
  if (!(target instanceof Element)) return false
  const anchor = target.closest(`a[${AGENT_FILE_PATH_ATTRIBUTE}]`)
  if (!(anchor instanceof HTMLAnchorElement)) return false

  event.preventDefault()
  const path = anchor.getAttribute(AGENT_FILE_PATH_ATTRIBUTE)
  if (!path) return true
  const resolver = getResolver()
  if (anchor.hasAttribute(AGENT_MEDIA_ATTRIBUTE) && resolver?.play) resolver.play(path, anchor)
  else resolver?.download(path)
  return true
}
