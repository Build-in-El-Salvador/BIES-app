import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LIVE_MEMBERS } from '../config/featureFlags';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { secureGet, secureSet } from '../services/secureStore';
import { QRCodeSVG } from 'qrcode.react';
import { eventsApi } from '../services/api';
import { openExternal } from '../utils/openExternal';
import { Zap, Bitcoin, ChevronRight, Plus, Ticket, Trash2, Wallet as WalletIcon } from 'lucide-react';
import ModerationSheet from '../components/moderation/ModerationSheet';
import Wallet from './Wallet';
import { SatlantisBitcoin } from '../components/wallet/SatlantisBitcoin';
import './VisitorPages.css';

function readSaved() {
    try {
        const records = JSON.parse(secureGet('ticketLinks') || '{}');
        return records && typeof records === 'object' && !Array.isArray(records) ? records : {};
    } catch { return {}; }
}

function SavedPasses({ id, es, member }) {
    const [issued, setIssued] = useState([]);
    const [selected, setSelected] = useState(null);
    const [ticketsError, setTicketsError] = useState(false);
    useEffect(() => {
        if (!member) return;
        let active = true;
        eventsApi.myTickets().then(({data}) => {
            if (active) setIssued(data.filter(ticket => ticket.status === 'PAID'));
        }).catch(() => { if (active) setTicketsError(true); });
        return () => { active = false; };
    }, [id, member]);
    const [links, setLinks] = useState(() => readSaved()[id] || []);
    const [url, setUrl] = useState('');
    const [title, setTitle] = useState('');
    const [error, setError] = useState(false);
    const [adding, setAdding] = useState(false);
    function save(value) {
        secureSet('ticketLinks', JSON.stringify({ ...readSaved(), [id]: value }));
        setLinks(value);
    }
    function add(e) {
        e.preventDefault();
        try {
            const u = new URL(url.trim());
            if (!['www.satlantis.io', 'satlantis.io', 'app.satlantis.io'].includes(u.hostname) ||
                u.protocol !== 'https:' || u.port || u.username || u.password) throw new Error();
            save([{ url: u.href, title: title.trim() }, ...links.filter(item => item.url !== u.href)].slice(0, 40));
            setTitle(''); setUrl(''); setError(false); setAdding(false);
        } catch { setError(true); }
    }
    const addLabel = es ? 'Guardar entrada' : 'Save ticket';
    return <section aria-labelledby="passes-title">
        <div className="pass-heading">
            <h2 id="passes-title">{es ? 'Mis entradas' : 'My tickets'}</h2>
            {!!links.length && <button className="pass-add" onClick={() => setAdding(true)}><Plus size={16} />{addLabel}</button>}
        </div>
        {issued.length > 0 && <ul className="pass-list">{issued.map(ticket => <li key={ticket.id}>
            <button onClick={() => setSelected(ticket)}><Ticket size={19}/><span><strong>{ticket.event?.title}</strong><small>{es ? 'Mostrar código QR' : 'Show ticket QR'}</small></span><ChevronRight size={18}/></button>
        </li>)}</ul>}
        {ticketsError && <p role="status">{es ? 'No se pudieron cargar las entradas de BIES.' : 'BIES tickets could not be loaded.'}</p>}
        {selected && <ModerationSheet title={selected.event?.title} onClose={() => setSelected(null)}>
            <QRCodeSVG value={selected.id} size={200} level="M" marginSize={2}/>
            <p>{selected.checkedInAt ? (es ? 'Entrada utilizada' : 'Checked in') : (es ? 'Muestra este código en la entrada.' : 'Show this code at the door.')}</p>
        </ModerationSheet>}
        {links.length ? <ul className="pass-list">{links.map(item => <li className="pass-row" key={item.url}>
            <button className="pass-open" onClick={() => openExternal(item.url)}>
                <span className="pass-stub"><Ticket size={27} /></span><span><strong>{item.title}</strong><small>{es ? 'Abrir entrada' : 'Open ticket'}</small></span><ChevronRight size={18} />
            </button>
            <button className="pass-remove" aria-label={(es ? 'Quitar ' : 'Remove ') + item.title} onClick={() => save(links.filter(l => l.url !== item.url))}><Trash2 size={17}/></button>
        </li>)}</ul> : !issued.length && <div className="pass-empty">
            <span className="pass-icon"><Ticket size={30} /></span>
            <h3>{es ? 'Aún no tienes entradas guardadas' : 'No saved tickets yet'}</h3>
            <p>{es ? 'Guarda el enlace de tu confirmación de Satlantis para abrirlo en la puerta.' : 'Save the ticket link from your Satlantis confirmation to open it at the door.'}</p>
            <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={17}/>{addLabel}</button>
        </div>}
        {adding && <ModerationSheet title={addLabel} onClose={() => setAdding(false)}>
        <form className="visitor-pass-form" onSubmit={add}>
            <label>{es ? 'Evento' : 'Event name'}<input required value={title} maxLength={120} onChange={e => setTitle(e.target.value)} /></label>
            <label>{es ? 'Enlace de la entrada' : 'Satlantis ticket link'}<input required type="url" autoCapitalize="none" autoComplete="off" value={url} maxLength={4096} onChange={e => setUrl(e.target.value)} /></label>
            {error && <p role="alert">{es ? 'Usa un enlace HTTPS de Satlantis.' : 'Use an HTTPS link from Satlantis.'}</p>}
            <button className="btn btn-primary" type="submit">{es ? 'Guardar entrada' : 'Save ticket'}</button>
        </form></ModerationSheet>}</section>;
}

