import { fanlightLogo } from '@shared/fanlightLogo'

export function FanlightLogo({ width }: { width: number }): JSX.Element {
  // Our own fixed drawing, shared with the search page as text: nothing from outside is in it.
  return <span className="shrink-0" dangerouslySetInnerHTML={{ __html: fanlightLogo(width) }} />
}
