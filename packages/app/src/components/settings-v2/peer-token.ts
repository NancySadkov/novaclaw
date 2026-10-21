
export interface Peer {
  readonly name: string
  readonly url: string
  readonly token?: string
}

export const mergePeer = (input: { readonly draft: Peer; readonly existing?: Peer }): Peer | undefined => {
  const name = input.draft.name.trim()
  const url = input.draft.url.trim()
  if (name === "" || url === "") return undefined
  const typed = input.draft.token?.trim()
  const token = typed ? typed : (input.existing?.token ?? undefined)
  return token === undefined || token === "" ? { name, url } : { name, url, token }
}
