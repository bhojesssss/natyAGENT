import { ROBOTS_TOKEN } from '../../services/webFetcher.js';
import { silentLogger } from '../../utils/logger.js';
import { robotsAllows } from '../../utils/robots.js';
import { buildFindings } from './findings.js';
import { extractSignals } from './signals.js';

const NO_PAGESPEED_AFTER = new Set(['WEB_DNS_NOT_FOUND', 'WEB_BLOCKED_ADDRESS', 'WEB_INVALID_URL']);

const isHtml = (contentType) => !contentType || /text\/html|application\/xhtml\+xml/i.test(contentType);

const serializeError = (error) =>
  error ? { code: error.code ?? 'UNKNOWN', message: error.message, ...(error.details ? { details: error.details } : {}) } : null;

function countBySeverity(findings) {
  return findings.reduce((counts, f) => ({ ...counts, [f.severity]: (counts[f.severity] ?? 0) + 1 }), {});
}

export function createWebsiteAnalyzer({ fetcher, pageSpeed, audits, logger = silentLogger, now = () => new Date() }) {
  async function isAllowedByRobots(url) {
    const target = new URL(url);
    try {
      const robots = await fetcher.fetchPage(`${target.origin}/robots.txt`, { accept: 'text/plain', limit: 200_000 });
      if (robots.status !== 200) return true;
      return robotsAllows(robots.text, ROBOTS_TOKEN, target.pathname || '/');
    } catch {
      return true;
    }
  }

  async function analyze({ lead, runId = null }) {
    if (!lead.website_url) {
      return {
        audit: null,
        output: {
          status: 'no_website',
          message: 'The lead has no known website; only its other digital presence can be assessed.',
        },
      };
    }

    const url = lead.website_url;
    const robotsAllowed = await isAllowedByRobots(url);

    let page = null;
    let fetchError = null;
    if (robotsAllowed) {
      try {
        page = await fetcher.fetchPage(url);
      } catch (error) {
        fetchError = error;
      }
    }
    const signals = page && page.status < 400 && isHtml(page.contentType) ? extractSignals(page.text) : null;

    const pageSpeedConfigured = pageSpeed.isConfigured();
    let pageSpeedResult = null;
    let pageSpeedError = null;
    if (pageSpeedConfigured && !NO_PAGESPEED_AFTER.has(fetchError?.code)) {
      try {
        pageSpeedResult = await pageSpeed.run(url);
      } catch (error) {
        pageSpeedError = error;
      }
    }

    const findings = buildFindings({
      page,
      fetchError,
      robotsAllowed,
      signals,
      pageSpeed: pageSpeedResult,
      pageSpeedError,
      pageSpeedConfigured,
      countryCode: lead.country_code,
      currentYear: now().getUTCFullYear(),
    });

    const finalUrl = page?.finalUrl ?? pageSpeedResult?.finalUrl ?? null;
    const audit = await audits.create({
      lead_id: lead.id,
      agent_run_id: runId,
      url,
      final_url: finalUrl,
      strategy: 'mobile',
      is_reachable: page ? true : fetchError ? false : null,
      http_status: page?.status ?? null,
      uses_https: finalUrl ? finalUrl.startsWith('https://') : null,
      response_time_ms: page?.firstByteMs ?? null,
      performance_score: pageSpeedResult?.scores.performance ?? null,
      accessibility_score: pageSpeedResult?.scores.accessibility ?? null,
      seo_score: pageSpeedResult?.scores.seo ?? null,
      best_practices_score: pageSpeedResult?.scores.bestPractices ?? null,
      findings,
      raw_result: {
        robots_allowed: robotsAllowed,
        fetch: page
          ? {
              status: page.status,
              final_url: page.finalUrl,
              redirects: page.redirects,
              content_type: page.contentType,
              first_byte_ms: page.firstByteMs,
              total_ms: page.totalMs,
              truncated: page.truncated,
            }
          : null,
        signals,
        pagespeed: pageSpeedResult
          ? {
              metrics: pageSpeedResult.metrics,
              field_category: pageSpeedResult.fieldCategory,
              lighthouse_version: pageSpeedResult.lighthouseVersion,
              fetch_time: pageSpeedResult.fetchTime,
            }
          : null,
        errors: { fetch: serializeError(fetchError), pagespeed: serializeError(pageSpeedError) },
      },
      error: fetchError?.code ?? null,
      audited_at: now().toISOString(),
    });

    logger.info('Website audit stored', { leadId: lead.id, auditId: audit.id, findings: findings.length });
    return {
      audit,
      output: {
        status: 'audited',
        audit_id: audit.id,
        url,
        final_url: finalUrl,
        reachable: audit.is_reachable,
        http_status: audit.http_status,
        uses_https: audit.uses_https,
        findings_by_severity: countBySeverity(findings),
        pagespeed: pageSpeedResult
          ? pageSpeedResult.scores
          : { skipped: pageSpeedConfigured ? pageSpeedError?.code ?? 'NOT_RUN' : 'NOT_CONFIGURED' },
      },
    };
  }

  return { analyze };
}
