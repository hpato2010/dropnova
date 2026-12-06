-- Apply only after review. No orders are sent by this migration.
begin;
create table if not exists public.dropi_dispatches (
  pedido_id uuid primary key references public.pedidos(id) on delete restrict,
  state text not null check (state in ('sending','accepted','review')),
  dropi_order_id text unique,
  guide text,
  reason text,
  updated_at timestamptz not null default now(),
  check (state <> 'accepted' or dropi_order_id is not null)
);
alter table public.dropi_dispatches enable row level security;
revoke all on table public.dropi_dispatches from public, anon, authenticated;
grant select, insert, update on table public.dropi_dispatches to service_role;

-- Claim before calling the supplier. Never reclaim an ambiguous network attempt.
create or replace function public.claim_dropi_dispatch(p_order uuid)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare inserted_count integer;
begin
  perform 1 from public.pedidos
    where id = p_order and estado = 'confirmado' and metodo_pago = 'contra_entrega'
    for update;
  if not found then return false; end if;
  insert into public.dropi_dispatches(pedido_id,state) values(p_order,'sending')
    on conflict (pedido_id) do nothing;
  get diagnostics inserted_count = row_count;
  return inserted_count = 1;
end;
$$;
revoke all on function public.claim_dropi_dispatch(uuid) from public, anon, authenticated;
grant execute on function public.claim_dropi_dispatch(uuid) to service_role;
-- Keep a confirmed order from being cancelled locally during the shipment request.
create or replace function public.guard_dropi_dispatch_state()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if new.estado is distinct from old.estado and exists (
    select 1 from public.dropi_dispatches where pedido_id = old.id and state = 'sending'
  ) then
    raise exception 'dropi_dispatch_in_progress' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_dropi_dispatch_state() from public, anon, authenticated;
drop trigger if exists guard_dropi_dispatch_state on public.pedidos;
create trigger guard_dropi_dispatch_state before update of estado on public.pedidos
  for each row execute function public.guard_dropi_dispatch_state();
commit;

