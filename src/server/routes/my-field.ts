// My field (pull request 22): the signed-in person's saved pictures, with their own search. For
// someone signed in, run as them (db.asUser), never cached.
import type { LabelInUse } from '../../shared/library.js'
import { myFieldInput, type MyFieldAnswer } from '../../shared/my-field.js'
import { resolveTerms } from '../data/library.js'
import { mySavedPictures } from '../data/my-field.js'
import { defineRoute } from './define-route.js'

/**
 * Your saved pictures, newest saved first. A search resolves each term as the field's does; any label
 * in use finds pictures, a waiting one too, since nobody else sees this field.
 */
export const myFieldRoute = defineRoute({
  method: 'GET',
  path: '/api/me/field',
  caller: 'curator',
  input: myFieldInput,
  handler: async ({ input, db, imageHost }): Promise<MyFieldAnswer> =>
    db.asUser(async (tx) => {
      const terms = input.q ?? []
      const labels: LabelInUse[] = []
      if (terms.length > 0) {
        const resolved = await resolveTerms(tx, terms)
        for (const [index, found] of resolved.entries()) {
          const term = terms[index] ?? ''
          if (found.kind === 'nothing') return { kind: 'nothing', term }
          if (found.kind === 'choose') return { kind: 'choose', term, options: found.options }
          if (!labels.some((label) => label.id === found.label.id)) labels.push(found.label)
        }
      }
      const { pictures, next } = await mySavedPictures(
        tx,
        labels.map((label) => label.id),
        input.after,
      )
      return { kind: 'pictures', imageHost, labels, pictures, next }
    }),
})
