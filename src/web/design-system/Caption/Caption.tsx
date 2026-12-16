import styles from './Caption.module.css'

type CaptionProps = { title: string; date?: string; location?: string; source?: string; href?: string }

/** A link people typed, as an address the page may open: http and https only, "https://" added when there's no scheme.
    A colon followed by a digit is a port ("example.com:8080"), not a scheme. */
function safeLink(href: string) {
  const typed = href.trim()
  const url = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(typed) ? typed : 'https://' + typed
  return /^https?:\/\//i.test(url) ? url : null
}

/** Image metadata, shown on an opened image. Line one: Creator. Line two: Title ; Year ; Location. Line three: Source, the link. */
export function Caption({ title, date, location, source, href }: CaptionProps) {
  const tail = [date, location].filter(Boolean)
  const url = href ? safeLink(href) : null
  return (
    <div className={styles.caption}>
      {source && <div className={styles.ink}>{source}</div>}
      <div>
        <span className={styles.ink}>{title}</span>
        {tail.length > 0 && <span>{' ; ' + tail.join(' ; ')}</span>}
      </div>
      {href && (
        <div>
          {'Source: '}
          {url ? (
            <a href={url} target="_blank" rel="nofollow ugc noopener noreferrer" className={styles.link}>
              {href}
            </a>
          ) : (
            <span className={styles.ink}>{href}</span>
          )}
        </div>
      )}
    </div>
  )
}
