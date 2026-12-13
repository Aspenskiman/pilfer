import type { FeedEvent, PartyGame, Player } from '@/types'

/** Quick offers on the trade sheet. Players can also type their own. */
export const TRADE_OFFERS = [
  { emoji: '☕', text: 'A coffee' },
  { emoji: '🍕', text: 'Lunch on me' },
  { emoji: '🍪', text: 'Homemade cookies' },
  { emoji: '💵', text: 'Five bucks' },
  { emoji: '🤝', text: 'I owe you one' },
  { emoji: '🎤', text: 'I sing at the next party' },
] as const

export const MAX_TRADE_TERMS_LENGTH = 60

/** The database writes accepted trades into the feed starting with this. */
export const TRADE_ALERT_PREFIX = 'TRADE ALERT!'

export type FeedKind = 'trade' | 'lock' | 'steal' | 'open' | 'other'

/**
 * What a narrative feed line is about. Order matters: a lock message also
 * contains "stolen", and a trade's terms are free text that could say anything.
 */
export function feedKind(event: Pick<FeedEvent, 'event_type' | 'content'> | undefined): FeedKind {
  const c = event?.content ?? ''
  if (!event || event.event_type !== 'narrative') return 'other'
  if (c.startsWith(TRADE_ALERT_PREFIX)) return 'trade'
  if (c.includes('locked forever')) return 'lock'
  if (c.includes(' stole ')) return 'steal'
  if (c.includes(' opened ')) return 'open'
  return 'other'
}

/** Mirrors pilfer_trade_block in the database: who can still swap picks. */
export function canTrade(game: Pick<PartyGame, 'status' | 'current_turn_player_id'> | null, player: Player | null): boolean {
  return (
    !!game &&
    !!player &&
    game.status === 'active' &&
    player.role === 'participant' &&
    player.turn_order != null &&
    !player.turn_taken &&
    game.current_turn_player_id !== player.id
  )
}

/** How many players still have to go before this one. */
export function turnsAway(players: Player[], player: Player | null): number | null {
  if (!player || player.turn_order == null || player.turn_taken) return null
  return players.filter(
    (p) => p.role === 'participant' && !p.turn_taken && p.turn_order != null && p.turn_order < player.turn_order!
  ).length
}

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}

/** Short buzz on phones that support it. Silently does nothing elsewhere. */
export function buzz(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    // not supported
  }
}
