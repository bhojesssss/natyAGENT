'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Icon } from '@/components/icons';
import { logout } from '@/lib/actions';

// Grouped in the order the work happens: find prospects, then reach out.
const NAV_GROUPS = [
  {
    label: 'Ringkasan',
    items: [
      { href: '/', label: 'Dashboard', icon: 'dashboard' },
      { href: '/panduan', label: 'Panduan', icon: 'guide' },
    ],
  },
  {
    label: 'Prospek',
    items: [
      { href: '/campaigns', label: 'Campaign', icon: 'campaign', detail: true },
      { href: '/leads', label: 'Semua lead', icon: 'leads', detail: true },
      { href: '/leads?status=qualified&sort=score', label: 'Lead qualified', icon: 'star', count: 'qualified', when: (s) => s.get('status') === 'qualified' },
    ],
  },
  {
    label: 'Outreach',
    items: [
      { href: '/outreach', label: 'Perlu disetujui', icon: 'approve', count: 'pending', countTone: 'attention', detail: true, when: (s) => !s.get('status') || s.get('status') === 'pending_approval' },
      { href: '/outreach?status=approved', label: 'Siap dikirim', icon: 'send', count: 'approved', countTone: 'attention', when: (s) => s.get('status') === 'approved' },
      { href: '/outreach?status=sent', label: 'Terkirim', icon: 'sent', when: (s) => s.get('status') === 'sent' },
    ],
  },
  {
    label: 'Sistem',
    items: [{ href: '/activity', label: 'Log agent', icon: 'activity', count: 'failed', countTone: 'alert', detail: true }],
  },
];

const ALL_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

function activeHref(pathname, search) {
  let best = null;
  let bestScore = 0;
  for (const item of ALL_ITEMS) {
    const path = item.href.split('?')[0];
    let score = 0;
    if (pathname === path) score = item.when ? (item.when(search) ? 2 : 0) : 1;
    else if (item.detail && path !== '/' && pathname.startsWith(`${path}/`)) score = 1;
    if (score > bestScore) {
      best = item.href;
      bestScore = score;
    }
  }
  return best;
}

function NavLinks({ counts }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const current = activeHref(pathname, search);
  return NAV_GROUPS.map((group) => (
    <div key={group.label} className="nav-group">
      <span className="label-caps">{group.label}</span>
      {group.items.map((item) => {
        const count = item.count ? counts?.[item.count] ?? 0 : 0;
        return (
          <Link key={item.href} href={item.href} aria-current={item.href === current ? 'page' : undefined}>
            <Icon name={item.icon} />
            {item.label}
            {count > 0 ? (
              <span className={`count ${item.countTone ?? ''}`}>
                {count}
                <span className="visually-hidden"> item</span>
              </span>
            ) : null}
          </Link>
        );
      })}
    </div>
  ));
}

const SECTIONS = [
  { path: '/panduan', group: 'Ringkasan', label: 'Panduan' },
  { path: '/campaigns/new', group: 'Prospek', label: 'Campaign baru', parent: { href: '/campaigns', label: 'Campaign' } },
  { path: '/campaigns', group: 'Prospek', label: 'Campaign', detail: 'Detail campaign' },
  { path: '/leads', group: 'Prospek', label: 'Lead', detail: 'Detail lead' },
  { path: '/outreach', group: 'Outreach', label: 'Draft pesan', detail: 'Draft' },
  { path: '/activity', group: 'Sistem', label: 'Log agent', detail: 'Detail run' },
];

function trailFor(pathname) {
  if (pathname === '/') return { group: 'Ringkasan', items: [{ label: 'Dashboard' }] };
  for (const section of SECTIONS) {
    if (pathname === section.path) {
      return { group: section.group, items: [...(section.parent ? [section.parent] : []), { label: section.label }] };
    }
    if (section.detail && pathname.startsWith(`${section.path}/`)) {
      return { group: section.group, items: [{ href: section.path, label: section.label }, { label: section.detail }] };
    }
  }
  return { group: 'NATY', items: [{ label: 'Halaman' }] };
}

