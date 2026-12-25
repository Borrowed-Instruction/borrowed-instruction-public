// A picture's source link, in Add an image and in Edit details: a web address, with https:// added
// when it's left off (Sahor, 2026-12-24). The database checks a new or changed link again
// (private.link_is_a_web_address).

/** The most characters in a link: the column's own limit. */
export const linkLimit = 2000

/** Placeholders for Justin's words. */
export const linkMessages = {
  notWeb: 'Give a web address, such as https://example.com.',
  tooLong: 'That link is too long.',
} as const

// http or https, a host with a dot in it, no spaces, and no name or password before the host (or an
// email address would pass). The database's pattern too.
const webAddress = /^https?:\/\/[^/?#\s@]+\.[^/?#\s@]+([/?#]\S*)?$/i

/** Starts with a scheme: "javascript:", "mailto:". A colon before a digit is a port ("example.com:8080"). */
const scheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i

/** The link as it's saved, or what's wrong with it. */
export function readLink(typed: string): { readonly link: string } | { readonly problem: string } {
  const text = typed.trim()
  const web = /^https?:\/\//i.test(text)
  if (!web && scheme.test(text)) return { problem: linkMessages.notWeb }
  const address = web ? text : `https://${text}`
  if ([...address].length > linkLimit) return { problem: linkMessages.tooLong }
  if (!webAddress.test(address)) return { problem: linkMessages.notWeb }
  try {
    new URL(address)
  } catch {
    return { problem: linkMessages.notWeb }
  }
  return { link: address }
}
