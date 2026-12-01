import React, { useEffect, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Lock, Users } from 'lucide-react';
import { profilesApi } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { isPlaceholderName } from '../utils/profileComplete';
import { Empty, PageTitle, SearchField } from '../design/kit';
import { normalize } from './discovery/memberCatalog';
import { byName, FilterSheet, PersonRow, placesOf, usePeopleFilter } from './people/peopleParts';
import '../design/areas/events.css';

/**
 * A member's followers, who they follow, or their whole network (both,
 * people who follow each other first) — /members/:userId/followers,
 * /following and /network: the lists a profile's counts and its Network
 * "See all" open, as on Facebook and Instagram, laid out as the design
 * study's: search, the filter (a place, the order), and each member as a
 * row (what they do · where) that opens their profile.
 *
 * @param {'followers'|'following'|'network'} kind
 */
const FollowList = ({ kind }) => {
    const { t, i18n } = useTranslation();
    const { userId } = useParams();
    const { user } = useAuth();
    const [people, setPeople] = useState(null); // null while loading
    const [hidden, setHidden] = useState(false); // kept to themselves (Settings → Privacy)
    const [query, setQuery] = useState('');
    const filter = usePeopleFilter();
    const location = useLocation();

    useEffect(() => {
        let cancelled = false;
        setPeople(null);
        setHidden(false);
        const load = kind === 'network'
            ? Promise.all([profilesApi.getFollowing(userId, { limit: 100 }), profilesApi.getFollowers(userId, { limit: 100 })])
                .then(([out, inc]) => {
                    if (out?.hidden || inc?.hidden) return { data: [], hidden: true };
                    const followerIds = new Set((inc?.data || []).map((p) => p.id));
                    const people = new Map();
                    for (const p of out?.data || []) people.set(p.id, { ...p, mutual: followerIds.has(p.id) });
                    for (const p of inc?.data || []) if (!people.has(p.id)) people.set(p.id, p);
                    return { data: [...people.values()].sort((a, b) => Number(!!b.mutual) - Number(!!a.mutual)) };
                })
            : (kind === 'followers' ? profilesApi.getFollowers : profilesApi.getFollowing)(userId, { limit: 50 });
        load
            .then((res) => { if (!cancelled) { setPeople(res?.data || []); setHidden(!!res?.hidden); } })
            .catch(() => { if (!cancelled) setPeople([]); });
        return () => { cancelled = true; };
    }, [kind, userId]);

    const title = kind === 'network' ? t('profileView.network')
        : kind === 'followers' ? t('publicProfile.followers', 'Followers') : t('publicProfile.following', 'Following');
    // Whose list it is, when it isn't yours (the profile that opened it says).
    const own = userId === user?.id;
    const whose = !own && typeof location.state?.name === 'string' ? location.state.name : '';
    const q = normalize(query);
    const shown = people ? filter.apply(people.filter((p) => !q || normalize([p.profile?.name, p.profile?.title, p.profile?.location].join(' ')).includes(q)),
        { name: byName(i18n.language) }) : [];
    const nameOf = (p) => (isPlaceholderName(p.profile?.name) ? t('profileView.newMember') : p.profile.name);

    return (
        <main className="lk-page lke-page">
            <PageTitle title={title} lede={whose || undefined}
                filter={{ label: t('lke.filter.title'), active: filter.active, expanded: filter.open, onClick: () => filter.setOpen(true) }} />
            <SearchField value={query} onChange={setQuery} placeholder={t('lke.people.find')} />
            {people === null ? <p className="lk-meta" role="status">{t('common.loading')}</p>
                : hidden ? <Empty icon={Lock} title={t('profileView.networkPrivateList')} />
                    : shown.length ? <div className="lk-list">{shown.map((p) =>
                        <PersonRow key={p.id} person={{ ...p, profile: { ...p.profile, name: nameOf(p) } }} me={user} />)}</div>
                        : <Empty icon={Users} title={t('lke.people.noneHere')}>
                            {people.length ? t('lke.people.tryName') : kind === 'network' ? t('profileView.networkEmpty')
                                : kind === 'followers' ? t('follow.noFollowers', 'No followers yet.') : t('follow.noFollowing', 'Not following anyone yet.')}</Empty>}
            {filter.open && <FilterSheet value={filter.filter} places={placesOf(people || [])} sorts={[['', t(kind === 'network' ? 'lke.filter.mutualFirst' : 'lke.filter.recent')], ['name', t('lke.filter.name')]]}
                onApply={(f) => { filter.setFilter(f); filter.setOpen(false); }} onClose={() => filter.setOpen(false)} />}
        </main>
    );
};

export default FollowList;
