// Turns measured data into audit findings. Every finding carries the
// evidence it is based on; nothing here is inferred by AI.

const finding = (id, category, severity, title, evidence) => ({ id, category, severity, title, evidence });

const BOT_BLOCK_STATUS = new Set([401, 403, 429]);

function availabilityFindings({ page, fetchError, robotsAllowed }) {
  if (!robotsAllowed) {
    return [finding('robots_disallowed', 'availability', 'info', 'robots.txt asks automated tools not to fetch the homepage', 'Homepage HTML was not fetched; only external checks were used.')];
  }
  if (fetchError) {
    const severity = fetchError.code === 'WEB_BLOCKED_ADDRESS' || fetchError.code === 'WEB_INVALID_URL' ? 'info' : 'high';
    const title = {
      WEB_DNS_NOT_FOUND: 'The domain does not resolve',
      WEB_TLS_ERROR: 'The HTTPS certificate is invalid or untrusted',
      WEB_TIMEOUT: 'The website did not respond in time',
      WEB_CONNECTION_REFUSED: 'The server refused the connection',
      WEB_TOO_MANY_REDIRECTS: 'The website redirects in a loop',
    }[fetchError.code] ?? 'The website could not be loaded';
    return [finding('site_unreachable', 'availability', severity, title, `${fetchError.code}: ${fetchError.message}${fetchError.details?.reason ? ` (${fetchError.details.reason})` : ''}`)];
  }

  const out = [];
  if (BOT_BLOCK_STATUS.has(page.status)) {
    out.push(finding('analyzer_blocked', 'availability', 'info', 'The website refused automated access', `HTTP ${page.status}; it may still work in a browser.`));
  } else if (page.status >= 400) {
    out.push(finding('http_error', 'availability', 'high', 'The homepage returns an error', `HTTP ${page.status} at ${page.finalUrl}`));
  }
  if (!page.finalUrl.startsWith('https://')) {
    out.push(finding('no_https', 'security', 'high', 'The website is not served over HTTPS', `Final URL: ${page.finalUrl}`));
  }
  if (page.firstByteMs > 1800) {
    out.push(finding('slow_server_response', 'performance', 'medium', 'The server responds slowly', `First byte after ${page.firstByteMs} ms (single measurement from the NATY server).`));
  }
  if (page.redirects.length >= 3) {
    out.push(finding('redirect_chain', 'performance', 'low', 'The homepage goes through several redirects', page.redirects.map((r) => `${r.status} ${r.from} -> ${r.to}`).join('; ')));
  }
  if (page.truncated) {
    out.push(finding('very_large_html', 'performance', 'low', 'The homepage HTML is very large', 'HTML exceeded the 2 MB analysis limit.'));
  }
  return out;
}

function pageFindings(signals, { countryCode, currentYear }) {
  const out = [];
  if (!signals.viewport) {
    out.push(finding('missing_viewport', 'mobile', 'high', 'No mobile viewport is defined', 'No <meta name="viewport"> tag; the page is likely not mobile friendly.'));
  } else if (!/width\s*=\s*device-width/i.test(signals.viewport)) {
    out.push(finding('fixed_viewport', 'mobile', 'medium', 'The viewport is not set to the device width', `viewport="${signals.viewport}"`));
  }

  if (!signals.title) {
    out.push(finding('missing_title', 'seo', 'medium', 'The homepage has no title', 'No <title> element.'));
  } else if (signals.title.length < 10 || signals.title.length > 70) {
    out.push(finding('title_length', 'seo', 'low', 'The page title length is outside 10-70 characters', `"${signals.title}" (${signals.title.length} characters)`));
  }
  if (!signals.metaDescription) {
    out.push(finding('missing_meta_description', 'seo', 'medium', 'No meta description', 'Search results will show an automatic snippet.'));
  }
  if (signals.h1Count === 0) {
    out.push(finding('missing_h1', 'seo', 'low', 'No H1 heading on the homepage', 'No <h1> element found.'));
  }
  if (!signals.lang) {
    out.push(finding('missing_lang', 'seo', 'low', 'The page language is not declared', 'No lang attribute on <html>.'));
  }
  if (!signals.structuredDataTypes.length) {
    out.push(finding('no_structured_data', 'seo', 'low', 'No structured data for search engines', 'No JSON-LD (e.g. LocalBusiness) found.'));
  }
  if (!signals.openGraph.title && !signals.openGraph.image) {
    out.push(finding('no_social_preview', 'seo', 'low', 'No social sharing preview tags', 'No og:title or og:image meta tags.'));
  }

  const { phone, email, whatsapp } = signals.links;
  if (!signals.forms && !phone && !email && !whatsapp) {
    out.push(finding('no_contact_path', 'conversion', 'high', 'No direct way to contact the business on the homepage', 'No contact form, tel:, mailto: or WhatsApp link found.'));
  } else {
    if (countryCode === 'ID' && !whatsapp) {
      out.push(finding('no_whatsapp_link', 'conversion', 'medium', 'No WhatsApp contact link', 'No wa.me or api.whatsapp.com link on the homepage.'));
    }
    if (!signals.forms) {
      out.push(finding('no_contact_form', 'conversion', 'low', 'No enquiry form on the homepage', `Contact links found: phone ${phone}, email ${email}, WhatsApp ${whatsapp}.`));
    }
  }

  if (signals.copyrightYear && signals.copyrightYear <= currentYear - 2) {
    out.push(finding('outdated_copyright', 'content', 'medium', 'The footer copyright year is outdated', `Latest year shown: ${signals.copyrightYear}. The site may not be actively maintained.`));
  }
  if (signals.wordCount < 150) {
    out.push(finding('thin_content', 'content', 'medium', 'The homepage has very little text', `${signals.wordCount} words of visible text.`));
  }
  if (signals.images.total >= 3 && signals.images.missingAlt / signals.images.total > 0.5) {
    out.push(finding('images_missing_alt', 'accessibility', 'low', 'Most images have no alt text', `${signals.images.missingAlt} of ${signals.images.total} images.`));
  }
  if (signals.platform) {
    out.push(finding('platform_detected', 'technology', 'info', `Built with ${signals.platform}`, 'Detected from page markup.'));
  }
  return out;
}

