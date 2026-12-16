import type { FieldResult } from '../../library'

const Q = (t: string) => '“' + t + '”'

/** What My field says when it shows no pictures. */
export function myFieldMessage(result: FieldResult, searching: boolean): string {
  switch (result.kind) {
    case 'images': {
      if (!searching || result.labels.length === 0) return 'Nothing saved yet. Open a picture and press Save to keep it here.'
      const labels = result.labels.map(Q)
      return labels.length === 1
        ? `Nothing in your field carries ${labels[0]}.`
        : `Nothing in your field carries ${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]} at once.`
    }
    case 'nothing':
      return `Nothing in your field carries ${Q(result.term)}.`
    case 'choose':
      return Q(result.term) + ' could be more than one label. Choose one:'
    case 'waiting':
    case 'apart':
      return ''
  }
}
