import { useState, useEffect, useCallback, useRef } from 'react'
import type { Session } from '@supabase/supabase-js'

import { HomePage } from './components/HomePage'
import { LoginScreen } from './components/LoginScreen'
import { CreateAccountScreen } from './components/CreateAccountScreen'
import { CommunityFeed } from './components/CommunityFeed'
import { CommunityInbox } from './components/CommunityInbox'
import { StudentProfilePage } from './components/StudentProfilePage'
import { StudentProfileModal } from './components/StudentProfileModal'
import { HackathonDiscovery } from './components/HackathonDiscovery'
import { CodingGamesArena } from './components/CodingGamesArena'
import { HackathonDetails } from './components/HackathonDetails'
import { HackathonRegistration } from './components/HackathonRegistration'
import { MyRegistrations } from './components/MyRegistrations'
import { OrganizerDashboard } from './components/OrganizerDashboard'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ProtectedRoute, AuthLoadingScreen } from './components/ProtectedRoute'
import {
  useAuth,
  POST_LOGIN_REDIRECT_STORAGE_KEY,
} from './context/authShared'
import { ensureProfileExists, normalizeUuid } from './lib/community'
import { isInstitutionalDomain } from './lib/institutionalAuth'
import { fetchHackathons, REAL_WORLD_HACKATHONS } from './lib/hackathons'
import type { Hackathon, HackathonFilterState } from './types/hackathons'

export type AppView =
  | 'root'
  | 'landing'
  | 'explore'
  | 'login'
  | 'signup'
  | 'community'
  | 'feed'
  | 'hackathons'
  | 'hackathon-details'
  | 'hackathon-register'
  | 'my-registrations'
  | 'profile'
  | 'organizer'

interface ParsedRoute {
  view: AppView
  intendedPath: string
  hackathonId: string
  profileId: string | null
  peerId: string | null
  conversationId: string | null
}

function isSupabaseCallbackFragment(rawHash: string): boolean {
  const lower = rawHash.toLowerCase()
  return (
    lower.includes('access_token=') ||
    lower.includes('refresh_token=') ||
    lower.includes('error_description=') ||
    lower.includes('type=recovery') ||
    lower.includes('type=signup') ||
    lower.includes('type=magiclink')
  )
}

