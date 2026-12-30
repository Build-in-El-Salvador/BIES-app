/**
 * What the staff pages share, from the design study (GAPS F33): the staff
 * queue (a browse head with its filter key, a search field, a two-way seg,
 * a section head and rose rows that end in a status tag), its notes, and the
 * dates staff lists show. Styles: design/areas/staff.css (`lks-`).
 */
import { Children, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Bell, MoreHorizontal, RotateCcw, Search } from 'lucide-react';
import { Empty, PageTitle, Row, SearchField, SectionHead, Seg, STROKE, Tag } from '../../design/kit';

/** Scrolls a row of filters sideways until the one in use is in the middle. */
function showChosen(row) {
    const on = row?.querySelector('[aria-pressed="true"]');
    if (on) row.scrollLeft += on.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - on.offsetWidth) / 2;
}

/** Filter pills under a list's filters, on one row that scrolls sideways when they don't fit. `chosen`: which one is on. */
export function FilterPills({ label, chosen, children }) {
    const row = useRef(null);
    // The pills come in with the list.
    const count = Children.count(children);
    useEffect(() => { showChosen(row.current); }, [chosen, count]);
    return <div ref={row} className="lk-chips lks-pills-row" role="group" aria-label={label}>{children}</div>;
}

/**
 * A staff list. `rows`: { id, title, meta, tag, tone (good | warm), onClick,
 * to, lead (a picture in place of the icon), onMenu (the row's menu: press and hold, right-click or ⋯) }. `state`: loading, error or ready. `filter`: the ListFilter key's
 * { label, onClick, active, expanded }. `seg`: { items, value, onChange,
 * className }. A row's `date` sits beside its title, then `bell`: who on the
 * team is waiting for me there.
 */
export function StaffQueue({ title, icon, tone = 'rose', filter, search, onSearch, searchLabel, seg, afterSeg, section, rows, state, onRetry, empty, more, before, children }) {
    const { t } = useTranslation();
    const segBox = useRef(null);
    const segValue = seg?.value;
    // Filters that scroll sideways on a phone: the one in use is in view.
    useEffect(() => {
        showChosen(segBox.current?.querySelector('.lks-seg-many'));
    }, [segValue, state]);
    return <>
        <PageTitle title={title} filter={filter} />
        {before}
        {onSearch && <SearchField value={search} onChange={onSearch} placeholder={searchLabel} />}
        {seg && <div ref={segBox}><Seg label={title} items={seg.items} value={seg.value} onChange={seg.onChange} className={seg.className} /></div>}
        {afterSeg}
        {section && <SectionHead title={section} />}
        {state === 'loading' && !rows.length ? <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>
            : state === 'error' ? <StaffError onRetry={onRetry}>{t('lks.queue.failed')}</StaffError>
                : rows.length ? <div className="lk-list lks-list">{rows.map((r) => {
                    // Someone needs me there: a bell beside the name, and the tag on the line below, so the name fits.
                    const bell = r.bell != null;
                    const title = r.date || bell ? <span className="lks-row-title"><span className="lks-row-name">{r.title}</span>
                        {r.date && <span className="lks-row-date">{r.date}</span>}{bell && <BellMark name={r.bell} />}</span> : r.title;
                    const row = <Row key={r.id} icon={r.icon || icon} tone={tone} lead={r.lead}
                        title={title} meta={r.meta} to={r.to} onClick={r.onClick} className={[r.className, bell && 'lks-hasbell'].filter(Boolean).join(' ') || undefined}
                        end={r.tag ? <Tag tone={r.tone}>{r.tag}</Tag> : undefined} aria-haspopup={r.onClick ? 'dialog' : undefined} />;
                    // A row with a menu (Staff → Buildy): press and hold, right-click or ⋯.
                    return r.onMenu ? <MenuRow key={r.id} name={r.name ?? r.title} onMenu={r.onMenu}>{row}</MenuRow> : row;
                })}</div>
                    : <Empty icon={empty?.icon || Search} title={empty?.title || t('lks.queue.noMatch')}>{empty?.hint ?? t('lks.queue.noMatchHint')}</Empty>}
        {more}
        {children}
    </>;
}

