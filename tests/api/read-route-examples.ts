// An example request for each cached route that reads the database (the read routes, pull request 17).
// The cached-responses check for these runs against the local Supabase, in
// tests/db/read-routes.test.ts; tests/api/caching.test.ts checks every cached route has an example
// here or there. The ids are the seed's (supabase/seeds/).
export const readRouteExamples: Readonly<Record<string, string>> = {
  '/api/labels': '/api/labels',
  '/api/field': '/api/field?q=bedroom/masculinity',
  '/api/images/:id': '/api/images/3',
  '/api/home': '/api/home',
  '/api/articles': '/api/articles',
  '/api/articles/:id': '/api/articles/1',
}
