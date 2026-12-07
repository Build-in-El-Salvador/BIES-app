// The design study's listing form, in parts every listing kind shares: the
// "Listing actions" groups (Contact, Location, Website & socials), the Team
// and Photos rows with their sheets, and a field's error line.
// Styles: design/areas/directory.css (and the kit's .lk-disclosure).
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AtSign, ChevronRight, Crop, ImagePlus, Loader2, Navigation, Pencil, Phone, Plus, Star, Trash2, UserPlus, X } from 'lucide-react';
import { profilesApi } from '../../services/api';
import { Btn, Field, GroupBox, Row, SearchField, STROKE } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { getAssetUrl } from '../../utils/assets';
import { cropStyle, parseFrame } from '../../utils/coverFrame';
import { isPlaceholderName } from '../../utils/profileComplete';
import { MemberAvatar } from './listingParts';

/** A field's problem, under it. */
export const FieldError = ({ id, children }) => children
    ? <p className="lkd-field-error" id={id} role="alert">{children}</p> : null;

/**
 * The three optional groups of "Listing actions". `fields` says which this
 * kind keeps (by key: phone, whatsapp, email, location, mapUrl, website,
 * instagram, social); a group with none is left out. `open` is the set of open
 * groups (opened again when the server finds a problem in one).
 */
export function ListingActionsFields({ fields, values, onChange, open, onToggle, errors = {} }) {
    const { t } = useTranslation();
    const groups = [
        { key: 'contact', icon: Phone, items: [
            { key: 'phone', type: 'tel', inputMode: 'tel', autoComplete: 'tel' },
            { key: 'whatsapp', type: 'tel', inputMode: 'tel' },
            { key: 'email', type: 'email', inputMode: 'email', autoComplete: 'email' },
        ] },
        { key: 'location', icon: Navigation, items: [{ key: 'location' }, { key: 'mapUrl', type: 'url', inputMode: 'url' }] },
        { key: 'links', icon: AtSign, items: [{ key: 'website', type: 'url', inputMode: 'url' }, { key: 'instagram' }, { key: 'social', type: 'url', inputMode: 'url' }] },
    ].map((g) => ({ ...g, items: g.items.filter((f) => fields.includes(f.key)) })).filter((g) => g.items.length);
    return <div className="lk-form-group">
        <h2>{t('lkd.form.actionsTitle')}</h2>
        <p>{t('lkd.form.actionsHint')}</p>
        {groups.map(({ key, icon: Icon, items }) => {
            const added = items.filter((f) => String(values[f.key] || '').trim()).length;
            return <details key={key} className="lk-disclosure" open={open.has(key)}
                onToggle={(e) => onToggle(key, e.currentTarget.open)}>
                <summary><Icon strokeWidth={STROKE} aria-hidden="true" /><strong>{t(`lkd.form.groups.${key}`)}</strong>
                    <small>{added ? t('lkd.form.added', { count: added }) : t('lkd.form.optional')}</small>
                    <ChevronRight className="lk-disclosure-chevron" strokeWidth={STROKE} aria-hidden="true" /></summary>
                <div>{items.map((f) => <div key={f.key}>
                    <Field label={t(`lkd.form.fields.${f.key}`)} id={'lkd-' + f.key} name={f.key} type={f.type || 'text'} inputMode={f.inputMode}
                        autoComplete={f.autoComplete || 'off'} maxLength={f.key === 'mapUrl' ? 500 : 300}
                        placeholder={t(`lkd.form.hints.${f.key}`)} value={values[f.key] || ''}
                        aria-invalid={errors[f.key] ? true : undefined} aria-describedby={errors[f.key] ? 'lkd-' + f.key + '-error' : undefined}
                        onChange={(e) => onChange(f.key, e.target.value)} />
                    <FieldError id={'lkd-' + f.key + '-error'}>{errors[f.key]}</FieldError>
                </div>)}</div>
            </details>;
        })}
    </div>;
}

/** A row of the form's extras (Team, Photos): a heading, its link, then its content, and the note while `empty`. */
export function ExtrasField({ title, action, note, empty = true, children }) {
    const Icon = action?.icon;
    return <div className="lkd-extras-field">
        <div className="lkd-extras-label">
            <h2>{title}</h2>
            {action && <button type="button" className="lkd-extras-link" onClick={action.onClick} disabled={action.disabled}>
                {action.busy ? <Loader2 className="lkd-spin" strokeWidth={STROKE} aria-hidden="true" /> : <Icon strokeWidth={STROKE} aria-hidden="true" />}{action.label}</button>}
        </div>
        {empty && note && <p>{note}</p>}
        {children}
    </div>;
}

/**
 * Photos: "Add photos" picks several; each thumbnail opens a sheet to make
 * it the cover (the first, the listing's hero) or take it off. With `onCrop`
 * (a directory listing), the cover's banner and thumbnail can be adjusted
 * (components/PhotoCrops.jsx), and its tile shows that thumbnail
 * (`coverFrame`, its square).
 */
