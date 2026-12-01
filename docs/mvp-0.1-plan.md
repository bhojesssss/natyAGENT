# MVP 0.1 - Inspection, Gap Analysis & Plan

_Last updated: 2026-11-21_

## 1. Inspection (starting point)

| Item | Finding |
|---|---|
| Project state | **New project.** Only `CLAUDE.MD` and a copy of the kickoff prompt existed. |
| package.json / dependencies | None |
| Backend / frontend | None |
| Database config | None in the repo. The connected Supabase account has one unrelated project (`SecondSpace`, inactive). **No NATY Supabase project exists yet.** |
| Env examples | None |
| Git | Not a repository (now initialised; nothing committed). |
| Tooling | Node 22.16, npm 10.9, git 2.48. No Supabase CLI, no `psql`. |

## 2. Gap analysis vs CLAUDE.md

Everything in CLAUDE.md was missing. After Phase 1 (this change):

| Area | Status |
|---|---|
| Backend foundation (Express 5, ESM, modular folders) | Done |
| Env configuration with validation (Zod), production-required keys | Done |
| Security baseline: API-key auth (fail-closed), helmet, CORS allow-list, rate limit, body size limit, secret-redacting logs | Done |
| Supabase client (service role, backend only) + schema health check | Done - verified live 2026-11-21 |
| Initial schema - all 10 tables, FKs, indexes, RLS deny-by-default | Done - applied to the NATY dev project, verified by health check |
| DB-level guardrails: no `sent` without human approval, suppression list enforced, score math enforced | Done (verified on PostgreSQL 18 via PGlite) |
| AI integration - **Gemini** (owner decision 2026-11-21, free tier): official `@google/genai` SDK, `GEMINI_MODEL` from env, model verification via Models API, structured output (JSON schema) + Zod validation, block/truncation handling, typed error mapping, request format verified against the real SDK, automatic fallback model on 503/429 | Done - verified live 2026-11-21 (primary overloaded, fallback answered) |
| Google Places, Tavily, PageSpeed | Env slots only (Phase 2/3) |
| Agents, dedup logic, repositories, business endpoints | Not started |
| Dashboard (Next.js) | Not started (Phase 4) |
| n8n, email sending, follow-up | Not started (Phase 5/6) |

### Architectural notes / risks

1. **Long-running agent work must not run inside HTTP requests.** AI analysis can take minutes. From Phase 2, `POST /api/agents/*` should create an `agent_runs` row, return `202 Accepted`, and process asynchronously (in-process queue first; n8n or a worker later).
2. **Google Places storage terms.** Place IDs may be stored; most other Places content has caching limits. `lead_sources.expires_at` exists for this. Phase 2 must confirm current Google Maps Platform terms before persisting name/address/phone from Places, and add a purge job.
3. **SDK environment overrides.** `@google/genai` reads `GOOGLE_GEMINI_BASE_URL`, `GOOGLE_GENAI_USE_VERTEXAI` and similar variables from the process environment. The backend passes the API key, `vertexai: false` and `GEMINI_API_BASE_URL` explicitly so a shell-level value cannot redirect API traffic or switch backends.
4. **Authentication is a shared API key** suitable for server-to-server calls (dashboard server, n8n). Per-user login (Supabase Auth) should be added with the dashboard in Phase 4, before production.
5. **Deployment is undecided.** Nothing assumes an OS, process manager, reverse proxy or domain. `TRUST_PROXY` stays `false` until the proxy setup is known.
6. **Gemini free tier.** Google may use free-tier content to improve its products, and limits are per Google Cloud project (exact RPM/RPD only visible in AI Studio). Batch AI work must be throttled and handle `GEMINI_RATE_LIMITED`. Move to a paid key before processing sensitive data or running at volume. The AI service exposes a provider-neutral interface (`services.ai.generateText` / `generateStructured`) so the provider can be switched later.

## 3. Plan

