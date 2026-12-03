/**
 * HackhIt — Messages-Scoped Button System
 *
 * Implements the unified HackhIt brutalist button system exclusively for
 * CommunityInbox and its direct child components without altering global
 * tokens in src/lib/buttonStyles.ts or src/index.css:
 * - 2.5px #050505 border, 3px #050505 hard offset shadow
 * - 40px fixed height (h-10), pill radius (rounded-full) or 12px for icon-only
 * - Primary: #f6f04a bg, #050505 text & icon
 * - Secondary: #E9E7D8 ivory bg, #050505 text & icon
 * - Selected: #050505 bg, #f6f04a text & icon (reserved for selected state only)
 * - Hover lift, active press, visible focus ring, beige muted disabled state
 */

const MSG_BTN_INTERACTIVE_BASE =
  'inline-flex items-center justify-center gap-1.5 border-[2.5px] border-[#050505] font-extrabold text-xs leading-none whitespace-nowrap select-none cursor-pointer transition-all duration-150 shadow-[3px_3px_0_#050505] hover:-translate-y-0.5 hover:shadow-[4px_4px_0_#050505] active:translate-x-0.5 active:translate-y-0.5 active:shadow-[1px_1px_0_#050505] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#050505] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f6f04a] disabled:bg-[#E2DFD0] disabled:text-[#050505]/45 disabled:border-[#050505]/40 disabled:shadow-none disabled:translate-x-0 disabled:translate-y-0 disabled:cursor-not-allowed'

export const MSG_BTN_PRIMARY_PILL =
  `${MSG_BTN_INTERACTIVE_BASE} h-10 rounded-full px-4 bg-[#f6f04a] text-[#050505] hover:bg-[#f6f04a] hover:text-[#050505]`

export const MSG_BTN_SECONDARY_PILL =
  `${MSG_BTN_INTERACTIVE_BASE} h-10 rounded-full px-4 bg-[#E9E7D8] text-[#050505] hover:bg-[#f6f04a] hover:text-[#050505]`

export const MSG_BTN_SELECTED_PILL =
  `${MSG_BTN_INTERACTIVE_BASE} h-10 rounded-full px-4 bg-[#050505] text-[#f6f04a] hover:bg-[#050505] hover:text-[#f6f04a]`

export const MSG_BTN_PRIMARY_ICON =
  `${MSG_BTN_INTERACTIVE_BASE} h-10 w-10 rounded-[12px] p-0 shrink-0 bg-[#f6f04a] text-[#050505] hover:bg-[#f6f04a] hover:text-[#050505]`

export const MSG_BTN_SECONDARY_ICON =
  `${MSG_BTN_INTERACTIVE_BASE} h-10 w-10 rounded-[12px] p-0 shrink-0 bg-[#E9E7D8] text-[#050505] hover:bg-[#f6f04a] hover:text-[#050505]`
