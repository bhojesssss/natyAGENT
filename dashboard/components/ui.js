import Link from 'next/link';
import { hostOf } from '@/lib/format';

export function Badge({ tone = 'neutral', children, running = false, plain = false }) {
  const classes = ['badge', `tone-${tone}`, running && 'is-running', plain && 'plain'].filter(Boolean).join(' ');
  return <span className={classes}>{children}</span>;
}

export function StatusBadge({ map, value }) {
  const entry = map[value] ?? { label: value ?? '—', tone: 'neutral' };
  return (
    <Badge tone={entry.tone} running={value === 'running' || value === 'researching'}>
      {entry.label}
    </Badge>
  );
}

const scoreTone = (score) => (score >= 80 ? 'accent' : score >= 60 ? 'warning' : 'neutral');

export function ScoreBar({ value, max = 100, label }) {
  if (value === null || value === undefined) return <span className="muted small">Belum dinilai</span>;
  const ratio = Math.max(0, Math.min(1, value / max));
  return (
    <span className="score" aria-label={label ?? `Skor ${value} dari ${max}`}>
      <span className="score-value">{value}</span>
      <span className="score-track" aria-hidden="true">
        <span className={`score-fill tone-${max === 100 ? scoreTone(value) : 'accent'}`} style={{ transform: `scaleX(${ratio})` }} />
      </span>
    </span>
  );
}

// URLs here come from map data, web pages and AI output: only http(s) links
// are rendered as links.
function isWebUrl(value) {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function ExternalLink({ href, children, className }) {
  if (!href) return null;
  if (!isWebUrl(href)) return <span className={className}>{children ?? String(href)}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={className}>
      {children ?? hostOf(href)}
    </a>
  );
}

export function ErrorNotice({ error, title = 'Data tidak dapat dimuat' }) {
  if (!error) return null;
  return (
    <div className="notice error" role="alert">
      <div>
        <strong>{title}.</strong> {error.message}
        {error.code ? <span className="mono small"> ({error.code})</span> : null}
      </div>
    </div>
  );
}

export function Empty({ title, children }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children ? <span>{children}</span> : null}
    </div>
  );
}

export function Pagination({ pathname, searchParams, limit, offset, total }) {
  const pageHref = (nextOffset) => {
    const params = new URLSearchParams(searchParams);
    if (nextOffset > 0) params.set('offset', String(nextOffset));
    else params.delete('offset');
    const query = params.toString();
    return query ? `${pathname}?${query}` : pathname;
  };
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + limit, total ?? offset + limit);
  const hasPrevious = offset > 0;
  const hasNext = total === null || total === undefined ? false : offset + limit < total;

  return (
    <nav className="pagination" aria-label="Halaman">
      <span>
        {from}–{to} dari {total ?? '?'}
      </span>
      <span className="row">
        {hasPrevious ? (
          <Link className="button quiet" href={pageHref(Math.max(0, offset - limit))}>
            ← Sebelumnya
          </Link>
        ) : null}
        {hasNext ? (
          <Link className="button quiet" href={pageHref(offset + limit)}>
            Berikutnya →
          </Link>
        ) : null}
      </span>
    </nav>
  );
}