function QuickSearch() {
  const inputRef = useRef(null);
  useEffect(() => {
    function onKey(event) {
      const target = event.target;
      const typing = target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if ((event.key === '/' && !typing) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <form action="/leads" method="get" role="search" className="quick-search">
      <Icon name="search" size={16} />
      <label htmlFor="quick-search" className="visually-hidden">
        Cari lead berdasarkan nama bisnis
      </label>
      <input ref={inputRef} id="quick-search" name="q" type="search" placeholder="Cari lead…" autoComplete="off" />
      <kbd aria-hidden="true">/</kbd>
    </form>
  );
}

export function AppFrame({ user, counts, children }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const trail = trailFor(pathname);
  const waiting = (counts?.pending ?? 0) + (counts?.approved ?? 0);
  const initials = user
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="shell" data-nav-open={open}>
      <aside className="sidebar" id="sidebar" aria-label="Navigasi">
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <Link href="/" className="brand">
            <span className="brand-mark" aria-hidden="true">
              N
            </span>
            <span className="brand-name">
              <strong>NATY</strong>
              <span className="brand-sub">Client Acquisition</span>
            </span>
          </Link>
          <button type="button" className="icon-button sidebar-close" onClick={() => setOpen(false)} aria-label="Tutup menu">
            <Icon name="close" />
          </button>
        </div>
        <nav className="nav" aria-label="Navigasi utama">
          <Suspense fallback={null}>
            <NavLinks counts={counts} />
          </Suspense>
        </nav>
        <div className="user">
          <span className="avatar" aria-hidden="true">
            {initials || '?'}
          </span>
          <span className="user-name">
            <strong>{user}</strong>
            <span>Tim NATY</span>
          </span>
          <form action={logout}>
            <button type="submit" className="icon-button" aria-label="Keluar" title="Keluar">
              <Icon name="logout" size={17} />
            </button>
          </form>
        </div>
      </aside>
      <button type="button" className="backdrop" aria-label="Tutup menu" tabIndex={-1} onClick={() => setOpen(false)} />
      <div className="frame">
        <div className="sheet">
          <header className="topbar">
            <button type="button" className="icon-button menu-button" onClick={() => setOpen(true)} aria-label="Buka menu" aria-controls="sidebar" aria-expanded={open}>
              <Icon name="panel" />
            </button>
            <nav aria-label="Posisi halaman">
              <ol className="trail">
                <li>{trail.group}</li>
                {trail.items.map((item, index) => (
                  <li key={item.label}>
                    {item.href ? <Link href={item.href}>{item.label}</Link> : <span aria-current={index === trail.items.length - 1 ? 'page' : undefined}>{item.label}</span>}
                  </li>
                ))}
              </ol>
            </nav>
            <div className="topbar-tools">
              <QuickSearch />
              <Link
                href={counts?.pending ? '/outreach' : counts?.approved ? '/outreach?status=approved' : '/outreach'}
                className="icon-button"
                aria-label={waiting ? `${waiting} pesan menunggu tindakan` : 'Tidak ada pesan yang menunggu tindakan'}
                title={waiting ? `${waiting} pesan menunggu tindakan` : 'Tidak ada pesan yang menunggu'}
              >
                <Icon name="bell" />
                {waiting ? <span className="dot">{waiting > 9 ? '9+' : waiting}</span> : null}
              </Link>
            </div>
          </header>
          <main className="main" id="main">
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}

export function SubmitButton({ children, pendingText = 'Memproses…', className = 'button primary', name, value, disabled }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} name={name} value={value} disabled={pending || disabled} aria-busy={pending}>
      {pending ? pendingText : children}
    </button>
  );
}

// Re-renders the page while background agent work is running.
export function AutoRefresh({ active, intervalMs = 4000 }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs, router]);
  if (!active) return null;
  return (
    <span className="badge tone-info is-running" role="status">
      Proses berjalan · diperbarui otomatis
    </span>
  );
}

// Copies a draft for sending from the person's own mailbox or WhatsApp.
export function CopyButton({ text, label = 'Salin teks', className = 'button' }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? 'Tersalin ✓' : label}
    </button>
  );
}

const tipDate = new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const axisDate = (iso) => `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}`;

function niceStep(max) {
  const raw = Math.max(1, max) / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * power).find((step) => step >= raw);
}

// Single-series daily bar chart. The peak day is drawn in ink and labelled;
// every bar has a hover/focus tooltip, and the table view holds all values.
export function DailyBarChart({ data, unit, caption }) {
  const [active, setActive] = useState(null);
  const max = Math.max(0, ...data.map((d) => d.value));
  const step = niceStep(max);
  const top = Math.max(step * 4, 1);
  const ticks = [0, 1, 2, 3, 4].map((i) => i * step);
  const peak = max > 0 ? data.findIndex((d) => d.value === max) : -1;
  const shown = active === null ? null : data[active];

  return (
    <figure className="stack" style={{ margin: 0 }}>
      <div className="chart" onPointerLeave={() => setActive(null)}>
        <div className="chart-axis" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} style={{ bottom: `${(tick / top) * 100}%` }}>
              {tick}
            </span>
          ))}
        </div>
        <div className="chart-plot">
          {ticks.map((tick) => (
            <span key={tick} className={`chart-grid ${tick === 0 ? 'base' : ''}`} style={{ bottom: `${(tick / top) * 100}%` }} aria-hidden="true" />
          ))}
          <div className="chart-bars">
            {data.map((d, index) => (
              <button
                key={d.date}
                type="button"
                className={`chart-bar ${index === peak ? 'peak' : ''}`}
                aria-label={`${tipDate.format(new Date(d.date))}: ${d.value} ${unit}`}
                onPointerEnter={() => setActive(index)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
              >
                {d.value > 0 ? (
                  <span style={{ height: `${(d.value / top) * 100}%` }}>{index === peak && active === null ? <em className="peak-label">{d.value}</em> : null}</span>
                ) : null}
              </button>
            ))}
          </div>
          {shown ? (
            <div className="chart-tip" role="status" style={{ left: `${((active + 0.5) / data.length) * 100}%`, top: `${(1 - shown.value / top) * 100}%` }}>
              <strong>
                {shown.value} {unit}
              </strong>
              <span>{tipDate.format(new Date(shown.date))}</span>
            </div>
          ) : null}
        </div>
        <div className="chart-x" aria-hidden="true">
          {data.map((d, index) => (
            <span key={d.date} className={`${index === data.length - 1 ? 'today' : ''} ${(data.length - 1 - index) % 5 ? 'minor' : ''}`}>
              <i>{axisDate(d.date)}</i>
            </span>
          ))}
        </div>
      </div>
      <details className="disclosure">
        <summary>Lihat sebagai tabel</summary>
        <div className="table-wrap" style={{ maxHeight: 260 }}>
          <table className="table">
            <caption className="visually-hidden">{caption}</caption>
            <thead>
              <tr>
                <th scope="col">Tanggal</th>
                <th scope="col" className="num">
                  Jumlah {unit}
                </th>
              </tr>
            </thead>
            <tbody>
              {[...data].reverse().map((d) => (
                <tr key={d.date}>
                  <td>{tipDate.format(new Date(d.date))}</td>
                  <td className="num">{d.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
