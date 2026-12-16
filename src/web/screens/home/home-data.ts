// What the home page shows, made from two of the API's answers: GET /api/home (the rankings, the
// newest articles and pictures) and GET /api/labels (every label in use).
import type { HomeAnswer, LabelsAnswer } from '../../../shared/library'
import { toArticle, toImage, toLabel, type Article, type LabelInUse, type LibraryImage } from '../../library'

export type { Article, LabelInUse }
export type HomeImage = LibraryImage
export type ImageRank = { images: HomeImage[]; n: number }
export type LabelRank = { label: LabelInUse; images: HomeImage[] }

export type HomeData = {
  /** The newest pictures: for the "images" in the prose, the loader and Reading Mode. */
  images: HomeImage[]
  /** Every label in use, A→Z, open or waiting. */
  labelsInUse: LabelInUse[]
  mostLabeled: ImageRank[]
  mostReadings: ImageRank[]
  mostPaired: ImageRank[]
  mostImages: LabelRank[]
  /** The newest articles. */
  articles: Article[]
}

export function homeData(home: HomeAnswer, labels: LabelsAnswer): HomeData {
  const image = (picture: Parameters<typeof toImage>[0]) => toImage(picture, home.imageHost)
  const ranks = (rows: HomeAnswer['mostLabeled']): ImageRank[] => rows.map((row) => ({ images: row.pictures.map(image), n: row.n }))
  return {
    images: home.pictures.map(image),
    labelsInUse: labels.labels.map(toLabel),
    mostLabeled: ranks(home.mostLabeled),
    mostReadings: ranks(home.mostReadings),
    mostPaired: ranks(home.mostPaired),
    mostImages: home.mostImages.map((row) => ({ label: toLabel(row.label), images: row.pictures.map(image) })),
    articles: home.articles.map((card) => toArticle(card, home.imageHost)),
  }
}
