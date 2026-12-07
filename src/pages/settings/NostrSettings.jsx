import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nip19 } from 'nostr-tools';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowRight, AtSign, BadgeCheck, Check, CheckCircle, Copy, Key, Link as LinkIcon, QrCode, ScanLine, User, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { profilesApi, settingsApi, signerApi } from '../../services/api';
import { nostrSigner } from '../../services/nostrSigner';
import { nostrService } from '../../services/nostrService';
import { followUpPublicProfile, publishPublicProfile } from '../../services/publicNostrProfile';
import RemoteLoginSheet from '../../components/RemoteLoginSheet';
import { isNativePlatform } from '../../utils/platform';
import { ticketsOnly } from '../../utils/storeBuild';
import { secureGet } from '../../services/secureStore';
import { useFeature } from '../../context/FeatureFlagsContext';
import BackButton from '../../components/BackButton';
import { Btn, GroupBox, PageTitle, Row, SectionHead, STROKE, Tag, TileIcon } from '../../design/kit';
import { ErrorLine, Note, Toggle } from './SettingsKit';
import { keyPagePath, takeKeyOffered } from './keyPath';

const DOMAIN = 'buildinelsalvador.com';
const NAME_RE = /^[a-z0-9._-]{3,30}$/;
// Names like the ones sign-up used to hand out (server: services/nip05.ts).
const GIVEN_AT_SIGNUP = /^nostr-[0-9a-f]{8}\d*$/;

// The parts of a BIES profile a public profile can show (server: services/publicNostrProfile.ts).
const PARTS = ['name', 'picture', 'banner', 'about', 'website', 'lightning', 'nip05'];

// Signatures the log leaves out: one per relay connection, one per upload.
const QUIET_KINDS = [22242, 24242];

// npub1abcdefgh…wxyz: enough to recognise it, on one line.
const shortNpub = (npub) => `${npub.slice(0, 12)}…${npub.slice(-6)}`;
const KIND_LABELS = {
    0: 'profile', 1: 'post', 3: 'follows', 5: 'deletion', 6: 'repost', 7: 'reaction', 1984: 'report',
    9734: 'zap', 10002: 'relays', 27235: 'keyProof', 30402: 'listing', 31923: 'event', 31925: 'rsvp',
};

/**
 * Settings → Nostr settings (the design study's nostr): a page of links to
 * the member's Nostr identity, their key, and on the website a connected
 * wallet. With `identity`, the identity itself (the study's nostrKey): the
 * public ID, then copy, QR code and signing in elsewhere, the BIES address
 * (which is what makes a member verified), their profile on public Nostr,
 * and, for keys BIES holds, what BIES signed for them.
 *
 * Public Nostr is off until the member switches it on, and nothing goes out
 * until they press Publish. It's on the website only for now: the phone
 * apps show only what can be changed in them (Mike, 2026-11-02). A public
 * profile published on the website still follows changes made in the app.
 */
const NostrSettings = ({ identity = false }) => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const walletOn = useFeature('wallet');
    if (identity) return <NostrIdentity />;
    const npub = user?.nostrPubkey ? nip19.npubEncode(user.nostrPubkey) : null;
    // A wallet connection is the website's (the store apps' wallet is Tickets).
    const walletRow = walletOn && !ticketsOnly() && secureGet('nwc');
    return <div className="lk-page st-page">
        <BackButton fallback="/settings" />
        <PageTitle title={t('lk.settings.nostr')} lede={t('st.nostr.lede')} />
        {!npub ? <div className="lk-box"><p>{t('settings.noNostrKey')}</p></div> : <GroupBox>
            <Row icon={Key} tone="sand" title={t('st.nostr.identity')} to="/settings/nostr/identity" data-testid="nostr-identity" />
            {takeKeyOffered(user) && <Row icon={Key} tone="sand" title={t('st.key.title')} to={keyPagePath(user)} data-testid="nostr-your-key" />}
            {walletRow && <Row icon={LinkIcon} tone="gold" title={t('wa.connected.title')} to="/settings/wallet/connected" />}
        </GroupBox>}
    </div>;
};

