import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowUpRight, Calendar, Link as LinkIcon, LogIn, MapPin, Plus, Ticket, Trash2, Zap } from 'lucide-react';
import { LIVE_MEMBERS } from '../config/featureFlags';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { secureGet, secureSet } from '../services/secureStore';
import { eventsApi } from '../services/api';
import { openExternal } from '../utils/openExternal';
import { dayLine, timeOf } from '../utils/eventFormat';
import { ticketsOnly } from '../utils/storeBuild';
import { Btn, Empty, Field, PageTitle, Row, Seg, STROKE, Tag } from '../design/kit';
import { BottomSheet } from '../design/sheets';
import Wallet from './Wallet';
import { SatlantisBitcoin } from '../components/wallet/SatlantisBitcoin';
import '../design/areas/wallet.css';

function readSaved() {
    try {
        const records = JSON.parse(secureGet('ticketLinks') || '{}');
        return records && typeof records === 'object' && !Array.isArray(records) ? records : {};
    } catch { return {}; }
}

/** A Satlantis ticket link, or null: HTTPS on satlantis.io only. */
function satlantisLink(value) {
    try {
        const u = new URL(String(value).trim());
        if (!['www.satlantis.io', 'satlantis.io', 'app.satlantis.io'].includes(u.hostname) ||
            u.protocol !== 'https:' || u.port || u.username || u.password) return null;
        return u.href;
    } catch { return null; }
}

/** Back to the page before (the tickets list), or there when opened by a link. */
function useLeave() {
    const navigate = useNavigate();
    return () => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/wallet?tab=tickets', { replace: true }));
}

/** The design study's saveTicket: a page of its own. */
function SaveTicket({ links, save }) {
    const { t } = useTranslation();
    const leave = useLeave();
    const [title, setTitle] = useState('');
    const [url, setUrl] = useState('');
    const [error, setError] = useState(false);
    function submit(e) {
        e.preventDefault();
        const href = satlantisLink(url);
        if (!title.trim()) { e.currentTarget.elements[0]?.focus(); return; }
        if (!href) { setError(true); return; }
        save([{ url: href, title: title.trim() }, ...links.filter(item => item.url !== href)].slice(0, 40));
        leave();
    }
    return <form onSubmit={submit} noValidate>
        <PageTitle title={t('wa.tickets.saveTitle')} />
        <Field label={t('wa.tickets.eventName')} required value={title} maxLength={120} onChange={e => setTitle(e.target.value)} />
        <Field label={t('wa.tickets.link')} required type="url" inputMode="url" autoCapitalize="none" autoComplete="off" placeholder="https://www.satlantis.io/…"
            value={url} maxLength={4096} aria-invalid={error || undefined} onChange={e => { setUrl(e.target.value); setError(false); }} />
        {error && <p className="wa-alert" role="alert">{t('wa.tickets.linkError')}</p>}
        <Btn block type="submit">{t('wa.tickets.save')}</Btn>
    </form>;
}

/** An issued BIES ticket: the pass and its QR for the door (the design study's ticket). */
function TicketPass({ ticket }) {
    const { t, i18n } = useTranslation();
    const leave = useLeave();
    const event = ticket.event || {};
    const when = event.startDate ? [dayLine(event.startDate, i18n.language), timeOf(event.startDate, i18n.language)].join(' · ') : '';
    return <>
        <PageTitle title={t('wa.tickets.yourTicket')} />
        <div className="wa-pass wa-ticket">
            <Tag tone={ticket.checkedInAt ? undefined : 'good'}>{t(ticket.checkedInAt ? 'wa.tickets.checkedIn' : 'wa.tickets.paid')}</Tag>
            <strong className="wa-pass-title">{event.title}</strong>
            {when && <span className="lk-meta"><Calendar strokeWidth={STROKE} aria-hidden="true" />{when}</span>}
            {event.locationName && <span className="lk-meta"><MapPin strokeWidth={STROKE} aria-hidden="true" />{event.locationName}</span>}
            <div className="wa-stub"><strong>{t('wa.tickets.biesTicket')}</strong><Ticket strokeWidth={STROKE} aria-hidden="true" /></div>
        </div>
        <div className="wa-qr-card">
            <QRCodeSVG value={ticket.id} size={184} level="M" marginSize={2} title={t('wa.tickets.qrLabel')} />
        </div>
        <p className="wa-hint">{t(ticket.checkedInAt ? 'wa.tickets.used' : 'wa.tickets.atTheDoor')}</p>
        <Btn block icon={Ticket} onClick={leave}>{t('wa.tickets.mine')}</Btn>
    </>;
}

