import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase'

export type MyTrade = {
  id: string
  proposer_id: string
  receiver_id: string
  proposer_turn: number | null
  receiver_turn: number | null
  parent_trade_id: string | null
  status: 'pending' | 'accepted' | 'declined' | 'countered' | 'cancelled' | 'expired'
  terms: string | null
  created_at: string
}

/**
 * This player's own offers, sent and received, with their private terms.
 * The trades table is realtime but terms are not, so any change to the table
 * triggers a fresh read through pilfer_my_trades.
 */
export function useMyTrades(gameId: string | null, playerId: string | null, sessionToken: string | null) {
  const [trades, setTrades] = useState<MyTrade[]>([])

  const refresh = useCallback(async () => {
    if (!gameId || !playerId || !sessionToken) return
    const supabase = createClient()
    const { data } = await supabase.rpc('pilfer_my_trades', {
      p_game_id: gameId,
      p_player_id: playerId,
      p_session_token: sessionToken,
    })
    if (data) setTrades(data as MyTrade[])
  }, [gameId, playerId, sessionToken])

  useEffect(() => {
    if (!gameId || !playerId || !sessionToken) return
    const supabase = createClient()
    refresh()
    const channel = supabase
      .channel(`my-trades:${gameId}:${playerId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trades', filter: `game_id=eq.${gameId}` },
        () => { refresh() }
      )
      // Turn changes can expire offers without touching the trades table.
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'party_games', filter: `id=eq.${gameId}` },
        () => { refresh() }
      )
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [gameId, playerId, sessionToken, refresh])

  return { trades, refresh }
}
