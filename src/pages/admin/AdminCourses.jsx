import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Check, GraduationCap, Star, Trash2, X } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Field, Row, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { BrowseFilterSheet } from '../directory/listingParts';
import { MoreButton, StaffError, StaffNote, StaffQueue, dayLabel, filterLabel, nameSorts, pageOf, sortRows, useDebounced, usePaged } from './staffParts';

const STATUSES = ['pending-review', 'active', 'rejected', 'draft'];
const TONES = { active: 'good', rejected: 'warm', 'pending-review': 'warm', draft: undefined };
const REVIEWED = ['active', 'rejected'];

/**
 * Staff → Course moderation, as the design study's staff queue: courses
 * waiting for review and the rest, with author and lessons. A course's sheet
 * approves or rejects it (with a note for the author), features it or
 * deletes it.
 */
export default function AdminCourses() {
    const { t, i18n } = useTranslation();
    const [seg, setSeg] = useState('all');
    const [search, setSearch] = useState('');
    const query = useDebounced(search.trim());
    const [filters, setFilters] = useState({ place: '', facet: '', sort: '' });
    const [picking, setPicking] = useState(false);
    const [openId, setOpenId] = useState(null);
    const list = usePaged((page) => adminApi.listCourses({ page, limit: 50, ...(filters.facet && { status: filters.facet }), ...(query && { search: query }) })
        .then(pageOf), [filters.facet, query]);

    const status = (c) => (STATUSES.includes(c.status) ? c.status : 'draft');
    const author = (c) => c.author?.profile?.name || c.author?.email || t('lks.courses.someone');
    const shown = useMemo(() => {
        const rows = list.items.filter((c) => seg === 'all' || REVIEWED.includes(status(c)));
        // Waiting for review first, as the old default tab had them.
        const usual = [...rows].sort((a, b) => (status(a) === 'pending-review' ? 0 : 1) - (status(b) === 'pending-review' ? 0 : 1));
        return filters.sort ? sortRows(rows, filters.sort, (c) => c.title) : usual;
    }, [list.items, seg, filters.sort]);
    const open = list.items.find((c) => c.id === openId);
    const title = t('lks.pages.courses');
    const chosen = [filters.facet && t('lks.courses.status.' + filters.facet)];

    return <>
        <StaffQueue title={title}
            filter={{ label: filterLabel(t, title, chosen), active: !!filters.facet || !!filters.sort, expanded: picking, onClick: () => setPicking(true) }}
            search={search} onSearch={setSearch} searchLabel={t('lks.courses.search')}
            seg={{ items: [['all', t('lks.queue.all')], ['reviewed', t('lks.queue.reviewed')]], value: seg, onChange: setSeg }}
            section={t('lks.courses.records')} icon={GraduationCap} state={list.status} onRetry={() => list.load(1)}
            rows={shown.map((c) => ({
                id: c.id, title: c.title,
                meta: [author(c), t('lks.courses.lessons', { count: c.lessonCount ?? c._count?.lessons ?? 0 })].join(' · '),
                tag: t('lks.courses.status.' + status(c)), tone: TONES[status(c)], onClick: () => setOpenId(c.id),
            }))}
            more={list.items.length < list.total && <MoreButton busy={list.status === 'loading'} onClick={() => list.load(list.page + 1)} />} />
        {picking && <BrowseFilterSheet value={filters} places={null}
            facet={{ label: t('lks.queue.status'), options: STATUSES.map((s) => [s, t('lks.courses.status.' + s)]) }}
            sorts={[['', t('lks.courses.reviewFirst')], ['name', t('lks.queue.sortName')], ['reverseName', t('lks.queue.sortReverse')]]}
            onApply={(next) => { setFilters(next); setPicking(false); }} onClose={() => setPicking(false)} />}
        {open && <CourseSheet course={open} status={status(open)} author={author(open)} lang={i18n.language}
            onClose={() => setOpenId(null)} onChanged={() => list.load(1)} />}
    </>;
}

function CourseSheet({ course: c, status, author, lang, onClose, onChanged }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [rejecting, setRejecting] = useState(false);
    const [note, setNote] = useState('');
    async function run(action, close = true) {
        setBusy(true);
        setError('');
        try {
            await action();
            await onChanged();
            if (close) onClose();
        } catch (err) {
            setError(err?.data?.error || t('lks.queue.failedAction'));
        } finally {
            setBusy(false);
        }
    }
    const lessons = c.lessonCount ?? c._count?.lessons ?? 0;
    const facts = [
        c.priceSats > 0 ? t('lks.courses.sats', { amount: Number(c.priceSats).toLocaleString(lang) }) : t('lks.courses.free'),
        t('lks.courses.lessons', { count: lessons }),
        t('lks.courses.students', { count: c.studentCount ?? c._count?.enrollments ?? 0 }),
        t('lks.courses.created', { date: dayLabel(c.createdAt, t, lang) }),
    ];
    return <BottomSheet title={c.title} onClose={onClose} className="lks-sheet">
        <Row icon={GraduationCap} tone="rose" title={author} meta={facts.join(' · ')} className="lks-subject" />
        <Tag tone={TONES[status]}>{t('lks.courses.status.' + status)}</Tag>
        {c.isFeatured && <> <Tag tone="good">{t('lks.courses.featured')}</Tag></>}
        {c.summary && <p className="lks-message">{c.summary}</p>}
        {c.reviewNote && <StaffNote>{t('lks.courses.reviewNote', { note: c.reviewNote })}</StaffNote>}
        {error && <StaffError>{error}</StaffError>}
        <Btn variant="secondary" block icon={ArrowRight} to={`/courses/${c.id}`}>{t('lks.courses.preview')}</Btn>
        {status === 'pending-review' && !rejecting && <>
            <Btn block icon={Check} disabled={busy} onClick={() => window.confirm(t('lks.courses.confirmApprove')) && run(() => adminApi.reviewCourse(c.id, 'approve'))}>
                {t('lks.courses.approve')}</Btn>
            <Btn variant="secondary" block icon={X} disabled={busy} onClick={() => setRejecting(true)}>{t('lks.courses.reject')}</Btn>
        </>}
        {rejecting && <>
            <Field label={t('lks.courses.rejectNote')} hint={t('lks.courses.optional')} as="textarea" rows={3} maxLength={1000}
                value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
            <Btn block icon={X} disabled={busy} onClick={() => run(() => adminApi.reviewCourse(c.id, 'reject', note.trim() || undefined))}>
                {t('lks.courses.sendReject')}</Btn>
            <Btn variant="secondary" block disabled={busy} onClick={() => setRejecting(false)}>{t('lks.courses.cancel')}</Btn>
        </>}
        {!rejecting && <Btn variant="secondary" block icon={Star} disabled={busy} aria-pressed={!!c.isFeatured}
            onClick={() => run(() => adminApi.featureCourse(c.id, !c.isFeatured), false)}>
            {t(c.isFeatured ? 'lks.courses.unfeature' : 'lks.courses.feature')}</Btn>}
        {!rejecting && <button type="button" className="lk-textlink lks-quiet" disabled={busy}
            onClick={() => window.confirm(t('lks.courses.confirmDelete', { title: c.title })) && run(() => adminApi.deleteCourse(c.id))}>
            <Trash2 strokeWidth={STROKE} aria-hidden="true" />{t('lks.courses.delete')}</button>}
    </BottomSheet>;
}
