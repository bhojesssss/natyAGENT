# NATY AI Client Acquisition Agent

Internal AI-assisted client acquisition platform for NATY (Nusantara Technology).
Project rules and architecture: [CLAUDE.MD](CLAUDE.MD). Current status and roadmap: [docs/mvp-0.1-plan.md](docs/mvp-0.1-plan.md).

```
backend/              Express API (Node.js, ES modules)
  server.js
  src/{agents,config,controllers,middlewares,repositories,routes,services,utils,workflows}
  scripts/            checks, live smoke tests, demo data
  test/               node:test suites
dashboard/            Next.js 16 internal dashboard (App Router, plain CSS)
database/migrations/  SQL migrations for Supabase PostgreSQL
docs/
```

## Dashboard

Internal web UI for the NATY team: Dashboard ("Perlu tindakan" task list built from the pipeline, headline counts, last-30-days stats with a leads-per-day chart, pipeline, top qualified leads, recent agent activity), Lead Explorer (status tabs, search, advanced filters, sorting), Lead Detail (progress steps, a "Langkah berikutnya" card with the one action to take, score breakdown with evidence, research facts vs assumptions, website audit, sources), Campaign Manager (create, edit, activate / pause / resume / complete / archive, "find leads" with the reason when it is unavailable), Outreach drafts (review → approve → send by e-mail from the dashboard, or send manually and mark sent) and the agent log (every run with input, output, errors, tokens, duration). The sidebar groups pages in workflow order and shows counts of work waiting; press `/` or `Ctrl+K` to search leads. An in-app guide at `/panduan` explains the workflow, statuses, scoring, evidence codes, AI modes and common questions. UI language: Indonesian.

```bash
cd dashboard
npm install
cp .env.example .env.local   # then fill in the values
npm run dev                  # http://localhost:3000 (the backend must be running)
```

| Variable | Notes |
|---|---|
| `BACKEND_API_URL` | e.g. `http://localhost:4000` |
| `BACKEND_API_KEY` | The backend's `INTERNAL_API_KEY` |
| `DASHBOARD_PASSWORD` | Shared team password, min 12 characters. Each person also enters their name at login. |
| `DASHBOARD_SESSION_SECRET` | Min 32 characters; signs the session cookie (HMAC-SHA256, 12-hour sessions) |

Security model: every backend call happens on the Next.js server with the API key from the environment; nothing secret is shipped to the browser (verified by scanning the client bundle). `proxy.js` redirects unauthenticated requests to `/login`, and every page and server action verifies the signed session again. Login attempts with a wrong password are slowed down. Before production, replace the shared password with per-user accounts (e.g. Supabase Auth).

Demo data for trying the UI without spending API quota: `node backend/scripts/seed-demo.js` (creates `[demo]` records) and `node backend/scripts/seed-demo.js --clean`.

## Backend setup

Requirements: Node.js 20.12+.

```bash
cd backend
npm install
cp .env.example .env      # then fill in the values
```

| Variable | Required for | Notes |
|---|---|---|
| `INTERNAL_API_KEY` | all protected endpoints | ≥ 32 chars. Without it protected routes return 503. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | database | Supabase → Project Settings → API. Backend only. |
| `AI_MODE`, `AI_ASSIST_MIN_SCORE` | Research and scoring | `off` (rules only), `assist` (default: rules for every lead, Gemini for leads scoring ≥ `AI_ASSIST_MIN_SCORE`, default 50), `full` (Gemini first, rules fallback). See *AI modes* below. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | AI (Gemini) | Free key: https://aistudio.google.com/apikey. Model is verified against the Gemini Models API at health check. |
| `GEOAPIFY_API_KEY` | Business discovery (Phase 2b) | Free plan: 3,000 credits/day, no credit card, at https://myprojects.geoapify.com. Data is OpenStreetMap: attribution required, results may be stored. `GEOAPIFY_RESULTS_PER_QUERY` (default 50) sets places per query. |
| `TAVILY_API_KEY` | Web search (Phase 2c) | Free plan: 1,000 credits/month at https://app.tavily.com (basic search = 1 credit). Verified via the Tavily usage endpoint. |
| `PAGESPEED_API_KEY` | Website Analyzer (optional) | Google Cloud Console → enable "PageSpeed Insights API" → create API key. Without it PageSpeed scores are skipped (the anonymous quota is exhausted); all other website checks still run. |
| `GOOGLE_PLACES_API_KEY` | — | Not used: replaced by Geoapify for the MVP (Google Cloud billing required). |

