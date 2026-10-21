import { createContext, useContext } from "solid-js"

export const ControlLabelContext = createContext<string>()
export const useControlLabel = () => useContext(ControlLabelContext)
