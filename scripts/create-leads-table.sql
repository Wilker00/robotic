create table if not exists leads (
  id bigint generated always as identity primary key,
  created_at timestamptz default now(),
  name text,
  email text not null,
  message text,
  source text default 'website'
);