/** The bell on a row: someone on the team is waiting for me there. */
export function BellMark({ name }) {
    const { t } = useTranslation();
    return <span className="lks-bell" role="img" aria-label={t('lks.team.bell', { name: name || t('lks.menu.alert.someone') })}><Bell strokeWidth={2.2} aria-hidden="true" /></span>;
}

/** A filter with its count, and a dot when something in it waits for me. */
export function SegLabel({ label, count, bell }) {
    const { t } = useTranslation();
    return <>{label}{count != null && <span className="lks-seg-count">{count}</span>}
        {bell && <span className="lks-seg-bell" role="img" aria-label={t('lks.team.segBell')} />}</>;
}

// ─── Row menus (Staff → Buildy, BuildyMenu.jsx) ───────────────────────────────

const PRESS_MS = 550;

/**
 * A row that opens its menu on a long press or a right-click, with a ⋯
 * button for anyone who'd rather tap (and for keyboards and screen readers).
 * The click that ends a long press doesn't open the row as well.
 */
export function MenuRow({ name, onMenu, children }) {
    const timer = useRef(null);
    const start = useRef(null);
    const pressed = useRef(0);
    const clear = () => { clearTimeout(timer.current); timer.current = null; };
    useEffect(() => clear, []);
    const down = (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        pressed.current = 0;
        start.current = [event.clientX, event.clientY];
        clear();
        timer.current = setTimeout(() => {
            timer.current = null;
            pressed.current = Date.now();
            navigator.vibrate?.(10);
            onMenu();
        }, PRESS_MS);
    };
    const move = (event) => {
        if (timer.current && start.current && Math.hypot(event.clientX - start.current[0], event.clientY - start.current[1]) > 10) clear();
    };
    const click = (event) => {
        if (pressed.current && Date.now() - pressed.current < 1200) { event.preventDefault(); event.stopPropagation(); }
        pressed.current = 0;
    };
    return <div className="lks-menu-row" onPointerDown={down} onPointerMove={move} onPointerUp={clear} onPointerCancel={clear} onPointerLeave={clear}
        onClickCapture={click} onContextMenu={(event) => { event.preventDefault(); clear(); onMenu(); }}>
        {children}
        <RowMenuButton name={name} onClick={onMenu} />
    </div>;
}

/** The ⋯ button itself (also on an application's or a chat's page). */
export function RowMenuButton({ name, onClick }) {
    const { t } = useTranslation();
    return <button type="button" className="lks-more-btn" aria-label={t('lks.menu.more', { name })} aria-haspopup="dialog"
        onPointerDown={(event) => event.stopPropagation()} onContextMenu={(event) => event.stopPropagation()} onClick={onClick}>
        <MoreHorizontal strokeWidth={STROKE} aria-hidden="true" />
    </button>;
}

/** "Press and hold a row, or tap ⋯, for more", in the words for a mouse on a computer. */
export function MenuHint() {
    const { t } = useTranslation();
    const mouse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches;
    return <p className="lk-meta lks-menu-hint">{t(mouse ? 'lks.menu.hintMouse' : 'lks.menu.hint')}</p>;
}

/** "Show more", under a list that has more pages. */
export function MoreButton({ onClick, busy }) {
    const { t } = useTranslation();
    return <button type="button" className="lk-textlink lks-more" onClick={onClick} disabled={busy}>
        {busy ? t('lks.queue.loading') : t('lks.queue.more')}</button>;
}

/** Something that didn't work, with an optional "Try again". */
export function StaffError({ children, onRetry }) {
    const { t } = useTranslation();
    return <p className="lks-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" /><span>{children}</span>
        {onRetry && <button type="button" className="lk-textlink" onClick={onRetry}><RotateCcw strokeWidth={STROKE} aria-hidden="true" />{t('lks.queue.retry')}</button>}
    </p>;
}

/** A muted note (what a page or a sheet needs you to know). */
export const StaffNote = ({ children, role }) => <p className="lks-note" role={role}>{children}</p>;

/** A line with an icon, as the study's point(): a sheet's subject. */
export function Point({ icon: Icon, children }) {
    return <span className="lk-meta lks-point">{Icon && <Icon strokeWidth={STROKE} aria-hidden="true" />}<span>{children}</span></span>;
}

/** A sheet's labelled block of text (the report sheet's "Reason", "Details"). */
export function SheetPart({ title, children }) {
    return <div className="lks-part"><h3>{title}</h3>{children}</div>;
}

