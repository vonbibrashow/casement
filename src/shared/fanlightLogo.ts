// The Fanlight logo: a half-round window. Drawn once here, because the search page
// (no build step, no images allowed) and the app's own screens both show it.

const PANES =
  'M49.5 34L68 34A34 34 0 0 0 59.41 11.41L46.28 24.55A15.5 15.5 0 0 1 49.5 34ZM43.45 21.72L56.59 8.59A34 34 0 0 0 36 0.06L36 18.63A15.5 15.5 0 0 1 43.45 21.72ZM32 18.63L32 0.06A34 34 0 0 0 11.41 8.59L24.55 21.72A15.5 15.5 0 0 1 32 18.63ZM21.72 24.55L8.59 11.41A34 34 0 0 0 0 34L18.5 34A15.5 15.5 0 0 1 21.72 24.55Z'

/** Decorative: whatever stands beside it says the name. */
export function fanlightLogo(width: number): string {
  const height = Math.round((width * 44) / 68)
  return (
    `<svg width="${width}" height="${height}" viewBox="0 0 68 44" aria-hidden="true">` +
    `<path fill="#6d8cff" d="${PANES}"/>` +
    '<path fill="#ffc86b" d="M22.5 34A11.5 11.5 0 0 1 45.5 34Z"/>' +
    '<rect fill="#e2e8f0" y="38" width="68" height="6" rx="3"/></svg>'
  )
}
