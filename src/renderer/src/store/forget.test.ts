import { describe, expect, it, vi } from 'vitest'
import type { PanelState, TabState } from '@shared/types'
import { forgetTabs } from './forget'

const tab = (id: string, url: string, status: TabState['status'] = 'live'): TabState => ({
  id,
  url,
  title: id,
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
  status
})
const panel = (tabs: TabState[], activeTabId = tabs[0].id): Record<string, PanelState> => ({
  p: { id: 'p', tabs, activeTabId }
})
const fresh = (): TabState => tab('fresh', 'about:blank')

describe('forgetTabs', () => {
  it('removes a www tab on a forgotten host and leaves the others', () => {
    const kept = tab('b', 'https://other.test/', 'paused')
    const out = forgetTabs(panel([tab('a', 'https://www.forget.test/x'), kept], 'b'), ['forget.test'], fresh)
    expect(out.p.tabs).toEqual([kept])
    expect(out.p.activeTabId).toBe('b')
  })

  // A subdomain may be on the keep-list, so only the hosts named are closed.
  it('does not close tabs on subdomains of a forgotten host', () => {
    const before = panel([tab('a', 'https://keep.forget.test/')])
    expect(forgetTabs(before, ['forget.test'], fresh).p).toBe(before.p)
  })

  it('activates and wakes a remaining tab when the active one goes', () => {
    const tabs = [tab('a', 'https://forget.test/'), tab('b', 'https://other.test/', 'sleeping')]
    const out = forgetTabs(panel(tabs), ['forget.test'], fresh)
    expect(out.p.activeTabId).toBe('b')
    expect(out.p.tabs).toEqual([{ ...tabs[1], status: 'live' }])
  })

  it('gives an emptied panel exactly one fresh tab', () => {
    const freshTab = vi.fn(fresh)
    const tabs = [tab('a', 'https://forget.test/'), tab('b', 'http://www.forget.test/y')]
    const out = forgetTabs(panel(tabs), ['forget.test'], freshTab)
    expect(out.p.tabs).toEqual([fresh()])
    expect(out.p.activeTabId).toBe('fresh')
    expect(freshTab).toHaveBeenCalledTimes(1)
  })
})
