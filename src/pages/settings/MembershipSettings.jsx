import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, BadgeCheck, CalendarCheck, CalendarClock, Repeat, ShieldCheck, User } from 'lucide-react';
import { membershipApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import BackButton from '../../components/BackButton';
import { accessGivenByBies, membershipStatus } from '../../components/MembershipDetails';
import { Btn, GroupBox, PageTitle, Row, SectionHead, Tag } from '../../design/kit';
import { membershipLinks } from '../../utils/storeBuild';
import '../../design/areas/wallet.css';

const MANAGE_URL = 'https://www.satlantis.io/communities/1000093';

/** The member's BIES membership (the design study's membership): the card, its details, and Satlantis. */
export default function MembershipSettings() {
    const { user } = useAuth();
    const { t, i18n } = useTranslation();
    const [info, setInfo] = useState(null);
    useEffect(() => {
        let active = true;
        membershipApi.me().then(data => { if (active) setInfo(data); }).catch(() => { if (active) setInfo({ status: 'unavailable' }); });
        return () => { active = false; };
    }, [user.id]);
    const m = info || {};
    const status = info ? membershipStatus(m.status, i18n.language) : t('common.loading');
    const good = ['active', 'free', 'organizer'].includes(m.status);
    const name = user.profile?.name || user.displayName || user.email || '';
    const fmt = value => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeZone: 'America/El_Salvador' }).format(new Date(value));
    // Access from a grant or a staff role: no membership status to contradict it.
    const given = accessGivenByBies(info);
    // The store apps show no seller, plan or billing (utils/storeBuild.js).
    const links = membershipLinks();
    const line = [links && m.tier, links && !given && t('wa.membership.managed')].filter(Boolean).join(' · ');
    const exception = m.exception && t(m.exception === 'admin' ? 'wa.membership.byAdminRole' : m.exception === 'moderator' ? 'wa.membership.byModerator' : 'wa.membership.byGrant');
    return <div className="lk-page wa-page">
        <BackButton fallback={user.communityAccess ? '/settings' : '/account'} />
        <PageTitle title={t('wa.membership.title')} />
        <div className="wa-pass wa-membership">
            <Tag tone={info ? (good || given ? 'good' : 'warm') : undefined}>{given ? t('wa.access.given') : status}</Tag>
            <strong className="wa-pass-title">Build in El Salvador</strong>
            {name && <p>{name}</p>}
            {line && <small>{line}</small>}
        </div>
        <SectionHead title={t('wa.membership.details')} />
        <GroupBox>
            <Row icon={User} tone="sky" title={t('wa.membership.identity')} meta={name} to={user.communityAccess ? '/profile' : undefined} />
            <Row icon={BadgeCheck} tone="fig" title={t('wa.membership.access')} meta={exception || status} to="/settings/membership/access" />
            {m.organizer && <Row icon={ShieldCheck} tone="fig" title={t(m.organizer === 'owner' ? 'wa.membership.creator' : 'wa.membership.coAdmin')} />}
            {links && m.tier && m.period && <Row icon={Repeat} tone="sky" title={t('wa.membership.period')} meta={t('wa.membership.period_' + m.period, { defaultValue: m.period })} />}
            {m.tier && <Row icon={CalendarCheck} tone="sky" title={t('wa.membership.start')} meta={m.joinedAt ? fmt(m.joinedAt) : t('wa.membership.notProvided')} />}
            {m.tier && <Row icon={CalendarClock} tone="sky" title={t('wa.membership.expiry')}
                meta={m.status === 'grace' && m.graceEndsAt ? t('wa.membership.graceUntil', { date: fmt(m.graceEndsAt) }) : m.expiresAt ? fmt(m.expiresAt) : t('wa.membership.noDate')} />}
        </GroupBox>
        {links && <Btn block href={MANAGE_URL} target="_blank" rel="noopener noreferrer">
            {t('wa.membership.manage')}<ArrowUpRight strokeWidth={1.8} aria-hidden="true" /></Btn>}
    </div>;
}
