import type { ServerConnection } from "@/context/server"
import { instanceFetch, instanceFetchResponse } from "@/utils/instance-fetch"

export interface EmotionFacesStatus {
  readonly faces: readonly string[]
  readonly running: boolean
  readonly done: number
  readonly total: number
  readonly message?: string
  readonly error?: string
  readonly version?: string
}

const AVATAR_SIDE = 768
const LIST_TTL_MS = 30_000

const routeOf = (agentID: string) => `api/novagarb/emotions/${encodeURIComponent(agentID)}`
const keyOf = (server: ServerConnection.HttpBase, agentID: string) => `${server.url}|${agentID}`

interface Listed {
  readonly faces: readonly string[]
  readonly version?: string
}

const lists = new Map<string, { readonly at: number; readonly listed: Promise<Listed> }>()
const pictures = new Map<string, Promise<string | undefined>>()

export const emotionFacesStatus = (server: ServerConnection.HttpBase, agentID: string) =>
  instanceFetch<EmotionFacesStatus>(server, { route: routeOf(agentID), timeoutMs: 15_000 })

export const forgetEmotionFaces = (server: ServerConnection.HttpBase, agentID: string) => {
  const key = keyOf(server, agentID)
  lists.delete(key)
  for (const [name, picture] of pictures) {
    if (!name.startsWith(`${key}|`)) continue
    pictures.delete(name)
    void picture.then((url) => url !== undefined && URL.revokeObjectURL(url))
  }
}

export const startEmotionFaces = (
  server: ServerConnection.HttpBase,
  agentID: string,
  avatar: Uint8Array<ArrayBuffer>,
  options: { readonly name?: string; readonly subject?: string },
) =>
  instanceFetch<EmotionFacesStatus>(server, {
    method: "POST",
    route: routeOf(agentID),
    query: {
      ...(options.name?.trim() ? { name: options.name.trim() } : {}),
      ...(options.subject?.trim() ? { subject: options.subject.trim() } : {}),
    },
    headers: { "content-type": "image/png", accept: "application/json" },
    rawBody: avatar,
    timeoutMs: 120_000,
  })

export const uploadEmotionSet = (server: ServerConnection.HttpBase, agentID: string, zip: Uint8Array<ArrayBuffer>) =>
  instanceFetch<EmotionFacesStatus>(server, {
    method: "PUT",
    route: routeOf(agentID),
    headers: { "content-type": "application/zip", accept: "application/json" },
    rawBody: zip,
    timeoutMs: 600_000,
  })

export const downloadEmotionSet = (server: ServerConnection.HttpBase, agentID: string) =>
  instanceFetchResponse(
    server,
    { route: `api/novagarb/emotion-set/${encodeURIComponent(agentID)}`, timeoutMs: 600_000 },
    (response) => response.blob(),
  )

export const avatarAsPng = async (server: ServerConnection.HttpBase, agentID: string): Promise<Uint8Array<ArrayBuffer>> => {
  const source = await instanceFetchResponse(
    server,
    { route: `api/agent/${encodeURIComponent(agentID)}/avatar`, timeoutMs: 30_000 },
    async (response) => URL.createObjectURL(await response.blob()),
  )
  try {
    const image = new Image()
    image.src = source
    await image.decode()
    const longest = Math.max(image.naturalWidth, image.naturalHeight) || AVATAR_SIDE
    const scale = AVATAR_SIDE / longest
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round((image.naturalWidth || AVATAR_SIDE) * scale))
    canvas.height = Math.max(1, Math.round((image.naturalHeight || AVATAR_SIDE) * scale))
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
    if (blob === null) throw new Error("This avatar could not be read as a picture.")
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    URL.revokeObjectURL(source)
  }
}

const listedOf = (server: ServerConnection.HttpBase, agentID: string): Promise<Listed> => {
  const key = keyOf(server, agentID)
  const known = lists.get(key)
  if (known !== undefined && Date.now() - known.at < LIST_TTL_MS) return known.listed
  const listed = emotionFacesStatus(server, agentID).then(
    (status): Listed => ({ faces: status.faces, ...(status.version === undefined ? {} : { version: status.version }) }),
    (): Listed => ({ faces: [] }),
  )
  lists.set(key, { at: Date.now(), listed })
  return listed
}

export const faceRequest = (agentID: string, state: string, version: string | undefined) => ({
  route: `${routeOf(agentID)}/${encodeURIComponent(state)}`,
  ...(version === undefined ? {} : { query: { v: version } }),
})

export const emotionFace = async (
  server: ServerConnection.HttpBase,
  agentID: string,
  state: string,
): Promise<string | undefined> => {
  const listed = await listedOf(server, agentID)
  if (!listed.faces.includes(state)) return undefined
  const name = `${keyOf(server, agentID)}|${state}|${listed.version ?? ""}`
  const known = pictures.get(name)
  if (known !== undefined) return known
  const picture = instanceFetchResponse(
    server,
    { ...faceRequest(agentID, state, listed.version), timeoutMs: 30_000 },
    async (response) => URL.createObjectURL(await response.blob()),
  ).catch(() => undefined)
  pictures.set(name, picture)
  return picture
}
