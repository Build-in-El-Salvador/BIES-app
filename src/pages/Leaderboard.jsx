import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Award, ChevronRight, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { pointsApi } from '../services/api';
import { Empty, Field, PageTitle, Row, SectionHead, Seg, STROKE, Tag } from '../design/kit';
import { TopSheet } from '../design/sheets';
import { MemberAvatar } from './directory/listingParts';
import '../design/areas/events.css';

const RARITY_ORDER = ['legendary', 'rare', 'uncommon', 'common'];

/** 'YYYY-MM' for a Date (UTC — matches the server's monthOf). */
const monthOf = (date) => date.toISOString().slice(0, 7);

/** The current month + the 12 preceding months as 'YYYY-MM' strings. */
const buildMonthOptions = () => {
    const now = new Date();
    const options = [];
    for (let i = 1; i <= 12; i++) {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
        options.push(monthOf(d));
    }
    return options;
};

const Leaderboard = () => {
    const { t, i18n } = useTranslation();
    const { user } = useAuth();

    const [scope, setScope] = useState('monthly');
    const [selectedMonth, setSelectedMonth] = useState(''); // '' = current (live)
    const [picking, setPicking] = useState(false); // the past-months sheet
    const [data, setData] = useState(null);        // live leaderboard response
    const [snapshot, setSnapshot] = useState(null); // past-month snapshot response
    const [badges, setBadges] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);

    const pastMonths = useMemo(buildMonthOptions, []);
    const isSnapshotView = selectedMonth !== '';

    // Live leaderboard (current month / lifetime)
    useEffect(() => {
        if (isSnapshotView) return;
        let cancelled = false;
        setLoading(true);
        setError(false);
        pointsApi.leaderboard({ scope, limit: 50 })
            .then((res) => { if (!cancelled) setData(res); })
            .catch(() => { if (!cancelled) setError(true); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [scope, isSnapshotView]);

    // Past-month frozen snapshot
    useEffect(() => {
        if (!isSnapshotView) return;
        let cancelled = false;
        setLoading(true);
        setError(false);
        pointsApi.month(selectedMonth)
            .then((res) => { if (!cancelled) setSnapshot(res); })
            .catch(() => { if (!cancelled) setError(true); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [selectedMonth, isSnapshotView]);

    // Badge catalog (once)
    useEffect(() => {
        pointsApi.badges().then((res) => setBadges(res.badges || [])).catch(() => {});
    }, []);

    const monthLabel = (m) => {
        const [y, mo] = m.split('-').map(Number);
        return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString(i18n.language, {
            month: 'long', year: 'numeric', timeZone: 'UTC',
        });
    };

    const entries = isSnapshotView ? (snapshot?.entries || []) : (data?.entries || []);
    const me = !isSnapshotView ? data?.me : null;
    const myUserId = me?.userId || user?.id;
    const meInList = Boolean(myUserId && entries.some((e) => e.userId === myUserId));
    const showPinnedRow = !isSnapshotView && me && !meInList;

    const badgesByRarity = useMemo(() => {
        const groups = {};
        for (const b of badges) {
            (groups[b.rarity] = groups[b.rarity] || []).push(b);
        }
        return RARITY_ORDER.filter((r) => groups[r]?.length).map((r) => ({ rarity: r, badges: groups[r] }));
    }, [badges]);

    const row = (entry, { pinned } = {}) => (
        <Row key={pinned ? 'pinned-me' : `${entry.rank}-${entry.userId}`} to={entry.pubkey ? `/builder/${entry.pubkey}` : undefined}
            lead={<MemberAvatar person={{ profile: { name: entry.name, avatar: entry.avatar } }} />}
            title={pinned ? (entry.name || t('common.you')) : (entry.name || t('common.unnamed'))}
            meta={pinned ? t('lke.leaderboard.rank', { rank: entry.rank }) : entry.title || undefined}
            end={<Tag tone={entry.rank === 1 && !pinned ? 'warm' : undefined}>{t('lke.leaderboard.points', { count: entry.points })}</Tag>} />
    );

    return (
        <main className="lk-page lke-page lke-leaderboard">
            <PageTitle title={t('lk.sections.leaderboard')}
                filter={{ label: t('lke.leaderboard.pastMonths'), active: isSnapshotView, expanded: picking, onClick: () => setPicking(true) }} />
            <Seg label={t('lk.sections.leaderboard')} value={isSnapshotView ? '' : scope}
                onChange={(next) => { setSelectedMonth(''); setScope(next); }}
                items={[['monthly', t('lke.leaderboard.thisMonth')], ['lifetime', t('lke.leaderboard.allTime')]]} />
            <SectionHead title={isSnapshotView ? monthLabel(selectedMonth) : t('lke.leaderboard.contributors')} />
            {loading ? <p className="lk-meta" role="status">{t('common.loading')}</p>
                : error ? <p className="lk-meta" role="alert">{t('lke.leaderboard.failed')}</p>
                    : entries.length === 0 && !showPinnedRow
                        ? <Empty icon={Users} title={t('lke.leaderboard.none')}>{t('lke.leaderboard.noneHint')}</Empty>
                        : <div className="lk-list">
                            {entries.map((entry) => row(entry))}
                        </div>}
            {!loading && !error && showPinnedRow && <>
                <SectionHead title={t('points.leaderboard.yourRank')} />
                {row({ rank: me.rank, userId: me.userId, pubkey: me.pubkey, name: user?.profile?.name || user?.name || '', avatar: user?.profile?.avatar || '', points: me.points }, { pinned: true })}
            </>}

            {/* What the badges are, for the curious: folded away, as the study has no legend. */}
            {badgesByRarity.length > 0 && <details className="lke-extras lke-badges" data-testid="lb-legend">
                <summary><Award strokeWidth={STROKE} aria-hidden="true" /><span>{t('points.leaderboard.badgeLegend')}</span>
                    <ChevronRight className="lke-chev" strokeWidth={STROKE} aria-hidden="true" /></summary>
                <div className="lke-drawer">{badgesByRarity.map(({ rarity, badges: group }) => <div key={rarity}>
                    <p>{t(`points.rarity.${rarity}`)}</p>
                    <div className="lke-tags">{group.map((b) => <span key={b.id} className="lk-tag" title={t(`points.badges.${b.id}.desc`)}>
                        <img src={`/badges/${b.id}.png`} alt="" width="14" height="14" />{t(`points.badges.${b.id}.name`)}</span>)}</div>
                </div>)}</div>
            </details>}

            {picking && <TopSheet title={t('lke.leaderboard.pastMonths')} onClose={() => setPicking(false)}>
                <div className="lk-browse-filters">
                    <Field label={t('lke.leaderboard.month')}>
                        <select value={selectedMonth} onChange={(e) => { setSelectedMonth(e.target.value); setPicking(false); }}>
                            <option value="">{t('points.leaderboard.currentMonth')}</option>
                            {pastMonths.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
                        </select>
                    </Field>
                </div>
            </TopSheet>}
        </main>
    );
};

export default Leaderboard;
