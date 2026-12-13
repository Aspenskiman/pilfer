'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useReducer, useState } from 'react'
import { Announcement } from '@/components/brand/Announcement'
import { Avatar } from '@/components/brand/Avatar'
import { Confetti } from '@/components/brand/Confetti'
import { GiftBox } from '@/components/brand/GiftBox'
import { PageShell, TopBar } from '@/components/brand/Shell'

/**
 * A complete game of Pilfer against four computer players, running entirely in
 * the browser. Nothing is saved and no account is needed. The rules match the
 * real game: open or steal, a revenge turn for whoever was robbed, no stealing
 * a gift straight back, a lock on the third steal, and trading picks with
 * anyone who hasn't gone yet, at any point in the game.
 */

const MAX_STEALS = 3
const YOU = 'you'

type Player = { id: string; name: string; bot: boolean }
type Gift = {
  id: string
  name: string
  src: string
  wrap: number
  opened: boolean
  holder: string | null
  steals: number
  locked: boolean
}
type Shout = { kind: 'steal' | 'lock' | 'trade'; text: string }
type FeedItem = { id: number; text: string; tone: 'open' | 'steal' | 'lock' | 'trade' }
type Offer = { bot: string; terms: string }
type State = {
  phase: 'intro' | 'playing' | 'done'
  players: Player[]
  gifts: Gift[]
  turnIdx: number // position in the main turn order
  current: string // whose move it is right now (may be a revenge turn)
  revenge: boolean
  blocked: { giftId: string; playerId: string } | null // no stealing straight back
  chain: number // steals in a row since the last open
  feed: FeedItem[]
  shout: (Shout & { id: number }) | null
  newest: string | null // gift that was just opened or just moved
  tick: number
  sent: Offer | null // your offer, waiting on a bot
  incoming: Offer | null // a bot's offer, waiting on you
  botOffered: boolean // bots make one offer per game
  deals: number
}
type Action =
  | { type: 'start' }
  | { type: 'open'; giftId: string }
  | { type: 'steal'; giftId: string }
  | { type: 'bot'; roll: number; pick: number }
  | { type: 'clearShout'; id: number }
  | { type: 'offer'; bot: string; terms: string }
  | { type: 'botAnswer'; roll: number }
  | { type: 'botOffer'; pick: number; terms: string }
  | { type: 'answer'; accept: boolean }

const PLAYERS: Player[] = [
  { id: 'maya', name: 'Maya', bot: true },
  { id: 'dan', name: 'Dan', bot: true },
  { id: YOU, name: 'You', bot: false },
  { id: 'priya', name: 'Priya', bot: true },
  { id: 'sam', name: 'Sam', bot: true },
]

const PRIZES: Omit<Gift, 'opened' | 'holder' | 'steals' | 'locked' | 'wrap'>[] = [
  { id: 'fryer', name: 'Air fryer', src: '/art/prize-fryer.webp' },
  { id: 'slippers', name: 'Llama slippers', src: '/art/prize-slippers.webp' },
  { id: 'sauce', name: 'Hot sauce set', src: '/art/prize-sauce.webp' },
  { id: 'mic', name: 'Karaoke mic', src: '/art/prize-mic.webp' },
  { id: 'plush', name: 'Burglar elephant plush', src: '/pilfer-logo.png' },
]

function freshState(phase: State['phase']): State {
  return {
    phase,
    players: PLAYERS,
    gifts: PRIZES.map((p, i) => ({ ...p, wrap: i, opened: false, holder: null, steals: 0, locked: false })),
    turnIdx: 0,
    current: PLAYERS[0].id,
    revenge: false,
    blocked: null,
    chain: 0,
    feed: [],
    shout: null,
    newest: null,
    tick: 0,
    sent: null,
    incoming: null,
    botOffered: false,
    deals: 0,
  }
}

/** What you can offer a bot for their pick, and how tempting each one is. */
const DEMO_OFFERS = [
  { terms: '☕ A coffee', appeal: 0.35 },
  { terms: '🍕 Lunch on me', appeal: 0.6 },
  { terms: '🍪 Homemade cookies', appeal: 0.5 },
  { terms: '🤝 I owe you one', appeal: 0.2 },
] as const

