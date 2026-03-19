create table if not exists leads (
  id bigint generated always as identity primary key,
  created_at timestamptz default now(),
  name text,
  email text not null,
  message text,
  source text default 'website'
);

create table if not exists lead_rate_limit_events (
  id bigint generated always as identity primary key,
  created_at timestamptz default now(),
  scope text not null,
  bucket_key text not null
);

create index if not exists lead_rate_limit_events_scope_bucket_created_at_idx
  on lead_rate_limit_events (scope, bucket_key, created_at desc);
