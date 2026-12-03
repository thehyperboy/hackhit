/**
 * HackhIt — Tab-Isolated Authentication Provider
 *
 * Single source of truth for per-tab Supabase Auth state:
 * - Reads only this tab's sessionStorage-backed Supabase client.
 * - Verifies any restored session via getSession() + getUser() before ending initial loading.
 * - Never renders protected routes while isLoading is true.
 * - Subscribes cleanly to onAuthStateChange (SIGN_IN, SIGN_OUT, PASSWORD_RECOVERY, TOKEN_REFRESHED).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import {
  AuthContext,
  POST_LOGIN_REDIRECT_STORAGE_KEY,
  isInvalidSessionAuthError,
  isRecoveryUrl,
  type AuthContextValue,
} from './authShared'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(supabase))
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(() => isRecoveryUrl())

  const initializedRef = useRef<boolean>(false)

  useEffect(() => {
    if (!supabase) {
      initializedRef.current = true
      return
    }

    let isMounted = true
    const client = supabase

    const searchParams = new URLSearchParams(window.location.search)
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const oauthError =
      searchParams.get('error_description') ||
      hashParams.get('error_description') ||
      searchParams.get('error') ||
      hashParams.get('error')

    if (oauthError) {
      console.warn('Authentication callback error:', oauthError)
      window.history.replaceState({}, document.title, '/signin')
    }

    const initializeAuth = async () => {
      const safetyTimer = window.setTimeout(() => {
        if (isMounted && !initializedRef.current) {
          initializedRef.current = true
          setIsLoading(false)
        }
      }, 8000)

      try {
        const { data, error } = await client.auth.getSession()
        if (!isMounted) return

        let verifiedSession: Session | null = error ? null : data.session ?? null

        if (verifiedSession) {
          try {
            const { data: userData, error: userError } = await client.auth.getUser()
            if (!isMounted) return

            if (isInvalidSessionAuthError(userError)) {
              await client.auth.signOut({ scope: 'local' })
              verifiedSession = null
            } else if (userData?.user) {
              verifiedSession = {
                ...verifiedSession,
                user: userData.user,
              }
            }
          } catch {
            // Keep locally valid session if network is temporarily unreachable
          }
        }

        if (!isMounted) return
        setSession(verifiedSession)
      } finally {
        window.clearTimeout(safetyTimer)
        if (isMounted) {
          initializedRef.current = true
          setIsLoading(false)
        }
      }
    }

    void initializeAuth()

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event, newSession) => {
      if (!isMounted) return

      if (event === 'INITIAL_SESSION' && !initializedRef.current) {
        return
      }

      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true)
        setSession(newSession)
        initializedRef.current = true
        setIsLoading(false)
        return
      }

      if (event === 'SIGNED_OUT') {
        setIsPasswordRecovery(false)
        setSession(null)
        initializedRef.current = true
        setIsLoading(false)
        return
      }

      if (
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED' ||
        event === 'INITIAL_SESSION'
      ) {
        setSession(newSession)
        initializedRef.current = true
        setIsLoading(false)
      }
    })

    return () => {
      isMounted = false
      subscription.unsubscribe()
    }
  }, [])

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(false)
  }, [])

  const signOut = useCallback(async () => {
    try {
      window.sessionStorage.removeItem(POST_LOGIN_REDIRECT_STORAGE_KEY)
    } catch {
      // Ignore storage access errors
    }
    if (supabase) {
      await supabase.auth.signOut()
    }
    setIsPasswordRecovery(false)
    setSession(null)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      isLoading,
      isPasswordRecovery,
      setSession,
      setIsPasswordRecovery,
      clearPasswordRecovery,
      signOut,
    }),
    [session, isLoading, isPasswordRecovery, clearPasswordRecovery, signOut]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
