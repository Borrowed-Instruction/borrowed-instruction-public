/** An answer a route gives on purpose, such as "not found". Anything else a route throws answers 500. */
export class ApiError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 503

  constructor(status: ApiError['status'], message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

/** One answer for a code that's wrong or too old, wherever it's given. */
export const wrongCode = 'That code isn\'t right. Try the one showing now.'
