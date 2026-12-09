-- DRAGON × AMF V2 foundation.
-- This migration is additive and intentionally does not alter Legacy tables.

create schema if not exists v2;

create table if not exists v2.player_operations (
  operation_id text primary key,
  profile_id uuid not null,
  operation_type text not null,
  payload jsonb not null default '{}'::jsonb,
  expected_state_version bigint not null default 0,
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table if not exists v2.player_state_versions (
  profile_id uuid primary key,
  state_version bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists v2.job_runs (
  job_id text primary key,
  kind text not null,
  status text not null check (status in ('queued', 'processing', 'succeeded', 'failed')),
  payload jsonb not null default '{}'::jsonb,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists v2_job_runs_status_idx on v2.job_runs (status, updated_at);

comment on schema v2 is 'DRAGON × AMF second-generation application boundary';