function pageSpeedFindings({ pageSpeed, pageSpeedError, pageSpeedConfigured }) {
  if (!pageSpeedConfigured) {
    return [finding('pagespeed_unavailable', 'performance', 'info', 'PageSpeed analysis was skipped', 'PAGESPEED_API_KEY is not configured.')];
  }
  if (pageSpeedError) {
    return [finding('pagespeed_unavailable', 'performance', 'info', 'PageSpeed analysis failed', `${pageSpeedError.code}: ${pageSpeedError.details?.reason ?? pageSpeedError.message}`)];
  }
  if (!pageSpeed) return [];

  const out = [];
  const { scores, metrics } = pageSpeed;
  if (scores.performance !== null) {
    if (scores.performance < 50) out.push(finding('poor_performance', 'performance', 'high', 'Poor mobile performance score', `PageSpeed mobile performance ${scores.performance}/100.`));
    else if (scores.performance < 90) out.push(finding('average_performance', 'performance', 'medium', 'Mobile performance needs improvement', `PageSpeed mobile performance ${scores.performance}/100.`));
  }
  if (metrics.lcpMs !== null) {
    if (metrics.lcpMs > 4000) out.push(finding('slow_lcp', 'performance', 'high', 'Main content loads slowly on mobile', `Largest Contentful Paint ${(metrics.lcpMs / 1000).toFixed(1)} s (good is 2.5 s or less).`));
    else if (metrics.lcpMs > 2500) out.push(finding('slow_lcp', 'performance', 'medium', 'Main content could load faster on mobile', `Largest Contentful Paint ${(metrics.lcpMs / 1000).toFixed(1)} s (good is 2.5 s or less).`));
  }
  if (metrics.cls !== null && metrics.cls > 0.25) {
    out.push(finding('layout_shift', 'performance', 'medium', 'The layout shifts while loading', `Cumulative Layout Shift ${metrics.cls.toFixed(2)} (good is 0.1 or less).`));
  }
  if (scores.seo !== null && scores.seo < 80) {
    out.push(finding('low_seo_score', 'seo', 'medium', 'Low PageSpeed SEO score', `PageSpeed SEO ${scores.seo}/100.`));
  }
  if (scores.accessibility !== null && scores.accessibility < 70) {
    out.push(finding('low_accessibility_score', 'accessibility', 'low', 'Low accessibility score', `PageSpeed accessibility ${scores.accessibility}/100.`));
  }
  return out;
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2, info: 3 };

export function buildFindings({ page, fetchError, robotsAllowed, signals, pageSpeed, pageSpeedError, pageSpeedConfigured, countryCode, currentYear }) {
  const findings = [
    ...availabilityFindings({ page, fetchError, robotsAllowed }),
    ...(signals ? pageFindings(signals, { countryCode, currentYear }) : []),
    ...pageSpeedFindings({ pageSpeed, pageSpeedError, pageSpeedConfigured }),
  ];
  return findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
