import { useDialog } from "@novaclaw/ui/context/dialog"
import { ServerConnection } from "@/context/server"
import { lazy } from "solid-js"

const DialogSelectDirectoryV2 = lazy(() =>
  import("./dialog-select-directory-v2").then((module) => ({ default: module.DialogSelectDirectoryV2 })),
)

type DirectoryPickerInput = {
  server: ServerConnection.Any
  title?: string
  multiple?: boolean
  mode?: "directory" | "file"
  files?: readonly string[]
  filename?: { initial: string; onFilename: (name: string) => void }
  onSelect: (result: string | string[] | null) => void
}

export function useDirectoryPicker() {
  const dialog = useDialog()

  return (input: DirectoryPickerInput) => {
    let selected = false
    const onSelect = (result: string | string[] | null) => {
      selected = result !== null
      input.onSelect(result)
    }
    const cancel = () => {
      if (!selected) input.onSelect(null)
    }
    dialog.push(() => <DialogSelectDirectoryV2 {...input} onSelect={onSelect} />, cancel)
  }
}
