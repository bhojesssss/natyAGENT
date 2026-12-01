-- Lead discovery through Geoapify (OpenStreetMap data) replaces Google Places
-- for the MVP. 'openstreetmap' is reserved for direct OSM sources such as a
-- self-hosted Overpass instance.

alter table public.lead_sources drop constraint if exists lead_sources_source_type_check;

alter table public.lead_sources
  add constraint lead_sources_source_type_check
  check (source_type in ('google_places', 'geoapify', 'openstreetmap', 'tavily', 'website', 'manual', 'other'));
