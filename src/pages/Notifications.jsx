import { useDirectPreviews } from '../hooks/useDirectPreviews';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Award, Bell, Calendar, Check, CheckCheck, Eye, Filter, GraduationCap, Heart, MessageCircle, MessageSquare, Trash2, Trophy, UserPlus, Users, Zap } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { notificationsApi } from '../services/api';
import { pathAvailable } from '../utils/appPaths';
import { newestNoticeAt, noticeFeature, noticeShown } from '../utils/noticeKinds';
import { isNativePlatform } from '../utils/platform';
import { usePageActions } from '../design/chrome';
import { Badge, Btn, Empty, GroupBox, PageTitle, Row } from '../design/kit';
import { BottomSheet } from '../design/sheets';
import '../design/areas/events.css';

// Each kind of notice: its tile (the study's app tiles) and the line under it.
const KINDS = {
    FOLLOW: [UserPlus, 'rose', 'follow'],
    PROFILE_VIEW: [Eye, 'sky', 'profileView'],
    NEW_MESSAGE: [MessageCircle, 'sky', 'message'],
    COMMUNITY_MESSAGE: [Users, 'leaf', 'community'],
    EVENT_RSVP: [Calendar, 'fig', 'event'],
    POST_COMMENT: [MessageSquare, 'fig', 'comment'],
    COMMENT_REPLY: [MessageSquare, 'fig', 'comment'],
    POST_LIKE: [Heart, 'rose', 'comment'],
    COMMENT_LIKE: [Heart, 'rose', 'comment'],
    LEVEL_UP: [Trophy, 'gold', 'points'],
    BADGE_EARNED: [Award, 'gold', 'points'],
    ZAP_RECEIVED: [Zap, 'gold', 'zap'],
};
const COURSE = [GraduationCap, 'sky', 'course'];
const kindOf = (notif) => KINDS[notif.type] || (noticeFeature(notif) === 'courses' ? COURSE : [Bell, 'sand', 'other']);
const PAGE = 20;

/**
 * Your notifications (the design study's): one box of rows, each with its
 * kind's tile, what happened in one line and where under it, and a count
 * on the unread ones. More load as you scroll. Opening the page sets the
 * bell and the app icon's badge back to zero (as on Facebook); each
 * notification stays unread until it's opened or marked read. Mark all read and Unread
 * only are in the app bar's "…" sheet; press and hold a row to mark it
 * read or delete it. None about a feature that's switched off, retired or
 * not in this app (utils/noticeKinds.js).
 */
