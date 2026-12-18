export interface Verbatim {
  readonly verbatim: string
}

export type CommandOutput = string | Verbatim

export interface Files {
  readonly exists: (path: string) => boolean
  readonly read: (path: string) => string | undefined
}

export interface Options {
  readonly mchar?: string
  readonly keepComments?: boolean
  readonly lineNumbers?: boolean
  readonly text?: boolean
  readonly definitions?: boolean
  readonly parenlessArgs?: boolean
  readonly macros?: Readonly<Record<string, string>>
  readonly literals?: Readonly<Record<string, string>>
  readonly command?: (content: string) => CommandOutput | Promise<CommandOutput>
  readonly files?: Files
  readonly maxSteps?: number
  readonly undefinedName?: (name: string, at: Omit<Failure, "message">) => void
}

export interface Failure {
  readonly message: string
  readonly macro?: string
  readonly file: string
  readonly row: number
  readonly col: number
}

export type Result = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: Failure }

export const defaultMaxSteps = 100_000
