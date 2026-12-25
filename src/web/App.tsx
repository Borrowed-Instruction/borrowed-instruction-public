import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { searchQuery, searchTerms } from '../shared/library'
import { accountApi, api } from './api'
import { AccountButton, Button, Dock, EmptyState, IconButton, Loader, Masthead, RearrangeControl, Toaster, type RearrangeMode } from './design-system'
import { ActivityPage } from './screens/activity/ActivityPage'
import { ActivityPanel } from './screens/activity/ActivityPanel'
import { AccountMenu } from './screens/account/AccountMenu'
import { AccountPanel } from './screens/account/AccountPanel'
import { LoginPanel } from './screens/account/LoginPanel'
import { useAccount } from './screens/account/useAccount'
import { Field } from './screens/field/Field'
import { useField } from './screens/field/useField'
import { MyField } from './screens/my-field/MyField'
import { useMyField } from './screens/my-field/useMyField'
import { ReadingMode } from './screens/reading/ReadingMode'
import { neighbour } from './screens/focus/browse'
import { OpenedPicture } from './screens/focus/ImageFocus'
import { UploadPanel } from './screens/upload/UploadPanel'
import { Home } from './screens/home/Home'
import { homeData } from './screens/home/home-data'
import { useHomePair } from './screens/home/useHomePair'
import type { LibraryImage } from './library'
import { useApi } from './useApi'
import styles from './App.module.css'

const newSeed = () => Math.floor(Math.random() * 1e5)

/** How long typing must pause before a search is sent. */
const SEARCH_PAUSE_MS = 250

/** Before Home's pictures arrive: one list, so nothing is worked out again. */
const none: LibraryImage[] = []

/** The value, once it has stopped changing for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

/** The single surface: a white field with the masthead at the top, the dock at the bottom, and beneath them
    the home page or, once a label is typed, that label's field. An opened picture sits over either, and a side
    panel (Login, the account, or Add an image) over everything. Everything shown comes from BI's API (src/web/api.ts). */