In `NODE_ENV=production` the server refuses to start without the auth, Supabase and Gemini variables.

Gemini free tier: content may be used by Google to improve its products, and rate limits are per Google Cloud project (see AI Studio). Switch to a paid key before processing sensitive data or running at volume.

## Database

Apply every file in `database/migrations/` **in filename order** to a **development** Supabase project, either:

- Supabase Dashboard → SQL Editor → paste the file → Run, or
- `psql "<connection string>" -f database/migrations/<file>.sql`

| Migration | Adds |
|---|---|
| `20261121000000_initial_schema.sql` | All tables, constraints, triggers and RLS |
| `20261121020000_lead_analyses_research_details.sql` | `services_offered`, `operational_needs`, `data_gaps` on `lead_analyses` (Business Researcher) |
| `20261123000000_lead_sources_geoapify.sql` | Allows `geoapify` and `openstreetmap` as `lead_sources.source_type` (Geoapify discovery) |
| `20261124000000_suppression_by_lead.sql` | Lets an opt-out suppress a lead that has no known e-mail or phone (Outreach) |
| `20261125000000_outreach_sending.sql` | Draft status `sending`, send rules for interrupted sends, indexes for the daily limit (automatic e-mail sending) |

`GET /api/health/integrations` and `npm run check:integrations` report pending migrations that add columns. Migrations that only change constraints (`20261124…`, `20261125…`) cannot be detected that way; a request that needs them answers `DB_SCHEMA_OUTDATED`.

All tables have RLS enabled without policies, so only the service-role key can access them.
The schema enforces at the database level that an outbound `sent` event requires a human-approved draft and a recipient that is not on the suppression list.

## Deploy the backend to Vercel

`backend/server.js` is the only Express entrypoint: locally it listens on `HOST:PORT`; on Vercel (`VERCEL` is set) it is exported as the default handler and Vercel runs it as one Function with Fluid compute.

1. Vercel → New Project → import this repository. **Root Directory: `backend`**. Framework preset: Express (detected). No build command.
2. Add the environment variables from `backend/.env` (Production): `NODE_ENV=production`, `TRUST_PROXY=1`, `INTERNAL_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL` (and the fallback/AI settings you use), `GEOAPIFY_API_KEY`, `TAVILY_API_KEY`, the `OUTREACH_*` and `SMTP_*` values. `HOST`/`PORT` are not used on Vercel.
3. Deploy, then check `https://<project>.vercel.app/api/health` (200) and `/api/health/integrations` with the `x-api-key` header.
4. In the site that hosts the dashboard, set `AGENT_API_URL=https://<project>.vercel.app` and `AGENT_API_KEY=<INTERNAL_API_KEY>`.

How the agent behaves there:

- Searches and analyses answer at once and keep running after the response through `waitUntil`, within the Function's maximum duration (Hobby and Pro default: 300 s). One search or analysis takes well under that.
- Several instances can run at once, so on start-up only runs older than 35 minutes are marked interrupted, and the "one run per job" lock is per instance.
- Vercel's Hobby plan is for personal, non-commercial use; running NATY's acquisition tool there needs the Pro plan.

## Run & test

