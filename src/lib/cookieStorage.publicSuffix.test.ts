// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.pages.dev/"}
import { describe, expect, it } from 'vitest'
import { cookieStorage, getCookieDomain } from './cookieStorage'

/**
 * Regression guard: on platform hosts such as *.pages.dev / *.github.io /
 * *.vercel.app the auto-extracted cookie domain is a public suffix, which
 * browsers reject. Without the host-only fallback no cookie persists at all
 * and login fails with "PKCE code verifier not found in storage".
 */
describe('cookieStorage on a public-suffix host', () => {
  it('falls back to host-only cookies and still persists the PKCE verifier', () => {
    const verifier = JSON.stringify('verifier-abc123')

    cookieStorage.setItem('sb-x-auth-token-code-verifier', verifier)

    expect(getCookieDomain()).toBeUndefined()
    expect(cookieStorage.getItem('sb-x-auth-token-code-verifier')).toBe(verifier)
  })
})
