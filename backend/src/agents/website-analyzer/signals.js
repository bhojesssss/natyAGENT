// Extracts observable facts from a page's HTML. Only measured signals are
// returned; interpretation happens in findings.js.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©' };

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

const cleanText = (html) =>
  decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

function attribute(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  if (!match) return null;
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
}

function collectTypes(node, types) {
  if (Array.isArray(node)) {
    node.forEach((item) => collectTypes(item, types));
  } else if (node && typeof node === 'object') {
    const type = node['@type'];
    if (typeof type === 'string') types.add(type);
    if (Array.isArray(type)) type.forEach((t) => typeof t === 'string' && types.add(t));
    if (node['@graph']) collectTypes(node['@graph'], types);
  }
}

const SOCIAL_HOSTS = {
  instagram: /(^|\.)instagram\.com$/,
  facebook: /(^|\.)(facebook\.com|fb\.com)$/,
  tiktok: /(^|\.)tiktok\.com$/,
  linkedin: /(^|\.)linkedin\.com$/,
  youtube: /(^|\.)(youtube\.com|youtu\.be)$/,
  x: /(^|\.)(twitter\.com|x\.com)$/,
};

const WHATSAPP = /^(https?:\/\/)?(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com|chat\.whatsapp\.com)\b|^whatsapp:/i;

function detectPlatform(raw, generator) {
  const gen = (generator ?? '').toLowerCase();
  if (gen.includes('wordpress') || /\/wp-content\/|\/wp-includes\//i.test(raw)) return 'wordpress';
  if (gen.includes('wix') || /static\.wixstatic\.com|_wixCssImports|wix\.com/i.test(raw)) return 'wix';
  if (/cdn\.shopify\.com|Shopify\.theme/i.test(raw)) return 'shopify';
  if (gen.includes('squarespace') || /squarespace\.com/i.test(raw)) return 'squarespace';
  if (gen.includes('webflow') || /webflow\.(com|io)/i.test(raw)) return 'webflow';
  if (gen.includes('blogger') || /blogger\.com|blogspot\.com/i.test(raw)) return 'blogger';
  if (gen.includes('joomla')) return 'joomla';
  if (/__next|_next\/static/i.test(raw)) return 'nextjs';
  return gen ? gen.split(/\s+/)[0] : null;
}

export function extractSignals(html) {
  const raw = String(html ?? '');
  const withoutComments = raw.replace(/<!--[\s\S]*?-->/g, '');
  const jsonLd = [...withoutComments.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const markup = withoutComments
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template\b[\s\S]*?<\/template>/gi, ' ');

  const metas = [...markup.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  const meta = (key, value) => {
    const tag = metas.find((t) => (attribute(t, key) ?? '').toLowerCase() === value);
    return tag ? attribute(tag, 'content') : null;
  };
  const linkTags = [...markup.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  const linkHref = (rel) => {
    const tag = linkTags.find((t) => (attribute(t, 'rel') ?? '').toLowerCase().split(/\s+/).includes(rel));
    return tag ? attribute(tag, 'href') : null;
  };

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(markup);
  const htmlTag = /<html\b[^>]*>/i.exec(markup)?.[0] ?? '';
  const h1s = [...markup.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => cleanText(m[1])).filter(Boolean);
  const hrefs = [...markup.matchAll(/<a\b[^>]*>/gi)].map((m) => attribute(m[0], 'href')).filter(Boolean);
  const images = [...markup.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const forms = [...markup.matchAll(/<form\b[^>]*>/gi)].length;
  const bodyText = cleanText(/<body\b[^>]*>([\s\S]*)<\/body>/i.exec(markup)?.[1] ?? markup);

  const socialProfiles = {};
  for (const href of hrefs) {
    try {
      const host = new URL(href).hostname.toLowerCase();
      for (const [network, pattern] of Object.entries(SOCIAL_HOSTS)) {
        if (pattern.test(host)) socialProfiles[network] = href;
      }
    } catch {
      // relative or malformed link
    }
  }

  const structuredDataTypes = new Set();
  for (const block of jsonLd) {
    try {
      collectTypes(JSON.parse(block.trim()), structuredDataTypes);
    } catch {
      // ignore invalid JSON-LD
    }
  }

  const years = [...bodyText.matchAll(/(?:©|\(c\)|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map((m) => Number(m[1]));
  const generator = meta('name', 'generator');

  return {
    title: titleMatch ? cleanText(titleMatch[1]) || null : null,
    metaDescription: meta('name', 'description') || null,
    viewport: meta('name', 'viewport'),
    lang: attribute(htmlTag, 'lang'),
    canonical: linkHref('canonical'),
    openGraph: { title: meta('property', 'og:title'), image: meta('property', 'og:image') },
    h1: h1s.slice(0, 5),
    h1Count: h1s.length,
    wordCount: bodyText ? bodyText.split(/\s+/).length : 0,
    links: {
      total: hrefs.length,
      phone: hrefs.filter((h) => /^tel:/i.test(h)).length,
      email: hrefs.filter((h) => /^mailto:/i.test(h)).length,
      whatsapp: hrefs.filter((h) => WHATSAPP.test(h)).length,
    },
    forms,
    socialProfiles,
    images: { total: images.length, missingAlt: images.filter((tag) => attribute(tag, 'alt') === null).length },
    structuredDataTypes: [...structuredDataTypes],
    copyrightYear: years.length ? Math.max(...years) : null,
    platform: detectPlatform(raw, generator),
    // Visible text for the Business Researcher (third-party content: untrusted).
    textExcerpt: bodyText.slice(0, 4000),
    hasEcommerceSignals: /add[- ]to[- ]cart|keranjang|checkout|woocommerce|cdn\.shopify\.com/i.test(raw),
  };
}