```bash
npm run dev                  # http://localhost:4000
npm test                     # unit + HTTP tests (no credentials needed)
npm run check:syntax         # syntax + import check for every module
npm run check:integrations   # Supabase schema + Gemini model verification
npm run check:integrations -- --live-ai   # also sends one small Gemini structured-output request
npm run check:integrations -- --live-search   # also runs one Tavily search (1 credit)
npm run check:integrations -- --live-places   # also checks every mapped Geoapify category in one Places search (a few credits)
npm run smoke:campaigns      # live Campaign API test against the dev database (creates and deletes test rows)
npm run smoke:discovery      # live lead discovery for one query (1 Tavily credit + 1 Gemini call); add -- --keep to keep the data
npm run smoke:website        # live website audits through the API (default: 3 dental clinic sites); --url=<site> to choose
npm run smoke:research       # live analysis pipeline (audit + research + scoring) for 2 sample leads; -- --dry writes nothing to the database
```

Endpoints so far (all except `/api/health` need `x-api-key: <INTERNAL_API_KEY>` or `Authorization: Bearer <INTERNAL_API_KEY>`):

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness (public) |
| GET | `/api/health/integrations` | Supabase schema check, Gemini model verification, provider key presence |
| POST | `/api/campaigns` | Create a campaign (starts as `draft`) |
| GET | `/api/campaigns?status=&country=&limit=&offset=` | List campaigns, newest first |
| GET | `/api/campaigns/:id` | Campaign detail |
| PATCH | `/api/campaigns/:id` | Edit targeting fields (not `status`; archived campaigns are read-only) |
| POST | `/api/campaigns/:id/{activate,pause,resume,complete,archive}` | Status changes |
| POST | `/api/agents/discover` | Start the Lead Finder for an active campaign (runs in the background, returns `202`) |
| GET | `/api/agents/runs?campaign_id=&agent=&status=` | Agent run history |
| GET | `/api/agents/runs/:id` | Run status, totals, errors, tokens and duration |
| GET | `/api/leads?campaign_id=&country=&industry=&city=&status=&min_score=&has_website=&q=&sort=&order=` | Lead Explorer list (`sort`: `discovered_at`, `score`, `name`) |
| GET | `/api/leads/:id` | Lead detail with source attribution, `latest_website_audit`, `latest_analysis` and `latest_score` |
| POST | `/api/leads/:id/generate-outreach` | Write a draft (`{ "channel": "email" | "whatsapp" }`, optional) from the lead's evidence-backed opportunities; status `pending_approval` |
| POST | `/api/leads/:id/communication` | Record `replied`, `meeting_booked`, `opt_out`, `bounced` or `note` (opt-out and bounce add the contact to the suppression list) |
| GET | `/api/outreach?status=&lead_id=&campaign_id=` | Drafts, newest first |
| GET, PATCH | `/api/outreach/:id` | Draft with its history; edit `subject`, `body`, `recipient` while pending |
| POST | `/api/outreach/:id/{approve,reject}` | Human decision (`reviewer` required; `reason` to reject) |
| POST | `/api/outreach/:id/mark-sent` | Record that a person sent the approved text (`reviewer`, optional `note`) |
| GET | `/api/outreach/sending` | Whether automatic e-mail sending is available, the From address, the daily limit and what is left of it |
| POST | `/api/outreach/:id/send` | Send an approved e-mail draft through SMTP (`reviewer` required). Refused when sending is off (`SENDING_DISABLED`), SMTP is not set up, the draft is not approved or not e-mail, the lead is suppressed, the daily limit is reached (`429`) or the lead was contacted too recently (`RECENTLY_CONTACTED`) |
| POST | `/api/leads/:id/analyze` | Run the analysis pipeline for a lead (background, returns `202`). Optional body `{ "steps": ["website_analysis", "business_research", "lead_scoring"] }` |

### Campaigns

```json
POST /api/campaigns
{
  "name": "Dental clinics Jakarta",
  "target_country_code": "ID",
  "target_cities": ["Jakarta", "Bandung"],
  "target_industries": ["Dental clinic"],
  "lead_limit": 50,
  "min_score": 60,
  "preferred_language": "id"
}
```

Only `name` and `target_country_code` (ISO 3166-1 alpha-2) are required. Defaults: `lead_limit` 50, `min_score` 60, `preferred_language` `id` for Indonesia and `en` elsewhere.

