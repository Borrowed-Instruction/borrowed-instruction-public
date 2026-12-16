import { describe, expect, it } from 'vitest'
import { isSql, sql } from '../../src/server/db/sql.js'

describe('the sql tag', () => {
  it('keeps values apart from the text', () => {
    const name = "'; drop table people; --"
    const query = sql`select id from public.people where name = ${name} and age > ${30}`
    expect(query.text).toBe('select id from public.people where name = $1 and age > $2')
    expect(query.values).toEqual([name, 30])
  })

  it('makes queries the wrapper accepts, and nothing else does', () => {
    expect(isSql(sql`select 1`)).toBe(true)
    expect(isSql({ text: 'select 1', values: [] })).toBe(false)
    expect(isSql(null)).toBe(false)
  })

  it('makes queries that can\'t be changed afterwards', () => {
    const query = sql`select ${1}`
    expect(Object.isFrozen(query)).toBe(true)
    expect(Object.isFrozen(query.values)).toBe(true)
  })

  it('refuses to be called as a function', () => {
    const text = 'select 1'
    const fake = Object.assign([text], { raw: [text] }) as unknown as TemplateStringsArray
    expect(() => sql(fake)).toThrow('template tag')
  })
})
