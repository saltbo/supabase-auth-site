/**
 * Cookie Storage Adapter for Supabase Auth
 *
 * This adapter enables cross-subdomain session sharing by storing
 * Supabase auth sessions in cookies instead of localStorage.
 *
 * Smart Defaults (no configuration needed):
 * - auth.example.com → cookie domain: .example.com (auto SSO)
 * - example.com → cookie domain: .example.com
 * - localhost → cookie domain: (none) - current host only
 * - saltbo.github.io → cookie domain: (none) - platform domains such as
 *   github.io / pages.dev / vercel.app are public suffixes, browsers reject
 *   a Domain attribute for them, so we fall back to host-only cookies
 *
 * The resolved domain is verified at runtime with a probe cookie: if the
 * browser refuses the Domain attribute, every write (session AND the PKCE
 * code verifier) would be silently dropped, which surfaces as
 * "PKCE code verifier not found in storage". We therefore fall back instead.
 *
 * Optional environment variables (to override defaults):
 * - VITE_COOKIE_DOMAIN: Explicit cookie domain (e.g., '.example.com')
 * - VITE_COOKIE_SAMESITE: SameSite attribute ('Lax' | 'Strict' | 'None') - default: 'Lax'
 * - VITE_COOKIE_EXPIRES: Cookie expiration in days - default: 30
 */

import Cookies from 'js-cookie'
import type { SupportedStorage, Session, User } from '@supabase/supabase-js'

/**
 * Cookie configuration from environment variables
 * These are static configuration that should be set at build/deploy time
 */
const COOKIE_DOMAIN = import.meta.env.VITE_COOKIE_DOMAIN as string | undefined
const COOKIE_SAMESITE = (import.meta.env.VITE_COOKIE_SAMESITE as 'Lax' | 'Strict' | 'None') || 'Lax'
const COOKIE_EXPIRES = Number(import.meta.env.VITE_COOKIE_EXPIRES) || 30

const isProduction = import.meta.env.PROD
const isSecure = window.location.protocol === 'https:'

/** Marker value stored under the base key when the session is split */
const SPLIT_MARKER = 'split'

/** Parts used to split a session into small cookies */
const SPLIT_PARTS = ['at', 'rt', 'user', 'meta'] as const

/**
 * Extract root domain from hostname for cross-subdomain cookies
 * Examples:
 * - auth.example.com -> .example.com
 * - example.com -> .example.com
 * - localhost -> undefined (no domain attribute)
 * - 127.0.0.1 -> undefined (no domain attribute)
 *
 * Note: this is a best-effort guess. Multi-level public suffixes
 * (github.io, pages.dev, vercel.app, ...) cannot be detected reliably here,
 * so the result is validated with a probe cookie in resolveCookieDomain().
 */
export function extractRootDomain(hostname: string): string | undefined {
  // Localhost or IP address - don't set domain attribute
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    /^\d+\.\d+\.\d+\.\d+$/.test(hostname) // IPv4 pattern
  ) {
    return undefined
  }

  const parts = hostname.split('.')

  // Single part hostname (unlikely but handle it)
  if (parts.length < 2) {
    return undefined
  }

  // Extract root domain (last two parts)
  // auth.example.com -> .example.com
  // example.com -> .example.com
  const rootDomain = '.' + parts.slice(-2).join('.')

  return rootDomain
}

function buildCookieOptions(domain: string | undefined): Cookies.CookieAttributes {
  return {
    expires: COOKIE_EXPIRES,
    path: '/',
    domain,
    sameSite: COOKIE_SAMESITE,
    secure: isProduction && isSecure,
  }
}

/**
 * Ask the browser whether it accepts cookies carrying this Domain attribute.
 * Browsers silently drop cookies whose domain is a public suffix, so the only
 * reliable check is a write-then-read round trip.
 */
function browserAcceptsDomain(domain: string): boolean {
  const probeKey = `sb-domain-probe-${Math.random().toString(36).slice(2)}`
  const options = buildCookieOptions(domain)

  try {
    Cookies.set(probeKey, '1', options)
    const accepted = Cookies.get(probeKey) === '1'
    Cookies.remove(probeKey, options)
    return accepted
  } catch {
    return false
  }
}

/** undefined = not resolved yet, null = host-only cookies */
let cachedDomain: string | null | undefined

/**
 * Resolve cookie domain with smart defaults and a runtime safety net
 * Priority:
 * 1. VITE_COOKIE_DOMAIN environment variable (explicit config)
 * 2. Auto-extracted root domain (e.g., .example.com for auth.example.com)
 * 3. undefined for localhost/IP and for domains the browser refuses
 */
