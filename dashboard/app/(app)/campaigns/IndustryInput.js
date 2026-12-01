'use client';

import { useId, useMemo, useRef, useState } from 'react';

const MAX_ITEMS = 30;
const MAX_OPTIONS = 6;
const MAX_RELATED = 6;
const WEB_ONLY_TITLE = 'Tidak ada kategori peta untuk industri ini, jadi hanya dicari lewat pencarian web.';

// Same normalisation as the backend's normalizeText, so the place rules it
// sends match here exactly as they match in the Lead Finder.
export function normalizeTerm(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const splitList = (text) =>
  String(text ?? '')
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

// Exact > prefix > word prefix > substring > one or two typos, so "kafe",
// "klinik gi" and "restorant" all find what was meant.
function termScore(term, query) {
  if (term === query) return 100;
  if (term.startsWith(query)) return 80;
  const words = term.split(' ');
  if (words.some((word) => word.startsWith(query))) return 65;
  if (query.length >= 3 && term.includes(query)) return 45;
  if (query.length >= 5) {
    const tolerance = query.length >= 8 ? 2 : 1;
    const close = (text) => text[0] === query[0] && editDistance(text.slice(0, query.length), query) <= tolerance;
    if (close(term) || words.some(close)) return 30;
  }
  return 0;
}

function useCatalog(options, language) {
  return useMemo(() => {
    if (!options?.industries?.length) return null;
    const entries = options.industries.map((entry, order) => {
      const label = language === 'en' ? entry.en : entry.id;
      const other = language === 'en' ? entry.id : entry.en;
      return {
        ...entry,
        order,
        label,
        other: other !== label ? other : null,
        names: [normalizeTerm(entry.id), normalizeTerm(entry.en)],
        terms: [label, other, ...entry.aliases].map(normalizeTerm),
      };
    });
    const rules = (options.place_rules ?? []).flatMap((rule) => {
      try {
        return [new RegExp(rule.pattern)];
      } catch {
        return [];
      }
    });
    const byName = (term) => {
      const key = normalizeTerm(term);
      return entries.find((entry) => entry.names.includes(key)) ?? null;
    };
    return {
      entries,
      byName,
      findEntry: (term) => {
        const key = normalizeTerm(term);
        return byName(term) ?? entries.find((entry) => entry.terms.includes(key)) ?? null;
      },
      mapsToPlaces: (term) => rules.some((rule) => rule.test(normalizeTerm(term))),
      groupLinks: options.group_links ?? {},
      starters: (options.starters ?? []).map(byName).filter(Boolean),
    };
  }, [options, language]);
}

export function IndustryInput({ id, name, defaultValue, options, language = 'id', describedBy, invalid }) {
  const catalog = useCatalog(options, language);
  const [items, setItems] = useState(() => splitList(defaultValue));
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [notice, setNotice] = useState('');
  const inputRef = useRef(null);
  const listId = useId();
  const hintId = useId();

  const chosenKeys = new Set(items.map(normalizeTerm));
  const chosenEntries = catalog ? items.map(catalog.findEntry).filter(Boolean) : [];
  const isChosen = (entry) => entry.names.some((key) => chosenKeys.has(key)) || chosenEntries.includes(entry);

  const query = normalizeTerm(draft);
  const suggestions =
    catalog && query
      ? catalog.entries
          .filter((entry) => !isChosen(entry))
          .map((entry) => ({ entry, score: Math.max(...entry.terms.map((term) => termScore(term, query))) + (termScore(entry.terms[0], query) ? 3 : 0) }))
          .filter((match) => match.score > 0)
          .sort((a, b) => b.score - a.score || a.entry.order - b.entry.order)
          .slice(0, MAX_OPTIONS)
          .map(({ entry }) => ({ key: entry.id, label: entry.label, other: entry.other, web: !entry.places }))
      : [];
  // Offer "add as typed" only once the text is not just the start of the top
  // suggestion; Enter or a comma still adds anything as typed.
  const stillTyping = suggestions.length > 0 && normalizeTerm(suggestions[0].label).startsWith(query);
  const custom = query && !stillTyping && !chosenKeys.has(query);
  const listOptions = custom
    ? [...suggestions, { key: '__custom', label: draft.trim(), custom: true, web: catalog ? !catalog.mapsToPlaces(draft) : false }]
    : suggestions;
  const showList = open && listOptions.length > 0;
  const activeIndex = Math.min(active, listOptions.length - 1);

  let related = [];
  if (catalog) {
    const groups = [];
    for (const entry of [...chosenEntries].reverse()) {
      for (const group of [entry.group, ...(catalog.groupLinks[entry.group] ?? [])]) if (!groups.includes(group)) groups.push(group);
    }
    const pool = groups.length ? groups.flatMap((group) => catalog.entries.filter((entry) => entry.group === group)) : catalog.starters;
    related = [...new Set(pool)].filter((entry) => !isChosen(entry)).slice(0, MAX_RELATED);
  }

  const webOnly = catalog ? items.filter((item) => !catalog.mapsToPlaces(item)) : [];
  const value = [...new Set([...items, draft.trim()].filter(Boolean))].join(', ');

  function add(labels) {
    const next = [...items];
    const keys = new Set(next.map(normalizeTerm));
    let skipped = false;
    for (const raw of labels) {
      const exactEntry = catalog?.byName(raw);
      const label = exactEntry ? exactEntry.label : raw.trim().slice(0, 100);
      const key = normalizeTerm(label);
      if (!key || keys.has(key)) continue;
      if (next.length >= MAX_ITEMS) {
        skipped = true;
        break;
      }
      keys.add(key);
      next.push(label);
    }
    setItems(next);
    setNotice(skipped ? `Maksimal ${MAX_ITEMS} industri per campaign.` : '');
  }

  function pick(option) {
    add([option.label]);
    setDraft('');
    setActive(0);
    setOpen(false);
    inputRef.current?.focus();
  }

  function remove(index) {
    setItems(items.filter((_, position) => position !== index));
    setNotice('');
    inputRef.current?.focus();
  }

  function onChange(event) {
    const text = event.target.value;
    if (/[,\n]/.test(text)) {
      const parts = text.split(/[,\n]/);
      add(parts.slice(0, -1).filter((part) => part.trim()));
      setDraft(parts.at(-1).trimStart());
    } else {
      setDraft(text);
    }
    setActive(0);
    setOpen(true);
  }

  function onKeyDown(event) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!listOptions.length) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setOpen(true);
      setActive(showList ? (activeIndex + step + listOptions.length) % listOptions.length : 0);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (showList) pick(listOptions[activeIndex]);
      else if (draft.trim()) pick({ label: draft.trim() });
    } else if (event.key === 'Escape' && showList) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === 'Backspace' && !draft && items.length) {
      event.preventDefault();
      remove(items.length - 1);
    }
  }

  return (
    <div className="industry-input">
      <div className="tag-field" data-invalid={invalid ? 'true' : undefined} onClick={(event) => event.target === event.currentTarget && inputRef.current?.focus()}>
        {items.map((item, index) => {
          const web = webOnly.includes(item);
          return (
            <span className="chip" key={item}>
              <span>{item}</span>
              {web ? (
                <span className="chip-flag" title={WEB_ONLY_TITLE}>
                  web
                </span>
              ) : null}
              <button type="button" className="chip-remove" aria-label={`Hapus ${item}`} onClick={() => remove(index)}>
                <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </span>
          );
        })}
        <div className="combo">
          <input
            ref={inputRef}
            id={id}
            type="text"
            className="tag-input"
            value={draft}
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            placeholder={items.length ? 'Tambah industri…' : 'Ketik industri, mis. cafe'}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showList}
            aria-controls={listId}
            aria-activedescendant={showList ? `${listId}-${activeIndex}` : undefined}
            aria-describedby={[describedBy, hintId].filter(Boolean).join(' ')}
            aria-invalid={invalid || undefined}
            onChange={onChange}
            onKeyDown={onKeyDown}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
          />
          <ul className="combo-list" id={listId} role="listbox" aria-label="Saran industri" hidden={!showList}>
            {listOptions.map((option, index) => (
              <li
                key={option.key}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                className={option.custom ? 'custom' : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => pick(option)}
              >
                <span className="combo-label">
                  {option.custom ? (
                    <span>
                      Tambah “<strong>{option.label}</strong>”
                    </span>
                  ) : (
                    <span>{option.label}</span>
                  )}
                  {option.other ? <span className="combo-other">{option.other}</span> : null}
                </span>
                {option.web ? (
                  <span className="chip-flag" title={WEB_ONLY_TITLE}>
                    web
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <input type="hidden" name={name} value={value} />

      {related.length ? (
        <div className="suggest-row">
          <span className="suggest-label">{chosenEntries.length ? 'Saran terkait' : 'Populer'}</span>
          {related.map((entry) => (
            <button type="button" key={entry.id} className="suggest-chip" onClick={() => pick({ label: entry.label })}>
              <span aria-hidden="true">+</span> {entry.label}
            </button>
          ))}
        </div>
      ) : null}

      <span className="hint" id={hintId}>
        {catalog
          ? 'Ketik lalu pilih saran dengan klik atau Enter. Tekan koma untuk menambah persis seperti yang diketik. Wajib minimal satu untuk mencari lead.'
          : 'Tekan Enter atau koma untuk menambah. Wajib minimal satu untuk mencari lead.'}
      </span>
      {webOnly.length ? (
        <span className="hint">
          <span className="chip-flag">web</span> {webOnly.map((item) => `“${item}”`).join(', ')} tidak punya kategori di peta, jadi hanya dicari lewat pencarian web.
        </span>
      ) : null}
      {notice ? (
        <span className="hint" role="status">
          {notice}
        </span>
      ) : null}
      <span className="visually-hidden" aria-live="polite">
        {showList ? `${listOptions.length} saran tersedia` : ''}
      </span>
    </div>
  );
}
