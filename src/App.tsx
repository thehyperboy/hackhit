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
import { supabase } from './lib/supabase'
import { ensureProfileExists, normalizeUuid } from './lib/community'
import { isInstitutionalDomain } from './lib/institutionalAuth'
import { fetchHackathons, REAL_WORLD_HACKATHONS } from './lib/hackathons'
import type { Hackathon, HackathonFilterState } from './types/hackathons'

function App() {
  const [currentView, setCurrentView] = useState<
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
  >(() => {
    const hash = window.location.hash
    if (hash === '#signup') return 'signup'
    if (hash.startsWith('#login') || hash.includes('reset-password') || !hash) return 'login'
    if (hash === '#feed' || hash === '#community-feed') return 'feed'
    if (hash === '#community' || hash.match(/^#community\/[^/?#]+/)) return 'community'
    if (hash === '#organizer' || hash === '#organizer-dashboard') return 'organizer'
    if (hash === '#my-registrations' || hash === '#registrations') return 'my-registrations'
    if (hash.match(/^#hackathons?\/[^/?#]+\/register$/)) return 'hackathon-register'
    if (hash.match(/^#hackathons?\/[^/?#]+/)) return 'hackathon-details'
    if (hash === '#explore') return 'explore'
    if (hash === '#hackathons' || hash === '#games' || hash === '#arena') return 'hackathons'
    if (hash === '#profile' || hash === '#my-profile' || hash.match(/^#profiles?\/[^/?#]+/)) return 'profile'
    if (hash === '#home' || hash === '#about') return 'landing'
    return 'login'
  })
  const [selectedHackathonId, setSelectedHackathonId] = useState<string>(() => {
    const match = window.location.hash.match(/^#hackathons?\/([^/?#]+)/)
    return match ? match[1] : ''
  })
  const [hackathonFilters, setHackathonFilters] = useState<HackathonFilterState>({
    searchQuery: '',
    category: 'All',
    mode: 'All',
    sortBy: 'closing-soon',
  })
  const [communityPrefill, setCommunityPrefill] = useState<string>('')
  const [selectedInboxPeerId, setSelectedInboxPeerId] = useState<string | null>(() => {
    if (window.location.hash.match(/^#community\/conv\/([^/?#]+)/)) return null
    const match = window.location.hash.match(/^#community\/([^/?#]+)/)
    return match ? normalizeUuid(match[1]) : null
  })
  const [selectedInboxConversationId, setSelectedInboxConversationId] = useState<
    string | null
  >(() => {
    const match = window.location.hash.match(/^#community\/conv\/([^/?#]+)/)
    return match ? normalizeUuid(match[1]) : null
  })
  const [session, setSession] = useState<Session | null>(null)
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(Boolean(supabase))
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(() => {
    const h = window.location.hash.toLowerCase()
    return h.includes('reset-password') || h.includes('type=recovery')
  })
  const [prefilledEmail, setPrefilledEmail] = useState<string>('')
  const [redirectAfterLogin, setRedirectAfterLogin] = useState<string>('')
  const redirectAfterLoginRef = useRef<string>('')
  const isPasswordRecoveryRef = useRef<boolean>(isPasswordRecovery)
  const [allHackathons, setAllHackathons] = useState<Hackathon[]>(REAL_WORLD_HACKATHONS)

  useEffect(() => {
    redirectAfterLoginRef.current = redirectAfterLogin
  }, [redirectAfterLogin])

  useEffect(() => {
    isPasswordRecoveryRef.current = isPasswordRecovery
  }, [isPasswordRecovery])

  useEffect(() => {
    fetchHackathons().then((res) => {
      if (res.hackathons && res.hackathons.length > 0) {
        setAllHackathons(res.hackathons)
      }
    })
  }, [])

  // Selected Profile ID for full-page profile or author inspection
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(() => {
    const match = window.location.hash.match(/^#profiles?\/([^/?#]+)/)
    if (!match) return null
    const rawId = match[1]
    if (rawId === '[object%20Object]' || rawId === '[object Object]') {
      window.history.replaceState({}, document.title, window.location.pathname + '#profile')
      return null
    }
    return rawId
  })
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false)

  // Sync hash routing with strict route protection for unauthenticated visitors
  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash

      if (hash === '#signup') {
        setCurrentView('signup')
        return
      }
      if (hash.startsWith('#login') || hash.includes('reset-password')) {
        if (hash.includes('reset-password')) {
          setIsPasswordRecovery(true)
        }
        setCurrentView('login')
        return
      }

      if (!session) {
        if (hash && hash !== '#home' && hash !== '#about') {
          setRedirectAfterLogin(hash.replace(/^#/, ''))
        }
        window.history.replaceState({}, document.title, window.location.pathname + '#login')
        setCurrentView('login')
        return
      }

      const registerMatch = hash.match(/^#hackathons?\/([^/?#]+)\/register$/)
      const hackathonMatch = hash.match(/^#hackathons?\/([^/?#]+)/)
      const profileMatch = hash.match(/^#profiles?\/([^/?#]+)/)

      if (registerMatch) {
        setSelectedHackathonId(registerMatch[1])
        setCurrentView('hackathon-register')
      } else if (hackathonMatch) {
        setSelectedHackathonId(hackathonMatch[1])
        setCurrentView('hackathon-details')
      } else if (profileMatch && profileMatch[1] !== 'register') {
        const rawId = profileMatch[1]
        const validatedId = normalizeUuid(rawId)
        if (validatedId) {
          setSelectedProfileId(validatedId)
        } else if (rawId === '[object%20Object]' || rawId === '[object Object]') {
          if (session?.user?.id) {
            setSelectedProfileId(session.user.id)
          } else {
            setSelectedProfileId(null)
          }
          window.history.replaceState({}, document.title, window.location.pathname + '#profile')
        } else {
          setSelectedProfileId(rawId)
        }
        setCurrentView('profile')
      } else if (hash === '#profile' || hash === '#my-profile') {
        if (session?.user?.id) {
          setSelectedProfileId(session.user.id)
        } else {
          setSelectedProfileId(null)
        }
        setCurrentView('profile')
      } else if (hash === '#feed' || hash === '#community-feed') {
        setCurrentView('feed')
      } else if (hash.match(/^#community\/conv\/([^/?#]+)/)) {
        const match = hash.match(/^#community\/conv\/([^/?#]+)/)
        setSelectedInboxPeerId(null)
        setSelectedInboxConversationId(match ? normalizeUuid(match[1]) : null)
        setCurrentView('community')
      } else if (hash === '#community' || hash.match(/^#community\/[^/?#]+/)) {
        const match = hash.match(/^#community\/([^/?#]+)/)
        setSelectedInboxConversationId(null)
        setSelectedInboxPeerId(match ? normalizeUuid(match[1]) : null)
        setCurrentView('community')
      } else if (hash === '#organizer' || hash === '#organizer-dashboard') {
        setCurrentView('organizer')
      } else if (hash === '#my-registrations' || hash === '#registrations') {
        setCurrentView('my-registrations')
      } else if (hash === '#explore') {
        setCurrentView('explore')
      } else if (hash === '#hackathons' || hash === '#games' || hash === '#arena') {
        setCurrentView('hackathons')
      } else if (hash === '#home' || !hash || hash === '#about') {
        setCurrentView('landing')
      }
    }

    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [session])

  const resolvePostAuthRoute = useCallback(
    async (activeSession: Session, explicitTarget?: string) => {
      const target = explicitTarget || redirectAfterLoginRef.current
      setRedirectAfterLogin('')
      setIsPasswordRecovery(false)

      const userMeta = activeSession.user.user_metadata || {}
      const email = activeSession.user.email || ''
      const isOrganizerUser =
        userMeta.role === 'university' ||
        userMeta.is_university === true ||
        isInstitutionalDomain(email)

      if (isOrganizerUser && (target === 'organizer' || !target)) {
        window.location.hash = '#organizer'
        setCurrentView('organizer')
        return
      }

      try {
        const profile = await ensureProfileExists(activeSession.user)
        const isIncompleteProfile =
          !profile || !profile.full_name?.trim() || !profile.university?.trim()
        if (isIncompleteProfile) {
          setSelectedProfileId(activeSession.user.id)
          window.location.hash = '#profile'
          setCurrentView('profile')
          return
        }
      } catch {
        // Proceed gracefully if profile check fails transiently
      }

      if (target === 'community') {
        setSelectedInboxConversationId(null)
        setSelectedInboxPeerId(null)
        window.location.hash = '#community'
        setCurrentView('community')
      } else if (target === 'feed') {
        window.location.hash = '#feed'
        setCurrentView('feed')
      } else if (target === 'explore') {
        window.location.hash = '#explore'
        setCurrentView('explore')
      } else if (target === 'hackathons') {
        window.location.hash = '#hackathons'
        setCurrentView('hackathons')
      } else if (target === 'my-registrations') {
        window.location.hash = '#my-registrations'
        setCurrentView('my-registrations')
      } else if (target === 'profile') {
        setSelectedProfileId(activeSession.user.id)
        window.location.hash = '#profile'
        setCurrentView('profile')
      } else if (target === 'organizer') {
        window.location.hash = '#organizer'
        setCurrentView('organizer')
      } else if (target?.startsWith('hackathons/')) {
        const regMatch = target.match(/^hackathons\/([^/]+)\/register$/)
        const detMatch = target.match(/^hackathons\/([^/]+)/)
        if (regMatch) {
          setSelectedHackathonId(regMatch[1])
          window.location.hash = `#hackathons/${regMatch[1]}/register`
          setCurrentView('hackathon-register')
        } else if (detMatch) {
          setSelectedHackathonId(detMatch[1])
          window.location.hash = `#hackathons/${detMatch[1]}`
          setCurrentView('hackathon-details')
        } else {
          window.location.hash = '#home'
          setCurrentView('landing')
        }
      } else {
        window.location.hash = '#home'
        setCurrentView('landing')
      }
    },
    []
  )

  // Listen to Supabase auth session, refresh persistence, OAuth callbacks, and recovery links
  useEffect(() => {
    if (!supabase) return

    const searchParams = new URLSearchParams(window.location.search)
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const oauthError =
      searchParams.get('error_description') ||
      hashParams.get('error_description') ||
      searchParams.get('error') ||
      hashParams.get('error')

    if (oauthError) {
      console.warn('Authentication callback error:', oauthError)
      window.history.replaceState({}, document.title, window.location.pathname + '#login')
    }

    let active = true
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return
      const activeSess = data.session || null
      setSession(activeSess)
      setIsAuthChecking(false)

      const h = window.location.hash
      if (!activeSess) {
        if (h && h !== '#login' && h !== '#signup' && !h.includes('reset-password')) {
          if (h !== '#home' && h !== '#about') {
            setRedirectAfterLogin(h.replace(/^#/, ''))
          }
          window.history.replaceState({}, document.title, window.location.pathname + '#login')
          setCurrentView('login')
        }
      } else if (
        !isPasswordRecoveryRef.current &&
        (!h || h === '#login' || h === '#signup' || h.includes('access_token'))
      ) {
        void resolvePostAuthRoute(activeSess)
      }
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession)
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true)
        window.history.replaceState(
          {},
          document.title,
          window.location.pathname + '#reset-password'
        )
        setCurrentView('login')
        return
      }

      if (event === 'SIGNED_OUT') {
        setIsPasswordRecovery(false)
        setRedirectAfterLogin('')
        window.location.hash = '#login'
        setCurrentView('login')
        return
      }

      if (event === 'SIGNED_IN' && newSession) {
        if (
          window.location.hash.includes('access_token') ||
          window.location.search.includes('code=')
        ) {
          window.history.replaceState({}, document.title, window.location.pathname + '#home')
        }
        if (
          !isPasswordRecoveryRef.current &&
          (!window.location.hash ||
            window.location.hash.startsWith('#login') ||
            window.location.hash === '#signup' ||
            window.location.hash === '#home')
        ) {
          void resolvePostAuthRoute(newSession)
        }
      }
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [resolvePostAuthRoute])

  const navigateToLogin = (redirect?: string, email?: string) => {
    if (email) setPrefilledEmail(email)
    if (redirect) setRedirectAfterLogin(redirect)
    window.location.hash = '#login'
    setCurrentView('login')
  }

  const navigateToSignup = () => {
    window.location.hash = '#signup'
    setCurrentView('signup')
  }

  const navigateToHome = () => {
    window.location.hash = '#home'
    setCurrentView('landing')
  }

  const navigateToInbox = (peerId?: string) => {
    const validPeer = peerId ? normalizeUuid(peerId) : null
    setSelectedInboxConversationId(null)
    setSelectedInboxPeerId(validPeer)
    window.location.hash = validPeer ? `#community/${validPeer}` : '#community'
    setCurrentView('community')
  }

  const navigateToInboxConversation = (conversationId: string) => {
    const validConvId = normalizeUuid(conversationId)
    setSelectedInboxPeerId(null)
    setSelectedInboxConversationId(validConvId)
    window.location.hash = validConvId ? `#community/conv/${validConvId}` : '#community'
    setCurrentView('community')
  }

  const navigateToFeed = () => {
    window.location.hash = '#feed'
    setCurrentView('feed')
  }

  const navigateToCommunity = (prefill?: string) => {
    if (typeof prefill === 'string' && prefill.trim().length > 0) {
      setCommunityPrefill(prefill)
      navigateToFeed()
      return
    }
    navigateToInbox()
  }

  const navigateToExplore = () => {
    window.location.hash = '#explore'
    setCurrentView('explore')
  }

  const navigateToHackathons = () => {
    window.location.hash = '#hackathons'
    setCurrentView('hackathons')
  }

  const navigateToHackathonDetails = (id: string) => {
    setSelectedHackathonId(id)
    window.location.hash = `#hackathons/${id}`
    setCurrentView('hackathon-details')
  }

  const navigateToHackathonRegister = (id: string) => {
    setSelectedHackathonId(id)
    window.location.hash = `#hackathons/${id}/register`
    setCurrentView('hackathon-register')
  }

  const navigateToMyRegistrations = () => {
    window.location.hash = '#my-registrations'
    setCurrentView('my-registrations')
  }

  const navigateToProfile = (target?: string | { id?: string } | unknown) => {
    const validTargetId = normalizeUuid(target)

    if (validTargetId && (!session || validTargetId !== session.user.id)) {
      setSelectedProfileId(validTargetId)
      window.location.hash = `#profile/${validTargetId}`
      setCurrentView('profile')
    } else if (session?.user?.id) {
      setSelectedProfileId(session.user.id)
      window.location.hash = '#profile'
      setCurrentView('profile')
    } else {
      setSelectedProfileId(null)
      window.location.hash = '#profile'
      setCurrentView('profile')
    }
  }

  const navigateToOrganizer = () => {
    window.location.hash = '#organizer'
    setCurrentView('organizer')
  }

  const handleSignOut = async () => {
    if (!supabase) return
    await supabase.auth.signOut()
    setSession(null)
    setSelectedProfileId(null)
    setRedirectAfterLogin('')
    setIsPasswordRecovery(false)
    window.location.hash = '#login'
    setCurrentView('login')
  }

  const handleLoginSuccess = (target?: string) => {
    if (session) {
      void resolvePostAuthRoute(session, target)
      return
    }
    const dest = target || redirectAfterLogin
    setRedirectAfterLogin('')
    if (dest === 'community') {
      navigateToInbox()
    } else if (dest === 'feed') {
      navigateToFeed()
    } else if (dest === 'explore') {
      navigateToExplore()
    } else if (dest === 'hackathons') {
      navigateToHackathons()
    } else if (dest === 'my-registrations') {
      navigateToMyRegistrations()
    } else if (dest === 'profile') {
      navigateToProfile()
    } else if (dest === 'organizer') {
      navigateToOrganizer()
    } else {
      navigateToHome()
    }
  }

  // Strictly block protected application routes when unauthenticated
  const effectiveView = isAuthChecking
    ? 'auth-loading'
    : !session || isPasswordRecovery
      ? currentView === 'signup' && !isPasswordRecovery
        ? 'signup'
        : 'login'
      : currentView

  return (
    <div className="site-shell min-h-screen bg-[#E9E7D8] text-[#050505] flex flex-col w-full">
      {effectiveView === 'auth-loading' ? (
        <div className="min-h-[100dvh] w-full bg-[#E9E7D8] flex flex-col items-center justify-center p-6 text-center">
          <div className="h-12 w-12 rounded-2xl border-[2.5px] border-[#050505] bg-[#F5F04A] flex items-center justify-center shadow-[3px_3px_0_#050505] animate-pulse">
            <span className="display-font text-lg font-black text-[#050505]">H</span>
          </div>
          <p className="mt-3 text-xs font-extrabold uppercase tracking-widest text-[#050505]/70">
            Restoring session...
          </p>
        </div>
      ) : effectiveView === 'login' ? (
        <LoginScreen
          onBackToHome={navigateToHome}
          onNavigateToSignup={navigateToSignup}
          onNavigateToCommunity={() => navigateToCommunity()}
          onLoginSuccess={handleLoginSuccess}
          onAuthSuccess={(newSess, target) => void resolvePostAuthRoute(newSess, target)}
          redirectTarget={redirectAfterLogin}
          currentSession={session}
          onSessionChange={setSession}
          initialEmail={prefilledEmail}
          isPasswordRecovery={isPasswordRecovery}
          onModeHashSync={(mode) => {
            window.history.replaceState(
              {},
              document.title,
              window.location.pathname + (mode === 'signup' ? '#signup' : '#login')
            )
            setCurrentView(mode)
          }}
        />
      ) : effectiveView === 'signup' ? (
        <CreateAccountScreen
          onBackToHome={navigateToHome}
          onNavigateToLogin={(email) => navigateToLogin('', email)}
          onSessionChange={setSession}
          onAuthSuccess={(newSess, target) => void resolvePostAuthRoute(newSess, target)}
          currentSession={session}
          onModeHashSync={(mode) => {
            window.history.replaceState(
              {},
              document.title,
              window.location.pathname + (mode === 'signup' ? '#signup' : '#login')
            )
            setCurrentView(mode)
          }}
        />
      ) : effectiveView === 'community' ? (
        <CommunityInbox
          session={session}
          initialPeerId={selectedInboxPeerId}
          initialConversationId={selectedInboxConversationId}
          onClearInitialPeer={() => {
            setSelectedInboxPeerId(null)
            if (window.location.hash.startsWith('#community/') && !window.location.hash.startsWith('#community/conv/')) {
              window.history.replaceState(
                {},
                document.title,
                window.location.pathname + '#community'
              )
            }
          }}
          onClearInitialConversation={() => {
            setSelectedInboxConversationId(null)
            if (window.location.hash.startsWith('#community/conv/')) {
              window.history.replaceState(
                {},
                document.title,
                window.location.pathname + '#community'
              )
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
      ) : effectiveView === 'feed' ? (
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
      ) : effectiveView === 'explore' ? (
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
          onNavigateToLogin={() => navigateToLogin('explore')}
          onNavigateToSignup={navigateToSignup}
          onSignOut={handleSignOut}
          onOpenProfile={navigateToProfile}
          onSelectHackathon={(hackathon) => navigateToHackathonDetails(hackathon.id)}
        />
      ) : effectiveView === 'hackathons' ? (
        <CodingGamesArena
          session={session}
          onNavigateToHome={navigateToHome}
          onNavigateToCommunity={() => navigateToCommunity()}
          onNavigateToExplore={navigateToExplore}
          onNavigateToHackathons={navigateToHackathons}
          onNavigateToMyRegistrations={navigateToMyRegistrations}
          onNavigateToProfile={navigateToProfile}
          onNavigateToOrganizer={navigateToOrganizer}
          onNavigateToLogin={() => navigateToLogin('hackathons')}
          onNavigateToSignup={navigateToSignup}
          onSignOut={handleSignOut}
        />
      ) : effectiveView === 'hackathon-details' ? (
        <HackathonDetails
          hackathonId={selectedHackathonId}
          session={session}
          onNavigateBack={navigateToExplore}
          onNavigateToHome={navigateToHome}
          onNavigateToCommunity={navigateToCommunity}
          onNavigateToHackathons={navigateToHackathons}
          onNavigateToMyRegistrations={navigateToMyRegistrations}
          onNavigateToLogin={() => navigateToLogin(`hackathons/${selectedHackathonId}`)}
          onNavigateToSignup={navigateToSignup}
          onNavigateToRegister={navigateToHackathonRegister}
          onSignOut={handleSignOut}
          onOpenProfile={navigateToProfile}
        />
      ) : effectiveView === 'hackathon-register' ? (
        <HackathonRegistration
          hackathonId={selectedHackathonId}
          session={session}
          onNavigateBack={() => navigateToHackathonDetails(selectedHackathonId)}
          onNavigateToEventDetails={(id) => navigateToHackathonDetails(id)}
          onNavigateToHackathons={navigateToHackathons}
          onNavigateToCommunity={navigateToCommunity}
          onNavigateToMyRegistrations={navigateToMyRegistrations}
          onNavigateToLogin={() => navigateToLogin(`hackathons/${selectedHackathonId}/register`)}
          onNavigateToSignup={navigateToSignup}
          onNavigateToHome={navigateToHome}
          onSignOut={handleSignOut}
          onOpenProfile={navigateToProfile}
        />
      ) : effectiveView === 'my-registrations' ? (
        <MyRegistrations
          session={session}
          onNavigateToHome={navigateToHome}
          onNavigateToCommunity={navigateToCommunity}
          onNavigateToHackathons={navigateToHackathons}
          onNavigateToEventDetails={navigateToHackathonDetails}
          onNavigateToLogin={() => navigateToLogin('my-registrations')}
          onNavigateToSignup={navigateToSignup}
          onSignOut={handleSignOut}
          onOpenProfile={navigateToProfile}
        />
      ) : effectiveView === 'profile' ? (
        <StudentProfilePage
          userId={selectedProfileId}
          session={session}
          onNavigateToHome={navigateToHome}
          onNavigateToCommunity={navigateToCommunity}
          onNavigateToHackathons={navigateToHackathons}
          onNavigateToMyRegistrations={navigateToMyRegistrations}
          onNavigateToProfile={navigateToProfile}
          onNavigateToLogin={() => navigateToLogin('profile')}
          onNavigateToSignup={navigateToSignup}
          onSignOut={handleSignOut}
          onMessageStudent={(peerId) => navigateToInbox(peerId)}
        />
      ) : effectiveView === 'organizer' ? (
        <OrganizerDashboard
          session={session}
          onNavigateToHome={navigateToHome}
          onNavigateToCommunity={() => navigateToCommunity()}
          onNavigateToHackathons={navigateToHackathons}
          onNavigateToMyRegistrations={navigateToMyRegistrations}
          onNavigateToProfile={navigateToProfile}
          onNavigateToLogin={(redirect) => navigateToLogin(redirect || 'organizer')}
          onNavigateToSignup={navigateToSignup}
          onNavigateToEventDetails={navigateToHackathonDetails}
          onSignOut={handleSignOut}
        />
      ) : (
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
      )}

      {/* Global Student Profile Modal */}
      {selectedProfileId && (
        <StudentProfileModal
          userId={selectedProfileId}
          currentUserId={session?.user?.id}
          isOpen={isProfileModalOpen}
          onClose={() => {
            setIsProfileModalOpen(false)
            setSelectedProfileId(null)
          }}
        />
      )}
    </div>
  )
}

export default App
