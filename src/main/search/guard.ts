// Who may open the search page.
//
// A search asks outside services and shows what the user looks for, so only the
// user may start one: from the address bar, or on the results page itself. Any
// other page could otherwise send a visitor's browser searching for words of its
// own choosing.

export const isSearchPage = (url: string): boolean => {
  try {
    return new URL(url).protocol === 'casement:'
  } catch {
    return false
  }
}

/** Follows one tab's main frame, one navigation at a time. */
export class SearchGuard {
  /** Whether the navigation under way goes from one results page to another. */
  private internal = false

  /**
   * Any navigation begins, whether the app, the page or the user going back started it.
   * It may not redirect to a search unless allowNavigate, which comes after, says so.
   */
  navigationStarted(): void {
    this.internal = false
  }

  allowNavigate(from: string, to: string): boolean {
    this.internal = isSearchPage(from) && isSearchPage(to)
    return this.internal || !isSearchPage(to)
  }

  /** Boost and Block answer with a redirect, so the results page needs one to work. */
  allowRedirect(to: string): boolean {
    return this.internal || !isSearchPage(to)
  }
}
