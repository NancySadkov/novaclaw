
export const HTML_EMBED_PATH = "embed.html"

export function isHtmlEmbedDocument(pathOrFile: string) {
  const basename = pathOrFile.split(/[\\/]/).pop() ?? ""
  return basename === HTML_EMBED_PATH
}

export const HTML_EMBED_CSP =
  "default-src 'none'; img-src data: blob:; media-src data: blob:; font-src data:; " +
  "style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"

export const htmlEmbedCspMeta = () => `<meta http-equiv="Content-Security-Policy" content="${HTML_EMBED_CSP}">`
