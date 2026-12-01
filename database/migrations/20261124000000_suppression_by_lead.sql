-- A person may opt out without a known e-mail address or phone number (for
-- example by replying on a channel NATY did not record). The lead itself must
-- then be suppressed, so a lead id alone is now a valid identifier.

alter table public.suppression_list drop constraint if exists suppression_list_has_identifier;

alter table public.suppression_list
  add constraint suppression_list_has_identifier
  check (email is not null or domain is not null or phone is not null or lead_id is not null);
