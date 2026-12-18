-- À exécuter une fois dans Supabase > SQL Editor.
create table if not exists public.vinyls (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists vinyls_user_idx on public.vinyls(user_id);
alter table public.vinyls enable row level security;
drop policy if exists "own vinyls" on public.vinyls;
create policy "own vinyls" on public.vinyls
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb
);
alter table public.settings enable row level security;
drop policy if exists "own settings" on public.settings;
create policy "own settings" on public.settings
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Droits pour les utilisateurs connectés (les règles RLS ci-dessus limitent chacun à ses propres lignes).
grant select, insert, update, delete on public.vinyls to authenticated;
grant select, insert, update, delete on public.settings to authenticated;
