/**
 * HackhIt — Login Screen Wrapper
 *
 * Renders the reference two-column HackhIt authentication experience in Sign In
 * (or Password Recovery) mode while keeping compatible component props.
 */

import type { Session } from '@supabase/supabase-js'
import { AuthExperience } from './AuthExperience'

interface LoginScreenProps {
  onBackToHome: () => void
  onNavigateToSignup?: () => void
  onNavigateToCommunity?: () => void
  onLoginSuccess?: (redirectTarget?: string) => void
  onAuthSuccess?: (session: Session, redirectTarget?: string) => void
  redirectTarget?: string
  currentSession?: Session | null
  onSessionChange?: (session: Session | null) => void
  initialEmail?: string
  isPasswordRecovery?: boolean
  onModeHashSync?: (mode: 'login' | 'signup') => void
}

export function LoginScreen({
  onBackToHome,
  onNavigateToSignup,
  onLoginSuccess,
  onAuthSuccess,
  redirectTarget,
  currentSession,
  onSessionChange,
  initialEmail = '',
  isPasswordRecovery = false,
  onModeHashSync,
}: LoginScreenProps) {
  return (
    <AuthExperience
      initialMode={isPasswordRecovery ? 'update-password' : 'login'}
      redirectTarget={redirectTarget}
      initialEmail={initialEmail}
      currentSession={currentSession}
      onSessionChange={onSessionChange}
      onModeHashSync={(mode) => {
        if (onModeHashSync) {
          onModeHashSync(mode)
        } else if (mode === 'signup') {
          onNavigateToSignup?.()
        }
      }}
      onAuthSuccess={(session, target) => {
        if (onAuthSuccess) {
          onAuthSuccess(session, target)
        } else if (onLoginSuccess) {
          onLoginSuccess(target)
        } else {
          onBackToHome()
        }
      }}
    />
  )
}
