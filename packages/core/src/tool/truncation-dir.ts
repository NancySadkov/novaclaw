import path from "path"
import { Global } from "../global"

export const TRUNCATION_DIR = path.join(Global.Path.data, "tool-output")

export const TRUNCATION_RESOURCE = path.join(TRUNCATION_DIR, "*").replaceAll("\\", "/")