/** The "Filter and sort" key's label, with what's chosen after it. */
export const filterLabel = (t, title, chosen) => [t('lks.queue.filterNamed', { name: title }), ...chosen.filter(Boolean)].join(' · ');

const DAY = 86_400_000;
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };

/** "Today", "Yesterday" or "Dec 1" (and the year when it isn't this one). */
export function dayLabel(value, t, lang) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const days = Math.round((startOfDay(Date.now()) - startOfDay(date)) / DAY);
    if (days === 0) return t('lks.dates.today');
    if (days === 1) return t('lks.dates.yesterday');
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(date);
}

/** When something happened, short: "Today, 3:04 PM", "Dec 15, 3:04 PM" ("today, 3:04 PM" mid-sentence). */
export function stamp(value, t, lang, midSentence = false) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return '';
    const day = dayLabel(value, t, lang);
    const lower = midSentence && [t('lks.dates.today'), t('lks.dates.yesterday')].includes(day);
    return (lower ? day.toLowerCase() : day) + ', ' + new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(date);
}

/** "14 min ago", "3 h ago", "2 d ago". */
export function ago(value, t) {
    const minutes = Math.max(1, Math.round((Date.now() - new Date(value).getTime()) / 60000));
    if (minutes < 60) return t('lks.dates.minutes', { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return t('lks.dates.hours', { count: hours });
    return t('lks.dates.days', { count: Math.floor(hours / 24) });
}

/** A date and time in full, for a sheet. */
export const fullDate = (value, lang) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

/** Whether a row matches the search: every word somewhere in its text. */
export function matches(query, ...parts) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const text = parts.filter(Boolean).join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
}

/** The study's name sorts for a list: [value, label] pairs. */
export const nameSorts = (t, usual) => [['', usual || t('lks.queue.sortUsual')], ['name', t('lks.queue.sortName')], ['reverseName', t('lks.queue.sortReverse')]];

/** Sorts rows by `name(row)` as the sort says; '' keeps the server's order. */
export function sortRows(rows, sort, name) {
    if (!sort) return rows;
    const collator = new Intl.Collator(undefined, { sensitivity: 'base' });
    const sorted = [...rows].sort((a, b) => collator.compare(name(a) || '', name(b) || ''));
    return sort === 'reverseName' ? sorted.reverse() : sorted;
}

/** A value that settles: the search box's text, 300 ms after the last key. */
export function useDebounced(value, ms = 300) {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), ms);
        return () => clearTimeout(timer);
    }, [value, ms]);
    return debounced;
}

/**
 * A list the server pages: `fetchPage(page)` answers { items, total }. Loads
 * page 1 whenever `deps` change; `load(n)` adds page n (or starts over at 1).
 * Only the latest request counts.
 */
export function usePaged(fetchPage, deps) {
    const [state, setState] = useState({ items: [], total: 0, page: 0, status: 'loading' });
    const ask = useRef(0);
    const load = useCallback(async (page = 1) => {
        const n = ++ask.current;
        setState((s) => ({ ...s, status: 'loading' }));
        try {
            const { items, total } = await fetchPage(page);
            if (n !== ask.current) return;
            setState((s) => ({ items: page > 1 ? [...s.items, ...items] : items, total: total ?? items.length, page, status: 'ready' }));
        } catch {
            if (n === ask.current) setState((s) => ({ ...s, status: 'error' }));
        }
    }, deps);
    useEffect(() => { load(1); }, [load]);
    const replace = useCallback((item) => setState((s) => ({ ...s, items: s.items.map((x) => (x.id === item.id ? { ...x, ...item } : x)) })), []);
    return { ...state, load, replace };
}

/** A server answer of { data, pagination } as usePaged wants it. */
export const pageOf = (res) => ({ items: Array.isArray(res?.data) ? res.data : [], total: res?.pagination?.total });

/** "95% agreed · 20 decisions · Ready", or that there's nothing to score yet. */
export function scoreLine(t, score) {
    if (!score) return undefined;
    if (!score.decisions) return t('lks.explorer.score.none');
    return [t('lks.explorer.score.short', { percent: score.percent, count: score.decisions }),
        t(score.ready ? 'lks.explorer.score.ready' : 'lks.explorer.score.learning')].join(' · ');
}