export function resolveCookieDomain(): string | undefined {
  if (cachedDomain !== undefined) {
    return cachedDomain ?? undefined
  }

  const candidate = COOKIE_DOMAIN || extractRootDomain(window.location.hostname)

  if (!candidate) {
    cachedDomain = null
    return undefined
  }

  if (browserAcceptsDomain(candidate)) {
    cachedDomain = candidate
    return candidate
  }

  console.warn(
    `[cookieStorage] Browser rejected the cookie domain "${candidate}" for "${window.location.hostname}" ` +
      '(public suffixes such as github.io / pages.dev / vercel.app are not allowed). ' +
      'Falling back to host-only cookies: sessions will not be shared across subdomains.',
  )
  cachedDomain = null
  return undefined
}

/**
 * Type guard to check if an object is a valid Supabase Session
 */
function isSession(item: unknown): item is Session {
  if (typeof item !== 'object' || item === null) {
    return false
  }

  const session = item as Partial<Session>

  return (
    typeof session.access_token === 'string' &&
    typeof session.refresh_token === 'string' &&
    typeof session.user === 'object' &&
    session.user !== null
  )
}

/** Remove every storage variant for a key, for both domain and host-only scope */
function removeAllVariants(key: string): void {
  const domains = new Set<string | undefined>([resolveCookieDomain(), undefined])

  for (const domain of domains) {
    const options = buildCookieOptions(domain)
    for (const part of SPLIT_PARTS) {
      Cookies.remove(`${key}.${part}`, options)
    }
    Cookies.remove(key, options)
  }
}

/**
 * Creates a cookie-based storage adapter for Supabase Auth
 *
 * @returns StorageAdapter compatible with Supabase createClient
 *
 * @example
 * ```typescript
 * import { createClient } from '@supabase/supabase-js'
 * import { cookieStorage } from './cookieStorage'
 *
 * const supabase = createClient(url, key, {
 *   auth: {
 *     storage: cookieStorage,
 *   }
 * })
 * ```
 */
export const cookieStorage: SupportedStorage = {
  /**
   * Get item from cookie storage
   * Handles split sessions and standard cookies
   *
   * Important: a partially written split session must read as `null`.
   * Returning the "split" marker would make supabase-js treat it as an
   * invalid session and wipe storage — including the in-flight PKCE code
   * verifier of an OAuth callback.
   */
  getItem: (key: string): string | null => {
    const marker = Cookies.get(key)
    const accessToken = Cookies.get(`${key}.at`)
    const refreshToken = Cookies.get(`${key}.rt`)
    const userStr = Cookies.get(`${key}.user`)
    const metaStr = Cookies.get(`${key}.meta`)

    // 1. Split session with all parts present
    if (accessToken && refreshToken && userStr && metaStr) {
      try {
        const user = JSON.parse(userStr) as User
        const meta = JSON.parse(metaStr) as Partial<Session>

        const session: Session = {
          access_token: accessToken,
          refresh_token: refreshToken,
          user,
          token_type: meta.token_type || 'bearer',
          expires_in: meta.expires_in || 3600,
          expires_at: meta.expires_at,
          ...meta,
        }
        return JSON.stringify(session)
      } catch (e) {
        console.error('[cookieStorage] Failed to reconstruct split session', e)
        return null
      }
    }

    // 2. Incomplete / stale split state - report "no session"
    if (marker === SPLIT_MARKER || accessToken || refreshToken || userStr || metaStr) {
      console.warn('[cookieStorage] Incomplete split session found, ignoring it', key)
      return null
    }

    // 3. Standard cookie
    return marker || null
  },

  /**
   * Set item to cookie storage
   * intelligently splits Supabase session JSON to avoid size limits
   */
  setItem: (key: string, value: string): void => {
    const cookieOptions = buildCookieOptions(resolveCookieDomain())

    try {
      // Attempt to parse as Session JSON
      const session = JSON.parse(value) as unknown

      // Check if it looks like a Supabase session using type guard
      if (isSession(session)) {
        // Destructure to separate large fields
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { access_token, refresh_token, user, ...rest } = session

        // Store parts in separate cookies, marker last so a partial write
        // is never mistaken for a complete session
        Cookies.set(`${key}.at`, access_token, cookieOptions)
        Cookies.set(`${key}.rt`, refresh_token, cookieOptions)
        Cookies.set(`${key}.user`, JSON.stringify(user), cookieOptions)
        Cookies.set(`${key}.meta`, JSON.stringify(rest), cookieOptions)

        Cookies.set(key, SPLIT_MARKER, cookieOptions)
        return
      }
    } catch (e) {
      // Not JSON or not a session object, proceed to standard storage
    }

    // Standard storage (fallback for non-session values, e.g. the PKCE verifier)
    if (value.length <= 3000) {
      Cookies.set(key, value, cookieOptions)
    } else {
      console.error('[cookieStorage] Value too large for a single cookie. Saving failed.', key)
    }
  },

  /**
   * Remove item from cookie storage
   * Cleans up all storage variants
   */
  removeItem: (key: string): void => {
    removeAllVariants(key)
  },
}

/**
 * Get the current cookie domain
 * Useful for debugging
 */
export function getCookieDomain(): string | undefined {
  return resolveCookieDomain()
}
