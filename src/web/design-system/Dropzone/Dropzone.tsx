import { useRef, useState, type DragEvent } from 'react'
import styles from './Dropzone.module.css'

type DropzoneProps = {
  /** The chosen picture, shown small (a blob: address); null before one is chosen. */
  preview: string | null
  filename: string | null
  /** The file types the chooser offers, as the input's accept list. */
  accept: string
  /** What the zone takes, after "or click to choose a file": "JPEG, PNG or WebP, under 25 MB". */
  hint: string
  /** A line under the zone saying what's wrong with the file, in black. */
  problem?: string | null
  /** Called with the file dropped or chosen: the first, if several. The screen decides whether to take it. */
  onFile: (file: File) => void
  /** While the form is being saved: no other file can be chosen. */
  locked?: boolean
}

/** Takes one file by a drop or a click: a dashed zone that turns solid while a file is held over it, showing the
    chosen picture once there is one. */
export function Dropzone({ preview, filename, accept, hint, problem, onFile, locked = false }: DropzoneProps) {
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const choose = () => {
    if (!locked) input.current?.click()
  }
  const take = (file: File | undefined) => {
    if (file && !locked) onFile(file)
  }
  const hold = (event: DragEvent) => {
    event.preventDefault()
    setOver(true)
  }

  return (
    <div className={styles.holder}>
      <div
        role="button"
        tabIndex={0}
        aria-label={preview ? `Replace ${filename ?? 'the picture'}` : 'Choose a picture'}
        aria-disabled={locked}
        className={`${styles.zone} ${over && !locked ? styles.over : ''}`}
        onClick={choose}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            choose()
          }
        }}
        onDragEnter={hold}
        onDragOver={hold}
        onDragLeave={(event) => {
          event.preventDefault()
          setOver(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setOver(false)
          take(event.dataTransfer.files[0])
        }}
      >
        {preview ? (
          <>
            <img className={styles.preview} src={preview} alt="" />
            <small className={styles.small}>{`${filename ?? ''} — click to replace`}</small>
          </>
        ) : (
          <>
            <p className={styles.lead}>{over ? 'Let go' : 'Drop an image here'}</p>
            <small className={styles.small}>{`or click to choose a file — ${hint}`}</small>
          </>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        className={styles.input}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          take(file)
        }}
      />
      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}
