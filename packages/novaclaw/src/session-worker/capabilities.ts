export * as SessionWorkerCapabilities from "./capabilities"

import type { AccessRequest } from "@novaclaw/core/access-request"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import type { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import { SessionProviderRecovery } from "@novaclaw/schema/session-provider-recovery"
import { DateTime, Effect } from "effect"
import type { Client, Reply } from "./client"
import type { WorkProject } from "@novaclaw/schema/work-project"

export interface Capabilities {
  readonly projects: (input: WorkProject.Command, signal?: AbortSignal) => Promise<Extract<Reply, { readonly type: "project-result" }>>
  readonly publishEvent: (
    eventType: string,
    data: unknown,
    metadata?: Readonly<Record<string, unknown>>,
  ) => Promise<Extract<Reply, { readonly type: "event-published" }>>
  readonly admitDevice: (input: Omit<SessionScheduler.AdmitInput, "sessionID">, signal?: AbortSignal) => Promise<SessionScheduler.Admission>
  readonly releaseDevice: (input: Omit<SessionScheduler.ReleaseInput, "sessionID">, signal?: AbortSignal) => Promise<void>
  readonly awaitDeviceRevocation: (input: Omit<SessionScheduler.ReleaseInput, "sessionID">, signal?: AbortSignal) => Promise<boolean>
  readonly deviceSliceHeld: (input: Omit<SessionScheduler.ReleaseInput, "sessionID">, signal?: AbortSignal) => Promise<boolean>
  readonly refreshDevices: (signal?: AbortSignal) => Promise<void>
  readonly reportDevice: (input: Omit<SessionScheduler.ReportInput, "sessionID">, signal?: AbortSignal) => Promise<void>
  readonly checkAccess: (
    input: AccessRequest.Request,
    signal?: AbortSignal,
  ) => Promise<Extract<Reply, { readonly type: "access-result" }>>
  readonly accessFolders: (
    agent: AccessRequest.Request["agent"],
    signal?: AbortSignal,
  ) => Promise<Extract<Reply, { readonly type: "access-result" }>>
  readonly colleague: (
    input: SessionWorkerProtocol.ColleagueRequestInput,
    signal?: AbortSignal,
  ) => Promise<Extract<Reply, { readonly type: "colleague-result" }>>
  readonly localModel: (
    op: SessionWorkerProtocol.LocalModelOp,
    args: ReadonlyArray<unknown>,
    signal?: AbortSignal,
  ) => Promise<Extract<Reply, { readonly type: "local-model-result" }>>
  readonly driveState: (
    op: SessionWorkerProtocol.DriveStateOp,
    args: ReadonlyArray<unknown>,
  ) => Promise<Extract<Reply, { readonly type: "drive-state-result" }>>
  readonly link: (
    op: SessionWorkerProtocol.LinkOp,
    args: ReadonlyArray<unknown>,
    signal?: AbortSignal,
  ) => Promise<Extract<Reply, { readonly type: "link-result" }>>
  readonly execution: SessionExecutionAttempt.CurrentInterface
}

export function make(input: {
  readonly lease: SessionExecutionAttempt.Lease
  readonly client: Client
  readonly onYield?: () => void
}): Capabilities {
  let sequence = 0
  const identity = {
    version: SessionWorkerProtocol.VERSION,
    sessionID: input.lease.sessionID,
    attemptID: input.lease.attemptID,
    generation: input.lease.generation,
  }
  const requestID = () => `rpc_${input.lease.attemptID}_${++sequence}`
  const rejected = (reply: Reply) => {
    if (reply.type === "event-rejected" || reply.type === "device-rejected") throw new Error(reply.error)
    return reply
  }
  const execution = async (message: SessionWorkerProtocol.ExecutionRequest, signal?: AbortSignal) => {
    const reply = await input.client.request(message, signal)
    if (reply.type !== "execution-result") throw new Error(`unexpected ${reply.type} reply to execution request`)
    if (reply.outcome === "rejected") throw new Error(reply.error ?? "execution request rejected")
    return reply
  }

  return {
    publishEvent: async (eventType, data, metadata) => {
      const reply = rejected(
        await input.client.request({
          ...identity,
          type: "publish-event",
          requestID: requestID(),
          eventType,
          data,
          ...(metadata === undefined ? {} : { metadata }),
        }),
      )
      if (reply.type !== "event-published") throw new Error(`unexpected ${reply.type} reply to event publication`)
      return reply
    },
    admitDevice: async (request, signal) => {
      const reply = rejected(
        await input.client.requestWith(signal)({
          ...identity,
          type: "device-admit",
          requestID: requestID(),
          deviceKey: request.deviceKey,
          sessionClass: request.sessionClass,
          ...(request.priority === undefined ? {} : { priority: request.priority }),
          ...(request.background === undefined ? {} : { background: request.background }),
          ...(request.concurrency === undefined ? {} : { concurrency: request.concurrency }),
          ...(request.minRunMs === undefined ? {} : { minRunMs: request.minRunMs }),
          ...(request.sliceMs === undefined ? {} : { sliceMs: request.sliceMs }),
          ...(request.locality === undefined ? {} : { locality: request.locality }),
        }),
      )
      if (reply.type !== "device-admitted") throw new Error(`unexpected ${reply.type} reply to device admission`)
      return reply.admission
    },
    releaseDevice: async (request, signal) => {
      const reply = rejected(
        await input.client.requestWith(signal)({
          ...identity,
          type: "device-release",
          requestID: requestID(),
          deviceKey: request.deviceKey,
          ...(request.midTurn === undefined ? {} : { midTurn: request.midTurn }),
          ...(request.idle === undefined ? {} : { idle: request.idle }),
        }),
      )
      if (reply.type !== "device-released") throw new Error(`unexpected ${reply.type} reply to device release`)
    },
    awaitDeviceRevocation: async (request, signal) => {
      const reply = rejected(
        await input.client.requestWith(signal)({
          ...identity,
          type: "device-await-revocation",
          requestID: requestID(),
          deviceKey: request.deviceKey,
        }),
      )
      if (reply.type !== "device-revoked") throw new Error(`unexpected ${reply.type} reply to device revocation wait`)
      return reply.revoked
    },
    deviceSliceHeld: async (request, signal) => {
      const reply = rejected(
        await input.client.requestWith(signal)({
          ...identity,
          type: "device-slice-held",
          requestID: requestID(),
          deviceKey: request.deviceKey,
        }),
      )
      if (reply.type !== "device-slice-held-result")
        throw new Error(`unexpected ${reply.type} reply to device slice query`)
      return reply.held
    },
    refreshDevices: async (signal) => {
      const reply = rejected(
        await input.client.requestWith(signal)({
          ...identity,
          type: "device-refresh",
          requestID: requestID(),
          deviceKey: "devices",
        }),
      )
      if (reply.type !== "device-refreshed") throw new Error(`unexpected ${reply.type} reply to device refresh`)
    },
    reportDevice: async (request, signal) => {
      const reply = rejected(
        await input.client.requestWith(signal)({
          ...identity,
          type: "device-report",
          requestID: requestID(),
          deviceKey: request.deviceKey,
          costTokens: request.costTokens,
          ...(request.prefillMs === undefined ? {} : { prefillMs: request.prefillMs }),
        }),
      )
      if (reply.type !== "device-reported") throw new Error(`unexpected ${reply.type} reply to device report`)
    },
    checkAccess: async (request, signal) => {
      const reply = await input.client.requestWith(signal)({
        ...identity,
        type: "access-check",
        requestID: requestID(),
        input: { ...request, sessionID: input.lease.sessionID },
      })
      if (reply.type !== "access-result") throw new Error(`unexpected ${reply.type} reply to an access check`)
      return reply
    },
    accessFolders: async (agent, signal) => {
      const reply = await input.client.requestWith(signal)({
        ...identity,
        type: "access-check",
        requestID: requestID(),
        input: { sessionID: input.lease.sessionID, ...(agent === undefined ? {} : { agent }), need: "read", subjects: [] },
        folders: true,
      })
      if (reply.type !== "access-result") throw new Error(`unexpected ${reply.type} reply to a folder request`)
      return reply
    },
    localModel: async (op, args, signal) => {
      const reply = await input.client.requestWith(signal)({
        ...identity,
        type: "local-model-request",
        requestID: requestID(),
        op,
        args,
      })
      if (reply.type !== "local-model-result") throw new Error(`unexpected ${reply.type} reply to local-model-request`)
      return reply
    },
    driveState: async (op, args) => {
      const reply = await input.client.request({
        ...identity,
        type: "drive-state-request",
        requestID: requestID(),
        op,
        args,
      })
      if (reply.type !== "drive-state-result") throw new Error(`unexpected ${reply.type} reply to drive-state-request`)
      return reply
    },
    link: async (op, args, signal) => {
      const reply = await input.client.requestWith(signal)({
        ...identity,
        type: "link-request",
        requestID: requestID(),
        op,
        args,
      })
      if (reply.type !== "link-result") throw new Error(`unexpected ${reply.type} reply to link-request`)
      return reply
    },
    projects: async (request, signal) => {
      const reply = rejected(await input.client.requestWith(signal)({ ...identity, type: "project-request", requestID: requestID(), input: request }))
      if (reply.type !== "project-result") throw new Error(`unexpected ${reply.type} reply to project-request`)
      return reply
    },
    colleague: async (request, signal) => {
      const reply = await input.client.requestWith(signal)(
        { ...identity, type: "colleague-request", requestID: requestID(), input: request },
      )
      if (reply.type !== "colleague-result") throw new Error(`unexpected ${reply.type} reply to colleague-request`)
      return reply
    },
    execution: {
      fence: { attemptID: input.lease.attemptID, generation: input.lease.generation },
      cooperate: () =>
        Effect.promise((signal) => execution({ ...identity, type: "execution-cooperate", requestID: requestID() }, signal)).pipe(
          Effect.flatMap((reply) => {
            if (reply.outcome !== "yield") return Effect.void
            if (!input.onYield) return Effect.die(new Error("Worker yield handler is unavailable"))
            input.onYield()
            return Effect.interrupt
          }),
        ),
      advance: (phase, checkpoint) =>
        Effect.promise(() =>
          execution({ ...identity, type: "execution-advance", requestID: requestID(), phase, checkpoint }),
        ).pipe(Effect.asVoid),
      toolDispatched: (receipt) =>
        Effect.promise(() =>
          execution({ ...identity, type: "execution-tool-dispatched", requestID: requestID(), ...receipt }),
        ).pipe(Effect.asVoid),
      toolSettled: (callID) =>
        Effect.promise(() =>
          execution({ ...identity, type: "execution-tool-settled", requestID: requestID(), callID }),
        ).pipe(Effect.asVoid),
      providerStarted: (recovery) =>
        Effect.promise(() =>
          execution({
            ...identity,
            type: "execution-provider-started",
            requestID: requestID(),
            recovery: { ...recovery, startedAt: DateTime.toEpochMillis(recovery.startedAt) },
          }),
        ).pipe(Effect.asVoid),
      providerToolProtocol: () =>
        Effect.promise(() =>
          execution({ ...identity, type: "execution-provider-tool-protocol", requestID: requestID() }),
        ).pipe(Effect.asVoid),
      providerSettled: (providerAttemptID) =>
        Effect.promise(() =>
          execution({
            ...identity,
            type: "execution-provider-settled",
            requestID: requestID(),
            providerAttemptID,
          }),
        ).pipe(Effect.asVoid),
      servedBy: (fingerprint) =>
        Effect.promise(() =>
          execution({ ...identity, type: "execution-served-by", requestID: requestID(), fingerprint }),
        ).pipe(Effect.asVoid),
      providerRecovery: () =>
        Effect.promise(async () => {
          const reply = await execution({
            ...identity,
            type: "execution-provider-recovery",
            requestID: requestID(),
          })
          return reply.recovery
            ? SessionProviderRecovery.Info.make({
                ...reply.recovery,
                startedAt: DateTime.makeUnsafe(reply.recovery.startedAt),
              })
            : undefined
        }),
      contextUpdated: (update) =>
        Effect.promise(() =>
          execution({
            ...identity,
            type: "execution-context-updated",
            requestID: requestID(),
            messageID: update.messageID,
            timestamp: DateTime.toEpochMillis(update.timestamp),
            text: update.text,
            snapshot: update.snapshot,
          }),
        ).pipe(Effect.asVoid),
    },
  }
}
