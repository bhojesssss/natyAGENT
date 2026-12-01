-- Phase 5b: automatic e-mail sending.
--
-- A draft is claimed with status 'sending' before the SMTP call, so two clicks
-- or two reviewers cannot send the same message twice. 'failed' means the
-- send was interrupted and it is unknown whether the message left; it keeps
-- its approval, so a person can check the mailbox and record it as sent,
-- retry, or reject it.

alter table public.outreach_drafts drop constraint if exists outreach_drafts_status_check;
alter table public.outreach_drafts
  add constraint outreach_drafts_status_check check (status in (
    'pending_approval', 'approved', 'sending', 'rejected', 'sent', 'failed', 'cancelled'
  ));

alter table public.outreach_drafts drop constraint if exists outreach_drafts_requires_review;
alter table public.outreach_drafts
  add constraint outreach_drafts_requires_review check (
    status not in ('approved', 'sending', 'rejected', 'sent', 'failed')
    or (reviewed_by is not null and reviewed_at is not null)
  );

-- 'sending' only from an approved (or interrupted) draft; 'sent' only from
-- one of those or from 'sending'.
create or replace function public.enforce_outreach_draft_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'sending' and (tg_op = 'INSERT' or old.status not in ('approved', 'failed')) then
    raise exception 'Outreach draft % must be approved before it can be sent', new.id
      using errcode = 'check_violation';
  end if;
  if new.status = 'sent' and (tg_op = 'INSERT' or old.status not in ('approved', 'sending', 'failed')) then
    raise exception 'Outreach draft % must be approved before it can be marked as sent', new.id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- Same rules as before for an outbound 'sent' event, with the new statuses of
-- an approved draft accepted.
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
  if draft_status is null or draft_status not in ('approved', 'sending', 'failed', 'sent') then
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

-- The daily limit and the per-lead gap count recent automatic sends.
create index if not exists outreach_logs_provider_sent_idx
  on public.outreach_logs (provider, occurred_at desc)
  where event_type = 'sent' and direction = 'outbound';
create index if not exists outreach_logs_recipient_idx
  on public.outreach_logs (recipient, occurred_at desc)
  where recipient is not null;