export function PhotosField({ photos, max, busy, onAdd, onChange, note, onCrop, coverFrame }) {
    const { t } = useTranslation();
    const input = useRef(null);
    const [editing, setEditing] = useState(-1);
    const full = photos.length >= max;
    const coverCrop = onCrop && parseFrame(coverFrame);
    const move = (i) => onChange([photos[i], ...photos.filter((_, j) => j !== i)]);
    return <ExtrasField title={t('lkd.form.photos')} note={note || t('lkd.form.photosHint')} empty={!photos.length}
        action={{ label: t('lkd.form.addPhotos'), icon: ImagePlus, busy, disabled: busy || full, onClick: () => input.current?.click() }}>
        <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => {
            const files = Array.from(e.target.files || []).slice(0, max - photos.length);
            e.target.value = '';
            if (files.length) onAdd(files);
        }} />
        {photos.length > 0 && <div className="lkd-extras-thumbs">{photos.map((src, i) =>
            <button key={src} type="button" onClick={() => setEditing(i)} aria-label={t('lkd.form.editPhoto', { n: i + 1 })}>
                <img src={getAssetUrl(src)} alt="" style={i === 0 && coverCrop ? { ...cropStyle(coverCrop), objectFit: 'fill' } : undefined} />
                {i === 0 && <span className="lkd-cover-mark" aria-hidden="true"><Star strokeWidth={STROKE} /></span>}
                <span aria-hidden="true"><Pencil strokeWidth={STROKE} /></span>
            </button>)}</div>}
        {onCrop && photos.length > 0 && <button type="button" className="lkd-crop-link" onClick={onCrop}>
            <Crop strokeWidth={STROKE} aria-hidden="true" />{t('lkd.crop.adjust')}</button>}
        {editing >= 0 && photos[editing] && <BottomSheet title={t('lkd.form.photo', { n: editing + 1 })} onClose={() => setEditing(-1)}>
            <div className="lkd-photo-preview"><img src={getAssetUrl(photos[editing])} alt="" /></div>
            <GroupBox>
                {editing === 0 && onCrop && <Row icon={Crop} tone="sky" title={t('lkd.crop.adjust')} onClick={() => { setEditing(-1); onCrop(); }} />}
                {editing > 0 && <Row icon={Star} tone="gold" title={t('lkd.form.makeCover')} onClick={() => { move(editing); setEditing(-1); }} />}
                <Row icon={Trash2} tone="rose" title={t('lkd.form.removePhoto')} onClick={() => { onChange(photos.filter((_, j) => j !== editing)); setEditing(-1); }} />
            </GroupBox>
        </BottomSheet>}
    </ExtrasField>;
}

const memberName = (p, t) => (isPlaceholderName(p?.name) ? t('directory.ownership.aMember') : p.name.trim());

/**
 * Team for a listing not saved yet: members picked here are added once it
 * is (`team`: [{ id, name, avatar }]). `exclude` are ids not to offer.
 */
export function TeamField({ team, onChange, exclude = [] }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    return <ExtrasField title={t('directory.team.title')} note={t('lkd.form.teamHint')} empty={!team.length}
        action={{ label: t(team.length ? 'lkd.team.edit' : 'lkd.team.add'), icon: team.length ? Pencil : UserPlus, onClick: () => setOpen(true) }}>
        {team.length > 0 && <div className="lkd-team-chips">{team.map((m) =>
            <span key={m.id}><MemberAvatar person={{ profile: m }} /><span>{memberName(m, t)}</span></span>)}</div>}
        {open && <TeamPickerSheet team={team} exclude={exclude} onChange={onChange} onClose={() => setOpen(false)} />}
    </ExtrasField>;
}

function TeamPickerSheet({ team, exclude, onChange, onClose }) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState(null);
    useEffect(() => {
        const q = query.trim();
        if (q.length < 2) { setResults(null); return undefined; }
        let cancelled = false;
        const timer = setTimeout(() => {
            profilesApi.list({ search: q, limit: 8 })
                .then((res) => { if (!cancelled) setResults((res?.data || []).filter((p) => p.user?.id)); })
                .catch(() => { if (!cancelled) setResults([]); });
        }, 250);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [query]);
    const taken = new Set([...exclude, ...team.map((m) => m.id)]);
    const shown = (results || []).filter((p) => !taken.has(p.user.id));
    return <BottomSheet title={t('lkd.form.teamTitle')} onClose={onClose}>
        <p className="lkd-sheet-text">{t('lkd.form.teamSheetHint')}</p>
        {team.length > 0 && <div className="lk-list">{team.map((m) =>
            <Row key={m.id} title={memberName(m, t)} lead={<MemberAvatar person={{ profile: m }} />}
                end={<button type="button" className="lkd-row-remove" aria-label={t('directory.team.remove', { name: memberName(m, t) })}
                    onClick={() => onChange(team.filter((x) => x.id !== m.id))}><X strokeWidth={STROKE} aria-hidden="true" /></button>} />)}</div>}
        <SearchField value={query} onChange={setQuery} label={t('directory.team.searchLabel')} placeholder={t('directory.team.searchPlaceholder')} />
        {results && !shown.length && <p className="lkd-sheet-text">{t('directory.team.noMatches')}</p>}
        <div className="lk-list">{shown.map((p) => <Row key={p.user.id} title={memberName(p, t)} lead={<MemberAvatar person={{ profile: p }} />}
            end={<Plus className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" />}
            onClick={() => { onChange([...team, { id: p.user.id, name: p.name, avatar: p.avatar }]); setQuery(''); }} />)}</div>
        <Btn block variant="secondary" onClick={onClose}>{t('lkd.form.done')}</Btn>
    </BottomSheet>;
}