export default function App() {
  const { account, reload: reloadAccount, changed: accountChanged, activitySeen } = useAccount()
  const [panel, setPanel] = useState<'login' | 'account' | 'upload' | null>(null)
  const signedIn = account.state === 'signedIn'
  /* Actions that need an account open Login for someone signed out. On an opened picture, someone signed in
     contributes (pull request 21). */
  const requireAccount = () => {
    if (!signedIn) setPanel('login')
  }
  /* Activity's panel and history page (pull request 22): each look loads afresh. */
  const [activityLook, setActivityLook] = useState<number | null>(null)
  const [historyLook, setHistoryLook] = useState<number | null>(null)
  const looks = useRef(0)
  const openActivity = () => {
    looks.current += 1
    setActivityLook(looks.current)
  }
  const openHistory = () => {
    looks.current += 1
    setActivityLook(null)
    setHistoryLook(looks.current)
  }
  /* My field (pull request 22): their saved pictures, with their own search. */
  const [own, setOwn] = useState(false)
  const [ownQuery, setOwnQuery] = useState('')
  const [ownVersion, setOwnVersion] = useState(0)
  const ownRef = useRef<HTMLDivElement>(null)
  const signOut = async () => {
    homePair.signedOut()
    setPanel(null)
    setActivityLook(null)
    setHistoryLook(null)
    setOwn(false)
    setReading(false)
    /* A picture still open keeps nothing of their board's order, so ← and → can't step through their saves. */
    setBrowse([])
    try {
      await accountApi.signOut()
    } catch {
      /* The API clears the cookies even when Supabase Auth can't be reached: this browser is signed out either way. */
    }
    reloadAccount()
  }

  const [query, setQuery] = useState('')
  const searching = searchTerms(query).length > 0
  const [homeKey, setHomeKey] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [topPad, setTopPad] = useState(150)
  const [seed, setSeed] = useState(7)
  const [mode, setMode] = useState<RearrangeMode>('random')
  const [zoom, setZoom] = useState(1)
  const [focusId, setFocusId] = useState<number | null>(null)
  /* The order of the pictures on the board a picture was opened from, for ← and →; empty for any other screen. */
  const [browse, setBrowse] = useState<number[]>([])
  const openFromBoard = (id: number, order: number[]) => {
    setBrowse(order)
    setFocusId(id)
  }
  const openAlone = (id: number) => openFromBoard(id, [])
  /* Not behind an open side panel. */
  const stepFocus =
    focusId !== null && panel === null && activityLook === null && browse.includes(focusId)
      ? (step: -1 | 1) => {
          const next = neighbour(browse, focusId, step)
          if (next === null) return
          /* The picture first clicked keeps the keyboard's focus under the veil: Enter would open it again. */
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
          setFocusId(next)
        }
      : undefined
  /* Closing a picture in My field asks for it again, so a picture unsaved there leaves (the last answer stays meanwhile). */
  const closeFocus = useCallback(() => {
    setFocusId(null)
    setOwnVersion((v) => v + 1)
  }, [setFocusId, setOwnVersion])
  /* Reading Mode is for signed-in people only again (pull request 22), ending the 2026-11-01 arrangement. */
  const [reading, setReading] = useState(false)
  const openReading = () => {
    if (!signedIn) {
      setPanel('login')
      return
    }
    homePair.settle()
    setFocusId(null)
    setReading(true)
  }
  const mastRef = useRef<HTMLDivElement>(null)
  const fieldRef = useRef<HTMLDivElement>(null)

  const home = useApi('home', (signal) => api.home({ signal }))
  const labelsAnswer = useApi('labels', (signal) => api.labels({ signal }))
  const data = useMemo(
    () => (home.state === 'ready' && labelsAnswer.state === 'ready' ? homeData(home.data, labelsAnswer.data) : null),
    [home, labelsAnswer],
  )
  const homePair = useHomePair({
    account: account.state,
    showing: data !== null && !searching && !own && !reading,
    images: data?.images ?? none,
  })
  const openLabels = useMemo(() => (data ? data.labelsInUse.filter((l) => !l.waiting).map((l) => l.label) : []), [data])
  const loaderImages = useMemo(() => (data ? data.images.map((i) => i.small).filter(Boolean) : []), [data])

  /* The field follows the search once typing pauses; the screen switches to it at once. */
  const settledQuery = useSettled(query, SEARCH_PAUSE_MS)
  const terms = useMemo(() => searchTerms(settledQuery), [settledQuery])
  const field = useField(terms)
  const found = field.result?.state === 'ready' && field.result.data.kind === 'images' ? field.result.data : null
  const selected = found ? found.labels : terms
  const settledOwn = useSettled(ownQuery, SEARCH_PAUSE_MS)
  const ownTerms = useMemo(() => searchTerms(settledOwn), [settledOwn])
  const mine = useMyField(own && signedIn, ownTerms, ownVersion)
  const ownFound = mine.result?.state === 'ready' && mine.result.data.kind === 'images' ? mine.result.data : null
  const hasImages = own ? ownFound !== null && ownFound.images.length > 0 : found !== null && found.images.length > 0
  /* Reading Mode draws from the field on screen, else the whole library: My field isn't a field anyone else sees. */
  const readingField = !own && searching && found !== null ? { ids: found.labelIds, words: found.labels } : { ids: [], words: [] }

  /* Content starts just below the masthead, whatever height the wordmark wraps to. */
  useEffect(() => {
    const el = mastRef.current
    if (!el) return
    const measure = () => {
      if (el.offsetHeight) setTopPad(el.offsetHeight + 6)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    measure()
    return () => ro.disconnect()
  }, [])

  /* A new layout, from the top, only when the searched labels change: not on every keystroke. */
  const termsKey = searchQuery(terms)
  const firstKey = useRef(true)
  useEffect(() => {
    if (firstKey.current) {
      firstKey.current = false
      return
    }
    setSeed(newSeed())
    if (fieldRef.current) fieldRef.current.scrollTop = 0
  }, [termsKey])

  const jump = (label: string) => {
    if (!openLabels.includes(label)) return
    setFocusId(null)
    setReading(false)
    setOwn(false)
    setHistoryLook(null)
    setQuery(label)
    setSeed(newSeed())
  }

  return (
    <div className={styles.app}>
      {searching ? (
        <Field
          scrollRef={fieldRef}
          terms={terms}
          result={field.result}
          openLabels={openLabels}
          selected={selected}
          onToggleLabel={(l) => setQuery((selected.includes(l) ? selected.filter((x) => x !== l) : [...selected, l]).join(' / '))}
          onChoose={(term, label) => setQuery(terms.map((t) => (t === term ? label : t)).join(' / '))}
          onOpen={openFromBoard}
          onNearEnd={field.loadMore}
          seed={seed}
          mode={mode}
          zoom={zoom}
          topPad={topPad}
        />
      ) : data ? (
        <Home
          key={homeKey}
          data={data}
          backdrop={homePair.shown}
          covered={own}
          topOffset={topPad - 4}
          onJump={jump}
          onOpen={openAlone}
          onReading={openReading}
          onActivity={() => (signedIn ? openHistory() : setPanel('login'))}
        />
      ) : (
        <div className={styles.status}>
          <EmptyState>
            {home.state === 'failed' || labelsAnswer.state === 'failed' ? "BI can't be reached right now. Try again in a moment." : 'Loading…'}
          </EmptyState>
        </div>
      )}
      {own && account.state === 'signedIn' && (
        <MyField
          scrollRef={ownRef}
          result={mine.result}
          terms={ownTerms}
          onChoose={(term, label) => setOwnQuery(ownTerms.map((t) => (t === term ? label : t)).join(' / '))}
          onOpen={openFromBoard}
          onNearEnd={mine.loadMore}
          onExit={() => {
            setOwn(false)
            setFocusId(null)
          }}
          seed={seed}
          mode={mode}
          zoom={zoom}
          topPad={topPad}
        />
      )}
      {own && account.state === 'signedIn' ? (
        <Masthead
          ref={mastRef}
          prefix={account.account.handle}
          value={ownQuery}
          onChange={setOwnQuery}
          onHome={() => {
            setOwnQuery('')
            setFocusId(null)
          }}
        />
      ) : (
        <Masthead
          ref={mastRef}
          value={query}
          onChange={setQuery}
          onHome={() => {
            setQuery('')
            setFocusId(null)
            setHomeKey((k) => k + 1)
            homePair.pickAgain()
          }}
        />
      )}
      <Dock
        right={
          (own || searching) &&
          hasImages && (
            <>
              <IconButton glyph="−" label="Smaller" onClick={() => setZoom((z) => Math.max(0, z - 1))} />
              <IconButton glyph="+" label="Larger" onClick={() => setZoom((z) => Math.min(4, z + 1))} />
              <IconButton
                glyph="◎"
                label="Back to the top"
                onClick={() => {
                  setZoom(1)
                  const scroller = own ? ownRef.current : fieldRef.current
                  if (scroller) scroller.scrollTop = 0
                }}
              />
            </>
          )
        }
      >
        {account.state === 'signedIn' ? (
          <>
            <AccountMenu
              count={account.activityUnseen}
              items={[
                { label: 'Add an image', onClick: () => setPanel('upload') },
                { label: 'Activity', count: account.activityUnseen || undefined, onClick: openActivity },
                ...(own
                  ? []
                  : [
                      {
                        label: 'My field',
                        onClick: () => {
                          setFocusId(null)
                          setHistoryLook(null)
                          setOwn(true)
                        },
                      },
                    ]),
                { label: 'Account', onClick: () => setPanel('account') },
                { label: 'Sign out', onClick: signOut },
              ]}
            />
            <Button variant="secondary" onClick={openReading}>
              Reading Mode
            </Button>
          </>
        ) : account.state === 'signedOut' ? (
          <AccountButton signedIn={false} onLogin={() => setPanel('login')} />
        ) : null}
        {(own || searching) && hasImages && (
          <RearrangeControl
            mode={mode}
            onModeChange={(m) => {
              setMode(m)
              setSeed((s) => s + 1)
            }}
            onRearrange={() => setSeed(newSeed())}
          />
        )}
      </Dock>
      {reading && account.state === 'signedIn' && (
        <ReadingMode
          field={readingField}
          labels={data ? data.labelsInUse.map((l) => l.label) : []}
          me={account.account.handle}
          pair={homePair.drawn}
          onPair={homePair.seen}
          onExit={() => setReading(false)}
          onOpen={openAlone}
        />
      )}
      {historyLook !== null && account.state === 'signedIn' && (
        <ActivityPage look={historyLook} onExit={() => setHistoryLook(null)} onOpen={openAlone} onSeen={activitySeen} />
      )}
      {focusId !== null && (
        <OpenedPicture
          key={focusId}
          id={focusId}
          raised={reading || historyLook !== null}
          activeLabel={selected[0]}
          me={account.state === 'signedIn' ? account.account.handle : null}
          labelsInUse={data ? data.labelsInUse.map((l) => l.label) : []}
          onClose={closeFocus}
          onStep={stepFocus}
          onJump={jump}
          onRequireAccount={requireAccount}
        />
      )}
      {/* Kept while someone is signed in, so closing it keeps the picture and what was typed (Sahor, 2026-12-06). */}
      {account.state === 'signedIn' && (
        <UploadPanel
          open={panel === 'upload'}
          onClose={() => setPanel(null)}
          labelsInUse={data ? data.labelsInUse.map((l) => l.label) : []}
          onOpen={(id) => {
            setPanel(null)
            openAlone(id)
          }}
        />
      )}
      {account.state === 'signedIn' && (
        <ActivityPanel
          look={activityLook}
          onClose={() => setActivityLook(null)}
          onOpen={(picture) => {
            setActivityLook(null)
            openAlone(picture)
          }}
          onViewAll={openHistory}
          onSeen={activitySeen}
        />
      )}
      {account.state === 'signedIn' ? (
        <AccountPanel
          open={panel === 'account'}
          onClose={() => setPanel(null)}
          account={account.account}
          onChanged={accountChanged}
          onSignOut={signOut}
        />
      ) : (
        <LoginPanel
          open={panel === 'login'}
          onClose={() => setPanel(null)}
          onSignedIn={() => {
            homePair.signedIn()
            setPanel(null)
            reloadAccount()
          }}
        />
      )}
      <Toaster />
      {!loaded && <Loader images={loaderImages} onDone={() => setLoaded(true)} />}
    </div>
  )
}
