// Queries are written with the sql tag, so values always travel separately from the SQL text:
//   sql`select handle from public.profiles where id = ${id}`
// becomes the text "... where id = $1" with id as its value. Text can't be built from strings,
// so there's no way to splice what someone typed into a query.

export type SqlValue = string | number | boolean | null | Date | Uint8Array | readonly SqlValue[]

export type Sql = {
  readonly text: string
  readonly values: readonly SqlValue[]
}

// Every query the tag makes is remembered, so the wrapper can refuse anything else.
const madeByTag = new WeakSet<Sql>()

export function sql(strings: TemplateStringsArray, ...values: SqlValue[]): Sql {
  // A real template literal's strings are frozen and carry their raw text.
  if (!Array.isArray(strings) || !Array.isArray(strings.raw) || !Object.isFrozen(strings)) {
    throw new TypeError('sql is a template tag: write sql`select ...`, never sql(text).')
  }
  const text = strings.reduce((joined, part, index) => (index === 0 ? part : `${joined}$${index}${part}`), '')
  const query: Sql = Object.freeze({ text, values: Object.freeze([...values]) })
  madeByTag.add(query)
  return query
}

export function isSql(query: unknown): query is Sql {
  return typeof query === 'object' && query !== null && madeByTag.has(query as Sql)
}
