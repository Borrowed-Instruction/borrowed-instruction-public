import styles from './QrCode.module.css'

/** The white border a phone needs around a QR code, in squares. */
const border = 4

/** A QR code, drawn from its rows: 1 for a black square, 0 for a white one. Each run of black is one bar. */
export function QrCode({ rows, label }: { rows: readonly string[]; label: string }) {
  const side = rows.length + border * 2
  const bars = rows.flatMap((row, y) =>
    [...row.matchAll(/1+/g)].map((run) => `M${run.index + border} ${y + border}h${run[0].length}v1h-${run[0].length}z`),
  )
  return (
    <svg className={styles.code} viewBox={`0 0 ${side} ${side}`} shapeRendering="crispEdges" role="img" aria-label={label}>
      <path d={bars.join('')} />
    </svg>
  )
}
