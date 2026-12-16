import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import styles from './Wordmark.module.css'

type WordmarkProps = {
  value?: string
  onChange?: (value: string) => void
  onHome?: () => void
  prefix?: string
  placeholder?: string
}

/** "Borrowed Instruction:" followed by the live label field: the brand IS the search bar.
    The query flows on after the stem like a sentence: a long one wraps word by word, not as a block. */
export function Wordmark({ value = '', onChange, onHome, prefix = 'Borrowed Instruction', placeholder = 'Type to search...' }: WordmarkProps) {
  const hostRef = useRef<HTMLHeadingElement>(null)
  const markRef = useRef<HTMLSpanElement>(null)
  const [indent, setIndent] = useState(0)

  useLayoutEffect(() => {
    const host = hostRef.current
    const mark = markRef.current
    if (!host || !mark) return
    const measure = () => setIndent(mark.offsetLeft)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(host)
    document.fonts?.ready.then(measure)
    return () => ro.disconnect()
  }, [prefix])

  return (
    <h1 ref={hostRef} className={styles.wordmark} style={{ '--indent': indent + 'px' } as CSSProperties}>
      <span
        role={onHome ? 'link' : undefined}
        tabIndex={onHome ? 0 : undefined}
        onClick={onHome}
        onKeyDown={(e) => {
          if (onHome && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            onHome()
          }
        }}
        className={onHome ? styles.homeLink : styles.stem}
      >
        {prefix + ':'}
      </span>
      {' '}
      <span ref={markRef} />
      <span aria-hidden="true" className={styles.sizer}>{(value || placeholder) + ' '}</span>
      <textarea
        rows={1}
        spellCheck={false}
        autoComplete="off"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange?.(e.target.value.replace(/\n/g, ' '))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault()
        }}
        className={styles.field}
      />
    </h1>
  )
}
