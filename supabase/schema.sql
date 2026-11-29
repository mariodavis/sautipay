-- SautiPay persistence schema. Configure Supabase Auth before production use.
create extension if not exists pgcrypto;

create table if not exists public.merchant_presets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 80),
  amount_sol numeric(20,9) not null check (amount_sol > 0),
  merchant_address text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.receipts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  intent_id uuid not null unique,
  signature text not null unique,
  payer text not null,
  merchant text not null,
  amount_lamports bigint not null check (amount_lamports > 0),
  currency text not null default 'SOL',
  status text not null check (status in ('confirmed','failed')),
  memo text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.vouchers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  intent_id uuid not null unique,
  authority text not null,
  beneficiary text not null,
  voucher_id bigint not null check (voucher_id > 0),
  amount_lamports bigint not null check (amount_lamports > 0),
  expires_at timestamptz,
  status text not null check (status in ('created','claimed','expired','failed')),
  signature text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (authority, voucher_id)
);

create table if not exists public.voucher_claims (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  intent_id uuid not null unique,
  voucher_db_id uuid not null references public.vouchers(id) on delete restrict,
  claimant text not null,
  signature text not null unique,
  claimed_at timestamptz not null default now()
);

create table if not exists public.offline_payment_intents (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  nonce uuid not null unique,
  intent_type text not null check (intent_type in ('payment','create_voucher','claim_voucher')),
  payer text not null,
  payload jsonb not null,
  status text not null check (status in ('queued','awaiting_wallet','awaiting_signature','submitted','confirmed','failed')),
  signature text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.offline_sync_audit (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  intent_id uuid not null,
  event text not null,
  status text not null,
  signature text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.merchant_presets enable row level security;
alter table public.receipts enable row level security;
alter table public.vouchers enable row level security;
alter table public.voucher_claims enable row level security;
alter table public.offline_payment_intents enable row level security;
alter table public.offline_sync_audit enable row level security;

create policy "owners manage merchant presets" on public.merchant_presets for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "owners manage receipts" on public.receipts for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "owners manage vouchers" on public.vouchers for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "owners manage voucher claims" on public.voucher_claims for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "owners manage intents" on public.offline_payment_intents for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "owners read and insert sync audit" on public.offline_sync_audit for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

create index if not exists receipts_owner_created_idx on public.receipts(owner_id, created_at desc);
create index if not exists vouchers_authority_idx on public.vouchers(authority, voucher_id);
create index if not exists vouchers_owner_created_idx on public.vouchers(owner_id, created_at desc);
create index if not exists claims_owner_created_idx on public.voucher_claims(owner_id, claimed_at desc);
create index if not exists intents_owner_status_idx on public.offline_payment_intents(owner_id, status, updated_at desc);
create index if not exists sync_audit_owner_created_idx on public.offline_sync_audit(owner_id, created_at desc);