const pickOf = (s: State, id: string) => s.players.findIndex((p) => p.id === id) + 1

/** Still holding a pick: hasn't had a turn yet and isn't the one moving right now. */
function canTrade(s: State, id: string): boolean {
  const idx = s.players.findIndex((p) => p.id === id)
  return (
    s.phase === 'playing' &&
    idx >= s.turnIdx &&
    id !== s.current &&
    !s.gifts.some((g) => g.holder === id)
  )
}

/** Drop offers that no longer make sense because someone's turn came up. */
function tidyOffers(s: State): State {
  const sent = s.sent && canTrade(s, YOU) && canTrade(s, s.sent.bot) ? s.sent : null
  const incoming = s.incoming && canTrade(s, YOU) && canTrade(s, s.incoming.bot) ? s.incoming : null
  return sent === s.sent && incoming === s.incoming ? s : { ...s, sent, incoming }
}

function doTrade(s: State, bot: string, terms: string): State {
  const a = s.players.findIndex((p) => p.id === YOU)
  const b = s.players.findIndex((p) => p.id === bot)
  if (a < 0 || b < 0 || !canTrade(s, YOU) || !canTrade(s, bot)) return { ...s, sent: null, incoming: null }
  const players = [...s.players]
  ;[players[a], players[b]] = [players[b], players[a]]
  const text = `You take pick ${b + 1} and ${nameOf(s, bot)} takes pick ${a + 1}. The price: ${terms.toLowerCase()}.`
  return {
    ...s,
    players,
    sent: null,
    incoming: null,
    deals: s.deals + 1,
    shout: { id: s.tick, kind: 'trade', text },
    feed: pushFeed(s, `Trade: you and ${nameOf(s, bot)} swapped picks`, 'trade'),
    tick: s.tick + 1,
  }
}

const nameOf = (s: State, id: string) => s.players.find((p) => p.id === id)?.name ?? ''
const subject = (s: State, id: string) => (id === YOU ? 'You' : nameOf(s, id))
const object = (s: State, id: string) => (id === YOU ? 'you' : nameOf(s, id))

/** Gifts the given player may steal right now. */
function stealable(s: State, playerId: string): Gift[] {
  return s.gifts.filter(
    (g) =>
      g.opened &&
      !g.locked &&
      g.holder !== playerId &&
      !(s.blocked && s.blocked.giftId === g.id && s.blocked.playerId === playerId)
  )
}

function pushFeed(s: State, text: string, tone: FeedItem['tone']): FeedItem[] {
  return [{ id: s.tick, text, tone }, ...s.feed].slice(0, 5)
}

function doOpen(s: State, giftId: string): State {
  const gift = s.gifts.find((g) => g.id === giftId)
  if (!gift || gift.opened) return s
  const gifts = s.gifts.map((g) => (g.id === giftId ? { ...g, opened: true, holder: s.current } : g))
  const feed = pushFeed(s, `${subject(s, s.current)} opened the ${gift.name.toLowerCase()}`, 'open')
  const tick = s.tick + 1
  // Opening ends the chain. The game is over once every gift is open.
  if (gifts.every((g) => g.opened)) {
    return { ...s, gifts, feed, tick, phase: 'done', blocked: null, revenge: false, newest: giftId, chain: 0 }
  }
  const turnIdx = s.revenge ? s.turnIdx : s.turnIdx + 1
  // After a chain, play returns to the next person in order who has no gift yet.
  let idx = turnIdx
  while (idx < s.players.length && gifts.some((g) => g.holder === s.players[idx].id)) idx++
  const next = s.players[Math.min(idx, s.players.length - 1)]
  return { ...s, gifts, feed, tick, turnIdx: idx, current: next.id, revenge: false, blocked: null, newest: giftId, chain: 0 }
}

