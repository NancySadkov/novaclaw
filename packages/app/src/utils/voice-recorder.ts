export interface Recording {
  readonly blob: Blob
  readonly name: string
  readonly seconds: number
}

export interface VoiceRecorder {
  readonly start: () => Promise<void>
  readonly stop: () => Promise<Recording | undefined>
  readonly cancel: () => void
  readonly active: () => boolean
}

export type MicrophoneFailure = "blocked" | "missing" | "unsupported"

export class MicrophoneError extends Error {
  constructor(readonly failure: MicrophoneFailure) {
    super(failure)
  }
}

const PREFERRED_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"]

export const recordingName = (mime: string) =>
  `speech.${mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : mime.includes("wav") ? "wav" : "webm"}`

export const microphoneFailure = (error: unknown): MicrophoneFailure => {
  const name = error instanceof Error ? error.name : ""
  if (name === "NotAllowedError" || name === "SecurityError") return "blocked"
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError") return "missing"
  return "unsupported"
}

export interface RecorderEnvironment {
  readonly getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
  readonly Recorder?: typeof MediaRecorder
  readonly now?: () => number
}

export function createVoiceRecorder(environment: RecorderEnvironment = {}): VoiceRecorder {
  const now = environment.now ?? (() => Date.now())
  let session: { recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; startedAt: number } | undefined

  const release = () => {
    session?.stream.getTracks().forEach((track) => track.stop())
    session = undefined
  }

  return {
    active: () => session !== undefined,
    start: async () => {
      if (session) return
      const getUserMedia =
        environment.getUserMedia ??
        (globalThis.navigator?.mediaDevices?.getUserMedia
          ? (constraints: MediaStreamConstraints) => globalThis.navigator.mediaDevices.getUserMedia(constraints)
          : undefined)
      const Recorder = environment.Recorder ?? (globalThis as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder
      if (!getUserMedia || !Recorder) throw new MicrophoneError("unsupported")
      let stream: MediaStream
      try {
        stream = await getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      } catch (error) {
        throw new MicrophoneError(microphoneFailure(error))
      }
      const type = PREFERRED_TYPES.find((candidate) => Recorder.isTypeSupported?.(candidate))
      const recorder = new Recorder(stream, type ? { mimeType: type } : undefined)
      const chunks: Blob[] = []
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data)
      }
      session = { recorder, stream, chunks, startedAt: now() }
      recorder.start()
    },
    stop: async () => {
      const current = session
      if (!current) return undefined
      await new Promise<void>((resolve) => {
        current.recorder.onstop = () => resolve()
        current.recorder.stop()
      })
      const mime = current.recorder.mimeType || current.chunks[0]?.type || "audio/webm"
      const seconds = (now() - current.startedAt) / 1000
      release()
      if (current.chunks.length === 0) return undefined
      return { blob: new Blob(current.chunks, { type: mime }), name: recordingName(mime), seconds }
    },
    cancel: () => {
      const current = session
      if (!current) return
      current.recorder.onstop = null
      try {
        current.recorder.stop()
      } catch {}
      release()
    },
  }
}
