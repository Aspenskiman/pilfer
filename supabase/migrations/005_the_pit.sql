-- ============================================================
-- Migration 005 — The Pit: trading picks
-- Run ONCE in the Supabase SQL editor, AFTER 004 and BEFORE deploying
-- the code that uses it. Safe to re-run.
--
-- The rules
--   * Any two players who still have a turn coming can swap picks,
--     at any point from the start of the game to the last turn.
--   * The player whose move it is right now can't trade (mid-turn).
--   * Once you open or steal, your pick is used up.
--   * Offers are two-party. The receiver can accept, decline or
--     counter (a counter is a new offer back, linked by parent_trade_id).
--   * Offer terms ("a coffee", "lunch") stay private between the two
--     players until a deal closes; then the whole room sees them.
-- ============================================================

begin;

-- ── 1. Columns and the private terms table ──────────────────
alter table public.trades add column if not exists responded_at timestamptz;
-- status: pending | accepted | declined | countered | cancelled | expired

create index if not exists trades_game_id_idx on public.trades (game_id, created_at);

create table if not exists public.trade_terms (
  trade_id uuid primary key references public.trades(id) on delete cascade,
  terms    text not null check (char_length(terms) between 1 and 60)
);
alter table public.trade_terms enable row level security;
revoke all on public.trade_terms from anon, authenticated;

-- ── 2. Helpers ──────────────────────────────────────────────

-- Why a player can't trade right now, or null if they can.
create or replace function public.pilfer_trade_block(p_game public.party_games, p_player_id uuid)
returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_player public.players%rowtype;
begin
  select * into v_player from public.players where id = p_player_id and game_id = p_game.id;
  if not found then
    return 'Player not found';
  end if;
  if v_player.role <> 'participant' or v_player.turn_order is null then
    return v_player.display_name || ' isn''t holding a pick';
  end if;
  if v_player.turn_taken then
    return v_player.display_name || ' has already used their pick';
  end if;
  if p_game.current_turn_player_id = p_player_id then
    return v_player.display_name || ' is up right now';
  end if;
  return null;
end;
$$;

