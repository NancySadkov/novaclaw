export const showsUnsetWarning = (input: { readonly isWindows: boolean; readonly display: string | undefined }): boolean =>
  !input.isWindows && (input.display ?? "").trim() === ""
