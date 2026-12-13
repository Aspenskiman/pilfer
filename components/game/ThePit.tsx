'use client'

import { useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase'
import type { PartyGame, Player } from '@/types'
import type { MyTrade } from '@/hooks/useMyTrades'
import { Avatar } from '@/components/brand/Avatar'
import { MAX_TRADE_TERMS_LENGTH, TRADE_OFFERS, buzz, canTrade, ordinal, turnsAway } from '@/lib/trades'

type Draft = { receiverId: string; parentId: string | null }

/**
 * The Pit: swap your pick with anyone who still has one, at any point in the game.
 * Offers are private between the two players until a deal closes.
 */
export function ThePit({
  game,
  players,
  me,
  sessionToken,
  trades,
  refresh,
  onError,
}: {
  game: PartyGame
  players: Player[]
  me: Player
  sessionToken: string | null
  trades: MyTrade[]
  refresh: () => void
  onError: (msg: string) => void
}) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)

  const iCanTrade = canTrade(game, me)
  const away = turnsAway(players, me)
  const nameOf = (id: string) => players.find((p) => p.id === id)?.display_name ?? 'Someone'

  const incoming = trades.filter((t) => t.status === 'pending' && t.receiver_id === me.id)
  const outgoing = trades.filter((t) => t.status === 'pending' && t.proposer_id === me.id)
  const busyWith = new Set([...incoming.map((t) => t.proposer_id), ...outgoing.map((t) => t.receiver_id)])
  const partners = players
    .filter((p) => p.id !== me.id && canTrade(game, p))
    .sort((a, b) => (a.turn_order ?? 0) - (b.turn_order ?? 0))
  // Tell the player what happened to the last offer they sent, if it fell through.
  const lastSent = trades.find((t) => t.proposer_id === me.id)
  const recentAnswers = lastSent && (lastSent.status === 'declined' || lastSent.status === 'expired') ? [lastSent] : []

  // Buzz when a new offer lands.
  const seen = useRef<Set<string>>(new Set())
  useEffect(() => {
    let fresh = false
    for (const t of incoming) {
      if (!seen.current.has(t.id)) {
        seen.current.add(t.id)
        fresh = true
      }
    }
    if (fresh) buzz([80, 60, 80])
  }, [incoming])

  async function call(fn: string, args: Record<string, unknown>) {
    setBusy(true)
    const supabase = createClient()
    const { data, error } = await supabase.rpc(fn, {
      p_game_id: game.id,
      p_player_id: me.id,
      p_session_token: sessionToken,
      ...args,
    })
    setBusy(false)
    refresh()
    if (error || !data?.success) {
      onError(data?.error ?? 'Something went wrong')
      return false
    }
    return true
  }

  async function sendOffer(terms: string) {
    if (!draft) return
    const ok = await call('pilfer_propose_trade', {
      p_receiver_id: draft.receiverId,
      p_terms: terms,
      p_parent_trade_id: draft.parentId,
    })
    if (ok) {
      setDraft(null)
      setCustom('')
      buzz(40)
    }
  }

  return (
    <div className="space-y-4">
      {/* Where you stand */}
      <div className="rounded-2xl border-[3px] border-ink bg-mint px-4 py-3 text-ink">
        {me.turn_taken ? (
          <p className="font-extrabold">You&apos;ve used your pick. Sit back and watch the deals.</p>
        ) : game.current_turn_player_id === me.id ? (
          <p className="font-extrabold">You&apos;re up. Make your move first.</p>
        ) : (
          <>
            <p className="pf-display text-3xl leading-none">
              You pick {me.turn_order != null ? ordinal(me.turn_order) : '?'}
            </p>
            <p className="mt-1 text-sm font-bold text-ink/75">
              {away === 0 ? 'You are on deck.' : `${away} ${away === 1 ? 'person goes' : 'people go'} before you.`}{' '}
              Later picks see more gifts. Earlier picks get first grab.
            </p>
          </>
        )}
      </div>

      {/* Offers waiting on you */}
      {incoming.map((t) => (
        <div key={t.id} className="pf-pop rounded-2xl border-[3px] border-loot bg-alley p-4">
          <p className="text-xs font-extrabold text-loot">{t.parent_trade_id ? 'Counteroffer' : 'Offer for your pick'}</p>
          <p className="mt-1 font-extrabold text-tusk">
            {nameOf(t.proposer_id)} wants your {t.receiver_turn != null ? ordinal(t.receiver_turn) : ''} pick
            and gives you their {t.proposer_turn != null ? ordinal(t.proposer_turn) : ''}.
          </p>
          <p className="mt-1 text-lg font-bold text-tusk">They offer: {t.terms}</p>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <button
              disabled={busy}
              onClick={() => call('pilfer_respond_trade', { p_trade_id: t.id, p_accept: true })}
              className="pf-btn pf-btn-sm pf-btn-loot"
            >
              Deal
            </button>
            <button
              disabled={busy}
              onClick={() => setDraft({ receiverId: t.proposer_id, parentId: t.id })}
              className="pf-btn pf-btn-sm pf-btn-tusk"
            >
              Counter
            </button>
            <button
              disabled={busy}
              onClick={() => call('pilfer_respond_trade', { p_trade_id: t.id, p_accept: false })}
              className="pf-btn pf-btn-sm pf-btn-plain"
            >
              No thanks
            </button>
          </div>
        </div>
      ))}

      {/* Offers you've sent */}
      {outgoing.map((t) => (
        <div key={t.id} className="flex items-center justify-between gap-3 rounded-2xl border-2 border-tusk/20 bg-midnight px-4 py-3">
          <p className="min-w-0 text-sm font-bold text-tusk/80">
            Waiting on {nameOf(t.receiver_id)} for their {t.receiver_turn != null ? ordinal(t.receiver_turn) : ''} pick.
            <span className="block truncate text-tusk/60">You offered: {t.terms}</span>
          </p>
          <button
            disabled={busy}
            onClick={() => call('pilfer_cancel_trade', { p_trade_id: t.id })}
            className="pf-btn pf-btn-sm pf-btn-ghost shrink-0"
          >
            Take back
          </button>
        </div>
      ))}

      {recentAnswers.map((t) => (
        <p key={t.id} className="text-center text-sm font-bold text-tusk/55">
          {t.status === 'declined'
            ? `${nameOf(t.receiver_id)} said no thanks to ${t.terms?.toLowerCase()}.`
            : `Your offer to ${nameOf(t.receiver_id)} ran out when the picks moved.`}
        </p>
      ))}

      {/* Who you can trade with */}
      {iCanTrade && (
        <div>
          <h3 className="mb-2 text-sm font-extrabold text-tusk/60">Make an offer</h3>
          {partners.length === 0 ? (
            <p className="text-sm font-medium text-tusk/50">Nobody else has a pick left to trade.</p>
          ) : (
            <ul className="space-y-2">
              {partners.map((p) => (
                <li key={p.id}>
                  <button
                    disabled={busy || busyWith.has(p.id)}
                    onClick={() => setDraft({ receiverId: p.id, parentId: null })}
                    className="flex w-full items-center gap-3 rounded-2xl border-2 border-tusk/15 bg-alley px-3 py-2.5 text-left active:scale-[0.98] transition-transform disabled:opacity-50"
                  >
                    <Avatar name={p.display_name} size={34} />
                    <span className="min-w-0 flex-1 truncate font-extrabold text-tusk">{p.display_name}</span>
                    <span className="pf-chip pf-chip-quiet shrink-0">
                      {p.turn_order != null ? `${ordinal(p.turn_order)} pick` : ''}
                    </span>
                    <span className="shrink-0 text-sm font-extrabold text-loot">
                      {busyWith.has(p.id) ? 'In talks' : 'Offer'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Offer sheet */}
      {draft && (
        <>
          <div className="fixed inset-0 z-40 bg-black/60" onClick={() => setDraft(null)} />
          <div className="pf-pop fixed inset-x-0 bottom-0 z-50 max-h-[80vh] overflow-y-auto rounded-t-3xl border-x-[3px] border-t-[3px] border-ink bg-tusk p-4 text-ink">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="pf-display text-2xl">
                {draft.parentId ? 'Counter' : 'Offer'} {nameOf(draft.receiverId)}
              </h2>
              <button
                onClick={() => setDraft(null)}
                aria-label="Close"
                className="flex h-10 w-10 items-center justify-center rounded-full border-[2.5px] border-ink bg-white text-lg font-bold"
              >
                ✕
              </button>
            </div>
            <p className="mb-3 text-sm font-bold text-ink/70">
              Swap your {me.turn_order != null ? ordinal(me.turn_order) : ''} pick for their{' '}
              {(() => {
                const them = players.find((p) => p.id === draft.receiverId)
                return them?.turn_order != null ? ordinal(them.turn_order) : ''
              })()}
              . What are you giving them?
            </p>
            <div className="grid grid-cols-2 gap-2">
              {TRADE_OFFERS.map((o) => (
                <button
                  key={o.text}
                  disabled={busy}
                  onClick={() => sendOffer(`${o.emoji} ${o.text}`)}
                  className="flex min-h-14 items-center gap-2 rounded-2xl border-[2.5px] border-ink bg-white px-3 text-left font-extrabold active:bg-loot"
                >
                  <span className="text-2xl" aria-hidden="true">{o.emoji}</span>
                  <span className="text-sm leading-tight">{o.text}</span>
                </button>
              ))}
            </div>
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (custom.trim()) sendOffer(custom.trim())
              }}
            >
              <input
                value={custom}
                onChange={(e) => setCustom(e.target.value.slice(0, MAX_TRADE_TERMS_LENGTH))}
                placeholder="Or name your price…"
                className="min-h-12 min-w-0 flex-1 rounded-2xl border-[2.5px] border-ink bg-white px-3 font-bold"
              />
              <button type="submit" disabled={busy || !custom.trim()} className="pf-btn pf-btn-sm pf-btn-red shrink-0">
                Send
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  )
}
