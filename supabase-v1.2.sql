-- Mise à jour v1.2 : à exécuter une fois dans Supabase > SQL Editor (après supabase.sql).

-- 1) Partage de la wishlist en lecture seule
create table if not exists public.shares (
  token uuid primary key default gen_random_uuid(),
  user_id uuid not null unique default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.shares enable row level security;
drop policy if exists "own share" on public.shares;
create policy "own share" on public.shares for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, delete on public.shares to authenticated;

-- Ne renvoie que la wishlist et seulement des champs publics (pas les notes ni les prix payés).
create or replace function public.shared_wishlist(share_token uuid)
returns setof jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'id', v.data->>'id', 'artist', v.data->>'artist', 'title', v.data->>'title',
    'year', v.data->>'year', 'genre', v.data->>'genre', 'color', v.data->>'color',
    'limited', v.data->'limited', 'label', v.data->>'label', 'price', v.data->'price',
    'cover', case when v.data->>'cover' like 'data:%' then '' else v.data->>'cover' end,
    'discogsUrl', v.data->>'discogsUrl')
  from public.vinyls v join public.shares s on s.user_id = v.user_id
  where s.token = share_token and v.data->>'list' = 'wishlist'
  order by v.data->>'artist';
$$;
revoke all on function public.shared_wishlist(uuid) from public;
grant execute on function public.shared_wishlist(uuid) to anon, authenticated;

-- 2) Photos de pochettes perso (dossier par utilisateur, lecture publique par lien)
insert into storage.buckets (id, name, public) values ('covers', 'covers', true)
  on conflict (id) do nothing;
drop policy if exists "covers upload own" on storage.objects;
create policy "covers upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "covers delete own" on storage.objects;
create policy "covers delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);