function normalizePathTarget(target: string): string {
  const cleaned = target.trim().replace(/^#/, '').replace(/^\/+/, '')
  return cleaned ? `/${cleaned}` : '/home'
}

function isAuthOnlyPath(path: string): boolean {
  const p = path.toLowerCase()
  return (
    p === '/' ||
    p === '/signin' ||
    p === '/login' ||
    p === '/signup' ||
    p === '/reset-password'
  )
}

function parseRouteToken(token: string): ParsedRoute {
  const cleaned = token.replace(/^#/, '')
  const normalized = cleaned.startsWith('/') ? cleaned : `/${cleaned}`
  const trimmed =
    normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized

  const regMatch = trimmed.match(/^\/hackathons?\/([^/?#]+)\/register$/i)
  if (regMatch) {
    return {
      view: 'hackathon-register',
      intendedPath: `/hackathons/${regMatch[1]}/register`,
      hackathonId: regMatch[1],
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }

  const hackMatch = trimmed.match(/^\/hackathons?\/([^/?#]+)$/i)
  if (hackMatch) {
    return {
      view: 'hackathon-details',
      intendedPath: `/hackathons/${hackMatch[1]}`,
      hackathonId: hackMatch[1],
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }

  const profileMatch = trimmed.match(/^\/profiles?\/([^/?#]+)$/i)
  if (profileMatch && profileMatch[1].toLowerCase() !== 'register') {
    const rawId = profileMatch[1]
    if (rawId === '[object%20Object]' || rawId === '[object Object]') {
      return {
        view: 'profile',
        intendedPath: '/profile',
        hackathonId: '',
        profileId: null,
        peerId: null,
        conversationId: null,
      }
    }
    const validId = normalizeUuid(rawId) || rawId
    return {
      view: 'profile',
      intendedPath: `/profile/${validId}`,
      hackathonId: '',
      profileId: validId,
      peerId: null,
      conversationId: null,
    }
  }

  const convMatch = trimmed.match(/^\/community\/conv\/([^/?#]+)$/i)
  if (convMatch) {
    const convId = normalizeUuid(convMatch[1])
    return {
      view: 'community',
      intendedPath: convId ? `/community/conv/${convId}` : '/community',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: convId,
    }
  }

  const peerMatch = trimmed.match(/^\/community\/([^/?#]+)$/i)
  if (peerMatch) {
    const peerId = normalizeUuid(peerMatch[1])
    return {
      view: 'community',
      intendedPath: peerId ? `/community/${peerId}` : '/community',
      hackathonId: '',
      profileId: null,
      peerId,
      conversationId: null,
    }
  }

  const lower = trimmed.toLowerCase()
  if (lower === '/signup') {
    return {
      view: 'signup',
      intendedPath: '/signup',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/signin' || lower === '/login' || lower === '/reset-password') {
    return {
      view: 'login',
      intendedPath: lower === '/reset-password' ? '/reset-password' : '/signin',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/profile' || lower === '/my-profile') {
    return {
      view: 'profile',
      intendedPath: '/profile',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/community') {
    return {
      view: 'community',
      intendedPath: '/community',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/feed' || lower === '/community-feed') {
    return {
      view: 'feed',
      intendedPath: '/feed',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/organizer' || lower === '/organizer-dashboard') {
    return {
      view: 'organizer',
      intendedPath: '/organizer',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/my-registrations' || lower === '/registrations') {
    return {
      view: 'my-registrations',
      intendedPath: '/my-registrations',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/explore') {
    return {
      view: 'explore',
      intendedPath: '/explore',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/hackathons' || lower === '/games' || lower === '/arena') {
    return {
      view: 'hackathons',
      intendedPath: '/hackathons',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }
  if (lower === '/home' || lower === '/about') {
    return {
      view: 'landing',
      intendedPath: '/home',
      hackathonId: '',
      profileId: null,
      peerId: null,
      conversationId: null,
    }
  }

  return {
    view: 'root',
    intendedPath: '/',
    hackathonId: '',
    profileId: null,
    peerId: null,
    conversationId: null,
  }
}

function parseRouteFromLocation(): ParsedRoute {
  if (typeof window === 'undefined') {
    return parseRouteToken('/')
  }
  const hash = window.location.hash
  if (hash && !isSupabaseCallbackFragment(hash)) {
    return parseRouteToken(hash)
  }
  return parseRouteToken(window.location.pathname || '/')
}

function App() {
  const {
    session,
    isLoading: isAuthChecking,
    isPasswordRecovery,
    setSession,
    setIsPasswordRecovery,
    clearPasswordRecovery,
    signOut,
  } = useAuth()

  const [routeState, setRouteState] = useState<ParsedRoute>(() =>
    parseRouteFromLocation()
  )
  const currentView = routeState.view
  const currentIntendedPath = routeState.intendedPath
  const selectedHackathonId = routeState.hackathonId
  const selectedInboxPeerId = routeState.peerId
  const selectedInboxConversationId = routeState.conversationId
  const selectedProfileId = routeState.profileId

  const [hackathonFilters, setHackathonFilters] = useState<HackathonFilterState>({
    searchQuery: '',
    category: 'All',
    mode: 'All',
    sortBy: 'closing-soon',
  })
  const [communityPrefill, setCommunityPrefill] = useState<string>('')
  const [prefilledEmail, setPrefilledEmail] = useState<string>('')
  const [redirectAfterLogin, setRedirectAfterLogin] = useState<string>(() => {
    try {
      return window.sessionStorage.getItem(POST_LOGIN_REDIRECT_STORAGE_KEY) || ''
    } catch {
      return ''
    }
  })
  const [allHackathons, setAllHackathons] =
    useState<Hackathon[]>(REAL_WORLD_HACKATHONS)
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false)

  const redirectAfterLoginRef = useRef<string>(redirectAfterLogin)
  const resolvingAuthForUserRef = useRef<string | null>(null)
  const resolvedEntryForUserRef = useRef<string | null>(null)

  useEffect(() => {
    redirectAfterLoginRef.current = redirectAfterLogin
  }, [redirectAfterLogin])

  useEffect(() => {
    fetchHackathons().then((res) => {
      if (res.hackathons && res.hackathons.length > 0) {
        setAllHackathons(res.hackathons)
      }
    })
  }, [])

  const applyParsedRoute = useCallback(
    (
      parsed: ParsedRoute,
      options?: { replace?: boolean; skipHistoryUpdate?: boolean }
    ) => {
      if (!options?.skipHistoryUpdate && typeof window !== 'undefined') {
        const currentBrowserUrl = window.location.pathname + window.location.hash
        if (currentBrowserUrl !== parsed.intendedPath) {
          if (options?.replace) {
            window.history.replaceState({}, document.title, parsed.intendedPath)
          } else {
            window.history.pushState({}, document.title, parsed.intendedPath)
          }
        }
      }

      setRouteState(parsed)
    },
    []
  )

  const pushPathRoute = useCallback(
    (path: string, replace = false) => {
      const parsed = parseRouteToken(path)
      applyParsedRoute(parsed, { replace })
    },
    [applyParsedRoute]
  )

  const preserveAndRedirectToSignIn = useCallback(
    (intendedPath: string) => {
      const normalized = normalizePathTarget(intendedPath)
      if (!isAuthOnlyPath(normalized) && normalized !== '/home') {
        setRedirectAfterLogin(normalized)
        redirectAfterLoginRef.current = normalized
        try {
          window.sessionStorage.setItem(POST_LOGIN_REDIRECT_STORAGE_KEY, normalized)
        } catch {
          // Ignore storage errors
        }
      }

      const currentPath = (window.location.pathname || '/').toLowerCase()
      if (currentPath !== '/signin' && currentPath !== '/login') {
        window.history.replaceState({}, document.title, '/signin')
      }
      setRouteState((prev) => ({
        ...prev,
        view: 'login',
        intendedPath: '/signin',
      }))
    },
    []
  )

  // Listen to browser Back/Forward (popstate) and any legacy hashchange navigation
  useEffect(() => {
    const syncFromBrowserLocation = () => {
      const parsed = parseRouteFromLocation()
      if (window.location.hash && !isSupabaseCallbackFragment(window.location.hash)) {
        window.history.replaceState({}, document.title, parsed.intendedPath)
      }
      applyParsedRoute(parsed, { skipHistoryUpdate: true })
    }

    window.addEventListener('popstate', syncFromBrowserLocation)
    window.addEventListener('hashchange', syncFromBrowserLocation)
    return () => {
      window.removeEventListener('popstate', syncFromBrowserLocation)
      window.removeEventListener('hashchange', syncFromBrowserLocation)
    }
  }, [applyParsedRoute])

  const resolvePostAuthRoute = useCallback(
    async (activeSession: Session, explicitTarget?: string) => {
      if (resolvingAuthForUserRef.current === activeSession.user.id) {
        return
      }
      resolvingAuthForUserRef.current = activeSession.user.id

      try {
        let savedRedirect = ''
        try {
          savedRedirect =
            window.sessionStorage.getItem(POST_LOGIN_REDIRECT_STORAGE_KEY) || ''
          window.sessionStorage.removeItem(POST_LOGIN_REDIRECT_STORAGE_KEY)
        } catch {
          // Ignore storage errors
        }

        const rawTarget =
          explicitTarget || redirectAfterLoginRef.current || savedRedirect
        setRedirectAfterLogin('')
        redirectAfterLoginRef.current = ''
        clearPasswordRecovery()

        const userMeta = activeSession.user.user_metadata || {}
        const email = activeSession.user.email || ''
        const isOrganizerUser =
          userMeta.role === 'university' ||
          userMeta.is_university === true ||
          isInstitutionalDomain(email)

        if (rawTarget) {
          const normalizedTarget = normalizePathTarget(rawTarget)
          if (!isAuthOnlyPath(normalizedTarget)) {
            if (normalizedTarget === '/profile') {
              const parsed = parseRouteToken('/profile')
              applyParsedRoute(
                { ...parsed, profileId: activeSession.user.id },
                { replace: true }
              )
              return
            }
            pushPathRoute(normalizedTarget, true)
            return
          }
        }

        if (isOrganizerUser) {
          pushPathRoute('/organizer', true)
          return
        }

        // Ensure a profile row exists; only route to /profile if full_name itself is missing
        try {
          const profile = await ensureProfileExists(activeSession.user)
          if (profile && !profile.full_name?.trim()) {
            const parsed = parseRouteToken('/profile')
            applyParsedRoute(
              { ...parsed, profileId: activeSession.user.id },
              { replace: true }
            )
            return
          }
        } catch {
          // Proceed gracefully to authenticated Home if profile query fails transiently
        }

        pushPathRoute('/home', true)
      } finally {
        resolvingAuthForUserRef.current = null
      }
    },
    [applyParsedRoute, clearPasswordRecovery, pushPathRoute]
  )

  // Handle initial entry & post-login transitions once auth check settles
  useEffect(() => {
    if (isAuthChecking) return

    if (!session) {
      resolvedEntryForUserRef.current = null
      return
    }

    if (isPasswordRecovery) {
      if (window.location.pathname.toLowerCase() !== '/reset-password') {
        window.history.replaceState({}, document.title, '/reset-password')
      }
      return
    }

    const onAuthEntryRoute =
      currentView === 'root' || currentView === 'login' || currentView === 'signup'

    if (
      onAuthEntryRoute &&
      resolvedEntryForUserRef.current !== session.user.id
    ) {
      resolvedEntryForUserRef.current = session.user.id
      void resolvePostAuthRoute(session)
    }
  }, [
    isAuthChecking,
    session,
    isPasswordRecovery,
    currentView,
    resolvePostAuthRoute,
  ])

  const navigateToLogin = useCallback(
    (redirect?: string, email?: string) => {
      if (email) setPrefilledEmail(email)
      if (redirect) {
        const normalized = normalizePathTarget(redirect)
        setRedirectAfterLogin(normalized)
        redirectAfterLoginRef.current = normalized
        try {
          window.sessionStorage.setItem(POST_LOGIN_REDIRECT_STORAGE_KEY, normalized)
        } catch {
          // Ignore storage errors
        }
      }
      pushPathRoute('/signin')
    },
    [pushPathRoute]
  )

  const navigateToSignup = useCallback(() => {
    pushPathRoute('/signup')
  }, [pushPathRoute])

  const navigateToHome = useCallback(() => {
    pushPathRoute('/home')
  }, [pushPathRoute])

  const navigateToInbox = useCallback(
    (peerId?: string) => {
      const validPeer = peerId ? normalizeUuid(peerId) : null
      pushPathRoute(validPeer ? `/community/${validPeer}` : '/community')
    },
    [pushPathRoute]
  )

  const navigateToInboxConversation = useCallback(
    (conversationId: string) => {
      const validConvId = normalizeUuid(conversationId)
      pushPathRoute(validConvId ? `/community/conv/${validConvId}` : '/community')
    },
    [pushPathRoute]
  )

  const navigateToFeed = useCallback(() => {
    pushPathRoute('/feed')
  }, [pushPathRoute])

  const navigateToCommunity = useCallback(
    (prefill?: string) => {
      if (typeof prefill === 'string' && prefill.trim().length > 0) {
        setCommunityPrefill(prefill)
        navigateToFeed()
        return
      }
      navigateToInbox()
    },
    [navigateToFeed, navigateToInbox]
  )

  const navigateToExplore = useCallback(() => {
    pushPathRoute('/explore')
  }, [pushPathRoute])

  const navigateToHackathons = useCallback(() => {
    pushPathRoute('/hackathons')
  }, [pushPathRoute])

  const navigateToHackathonDetails = useCallback(
    (id: string) => {
      pushPathRoute(`/hackathons/${id}`)
    },
    [pushPathRoute]
  )

  const navigateToHackathonRegister = useCallback(
    (id: string) => {
      pushPathRoute(`/hackathons/${id}/register`)
    },
    [pushPathRoute]
  )

  const navigateToMyRegistrations = useCallback(() => {
    pushPathRoute('/my-registrations')
  }, [pushPathRoute])

  const navigateToProfile = useCallback(
    (target?: string | { id?: string } | unknown) => {
      const validTargetId = normalizeUuid(target)
      if (validTargetId && (!session || validTargetId !== session.user.id)) {
        pushPathRoute(`/profile/${validTargetId}`)
      } else {
        const parsed = parseRouteToken('/profile')
        applyParsedRoute({
          ...parsed,
          profileId: session?.user?.id ?? null,
        })
      }
    },
    [applyParsedRoute, pushPathRoute, session]
  )

  const navigateToOrganizer = useCallback(() => {
    pushPathRoute('/organizer')
  }, [pushPathRoute])

  const handleSignOut = useCallback(async () => {
    await signOut()
    resolvedEntryForUserRef.current = null
    setRedirectAfterLogin('')
    redirectAfterLoginRef.current = ''
    pushPathRoute('/signin', true)
  }, [pushPathRoute, signOut])

  const handleLoginSuccess = useCallback(
    (target?: string) => {
      if (session) {
        void resolvePostAuthRoute(session, target)
        return
      }
      navigateToHome()
    },
    [navigateToHome, resolvePostAuthRoute, session]
  )

  const renderLoginView = () => (
    <LoginScreen
      onBackToHome={navigateToHome}
      onNavigateToSignup={navigateToSignup}
      onNavigateToCommunity={() => navigateToCommunity()}
      onLoginSuccess={handleLoginSuccess}
      onAuthSuccess={(newSess, target) => {
        setSession(newSess)
        resolvedEntryForUserRef.current = newSess.user.id
        void resolvePostAuthRoute(newSess, target)
      }}
      redirectTarget={redirectAfterLogin}
      currentSession={session}
      onSessionChange={setSession}
      initialEmail={prefilledEmail}
      isPasswordRecovery={isPasswordRecovery}
      onModeHashSync={(mode) => {
        if (mode === 'login') {
          setIsPasswordRecovery(false)
          pushPathRoute('/signin', true)
        } else {
          pushPathRoute('/signup', true)
        }
      }}
    />
  )

  const renderSignupView = () => (
    <CreateAccountScreen
      onBackToHome={navigateToHome}
      onNavigateToLogin={(email) => navigateToLogin('', email)}
      onSessionChange={setSession}
      onAuthSuccess={(newSess, target) => {
        setSession(newSess)
        resolvedEntryForUserRef.current = newSess.user.id
        void resolvePostAuthRoute(newSess, target)
      }}
      currentSession={session}
      onModeHashSync={(mode) => {
        if (mode === 'signup') {
          pushPathRoute('/signup', true)
        } else {
          pushPathRoute('/signin', true)
        }
      }}
    />
  )

  if (isAuthChecking) {
    return (
      <div className="site-shell min-h-screen bg-[#E9E7D8] text-[#050505] flex flex-col w-full">
        <AuthLoadingScreen />
      </div>
    )
  }

  // Public authentication routes (/, /signin, /signup) when unauthenticated or in recovery
  if (!session || isPasswordRecovery) {
    if (currentView === 'signup' && !isPasswordRecovery) {
      return (
        <div className="site-shell min-h-screen bg-[#E9E7D8] text-[#050505] flex flex-col w-full">
          {renderSignupView()}
        </div>
      )
    }

    if (currentView === 'root' || currentView === 'login' || isPasswordRecovery) {
      return (
        <div className="site-shell min-h-screen bg-[#E9E7D8] text-[#050505] flex flex-col w-full">
          {renderLoginView()}
        </div>
      )
    }

    // Any protected route requested while logged out goes through ProtectedRoute
    return (
      <div className="site-shell min-h-screen bg-[#E9E7D8] text-[#050505] flex flex-col w-full">
        <ProtectedRoute
          intendedPath={currentIntendedPath}
          onRedirectToSignIn={preserveAndRedirectToSignIn}
          fallback={renderLoginView()}
        >
          <></>
        </ProtectedRoute>
      </div>
    )
  }

  // Authenticated views wrapped cleanly in ProtectedRoute
  let protectedContent: React.ReactNode
  if (currentView === 'community') {
    protectedContent = (
      <CommunityInbox
        session={session}
        initialPeerId={selectedInboxPeerId}
        initialConversationId={selectedInboxConversationId}
        onClearInitialPeer={() => {
          setRouteState((prev) => ({ ...prev, peerId: null }))
          if (
            window.location.pathname.startsWith('/community/') &&
            !window.location.pathname.startsWith('/community/conv/')
          ) {
            window.history.replaceState({}, document.title, '/community')
          }
        }}
        onClearInitialConversation={() => {
          setRouteState((prev) => ({ ...prev, conversationId: null }))
          if (window.location.pathname.startsWith('/community/conv/')) {
            window.history.replaceState({}, document.title, '/community')
          }
        }}
        onNavigateToConversation={navigateToInboxConversation}
        onNavigateToHome={navigateToHome}
        onNavigateToFeed={navigateToFeed}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToProfile={navigateToProfile}
        onNavigateToLogin={navigateToLogin}
        onNavigateToSignup={navigateToSignup}
        onSignOut={handleSignOut}
      />
    )
  } else if (currentView === 'feed') {
    protectedContent = (
      <CommunityFeed
        session={session}
        onNavigateToHome={navigateToHome}
        onNavigateToInbox={() => navigateToInbox()}
        onNavigateToLogin={navigateToLogin}
        onNavigateToSignup={navigateToSignup}
        onSignOut={handleSignOut}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToProfile={navigateToProfile}
        initialDraft={communityPrefill}
      />
    )
  } else if (currentView === 'explore') {
    protectedContent = (
      <HackathonDiscovery
        session={session}
        filters={hackathonFilters}
        onFiltersChange={setHackathonFilters}
        onNavigateToHome={navigateToHome}
        onNavigateToCommunity={() => navigateToCommunity()}
        onNavigateToExplore={navigateToExplore}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToOrganizer={navigateToOrganizer}
        onNavigateToLogin={() => navigateToLogin('/explore')}
        onNavigateToSignup={navigateToSignup}
        onSignOut={handleSignOut}
        onOpenProfile={navigateToProfile}
        onSelectHackathon={(hackathon) =>
          navigateToHackathonDetails(hackathon.id)
        }
      />
    )
  } else if (currentView === 'hackathons') {
    protectedContent = (
      <CodingGamesArena
        session={session}
        onNavigateToHome={navigateToHome}
        onNavigateToCommunity={() => navigateToCommunity()}
        onNavigateToExplore={navigateToExplore}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToProfile={navigateToProfile}
        onNavigateToOrganizer={navigateToOrganizer}
        onNavigateToLogin={() => navigateToLogin('/hackathons')}
        onNavigateToSignup={navigateToSignup}
        onSignOut={handleSignOut}
      />
    )
  } else if (currentView === 'hackathon-details') {
    protectedContent = (
      <HackathonDetails
        hackathonId={selectedHackathonId}
        session={session}
        onNavigateBack={navigateToExplore}
        onNavigateToHome={navigateToHome}
        onNavigateToCommunity={navigateToCommunity}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToLogin={() =>
          navigateToLogin(`/hackathons/${selectedHackathonId}`)
        }
        onNavigateToSignup={navigateToSignup}
        onNavigateToRegister={navigateToHackathonRegister}
        onSignOut={handleSignOut}
        onOpenProfile={navigateToProfile}
      />
    )
  } else if (currentView === 'hackathon-register') {
    protectedContent = (
      <HackathonRegistration
        hackathonId={selectedHackathonId}
        session={session}
        onNavigateBack={() => navigateToHackathonDetails(selectedHackathonId)}
        onNavigateToEventDetails={(id) => navigateToHackathonDetails(id)}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToCommunity={navigateToCommunity}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToLogin={() =>
          navigateToLogin(`/hackathons/${selectedHackathonId}/register`)
        }
        onNavigateToSignup={navigateToSignup}
        onNavigateToHome={navigateToHome}
        onSignOut={handleSignOut}
        onOpenProfile={navigateToProfile}
      />
    )
  } else if (currentView === 'my-registrations') {
    protectedContent = (
      <MyRegistrations
        session={session}
        onNavigateToHome={navigateToHome}
        onNavigateToCommunity={navigateToCommunity}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToEventDetails={navigateToHackathonDetails}
        onNavigateToLogin={() => navigateToLogin('/my-registrations')}
        onNavigateToSignup={navigateToSignup}
        onSignOut={handleSignOut}
        onOpenProfile={navigateToProfile}
      />
    )
  } else if (currentView === 'profile') {
    protectedContent = (
      <StudentProfilePage
        userId={selectedProfileId}
        session={session}
        onNavigateToHome={navigateToHome}
        onNavigateToCommunity={navigateToCommunity}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToProfile={navigateToProfile}
        onNavigateToLogin={() => navigateToLogin('/profile')}
        onNavigateToSignup={navigateToSignup}
        onSignOut={handleSignOut}
        onMessageStudent={(peerId) => navigateToInbox(peerId)}
      />
    )
  } else if (currentView === 'organizer') {
    protectedContent = (
      <OrganizerDashboard
        session={session}
        onNavigateToHome={navigateToHome}
        onNavigateToCommunity={() => navigateToCommunity()}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToProfile={navigateToProfile}
        onNavigateToLogin={(redirect) =>
          navigateToLogin(redirect || '/organizer')
        }
        onNavigateToSignup={navigateToSignup}
        onNavigateToEventDetails={navigateToHackathonDetails}
        onSignOut={handleSignOut}
      />
    )
  } else {
    protectedContent = (
      <HomePage
        hackathons={allHackathons}
        session={session}
        onNavigateToHome={navigateToHome}
        onNavigateToCommunity={() => navigateToCommunity()}
        onNavigateToExplore={navigateToExplore}
        onNavigateToHackathons={navigateToHackathons}
        onNavigateToHackathonDetails={navigateToHackathonDetails}
        onNavigateToHackathonRegister={navigateToHackathonRegister}
        onNavigateToMyRegistrations={navigateToMyRegistrations}
        onNavigateToProfile={navigateToProfile}
        onNavigateToOrganizer={navigateToOrganizer}
        onNavigateToLogin={(redirect) => navigateToLogin(redirect)}
        onNavigateToSignup={navigateToSignup}
        onSignOut={handleSignOut}
      />
    )
  }

  return (
    <div className="site-shell min-h-screen bg-[#E9E7D8] text-[#050505] flex flex-col w-full">
      <ErrorBoundary
        key={`${currentView}:${currentIntendedPath}:${session?.user?.id || 'anon'}`}
        onNavigateHome={navigateToHome}
        onSignOut={handleSignOut}
      >
        <ProtectedRoute
          intendedPath={currentIntendedPath}
          onRedirectToSignIn={preserveAndRedirectToSignIn}
          fallback={renderLoginView()}
        >
          {protectedContent}
        </ProtectedRoute>
      </ErrorBoundary>

      {/* Global Student Profile Modal */}
      {selectedProfileId && (
        <StudentProfileModal
          userId={selectedProfileId}
          currentUserId={session?.user?.id}
          isOpen={isProfileModalOpen}
          onClose={() => {
            setIsProfileModalOpen(false)
            setRouteState((prev) => ({ ...prev, profileId: null }))
          }}
        />
      )}
    </div>
  )
}

export default App
