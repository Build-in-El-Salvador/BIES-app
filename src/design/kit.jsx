// The Luma design kit's building blocks (styles in luma-kit.css). Small and
// plain on purpose: each one is the study's markup with React around it.
// Icons are lucide components, passed in, drawn at the study's sizes with a
// 1.8 stroke.
import { useId } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BadgeCheck, ChevronRight, ListFilter, Plus, Search, TrendingUp } from 'lucide-react';

export const STROKE = 1.8;
export const TONES = ['fig', 'leaf', 'sky', 'rose', 'gold', 'sand'];
const toneClass = (tone) => (TONES.includes(tone) ? ' lk-tone-' + tone : '');
const cx = (...names) => names.filter(Boolean).join(' ');

/** A link (`to`, in the app), an outside link (`href`) or a button. */
export function Action({ to, href, onClick, className, children, type = 'button', state, replace, ...rest }) {
    if (to) return <Link to={to} state={state} replace={replace} className={className} onClick={onClick} {...rest}>{children}</Link>;
    if (href) return <a href={href} className={className} onClick={onClick} {...rest}>{children}</a>;
    return <button type={type} className={className} onClick={onClick} {...rest}>{children}</button>;
}

/**
 * The large page title, with an optional lede. `filter` ({ label, onClick,
 * active, expanded }) adds the ListFilter key and `add` ({ label, to |
 * onClick }) the "+" key; with either the row is a browse head, whose title
 * is a size smaller, as in the study.
 */
export function PageTitle({ title, lede, filter, add, browse = false, id, children }) {
    const heading = <h1 className="lk-title" id={id}>{title}</h1>;
    const head = filter || add || browse
        ? <div className={cx('lk-browse-head', filter && 'lk-with-filter')}>
            {heading}
            {filter && <button type="button" className={cx('lk-location-filter', filter.active && 'lk-active')}
                aria-label={filter.label} title={filter.label} aria-haspopup="dialog" aria-expanded={filter.expanded}
                onClick={filter.onClick}><ListFilter strokeWidth={STROKE} aria-hidden="true" /></button>}
            {add && <Action className="lk-listing-add" to={add.to} state={add.state} onClick={add.onClick}
                aria-label={add.label} title={add.label} aria-haspopup={add.to ? undefined : 'dialog'}>
                <Plus strokeWidth={STROKE} aria-hidden="true" /></Action>}
            {children}
        </div>
        : <>{heading}{children}</>;
    return <>{head}{lede && <p className="lk-lede">{lede}</p>}</>;
}

/** A section heading, with an optional "See all" (or other) link on the right. */
export function SectionHead({ title, action, as: Heading = 'h2', id }) {
    return <div className="lk-section-head">
        <Heading id={id}>{title}</Heading>
        {action && <Action to={action.to} onClick={action.onClick} state={action.state}>{action.label}</Action>}
    </div>;
}

/**
 * A button. `variant` is primary (dark), secondary or danger; `block` makes
 * it full width. `icon` is a lucide component drawn before the label.
 */
export function Btn({ variant = 'primary', block = false, icon: Icon, className, children, ...rest }) {
    return <Action className={cx('lk-btn', variant !== 'primary' && 'lk-' + variant, block && 'lk-block', className)} {...rest}>
        {Icon && <Icon strokeWidth={STROKE} aria-hidden="true" />}{children}
    </Action>;
}

/** A row of buttons. */
export const Actions = ({ children }) => <div className="lk-actions">{children}</div>;

export function SearchField({ value, onChange, placeholder, label, autoFocus, onKeyDown, inputRef, name }) {
    return <label className="lk-searchbox">
        <Search strokeWidth={STROKE} aria-hidden="true" />
        <input ref={inputRef} type="search" name={name} value={value} placeholder={placeholder} aria-label={label || placeholder}
            autoFocus={autoFocus} onKeyDown={onKeyDown} onChange={(e) => onChange(e.target.value, e)} />
    </label>;
}

/** The segmented control: `items` are [value, label] pairs, sharing the width. */
export function Seg({ items, value, onChange, label, className }) {
    return <div className={cx('lk-seg', className)} role="group" aria-label={label}>
        {items.map(([key, text]) => <button type="button" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>{text}</button>)}
    </div>;
}

/** A 40px tinted tile holding an icon. */
export function TileIcon({ icon: Icon, tone = 'sky', className, size }) {
    return <span className={cx('lk-tileicon', toneClass(tone), className)} aria-hidden="true">
        {Icon && <Icon strokeWidth={STROKE} size={size} />}
    </span>;
}

/**
 * A list row: a leading tile (`icon` + `tone`), picture (`pic`) or element
 * (`lead`), the label and an optional meta line, then `end` or a chevron.
 * With `to`, `href` or `onClick` it's a link or button; otherwise plain.
 */