export default function AttendeeWallet() {
    const { user } = useAuth();
    const { i18n } = useTranslation();
    const es = i18n.language?.startsWith('es');
    const { flags } = useFeatureFlags();
    const [selectedBitcoin, setBitcoin] = useState(true);
    const bitcoinAvailable = flags.wallet !== false;
    const bitcoin = bitcoinAvailable && selectedBitcoin;
    return <main className="attendee-wallet">
        <h1 className="wallet-heading"><WalletIcon />{es ? 'Billetera' : 'Wallet'}</h1>
        {bitcoinAvailable && <div className="wallet-sections" aria-label={es ? 'Secciones' : 'Wallet sections'}>
            <button className="wallet-bitcoin" aria-pressed={bitcoin} onClick={() => setBitcoin(true)}><Bitcoin size={18} />Bitcoin</button>
            <button aria-pressed={!bitcoin} onClick={() => setBitcoin(false)}><Ticket size={18} />{es ? 'Entradas' : 'Tickets'}</button>
        </div>}
        {!user ? <section className="guest-panel guest-wallet-panel">
            <div aria-hidden="true" className={'guest-wallet-art ' + (bitcoin ? 'lightning' : 'ticket')}>
                {bitcoin ? <><Zap/><b>Lightning</b><i>₿</i></> : <><Ticket/><b>{es ? 'Entrada' : 'Event ticket'}</b><i/></>}
            </div>
            <h2>{bitcoin ? (es ? 'Tu billetera Bitcoin' : 'Your Bitcoin wallet') : (es ? 'Mis entradas' : 'My tickets')}</h2>
            <p>{bitcoin ? (es ? 'Inicia sesión para abrir tu billetera Lightning.' : 'Sign in to open your Lightning wallet.')
                : (es ? 'Inicia sesión para guardar tus entradas de Satlantis en este dispositivo.' : 'Sign in to keep your Satlantis tickets on this device.')}</p>
            <Link className="guest-primary" state={{ from: { pathname: '/wallet' } }} to="/login">{bitcoin ? (es ? 'Inicia sesión para abrir la billetera' : 'Sign in to open wallet') : (es ? 'Inicia sesión para guardar entradas' : 'Sign in to save tickets')}</Link>
        </section> : bitcoin ? (LIVE_MEMBERS ? <Wallet nwcOnly personalOnly /> : <SatlantisBitcoin />) : <SavedPasses key={user.id} id={user.id} es={es} member={!!user.communityAccess} />}
    </main>;
}
