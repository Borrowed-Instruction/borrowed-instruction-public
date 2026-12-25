import { useCallback, useEffect, useRef, useState } from 'react'
import type { ImageType } from '../../../shared/uploads'
import { uploadApi } from '../../api'
import {
  afterComplete,
  blankCaption,
  checkFile,
  firstLook,
  follow,
  inWords,
  missing,
  completeInput,
  sendAndCheck,
  type CaptionDraft,
  type FileStage,
  type Following,
  type UploadCalls,
} from './upload-flow'

/** The chosen file, its type, and its preview (a blob: address, which the page's img-src allows). */
type Chosen = { readonly file: File; readonly type: ImageType; readonly preview: string }

/**
 * The upload panel's state. A file is sent and checked as soon as it's chosen, while the caption is
 * typed. The draft is kept while the page is open (Sahor, 2026-12-06): closing the panel keeps it;
 * choosing another file, or leaving the page, ends it. After "Add to the field" the form clears and a
 * status line follows the picture until it's in the library, when `onAdded` hears of it.
 */
export function useUpload(onAdded: (picture: number | null) => void, calls: UploadCalls = uploadApi) {
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [stage, setStage] = useState<FileStage>({ stage: 'none' })
  const [caption, setCaption] = useState<CaptionDraft>(blankCaption)
  const [labels, setLabels] = useState<string[]>([])
  const [following, setFollowing] = useState<Following | null>(null)
  const [adding, setAdding] = useState(false)
  /** Whether a save is under way, for the page's pagehide handler, which sees no state. */
  const saving = useRef(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** The draft the API holds for the chosen file, while there is one: closed when it's dropped. */
  const draft = useRef<string | null>(null)
  const run = useRef<AbortController | null>(null)
  const followRun = useRef<AbortController | null>(null)
  const preview = useRef<string | null>(null)
  const added = useRef(onAdded)
  useEffect(() => {
    added.current = onAdded
  })

  /** Where the last picture added stands now. */
  const report = useCallback((next: Following) => {
    setFollowing(next)
    if (next.state === 'live') added.current(next.id)
  }, [])

  /** Ends whatever is under way for the chosen file, and its draft. */
  const drop = useCallback(() => {
    run.current?.abort()
    run.current = null
    if (draft.current !== null) void calls.close(draft.current).catch(() => undefined)
    draft.current = null
    if (preview.current !== null) URL.revokeObjectURL(preview.current)
    preview.current = null
  }, [calls])

  const start = useCallback(
    (file: File, type: ImageType) => {
      const controller = new AbortController()
      run.current = controller
      void sendAndCheck(file, type, calls, setStage, (id) => (draft.current = id), controller.signal)
    },
    [calls],
  )

  /** A file dropped or chosen: looked at here first, then sent and checked at once. */
  const choose = useCallback(
    (file: File) => {
      drop()
      setProblem(null)
      const look = firstLook(file)
      if ('problem' in look) {
        setChosen(null)
        setStage({ stage: 'refused', message: look.problem })
        return
      }
      const address = URL.createObjectURL(file)
      preview.current = address
      setChosen({ file, type: look.type, preview: address })
      start(file, look.type)
    },
    [drop, start],
  )

  /** Lets go of the chosen file: after a duplicate, Change file. */
  const clearFile = useCallback(() => {
    drop()
    setChosen(null)
    setStage({ stage: 'none' })
  }, [drop])

  /** After a failure: asks again about the file already sent, or sends it again. */
  const retry = useCallback(() => {
    if (stage.stage !== 'failed' || chosen === null) return
    if (stage.retry === 'check' && draft.current !== null) {
      const controller = new AbortController()
      run.current = controller
      void checkFile(draft.current, calls, setStage, (id) => (draft.current = id), controller.signal)
      return
    }
    run.current?.abort()
    start(chosen.file, chosen.type)
  }, [stage, chosen, calls, start])

  const ready = missing(stage, caption, labels) === null

  /** Saves the caption and labels. The form clears for the next picture, and the status line follows this one.
      Answers whether it was saved. */
  const add = useCallback(async (): Promise<boolean> => {
    const id = draft.current
    if (!ready || adding || id === null) return false
    setAdding(true)
    saving.current = true
    setProblem(null)
    try {
      const answer = await calls.complete(id, completeInput(caption, labels))
      draft.current = null
      drop()
      setChosen(null)
      setStage({ stage: 'none' })
      setCaption(blankCaption)
      setLabels([])
      const next = afterComplete(id, answer)
      followRun.current?.abort()
      report(next)
      if (next.state === 'adding') {
        const controller = new AbortController()
        followRun.current = controller
        void follow(id, calls.status, report, { signal: controller.signal })
      }
      return true
    } catch (error) {
      setProblem(inWords(error))
      return false
    } finally {
      saving.current = false
      setAdding(false)
    }
  }, [ready, adding, calls, caption, labels, drop, report])

  /* Leaving the page ends the draft; the API finishes the request after the page has gone. Not when the
     browser keeps the page to come back to (the back-forward cache: the draft is still shown there),
     and not while a save is under way. The sweeper erases any draft left after 2 hours. */
  useEffect(() => {
    const leave = (event: PageTransitionEvent) => {
      if (event.persisted || saving.current) return
      if (draft.current !== null) void calls.close(draft.current, { keepalive: true }).catch(() => undefined)
      draft.current = null
    }
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [calls])

  /* Signing out takes the panel away: what's under way stops, and the draft is closed if it still can be.
     The sweeper erases any left after 2 hours. */
  useEffect(
    () => () => {
      followRun.current?.abort()
      drop()
    },
    [drop],
  )

  return {
    chosen,
    stage,
    caption,
    setCaption,
    labels,
    setLabels,
    following,
    adding,
    problem,
    ready,
    hint: missing(stage, caption, labels),
    choose,
    clearFile,
    retry,
    add,
  }
}
