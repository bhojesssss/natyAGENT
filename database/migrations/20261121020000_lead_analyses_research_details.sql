-- Phase 3b (Business Researcher): structured research details.
-- Safe to run more than once.

alter table public.lead_analyses
  add column if not exists services_offered  jsonb  not null default '[]'::jsonb,
  add column if not exists operational_needs jsonb  not null default '[]'::jsonb,
  add column if not exists data_gaps         text[] not null default '{}';