Status lifecycle: `draft → active ⇄ paused → completed → archived` (`archive` is allowed from any non-archived status). Invalid changes return `409 INVALID_STATUS_TRANSITION`.

### Lead discovery

```json
POST /api/agents/discover
{ "campaign_id": "<uuid>", "max_queries": 3 }
```

The campaign must be `active` and have at least one target industry. Each run takes the next unused queries (default `LEAD_FINDER_MAX_QUERIES_PER_RUN=3`) from two sources:

**Geoapify Places** (when `GEOAPIFY_API_KEY` is set) — structured OpenStreetMap data, no Gemini request:

1. each industry is mapped to Geoapify place categories (e.g. "Klinik gigi" → `healthcare.dentist`, "Cafe" → `catering.cafe`); industries without a category (e.g. "Kontraktor") are left to web search;
2. each target city (or the whole country when no city is set) is geocoded once per run to a boundary, then places of those categories inside it are requested (`GEOAPIFY_RESULTS_PER_QUERY` per page, up to 5 pages per industry × city; a short page means later pages are skipped);
3. places without a name, in another country, public facilities (puskesmas, state schools, government operators) and NATY's own site are dropped, as are branches of large chains: places with an OpenStreetMap Wikidata brand, names on the list in `backend/src/agents/lead-finder/chains.js` (edit it to add chains), and untagged branches of a brand seen in the same run. Mid-sized local chains are kept, since their head office can be a client;
4. the lead is stored with the OpenStreetMap address, website, phone and e-mail when listed, and the source keeps the OSM id, categories, listed contact fields and the attribution. A missing website on OpenStreetMap is not treated as evidence that the business has none: the analysis pipeline still searches for it.

**Web search** (Tavily + Gemini):