/** Settings → Nostr settings → Nostr identity. */
function NostrIdentity() {
    const { t, i18n } = useTranslation();
    const { user, refreshUser } = useAuth();
    const native = isNativePlatform();
    const npub = user?.nostrPubkey ? nip19.npubEncode(user.nostrPubkey) : null;

    const [state, setState] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [copied, setCopied] = useState(false);
    const [scanning, setScanning] = useState(false);
    const closeScan = useCallback(() => setScanning(false), []);
    const [showQr, setShowQr] = useState(false);

    const load = useCallback(() => {
        setLoadError('');
        // The phone apps don't show the public profile: no preview to fetch.
        return settingsApi.getNostr({ preview: native ? 0 : 1 })
            .then(setState)
            .catch(() => setLoadError(t('nostrSettings.loadFailed')));
    }, [t, native]);
    useEffect(() => { if (npub) load(); }, [load, npub]);

    const copyNpub = () => {
        navigator.clipboard?.writeText(npub);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    return <div className="lk-page st-page">
        <BackButton fallback="/settings/nostr" />
        <PageTitle title={t('st.nostr.identity')} />
        <div className="lk-over st-state-tile"><TileIcon icon={Key} tone="sand" /></div>
        {!npub ? <div className="lk-box"><p>{t('settings.noNostrKey')}</p></div> : <>
            <div className="lk-box st-state-box">
                <p>{t('st.nostr.identityBody')}</p>
                <span title={npub} data-testid="nostr-npub"><Tag>{t('st.nostr.publicId', { npub: shortNpub(npub) })}</Tag></span>
            </div>
            {takeKeyOffered(user) && <Btn block icon={ArrowRight} to={keyPagePath(user)}>{t('st.nostr.viewKey')}</Btn>}
            <div className="st-links">
                <Row icon={copied ? Check : Copy} tone="sand" title={copied ? t('nostrSettings.copied') : t('st.nostr.copyId')} onClick={copyNpub} chevron={false} />
                <Row icon={QrCode} tone="sand" title={showQr ? t('nostrSettings.hideQr') : t('nostrSettings.showQr')} onClick={() => setShowQr((v) => !v)}
                    aria-expanded={showQr} chevron={false} />
                {showQr && <div className="st-qr"><QRCodeSVG value={`nostr:${npub}`} size={184} /></div>}
                <Row icon={ScanLine} tone="sand" title={t('remoteLogin.scan')} meta={t('remoteLogin.row')} onClick={() => setScanning(true)} data-testid="nostr-scan-login" />
            </div>
            {scanning && <RemoteLoginSheet key={user.nostrPubkey} user={user} onClose={closeScan}/>}

            {loadError && <ErrorLine action={<button type="button" className="lk-textlink" onClick={load}>{t('nostrSettings.retry')}</button>}>{loadError}</ErrorLine>}
            {!state && !loadError && <p className="st-note" role="status">{t('nostrSettings.loading')}…</p>}
            {state && <>
                <BiesAddress state={state} native={native} onSaved={() => { load(); refreshUser?.(); }} />
                {!native && <PublicProfile state={state} setState={setState} reload={load} />}
                {state.hosted && <SigningLog language={i18n.language} />}
            </>}
        </>}
    </div>;
}

/** Why a name can't be had, as a message, or '' when it can. */
function nameProblem(t, name, check) {
    if (!name) return '';
    if (!NAME_RE.test(name)) return t('nostrSettings.nameRules');
    if (GIVEN_AT_SIGNUP.test(name)) return t('nostrSettings.nameReserved');
    if (check?.name !== name) return '';
    if (check.reason === 'reserved') return t('nostrSettings.nameReserved');
    if (check.reason === 'held') return t('nostrSettings.nameHeld');
    if (check.available === false) return t('nostrSettings.nameTaken');
    return '';
}

/** The member's BIES address: claim one, change it or remove it. */
function BiesAddress({ state, native, onSaved }) {
    const { t } = useTranslation();
    const current = state.nip05Name || '';
    const verified = state.verified;
    const [editing, setEditing] = useState(false);
    const [name, setName] = useState('');
    const [check, setCheck] = useState(null); // { name, available, reason }
    const [saving, setSaving] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [error, setError] = useState('');
    const [done, setDone] = useState('');

    const formOpen = editing || !verified;

    // Availability, a moment after typing stops.
    useEffect(() => {
        if (!formOpen || !NAME_RE.test(name) || name === current) { setCheck(null); return undefined; }
        const timer = setTimeout(() => {
            profilesApi.checkNip05(name).then((res) => setCheck({ name, ...res })).catch(() => setCheck(null));
        }, 400);
        return () => clearTimeout(timer);
    }, [name, current, formOpen]);

    useEffect(() => {
        if (!confirmRemove) return undefined;
        const timer = setTimeout(() => setConfirmRemove(false), 8000);
        return () => clearTimeout(timer);
    }, [confirmRemove]);

    const save = async (next) => {
        setSaving(true);
        setError('');
        setDone('');
        try {
            const saved = await profilesApi.update({ nip05Name: next });
            // The member's own key: the app updates their profile on BIES's
            // relay and, if they published one, on public Nostr, so neither
            // keeps an address that no longer works (the server does both for
            // keys it holds), the public one with the parts they published.
            // One signature after the other, and not where each is an app
            // switch (Amber).
            if (!state.hosted && nostrSigner.canSignSilently) {
                const privacy = await settingsApi.getPrivacy().catch(() => null);
                const nip05 = next && privacy?.links !== 'ONLY_ME' ? `${next}@${DOMAIN}` : '';
                await nostrService.updateProfileToBiesRelay({ nip05 })
                    .catch((err) => console.error('Relay profile sync failed (non-blocking):', err));
                if (saved?.publicNostrStale) {
                    await followUpPublicProfile().catch((err) => console.error('Public profile sync failed (non-blocking):', err));
                }
            }
            setEditing(false);
            setName('');
            setConfirmRemove(false);
            setDone(next ? t('nostrSettings.claimed', { address: `${next}@${DOMAIN}` }) : t('nostrSettings.removed'));
            onSaved();
        } catch (err) {
            const reason = err?.data?.reason;
            setError(err?.status === 409
                ? t(reason === 'reserved' ? 'nostrSettings.nameReserved' : reason === 'held' ? 'nostrSettings.nameHeld' : 'nostrSettings.nameTaken')
                : t('nostrSettings.saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    const problem = nameProblem(t, name, check);
    const available = !problem && check?.name === name && check.available === true;

    return <>
        <SectionHead title={t('nostrSettings.addressTitle')} />
        <div className="lk-box st-address-box">
            {verified && <p className="st-address" data-testid="nostr-address">
                <BadgeCheck strokeWidth={STROKE} aria-hidden="true" /><span>{current}@{DOMAIN}</span></p>}
            {verified && !editing && <p>{t('nostrSettings.verifiedNote')}</p>}
            {!verified && current && <p>{t('nostrSettings.signupAddress', { address: `${current}@${DOMAIN}` })}</p>}
            {!verified && !current && <p>{t('nostrSettings.claimIntro')}</p>}

            {formOpen && <form onSubmit={(e) => { e.preventDefault(); if (available && !saving) save(name); }}>
                <label className="st-name-field">
                    <AtSign strokeWidth={STROKE} aria-hidden="true" />
                    <input value={name}
                        onChange={(e) => { setName(e.target.value.toLowerCase().replace(/\s/g, '')); setError(''); setDone(''); }}
                        placeholder={t('nostrSettings.namePlaceholder')} autoCapitalize="none" autoCorrect="off" spellCheck={false}
                        maxLength={30} aria-label={t('nostrSettings.nameLabel')} data-testid="nostr-address-input" />
                    <span>@{DOMAIN}</span>
                </label>
                {problem && <p className="st-hint st-bad"><X strokeWidth={STROKE} aria-hidden="true" /> {problem}</p>}
                {available && <p className="st-hint st-good"><CheckCircle strokeWidth={STROKE} aria-hidden="true" /> {t('nostrSettings.nameFree')}</p>}
                <div className="lk-actions">
                    <Btn type="submit" disabled={!available || saving} data-testid="nostr-address-claim">
                        {saving ? t('nostrSettings.saving') : verified ? t('nostrSettings.change') : t('nostrSettings.claim')}</Btn>
                    {editing && <Btn variant="secondary" onClick={() => { setEditing(false); setName(''); }}>{t('common.cancel')}</Btn>}
                </div>
            </form>}

            {!verified && current && !editing && <button type="button" className="lk-textlink" disabled={saving}
                onClick={() => (confirmRemove ? save('') : setConfirmRemove(true))} data-testid="nostr-signup-address-remove">
                {confirmRemove ? t('nostrSettings.removeOldConfirm') : t('nostrSettings.removeOld')}</button>}
            {verified && !editing && <div className="lk-actions">
                <Btn variant="secondary" onClick={() => { setEditing(true); setDone(''); }} data-testid="nostr-address-change">{t('nostrSettings.changeName')}</Btn>
                <Btn variant={confirmRemove ? 'danger' : 'secondary'} disabled={saving}
                    onClick={() => (confirmRemove ? save('') : setConfirmRemove(true))} data-testid="nostr-address-remove">
                    {confirmRemove ? t('nostrSettings.removeConfirm') : t('nostrSettings.remove')}</Btn>
            </div>}
            {confirmRemove && <p className="st-muted">{t(verified ? 'nostrSettings.removeWarning' : 'nostrSettings.removeOldWarning')}</p>}
            {error && <ErrorLine>{error}</ErrorLine>}
            {done && <p className="st-hint st-good" role="status">{done}</p>}
        </div>
        <Note>{t(native ? 'nostrSettings.addressFooterApp' : 'nostrSettings.addressFooter')}</Note>
    </>;
}

// A photo address from a Nostr profile, which anyone can write: web addresses only.
const webImage = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);
const text = (value) => (typeof value === 'string' ? value : '');

/** A Nostr profile as other apps would show it. */
function ProfileCard({ profile }) {
    const { t } = useTranslation();
    const name = text(profile.display_name) || text(profile.name);
    const banner = webImage(profile.banner);
    const picture = webImage(profile.picture);
    return (
        <div className="st-card">
            {banner && <img className="st-card-banner" src={banner} alt="" />}
            <div className="st-card-body">
                <div className="st-card-photo">{picture ? <img src={picture} alt="" /> : <User strokeWidth={STROKE} aria-hidden="true" />}</div>
                <div className="st-card-text">
                    <span className="st-card-name">{name || t('nostrSettings.noName')}</span>
                    {text(profile.name) && text(profile.display_name) && profile.name !== profile.display_name && <span className="st-card-line">@{profile.name}</span>}
                    {text(profile.nip05) && <span className="st-card-line">{profile.nip05}</span>}
                    {text(profile.website) && <span className="st-card-line">{profile.website}</span>}
                    {/* No Lightning address in the store apps (utils/storeBuild.js). */}
                    {!ticketsOnly() && (text(profile.lud16) || text(profile.lud06)) && <span className="st-card-line">⚡ {text(profile.lud16) || t('nostrSettings.lnurl')}</span>}
                    {text(profile.about) && <span className="st-card-about">{profile.about}</span>}
                </div>
            </div>
        </div>
    );
}

const PUBLISH_ERRORS = {
    relays_unreachable: 'nostrSettings.relaysUnreachable',
    relays_refused: 'nostrSettings.relaysRefused',
};

/**
 * The switch, the ticked parts, a preview, and Publish. Parts Settings →
 * Privacy hides can't be ticked; nothing can be changed while publishing.
 */
function PublicProfile({ state, setState, reload }) {
    const { t, i18n } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [done, setDone] = useState('');
    const saves = useRef(Promise.resolve());
    const waiting = useRef(0);
    // What the member last chose: each save sends all of it, so quick taps
    // can't undo each other, and the page reloads (a fresh preview) only once
    // the last one is saved.
    const wanted = useRef(null);

    const change = (changes) => {
        wanted.current = { on: state.on, parts: state.parts, ...wanted.current, ...changes };
        setState((s) => ({ ...s, ...changes }));
        setError('');
        setDone('');
        waiting.current += 1;
        saves.current = saves.current
            .then(() => settingsApi.updateNostr(wanted.current))
            .catch(() => setError(t('nostrSettings.saveFailed')))
            .then(() => {
                waiting.current -= 1;
                if (waiting.current === 0) { wanted.current = null; return reload(); }
                return undefined;
            });
    };

    const togglePart = (part, on) => {
        const now = wanted.current?.parts ?? state.parts;
        const parts = on ? [...now, part] : now.filter((p) => p !== part);
        change({ parts: PARTS.filter((p) => parts.includes(p)) });
    };

    const publish = async () => {
        setBusy(true);
        setError('');
        setDone('');
        try {
            await saves.current;
            // What the preview showed as on public Nostr now: if the relays
            // give back less this time, the server publishes nothing.
            await publishPublicProfile(state.currentAt ?? null);
            setDone(t('nostrSettings.published'));
            await reload();
        } catch (err) {
            setError(t(PUBLISH_ERRORS[err?.data?.reason] || 'nostrSettings.publishFailed'));
        } finally {
            setBusy(false);
        }
    };

    const when = state.publishedAt
        ? new Date(state.publishedAt).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })
        : null;
    const hiddenParts = state.hiddenParts || [];

    return <>
        <SectionHead title={t('nostrSettings.publicTitle')} />
        <GroupBox>
            <Toggle label={t('nostrSettings.publicSwitch')} note={t('nostrSettings.publicSwitchDesc')} checked={state.on}
                onChange={(on) => change({ on })} disabled={busy} testId="nostr-public-switch" />
            {state.on && PARTS.map((part) => {
                const hidden = hiddenParts.includes(part);
                return <Toggle key={part} label={t(`nostrSettings.parts.${part}`)}
                    note={hidden ? t('nostrSettings.parts.hiddenByPrivacy') : part === 'nip05' && !state.verified ? t('nostrSettings.parts.nip05None') : undefined}
                    checked={!hidden && state.parts.includes(part)} onChange={(on) => togglePart(part, on)}
                    disabled={hidden || busy} testId={`nostr-part-${part}`} />;
            })}
        </GroupBox>
        <Note>{state.on ? t('nostrSettings.publicFooterOn') : t('nostrSettings.publicFooterOff')}</Note>

        {state.on && <>
            <SectionHead title={t('nostrSettings.previewTitle')} />
            <div className="lk-box st-preview">
                {state.reachable === false ? <>
                    <p role="status">{t('nostrSettings.couldNotCheck')}</p>
                    <Btn variant="secondary" onClick={reload} disabled={busy}>{t('nostrSettings.retry')}</Btn>
                </> : state.next ? <>
                    <p className="st-over">{t('nostrSettings.afterPublishing')}</p>
                    <ProfileCard profile={state.next} />
                    <details className="st-details">
                        <summary>{t('nostrSettings.nowOnPublic')}</summary>
                        {state.current ? <ProfileCard profile={state.current} /> : <p className="st-muted">{t('nostrSettings.nothingYet')}</p>}
                    </details>
                    {!state.current && !state.publishedAt && <p className="st-muted">{t('nostrSettings.nothingFoundNote')}</p>}
                </> : <p className="st-muted" role="status">{t('nostrSettings.loading')}…</p>}
                <Btn block onClick={publish} disabled={busy || !state.next} data-testid="nostr-publish">
                    {busy ? t('nostrSettings.publishing') : t('nostrSettings.publish')}</Btn>
                <p className="st-muted">{when ? t('nostrSettings.lastPublished', { when }) : t('nostrSettings.notPublished')}</p>
                {error && <ErrorLine>{error}</ErrorLine>}
                {done && <p className="st-hint st-good" role="status">{done}</p>}
            </div>
            <Note>{t('nostrSettings.previewFooter')}</Note>
        </>}
    </>;
}

/** What BIES signed with the key it keeps for the member. */
function SigningLog({ language }) {
    const { t } = useTranslation();
    const [rows, setRows] = useState(null);
    const [next, setNext] = useState(null); // where the next page starts
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(false);

    const loadPage = useCallback((before) => {
        setLoading(true);
        return signerApi.log(20, QUIET_KINDS, before)
            .then((res) => {
                setRows((r) => [...(before ? r || [] : []), ...(res.signatures || [])]);
                setNext(res.next);
                setError(false);
            })
            .catch(() => setError(true))
            .finally(() => setLoading(false));
    }, []);
    useEffect(() => { loadPage(null); }, [loadPage]);

    return <>
        <SectionHead title={t('nostrSettings.logTitle')} />
        {error && <ErrorLine>{t('nostrSettings.logFailed')}</ErrorLine>}
        {!error && rows === null && <p className="st-note" role="status">{t('nostrSettings.loading')}…</p>}
        {rows?.length === 0 && <div className="lk-box"><p>{t('nostrSettings.logEmpty')}</p></div>}
        {rows?.length > 0 && <GroupBox>
            {rows.map((s) => <Row key={s.id}
                title={KIND_LABELS[s.kind] ? t(`nostrSettings.kinds.${KIND_LABELS[s.kind]}`) : t('nostrSettings.kinds.other', { kind: s.kind })}
                meta={`${s.source === 'app' ? t('nostrSettings.byYou') : t('nostrSettings.byBies')} · ${new Date(s.createdAt).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' })}`} />)}
        </GroupBox>}
        {next && <Btn variant="secondary" block onClick={() => loadPage(next)} disabled={loading}>{t('nostrSettings.showMore')}</Btn>}
        <Note>{t('nostrSettings.logFooter')}</Note>
    </>;
}

export default NostrSettings;
