// The design study's people lists, in parts the people screens share
// (Members, Followers / Following / Network, Event attendees, Leaderboard):
// a person row, the "Filter and sort" sheet and the filter it applies.
// Styles: the kit, and design/areas/events.css.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MapPin, Search } from 'lucide-react';
import { Btn, Field, Row, STROKE } from '../../design/kit';
import { TopSheet } from '../../design/sheets';
import { MemberAvatar } from '../directory/listingParts';
import { normalize } from '../discovery/memberCatalog';
import '../../design/areas/events.css';

/** A member's profile page: yours, or theirs. */
export const profilePath = (person, me) => {
    const id = person?.userId || person?.id;
    if (me && (id === me.id || (person?.nostrPubkey && person.nostrPubkey === me.nostrPubkey))) return '/profile';
    return '/builder/' + (person?.nostrPubkey || id);
};

const profileOf = (person) => person?.profile || person || {};
/** What a member does, and where: "Coffee grower · Santa Ana" (the place only when the API returned it). */
export const roleAndPlace = (person) => {
    const p = profileOf(person);
    const role = [p.title, p.company].filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
    return [role.length > 1 ? role.join(' · ') : role[0], typeof p.location === 'string' ? p.location.trim() : ''].filter(Boolean).join(' · ');
};

/** One member as a row: their photo or initials, name, role · place, and a chevron to their profile. */
export function PersonRow({ person, me, meta, end, to, onClick }) {
    const { t } = useTranslation();
    const p = profileOf(person);
    return <Row to={to ?? profilePath(person, me)} onClick={onClick} lead={<MemberAvatar person={person} />}
        title={p.name || t('directory.ownership.aMember')} meta={meta ?? roleAndPlace(person)} end={end} />;
}

/** The people filter: a place, and the order (`sorts`: [value, label] pairs, the first the default). */
export function usePeopleFilter() {
    const [filter, setFilter] = useState({ place: '', sort: '' });
    const [open, setOpen] = useState(false);
    const apply = (people, sorts = {}) => {
        let list = people;
        if (filter.place) list = list.filter((x) => normalize(profileOf(x).location).includes(normalize(filter.place)));
        const order = sorts[filter.sort];
        return order ? [...list].sort(order) : list;
    };
    return { filter, setFilter, open, setOpen, apply, active: !!(filter.place || filter.sort) };
}

export const byName = (lang) => (a, b) => String(profileOf(a).name || '').localeCompare(String(profileOf(b).name || ''), lang);

/** The study's "Filter and sort" top sheet: a location, its suggestions, and the order. */
export function FilterSheet({ title, value, places = [], sorts, onApply, onClose }) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState(value);
    const suggestions = places.filter((p) => normalize(p).includes(normalize(draft.place))).slice(0, 6);
    return <TopSheet title={title || t('lke.filter.title')} onClose={onClose}>
        <form className="lk-browse-filters" onSubmit={(e) => { e.preventDefault(); onApply(draft); }}>
            <label className="lk-filter-label">{t('lke.filter.location')}
                <span className="lk-searchbox"><Search strokeWidth={STROKE} aria-hidden="true" />
                    <input type="search" value={draft.place} placeholder={t('lke.filter.placeSearch')} onChange={(e) => setDraft({ ...draft, place: e.target.value })} /></span>
            </label>
            {suggestions.length > 0 && <div className="lk-place-suggestions">{suggestions.map((p) =>
                <button type="button" key={p} aria-pressed={draft.place === p} onClick={() => setDraft({ ...draft, place: p })}>
                    <MapPin strokeWidth={STROKE} aria-hidden="true" /><span>{p}</span></button>)}</div>}
            {sorts && <Field label={t('lke.filter.sort')}>
                <select value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: e.target.value })}>
                    {sorts.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
            </Field>}
            <div className="lk-filter-actions">
                <Btn variant="secondary" onClick={() => setDraft({ place: '', sort: '' })}>{t('lke.filter.reset')}</Btn>
                <Btn type="submit">{t('lke.filter.apply')}</Btn>
            </div>
        </form>
    </TopSheet>;
}

/** The places a list of members are in, for the filter's suggestions. */
export const placesOf = (people) => [...new Set(people.map((x) => String(profileOf(x).location || '').trim()).filter(Boolean))].sort();
