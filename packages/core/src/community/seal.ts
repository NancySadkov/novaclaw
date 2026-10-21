export * as CommunitySeal from "./seal"

import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto"


const DOMAIN = "novaclaw/community/direct-message/1"
const AAD_DOMAIN = "novaclaw/community/direct-message-aad/1"

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex")
const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex")

export interface Envelope {
  readonly epk: string
  readonly iv: string
  readonly ct: string
}

export interface Keypair {
  readonly publicKey: string
  readonly secretKey: string
}

export const generate = (): Keypair => {
  const { publicKey, privateKey } = generateKeyPairSync("x25519")
  const publicRaw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(
    X25519_SPKI_PREFIX.length,
  )
  const secretRaw = (privateKey.export({ type: "pkcs8", format: "der" }) as Buffer).subarray(
    X25519_PKCS8_PREFIX.length,
  )
  return { publicKey: publicRaw.toString("base64url"), secretKey: secretRaw.toString("base64url") }
}

export const parsePublic = (encoded: string): KeyObject | undefined => {
  try {
    const raw = Buffer.from(encoded, "base64url")
    if (raw.length !== 32) return undefined
    return createPublicKey({
      key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
      format: "der",
      type: "spki",
    })
  } catch {
    return undefined
  }
}

const parseSecret = (encoded: string): KeyObject | undefined => {
  try {
    const raw = Buffer.from(encoded, "base64url")
    if (raw.length !== 32) return undefined
    return createPrivateKey({
      key: Buffer.concat([X25519_PKCS8_PREFIX, raw]),
      format: "der",
      type: "pkcs8",
    })
  } catch {
    return undefined
  }
}

export const envelopeAAD = (from: string, to: string): Buffer => {
  const parts: Buffer[] = [Buffer.from(AAD_DOMAIN)]
  for (const value of [from, to]) {
    const bytes = Buffer.from(value, "utf8")
    const length = Buffer.alloc(4)
    length.writeUInt32BE(bytes.length, 0)
    parts.push(length, bytes)
  }
  return Buffer.concat(parts)
}

const messageKey = (shared: Buffer, ephemeralPublic: Buffer, recipientPublic: Buffer): Buffer =>
  Buffer.from(
    hkdfSync("sha256", shared, Buffer.alloc(0), Buffer.concat([Buffer.from(DOMAIN), ephemeralPublic, recipientPublic]), 32),
  )

export const seal = (
  recipientPublicKey: string,
  plaintext: string,
  aad: Buffer,
): Envelope | undefined => {
  const recipient = parsePublic(recipientPublicKey)
  if (recipient === undefined) return undefined

  const ephemeral = generateKeyPairSync("x25519")
  const ephemeralPublic = (ephemeral.publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(
    X25519_SPKI_PREFIX.length,
  )
  const recipientRaw = Buffer.from(recipientPublicKey, "base64url")

  let shared: Buffer
  try {
    shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient })
  } catch {
    return undefined
  }
  const key = messageKey(shared, ephemeralPublic, recipientRaw)

  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(aad)
  const body = Buffer.concat([cipher.update(Buffer.from(plaintext, "utf8")), cipher.final()])
  return {
    epk: ephemeralPublic.toString("base64url"),
    iv: iv.toString("base64url"),
    ct: Buffer.concat([body, cipher.getAuthTag()]).toString("base64url"),
  }
}

export const unseal = (recipientSecretKey: string, envelope: Envelope, aad: Buffer): string | undefined => {
  try {
    const secret = parseSecret(recipientSecretKey)
    if (secret === undefined) return undefined
    const ephemeral = parsePublic(envelope.epk)
    if (ephemeral === undefined) return undefined

    const recipientRaw = (createPublicKey(secret).export({ type: "spki", format: "der" }) as Buffer).subarray(
      X25519_SPKI_PREFIX.length,
    )
    const shared = diffieHellman({ privateKey: secret, publicKey: ephemeral })
    const key = messageKey(shared, Buffer.from(envelope.epk, "base64url"), recipientRaw)

    const iv = Buffer.from(envelope.iv, "base64url")
    if (iv.length !== 12) return undefined
    const carried = Buffer.from(envelope.ct, "base64url")
    if (carried.length < 16) return undefined

    const decipher = createDecipheriv("aes-256-gcm", key, iv)
    decipher.setAAD(aad)
    decipher.setAuthTag(carried.subarray(carried.length - 16))
    const opened = Buffer.concat([decipher.update(carried.subarray(0, carried.length - 16)), decipher.final()])
    return opened.toString("utf8")
  } catch {
    return undefined
  }
}
