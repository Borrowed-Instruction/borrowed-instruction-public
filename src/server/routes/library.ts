// The read routes (pull request 17): what the public screens read. Anyone may call them, they never
// read cookies, and Vercel's CDN keeps their answers for everyone. Each reads as anon
// (db.asAnonCached), so the database's policies decide what's visible.
//
// How fresh: everyday changes (a label added, a reading, a like, a field opening) show once an answer
// runs out, after a minute or a few. Takedowns don't wait: the database's triggers queue deleting the
// answers tagged image:<id>, label:<id> and home, which the runner does within its minute. So every
// answer carries the tags of what it shows: its labels and, for articles, every picture it names.
import { ApiError } from '../errors.js'
import {
  articleParams,
  articlesInput,
  fieldInput,
  pictureParams,
  type ArticleAnswer,
  type ArticlesAnswer,
  type FieldAnswer,
  type HomeAnswer,
  type LabelInUse,
  type LabelsAnswer,
  type PictureAnswer,
} from '../../shared/library.js'
import { articleCards, homeArticles, oneArticle } from '../data/articles.js'
import { homeRankings } from '../data/home.js'
import { labelsInUse, openedPicture, picturesWithEvery, resolveTerms } from '../data/library.js'
import { defineRoute } from './define-route.js'

const minute = 60
const imageTag = (id: number) => `image:${id}`
const labelTag = (id: number) => `label:${id}`

/** Every label in use, A→Z: for the list beside a search, and Home's index. */
export const labelsRoute = defineRoute({
  method: 'GET',
  path: '/api/labels',
  caller: 'visitor',
  // Any takedown deletes `home`; a new label shows within five minutes.
  cache: { seconds: 5 * minute, tags: () => ['labels', 'home'] },
  handler: async ({ db }): Promise<LabelsAnswer> =>
    db.asAnonCached(async (tx) => ({ labels: await labelsInUse(tx) })),
})

/**
 * A search: each term resolved to a label in use, then a page of the pictures carrying all of them,
 * newest first. Or why there are none: a label still waiting, labels that don't overlap yet, a term
 * that matches nothing, or initials that match several sentences.
 */
export const fieldRoute = defineRoute({
  method: 'GET',
  path: '/api/field',
  caller: 'visitor',
  input: fieldInput,
  cache: { seconds: minute, tags: () => ['field'] },
  handler: async ({ input, db, cacheTags, imageHost }): Promise<FieldAnswer> =>
    db.asAnonCached(async (tx) => {
      const terms = input.q
      const resolved = await resolveTerms(tx, terms)
      const labels: LabelInUse[] = []
      for (const [index, found] of resolved.entries()) {
        const term = terms[index] ?? ''
        // What a term doesn't find depends on every label in use, which any takedown changes.
        if (found.kind === 'nothing') {
          cacheTags(['home'])
          return { kind: 'nothing', term }
        }
        if (found.kind === 'choose') {
          cacheTags(['home', ...found.options.map((label) => labelTag(label.id))])
          return { kind: 'choose', term, options: found.options }
        }
        if (!labels.some((label) => label.id === found.label.id)) labels.push(found.label)
      }
      cacheTags(labels.map((label) => labelTag(label.id)))

      const waiting = labels.find((label) => !label.open)
      if (waiting !== undefined) {
        cacheTags(['home'])
        return { kind: 'waiting', label: waiting }
      }
      const { pictures, next } = await picturesWithEvery(
        tx,
        labels.map((label) => label.id),
        input.after,
      )
      if (pictures.length === 0 && input.after === undefined && labels.length > 1) {
        return { kind: 'apart', labels }
      }
      return { kind: 'pictures', imageHost, labels, pictures, next }
    }),
})

/** An opened picture: its caption, labels and readings. A picture nobody may see answers as a missing one. */
export const pictureRoute = defineRoute({
  method: 'GET',
  path: '/api/images/:id',
  caller: 'visitor',
  params: pictureParams,
  cache: { seconds: minute, tags: ({ params }) => [imageTag(params.id)] },
  handler: async ({ params, db, cacheTags, imageHost }): Promise<PictureAnswer> => {
    const found = await db.asAnonCached((tx) => openedPicture(tx, params.id))
    if (found === null) throw new ApiError(404, 'Not found.')
    cacheTags(found.labels.map((label) => labelTag(label.id)))
    return { imageHost, ...found }
  },
})

/** Home: the four rankings, the newest articles and the newest pictures. */
export const homeRoute = defineRoute({
  method: 'GET',
  path: '/api/home',
  caller: 'visitor',
  // Every change to a picture, label or reading that a takedown makes deletes `home`. Articles are
  // edited in the dashboard, and cleared with ops.delete_cached (supabase/OPERATORS.md).
  cache: { seconds: 5 * minute, tags: () => ['home', 'articles'] },
  handler: async ({ db, imageHost }): Promise<HomeAnswer> =>
    db.asAnonCached(async (tx) => {
      const rankings = await homeRankings(tx)
      const { articles } = await articleCards(tx, { limit: homeArticles })
      return { imageHost, ...rankings, articles }
    }),
})

/** Published articles, newest first, a page at a time. */
export const articlesRoute = defineRoute({
  method: 'GET',
  path: '/api/articles',
  caller: 'visitor',
  input: articlesInput,
  cache: { seconds: 60 * minute, tags: () => ['articles'] },
  handler: async ({ input, db, cacheTags, imageHost }): Promise<ArticlesAnswer> => {
    const { articles, next, pictureIds } = await db.asAnonCached((tx) => articleCards(tx, { after: input.after }))
    cacheTags(pictureIds.map(imageTag))
    return { imageHost, articles, next }
  },
})

/** One published article. A draft, or one that isn't there, answers "not found". */
export const articleRoute = defineRoute({
  method: 'GET',
  path: '/api/articles/:id',
  caller: 'visitor',
  params: articleParams,
  cache: { seconds: 60 * minute, tags: ({ params }) => ['articles', `article:${params.id}`] },
  handler: async ({ params, db, cacheTags, imageHost }): Promise<ArticleAnswer> => {
    const found = await db.asAnonCached((tx) => oneArticle(tx, params.id))
    if (found === null) throw new ApiError(404, 'Not found.')
    cacheTags(found.pictureIds.map(imageTag))
    return { imageHost, article: found.article }
  },
})
