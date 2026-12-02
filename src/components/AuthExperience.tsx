/**
 * HackhIt — Reference-Faithful Two-Column Authentication Experience
 *
 * Implements Sign In, Sign Up, Forgot Password, and Password Recovery inside a
 * clean two-column layout (45% form panel / 55% promotional illustration panel)
 * strictly following HackhIt colors (#E9E7D8 Ivory, #050505 Black, #F5F04A Lemon
 * Yellow, #FFFFFF White) and connected to Supabase Auth.
 */

import React, { useEffect, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
} from 'lucide-react'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { GoogleIcon } from './GoogleIcon'
import authHeroIllustration from '../assets/auth-hero-illustration.jpg'

export type AuthViewMode = 'login' | 'signup' | 'forgot' | 'update-password'

export interface AuthExperienceProps {
  initialMode?: AuthViewMode
  redirectTarget?: string
  initialEmail?: string
  currentSession?: Session | null
  onSessionChange?: (session: Session | null) => void
  onAuthSuccess?: (session: Session, redirectTarget?: string) => void
  onModeHashSync?: (mode: 'login' | 'signup') => void
}

const PROMO_SLIDES = [
  {
    title: 'Build. Innovate. Connect.',
    body: 'Your next big idea starts with the right community. Discover hackathons and connect with creators on HackhIt.',
  },
  {
    title: 'Compete. Learn. Ship.',
    body: 'Climb the live Coding Arena leaderboard, join campus teams, and launch projects with peers worldwide.',
  },
  {
    title: 'Real-Time Campus Hub.',
    body: 'Message teammates directly, collaborate in group rooms, and stay updated with live event notifications.',
  },
] as const

const PILL_INPUT_CLASS =
  'w-full rounded-full border-[1.5px] border-[#050505]/70 bg-[#FFFFFF] px-5 py-3 text-sm font-medium text-[#050505] placeholder:text-[#050505]/45 focus:border-[#050505] focus:ring-2 focus:ring-[#F5F04A] focus:outline-none transition-all'

