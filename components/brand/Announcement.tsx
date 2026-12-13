import { Logo } from './Logo'

type Kind = 'steal' | 'lock' | 'trade'

const LOOK: Record<Kind, { title: string; background: string }> = {
  steal: { title: 'Pilfer!', background: 'var(--pf-redhanded)' },
  lock: { title: 'Locked!', background: 'var(--pf-loot)' },
  trade: { title: 'Trade alert!', background: 'var(--pf-mint)' },
}

/** The full-screen card that lands when a gift is stolen or locked, or picks are traded. */
export function Announcement({ kind, text }: { kind: Kind; text: string }) {
  const look = LOOK[kind]
  return (
    <div
      className="pf-paper mx-4 max-w-lg overflow-hidden text-center"
      style={{ background: look.background, boxShadow: '8px 8px 0 0 var(--pf-tusk)' }}
    >
      <div className="pf-stripes h-8 border-b-[3px] border-ink" aria-hidden="true" />
      <div className="px-8 pb-9 pt-6 sm:px-12">
        {kind === 'trade' ? (
          <div className="pf-pop mx-auto text-7xl" aria-hidden="true">🤝</div>
        ) : (
          <Logo size={96} className="mx-auto -rotate-6" />
        )}
        <div className="pf-display mt-3 text-6xl text-ink sm:text-7xl">{look.title}</div>
        <div className="mt-3 text-lg font-bold leading-snug text-ink/85">{text}</div>
      </div>
    </div>
  )
}
