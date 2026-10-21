import { createContext, useContext, type Accessor } from "solid-js"

export const DialogPortalContext = createContext<Accessor<HTMLElement | undefined>>()
export const useDialogPortal = () => useContext(DialogPortalContext)