function doSteal(s: State, giftId: string): State {
  const gift = s.gifts.find((g) => g.id === giftId)
  if (!gift || !gift.holder || !stealable(s, s.current).some((g) => g.id === giftId)) return s
  const victim = gift.holder
  const steals = gift.steals + 1
  const locked = steals >= MAX_STEALS
  const gifts = s.gifts.map((g) => (g.id === giftId ? { ...g, holder: s.current, steals, locked } : g))
  const what = gift.name.toLowerCase()
  const stealText = `${subject(s, s.current)} stole the ${what} from ${object(s, victim)}`
  let feed = pushFeed(s, stealText, 'steal')
  if (locked) feed = [{ id: s.tick + 0.5, text: `The ${what} is locked`, tone: 'lock' as const }, ...feed].slice(0, 5)
  const shout: State['shout'] = locked
    ? { id: s.tick, kind: 'lock', text: `Third steal. The ${what} stays with ${object(s, s.current)}.` }
    : { id: s.tick, kind: 'steal', text: stealText }
  // Whoever was robbed moves next, and may not take the same gift straight back.
  const turnIdx = s.revenge ? s.turnIdx : s.turnIdx + 1
  return {
    ...s,
    gifts,
    feed,
    shout,
    tick: s.tick + 1,
    turnIdx,
    current: victim,
    revenge: true,
    blocked: { giftId, playerId: victim },
    newest: giftId,
    chain: s.chain + 1,
  }
}

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'start':
      return freshState('playing')
    case 'clearShout':
      return s.shout && s.shout.id === a.id ? { ...s, shout: null } : s
    case 'open':
      return s.phase === 'playing' && s.current === YOU ? tidyOffers(doOpen(s, a.giftId)) : s
    case 'steal':
      return s.phase === 'playing' && s.current === YOU ? tidyOffers(doSteal(s, a.giftId)) : s
    case 'offer':
      return canTrade(s, YOU) && canTrade(s, a.bot) && !s.sent ? { ...s, sent: { bot: a.bot, terms: a.terms } } : s
    case 'botAnswer': {
      if (!s.sent) return s
      const appeal = DEMO_OFFERS.find((o) => o.terms === s.sent!.terms)?.appeal ?? 0.4
      // Bots know a later pick is worth more, so they ask more to give one up.
      const theyGoLater = pickOf(s, s.sent.bot) > pickOf(s, YOU)
      const yes = a.roll < appeal - (theyGoLater ? 0.15 : -0.25)
      if (yes) return doTrade(s, s.sent.bot, s.sent.terms)
      return {
        ...s,
        sent: null,
        feed: pushFeed(s, `${nameOf(s, s.sent.bot)} turned down ${s.sent.terms.toLowerCase()}`, 'trade'),
        tick: s.tick + 1,
      }
    }
    case 'botOffer': {
      if (s.botOffered || s.incoming || !canTrade(s, YOU)) return s
      const bots = s.players.filter((p) => p.bot && canTrade(s, p.id))
      if (!bots.length) return s
      const bot = bots[Math.floor(a.pick * bots.length)]
      return { ...s, botOffered: true, incoming: { bot: bot.id, terms: a.terms } }
    }
    case 'answer':
      if (!s.incoming) return s
      return a.accept
        ? doTrade(s, s.incoming.bot, s.incoming.terms)
        : {
            ...s,
            incoming: null,
            feed: pushFeed(s, `You turned down ${nameOf(s, s.incoming.bot)}`, 'trade'),
            tick: s.tick + 1,
          }
    case 'bot': {
      if (s.phase !== 'playing' || s.current === YOU) return s
      const targets = stealable(s, s.current)
      const wrapped = s.gifts.filter((g) => !g.opened)
      // Bots like to steal, like stealing from you even more, and get bored of long chains.
      const yours = targets.filter((g) => g.holder === YOU)
      const wantsSteal = targets.length > 0 && s.chain < 3 && a.roll < (yours.length ? 0.65 : 0.45)
      if (wantsSteal || wrapped.length === 0) {
        const pool = yours.length && a.roll < 0.4 ? yours : targets
        if (pool.length) return tidyOffers(doSteal(s, pool[Math.floor(a.pick * pool.length)].id))
      }
      return wrapped.length ? tidyOffers(doOpen(s, wrapped[Math.floor(a.pick * wrapped.length)].id)) : s
    }
  }
}

