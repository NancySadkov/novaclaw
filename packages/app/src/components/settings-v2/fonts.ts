
export const BUNDLED_SANS = ["Inter"] as const
export const BUNDLED_MONO = ["JetBrainsMono Nerd Font Mono"] as const

export const CANDIDATE_MONO = [
  "Cascadia Code",
  "Cascadia Mono",
  "Consolas",
  "Courier New",
  "DejaVu Sans Mono",
  "Fira Code",
  "IBM Plex Mono",
  "JetBrains Mono",
  "Menlo",
  "Monaco",
  "SF Mono",
  "Source Code Pro",
  "Ubuntu Mono",
] as const

export const CANDIDATE_SANS = [
  "Arial",
  "Calibri",
  "Cantarell",
  "Georgia",
  "Helvetica Neue",
  "IBM Plex Sans",
  "Noto Sans",
  "Roboto",
  "SF Pro Text",
  "Segoe UI",
  "Source Sans Pro",
  "Ubuntu",
  "Verdana",
] as const

export const offeredFonts = (input: {
  readonly bundled: readonly string[]
  readonly candidates: readonly string[]
  readonly present: (family: string) => boolean
  readonly current?: string | undefined
}): string[] => {
  const out = [...input.bundled, ...input.candidates.filter((family) => input.present(family))]
  const current = input.current?.trim()
  if (current && !out.includes(current)) out.push(current)
  return [...new Set(out)]
}

export const makeFontProbe = (): ((family: string) => boolean) => {
  const context = document.createElement("canvas").getContext("2d")
  if (!context) return () => false
  const probe = "mmmmmmmmmmlliWWWW@#$%"
  const widthIn = (stack: string) => {
    context.font = `72px ${stack}`
    return context.measureText(probe).width
  }
  return (family: string) =>
    ["monospace", "sans-serif", "serif"].some((generic) => widthIn(`"${family}", ${generic}`) !== widthIn(generic))
}
