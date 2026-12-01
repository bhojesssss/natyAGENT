-- NATY AI Client Acquisition Agent - initial schema (MVP 0.1)
-- Target: Supabase PostgreSQL (15+). gen_random_uuid() is built in.
-- All tables have RLS enabled with no policies: only the backend's service-role key
-- (which bypasses RLS) can read or write. Add explicit policies before exposing any
-- table to the anon/authenticated roles.

begin;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- campaigns
-- ---------------------------------------------------------------------------

create table public.campaigns (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null check (length(trim(name)) > 0),
  description         text,
  status              text not null default 'draft'
                      check (status in ('draft', 'active', 'paused', 'completed', 'archived')),
  target_country_code text not null check (target_country_code ~ '^[A-Z]{2}$'),
  target_cities       text[] not null default '{}',
  target_industries   text[] not null default '{}',
  lead_limit          integer not null default 50 check (lead_limit between 1 and 1000),
  min_score           integer not null default 60 check (min_score between 0 and 100),
  preferred_language  text not null default 'en' check (preferred_language in ('id', 'en')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index campaigns_status_idx on public.campaigns (status);

create trigger campaigns_set_updated_at
  before update on public.campaigns
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- leads
-- ---------------------------------------------------------------------------

create table public.leads (
  id               uuid primary key default gen_random_uuid(),
  campaign_id      uuid references public.campaigns (id) on delete set null,
  business_name    text not null check (length(trim(business_name)) > 0),
  normalized_name  text not null,
  industry         text,
  country_code     text check (country_code ~ '^[A-Z]{2}$'),
  city             text,
  address          text,
  website_url      text,
  website_domain   text,
  public_email     text,
  public_phone     text,
  google_place_id  text,
  status           text not null default 'new'
                   check (status in (
                     'new', 'researching', 'analyzed', 'qualified', 'disqualified',
                     'contacted', 'replied', 'meeting', 'won', 'lost', 'archived'
                   )),
  latest_score     integer check (latest_score between 0 and 100),
  priority         text check (priority in ('high', 'medium', 'low')),
  discovered_at    timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Deduplication: a Google place maps to exactly one lead.
create unique index leads_google_place_id_key on public.leads (google_place_id)
  where google_place_id is not null;
-- Soft dedup lookups (enforced in application logic, not as hard constraints,
-- because chains can legitimately share a domain or a name).
create index leads_website_domain_idx on public.leads (website_domain) where website_domain is not null;
create index leads_name_location_idx on public.leads (normalized_name, country_code, city);

create index leads_campaign_id_idx on public.leads (campaign_id);
create index leads_status_idx on public.leads (status);
create index leads_country_industry_idx on public.leads (country_code, industry);
create index leads_score_idx on public.leads (latest_score desc nulls last);
create index leads_discovered_at_idx on public.leads (discovered_at desc);

create trigger leads_set_updated_at
  before update on public.leads
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- lead_sources  (source attribution for every discovered fact)
-- ---------------------------------------------------------------------------

create table public.lead_sources (
  id            uuid primary key default gen_random_uuid(),
  lead_id       uuid not null references public.leads (id) on delete cascade,
  source_type   text not null
                check (source_type in ('google_places', 'tavily', 'website', 'manual', 'other')),
  source_url    text,
  external_id   text,
  raw_data      jsonb,
  retrieved_at  timestamptz not null default now(),
  -- Provider content with storage limits (e.g. Google Places) must set expires_at
  -- and be purged by a scheduled job once expired.
  expires_at    timestamptz,
  created_at    timestamptz not null default now()
);

create index lead_sources_lead_id_idx on public.lead_sources (lead_id);
create unique index lead_sources_external_key on public.lead_sources (source_type, external_id)
  where external_id is not null;
create index lead_sources_expires_at_idx on public.lead_sources (expires_at) where expires_at is not null;

-- ---------------------------------------------------------------------------
-- agent_runs  (audit trail for every agent execution)
-- ---------------------------------------------------------------------------

create table public.agent_runs (
  id             uuid primary key default gen_random_uuid(),
  agent_name     text not null
                 check (agent_name in (
                   'lead_finder', 'website_analyzer', 'business_researcher',
                   'lead_scoring', 'outreach_generator', 'follow_up', 'system'
                 )),
  campaign_id    uuid references public.campaigns (id) on delete set null,
  lead_id        uuid references public.leads (id) on delete set null,
  status         text not null default 'running'
                 check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  input          jsonb,
  output         jsonb,
  error          jsonb,
  model          text,
  input_tokens   integer check (input_tokens >= 0),
  output_tokens  integer check (output_tokens >= 0),
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  duration_ms    integer check (duration_ms >= 0),
  created_at     timestamptz not null default now()
);

create index agent_runs_agent_status_idx on public.agent_runs (agent_name, status);
create index agent_runs_campaign_id_idx on public.agent_runs (campaign_id);
create index agent_runs_lead_id_idx on public.agent_runs (lead_id);
create index agent_runs_started_at_idx on public.agent_runs (started_at desc);

-- ---------------------------------------------------------------------------
-- website_audits  (evidence-based audit results only)
-- ---------------------------------------------------------------------------

create table public.website_audits (
  id                    uuid primary key default gen_random_uuid(),
  lead_id               uuid not null references public.leads (id) on delete cascade,
  agent_run_id          uuid references public.agent_runs (id) on delete set null,
  url                   text not null,
  final_url             text,
  strategy              text not null default 'mobile' check (strategy in ('mobile', 'desktop')),
  is_reachable          boolean,
  http_status           integer,
  uses_https            boolean,
  response_time_ms      integer check (response_time_ms >= 0),
  performance_score     integer check (performance_score between 0 and 100),
  accessibility_score   integer check (accessibility_score between 0 and 100),
  seo_score             integer check (seo_score between 0 and 100),
  best_practices_score  integer check (best_practices_score between 0 and 100),
  findings              jsonb not null default '[]'::jsonb,
  raw_result            jsonb,
  error                 text,
  audited_at            timestamptz not null default now(),
  created_at            timestamptz not null default now()
);

create index website_audits_lead_id_idx on public.website_audits (lead_id, audited_at desc);

-- ---------------------------------------------------------------------------
-- lead_analyses  (Business Researcher output; facts vs assumptions kept apart)
-- ---------------------------------------------------------------------------

create table public.lead_analyses (
  id                    uuid primary key default gen_random_uuid(),
  lead_id               uuid not null references public.leads (id) on delete cascade,
  agent_run_id          uuid references public.agent_runs (id) on delete set null,
  business_type         text,
  summary               text,
  verified_facts        jsonb not null default '[]'::jsonb,
  assumptions           jsonb not null default '[]'::jsonb,
  digital_presence      jsonb not null default '{}'::jsonb,
  opportunities         jsonb not null default '[]'::jsonb,
  recommended_services  text[] not null default '{}',
  source_urls           text[] not null default '{}',
  confidence            text check (confidence in ('low', 'medium', 'high')),
  model                 text,
  created_at            timestamptz not null default now()
);

create index lead_analyses_lead_id_idx on public.lead_analyses (lead_id, created_at desc);

-- ---------------------------------------------------------------------------
-- lead_scores  (0-100, per-criterion caps from CLAUDE.md)
-- ---------------------------------------------------------------------------

create table public.lead_scores (
  id                       uuid primary key default gen_random_uuid(),
  lead_id                  uuid not null references public.leads (id) on delete cascade,
  analysis_id              uuid references public.lead_analyses (id) on delete set null,
  agent_run_id             uuid references public.agent_runs (id) on delete set null,
  website_opportunity      integer not null check (website_opportunity between 0 and 25),
  digital_potential        integer not null check (digital_potential between 0 and 25),
  service_fit              integer not null check (service_fit between 0 and 20),
  info_availability        integer not null check (info_availability between 0 and 15),
  buying_potential         integer not null check (buying_potential between 0 and 15),
  total_score              integer not null check (total_score between 0 and 100),
  priority                 text not null check (priority in ('high', 'medium', 'low')),
  reasoning                jsonb not null default '{}'::jsonb,
  model                    text,
  created_at               timestamptz not null default now(),
  constraint lead_scores_total_matches check (
    total_score = website_opportunity + digital_potential + service_fit
                  + info_availability + buying_potential
  ),
  constraint lead_scores_priority_matches check (
    (priority = 'high' and total_score >= 80)
    or (priority = 'medium' and total_score between 60 and 79)
    or (priority = 'low' and total_score < 60)
  )
);

create index lead_scores_lead_id_idx on public.lead_scores (lead_id, created_at desc);

-- ---------------------------------------------------------------------------
-- suppression_list  (opt-outs, bounces, complaints - never contact)
-- ---------------------------------------------------------------------------

create table public.suppression_list (
  id          uuid primary key default gen_random_uuid(),
  email       text,
  domain      text,
  phone       text,
  lead_id     uuid references public.leads (id) on delete set null,
  reason      text not null check (reason in ('opt_out', 'bounce', 'complaint', 'manual', 'legal')),
  source      text,
  notes       text,
  created_at  timestamptz not null default now(),
  constraint suppression_list_has_identifier check (
    email is not null or domain is not null or phone is not null
  )
);

create unique index suppression_list_email_key on public.suppression_list (lower(email)) where email is not null;
create unique index suppression_list_domain_key on public.suppression_list (lower(domain)) where domain is not null;
create unique index suppression_list_phone_key on public.suppression_list (phone) where phone is not null;
create index suppression_list_lead_id_idx on public.suppression_list (lead_id);

-- ---------------------------------------------------------------------------
-- outreach_drafts  (AI-generated, human-approved)
-- ---------------------------------------------------------------------------

create table public.outreach_drafts (
  id                uuid primary key default gen_random_uuid(),
  lead_id           uuid not null references public.leads (id) on delete cascade,
  campaign_id       uuid references public.campaigns (id) on delete set null,
  agent_run_id      uuid references public.agent_runs (id) on delete set null,
  channel           text not null default 'email'
                    check (channel in ('email', 'whatsapp', 'linkedin', 'other')),
  language          text not null check (language in ('id', 'en')),
  recipient         text,
  subject           text,
  body              text not null check (length(trim(body)) > 0),
  original_body     text,
  status            text not null default 'pending_approval'
                    check (status in (
                      'pending_approval', 'approved', 'rejected', 'sent', 'failed', 'cancelled'
                    )),
  generated_by_model text,
  reviewed_by       text,
  reviewed_at       timestamptz,
  rejection_reason  text,
  sent_at           timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  -- Human approval is mandatory before a draft can be approved or sent.
  constraint outreach_drafts_requires_review check (
    status not in ('approved', 'rejected', 'sent')
    or (reviewed_by is not null and reviewed_at is not null)
  ),
  constraint outreach_drafts_rejection_reason check (
    status <> 'rejected' or rejection_reason is not null
  )
);

create index outreach_drafts_status_idx on public.outreach_drafts (status, created_at desc);
create index outreach_drafts_lead_id_idx on public.outreach_drafts (lead_id);
create index outreach_drafts_campaign_id_idx on public.outreach_drafts (campaign_id);

create trigger outreach_drafts_set_updated_at
  before update on public.outreach_drafts
  for each row execute function public.set_updated_at();

-- A draft may only move to 'sent' from 'approved'.
create or replace function public.enforce_outreach_draft_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'sent' and (tg_op = 'INSERT' or old.status <> 'approved') then
    raise exception 'Outreach draft % must be approved before it can be marked as sent', new.id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger outreach_drafts_enforce_transition
  before insert or update of status on public.outreach_drafts
  for each row execute function public.enforce_outreach_draft_transition();

-- ---------------------------------------------------------------------------
-- outreach_logs  (communication history)
-- ---------------------------------------------------------------------------

create table public.outreach_logs (
  id                   uuid primary key default gen_random_uuid(),
  -- Communication history is an audit trail: a lead or draft with logged
  -- communication cannot be deleted (archive the lead instead).
  draft_id             uuid references public.outreach_drafts (id) on delete restrict,
  lead_id              uuid not null references public.leads (id) on delete restrict,
  channel              text not null check (channel in ('email', 'whatsapp', 'linkedin', 'other')),
  direction            text not null default 'outbound' check (direction in ('outbound', 'inbound')),
  event_type           text not null
                       check (event_type in (
                         'sent', 'delivered', 'opened', 'replied', 'bounced',
                         'failed', 'opt_out', 'meeting_booked', 'note'
                       )),
  recipient            text,
  provider             text,
  provider_message_id  text,
  details              jsonb not null default '{}'::jsonb,
  occurred_at          timestamptz not null default now(),
  created_at           timestamptz not null default now()
);

create index outreach_logs_lead_id_idx on public.outreach_logs (lead_id, occurred_at desc);
create index outreach_logs_draft_id_idx on public.outreach_logs (draft_id);
create index outreach_logs_event_type_idx on public.outreach_logs (event_type, occurred_at desc);

-- Last line of defence: an outbound 'sent' event needs an approved draft and a
-- recipient that is not on the suppression list.
create or replace function public.enforce_outreach_send_rules()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  draft_status text;
  recipient_domain text;
begin
  if new.event_type <> 'sent' or new.direction <> 'outbound' then
    return new;
  end if;

  if new.draft_id is null then
    raise exception 'Outbound messages must reference an approved outreach draft'
      using errcode = 'check_violation';
  end if;

  select d.status into draft_status from public.outreach_drafts d where d.id = new.draft_id;
  if draft_status is distinct from 'approved' and draft_status is distinct from 'sent' then
    raise exception 'Outreach draft % is not approved (status: %)', new.draft_id, coalesce(draft_status, 'missing')
      using errcode = 'check_violation';
  end if;

  if new.recipient is null then
    raise exception 'Outbound messages must record a recipient'
      using errcode = 'check_violation';
  end if;

  recipient_domain := lower(split_part(new.recipient, '@', 2));

  if exists (
    select 1 from public.suppression_list s
    where (s.email is not null and lower(s.email) = lower(new.recipient))
       or (s.phone is not null and s.phone = new.recipient)
       or (s.domain is not null and recipient_domain <> '' and lower(s.domain) = recipient_domain)
       or (s.lead_id is not null and s.lead_id = new.lead_id)
  ) then
    raise exception 'Recipient is on the suppression list'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger outreach_logs_enforce_send_rules
  before insert on public.outreach_logs
  for each row execute function public.enforce_outreach_send_rules();

-- ---------------------------------------------------------------------------
-- Row Level Security: deny-by-default for anon/authenticated roles
-- ---------------------------------------------------------------------------

alter table public.campaigns        enable row level security;
alter table public.leads            enable row level security;
alter table public.lead_sources     enable row level security;
alter table public.agent_runs       enable row level security;
alter table public.website_audits   enable row level security;
alter table public.lead_analyses    enable row level security;
alter table public.lead_scores      enable row level security;
alter table public.suppression_list enable row level security;
alter table public.outreach_drafts  enable row level security;
alter table public.outreach_logs    enable row level security;

commit;
