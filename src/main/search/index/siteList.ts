export const SITE_LIST_URL =
  'https://raw.githubusercontent.com/kagisearch/smallweb/main/smallweb.txt'

/** The feeds in the list, each once and written the way it is requested. */
export function parseSiteList(text: string): string[] {
  const urls = new Set<string>()
  const addresses = text
    .replace(/(^|\s)#.*/gm, '$1')
    // Some lines hold two addresses, perhaps with nothing between them. One after "/" or "="
    // is part of the address before it.
    .split(/[,;]*\s+|(?<![\s/=?&])(?=https?:\/\/)/i)
  for (const address of addresses) {
    if (!URL.canParse(address)) continue
    const url = new URL(address)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
    // Never sent, so it makes no other feed.
    url.hash = ''
    urls.add(url.href)
  }
  return [...urls]
}