export function AuthExperience({
  initialMode = 'login',
  redirectTarget,
  initialEmail = '',
  currentSession,
  onSessionChange,
  onAuthSuccess,
  onModeHashSync,
}: AuthExperienceProps) {
  const [mode, setMode] = useState<AuthViewMode>(initialMode)
  const [activeSlide, setActiveSlide] = useState<number>(0)

  // Shared credentials
  const [fullName, setFullName] = useState<string>('')
  const [email, setEmail] = useState<string>(initialEmail)
  const [password, setPassword] = useState<string>('')
  const [confirmPassword, setConfirmPassword] = useState<string>('')

  const [showPassword, setShowPassword] = useState<boolean>(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState<boolean>(false)

  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [isGoogleLoading, setIsGoogleLoading] = useState<boolean>(false)
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(0)

  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [infoMessage, setInfoMessage] = useState<string | null>(null)

  // Field-level messages
  const [fullNameError, setFullNameError] = useState<string | null>(null)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [confirmPasswordError, setConfirmPasswordError] = useState<string | null>(null)

  const isSubmittingRef = useRef<boolean>(false)

  // Sync mode when parent route switches between #login, #signup, or PASSWORD_RECOVERY
  useEffect(() => {
    const syncId = window.setTimeout(() => {
      setMode(initialMode)
      setErrorMessage(null)
      setInfoMessage(null)
      setFullNameError(null)
      setEmailError(null)
      setPasswordError(null)
      setConfirmPasswordError(null)
    }, 0)
    return () => window.clearTimeout(syncId)
  }, [initialMode])

  useEffect(() => {
    if (cooldownSeconds <= 0) return
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 0 ? prev - 1 : 0))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownSeconds])

  const resetMessages = () => {
    setErrorMessage(null)
    setInfoMessage(null)
    setFullNameError(null)
    setEmailError(null)
    setPasswordError(null)
    setConfirmPasswordError(null)
  }

  const switchMode = (nextMode: AuthViewMode) => {
    resetMessages()
    setPassword('')
    setConfirmPassword('')
    setShowPassword(false)
    setShowConfirmPassword(false)
    setMode(nextMode)
    if (nextMode === 'login' || nextMode === 'signup') {
      onModeHashSync?.(nextMode)
    }
  }

  const validateEmailFormat = (value: string): string | null => {
    const trimmed = value.trim()
    if (!trimmed) return 'Please enter your email address.'
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    if (!emailRegex.test(trimmed)) return 'Please enter a valid email address.'
    return null
  }

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isLoading || isGoogleLoading || isSubmittingRef.current || cooldownSeconds > 0) {
      return
    }

    resetMessages()
    let valid = true

    const mailErr = validateEmailFormat(email)
    if (mailErr) {
      setEmailError(mailErr)
      valid = false
    }

    if (!password) {
      setPasswordError('Please enter your password.')
      valid = false
    } else if (password.length < 6) {
      setPasswordError('Password must be at least 6 characters.')
      valid = false
    }

    if (!valid) return

    if (!isSupabaseConfigured() || !supabase) {
      setErrorMessage(
        'Supabase authentication is not configured. Check your environment settings.'
      )
      return
    }

    isSubmittingRef.current = true
    setIsLoading(true)

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      })

      if (error) {
        const msg = error.message.toLowerCase()
        if (msg.includes('fetch failed') || msg.includes('failed to fetch')) {
          setErrorMessage(
            'Unable to reach the authentication server. Please check your connection or project status.'
          )
        } else if (msg.includes('invalid login credentials') || error.status === 400) {
          setErrorMessage(
            'Invalid email or password. Please verify your credentials and try again.'
          )
        } else if (msg.includes('email not confirmed')) {
          setErrorMessage(
            'Email confirmation is enabled on this project and this account is unconfirmed.'
          )
        } else if (error.status === 429 || msg.includes('too many requests')) {
          setErrorMessage('Too many attempts. Please wait a minute and try again.')
          setCooldownSeconds(60)
        } else {
          setErrorMessage(error.message || 'Unable to sign in. Please try again.')
        }
        return
      }

      if (data.session) {
        setPassword('')
        onSessionChange?.(data.session)
        onAuthSuccess?.(data.session, redirectTarget)
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorMessage(`Network error: ${msg}`)
    } finally {
      setIsLoading(false)
      isSubmittingRef.current = false
    }
  }

  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isLoading || isGoogleLoading || isSubmittingRef.current || cooldownSeconds > 0) {
      return
    }

    resetMessages()
    let valid = true

    const cleanName = fullName.trim()
    if (!cleanName) {
      setFullNameError('Please enter your full name.')
      valid = false
    } else if (cleanName.length < 2) {
      setFullNameError('Full name must be at least 2 characters.')
      valid = false
    }

    const mailErr = validateEmailFormat(email)
    if (mailErr) {
      setEmailError(mailErr)
      valid = false
    }

    if (!password) {
      setPasswordError('Please enter a password.')
      valid = false
    } else if (password.length < 6) {
      setPasswordError('Password must be at least 6 characters.')
      valid = false
    }

    if (!confirmPassword) {
      setConfirmPasswordError('Please confirm your password.')
      valid = false
    } else if (password !== confirmPassword) {
      setConfirmPasswordError('Passwords do not match.')
      valid = false
    }

    if (!valid) return

    if (!isSupabaseConfigured() || !supabase) {
      setErrorMessage('Authentication service is unavailable right now.')
      return
    }

    isSubmittingRef.current = true
    setIsLoading(true)

    try {
      const trimmedEmail = email.trim()
      const { data, error } = await supabase.auth.signUp({
        email: trimmedEmail,
        password,
        options: {
          data: {
            full_name: cleanName,
            role: 'student',
          },
        },
      })

      if (error) {
        const msg = error.message.toLowerCase()
        const code = error.code || ''
        if (
          code === 'over_email_send_rate_limit' ||
          msg.includes('rate limit') ||
          error.status === 429
        ) {
          setErrorMessage(
            'Too many registration requests right now. Please wait a minute before trying again.'
          )
          setCooldownSeconds(60)
        } else if (
          msg.includes('user already registered') ||
          msg.includes('already registered')
        ) {
          setErrorMessage(
            'An account with this email already exists. Please login instead.'
          )
        } else {
          setErrorMessage(error.message || 'Unable to create account.')
        }
        return
      }

      // Supabase enumeration check: empty identities array means email is already registered
      if (data.user && data.user.identities && data.user.identities.length === 0) {
        setErrorMessage(
          'An account with this email already exists. Please login instead.'
        )
        return
      }

      setPassword('')
      setConfirmPassword('')

      if (data.session) {
        onSessionChange?.(data.session)
        onAuthSuccess?.(data.session, redirectTarget)
      } else {
        setInfoMessage(
          'Account created, but email confirmation ("Confirm email") is still enabled in Supabase Auth settings. Turn off "Confirm email" in Supabase Dashboard → Authentication → Providers → Email for instant login, or verify via your inbox.'
        )
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorMessage(`Connection error: ${msg}`)
    } finally {
      setIsLoading(false)
      isSubmittingRef.current = false
    }
  }

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isLoading || isSubmittingRef.current || cooldownSeconds > 0) return

    resetMessages()
    const mailErr = validateEmailFormat(email)
    if (mailErr) {
      setEmailError(mailErr)
      return
    }

    if (!isSupabaseConfigured() || !supabase) {
      setErrorMessage('Authentication service is unavailable right now.')
      return
    }

    isSubmittingRef.current = true
    setIsLoading(true)

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/reset-password`,
      })

      if (error) {
        if (error.status === 429 || error.message.toLowerCase().includes('rate limit')) {
          setErrorMessage('Please wait a minute before requesting another reset link.')
          setCooldownSeconds(60)
        } else {
          setErrorMessage(error.message || 'Could not send reset email.')
        }
        return
      }

      setInfoMessage(
        `Password reset instructions sent to ${email.trim()}. Open the link in your email to set a new password.`
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorMessage(`Unable to send reset link: ${msg}`)
    } finally {
      setIsLoading(false)
      isSubmittingRef.current = false
    }
  }

  const handleUpdatePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isLoading || isSubmittingRef.current) return

    resetMessages()
    let valid = true

    if (!password || password.length < 6) {
      setPasswordError('New password must be at least 6 characters.')
      valid = false
    }
    if (password !== confirmPassword) {
      setConfirmPasswordError('Passwords do not match.')
      valid = false
    }
    if (!valid) return

    if (!supabase) {
      setErrorMessage('Authentication service is unavailable.')
      return
    }

    isSubmittingRef.current = true
    setIsLoading(true)

    try {
      const { data, error } = await supabase.auth.updateUser({ password })
      if (error) {
        setErrorMessage(error.message || 'Could not update password.')
        return
      }

      setPassword('')
      setConfirmPassword('')
      const { data: sessData } = await supabase.auth.getSession()
      const activeSess = sessData?.session || currentSession || null
      if (activeSess) {
        onSessionChange?.(activeSess)
        onAuthSuccess?.(activeSess)
      } else if (data.user) {
        setInfoMessage('Password updated cleanly! Please log in with your new password.')
        switchMode('login')
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setIsLoading(false)
      isSubmittingRef.current = false
    }
  }

  const handleGoogleSignIn = async () => {
    if (isLoading || isGoogleLoading || isSubmittingRef.current) return

    resetMessages()

    if (!isSupabaseConfigured() || !supabase) {
      setErrorMessage('Google sign-in is unavailable until backend credentials are set.')
      return
    }

    setIsGoogleLoading(true)

    try {
      if (redirectTarget) {
        try {
          window.sessionStorage.setItem('hackhit_post_login_redirect', redirectTarget)
        } catch {
          // Ignore storage errors
        }
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/`,
          queryParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
      })

      if (error) {
        const msg = error.message.toLowerCase()
        if (msg.includes('provider is not enabled') || msg.includes('disabled')) {
          setErrorMessage('Google sign-in is not enabled on this project.')
        } else {
          setErrorMessage(error.message || 'Unable to start Google sign-in.')
        }
        setIsGoogleLoading(false)
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorMessage(`Google OAuth error: ${msg}`)
      setIsGoogleLoading(false)
    }
  }

  const slide = PROMO_SLIDES[activeSlide] || PROMO_SLIDES[0]

  return (
    <div className="min-h-[100dvh] w-full overflow-x-hidden bg-[#E9E7D8] text-[#050505] flex items-center justify-center p-3 sm:p-6 lg:p-10">
      <div className="w-full max-w-[1140px] rounded-[28px] sm:rounded-[34px] border-[2px] border-[#050505] bg-[#FFFFFF] shadow-[8px_8px_0_#050505] overflow-hidden flex flex-col lg:flex-row items-stretch">
        {/* LEFT PANEL (~45% width on desktop): Form First on Mobile */}
        <section
          aria-label="Authentication form"
          className="order-1 w-full lg:w-[45%] bg-[#FFFFFF] px-6 sm:px-10 lg:px-12 py-9 sm:py-12 lg:py-14 flex flex-col justify-center"
        >
          <div className="w-full max-w-[360px] mx-auto">
            {/* Heading + Supporting Subtitle */}
            <div className="text-center mb-7">
              <h1 className="display-font text-3xl sm:text-[34px] font-black tracking-tight text-[#050505] leading-tight">
                {mode === 'login'
                  ? 'Welcome back!'
                  : mode === 'signup'
                    ? 'Create your account'
                    : mode === 'forgot'
                      ? 'Forgot password?'
                      : 'Set new password'}
              </h1>
              <p className="mt-2.5 text-xs sm:text-[13px] font-medium text-[#050505]/70 leading-relaxed max-w-[320px] mx-auto">
                {mode === 'login'
                  ? 'Discover hackathons, connect with innovators, and build something extraordinary with HackhIt.'
                  : mode === 'signup'
                    ? 'Join HackhIt and start exploring opportunities.'
                    : mode === 'forgot'
                      ? 'Enter your email address and we will send a password reset link.'
                      : 'Choose a new password for your HackhIt account.'}
              </p>
            </div>

            {/* Alerts */}
            {errorMessage && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2.5 rounded-2xl border-[1.5px] border-[#050505] bg-[#F5F04A] px-4 py-3 text-xs font-bold text-[#050505]"
              >
                <AlertCircle size={15} className="shrink-0 mt-0.5 text-[#050505]" />
                <span>{errorMessage}</span>
              </div>
            )}

            {infoMessage && (
              <div
                role="status"
                className="mb-4 flex items-start gap-2.5 rounded-2xl border-[1.5px] border-[#050505] bg-[#E9E7D8] px-4 py-3 text-xs font-bold text-[#050505]"
              >
                <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-[#050505]" />
                <span>{infoMessage}</span>
              </div>
            )}

            {/* LOGIN FORM */}
            {mode === 'login' && (
              <form onSubmit={handleLoginSubmit} noValidate className="space-y-3.5">
                <div>
                  <input
                    id="login-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value)
                      if (emailError) setEmailError(null)
                    }}
                    placeholder="Email address"
                    aria-label="Email address"
                    className={PILL_INPUT_CLASS}
                  />
                  {emailError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {emailError}
                    </p>
                  )}
                </div>

                <div>
                  <div className="relative">
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value)
                        if (passwordError) setPasswordError(null)
                      }}
                      placeholder="Password"
                      aria-label="Password"
                      className={`${PILL_INPUT_CLASS} pr-12`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-[#050505]/70 hover:text-[#050505] cursor-pointer"
                    >
                      {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                  {passwordError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {passwordError}
                    </p>
                  )}
                </div>

                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    onClick={() => switchMode('forgot')}
                    className="text-xs font-semibold text-[#050505]/80 hover:text-[#050505] hover:underline cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={isLoading || isGoogleLoading || cooldownSeconds > 0}
                  className="mt-2 w-full rounded-full border-[1.5px] border-[#050505] bg-[#050505] px-6 py-3.5 text-sm font-extrabold text-[#F5F04A] hover:bg-[#F5F04A] hover:text-[#050505] transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isLoading && <Loader2 size={16} className="animate-spin" />}
                  <span>
                    {cooldownSeconds > 0 ? `Wait ${cooldownSeconds}s` : 'Login'}
                  </span>
                </button>
              </form>
            )}

            {/* SIGN UP FORM */}
            {mode === 'signup' && (
              <form onSubmit={handleSignUpSubmit} noValidate className="space-y-3.5">
                <div>
                  <input
                    id="signup-fullname"
                    type="text"
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value)
                      if (fullNameError) setFullNameError(null)
                    }}
                    placeholder="Full name"
                    aria-label="Full name"
                    className={PILL_INPUT_CLASS}
                  />
                  {fullNameError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {fullNameError}
                    </p>
                  )}
                </div>

                <div>
                  <input
                    id="signup-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value)
                      if (emailError) setEmailError(null)
                    }}
                    placeholder="Email address"
                    aria-label="Email address"
                    className={PILL_INPUT_CLASS}
                  />
                  {emailError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {emailError}
                    </p>
                  )}
                </div>

                <div>
                  <div className="relative">
                    <input
                      id="signup-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value)
                        if (passwordError) setPasswordError(null)
                      }}
                      placeholder="Password"
                      aria-label="Password"
                      className={`${PILL_INPUT_CLASS} pr-12`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-[#050505]/70 hover:text-[#050505] cursor-pointer"
                    >
                      {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                  {passwordError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {passwordError}
                    </p>
                  )}
                </div>

                <div>
                  <div className="relative">
                    <input
                      id="signup-confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value)
                        if (confirmPasswordError) setConfirmPasswordError(null)
                      }}
                      placeholder="Confirm password"
                      aria-label="Confirm password"
                      className={`${PILL_INPUT_CLASS} pr-12`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={
                        showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                      }
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-[#050505]/70 hover:text-[#050505] cursor-pointer"
                    >
                      {showConfirmPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                  {confirmPasswordError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {confirmPasswordError}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isLoading || isGoogleLoading || cooldownSeconds > 0}
                  className="mt-2 w-full rounded-full border-[1.5px] border-[#050505] bg-[#050505] px-6 py-3.5 text-sm font-extrabold text-[#F5F04A] hover:bg-[#F5F04A] hover:text-[#050505] transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isLoading && <Loader2 size={16} className="animate-spin" />}
                  <span>
                    {cooldownSeconds > 0 ? `Wait ${cooldownSeconds}s` : 'Create Account'}
                  </span>
                </button>
              </form>
            )}

            {/* FORGOT PASSWORD FORM */}
            {mode === 'forgot' && (
              <form onSubmit={handleForgotSubmit} noValidate className="space-y-3.5">
                <div>
                  <input
                    id="forgot-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value)
                      if (emailError) setEmailError(null)
                    }}
                    placeholder="Email address"
                    aria-label="Email address"
                    className={PILL_INPUT_CLASS}
                  />
                  {emailError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {emailError}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isLoading || cooldownSeconds > 0}
                  className="w-full rounded-full border-[1.5px] border-[#050505] bg-[#050505] px-6 py-3.5 text-sm font-extrabold text-[#F5F04A] hover:bg-[#F5F04A] hover:text-[#050505] transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {isLoading && <Loader2 size={16} className="animate-spin" />}
                  <span>
                    {cooldownSeconds > 0 ? `Wait ${cooldownSeconds}s` : 'Send Reset Link'}
                  </span>
                </button>

                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="text-xs font-extrabold text-[#050505] hover:underline cursor-pointer"
                  >
                    Back to Login
                  </button>
                </div>
              </form>
            )}

            {/* UPDATE PASSWORD AFTER RECOVERY LINK */}
            {mode === 'update-password' && (
              <form
                onSubmit={handleUpdatePasswordSubmit}
                noValidate
                className="space-y-3.5"
              >
                <div>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="New password"
                    aria-label="New password"
                    className={PILL_INPUT_CLASS}
                  />
                  {passwordError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {passwordError}
                    </p>
                  )}
                </div>

                <div>
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirm new password"
                    aria-label="Confirm new password"
                    className={PILL_INPUT_CLASS}
                  />
                  {confirmPasswordError && (
                    <p className="mt-1 px-4 text-[11px] font-bold text-[#050505]">
                      {confirmPasswordError}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full rounded-full border-[1.5px] border-[#050505] bg-[#050505] px-6 py-3.5 text-sm font-extrabold text-[#F5F04A] hover:bg-[#F5F04A] hover:text-[#050505] transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isLoading && <Loader2 size={16} className="animate-spin" />}
                  <span>Update Password</span>
                </button>
              </form>
            )}

            {/* Divider + Google OAuth + Bottom Switcher */}
            {(mode === 'login' || mode === 'signup') && (
              <>
                <div className="my-6 flex items-center gap-3">
                  <div className="h-px flex-1 bg-[#050505]/15" />
                  <span className="text-xs font-medium text-[#050505]/65">
                    or continue with
                  </span>
                  <div className="h-px flex-1 bg-[#050505]/15" />
                </div>

                <button
                  type="button"
                  disabled={isLoading || isGoogleLoading}
                  onClick={() => void handleGoogleSignIn()}
                  className="w-full rounded-full border-[1.5px] border-[#050505] bg-[#FFFFFF] px-5 py-3 text-xs sm:text-sm font-bold text-[#050505] hover:bg-[#E9E7D8] transition-colors flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-60"
                >
                  {isGoogleLoading ? (
                    <Loader2 size={16} className="animate-spin text-[#050505]" />
                  ) : (
                    <GoogleIcon size={18} />
                  )}
                  <span>Continue with Google</span>
                </button>

                <p className="mt-8 text-center text-xs font-medium text-[#050505]/70">
                  {mode === 'login' ? (
                    <>
                      Not a member?{' '}
                      <button
                        type="button"
                        onClick={() => switchMode('signup')}
                        className="font-extrabold text-[#050505] hover:underline cursor-pointer"
                      >
                        Register now
                      </button>
                    </>
                  ) : (
                    <>
                      Already a member?{' '}
                      <button
                        type="button"
                        onClick={() => switchMode('login')}
                        className="font-extrabold text-[#050505] hover:underline cursor-pointer"
                      >
                        Login
                      </button>
                    </>
                  )}
                </p>
              </>
            )}
          </div>
        </section>

        {/* RIGHT PANEL (~55% width on desktop): Promotional Rounded Illustration */}
        <aside
          aria-label="HackhIt campus community showcase"
          className="order-2 w-full lg:w-[55%] p-4 sm:p-5 lg:p-6 bg-[#FFFFFF] flex"
        >
          <div className="w-full rounded-[24px] border-[1.5px] border-[#050505]/15 bg-[#E9E7D8] px-6 sm:px-10 py-8 sm:py-10 lg:py-12 flex flex-col items-center justify-center text-center">
            <img
              src={authHeroIllustration}
              alt="HackhIt student innovator building on a laptop with code and ideas"
              style={{
                maskImage:
                  'radial-gradient(closest-side, black 72%, transparent 98%)',
                WebkitMaskImage:
                  'radial-gradient(closest-side, black 72%, transparent 98%)',
              }}
              className="w-full max-w-[320px] sm:max-w-[380px] aspect-square object-contain mx-auto select-none"
            />

            {/* Minimal pagination dots matching reference hierarchy */}
            <div className="mt-4 mb-5 flex items-center justify-center gap-1.5">
              {PROMO_SLIDES.map((item, idx) => (
                <button
                  key={item.title}
                  type="button"
                  onClick={() => setActiveSlide(idx)}
                  aria-label={`Highlight ${idx + 1}: ${item.title}`}
                  className={`h-1.5 rounded-full transition-all cursor-pointer ${
                    activeSlide === idx
                      ? 'w-5 bg-[#050505]'
                      : 'w-1.5 bg-[#050505]/25 hover:bg-[#050505]/50'
                  }`}
                />
              ))}
            </div>

            <h2 className="display-font text-xl sm:text-2xl font-black tracking-tight text-[#050505]">
              {slide.title}
            </h2>
            <p className="mt-2.5 max-w-[370px] text-xs sm:text-[13px] font-medium text-[#050505]/75 leading-relaxed">
              {slide.body}
            </p>
          </div>
        </aside>
      </div>
    </div>
  )
}