const Notifications = () => {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const { user, refreshNotifications, markNotificationsSeen } = useAuth();
    const { flags } = useFeatureFlags();
    const [notifications, setNotifications] = useState([]);
    const [loading, setLoading] = useState(true);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [filter, setFilter] = useState('all'); // all | unread
    const [chosen, setChosen] = useState(null); // a row held down: its sheet
    const end = useRef(null);
    // Seen once its first page shows: the badge starts again from zero.
    const seen = useRef(false);

    useEffect(() => {
        let active = true;
        setLoading(true);
        const params = { page, limit: PAGE, ...(filter === 'unread' ? { unread: true } : {}) };
        notificationsApi.list(params).then((result) => {
            if (!active) return;
            const list = Array.isArray(result?.data || result) ? (result?.data || result) : [];
            setNotifications((prev) => (page === 1 ? list : [...prev, ...list.filter((n) => !prev.some((p) => p.id === n.id))]));

            setTotalPages(result?.pagination?.totalPages || result?.totalPages || 1);
        }).catch(() => { if (active && page === 1) setNotifications([]); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [page, filter]);

    // The next page once the end of the list comes near.
    useEffect(() => {
        const node = end.current;
        if (!node || loading || page >= totalPages) return undefined;
        const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setPage((p) => p + 1); }, { rootMargin: '300px 0px' });
        observer.observe(node);
        return () => observer.disconnect();
    }, [loading, page, totalPages]);

    const handleMarkRead = async (id) => {
        try {
            await notificationsApi.markRead(id);
            setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
            refreshNotifications();
        } catch { /* ignore */ }
    };
    const handleMarkAllRead = async () => {
        try {
            await notificationsApi.markAllRead();
            setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
            refreshNotifications();
        } catch { /* ignore */ }
    };
    const handleDelete = async (id) => {
        try {
            await notificationsApi.delete(id);
            setNotifications((prev) => prev.filter((n) => n.id !== id));
            refreshNotifications();
        } catch { /* ignore */ }
    };
    const showOnly = (next) => { setFilter(next); setPage(1); };

    const previews = useDirectPreviews(user, notifications, true);
    const native = isNativePlatform();
    const shown = notifications.filter((n) => noticeShown(n, flags, native));
    const newest = newestNoticeAt(shown);
    useEffect(() => {
        if (newest && !seen.current) {
            seen.current = true;
            markNotificationsSeen?.(newest);
        }
    }, [newest, markNotificationsSeen]);
    const unreadCount = shown.filter((n) => !n.isRead).length;
    // A page whose notices are all left out: the next one loads by itself.
    const more = page < totalPages;
    usePageActions({
        title: t('lke.notifications.actions'),
        tiles: [],
        commands: [
            unreadCount > 0 && { id: 'readAll', label: t('lke.notifications.markAll'), icon: CheckCheck, onClick: handleMarkAllRead },
            { id: 'filter', label: t(filter === 'unread' ? 'lke.notifications.showAll' : 'lke.notifications.showUnread'), icon: Filter, onClick: () => showOnly(filter === 'unread' ? 'all' : 'unread') },
            flags.notifications !== false && { id: 'settings', label: t('lk.settings.notifications'), icon: Bell, to: '/settings/notifications' },
        ].filter(Boolean),
    });

    // Where a notice leads: its own in-app link, or its event's page. None
    // to a page this copy of the app doesn't have.
    const linkOf = (notif) => {
        try {
            const data = typeof notif.data === 'string' ? JSON.parse(notif.data) : notif.data;
            const link = typeof data?.link === 'string' && /^\/(?!\/)/.test(data.link) ? data.link
                : notif.type === 'EVENT_RSVP' && data?.eventId ? `/events/${data.eventId}` : null;
            return link && pathAvailable(link, flags) ? link : null;
        } catch {
            return null;
        }
    };
    const when = (date) => {
        const d = new Date(date);
        if (!Number.isFinite(d.getTime())) return '';
        const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
        const lang = i18n.language?.startsWith('es') ? 'es' : 'en-US';
        if (days < 1) return d.toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' });
        if (days < 2) return t('lke.notifications.yesterday');
        return d.toLocaleDateString(lang, { month: 'short', day: 'numeric' });
    };
    // "Mara Leon" + "started following you." reads as one line: "Mara Leon started following you".
    const lineOf = (notif) => {
        const body = (previews[notif.id] || notif.body || '').trim();
        if (body && /^[a-z]/.test(body) && notif.title) return { title: `${notif.title} ${body.replace(/\.$/, '')}`, more: '' };
        return { title: notif.title || body, more: notif.title ? body : '' };
    };

    // Press and hold a row (or right-click it): mark read, delete.
    const hold = useRef(null);
    const holdProps = (notif) => ({
        onPointerDown: () => { clearTimeout(hold.current); hold.current = setTimeout(() => { hold.current = 'held'; setChosen(notif); }, 550); },
        onPointerUp: () => { if (hold.current !== 'held') clearTimeout(hold.current); },
        onPointerLeave: () => { if (hold.current !== 'held') clearTimeout(hold.current); },
        onContextMenu: (e) => { e.preventDefault(); setChosen(notif); },
        onClickCapture: (e) => { if (hold.current === 'held') { e.preventDefault(); e.stopPropagation(); hold.current = null; } },
    });

    return (
        <main className="lk-page lke-page lke-notifications">
            <PageTitle title={t('lk.sections.notifications')} />
            {filter === 'unread' && <p className="lk-meta">{t('lke.notifications.unreadOnly')}{' '}
                <button type="button" className="lk-textlink" onClick={() => showOnly('all')}>{t('lke.notifications.showAll')}</button></p>}

            {(loading && page === 1) || (shown.length === 0 && more) ? <p className="lk-meta" role="status">{t('common.loading')}</p>
                : shown.length === 0
                    ? <Empty icon={Bell} title={t(filter === 'unread' ? 'lke.notifications.noUnread' : 'lke.notifications.none')}>{t('lke.notifications.noneHint')}</Empty>
                    : <GroupBox>
                        {shown.map((notif) => {
                            const [Icon, tone, kind] = kindOf(notif);
                            const link = linkOf(notif);
                            const { title, more } = lineOf(notif);
                            const meta = [more || t('lke.notifications.kinds.' + kind), when(notif.createdAt)].filter(Boolean).join(' · ');
                            return <Row key={notif.id} icon={Icon} tone={tone} title={title} meta={meta}
                                className={notif.isRead ? undefined : 'lke-unread'}
                                onClick={() => { if (!notif.isRead) handleMarkRead(notif.id); if (link) navigate(link); }}
                                chevron={!!link}
                                end={notif.isRead ? undefined : <Badge count={1} label={t('lke.notifications.unread')} />}
                                {...holdProps(notif)} />;
                        })}
                    </GroupBox>}
            {more && <div ref={end} className="lke-more" aria-hidden="true" />}
            {loading && page > 1 && shown.length > 0 && <p className="lk-meta" role="status">{t('common.loading')}</p>}

            {flags.notifications !== false && <Btn block variant="secondary" icon={Bell} to="/settings/notifications">{t('lk.settings.notifications')}</Btn>}

            {chosen && <BottomSheet title={lineOf(chosen).title} onClose={() => setChosen(null)}>
                <div className="lke-confirm">
                    {!chosen.isRead && <Btn block variant="secondary" icon={Check} onClick={() => { handleMarkRead(chosen.id); setChosen(null); }}>{t('lke.notifications.markRead')}</Btn>}
                    <Btn block variant="danger" icon={Trash2} onClick={() => { handleDelete(chosen.id); setChosen(null); }}>{t('lke.notifications.delete')}</Btn>
                </div>
            </BottomSheet>}
        </main>
    );
};

export default function AccountNotifications() {
    const { user } = useAuth();
    return <Notifications key={user?.id} />;
}
