import { normalizeUrl } from '../../utils/normalize.js';

const clip = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// Numbers every piece of evidence so the model can cite it (S1, W1, F1 ...)
// and the server can check each citation afterwards.
export function buildResearchSources({ lead, audit, searchResults = [] }) {
  const sources = [];
  const seen = new Set();
  const add = (kind, url, title, content) => {
    const key = normalizeUrl(url) ?? url;
    if (!url || seen.has(key)) return;
    seen.add(key);
    sources.push({ id: '', kind, url, title: clip(title, 200) || null, content });
  };

  for (const source of lead.sources ?? []) {
    add('discovery', source.source_url, source.raw_data?.title, clip(source.raw_data?.snippet, 800));
  }

  const signals = audit?.raw_result?.signals;
  if (signals) {
    const websiteUrl = audit.final_url ?? audit.url;
    seen.delete(normalizeUrl(websiteUrl) ?? websiteUrl);
    add('website', websiteUrl, signals.title, clip([signals.metaDescription, signals.textExcerpt].filter(Boolean).join('\n'), 4000));
  }

  for (const result of searchResults) {
    add('web_search', result.url, result.title, clip(result.snippet, 600));
  }

  let s = 0;
  for (const source of sources) {
    if (source.kind === 'website') source.id = 'W1';
    else source.id = `S${(s += 1)}`;
  }

  const findings = (audit?.findings ?? []).map((finding, index) => ({
    id: `F${index + 1}`,
    finding_id: finding.id,
    severity: finding.severity,
    title: finding.title,
    evidence: clip(finding.evidence, 300),
  }));

  const auditFacts = audit
    ? {
        audited_at: audit.audited_at,
        url: audit.url,
        final_url: audit.final_url,
        reachable: audit.is_reachable,
        http_status: audit.http_status,
        uses_https: audit.uses_https,
        platform: signals?.platform ?? null,
        contact_links: signals?.links ?? null,
        forms: signals?.forms ?? null,
        social_profiles: signals?.socialProfiles ?? {},
        pagespeed: {
          performance: audit.performance_score,
          seo: audit.seo_score,
          accessibility: audit.accessibility_score,
        },
      }
    : null;

  const knownUrls = new Set(
    [
      ...sources.map((source) => source.url),
      ...Object.values(signals?.socialProfiles ?? {}),
      lead.website_url,
    ]
      .filter(Boolean)
      .map((url) => normalizeUrl(url) ?? url),
  );

  return { sources, findings, auditFacts, knownUrls };
}
