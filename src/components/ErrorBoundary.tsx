/**
 * HackhIt — Global & Route Error Boundary
 *
 * Prevents unexpected React render or lifecycle exceptions from leaving a blank
 * ivory screen. Displays a branded recovery UI with Reload, Home, and Sign Out
 * actions while logging full details to the browser console.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, Home, LogOut, RefreshCw } from 'lucide-react'

interface ErrorBoundaryProps {
  children: ReactNode
  onNavigateHome?: () => void
  onSignOut?: () => void
}

interface ErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering error occurred.',
    }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[HackhIt] Caught UI runtime error:', error, errorInfo)
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children
    }

    return (
      <div
        role="alert"
        className="min-h-[100dvh] w-full bg-[#E9E7D8] text-[#050505] flex items-center justify-center p-6"
      >
        <div className="w-full max-w-lg rounded-[28px] border-[2.5px] border-[#050505] bg-[#fffef8] p-8 text-center shadow-[6px_6px_0_#050505] space-y-5">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border-[2.5px] border-[#050505] bg-[#F5F04A] text-[#050505] shadow-[3px_3px_0_#050505]">
            <AlertTriangle size={28} />
          </div>

          <div className="space-y-2">
            <h1 className="display-font text-2xl sm:text-3xl uppercase tracking-tight text-[#050505]">
              Something Went Wrong
            </h1>
            <p className="text-xs sm:text-sm font-medium text-[#050505]/75 leading-relaxed">
              We hit an unexpected issue loading this view. Your session is safe — try reloading or returning Home.
            </p>
            {this.state.errorMessage && (
              <p className="mt-2 rounded-xl border-[1.5px] border-[#050505]/30 bg-[#E9E7D8]/70 px-3 py-2 text-xs font-bold text-[#050505] break-words">
                {this.state.errorMessage}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full border-[2.5px] border-[#050505] bg-[#F5F04A] px-5 text-xs font-extrabold text-[#050505] shadow-[3px_3px_0_#050505] hover:-translate-y-0.5 transition-all"
            >
              <RefreshCw size={14} />
              <span>Reload Page</span>
            </button>

            {this.props.onNavigateHome && (
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, errorMessage: '' })
                  this.props.onNavigateHome?.()
                }}
                className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full border-[2.5px] border-[#050505] bg-[#E9E7D8] px-5 text-xs font-extrabold text-[#050505] shadow-[3px_3px_0_#050505] hover:bg-[#F5F04A] transition-all"
              >
                <Home size={14} />
                <span>Go Home</span>
              </button>
            )}

            {this.props.onSignOut && (
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, errorMessage: '' })
                  this.props.onSignOut?.()
                }}
                className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full border-[2.5px] border-[#050505] bg-[#FFFFFF] px-5 text-xs font-extrabold text-[#050505] shadow-[3px_3px_0_#050505] hover:bg-[#F5F04A] transition-all"
              >
                <LogOut size={14} />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }
}