-- Mark pending offers expired when either side can no longer trade,
-- or when either side's pick has moved since the offer was made.
create or replace function public.pilfer_expire_trades(p_game_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_game public.party_games%rowtype;
begin
  select * into v_game from public.party_games where id = p_game_id;
  update public.trades t
  set status = 'expired', responded_at = now()
  where t.game_id = p_game_id
    and t.status = 'pending'
    and (
      v_game.status <> 'active'
      or public.pilfer_trade_block(v_game, t.proposer_id) is not null
      or public.pilfer_trade_block(v_game, t.receiver_id) is not null
      or t.proposer_turn is distinct from (select turn_order from public.players where id = t.proposer_id)
      or t.receiver_turn is distinct from (select turn_order from public.players where id = t.receiver_id)
    );
end;
$$;

-- ── 3. Make an offer (or counter one) ───────────────────────
create or replace function public.pilfer_propose_trade(
  p_game_id uuid, p_player_id uuid, p_session_token text,
  p_receiver_id uuid, p_terms text, p_parent_trade_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_game   public.party_games%rowtype;
  v_parent public.trades%rowtype;
  v_terms  text := btrim(coalesce(p_terms, ''));
  v_block  text;
  v_me     public.players%rowtype;
  v_them   public.players%rowtype;
  v_id     uuid;
begin
  select * into v_game from public.party_games where id = p_game_id for update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'Game not found');
  end if;
  if v_game.status <> 'active' then
    return jsonb_build_object('success', false, 'error', 'Trading opens when the game starts');
  end if;
  if not public.pilfer_can_act(p_game_id, v_game.host_id, p_player_id, p_session_token) then
    return jsonb_build_object('success', false, 'error', 'Please rejoin the game from your invite link');
  end if;
  if p_player_id = p_receiver_id then
    return jsonb_build_object('success', false, 'error', 'You can''t trade with yourself');
  end if;
  if char_length(v_terms) < 1 or char_length(v_terms) > 60 then
    return jsonb_build_object('success', false, 'error', 'Say what you''re offering (60 characters at most)');
  end if;

  perform public.pilfer_expire_trades(p_game_id);

  select * into v_me   from public.players where id = p_player_id;
  if public.pilfer_trade_block(v_game, p_player_id) is not null then
    return jsonb_build_object('success', false, 'error', case
      when v_game.current_turn_player_id = p_player_id then 'Finish your move first'
      when v_me.turn_taken then 'Your pick is used up, so there''s nothing to trade'
      else 'You aren''t holding a pick' end);
  end if;
  v_block := public.pilfer_trade_block(v_game, p_receiver_id);
  if v_block is not null then
    return jsonb_build_object('success', false, 'error', v_block);
  end if;

  select * into v_them from public.players where id = p_receiver_id;

  if p_parent_trade_id is not null then
    select * into v_parent from public.trades
    where id = p_parent_trade_id and game_id = p_game_id for update;
    if not found or v_parent.status <> 'pending'
       or v_parent.receiver_id <> p_player_id or v_parent.proposer_id <> p_receiver_id then
      return jsonb_build_object('success', false, 'error', 'That offer is no longer on the table');
    end if;
    update public.trades set status = 'countered', responded_at = now() where id = p_parent_trade_id;
  end if;

  if exists (
    select 1 from public.trades
    where game_id = p_game_id and status = 'pending'
      and ((proposer_id = p_player_id and receiver_id = p_receiver_id)
        or (proposer_id = p_receiver_id and receiver_id = p_player_id))
  ) then
    return jsonb_build_object('success', false, 'error',
      'You already have an offer on the table with ' || v_them.display_name);
  end if;

  if (select count(*) from public.trades
      where game_id = p_game_id and proposer_id = p_player_id and status = 'pending') >= 3 then
    return jsonb_build_object('success', false, 'error', 'You have 3 offers out already. Wait for an answer.');
  end if;

  if exists (
    select 1 from public.trades
    where game_id = p_game_id and proposer_id = p_player_id and created_at > now() - interval '2 seconds'
  ) then
    return jsonb_build_object('success', false, 'error', 'Easy, dealmaker. Try again in a second.');
  end if;

  insert into public.trades (game_id, proposer_id, receiver_id, proposer_turn, receiver_turn, parent_trade_id)
  values (p_game_id, p_player_id, p_receiver_id, v_me.turn_order, v_them.turn_order, p_parent_trade_id)
  returning id into v_id;
  insert into public.trade_terms (trade_id, terms) values (v_id, v_terms);

  return jsonb_build_object('success', true, 'trade_id', v_id);
end;
$$;

-- ── 4. Accept or decline an offer ───────────────────────────
create or replace function public.pilfer_respond_trade(
  p_game_id uuid, p_player_id uuid, p_session_token text, p_trade_id uuid, p_accept boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_game  public.party_games%rowtype;
  v_trade public.trades%rowtype;
  v_terms text;
  v_pname text;
  v_rname text;
begin
  select * into v_game from public.party_games where id = p_game_id for update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'Game not found');
  end if;
  if not public.pilfer_can_act(p_game_id, v_game.host_id, p_player_id, p_session_token) then
    return jsonb_build_object('success', false, 'error', 'Please rejoin the game from your invite link');
  end if;

  perform public.pilfer_expire_trades(p_game_id);

  select * into v_trade from public.trades where id = p_trade_id and game_id = p_game_id for update;
  if not found or v_trade.receiver_id <> p_player_id then
    return jsonb_build_object('success', false, 'error', 'Offer not found');
  end if;
  if v_trade.status <> 'pending' then
    return jsonb_build_object('success', false, 'error', 'That offer is no longer on the table');
  end if;

  if not coalesce(p_accept, false) then
    update public.trades set status = 'declined', responded_at = now() where id = p_trade_id;
    return jsonb_build_object('success', true, 'status', 'declined');
  end if;

  select terms into v_terms from public.trade_terms where trade_id = p_trade_id;
  select display_name into v_pname from public.players where id = v_trade.proposer_id;
  select display_name into v_rname from public.players where id = v_trade.receiver_id;

  -- Swap the picks.
  update public.players set turn_order = v_trade.receiver_turn where id = v_trade.proposer_id;
  update public.players set turn_order = v_trade.proposer_turn where id = v_trade.receiver_id;

  update public.trades set status = 'accepted', responded_at = now() where id = p_trade_id;

  -- Every other open offer involving either player is now stale.
  update public.trades set status = 'expired', responded_at = now()
  where game_id = p_game_id and status = 'pending'
    and (proposer_id in (v_trade.proposer_id, v_trade.receiver_id)
      or receiver_id in (v_trade.proposer_id, v_trade.receiver_id));

  insert into public.actions (game_id, actor_id, action_type, target_player_id)
  values (p_game_id, v_trade.receiver_id, 'trade', v_trade.proposer_id);

  insert into public.feed_events (game_id, player_id, event_type, content)
  values (p_game_id, null, 'narrative',
    'TRADE ALERT! ' || v_pname || ' takes pick ' || v_trade.receiver_turn
    || ' and ' || v_rname || ' takes pick ' || v_trade.proposer_turn
    || '. The price: ' || coalesce(v_terms, 'a handshake') || '.');

  return jsonb_build_object('success', true, 'status', 'accepted');
end;
$$;

-- ── 5. Take back an offer you made ──────────────────────────
create or replace function public.pilfer_cancel_trade(
  p_game_id uuid, p_player_id uuid, p_session_token text, p_trade_id uuid
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_game public.party_games%rowtype;
begin
  select * into v_game from public.party_games where id = p_game_id;
  if not found then
    return jsonb_build_object('success', false, 'error', 'Game not found');
  end if;
  if not public.pilfer_can_act(p_game_id, v_game.host_id, p_player_id, p_session_token) then
    return jsonb_build_object('success', false, 'error', 'Please rejoin the game from your invite link');
  end if;
  update public.trades set status = 'cancelled', responded_at = now()
  where id = p_trade_id and game_id = p_game_id and proposer_id = p_player_id and status = 'pending';
  return jsonb_build_object('success', true);
end;
$$;

-- ── 6. A player's own offers, with their private terms ──────
create or replace function public.pilfer_my_trades(
  p_game_id uuid, p_player_id uuid, p_session_token text
) returns table (
  id uuid, proposer_id uuid, receiver_id uuid, proposer_turn int, receiver_turn int,
  parent_trade_id uuid, status text, terms text, created_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.pilfer_can_act(p_game_id, null, p_player_id, p_session_token) then
    return;
  end if;
  return query
    select t.id, t.proposer_id, t.receiver_id, t.proposer_turn, t.receiver_turn,
           t.parent_trade_id, t.status, tt.terms, t.created_at
    from public.trades t
    left join public.trade_terms tt on tt.trade_id = t.id
    where t.game_id = p_game_id
      and (t.proposer_id = p_player_id or t.receiver_id = p_player_id)
    order by t.created_at desc
    limit 30;
end;
$$;

-- ── 7. Recap: trades stay readable after the game ends ──────
drop policy if exists "Trades readable in active games" on public.trades;
drop policy if exists "Trades readable in open games" on public.trades;
create policy "Trades readable in open games" on public.trades
  for select using (exists (
    select 1 from public.party_games g
    where g.id = trades.game_id and g.status in ('active', 'complete')
  ));

-- ── 8. Function privileges ──────────────────────────────────
revoke all on function public.pilfer_trade_block(public.party_games, uuid) from public, anon, authenticated;
revoke all on function public.pilfer_expire_trades(uuid) from public, anon, authenticated;
grant execute on function public.pilfer_propose_trade(uuid, uuid, text, uuid, text, uuid) to anon, authenticated;
grant execute on function public.pilfer_respond_trade(uuid, uuid, text, uuid, boolean) to anon, authenticated;
grant execute on function public.pilfer_cancel_trade(uuid, uuid, text, uuid) to anon, authenticated;
grant execute on function public.pilfer_my_trades(uuid, uuid, text) to anon, authenticated;

commit;
