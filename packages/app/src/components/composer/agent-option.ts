
export type ComposerAgentOption = {
  readonly id: string
  readonly name: string
  readonly avatar?: string | undefined
  readonly folder: string
  readonly ownScratch: boolean
  readonly shortChat: boolean
}

export type ComposerAgentControlState = {
  readonly project?: { readonly id: string; readonly name: string }
  readonly projectState?: "loading" | "failed" | "ready"
  readonly options: readonly ComposerAgentOption[]
  readonly selectedID: string | undefined
  readonly working: boolean
  readonly readOnly?: boolean | undefined
  readonly onSelect: (id: string) => void
  readonly onOpenConfig?: (() => void) | undefined
  readonly onPickProject?: (() => void) | undefined
  readonly modeSuffix?: (() => string) | undefined
  readonly unattended?: (() => boolean) | undefined
}

export const selectedOption = (state: ComposerAgentControlState): ComposerAgentOption | undefined =>
  state.options.find((option) => option.id === state.selectedID) ?? state.options[0]

export const canPickProject = (state: ComposerAgentControlState): boolean => selectedOption(state)?.shortChat === false
