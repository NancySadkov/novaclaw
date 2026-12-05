import { hostFile, mediaBlob } from "./agent-file-link"

export interface Sounded {
  readonly sessionID: string
  readonly path: string
  readonly name: string
  readonly autoplay: boolean
}

export const soundedOf = (properties: unknown): Sounded | undefined => {
  if (properties === null || typeof properties !== "object") return undefined
  const data = properties as { sessionID?: unknown; sound?: { path?: unknown; name?: unknown }; autoplay?: unknown }
  if (typeof data.sessionID !== "string" || typeof data.sound?.path !== "string") return undefined
  const name = typeof data.sound.name === "string" ? data.sound.name : data.sound.path
  return { sessionID: data.sessionID, path: data.sound.path, name, autoplay: data.autoplay === true }
}

export const playSounded = async (sounded: Sounded, onEnded: () => void): Promise<(() => void) | undefined> => {
  if (typeof Audio === "undefined") return undefined
  const file = hostFile(sounded.path, { remote: true })
  if (file?.media === undefined) return undefined
  const blob = await mediaBlob(file)
  if (blob === undefined) return undefined
  const url = URL.createObjectURL(blob)
  const audio = new Audio(url)
  let released = false
  const release = () => {
    if (released) return
    released = true
    URL.revokeObjectURL(url)
    onEnded()
  }
  audio.addEventListener("ended", release)
  audio.addEventListener("error", release)
  const started = await audio.play().then(
    () => true,
    () => false,
  )
  if (!started) {
    release()
    return undefined
  }
  return () => {
    audio.pause()
    release()
  }
}
