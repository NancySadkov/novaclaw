export * as InstanceIdentityStore from "./instance-identity-store"

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto"
import { eq, isNull, or } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { CredentialRepair } from "./credential/repair"
import { Database } from "./database/database"
import { makeGlobalNode } from "./effect/app-node"
import * as Id from "./id/id"
import { CommunitySeal } from "./community/seal"
import { InstanceIdentityTable } from "./instance-identity/sql"


const NETWORK_ID_PREFIX = "nid_"

const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")

const rawPublicKey = (der: Buffer): Buffer => der.subarray(SPKI_PREFIX.length)
const publicKeyFromRaw = (raw: Buffer) =>
  createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" })
const privateKeyFromRaw = (raw: Buffer) =>
  createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, raw]), format: "der", type: "pkcs8" })

export const networkID = (publicKey: Uint8Array): string =>
  `${NETWORK_ID_PREFIX}${Buffer.from(publicKey).toString("base64url")}`

export const parseNetworkID = (value: string): Buffer | undefined => {
  if (!value.startsWith(NETWORK_ID_PREFIX)) return undefined
  const raw = Buffer.from(value.slice(NETWORK_ID_PREFIX.length), "base64url")
  if (raw.length !== 32 || networkID(raw) !== value) return undefined
  return raw
}

export const verifySignature = (peer: string, message: Uint8Array, signature: Uint8Array): boolean => {
  const raw = parseNetworkID(peer)
  if (raw === undefined) return false
  try {
    return verify(null, Buffer.from(message), publicKeyFromRaw(raw), Buffer.from(signature))
  } catch {
    return false
  }
}

export interface Backup {
  readonly version: 1
  readonly id: string
  readonly networkID: string
  readonly secretKey: string
}

export class RestoreError extends Schema.TaggedErrorClass<RestoreError>()("InstanceIdentityStore.RestoreError", {
  message: Schema.String,
}) {}

const SUCCESSION_DOMAIN = "novaclaw/community/succession/1"

export const successionBytes = (input: {
  readonly predecessor: string
  readonly successor: string
  readonly at: number
}): Uint8Array => {
  const parts: Buffer[] = []
  const push = (value: string) => {
    const bytes = Buffer.from(value, "utf8")
    const length = Buffer.alloc(4)
    length.writeUInt32BE(bytes.length, 0)
    parts.push(length, bytes)
  }
  push(SUCCESSION_DOMAIN)
  push(input.predecessor)
  push(input.successor)
  const at = Buffer.alloc(8)
  at.writeBigUInt64BE(BigInt(Math.trunc(input.at)), 0)
  parts.push(at)
  return Buffer.concat(parts)
}

const IDENTITY_PROOF_DOMAIN = "novaclaw/community/identity-proof/2"

export const CHALLENGE_BYTES = 32

export const MAX_NAME_LENGTH = 64

export const cleanName = (value: unknown): string => {
  if (typeof value !== "string") return ""
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LENGTH)
}

export const identityProofBytes = (challenge: string, name: string = ""): Uint8Array | undefined => {
  const raw = Buffer.from(challenge, "base64url")
  if (raw.length !== CHALLENGE_BYTES) return undefined
  const label = Buffer.from(name, "utf8")
  const length = Buffer.alloc(4)
  length.writeUInt32BE(label.length, 0)
  return Buffer.concat([Buffer.from(IDENTITY_PROOF_DOMAIN), raw, length, label])
}

export const verifyIdentityProof = (
  networkID: string,
  challenge: string,
  proof: string | undefined,
  name: string = "",
): boolean => {
  if (typeof proof !== "string" || proof.length === 0) return false
  if (cleanName(name) !== name) return false
  const bytes = identityProofBytes(challenge, name)
  if (bytes === undefined) return false
  const signature = Buffer.from(proof, "base64url")
  if (signature.length !== 64) return false
  return verifySignature(networkID, bytes, signature)
}

export interface Identity {
  readonly id: string
  readonly networkID: string
  readonly publicKey: Buffer
}

export const sealingKeyBytes = (publicKey: string): Uint8Array =>
  Buffer.concat([Buffer.from("novaclaw/community/sealing-key/1"), Buffer.from(publicKey, "base64url")])

export const verifySealingKey = (networkID: string, publicKey: string, signature: string): boolean => {
  if (typeof publicKey !== "string" || typeof signature !== "string") return false
  if (Buffer.from(publicKey, "base64url").length !== 32) return false
  const raw = Buffer.from(signature, "base64url")
  if (raw.length !== 64) return false
  return verifySignature(networkID, sealingKeyBytes(publicKey), raw)
}

export interface Interface {
  readonly get: () => Effect.Effect<string>
  readonly identity: () => Effect.Effect<Identity>
  readonly sign: (message: Uint8Array) => Effect.Effect<Buffer>
  readonly backup: () => Effect.Effect<Backup>
  readonly restore: (backup: Backup, options?: { readonly replace?: boolean }) => Effect.Effect<Identity, RestoreError>
  readonly rotate: () => Effect.Effect<{ readonly identity: Identity; readonly statement: SuccessorStatement }>
  readonly sealingKey: () => Effect.Effect<{ readonly publicKey: string; readonly signature: string }>
  readonly openSealed: (
    envelope: CommunitySeal.Envelope,
    pair: { readonly from: string; readonly to: string },
  ) => Effect.Effect<string | undefined>
}

