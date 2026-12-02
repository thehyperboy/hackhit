/**
 * HackhIt — Create Account Screen Wrapper
 *
 * Renders the reference two-column HackhIt authentication experience in Sign Up
 * mode while preserving compatible component props.
 */

import type { Session } from '@supabase/supabase-js'
import { AuthExperience } from './AuthExperience'

interface CreateAccountScreenProps {
  onBackToHome: () => void
  onNavigateToLogin: (prefilledEmail?: string) => void
  onSessionChange?: (session: Session | null) => void
  onAuthSuccess?: (session: Session, redirectTarget?: string) => void
  currentSession?: Session | null
  onModeHashSync?: (mode: 'login' | 'signup') => void
}

export function CreateAccountScreen({
  onBackToHome,
  onNavigateToLogin,
  onSessionChange,
  onAuthSuccess,
  currentSession,
  onModeHashSync,
}: CreateAccountScreenProps) {
  return (
    <AuthExperience
      initialMode="signup"
      currentSession={currentSession}
      onSessionChange={onSessionChange}
      onModeHashSync={(mode) => {
        if (onModeHashSync) {
          onModeHashSync(mode)
        } else if (mode === 'login') {
          onNavigateToLogin()
        }
      }}
      onAuthSuccess={(session, target) => {
        if (onAuthSuccess) {
          onAuthSuccess(session, target)
        } else {
          onBackToHome()
        }
      }}
    />
  )
}
