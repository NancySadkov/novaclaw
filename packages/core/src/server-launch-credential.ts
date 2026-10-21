export * as ServerLaunchCredential from "./server-launch-credential"


const DEFAULT_USERNAME = "novaclaw"

let password: string | undefined
let username: string | undefined

export function set(input: { readonly password?: string | undefined; readonly username?: string | undefined }): void {
  if (input.password !== undefined) password = input.password === "" ? undefined : input.password
  if (input.username !== undefined) username = input.username === "" ? undefined : input.username
}

export function get(): { readonly password: string | undefined; readonly username: string } {
  return { password, username: username ?? DEFAULT_USERNAME }
}

export function clear(): void {
  password = undefined
  username = undefined
}

export function isSet(): boolean {
  return password !== undefined && password !== ""
}
