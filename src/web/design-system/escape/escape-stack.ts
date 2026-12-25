// Which thing one Escape closes, apart from React and the page so it can be tested. Everything that
// closes on Escape is in this one stack (useEscape), and each press closes only the topmost.

/** A drawer is above any menu, and a menu above any screen, whichever of them opened first. */
export type EscapeLayer = 'screen' | 'menu' | 'drawer'

const rank: Record<EscapeLayer, number> = { screen: 0, menu: 1, drawer: 2 }

/** What it needs of a key press. */
export type EscapePress = {
  readonly key: string
  /** Something used it already. */
  readonly defaultPrevented: boolean
  preventDefault(): void
}

type Open = { readonly layer: EscapeLayer; readonly close: () => void }

export class EscapeStack {
  private readonly open: Open[] = []
  private stop: (() => void) | null = null
  private readonly listen: (heard: (press: EscapePress) => void) => () => void

  /** `listen` starts hearing key presses and answers how to stop: only while something is open. */
  constructor(listen: (heard: (press: EscapePress) => void) => () => void) {
    this.listen = listen
  }

  /** Something that closes on Escape has opened. Answers how to take it out again. */
  add(layer: EscapeLayer, close: () => void): () => void {
    const entry = { layer, close }
    this.open.push(entry)
    this.stop ??= this.listen(this.press)
    return () => {
      const at = this.open.indexOf(entry)
      if (at >= 0) this.open.splice(at, 1)
      if (this.open.length > 0) return
      this.stop?.()
      this.stop = null
    }
  }

  /** Closes the topmost for an Escape nothing has used, and marks it used. Within a layer, the last opened is on top. */
  private readonly press = (press: EscapePress): void => {
    if (press.key !== 'Escape' || press.defaultPrevented) return
    let top: Open | undefined
    for (const entry of this.open) if (top === undefined || rank[entry.layer] >= rank[top.layer]) top = entry
    if (top === undefined) return
    press.preventDefault()
    top.close()
  }
}
