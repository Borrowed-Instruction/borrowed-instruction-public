// The cross-site request check. A page on another site can make a signed-in person's browser send
// a request to BI, and the browser attaches their cookies. So every write (POST, PUT, PATCH, DELETE)
// must come from one of BI's own addresses, and must be JSON. This is BI's own check, not a library's.

/** True if a write comes from one of BI's own addresses. */
export function isOwnOrigin(headers: Headers, allowedOrigins: ReadonlySet<string>): boolean {
  // Current browsers send Sec-Fetch-Site. Only same-origin is BI itself: same-site would also let in
  // other addresses under BI's domain, such as the image host.
  const fetchSite = headers.get('sec-fetch-site')
  if (fetchSite !== null && fetchSite !== 'same-origin') return false
  // Browsers send Origin with every POST, PUT, PATCH and DELETE, same-origin ones included.
  // No Origin, or "null", means no write.
  const origin = headers.get('origin')
  return origin !== null && allowedOrigins.has(origin)
}

/**
 * True if the body is declared as JSON. A plain form on another site can't send JSON, and the API
 * grants no cross-origin permissions, so the browser stops scripts on other sites from sending it.
 */
export function isJson(contentType: string | undefined): boolean {
  if (contentType === undefined) return false
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase()
  return mediaType === 'application/json'
}
