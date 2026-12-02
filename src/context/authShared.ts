import { createContext, useContext } from 'react'
import type { AuthError, Session, User } from '@supabase/supabase-js'

export const POST_LOGIN_REDIRECT_STORAGE_KEY = 'hackhit_post_login_redirect'

export function isRecoveryUrl(): boolean {
  if (typeof window === 'undefined') return false
  const path = window.location.pathname.toLowerCase()
  const hash = window.location.hash.toLowerCase()
  return (
    path === '/reset-password' ||
    hash.includes('reset-password') ||
    hash.includes('type=recovery')
  )
}

export function isInvalidSessionAuthError(err: AuthError | null | undefined): boolean {
  if (!err) return false
  if (err.status === 401 || err.status === 403) return true
  const code = (err.code || '').toLowerCase()
  const msg = (err.message || '').toLowerCase()
  return (
    code === 'user_not_found' ||
    code === 'session_not_found' ||
    code === 'session_expired' ||
    code === 'bad_jwt' ||
    msg.includes('user from sub claim in jwt does not exist') ||
    msg.includes('invalid jwt') ||
    msg.includes('session not found')
  )
}

export interface AuthContextValue {
  session: Session | null
  user: User | null
  isLoading: boolean
  isPasswordRecovery: boolean
  setSession: (session: Session | null) => void
  setIsPasswordRecovery: (value: boolean) => void
  clearPasswordRecovery: () => void
  signOut: () => Promise<void>
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined)

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider.')
  }
  return ctx
}
