import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  abbreviate,
  ArticleCard,
  Button,
  EmptyState,
  Footer,
  GuideSection,
  ImageWord,
  IndexHeader,
  LabelRankRow,
  MoreTile,
  RankRow,
  SectionLink,
  TagButton,
  type WordImage,
} from '../../design-system'
import { api } from '../../api'
import { contactAddresses, instagramUrl } from '../../contact'
import { toArticle } from '../../library'
import { useApi } from '../../useApi'
import { ArticleView } from '../article/ArticleView'
import { GUIDELINES } from './guidelines'
import { PRIVACY } from './privacy'
import type { Article, HomeData, ImageRank, LabelInUse } from './home-data'
import { reveal } from '../reveal'
import { wheelPixels } from '../wheel'
import styles from './Home.module.css'

const PAGES = ['About', 'Guidelines & Governance', 'Privacy', 'Label in use', 'Rankings', 'Article'] as const
type Page = (typeof PAGES)[number]

const ABOUT = [
  'Borrowed Instruction (BI) is an image library built and shaped collectively by its users. Through labelling, users can continually reshape how images are read and categorised.',
  'BI aims to create a space for personal and collective reflection. By encountering images without their original textual contexts, users can reflect on their own experiences, beliefs, and assumptions. When different images are grouped under the same label, their similarities, differences, and contradictions can reveal unexpected connections, prompting users to reconsider how images are interpreted and how meaning is constructed.',
]

const RANKS = [
  { id: 'labeled', label: 'Most Labeled', lead: 'The 10 images carrying the most labels — the ones the community has read in the most different ways.' },
  { id: 'readings', label: 'Most Readings', lead: 'The 10 images that have drawn the most readings — where people stopped and wrote what they read.' },
  { id: 'paired', label: 'Most Paired', lead: 'The 10 pairs most often read together in Reading Mode — two images that kept producing labels and readings side by side.' },
  { id: 'images', label: 'Most Images', lead: 'The 10 labels carrying the most images — the fields the community has filled furthest.' },
] as const
type Rank = (typeof RANKS)[number]['id']

const RANK_EMPTY: Record<Rank, string> = {
  labeled: 'No image in the library yet.',
  readings: 'No readings yet.',
  paired: 'No pairs have been read together yet.',
  images: 'No label in use yet.',
}

/** "image" and "images" in a line of prose become pictures in square brackets. */
function withImages(line: string, images: WordImage[]) {
  return line.split(/(images?)/).map((s, i) => (/^images?$/.test(s) ? <ImageWord key={i} word={s} images={images} /> : s))
}

/** Labels grouped by first letter, A. B. C. …; labels that don't start with a Latin letter go under their first character. */
function groupLabels(list: LabelInUse[]) {
  const groups: Record<string, LabelInUse[]> = {}
  ;[...list]
    .sort((a, b) => a.label.localeCompare(b.label))
    .forEach((l) => {
      const c = l.label.trim().charAt(0).toUpperCase()
      const k = /[A-Z]/.test(c) ? c : /[0-9]/.test(c) ? '#' : c
      ;(groups[k] ??= []).push(l)
    })
  return Object.entries(groups).sort(([a], [b]) => Number(a === '#') - Number(b === '#') || a.localeCompare(b))
}

function Lead({ children }: { children: ReactNode }) {
  return <p className={styles.lead}>{children}</p>
}

type HomeProps = {
  data: HomeData
  /** Where the content starts, below the masthead. */
  topOffset: number
  /** Opens an open label's field. */
  onJump?: (label: string) => void
  /** Opens a picture. */
  onOpen?: (id: number) => void
  onReading?: () => void
  /** The footer's Activity link: the history page, or Login for someone signed out. */
  onActivity?: () => void
}

