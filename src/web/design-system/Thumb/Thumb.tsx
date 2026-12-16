import styles from './Thumb.module.css'

/** A square thumbnail, cropped to fill. It loads once it nears the screen. */
export function Thumb({ src, alt, onClick }: { src: string; alt: string; onClick?: () => void }) {
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onClick={onClick}
      className={`${styles.thumb} ${onClick ? styles.open : ''}`}
    />
  )
}
