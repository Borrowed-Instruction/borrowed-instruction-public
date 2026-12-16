/** Scroll reveal: matching elements rise and fade in, slightly behind the scroll, as they enter the scroller.
    Driven by the scroller's own scroll events, so nothing can stay stuck hidden. Elements inside a sideways row
    (marked data-reveal-row) are skipped: mark the row itself instead. Returns the cleanup. */
export function reveal(root: HTMLElement, selector: string) {
  let pending: HTMLElement[] = []
  let raf = 0
  const check = () => {
    raf = 0
    const bottom = root.getBoundingClientRect().bottom
    let n = 0
    pending = pending.filter((el) => {
      if (!el.isConnected) return false
      if (el.getBoundingClientRect().top < bottom - 24) {
        el.style.transitionDelay = Math.min(n++ * 70, 350) + 'ms'
        el.dataset.rv = '1'
        return false
      }
      return true
    })
  }
  const queue = () => {
    if (!raf) raf = requestAnimationFrame(check)
  }
  root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
    if (el.dataset.rv || (el.closest('[data-reveal-row]') && !el.hasAttribute('data-reveal-row'))) return
    el.dataset.rv = '0'
    pending.push(el)
  })
  requestAnimationFrame(() => requestAnimationFrame(check))
  root.addEventListener('scroll', queue, { passive: true })
  window.addEventListener('resize', queue)
  return () => {
    if (raf) cancelAnimationFrame(raf)
    root.removeEventListener('scroll', queue)
    window.removeEventListener('resize', queue)
    /* Unrevealed elements go back to plain: visible, and registered again if the reveal re-runs
       (React runs every effect twice in development). */
    pending.forEach((el) => {
      delete el.dataset.rv
    })
    pending = []
  }
}
