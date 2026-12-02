/**
 * HackhIt — Protected Route Guard Component
 *
 * Ensures protected pages (Home, Profile, Community, Explore, Hackathons, etc.)
 * never render while initial auth verification is running or when unauthenticated.
 * Redirects unauthenticated requests to /signin while preserving the intended path.
 */

import { useEffect, type ReactNode } from 'react'
import { useAuth } from '../context/authShared'

export interface ProtectedRouteProps {
  intendedPath: string
  onRedirectToSignIn: (intendedPath: string) => void
  fallback: ReactNode
  children: ReactNode
}

export function AuthLoadingScreen() {
  return (
    <div
      data-testid="auth-loading-screen"
      className="min-h-[100dvh] w-full bg-[#E9E7D8] flex flex-col items-center justify-center p-6 text-center"
    >
      <div className="h-12 w-12 rounded-2xl border-[2.5px] border-[#050505] bg-[#F5F04A] flex items-center justify-center shadow-[3px_3px_0_#050505] animate-pulse">
        <span className="display-font text-lg font-black text-[#050505]">H</span>
      </div>
      <p className="mt-3 text-xs font-extrabold uppercase tracking-widest text-[#050505]/70">
        Verifying session...
      </p>
    </div>
  )
}

export function ProtectedRoute({
  intendedPath,
  onRedirectToSignIn,
  fallback,
  children,
}: ProtectedRouteProps) {
  const { session, isLoading, isPasswordRecovery } = useAuth()

  const shouldBlock = isLoading || !session || isPasswordRecovery

  useEffect(() => {
    if (!isLoading && (!session || isPasswordRecovery)) {
      onRedirectToSignIn(intendedPath)
    }
  }, [isLoading, session, isPasswordRecovery, intendedPath, onRedirectToSignIn])

  if (isLoading) {
    return <AuthLoadingScreen />
  }

  if (shouldBlock) {
    return <>{fallback}</>
  }

  return <>{children}</>
}