/** The home page: an index of five sections on the left, the sections scrolling on the right, and the footer. */
export function Home({ data, topOffset, onJump, onOpen, onReading, onActivity }: HomeProps) {
  const [page, setPage] = useState<Page>('About')
  const [rank, setRank] = useState<Rank>('labeled')
  const [allArticles, setAllArticles] = useState(false)
  const [openArticle, setOpenArticle] = useState<Article | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const articleRowRef = useRef<HTMLDivElement>(null)
  const sectionRefs = useRef<Partial<Record<Page, HTMLDivElement | null>>>({})

  useEffect(() => (scrollRef.current ? reveal(scrollRef.current, '[data-section]') : undefined), [data])

  /* Article row: the vertical wheel moves the row sideways until it reaches an end, then the page scrolls on. */
  useEffect(() => {
    const row = articleRowRef.current
    if (!row) return
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      const max = row.scrollWidth - row.clientWidth
      if ((e.deltaY > 0 && row.scrollLeft < max - 1) || (e.deltaY < 0 && row.scrollLeft > 0)) {
        e.preventDefault()
        row.scrollLeft += wheelPixels(e)
      }
    }
    row.addEventListener('wheel', onWheel, { passive: false })
    return () => row.removeEventListener('wheel', onWheel)
  }, [data.articles.length])

  useEffect(() => {
    /* With an article open over the index, Escape closes only the article. */
    if (!allArticles || openArticle) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAllArticles(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [allArticles, openArticle])

  /* The index follows the scroll: the last section whose top has passed under the masthead, or the last one at the very end. */
  const spy = () => {
    const el = scrollRef.current
    if (!el) return
    const top = el.scrollTop
    let current: Page = PAGES[0]
    if (top + el.clientHeight >= el.scrollHeight - 4) current = PAGES[PAGES.length - 1]
    else
      PAGES.forEach((p) => {
        const s = sectionRefs.current[p]
        if (s && s.offsetTop - topOffset - 60 <= top) current = p
      })
    setPage(current)
  }

  const goTo = (p: Page) => {
    const el = scrollRef.current
    const s = sectionRefs.current[p]
    if (el && s) el.scrollTo({ top: Math.max(0, s.offsetTop - topOffset), behavior: 'smooth' })
  }

  const rankRows = (rows: ImageRank[], unit: string, withLabels = false) =>
    rows.map((r, i) => (
      <RankRow
        key={r.images.map((im) => im.id).join('-')}
        rank={i + 1}
        images={r.images}
        labels={withLabels ? r.images[0].labels.map(abbreviate) : undefined}
        metric={r.n + ' ' + unit + (r.n === 1 ? '' : 's')}
        last={i === rows.length - 1}
        onOpen={onOpen}
      />
    ))

  const rankList = {
    labeled: data.mostLabeled.length ? rankRows(data.mostLabeled, 'label', true) : null,
    readings: data.mostReadings.length ? rankRows(data.mostReadings, 'reading', true) : null,
    paired: data.mostPaired.length ? rankRows(data.mostPaired, 'time') : null,
    images: data.mostImages.length
      ? data.mostImages.map((r, i) => (
          <LabelRankRow
            key={r.label.label}
            rank={i + 1}
            label={r.label.label}
            count={r.label.count}
            waiting={r.label.waiting}
            images={r.images}
            last={i === data.mostImages.length - 1}
            onJump={onJump}
            onOpen={onOpen}
          />
        ))
      : null,
  }[rank]

  const bodies: Record<Page, ReactNode> = {
    About: ABOUT.map((l, i) => <Lead key={i}>{withImages(l, data.images)}</Lead>),

    'Guidelines & Governance': (
      <>
        {GUIDELINES.lead.map((l, i) => (
          <Lead key={i}>{withImages(l, data.images)}</Lead>
        ))}
        <div className={styles.guide}>
          {GUIDELINES.sections.map((s) => (
            <GuideSection key={s.id} num={s.num} label={s.label} intro={s.intro} blocks={s.blocks} />
          ))}
        </div>
      </>
    ),

    // Placeholder text until Justin's notice (Sahor, 2026-12-14); see privacy.ts.
    Privacy: (
      <>
        {PRIVACY.lead.map((l, i) => (
          <Lead key={i}>{l}</Lead>
        ))}
        <div className={styles.guide}>
          {PRIVACY.sections.map((s) => (
            <GuideSection key={s.id} num={s.num} label={s.label} intro={s.intro} blocks={s.blocks} />
          ))}
        </div>
      </>
    ),

    'Label in use': (
      <>
        <Lead>
          Every label below is a visual field the community has opened. Each one gathers the images that someone thought belonged to that word. Choose a label to enter
          its field.
        </Lead>
        {data.labelsInUse.length ? (
          <div className={styles.labelGroups}>
            {groupLabels(data.labelsInUse).map(([letter, list]) => (
              <div key={letter} className={styles.labelGroup}>
                <span className={styles.letter}>{letter + '.'}</span>
                <div className={styles.labelList}>
                  {list.map((l) => (
                    <span key={l.label} className={styles.tagWrap}>
                      <TagButton
                        label={abbreviate(l.label)}
                        title={l.label}
                        count={l.count}
                        waiting={l.waiting}
                        onClick={onJump && (() => onJump(l.label))}
                      />
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState>No label in use yet.</EmptyState>
        )}
      </>
    ),

    Rankings: (
      <>
        <Lead>{RANKS.find((r) => r.id === rank)!.lead}</Lead>
        <div className={styles.rankButtons}>
          {RANKS.map((r) => (
            <Button key={r.id} variant="secondary" pressed={r.id === rank} onClick={() => setRank(r.id)}>
              {r.label}
            </Button>
          ))}
        </div>
        {rankList ? <div>{rankList}</div> : <EmptyState>{RANK_EMPTY[rank]}</EmptyState>}
      </>
    ),

    Article: data.articles.length ? (
      <div ref={articleRowRef} data-reveal-row="" className={styles.articleRow}>
        {data.articles.slice(0, 6).map((a) => (
          <div key={a.id} className={styles.articleSlot}>
            <ArticleCard {...a} onOpen={() => setOpenArticle(a)} />
          </div>
        ))}
        <MoreTile onClick={() => setAllArticles(true)} />
      </div>
    ) : (
      <EmptyState>Nothing published yet.</EmptyState>
    ),
  }

  return (
    <>
      <div className={styles.home} style={{ '--top-offset': topOffset + 'px' } as CSSProperties}>
        <nav className={styles.nav}>
          {PAGES.map((p) => (
            <SectionLink key={p} label={p} active={p === page} onClick={() => goTo(p)} />
          ))}
        </nav>
        <section className={styles.frame}>
          <div ref={scrollRef} onScroll={spy} className={styles.scroller}>
            {PAGES.map((p) => (
              <div
                key={p}
                ref={(el) => {
                  sectionRefs.current[p] = el
                }}
                data-section={p}
                className={styles.section}
              >
                {bodies[p]}
              </div>
            ))}
            <Footer
              className={styles.footer}
              note="A platform for image reading, connecting and conflicting."
              groups={[
                {
                  title: 'Discover',
                  links: [
                    { label: 'Label in use', onClick: () => goTo('Label in use') },
                    { label: 'Rankings', onClick: () => goTo('Rankings') },
                    { label: 'Article', onClick: () => setAllArticles(true) },
                    { label: 'Reading mode', onClick: onReading },
                  ],
                },
                {
                  title: 'Information',
                  links: [
                    { label: 'About', onClick: () => goTo('About') },
                    { label: 'Guidelines & Governance', onClick: () => goTo('Guidelines & Governance') },
                    { label: 'Privacy', onClick: () => goTo('Privacy') },
                    { label: 'Activity', onClick: onActivity },
                  ],
                },
                {
                  title: 'Contact',
                  links: [
                    { label: 'Email', href: `mailto:${contactAddresses.hello}` },
                    { label: 'Takedowns', href: `mailto:${contactAddresses.takedowns}` },
                    { label: 'Instagram', href: instagramUrl },
                  ],
                },
              ]}
              credit={
                <>
                  {'Definitions from '}
                  <a href="https://en.wiktionary.org/" target="_blank" rel="noopener noreferrer">
                    Wiktionary
                  </a>
                  {', under '}
                  <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">
                    CC BY-SA 4.0
                  </a>
                </>
              }
            />
          </div>
        </section>
      </div>
      {allArticles && <AllArticles onOpen={setOpenArticle} onClose={() => setAllArticles(false)} />}
      {openArticle && (
        <ArticleView
          key={openArticle.id}
          article={openArticle}
          articles={data.articles}
          onOpenArticle={setOpenArticle}
          onAll={() => {
            setOpenArticle(null)
            setAllArticles(true)
          }}
          onClose={() => setOpenArticle(null)}
        />
      )}
    </>
  )
}

/** Every published article, newest first, a page at a time (GET /api/articles). */
function useArticleList() {
  const first = useApi('articles', (signal) => api.articles(null, { signal }))
  const [more, setMore] = useState<{ articles: Article[]; next: number | null } | null>(null)
  const [busy, setBusy] = useState(false)
  if (first.state !== 'ready') return { state: first.state, articles: [] as Article[], next: null, busy, loadMore: () => {} }
  const articles = [...first.data.articles.map((card) => toArticle(card, first.data.imageHost)), ...(more?.articles ?? [])]
  const next = more === null ? first.data.next : more.next
  const loadMore = () => {
    if (next === null || busy) return
    setBusy(true)
    api
      .articles(next)
      .then((page) =>
        setMore((had) => ({ articles: [...(had?.articles ?? []), ...page.articles.map((card) => toArticle(card, page.imageHost))], next: page.next })),
      )
      .catch(() => {})
      .finally(() => setBusy(false))
  }
  return { state: first.state, articles, next, busy, loadMore }
}

function AllArticles({ onOpen, onClose }: { onOpen: (article: Article) => void; onClose: () => void }) {
  const list = useArticleList()
  return (
    <div className={styles.allArticles}>
      <IndexHeader title="Article" onAction={onClose} />
      {list.state === 'loading' && <EmptyState>Loading…</EmptyState>}
      {list.state === 'failed' && <EmptyState>The articles can't be shown right now. Try again in a moment.</EmptyState>}
      {list.state === 'ready' && list.articles.length === 0 && <EmptyState>Nothing published yet.</EmptyState>}
      <div className={styles.articleGrid}>
        {list.articles.map((a) => (
          <ArticleCard key={a.id} {...a} onOpen={() => onOpen(a)} />
        ))}
      </div>
      {list.next !== null && (
        <Button variant="secondary" onClick={list.loadMore} disabled={list.busy}>
          More
        </Button>
      )}
    </div>
  )
}