Each phase ends with tests passing and a review before the next starts.

| # | Phase | Deliverables | Needs from owner |
|---|---|---|---|
| 1 | **Foundation** (done) | Backend skeleton, config, security baseline, schema migration, Supabase + Gemini services, health endpoints, tests | Supabase project + Gemini key to run live checks |
| 2a | **Campaigns** (done, verified live 2026-11-21) | `POST/GET/PATCH /api/campaigns`, status actions (activate/pause/resume/complete/archive) with conditional updates, repository, Zod validation, DB error mapping, live smoke test | - |
| 2b | **Geoapify Places** (replaces Google Places; done, verified live 2026-11-24: all 52 category keys accepted, "Cafe Bandung" went from 0 leads with web search to 39 from one Places query in 34 s, no Gemini request) | Geoapify service (geocoding a city or country to a boundary, Places search by category with paging, retries, errors without the API key), industry → place category map (Indonesian + English, IT companies excluded), Places queries planned before web search and run without Gemini, OSM id dedup, chain branches skipped (Wikidata brand tag, list of large national chains in `lead-finder/chains.js`, untagged branches of a brand seen in the same run), public facilities skipped (puskesmas, state schools, government operators), OSM website/phone/email/address stored with attribution, migration `20261123000000_lead_sources_geoapify.sql`, dashboard attribution, `check:integrations -- --live-places` validates every category key | Confirm production use of the free plan with Geoapify. OSM rarely lists websites or phones for small Indonesian businesses (0 of 39 Bandung cafes), so research (Tavily + Gemini) remains the throughput limit |
| 2c | **Tavily** (done, verified live 2026-11-21) | Search service (REST, no SDK): ISO country → Tavily country name, result normalisation + URL dedup, retries with backoff/Retry-After, error mapping, credit check via `/usage` (cached 5 min). Live search shows results mix official sites, listicles/directories and social profiles, so 2d must classify results before creating leads | - |
| 2d | **Lead Finder + dedup** (done, verified live 2026-11-21) | `POST /api/agents/discover` (background run in `agent_runs`, per-campaign lock, interrupted-run cleanup), query planning that never repeats a query, deterministic pre-filter, Gemini classification with untrusted-data framing and a name-evidence guard, dedup by domain / source URL / name+country+city across campaigns, lead + source stored together, `GET /api/leads`, `GET /api/leads/:id`, `GET /api/agents/runs`. Live: 1 query → 17 results → 9 leads (2 Instagram-only) | - |
| 3a | **Website Analyzer** (done, verified live 2026-11-21) | `POST /api/leads/:id/analyze` (background run), SSRF-safe fetcher (public IPs only incl. IP literals and redirects, ports 80/443, size and time limits, gzip/br), robots.txt respected, HTML signals (title, meta, viewport, lang, H1, contact paths incl. WhatsApp, forms, structured data, copyright year, platform), evidence-only findings by severity, optional PageSpeed (key sent as header). Without a PageSpeed key the anonymous quota returns 429, so scores are skipped | `PAGESPEED_API_KEY` for scores |
| 3b | **Business Researcher** (done, verified live end-to-end incl. database 2026-11-21) | Analysis pipeline `POST /api/leads/:id/analyze` (website step + research step, each its own agent run), research web search filtered by name evidence, numbered sources (S/W/F) with server-side citation enforcement, NATY service catalogue, `lead_analyses` incl. services offered / operational needs / data gaps (migration `20261121020000`), lead status `new → researching → analyzed`, numbers in facts must appear in the cited source (re-cited or demoted otherwise), audit findings citable as facts, Gemini timeout/5xx fallback with SDK retries disabled, daily free-tier quota detected and the exhausted model skipped until reset | - |
| 3c | **Lead Scoring** (done, verified live end-to-end incl. database 2026-11-21) | Pipeline step `lead_scoring`: rule-based `website_opportunity` and `info_availability`, Gemini-judged `digital_potential` / `service_fit` / `buying_potential` with evidence ids (no evidence → 0 points, assumptions do not count), server-computed total and priority matching the DB constraints, `lead_scores` + `leads.latest_score/priority`, `qualified` at the campaign `min_score`. Research-discovered websites are adopted (if no other lead owns the domain) and audited before scoring. Live: Jakarta Dental Care website found → audited → 44/100 low | - |
| 3d | API testing | Integration tests against a Supabase branch/dev project; Postman/HTTP collection | Dev database |
| 4 | **Dashboard** (done, verified in the browser 2026-11-21) | Next.js 16 App Router in `dashboard/`, plain CSS design system (OKLCH tokens, light + dark, responsive), Indonesian UI. Pages: login, Overview (pipeline funnel, leads ready for review, active campaigns, recent runs), Lead Explorer (search, filters, sorting, pagination), Lead Detail (score breakdown with hoverable evidence ids, research facts vs assumptions, website audit, sources, run analysis with auto-refresh), Campaign Manager (create/edit with field-level validation, status actions, find leads, run history), Activity log + run detail. Server-only API client (key never reaches the browser, bundle scanned), signed session cookie, `proxy.js` + per-page/per-action session checks. Backend: `GET /api/analytics`, `priority` lead filter | Replace shared password with per-user auth before production |
| 3e | **Hybrid AI mode** (done 2026-11-24) | `AI_MODE` off / assist / full and `AI_ASSIST_MIN_SCORE`; rules research (cited facts from OSM listing, audit signals and web search; presence, listings, own-website detection; opportunity table) and rules scoring for the three judged criteria; workflow runs rules first and adds a Gemini pass for promising leads (web search reused), or Gemini first with a rules fallback; analysis no longer requires Gemini; discovery without Gemini uses Geoapify only; dashboard shows the method | Tune the rule weights with real sales feedback |
| 5a | **Outreach drafts and human approval** (done 2026-11-24) | Outreach generator (evidence-based Indonesian/English templates for e-mail and WhatsApp, optional one-shot Gemini rewrite checked for invented numbers and links, opt-out line always present), Outreach Center (list by status, edit, approve with confirmation, reject with reason, copy, record manual send), communication log (reply, meeting, bounce, opt-out → suppression list, open drafts cancelled), overview counts; migration `20261124000000_suppression_by_lead.sql`. Nothing is sent automatically | Phase 5b: e-mail provider choice (SMTP / API), sending limits, bounce handling |
| 5b | **Automatic e-mail sending** (done 2026-11-25, tested with a fake SMTP transport; not yet sent through a real mailbox) | SMTP via nodemailer behind a kill switch (`OUTREACH_SENDING_ENABLED=false` by default), e-mail drafts only, a separate "Kirim email sekarang" click after approval, suppression check, daily limit over any 24 hours, minimum days between messages to a lead or address, draft claimed as `sending` before the SMTP call, refused sends back to `approved` and interrupted sends `failed` for a person to check, plain text with `List-Unsubscribe`, SMTP login check in health/`check:integrations`; migration `20261125000000_outreach_sending.sql` | Choose the sending mailbox (SPF/DKIM), read replies and bounces from the mailbox |
| 6 | n8n automation, follow-up suggestions, analytics, deployment | Per CLAUDE.md phase 6 | Deployment details |
7. **Gemini free-tier quotas are small.** Measured on 2026-11-21: `gemini-3.8-flash` allows **20 generate requests per day per project** on the free tier (`GenerateRequestsPerDayPerProjectPerModel-FreeTier`). Each discovery query and each lead analysis uses one request. When a model's daily quota is used up the service skips it until the reset time reported by Google and uses the fallback model; when every model is exhausted, discovery and analysis return `503 GEMINI_QUOTA_EXHAUSTED` before spending Tavily credits. Check current limits at https://aistudio.google.com (rate limits page); a paid Gemini key removes this ceiling.