/** Tickets: BIES tickets bought here, and Satlantis ticket links kept on this device. */
function SavedPasses({ id, member, view, pick, title, nav }) {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    // The calendar while Events is switched on.
    const { flags } = useFeatureFlags();
    const eventsOn = flags.events !== false;
    const [issued, setIssued] = useState(null);
    const [ticketsError, setTicketsError] = useState(false);
    const [open, setOpen] = useState(null);
    useEffect(() => {
        if (!member) { setIssued([]); return undefined; }
        let active = true;
        eventsApi.myTickets().then(({data}) => {
            if (active) setIssued(data.filter(ticket => ticket.status === 'PAID'));
        }).catch(() => { if (active) { setIssued([]); setTicketsError(true); } });
        return () => { active = false; };
    }, [id, member]);
    const [links, setLinks] = useState(() => readSaved()[id] || []);
    function save(value) {
        secureSet('ticketLinks', JSON.stringify({ ...readSaved(), [id]: value }));
        setLinks(value);
    }
    if (view === 'save') return <SaveTicket links={links} save={save} />;
    if (view === 'ticket') {
        const ticket = issued?.find(item => item.id === pick);
        if (ticket) return <TicketPass ticket={ticket} />;
        if (issued) return <>
            <PageTitle title={t('wa.tickets.noTicket')} />
            {eventsOn && <Btn block icon={Calendar} to="/events">{t('wa.tickets.browse')}</Btn>}
        </>;
    }
    const push = (params) => navigate('/wallet?' + new URLSearchParams({ tab: 'tickets', ...params }));
    const rows = [
        ...(issued || []).map(ticket => <Row key={ticket.id} icon={Ticket} tone="fig" title={ticket.event?.title}
            meta={[t('wa.tickets.biesTicket'), ticket.event?.startDate && dayLine(ticket.event.startDate, i18n.language)].filter(Boolean).join(' · ')}
            onClick={() => push({ view: 'ticket', id: ticket.id })} />),
        ...links.map(item => <Row key={item.url} icon={LinkIcon} tone="gold" title={item.title || t('wa.tickets.untitled')}
            meta={t('wa.tickets.savedLink')} onClick={() => setOpen(item)} />),
    ];
    return <>
        <PageTitle title={title} />
        {nav}
        {ticketsError && <p className="lk-meta" role="status">{t('wa.tickets.loadFailed')}</p>}
        {issued === null ? <p className="lk-meta" role="status">{t('common.loading')}</p>
            : rows.length ? <div className="lk-list">{rows}</div>
            : <Empty icon={Ticket} title={t('wa.tickets.none')}>{t(eventsOn ? 'wa.tickets.noneBody' : 'wa.tickets.noneBodySaved')}</Empty>}
        <Btn block variant="secondary" icon={Plus} onClick={() => push({ view: 'save' })}>{t('wa.tickets.saveTitle')}</Btn>
        {eventsOn && <Btn block variant="secondary" icon={Calendar} to="/events">{t('wa.tickets.browse')}</Btn>}
        {open && <BottomSheet title={open.title || t('wa.tickets.untitled')} onClose={() => setOpen(null)}>
            <Btn block icon={ArrowUpRight} onClick={() => openExternal(open.url)}>{t('wa.tickets.openSaved')}</Btn>
            <Btn block variant="secondary" icon={Trash2} onClick={() => { save(links.filter(l => l.url !== open.url)); setOpen(null); }}>
                {t('wa.tickets.remove')}</Btn>
        </BottomSheet>}
    </>;
}

/**
 * /wallet in the member app: Bitcoin (the Satlantis wallet) and Tickets, or
 * Tickets alone in the store apps (utils/storeBuild.js). A guest sees what
 * signing in opens. Steps are pages of their own (?view=…), so back works.
 */
export default function AttendeeWallet() {
    const { user } = useAuth();
    const { t } = useTranslation();
    const { flags } = useFeatureFlags();
    const [params, setParams] = useSearchParams();
    const bitcoinAvailable = flags.wallet !== false && !ticketsOnly();
    const bitcoin = bitcoinAvailable && params.get('tab') !== 'tickets';
    const view = params.get('view') || '';
    // A guest's sections carry icons; a member's are words, as in the study.
    const visitor = !user?.communityAccess;
    const choose = (tab) => setParams(tab === 'tickets' ? { tab } : {}, { replace: true });
    const nav = bitcoinAvailable && <div className={visitor ? 'wa-sections' : undefined}>
        <Seg label={t('wa.wallet.sections')} value={bitcoin ? 'bitcoin' : 'tickets'} onChange={choose} items={[
            ['bitcoin', <>{visitor && <Zap strokeWidth={STROKE} aria-hidden="true" />}Bitcoin</>],
            ['tickets', <>{visitor && <Ticket strokeWidth={STROKE} aria-hidden="true" />}{t('lk.sections.tickets')}</>],
        ]} />
    </div>;
    const walletTitle = bitcoinAvailable ? t('nav.wallet') : t('lk.sections.tickets');

    if (!user) return <main className="lk-page wa-page">
        <PageTitle title={walletTitle} />
        {nav}
        <section className="wa-visitor">
            {bitcoin
                ? <div className="wa-sample-wallet" aria-hidden="true"><span><Zap strokeWidth={STROKE} /></span><b>Lightning</b><i>₿</i></div>
                : <div className="wa-sample-pass" aria-hidden="true"><div><Ticket strokeWidth={STROKE} /><b>BIES</b></div><span>{t('wa.tickets.eventTicket')}</span><i /></div>}
            <h2>{t(bitcoin ? 'wa.wallet.guestTitle' : 'wa.tickets.mine')}</h2>
            <p>{t(bitcoin ? 'wa.wallet.guestBody' : 'wa.tickets.guestBody')}</p>
            <Btn block icon={LogIn} to="/login" state={{ from: { pathname: '/wallet' } }}>
                {t(bitcoin ? 'wa.wallet.guestSignIn' : 'wa.tickets.guestSignIn')}</Btn>
        </section>
    </main>;

    return <main className="lk-page wa-page">
        {bitcoin
            ? (LIVE_MEMBERS ? <><PageTitle title={walletTitle} />{nav}<Wallet nwcOnly personalOnly /></> : <SatlantisBitcoin title={walletTitle} nav={nav} />)
            : <SavedPasses key={user.id} id={user.id} member={!!user.communityAccess} view={view} pick={params.get('id')}
                title={visitor || !bitcoinAvailable ? walletTitle : t('wa.tickets.mine')} nav={nav} />}
    </main>;
}