export interface SuccessorStatement {
  readonly predecessor: string
  readonly successor: string
  readonly at: number
  readonly signature: string
  readonly successorSignature: string
}

export const heldKeys = (current: string, statements: ReadonlyArray<SuccessorStatement>): ReadonlySet<string> => {
  const candidates = new Map<string, SuccessorStatement[]>()
  for (const statement of statements) {
    if (typeof statement.successor !== "string") continue
    const list = candidates.get(statement.successor)
    if (list === undefined) candidates.set(statement.successor, [statement])
    else list.push(statement)
  }
  const keys = new Set([current])
  let cursor = current
  for (;;) {
    const step = (candidates.get(cursor) ?? []).find(
      (statement) => !keys.has(statement.predecessor) && provenHandover(statement),
    )
    if (step === undefined) return keys
    keys.add(step.predecessor)
    cursor = step.predecessor
  }
}

const provenHandover = (statement: SuccessorStatement): boolean => {
  if (typeof statement.predecessor !== "string" || typeof statement.successor !== "string") return false
  if (statement.predecessor === statement.successor) return false
  if (!Number.isSafeInteger(statement.at) || statement.at < 0) return false
  if (typeof statement.signature !== "string" || typeof statement.successorSignature !== "string") return false
  const signature = Buffer.from(statement.signature, "base64url")
  const successorSignature = Buffer.from(statement.successorSignature, "base64url")
  if (signature.length !== 64 || successorSignature.length !== 64) return false
  const bytes = successionBytes(statement)
  return (
    verifySignature(statement.predecessor, bytes, signature) &&
    verifySignature(statement.successor, bytes, successorSignature)
  )
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/InstanceIdentityStore") {}

const SECRET_COLUMNS = ["secret_key", "sealing_secret_key"] as const

const readSecret = (value: string): string => {
  const bytes = Buffer.from(value, "base64url")
  if (bytes.length !== 32 || bytes.toString("base64url") !== value)
    throw new Error("Stored instance identity key is invalid. Restore an identity backup in Community settings.")
  return value
}

export const repairSource = (db: Database.Interface["db"]): CredentialRepair.ScanSource => ({
  name: "instance-identity",
  rows: () =>
    db
      .select()
      .from(InstanceIdentityTable)
      .pipe(
        Effect.map((rows) =>
          rows.flatMap((row) =>
            SECRET_COLUMNS.flatMap((column) =>
              row[column] == null ? [] : [{ path: `instance-identity:${column}`, value: row[column] }],
            ),
          ),
        ),
      ),
  validate: (_path, value) => Effect.try({ try: () => readSecret(String(value)), catch: (error) => error }),
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service

    const row = () => db.select().from(InstanceIdentityTable).get().pipe(Effect.orDie)

    const ensure = Effect.fn("InstanceIdentityStore.ensure")(function* () {
      const existing = yield* row()
      if (existing?.public_key && existing.secret_key) return existing

      const { publicKey, privateKey } = generateKeyPairSync("ed25519")
      const publicRaw = rawPublicKey(publicKey.export({ type: "spki", format: "der" }) as Buffer)
      const secretRaw = (privateKey.export({ type: "pkcs8", format: "der" }) as Buffer).subarray(PKCS8_PREFIX.length)
      const secret = secretRaw.toString("base64url")
      const publicEncoded = publicRaw.toString("base64url")

      if (existing === undefined) {
        const id = Id.create("ins", "ascending")
        yield* db
          .insert(InstanceIdentityTable)
          .values({ id, public_key: publicEncoded, secret_key: secret })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
      } else {
        yield* db
          .update(InstanceIdentityTable)
          .set({ public_key: publicEncoded, secret_key: secret })
          .where(or(isNull(InstanceIdentityTable.public_key), isNull(InstanceIdentityTable.secret_key)))
          .run()
          .pipe(Effect.orDie)
      }
      const stored = yield* row()
      return stored ?? { id: "", public_key: publicEncoded, secret_key: secret }
    })

    const identity = Effect.fn("InstanceIdentityStore.identity")(function* () {
      const stored = yield* ensure()
      const publicKey = Buffer.from(stored.public_key ?? "", "base64url")
      return { id: stored.id, networkID: networkID(publicKey), publicKey }
    })

    return Service.of({
      get: Effect.fn("InstanceIdentityStore.get")(function* () {
        const stored = yield* ensure()
        return stored.id
      }),
      identity,
      sealingKey: Effect.fn("InstanceIdentityStore.sealingKey")(function* () {
        yield* ensure()
        const stored = yield* row()
        let publicKey = stored?.sealing_public_key ?? undefined
        if (publicKey === undefined || !stored?.sealing_secret_key) {
          const minted = CommunitySeal.generate()
          yield* db
            .update(InstanceIdentityTable)
            .set({
              sealing_public_key: minted.publicKey,
              sealing_secret_key: minted.secretKey,
            })
            // 🔴 Guarded on absence, like the identity backfill: two concurrent first calls must not
            // let the loser overwrite the winner's key, or a peer that already fetched the first one
            // would be encrypting to a key nobody holds any more.
            .where(isNull(InstanceIdentityTable.sealing_public_key))
            .run()
            .pipe(Effect.orDie)
          publicKey = (yield* row())?.sealing_public_key ?? minted.publicKey
        }
        const secret = readSecret(stored?.secret_key ?? "")
        const signature = sign(
          null,
          Buffer.from(sealingKeyBytes(publicKey)),
          privateKeyFromRaw(Buffer.from(secret, "base64url")),
        )
        return { publicKey, signature: signature.toString("base64url") }
      }),

      openSealed: Effect.fn("InstanceIdentityStore.openSealed")(function* (
        envelope: CommunitySeal.Envelope,
        pair: { readonly from: string; readonly to: string },
      ) {
        const stored = yield* row()
        if (!stored?.sealing_secret_key) return undefined
        const secret = readSecret(stored.sealing_secret_key)
        return CommunitySeal.unseal(secret, envelope, CommunitySeal.envelopeAAD(pair.from, pair.to))
      }),

      sign: Effect.fn("InstanceIdentityStore.sign")(function* (message: Uint8Array) {
        const stored = yield* ensure()
        const secret = readSecret(stored.secret_key ?? "")
        return sign(null, Buffer.from(message), privateKeyFromRaw(Buffer.from(secret, "base64url")))
      }),
      rotate: Effect.fn("InstanceIdentityStore.rotate")(function* () {
        const stored = yield* ensure()
        const previousPublic = Buffer.from(stored.public_key ?? "", "base64url")
        const previousSecret = readSecret(stored.secret_key ?? "")

        const { publicKey, privateKey } = generateKeyPairSync("ed25519")
        const nextPublic = rawPublicKey(publicKey.export({ type: "spki", format: "der" }) as Buffer)
        const nextSecret = (privateKey.export({ type: "pkcs8", format: "der" }) as Buffer).subarray(PKCS8_PREFIX.length)

        const statement = {
          predecessor: networkID(previousPublic),
          successor: networkID(nextPublic),
          at: Date.now(),
        }
        const bytes = Buffer.from(successionBytes(statement))
        const signature = sign(null, bytes, privateKeyFromRaw(Buffer.from(previousSecret, "base64url")))
        const successorSignature = sign(null, bytes, privateKeyFromRaw(nextSecret))

        yield* db
          .update(InstanceIdentityTable)
          .set({
            public_key: nextPublic.toString("base64url"),
            secret_key: nextSecret.toString("base64url"),
          })
          .run()
          .pipe(Effect.orDie)

        return {
          identity: { id: stored.id, networkID: networkID(nextPublic), publicKey: nextPublic },
          statement: {
            ...statement,
            signature: signature.toString("base64url"),
            successorSignature: successorSignature.toString("base64url"),
          },
        }
      }),
      backup: Effect.fn("InstanceIdentityStore.backup")(function* () {
        const stored = yield* ensure()
        const secret = readSecret(stored.secret_key ?? "")
        const publicKey = Buffer.from(stored.public_key ?? "", "base64url")
        return { version: 1, id: stored.id, networkID: networkID(publicKey), secretKey: secret } satisfies Backup
      }),
      restore: Effect.fn("InstanceIdentityStore.restore")(function* (
        backup: Backup,
        options?: { readonly replace?: boolean },
      ) {
        if (backup.version !== 1)
          return yield* new RestoreError({
            message: `This backup is version ${backup.version}; this build reads version 1.`,
          })

        const secretRaw = Buffer.from(backup.secretKey ?? "", "base64url")
        if (secretRaw.length !== 32)
          return yield* new RestoreError({
            message: "The backup's secret key is not 32 bytes — it is truncated or not a NovaClaw backup.",
          })

        const derived = rawPublicKey(
          createPublicKey(privateKeyFromRaw(secretRaw)).export({ type: "spki", format: "der" }) as Buffer,
        )
        if (networkID(derived) !== backup.networkID)
          return yield* new RestoreError({
            message: "This backup's key does not match the identity it claims; it is corrupt or was edited.",
          })

        const existing = yield* row()
        if (existing?.public_key && options?.replace !== true)
          return yield* new RestoreError({
            message:
              "This instance already has an identity. Restoring would orphan every contact that knows it, so it must be confirmed explicitly.",
          })

        const secret = secretRaw.toString("base64url")
        const publicEncoded = derived.toString("base64url")
        if (existing === undefined)
          yield* db
            .insert(InstanceIdentityTable)
            .values({ id: backup.id, public_key: publicEncoded, secret_key: secret })
            .run()
            .pipe(Effect.orDie)
        else
          yield* db
            .update(InstanceIdentityTable)
            .set({ id: backup.id, public_key: publicEncoded, secret_key: secret })
            .run()
            .pipe(Effect.orDie)

        return { id: backup.id, networkID: backup.networkID, publicKey: derived }
      }),
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Database.defaultLayer))

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
