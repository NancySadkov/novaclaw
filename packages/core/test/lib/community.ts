import { generateKeyPairSync, sign as nodeSign } from "node:crypto"
import { CommunitySuccession } from "@novaclaw/core/community/succession"


export const mintIdentity = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12)
  return { networkID: `nid_${raw.toString("base64url")}`, privateKey }
}

export type MintedIdentity = ReturnType<typeof mintIdentity>

const signAs = (identity: MintedIdentity, bytes: Uint8Array) =>
  nodeSign(null, Buffer.from(bytes), identity.privateKey).toString("base64url")

export const cosignedRotation = (
  from: MintedIdentity,
  to: MintedIdentity,
  at = Date.now(),
): CommunitySuccession.Statement => {
  const body = { predecessor: from.networkID, successor: to.networkID, at }
  const bytes = CommunitySuccession.canonicalBytes(body)
  return { ...body, signature: signAs(from, bytes), successorSignature: signAs(to, bytes) }
}

export const forgedRotation = (
  from: MintedIdentity,
  successor: string,
  at = Date.now(),
): CommunitySuccession.Statement => {
  const body = { predecessor: from.networkID, successor, at }
  const bytes = CommunitySuccession.canonicalBytes(body)
  return { ...body, signature: signAs(from, bytes), successorSignature: signAs(from, bytes) }
}
