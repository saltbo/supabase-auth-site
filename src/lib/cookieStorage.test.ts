// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import Cookies from 'js-cookie'
import { cookieStorage, extractRootDomain } from './cookieStorage'

const STORAGE_KEY = 'sb-test-auth-token'
const VERIFIER_KEY = `${STORAGE_KEY}-code-verifier`

const session = {
  access_token: 'access-token-value',
  refresh_token: 'refresh-token-value',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: 1900000000,
  user: { id: 'user-1', email: 'tester@example.com' } as Record<string, unknown>,
}

describe('extractRootDomain', () => {
  it('extracts the root domain for subdomains and apex domains', () => {
    expect(extractRootDomain('auth.example.com')).toBe('.example.com')
    expect(extractRootDomain('example.com')).toBe('.example.com')
  })

  it('returns undefined for localhost and IP addresses', () => {
    expect(extractRootDomain('localhost')).toBeUndefined()
    expect(extractRootDomain('127.0.0.1')).toBeUndefined()
  })
})

describe('cookieStorage', () => {
  beforeEach(() => {
    for (const part of ['at', 'rt', 'user', 'meta']) {
      Cookies.remove(`${STORAGE_KEY}.${part}`)
      Cookies.remove(`${VERIFIER_KEY}.${part}`)
    }
    Cookies.remove(STORAGE_KEY)
    Cookies.remove(VERIFIER_KEY)
  })

  it('persists the PKCE code verifier', () => {
    const verifier = JSON.stringify('verifier-abc123/implicit')

    cookieStorage.setItem(VERIFIER_KEY, verifier)

    expect(cookieStorage.getItem(VERIFIER_KEY)).toBe(verifier)
    expect(cookieStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('round-trips a session through split cookies', () => {
    cookieStorage.setItem(STORAGE_KEY, JSON.stringify(session))

    const restored = cookieStorage.getItem(STORAGE_KEY)
    expect(restored).not.toBeNull()
    expect(JSON.parse(restored as string)).toMatchObject(session)
  })

  it('does not leak the split marker when parts are incomplete', () => {
    // Regression: returning the "split" marker makes supabase-js treat the
    // stored value as an invalid session and wipe storage, including the
    // in-flight PKCE code verifier of an OAuth callback.
    cookieStorage.setItem(VERIFIER_KEY, JSON.stringify('verifier-abc123'))
    Cookies.set(`${STORAGE_KEY}.at`, session.access_token)
    Cookies.set(STORAGE_KEY, 'split')

    expect(cookieStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(cookieStorage.getItem(VERIFIER_KEY)).toBe(JSON.stringify('verifier-abc123'))
  })

  it('removes the session and the verifier together', () => {
    cookieStorage.setItem(STORAGE_KEY, JSON.stringify(session))
    cookieStorage.setItem(VERIFIER_KEY, JSON.stringify('verifier-abc123'))

    cookieStorage.removeItem(STORAGE_KEY)
    cookieStorage.removeItem(VERIFIER_KEY)

    expect(cookieStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(cookieStorage.getItem(VERIFIER_KEY)).toBeNull()
  })
})