export function DemoGame() {
  const [s, dispatch] = useReducer(reducer, 'intro' as const, freshState)
  const [picking, setPicking] = useState<'open' | 'steal' | null>(null)

  const myTurn = s.phase === 'playing' && s.current === YOU && !s.shout
  const shoutId = s.shout?.id

  // Announcements clear themselves.
  useEffect(() => {
    if (shoutId == null) return
    const t = setTimeout(() => dispatch({ type: 'clearShout', id: shoutId }), 2000)
    return () => clearTimeout(t)
  }, [shoutId])

  // Bots take a moment to think, and wait for any announcement to finish.
  useEffect(() => {
    if (s.phase !== 'playing' || s.current === YOU || s.shout) return
    const t = setTimeout(() => dispatch({ type: 'bot', roll: Math.random(), pick: Math.random() }), 1500)
    return () => clearTimeout(t)
  }, [s.phase, s.current, s.shout, s.tick])

  // A bot answers your offer after a moment of thought.
  const sentKey = s.sent ? `${s.sent.bot}:${s.sent.terms}` : null
  useEffect(() => {
    if (!sentKey) return
    const t = setTimeout(() => dispatch({ type: 'botAnswer', roll: Math.random() }), 1400)
    return () => clearTimeout(t)
  }, [sentKey])

  // Once per game, a bot tries to buy your pick.
  useEffect(() => {
    if (s.phase !== 'playing' || s.botOffered || s.turnIdx < 1 || s.current === YOU) return
    const t = setTimeout(() => {
      const terms = DEMO_OFFERS[Math.floor(Math.random() * DEMO_OFFERS.length)].terms
      dispatch({ type: 'botOffer', pick: Math.random(), terms })
    }, 1200)
    return () => clearTimeout(t)
  }, [s.phase, s.botOffered, s.turnIdx, s.current])

  const iCanTrade = canTrade(s, YOU)
  const tradePartners = s.players.filter((p) => p.bot && canTrade(s, p.id))
  const [offerTo, setOfferTo] = useState<string | null>(null)

  const wrapped = s.gifts.filter((g) => !g.opened)
  const opened = s.gifts.filter((g) => g.opened)
  const targets = myTurn ? stealable(s, YOU) : []
  const mine = s.gifts.find((g) => g.holder === YOU)
  const up = s.players.find((p) => p.id === s.current)!
  const mostStolen = [...s.gifts].sort((a, b) => b.steals - a.steals)[0]

  function act(action: Action) {
    setPicking(null)
    dispatch(action)
  }

  return (
    <PageShell className="flex min-h-screen flex-col">
      <TopBar maxWidth="max-w-3xl">
        <span className="pf-chip pf-chip-quiet hidden sm:inline-flex">Demo game</span>
        <Link href="/signup" className="pf-btn pf-btn-sm pf-btn-loot whitespace-nowrap">
          Host a game
        </Link>
      </TopBar>

      <main className="mx-auto w-full max-w-3xl flex-1 px-5 pb-16 sm:px-6">
        {s.phase === 'intro' && (
          <div className="pf-paper mt-6 overflow-hidden">
            <div className="pf-stripes h-8 border-b-[3px] border-ink" aria-hidden="true" />
            <div className="p-6 sm:p-9">
              <h1 className="pf-display text-5xl sm:text-6xl">Play a quick game</h1>
              <p className="mt-4 max-w-xl text-lg leading-relaxed text-ink/75">
                Five players, five wrapped gifts. You are up against Maya, Dan, Priya and Sam, who
                are all computer players and none of whom can be trusted. You pick third.
              </p>
              <ul className="mt-5 space-y-2 text-lg font-medium text-ink/85">
                <li>On your turn, open a wrapped gift or steal one that is already open.</li>
                <li>If someone steals from you, you go again right away.</li>
                <li>The third steal locks a gift for good.</li>
                <li>
                  <strong>Trade your pick</strong> with anyone who hasn&apos;t gone yet, at any point in the
                  game. Bribes encouraged.
                </li>
              </ul>
              <div className="mt-7 flex flex-wrap items-end gap-1 sm:gap-2" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <GiftBox key={i} seed={i} size={52} className={i % 2 ? 'rotate-3' : '-rotate-3'} />
                ))}
              </div>
              <button onClick={() => dispatch({ type: 'start' })} className="pf-btn pf-btn-lg pf-btn-red mt-8 w-full sm:w-auto">
                Start the demo
              </button>
              <p className="mt-3 text-sm font-medium text-ink/60">Takes about three minutes. Nothing is saved.</p>
            </div>
          </div>
        )}

        {s.phase !== 'intro' && (
          <>
            {/* Whose move it is */}
            <div
              className={`mt-4 flex items-center justify-between gap-4 rounded-3xl border-[3px] border-ink px-5 py-4 text-ink shadow-[0_6px_0_0_var(--pf-ink)] ${
                s.phase === 'done' ? 'bg-mint' : s.current === YOU ? 'bg-redhanded' : 'bg-loot'
              }`}
              aria-live="polite"
            >
              {s.phase === 'done' ? (
                <p className="pf-display text-3xl sm:text-4xl">Game over</p>
              ) : (
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar key={up.id} name={up.name} size={52} className="pf-pop !bg-tusk" />
                  <div className="min-w-0">
                    <p className="text-sm font-extrabold text-ink/70">{s.revenge ? 'Revenge turn' : 'Up now'}</p>
                    <p className="pf-display truncate text-3xl sm:text-4xl">
                      {s.current === YOU ? 'Your turn' : up.name}
                    </p>
                  </div>
                </div>
              )}
              <p className="hidden shrink-0 text-right text-sm font-extrabold text-ink/75 sm:block">
                {mine ? (
                  <>
                    You hold
                    <br />
                    <span className="text-base text-ink">{mine.name}</span>
                  </>
                ) : (
                  'You hold nothing yet'
                )}
              </p>
            </div>

            {/* Pick order */}
            <ol className="mt-4 flex flex-wrap gap-2" aria-label="Pick order">
              {s.players.map((p, i) => {
                const used = !canTrade(s, p.id) && p.id !== s.current
                return (
                  <li
                    key={p.id}
                    className={`flex items-center gap-1.5 rounded-full border-2 px-2.5 py-1 text-sm font-extrabold ${
                      p.id === s.current
                        ? 'border-loot bg-loot text-ink'
                        : p.id === YOU
                          ? 'border-mint text-mint'
                          : used
                            ? 'border-tusk/10 text-tusk/35'
                            : 'border-tusk/25 text-tusk/80'
                    }`}
                  >
                    <span>{i + 1}</span>
                    <span>{p.id === YOU ? 'You' : p.name}</span>
                  </li>
                )
              })}
            </ol>

            {/* A bot wants your pick */}
            {s.incoming && (
              <div className="pf-pop mt-4 rounded-3xl border-[3px] border-ink bg-mint p-4 text-ink">
                <p className="text-sm font-extrabold text-ink/70">Offer for your pick</p>
                <p className="mt-1 text-lg font-extrabold">
                  {nameOf(s, s.incoming.bot)} wants your pick {pickOf(s, YOU)} and gives you pick{' '}
                  {pickOf(s, s.incoming.bot)}. They offer: {s.incoming.terms.toLowerCase()}.
                </p>
                <div className="mt-3 flex gap-2">
                  <button onClick={() => dispatch({ type: 'answer', accept: true })} className="pf-btn pf-btn-sm pf-btn-loot">
                    Deal
                  </button>
                  <button onClick={() => dispatch({ type: 'answer', accept: false })} className="pf-btn pf-btn-sm pf-btn-plain">
                    No thanks
                  </button>
                </div>
              </div>
            )}

            {/* Trade your pick */}
            {iCanTrade && !s.incoming && tradePartners.length > 0 && s.phase === 'playing' && (
              <div className="mt-4 rounded-3xl border-2 border-mint/60 bg-alley p-4">
                {s.sent ? (
                  <p className="font-extrabold text-tusk">
                    Waiting on {nameOf(s, s.sent.bot)}… you offered {s.sent.terms.toLowerCase()}.
                  </p>
                ) : (
                  <>
                    <p className="font-extrabold text-tusk">
                      🤝 You pick {pickOf(s, YOU)}. Want a different spot?{' '}
                      <span className="font-medium text-tusk/60">Later picks see more gifts first.</span>
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {tradePartners.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => setOfferTo(offerTo === p.id ? null : p.id)}
                          className={`rounded-full border-2 px-3 py-1.5 text-sm font-extrabold transition-colors ${
                            offerTo === p.id ? 'border-ink bg-mint text-ink' : 'border-mint/60 text-mint'
                          }`}
                        >
                          {p.name}&apos;s pick {pickOf(s, p.id)}
                        </button>
                      ))}
                    </div>
                    {offerTo && canTrade(s, offerTo) && (
                      <div className="pf-pop mt-3 grid grid-cols-2 gap-2">
                        {DEMO_OFFERS.map((o) => (
                          <button
                            key={o.terms}
                            onClick={() => {
                              dispatch({ type: 'offer', bot: offerTo, terms: o.terms })
                              setOfferTo(null)
                            }}
                            className="rounded-2xl border-[2.5px] border-ink bg-tusk px-3 py-2 text-left text-sm font-extrabold text-ink active:bg-loot"
                          >
                            Offer {o.terms.toLowerCase()}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* The end */}
            {s.phase === 'done' && (
              <div className="pf-paper pf-pop mb-6 mt-6 overflow-hidden">
                <Confetti />
                <div className="pf-stripes h-8 border-b-[3px] border-ink" aria-hidden="true" />
                <div className="p-6 sm:p-9">
                  <h2 className="pf-display text-4xl sm:text-5xl">
                    {mine ? `You went home with the ${mine.name.toLowerCase()}.` : 'That is the game.'}
                  </h2>
                  {s.deals > 0 && (
                    <p className="mt-3 text-lg font-medium text-ink/75">
                      You closed {s.deals} {s.deals === 1 ? 'trade' : 'trades'}. Dealmaker.
                    </p>
                  )}
                  {mostStolen.steals > 0 && (
                    <p className="mt-3 text-lg font-medium text-ink/75">
                      Most fought-over gift: {mostStolen.name.toLowerCase()}, stolen {mostStolen.steals}{' '}
                      {mostStolen.steals === 1 ? 'time' : 'times'}.
                    </p>
                  )}
                  <p className="mt-3 max-w-xl text-lg leading-relaxed text-ink/75">
                    Now picture it with your own people, their own gifts and a big screen showing every
                    steal. Each player uses their own phone.
                  </p>
                  <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                    <Link href="/signup" className="pf-btn pf-btn-lg pf-btn-red">
                      Host a free game
                    </Link>
                    <button onClick={() => dispatch({ type: 'start' })} className="pf-btn pf-btn-lg pf-btn-plain">
                      Play again
                    </button>
                  </div>
                  <p className="mt-3 text-sm font-medium text-ink/60">Free for up to 5 players. No card needed.</p>
                </div>
              </div>
            )}

            <p className="mt-3 text-center text-sm font-bold text-tusk/70 sm:hidden">
              {mine ? `You hold the ${mine.name.toLowerCase()}` : 'You hold nothing yet'}
            </p>

            {/* Your move */}
            {myTurn && (
              <div className="pf-pop mt-4 grid gap-3 sm:grid-cols-2">
                <button
                  onClick={() => setPicking(picking === 'open' ? null : 'open')}
                  disabled={wrapped.length === 0}
                  className="pf-btn pf-btn-lg pf-btn-tusk"
                >
                  {picking === 'open' ? 'Pick a wrapped gift below' : 'Open a gift'}
                </button>
                <button
                  onClick={() => setPicking(picking === 'steal' ? null : 'steal')}
                  disabled={targets.length === 0}
                  className="pf-btn pf-btn-lg pf-btn-red"
                >
                  {targets.length === 0
                    ? 'Nothing to steal'
                    : picking === 'steal'
                      ? 'Pick your target below'
                      : 'Steal a gift'}
                </button>
              </div>
            )}

            {/* Wrapped gifts */}
            {wrapped.length > 0 && (
              <section className="pf-table mt-5">
                <h2 className="mb-3 text-base font-extrabold text-tusk/70">{wrapped.length} still wrapped</h2>
                <div className="flex flex-wrap gap-3">
                  {wrapped.map((g, i) => {
                    const pickable = myTurn && picking === 'open'
                    return (
                      <button
                        key={g.id}
                        disabled={!pickable}
                        onClick={() => act({ type: 'open', giftId: g.id })}
                        aria-label={`Open mystery gift ${i + 1}`}
                        className={`rounded-2xl p-1 transition-transform ${
                          pickable ? 'cursor-pointer bg-tusk/15 ring-[3px] ring-loot hover:-translate-y-1' : 'cursor-default'
                        }`}
                      >
                        <GiftBox seed={g.wrap} size={84} className={i % 2 ? 'rotate-3' : '-rotate-3'} />
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Opened gifts */}
            {opened.length > 0 && (
              <section className="mt-5">
                <h2 className="mb-3 text-base font-extrabold text-tusk/70">{opened.length} opened</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  {opened.map((g) => {
                    const canSteal = myTurn && picking === 'steal' && targets.some((t) => t.id === g.id)
                    return (
                      <div
                        key={g.id}
                        className={`${s.newest === g.id && g.steals === 0 ? 'pf-reveal' : ''} flex min-w-0 items-center gap-3 rounded-2xl border-[3px] border-ink bg-tusk p-3 text-ink ${
                          g.holder === YOU ? 'shadow-[5px_5px_0_0_var(--pf-mint)]' : ''
                        } ${canSteal ? 'ring-[3px] ring-redhanded' : ''}`}
                      >
                        <span className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border-[2.5px] border-ink bg-white">
                          <Image src={g.src} alt="" width={160} height={160} className="h-[88%] w-[88%] object-contain" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-lg font-extrabold leading-tight">{g.name}</p>
                          <p className="mt-0.5 flex items-center gap-1.5 text-sm font-bold text-ink/65">
                            <Avatar name={nameOf(s, g.holder ?? '')} size={20} />
                            {g.holder === YOU ? 'You' : nameOf(s, g.holder ?? '')}
                          </p>
                          <div className="mt-1.5 flex items-center gap-1">
                            {[0, 1, 2].map((i) => (
                              <span
                                key={i}
                                className={`h-2.5 w-2.5 rounded-full border-[1.5px] border-ink ${
                                  i < g.steals ? 'bg-redhanded' : 'bg-white'
                                }`}
                              />
                            ))}
                            {g.locked && <span className="pf-chip ml-1 !bg-loot !py-0 !text-xs">Locked</span>}
                          </div>
                        </div>
                        {canSteal && (
                          <button onClick={() => act({ type: 'steal', giftId: g.id })} className="pf-btn pf-btn-sm pf-btn-red shrink-0">
                            Steal
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            )}

            {/* What just happened */}
            {s.feed.length > 0 && s.phase === 'playing' && (
              <ul className="mt-5 space-y-1.5" aria-label="Game feed">
                {s.feed.map((f, i) => (
                  <li
                    key={f.id}
                    className={`rounded-full border-2 px-4 py-1.5 text-sm font-bold ${i === 0 ? 'pf-pop' : 'opacity-60'} ${
                      f.tone === 'trade'
                        ? 'border-mint/80 bg-mint/25'
                        : f.tone === 'steal'
                        ? 'border-redhanded/70 bg-redhanded/25'
                        : f.tone === 'lock'
                          ? 'border-loot/70 bg-loot/20'
                          : 'border-mint/50 bg-mint/15'
                    }`}
                  >
                    {f.text}
                  </li>
                ))}
              </ul>
            )}

          </>
        )}
      </main>

      {/* The card every screen gets on a steal or a lock */}
      {s.shout && (
        <div className="pf-pop pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-ink/50" role="status">
          <Announcement kind={s.shout.kind} text={s.shout.text} />
        </div>
      )}
    </PageShell>
  )
}
