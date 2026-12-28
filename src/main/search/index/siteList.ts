export const SITE_LIST_URL =
  'https://raw.githubusercontent.com/kagisearch/smallweb/main/smallweb.txt'

function withoutEndMarks(address: string): string {
  // A pattern such as /[,;]+$/ would take hours for 5 MB of commas.
  let end = address.length
  while (end && ',;'.includes(address[end - 1])) end--
  return address.slice(0, end)
}

/** The feeds in the list, each once and written the way it is requested. None in a web page. */
export function parseSiteList(text: string): string[] {
  const urls = new Set<string>()
  // Perhaps the sign-in page of a Wi-Fi network.
  if (text.trimStart().startsWith('<')) return []
  const addresses = text
    .replace(/(^|\s)#.*/gm, '$1')
    // Some lines hold two addresses, perhaps with nothing between them. One after "/" or "="
    // is part of the address before it.
    .split(/\s+|(?<![\s/=?&])(?=https?:\/\/)/i)
    .map(withoutEndMarks)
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
