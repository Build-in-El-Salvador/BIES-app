import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Calendar, Check, Star, Trash2 } from 'lucide-react';
import { adminApi, eventsApi } from '../../services/api';
import { getAssetUrl } from '../../utils/assets';
import { dayLine } from '../../utils/eventFormat';
import { Actions, ArtCard, Btn, Empty, GroupBox, PageTitle, Row, SearchField, SectionHead, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { MoreButton, StaffError, StaffNote, pageOf, useDebounced, usePaged } from './staffParts';

const place = (e) => e.locationName || e.location || '';

/**
 * Staff → Co-host invitations, as the design study has it: events whose
 * organizers invited Build in El Salvador to co-host (accepting names BIES's
 * own page as a co-host, so it becomes a BIES event), then the upcoming
 * official events. Every event, to feature or delete, follows under All events.
 */
export default function AdminEvents() {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const invites = usePaged((page) => adminApi.listEvents({ invited: 'true', page, limit: 50 }).then(pageOf), []);
    const [answered, setAnswered] = useState({}); // id → 'accepted' | 'declined' | 'busy'
    const [failed, setFailed] = useState('');
    const [official, setOfficial] = useState({ items: [], status: 'loading' });
    const [search, setSearch] = useState('');
    const query = useDebounced(search.trim());
    const all = usePaged((page) => adminApi.listEvents({ page, limit: 30, ...(query && { search: query }) }).then(pageOf), [query]);
    const [openId, setOpenId] = useState(null);

    useEffect(() => {
        let alive = true;
        eventsApi.list({ isOfficial: 'true', upcoming: 'true', limit: 20 })
            .then((res) => alive && setOfficial({ items: (res?.data || []).filter((e) => e.isOfficial !== false), status: 'ready' }))
            .catch(() => alive && setOfficial({ items: [], status: 'error' }));
        return () => { alive = false; };
    }, [answered]);

    async function answer(e, accept) {
        setAnswered((prev) => ({ ...prev, [e.id]: 'busy' }));
        setFailed('');
        try {
            await adminApi.answerCohost(e.id, accept);
            setAnswered((prev) => ({ ...prev, [e.id]: accept ? 'accepted' : 'declined' }));
        } catch (err) {
            setAnswered((prev) => ({ ...prev, [e.id]: undefined }));
            setFailed(t('lks.events.answerFailed.' + (err?.data?.reason === 'no_official_listing' ? 'noPage' : 'other')));
        }
    }
    const pending = invites.items.filter((e) => answered[e.id] !== 'accepted' && answered[e.id] !== 'declined');
    const done = Object.entries(answered).filter(([, v]) => v === 'accepted' || v === 'declined');
    const open = all.items.find((e) => e.id === openId);

    return <>
        <PageTitle title={t('lks.pages.events')} lede={t('lks.events.lede')} />
        {done.length > 0 && <StaffNote role="status">{t('lks.events.' + done[done.length - 1][1])}</StaffNote>}
        {failed && <StaffError>{failed}</StaffError>}
        {invites.status === 'error' && !invites.items.length ? <StaffError onRetry={() => invites.load(1)}>{t('lks.queue.failed')}</StaffError>
            : invites.status === 'loading' && !invites.items.length ? <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>
                : pending.length ? pending.map((e) => <div key={e.id} className="lks-cohost">
                    <ArtCard pic={e.thumbnail ? getAssetUrl(e.thumbnail) : undefined} title={e.title}
                        meta={[dayLine(e.startDate, lang), place(e)].filter(Boolean).join(' · ')} to={`/events/${e.id}`} />
                    <Actions>
                        <Btn icon={Check} disabled={answered[e.id] === 'busy'} onClick={() => answer(e, true)}>{t('lks.events.accept')}</Btn>
                        <Btn variant="secondary" disabled={answered[e.id] === 'busy'} onClick={() => answer(e, false)}>{t('lks.events.decline')}</Btn>
                    </Actions>
                </div>)
                    : <Empty icon={Calendar} title={t('lks.events.none')}>{t('lks.events.noneHint')}</Empty>}
        {invites.items.length < invites.total && <MoreButton busy={invites.status === 'loading'} onClick={() => invites.load(invites.page + 1)} />}

        <SectionHead title={t('lks.events.official')} />
        {official.status === 'loading' ? <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>
            : official.items.length ? <div className="lk-stack">{official.items.map((e) => <ArtCard key={e.id}
                pic={e.thumbnail ? getAssetUrl(e.thumbnail) : undefined} title={e.title}
                meta={[dayLine(e.startDate, lang), e.city || place(e)].filter(Boolean).join(' · ')} to={`/events/${e.id}`} />)}</div>
                : <p className="lk-meta">{t(official.status === 'error' ? 'lks.queue.failed' : 'lks.events.noOfficial')}</p>}

        <SectionHead title={t('lks.events.all')} action={{ label: t('lks.events.create'), to: '/events/create' }} />
        <SearchField value={search} onChange={setSearch} placeholder={t('lks.events.search')} />
        {all.status === 'error' && !all.items.length ? <StaffError onRetry={() => all.load(1)}>{t('lks.queue.failed')}</StaffError>
            : all.items.length ? <GroupBox>{all.items.map((e) => <Row key={e.id} icon={Calendar} tone="rose" title={e.title}
                meta={[e.host?.profile?.name || e.host?.email, dayLine(e.startDate, lang)].filter(Boolean).join(' · ')}
                end={e.isFeatured ? <Tag tone="good">{t('lks.events.featured')}</Tag> : undefined}
                onClick={() => setOpenId(e.id)} aria-haspopup="dialog" />)}</GroupBox>
                : all.status === 'ready' ? <p className="lk-meta">{t('lks.events.noEvents')}</p> : null}
        {all.items.length < all.total && <MoreButton busy={all.status === 'loading'} onClick={() => all.load(all.page + 1)} />}

        {open && <EventSheet event={open} lang={lang} onClose={() => setOpenId(null)} onChanged={() => all.load(1)} />}
    </>;
}

/** One event: view it, feature it, or delete it. */
function EventSheet({ event: e, lang, onClose, onChanged }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function run(action, close) {
        setBusy(true);
        setError('');
        try {
            await action();
            await onChanged();
            if (close) onClose();
        } catch {
            setError(t('lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }
    const facts = [e.host?.profile?.name || e.host?.email, dayLine(e.startDate, lang), place(e),
        t('lks.events.going', { count: e._count?.attendees || 0 }), !e.isPublished && t('lks.events.unpublished')].filter(Boolean);
    return <BottomSheet title={e.title} onClose={onClose} className="lks-sheet">
        <Row icon={Calendar} tone="rose" title={facts[0] || t('lks.events.someone')} meta={facts.slice(1).join(' · ')} className="lks-subject" />
        {e.isFeatured && <Tag tone="good">{t('lks.events.featured')}</Tag>}
        {error && <StaffError>{error}</StaffError>}
        <Btn variant="secondary" block icon={ArrowRight} to={`/events/${e.id}`}>{t('lks.events.view')}</Btn>
        <Btn block icon={Star} disabled={busy} aria-pressed={!!e.isFeatured} onClick={() => run(() => adminApi.featureEvent(e.id, !e.isFeatured), false)}>
            {t(e.isFeatured ? 'lks.events.unfeature' : 'lks.events.feature')}</Btn>
        <button type="button" className="lk-textlink lks-quiet" disabled={busy}
            onClick={() => window.confirm(t('lks.events.confirmDelete', { title: e.title })) && run(() => eventsApi.delete(e.id), true)}>
            <Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lks.events.delete')}</button>
    </BottomSheet>;
}
