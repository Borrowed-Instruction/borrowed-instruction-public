import { useEffect, useRef, useState, type CSSProperties } from 'react'
import styles from './ImageWord.module.css'

export type WordImage = { id: number; src: string; ratio: number }

const preloaded = new Set<string>()

function pick(images: WordImage[], not: WordImage | null) {
  if (!images.length) return null
  if (images.length === 1) return images[0]
  let next: WordImage
  do next = images[Math.floor(Math.random() * images.length)]
  while (not && next.id === not.id)
  return next
}

/** "image" set as a picture in square brackets. Each time the cursor arrives it flips: picture → word, word → a different picture.
    Word and picture share one slot and cross-fade, so nothing reflows mid-hover. */
export function ImageWord({ word, images }: { word: string; images: WordImage[] }) {
  const [img, setImg] = useState(() => pick(images, null))
  const [asWord, setAsWord] = useState(false)
  const lock = useRef(0)

  useEffect(() => {
    images.forEach((i) => {
      if (preloaded.has(i.src)) return
      preloaded.add(i.src)
      new Image().src = i.src
    })
  }, [images])

  const showWord = asWord || !img
  const flip = () => {
    const now = Date.now()
    if (now < lock.current) return
    lock.current = now + 380
    /* The next picture is chosen while the word shows, so it's decoded before it fades in. */
    if (!asWord) setTimeout(() => setImg((cur) => pick(images, cur)), 240)
    setAsWord((w) => !w)
  }

  return (
    <span onMouseEnter={flip} className={styles.brackets}>
      {'[ '}
      <span className={`${styles.slot} ${showWord ? styles.showWord : styles.showImage}`}>
        <span className={styles.word}>{word}</span>
        {img && (
          <img
            src={img.src}
            alt={word}
            draggable={false}
            decoding="async"
            className={styles.image}
            style={{ '--image-w': Math.min(4.8, 2.9 / (img.ratio || 1)).toFixed(2) + 'em' } as CSSProperties}
          />
        )}
      </span>
      {' ]'}
    </span>
  )
}
