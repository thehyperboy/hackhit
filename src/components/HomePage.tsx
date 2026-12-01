/**
 * HackhIt — Home & Landing Page Component
 *
 * Clean, centered editorial landing stage matching the HackhIt theme:
 * - Warm Ivory (#E9E7D8) background
 * - Ink Black (#050505) illustration, typography & borders
 * - Lemon Yellow (#F5F04A) accents & interactive states
 * - Shared TopNav bar + mobile-responsive hero centerpiece + primary CTAs
 */

import type { Session } from '@supabase/supabase-js'
import { Compass, Swords } from 'lucide-react'

import landingHeroArt from '../assets/landing-hero-art.png'
import { TopNav } from './TopNav'
import { BTN_BLACK, BTN_WHITE } from '../lib/buttonStyles'
import type { Hackathon } from '../types/hackathons'

export interface HomePageProps {
  hackathons?: Hackathon[]
  session?: Session | null
  onNavigateToHome: () => void
  onNavigateToCommunity: () => void
  onNavigateToExplore?: () => void
  onNavigateToHackathons: () => void
  onNavigateToHackathonDetails?: (id: string) => void
  onNavigateToHackathonRegister?: (id: string) => void
  onNavigateToMyRegistrations?: () => void
  onNavigateToProfile: () => void
  onNavigateToOrganizer?: () => void
  onNavigateToLogin: (redirect?: string) => void
  onNavigateToSignup: () => void
  onSignOut: () => void
}

export function HomePage({
  session,
  onNavigateToHome,
  onNavigateToCommunity,
  onNavigateToExplore,
  onNavigateToHackathons,
  onNavigateToMyRegistrations,
  onNavigateToProfile,
  onNavigateToOrganizer,
  onNavigateToLogin,
  onNavigateToSignup,
  onSignOut,
}: HomePageProps) {
  return (
    <div className="site-shell min-h-screen bg-[#E9E7D8] text-[#050505] flex flex-col w-full pb-20 md:pb-0">
      <TopNav
        currentView="landing"
        session={session}
        onNavigateToHome={onNavigateToHome}
        onNavigateToCommunity={onNavigateToCommunity}
        onNavigateToExplore={onNavigateToExplore}
        onNavigateToHackathons={onNavigateToHackathons}
        onNavigateToMyRegistrations={onNavigateToMyRegistrations}
        onNavigateToProfile={onNavigateToProfile}
        onNavigateToOrganizer={onNavigateToOrganizer}
        onNavigateToLogin={() => onNavigateToLogin()}
        onNavigateToSignup={onNavigateToSignup}
        onSignOut={onSignOut}
        onOpenProfile={onNavigateToProfile}
      />

      <main
        id="home"
        className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 flex flex-col items-center justify-center"
      >
        <section
          aria-label="HackhIt hero"
          className="w-full flex flex-col items-center text-center reveal"
        >
          {/* Illustrated Stacked HACKHIT Wordmark Centerpiece */}
          <div className="w-full max-w-[780px] xl:max-w-[840px] mx-auto">
            <img
              src={landingHeroArt}
              alt="HackhIt — Collegiate Hackathons & Coding Games Arena"
              className="w-full h-auto block mx-auto select-none object-contain"
            />
          </div>

          {/* Centered Editorial Tagline */}
          <p className="mt-5 sm:mt-6 text-sm sm:text-base md:text-lg font-medium tracking-tight text-[#050505]/85 max-w-xl mx-auto">
            Creating a bold arena for campus builders in all of us.
          </p>

          {/* Centered Dual Pill CTAs */}
          <div className="mt-6 sm:mt-7 flex flex-wrap items-center justify-center gap-3.5 reveal reveal-delay-1">
            <button
              type="button"
              onClick={() => {
                if (onNavigateToExplore) {
                  onNavigateToExplore()
                } else {
                  onNavigateToHackathons()
                }
              }}
              className={`inline-flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-full border-[2px] px-6 text-xs sm:text-sm font-extrabold tracking-tight shadow-[2.5px_2.5px_0_#050505] hover:-translate-y-0.5 hover:shadow-[3.5px_3.5px_0_#050505] active:translate-y-0 transition-all ${BTN_WHITE}`}
            >
              <Compass size={16} />
              <span>Explore Hackathons</span>
            </button>

            <button
              type="button"
              onClick={onNavigateToHackathons}
              className={`inline-flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-full border-[2px] px-7 text-xs sm:text-sm font-black tracking-tight shadow-[2.5px_2.5px_0_#050505] hover:-translate-y-0.5 hover:shadow-[3.5px_3.5px_0_#050505] active:translate-y-0 transition-all ${BTN_BLACK}`}
            >
              <Swords size={16} />
              <span>Play Now!</span>
            </button>
          </div>
        </section>
      </main>
    </div>
  )
}