export function Row({ icon, tone, pic, lead, title, meta, end, chevron = true, to, href, onClick, state, className, ...rest }) {
    const leading = lead || (pic ? <img className="lk-row-pic" src={pic} alt="" /> : icon ? <TileIcon icon={icon} tone={tone} /> : null);
    const interactive = Boolean(to || href || onClick);
    const inner = <>
        {leading}
        <span className="lk-rowtext"><strong>{title}</strong>{meta && <small>{meta}</small>}</span>
        {end}
        {interactive && chevron && !end && <ChevronRight className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" />}
    </>;
    if (!interactive) return <div className={cx('lk-row', className)} {...rest}>{inner}</div>;
    return <Action to={to} href={href} onClick={onClick} state={state} className={cx('lk-row', className)} {...rest}>{inner}</Action>;
}

/** Rows grouped in a white box. */
export const GroupBox = ({ children, className, ...rest }) => <div className={cx('lk-groupbox', className)} {...rest}>{children}</div>;

/** A small status pill: `tone` good (green) or warm (amber). */
export const Tag = ({ tone, children }) => <span className={cx('lk-tag', tone && 'lk-' + tone)}>{children}</span>;

/** A count pill (unread). */
export const Badge = ({ count, label }) => count > 0
    ? <span className="lk-badge" aria-label={label}>{count > 99 ? '99+' : count}</span> : null;

/** The empty state: an icon, a bold first line and a note. */
export function Empty({ icon: Icon, title, children }) {
    return <div className="lk-empty" role="status">
        {Icon && <Icon strokeWidth={STROKE} aria-hidden="true" />}
        <strong>{title}</strong>{children}
    </div>;
}

/**
 * A labelled form control. Pass the control as children, or `as` (input,
 * textarea or select) with its props. `hint` goes under the label.
 */
export function Field({ label, hint, as, children, className, id, ...control }) {
    const auto = useId();
    const fieldId = id || auto;
    let input = children;
    if (!input) {
        const Control = as || 'input';
        input = <Control id={fieldId} {...control} />;
    }
    return <label className={cx('lk-field', className)} htmlFor={children ? undefined : fieldId}>
        <span>{label}{hint && <> <small>{hint}</small></>}</span>
        {input}
    </label>;
}

/** An on/off switch (a checkbox with role="switch"). */
export function Switch({ checked, onChange, label, disabled, id, ...rest }) {
    return <input type="checkbox" role="switch" className="lk-switch" id={id} checked={!!checked} disabled={disabled}
        aria-label={label} onChange={(e) => onChange?.(e.target.checked, e)} {...rest} />;
}

/** A settings line: label on the left, a switch on the right. */
export function SettingRow({ label, icon, tone, checked, onChange, disabled }) {
    const id = useId();
    return <div className="lk-row lk-setting-row">
        {icon && <TileIcon icon={icon} tone={tone} />}
        <label className="lk-rowtext" htmlFor={id}><strong>{label}</strong></label>
        <Switch id={id} checked={checked} onChange={onChange} disabled={disabled} />
    </div>;
}

/** A grid of small tinted shortcuts (the study's quick tiles). */
export function QuickGrid({ items }) {
    return <div className="lk-quickgrid">
        {items.map(({ key, label, icon, tone, to, onClick, state }) => <Action key={key || to || label} className="lk-quick" to={to} state={state} onClick={onClick}>
            <TileIcon icon={icon} tone={tone} /><span>{label}</span>
        </Action>)}
    </div>;
}

/** A bordered card with a square picture, a title, a meta line and a chevron. */
export function ArtCard({ pic, art, title, meta, to, onClick, state }) {
    return <Action className="lk-artcard" to={to} onClick={onClick} state={state}>
        {art || (pic ? <img src={pic} alt="" loading="lazy" /> : <span className="lk-art" />)}
        <span className="lk-rowtext"><strong>{title}</strong>{meta && <small>{meta}</small>}</span>
        <ChevronRight className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" />
    </Action>;
}

/** A full-width photo card with an over-line and a name over a shade. */
export function FeatureCard({ pic, over, title, to, onClick, state }) {
    return <Action className="lk-feature" to={to} onClick={onClick} state={state}>
        {pic && <img src={pic} alt="" loading="lazy" />}
        <span className="lk-shade" />
        <span className="lk-feature-copy">{over && <small>{over}</small>}<strong>{title}</strong></span>
    </Action>;
}

/**
 * An event highlight. `official`: the light card with "Official BIES event";
 * otherwise the dark photo card of a community highlight. `meta` is when,
 * `place` where (a venue's name), `reason` who's behind it.
 */
export function EventPick({ official, pic, label, title, meta, place, reason, to, onClick, state }) {
    const Icon = official ? BadgeCheck : TrendingUp;
    return <Action className={cx('lk-event-pick', official ? 'lk-official-pick' : 'lk-feature lk-community-pick')} to={to} onClick={onClick} state={state}>
        {pic && <img src={pic} alt="" loading="lazy" />}
        <span className="lk-pick-body">
            {label && <span className="lk-pick-label"><Icon strokeWidth={STROKE} aria-hidden="true" />{label}</span>}
            <strong>{title}</strong>
            {meta && <small>{meta}</small>}
            {place && <small>{place}</small>}
            {reason && <small>{reason}</small>}
        </span>
    </Action>;
}

/** The big tinted emblem over an auth or account step's title. */
export function AccessEmblem({ icon: Icon, tone }) {
    return <span className={cx('lk-access-emblem', tone && 'lk-' + tone)} aria-hidden="true"><Icon strokeWidth={STROKE} /></span>;
}

/**
 * The study's state page: the title with a tinted tile, a box with the body
 * (and an optional tag), a dark full-width action, then related rows.
 */
export function StatePage({ title, icon, tone = 'sand', body, tag, action, children }) {
    return <div className="lk-page lk-state">
        <h1 className="lk-title">{title}</h1>
        {icon && <TileIcon icon={icon} tone={tone} />}
        <div className="lk-box"><p>{body}</p>{tag && <Tag>{tag}</Tag>}</div>
        {action && <Btn block icon={action.icon || ArrowRight} to={action.to} onClick={action.onClick}>{action.label}</Btn>}
        {children}
    </div>;
}
