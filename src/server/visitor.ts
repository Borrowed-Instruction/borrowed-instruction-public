// The visitor's own address, for the limits Supabase Auth counts per address. On Vercel, x-real-ip
// holds the address the request came from: Vercel sets it, and doesn't pass on an address the
// visitor claims (its docs, "Request headers"). Anywhere else, including tests, it's absent.
import { isIP } from 'node:net'

export function visitorAddress(headers: Headers): string | null {
  const address = headers.get('x-real-ip')?.trim() ?? ''
  return isIP(address) === 0 ? null : address
}
