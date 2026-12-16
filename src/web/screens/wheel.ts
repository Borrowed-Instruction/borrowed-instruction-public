/** A wheel step in pixels. Firefox reports steps in lines (deltaMode 1), which would barely move a row. */
export function wheelPixels(e: WheelEvent) {
  return e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * window.innerHeight : e.deltaY
}
