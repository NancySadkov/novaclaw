import { imageDimensionsFromData, imageDimensionsFromHeader } from "../../util/token"

export * as MediaSize from "./media-size"


export const pixelsFromHeader = (bytes: Uint8Array): number | undefined => {
  const dimensions = imageDimensionsFromHeader(bytes)
  return dimensions === undefined ? undefined : dimensions.width * dimensions.height
}

export const pixelsFromDataUri = (uri: string): number | undefined => {
  if (!uri.startsWith("data:")) return undefined
  const dimensions = imageDimensionsFromData(uri)
  return dimensions === undefined ? undefined : dimensions.width * dimensions.height
}
