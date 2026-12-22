// BI's own email addresses, on its domain. Cloudflare's Email Routing forwards each to Sahor and
// Justin, so there's no mailbox to run (Sahor, 2026-12-12, pull request 23). security@ is also in
// public/.well-known/security.txt (a test keeps the two the same).
export const contactAddresses = {
  hello: 'hello@borrowedinstruction.com',
  takedowns: 'takedowns@borrowedinstruction.com',
  security: 'security@borrowedinstruction.com',
} as const

/** BI's Instagram account (Sahor, 2026-12-21). Opened in a new tab from Home's footer. */
export const instagramUrl = 'https://www.instagram.com/borrowedinstruction/'