1. searches Tavily (1 credit, up to 20 results) in the campaign's country;
2. drops results that can never be a single business (directories, marketplaces, news, listicle titles, government sites, social posts, NATY's own site);
3. asks Gemini to classify the rest — search content is passed as untrusted data — and keeps only a business's own website or social profile whose name appears in the result text.

Order: first Places page of every industry × city, web search for industries without a place category, further Places pages, then web search for the remaining industries. Both sources skip duplicates by website domain, source id (OSM id or URL), and name + country + city, across all campaigns, and stop at the campaign's `lead_limit`. If Gemini's quota is used up, Places queries still run.

Poll `GET /api/agents/runs/:id` for the outcome. A query whose classification fails is recorded in `output.errors` and retried by the next run; if Gemini's daily quota runs out the run stops (`output.stopped_reason: ai_quota_exhausted`) instead of spending more Tavily credits. Runs interrupted by a server restart are marked `failed` at startup.

### Gemini availability (free tier)

Every Gemini call tries `GEMINI_MODEL`, then each of `GEMINI_FALLBACK_MODELS`, on overload, rate limit, timeout or 5xx. Agents then wait 15 s, 45 s and 120 s before trying the chain again. Free-tier daily quotas are small (20 requests per day for `gemini-3.8-flash` on 2026-11-21): a model whose daily quota is used up is skipped until Google's reported reset time, and when every model is exhausted `POST /api/agents/discover` and `POST /api/leads/:id/analyze` answer `503 GEMINI_QUOTA_EXHAUSTED` with the time it becomes available again. `GET /api/health/integrations` shows the current quota state.

### Outreach (Phase 5)

No message leaves the system without a person approving it, and an approved message is only sent when a person sends it:

1. **Draft** — on a lead with an evidence-backed opportunity, "Buat draft pesan" writes an e-mail or WhatsApp draft in the campaign's language (`outreach_generator` run). The message is about the highest-priority opportunity and only states what the evidence shows: a missing website (with the social profiles and listings that were found, and an apology in case a site exists), up to two audit findings in plain words, delivery-platform listings, or a missing booking flow. It never mentions prices, discounts, free work, results, clients or portfolio, and always ends with an opt-out sentence ("balas STOP"). With `AI_MODE` assist/full, Gemini rewrites it once (no retries); the AI text is rejected in favour of the template if it contains a number or link that is not in the evidence. The recipient is the business's public e-mail or phone when known.
2. **Review** — in the Outreach Center the reviewer edits the recipient, subject and text (the generated version is kept in `original_body`), ticks "Saya sudah membaca pesan ini…", and approves or rejects with a reason. The reviewer's dashboard name is stored with the decision.
3. **Send** — either:
   - **by e-mail from the dashboard** (when `OUTREACH_SENDING_ENABLED=true` and SMTP is set up): on an approved e-mail draft the reviewer ticks "Kirim sekarang ke …" and clicks "Kirim email sekarang". The backend checks the suppression list, the daily limit (`OUTREACH_DAILY_SEND_LIMIT` automatic sends in any 24 hours) and the gap since the last message to that lead or address (`OUTREACH_MIN_DAYS_BETWEEN_MESSAGES`, manual sends included), claims the draft (`sending`, so a second click cannot send it twice) and sends it as plain text with a `List-Unsubscribe` header. Success writes a `sent` event (`provider: smtp`, with the SMTP message id) and moves the lead to `contacted`. If the server refused the message the draft goes back to `approved` with a `failed` event; if the connection dropped mid-send the draft becomes `failed` ("perlu dicek") because the message may have left, and a person checks the Sent folder before recording it as sent or sending again. A draft stuck in `sending` for 5 minutes is treated the same way.
   - **manually**: the reviewer copies the approved text, sends it from their own mailbox or WhatsApp, and clicks "Tandai sudah dikirim" (`provider: manual`). WhatsApp is always manual.
4. **Follow the conversation** — replies, meetings, bounces and opt-outs are recorded on the lead. An opt-out adds the lead (and its contact) to `suppression_list`, cancels open drafts and marks the lead `lost`; suppressed leads cannot get new drafts, approvals or sent records. The database enforces the same rules: a `sent` event needs an approved draft and a recipient that is not suppressed.

Set `OUTREACH_SENDER_NAME` (and optionally `OUTREACH_SENDER_TITLE`, `OUTREACH_COMPANY_ADDRESS`) so drafts are signed by a real person.

#### Turning on automatic e-mail sending (Phase 5b)

1. Apply `database/migrations/20261125000000_outreach_sending.sql`.
2. Pick the mailbox the e-mails come from: a real NATY address that receives replies (opt-outs arrive as replies), on a domain with SPF and DKIM records. Fill `OUTREACH_FROM_EMAIL` and the SMTP settings in `backend/.env` (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`; Gmail / Google Workspace needs an App Password).
3. Run `npm run check:integrations`: it connects and logs in to the SMTP server without sending anything.
4. To try the flow without e-mailing anyone, point SMTP at a local catcher such as Mailpit (`SMTP_HOST=localhost`, `SMTP_PORT=1025`) and send drafts whose recipient is your own address.
5. Set `OUTREACH_SENDING_ENABLED=true` and restart the backend. Setting it back to `false` stops all automatic sending at once.

Replies, bounces that arrive later by e-mail and opt-outs are not read from the mailbox yet: record them on the lead page.

### AI modes (hybrid)

Gemini's free tier allows only a few requests a day and is sometimes overloaded, so research and scoring also exist as fixed rules (`model: rules-v1`). They use the same evidence ids and the same storage, but only state what structured data shows:

- **Rules research** — facts from the discovery listing (OpenStreetMap category, address, phone, opening hours), the website audit signals (HTTPS, platform, contact links, forms, checkout, linked social profiles) and the research web search (social profiles, GoFood / GrabFood / Tokopedia / Traveloka … listings, an own website whose domain carries the business name). "No website" is only concluded after a web search. Opportunities come from a fixed table (no website → website for that kind of business; serious audit issues → modernise; missing contact paths → landing page; no booking flow for clinics, salons, hotels, schools → booking app; delivery-platform listings → direct ordering; shop without checkout → online store), each citing its evidence. Services offered are never guessed.
- **Rules scoring** — `digital_potential`, `service_fit` and `buying_potential` get points per evidence item (e.g. customer-facing business +8, high-priority opportunity +6, social profile +3, platform listing +2), each tied to a V#/O# id; the other two criteria were already rules.

| `AI_MODE` | Research and scoring | Gemini requests per analysed lead |
|---|---|---|
| `off` | Rules only. Web-search discovery is disabled (it needs Gemini); Geoapify discovery still works. | 0 |
| `assist` (default) | Rules for every lead; leads whose rule score reaches `AI_ASSIST_MIN_SCORE` get a second, Gemini-judged pass that reuses the same web search (no extra Tavily credit). If Gemini fails, the rule result stays. | 0, or 2 for promising leads |
| `full` | Gemini first; from the first Gemini failure on, the rest of the pipeline uses rules. | 2 |

The pipeline output records `ai_mode`, `ai_assist` (`succeeded` / `skipped` with the reason / `failed`) and `ai_fallback`; the dashboard shows "dinilai aturan" or "dinilai AI" on every analysis and score.

### Lead analysis pipeline

`POST /api/leads/:id/analyze` returns a pipeline run (`agent_name: system`) and runs, in order:

1. **Website analysis** (`website_analyzer`) — evidence-only audit of the lead's website; optional, a failure does not stop the pipeline.
2. **Business research** (`business_researcher`) — one extra Tavily search (`"<business name>" <city>`, 1 credit; results must contain the business name) plus Gemini analysis over numbered sources: discovery snippets (`S…`), the website text (`W1`) and audit findings (`F…`). The server then enforces the evidence rules: facts without a valid citation become low-confidence assumptions, every number in a fact must appear in the cited source (otherwise the fact is re-cited to the source that contains it, or demoted), opportunities without evidence are dropped, social/listing URLs that do not appear in the sources are removed, and at most 3 NATY services are recommended, each backed by an opportunity. Stored in `lead_analyses`.
   - If the lead has no `website_url` and research reports the business's own website (on a domain seen in the sources, not a social network or directory, not owned by another lead), the URL is stored on the lead and the website analysis runs again for it (`input.reason: website_found_by_research`).
3. **Lead scoring** (`lead_scoring`) — 0-100 score stored in `lead_scores`, copied to `leads.latest_score` / `leads.priority`:

| Criterion | Max | How |
|---|---|---|
| `website_opportunity` | 25 | Rule. Unreachable site 23, HTTP error 22, otherwise audit issues weighted high 6 / medium 3 / low 1; no website found 20; unmeasured site estimated from research (basic 12, adequate 6, strong 2, unknown 10) |
| `digital_potential` | 25 | Gemini, with a rubric |
| `service_fit` | 20 | Gemini, with a rubric |
| `info_availability` | 15 | Rule. Website 4, social/listings 3, location 2, contact channel 3, services described 2, three or more sources 1 |
| `buying_potential` | 15 | Gemini, with a rubric |

   Gemini cites evidence ids (`V#` verified facts, `O#` opportunities, `F#` audit findings); points without at least one such id are set to 0, assumptions (`A#`) do not count as evidence, and every value is clamped to its cap. The server computes the total and priority (80+ high, 60-79 medium, below 60 low). A lead at or above the campaign's `min_score` (default 60) becomes `qualified` for human review; below it stays `analyzed`. `reasoning` keeps each criterion's points, basis, explanation and evidence. The score is an estimated sales opportunity, not a guarantee of purchasing intent.

Each step is its own `agent_runs` row with `input.parent_run_id` pointing at the pipeline run. The lead moves `new → researching → analyzed` (→ `qualified` when the score reaches the threshold); if research fails it goes back to `new`, if only scoring fails it stays `analyzed`. A status set by a person outside this flow is never overwritten. See *Gemini availability* above for how model failures and quotas are handled.
