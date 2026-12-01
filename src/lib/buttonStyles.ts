/**
 * HackhIt — Shared Button & Interactive Control Color Tokens
 *
 * Centralizes the official HackhIt palette rules:
 * - Primary Yellow: #F5F04A bg, #050505 text/icons/border (hover -> #050505 bg, #F5F04A text/icons)
 * - Black: #050505 bg, #F5F04A text/icons, #050505 border (hover -> #F5F04A bg, #050505 text/icons)
 * - Ivory / White: #E9E7D8 or #FFFFFF bg, #050505 text/icons/border (hover -> #F5F04A bg, #050505 text/icons)
 * - Outlined: transparent or ivory bg, #050505 text/icons/border
 */

export const BTN_YELLOW =
  'border-[#050505] bg-[#F5F04A] text-[#050505] hover:bg-[#050505] hover:text-[#F5F04A] disabled:opacity-55 disabled:hover:bg-[#F5F04A] disabled:hover:text-[#050505]'

export const BTN_BLACK =
  'border-[#050505] bg-[#050505] text-[#F5F04A] hover:bg-[#F5F04A] hover:text-[#050505] disabled:opacity-55 disabled:hover:bg-[#050505] disabled:hover:text-[#F5F04A]'

export const BTN_WHITE =
  'border-[#050505] bg-white text-[#050505] hover:bg-[#F5F04A] hover:text-[#050505] disabled:opacity-55 disabled:hover:bg-white'

export const BTN_IVORY =
  'border-[#050505] bg-[#E9E7D8] text-[#050505] hover:bg-[#F5F04A] hover:text-[#050505] disabled:opacity-55 disabled:hover:bg-[#E9E7D8]'

export const FILTER_PILL_BLACK_ACTIVE =
  'border-[#050505] bg-[#050505] text-[#F5F04A] shadow-[2px_2px_0_#050505]'

export const FILTER_PILL_IDLE =
  'border-[#050505] bg-white text-[#050505] hover:bg-[#F5F04A]'

export const FILTER_PILL_YELLOW_ACTIVE =
  'border-[#050505] bg-[#F5F04A] text-[#050505] shadow-[1.5px_1.5px_0_#050505]'
