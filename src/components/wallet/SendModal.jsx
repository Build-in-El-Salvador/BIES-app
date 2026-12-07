import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    X, Zap, ClipboardPaste, CheckCircle, AlertCircle, AlertTriangle, Loader2, Users,
    Check, Pencil, ScanLine, Wallet as WalletIcon, ArrowRight, XCircle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import WalletContactPicker from './WalletContactPicker';
import { Btn, Field, PageTitle, Row, STROKE, Tag, TileIcon } from '../../design/kit';
import { useRegisterBack } from '../../design/chrome';
import { satlantisWalletApi } from '../../services/api';
import {
    isBolt11, decodeBolt11Amount, isBolt12Offer, isLnurl,
    resolveLud16, requestInvoice,
} from '../../services/lightningService';

/**
 * SendModal — pay a bolt11 invoice OR a Lightning address / LNURL + amount.
 *
 * Substates: 'input' -> 'resolving' -> 'confirm' -> 'paying' -> 'success' | 'error'.
 * Bolt11 amounts are decoded client-side for the preview (HRP parse only);
 * addresses/LNURLs resolve via the existing lightningService (msats = sats*1000).
 * Payment goes through the untouched useWallet.payInvoice.
 */
const SendModal = ({ open, onClose, onPaid, wallet, initialInput = '', contactsOwner, page = false }) => {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const { payInvoice, balance, refreshBalance, walletType } = wallet;

    const [step, setStep] = useState('input'); // 'input' | 'resolving' | 'confirm' | 'paying' | 'success' | 'error' | 'unknown'
    const [input, setInput] = useState('');
    const [selectingContact, setSelectingContact] = useState(false);
    const [contact, setContact] = useState(null);
    const [amount, setAmount] = useState('');
    const [inlineError, setInlineError] = useState('');
    const [resolved, setResolved] = useState(null); // { bolt11, amountSats, destination }
    const [payError, setPayError] = useState('');
    // Generation counter: bumped on every open/close so in-flight LNURL
    // resolves from a previous session can never mutate the current one.
    const sessionRef = useRef(0);

    // Fresh state on every open.
    useEffect(() => {
        sessionRef.current += 1;
        if (!open) return;
        const sats = isBolt11(initialInput) ? decodeBolt11Amount(initialInput) : null;
        setStep(sats > 0 ? 'confirm' : 'input');
        setInput(initialInput);
        setSelectingContact(false);
        setContact(null);
        setAmount('');
        setInlineError('');
        setResolved(sats > 0 ? { bolt11: initialInput, amountSats: sats, destination: null } : null);
        setPayError('');
    }, [open, initialInput]);

    // As a page (the member app), the app bar's back key steps back through
    // the flow: from the contacts or the review to the form.
    useRegisterBack(() => {
        if (selectingContact) setSelectingContact(false);
        else setStep('input');
    }, page && open && (selectingContact || step === 'confirm' || step === 'error'));

    // Idempotent body scroll lock — skip if another modal already locked it.
    useEffect(() => {
        if (!open || page) return undefined;
        if (document.body.style.position === 'fixed') return undefined;
        const scrollY = window.scrollY;
        document.body.style.position = 'fixed';
        document.body.style.top = `-${scrollY}px`;
        document.body.style.left = '0';
        document.body.style.right = '0';
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.position = '';
            document.body.style.top = '';
            document.body.style.left = '';
            document.body.style.right = '';
            document.body.style.overflow = '';
            window.scrollTo(0, scrollY);
        };
    }, [open]);

    // ESC to close (never mid-payment).
    useEffect(() => {
        if (!open || page) return undefined;
        const onKey = (e) => {
            if (e.key !== 'Escape') return;
            if (step === 'paying') return;
            onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, step, onClose]);

    if (!open) return null;

    // ── Live classification of the destination field ────────────────────────
    const cleaned = (contact?.address ?? input).trim().replace(/^lightning:/i, '');
    const bolt11Detected = !!cleaned && isBolt11(cleaned);
    const bolt12Detected = !bolt11Detected && !!cleaned && isBolt12Offer(cleaned);
    const lnurlDetected = !bolt11Detected && !bolt12Detected && !!cleaned && isLnurl(cleaned);
    const addressDetected = !bolt11Detected && !bolt12Detected && !lnurlDetected
        && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleaned);
    const needsAmount = lnurlDetected || addressDetected;
    const decodedAmount = bolt11Detected ? decodeBolt11Amount(cleaned) : null;

    const liveError = bolt12Detected
        ? t('wallet.send.noBolt12', 'Bolt12 offers are not supported here — use the zap button instead')
        : (bolt11Detected && decodedAmount == null)
            ? t('wallet.send.noAmountInvoice', 'Invoices without an amount are not supported — ask for one with an amount or use a Lightning address')
            : '';

    const insufficient = resolved && balance != null && resolved.amountSats * 1000 > balance;

    const handlePaste = async () => {
        setInlineError('');
        try {
            if (!navigator.clipboard?.readText) throw new Error('unsupported');
            const text = (await navigator.clipboard.readText()).trim();
            if (!text) {
                setInlineError(t('wallet.send.clipboardEmpty', 'Clipboard is empty — copy an invoice or address first'));
                return;
            }
            setInput(text);
        } catch {
            setInlineError(t('wallet.send.pasteFailed', 'Could not read the clipboard — please paste manually'));
        }
    };

    const handleSubmit = async () => {
        setInlineError('');
        if (!cleaned) {
            setInlineError(t('wallet.send.emptyInput', 'Paste an invoice or enter a Lightning address'));
            return;
        }
        if (bolt12Detected) {
            setInlineError(t('wallet.send.noBolt12', 'Bolt12 offers are not supported here — use the zap button instead'));
            return;
        }
        if (bolt11Detected) {
            if (decodedAmount == null) {
                setInlineError(t('wallet.send.noAmountInvoice', 'Invoices without an amount are not supported — ask for one with an amount or use a Lightning address'));
                return;
            }
            setResolved({ bolt11: cleaned, amountSats: decodedAmount, destination: null });
            setStep('confirm');
            return;
        }
        if (!needsAmount) {
            setInlineError(t('wallet.send.invalidInput', "That doesn't look like an invoice or Lightning address"));
            return;
        }

        const amountSats = Number(amount);
        if (!Number.isInteger(amountSats) || amountSats <= 0) {
            setInlineError(t('wallet.send.invalidAmount', 'Enter a whole number of sats'));
            return;
        }

        const session = sessionRef.current;
        setStep('resolving');
        try {
            if (contact) {
                const { contacts } = await satlantisWalletApi.contacts(contactsOwner, contact.id);
                if (sessionRef.current !== session) return;
                if (contacts[0]?.address !== cleaned) {
                    throw new Error(t('wallet.contacts.changed', 'This receiving address is no longer available. Choose a contact again.'));
                }
            }
            const lnurlData = await resolveLud16(cleaned);
            if (sessionRef.current !== session) return; // modal closed/reopened mid-resolve
            if (lnurlData?.tag !== 'payRequest' || !lnurlData.callback?.startsWith('https://')) {
                throw new Error(t('wallet.send.resolveFailed', 'Could not resolve that Lightning address'));
            }
            const msats = amountSats * 1000;
            const min = Number(lnurlData.minSendable) || 0;
            const max = Number(lnurlData.maxSendable) || Infinity;
            if (msats < min || msats > max) {
                throw new Error(t('wallet.send.amountRange', {
                    defaultValue: 'Amount must be between {{min}} and {{max}} sats',
                    min: Math.ceil(min / 1000).toLocaleString(),
                    max: max === Infinity ? '∞' : Math.floor(max / 1000).toLocaleString(),
                }));
            }
            const invoiceData = await requestInvoice(lnurlData.callback, msats);
            if (sessionRef.current !== session) return; // modal closed/reopened mid-resolve
            if (!invoiceData?.pr) {
                throw new Error(t('wallet.send.invoiceFailed', 'Could not get an invoice for that address'));
            }
            // LUD-06: the wallet MUST verify the returned invoice matches the
            // amount the user asked for — never trust the LNURL server.
            const invSats = decodeBolt11Amount(invoiceData.pr);
            if (invSats == null || invSats !== amountSats) {
                throw new Error(t('wallet.send.amountMismatch', 'The invoice returned does not match the requested amount'));
            }
            setResolved({ bolt11: invoiceData.pr, amountSats, destination: cleaned, name: contact?.name });
            setStep('confirm');
        } catch (err) {
            if (sessionRef.current !== session) return; // stale session — drop it
            setInlineError(err?.message || t('wallet.send.resolveFailed', 'Could not resolve that Lightning address'));
            setStep('input');
        }
    };

    const handlePay = async () => {
        if (!resolved || insufficient) return;
        setPayError('');
        setStep('paying');
        try {
            await payInvoice(resolved.bolt11);
            setStep('success');
            if (onPaid) onPaid();
        } catch (err) {
            if (err?.code === 'TIMEOUT') {
                // The wallet went silent — the payment may STILL have settled.
                // Never present this as a definitive failure (a retry through
                // the address path would mint a fresh invoice = double spend).
                refreshBalance();
                setStep('unknown');
                return;
            }
            setPayError(err?.message === 'wallet_token_expired'
                ? t('wallet.sessionExpired', 'Wallet session expired — reconnect your Coinos wallet in Settings')
                : (err?.message || t('wallet.send.payFailed', 'Payment failed')));
            setStep('error');
        }
    };

    const busy = step === 'resolving' || step === 'paying';
    const showInput = step === 'input' || step === 'resolving';
    const showConfirm = step === 'confirm' || step === 'paying';

    if (page) {
        const lang = i18n.language?.startsWith('es') ? 'es-SV' : 'en-US';
        const count = (n) => Number(n || 0).toLocaleString(lang);
        const choose = (person) => {
            setContact(person);
            setAmount('');
            setInlineError('');
            setSelectingContact(false);
        };
        const scan = () => {
            const next = new URLSearchParams(params);
            next.set('pay', 'scan');
            navigate({ search: '?' + next }, { replace: true });
        };
        // The design study's walletContacts.
        if (showInput && selectingContact) return <>
            <PageTitle browse title={t('wa.send.contactsTitle')} />
            <WalletContactPicker page owner={contactsOwner} onSelect={choose} onBack={() => setSelectingContact(false)} />
        </>;
        // send
        if (showInput) return <form data-testid="wallet-send-page" onSubmit={(e) => { e.preventDefault(); handleSubmit(); }}>
            <PageTitle title={t('wa.send.title')} />
            {contact ? <div className="lk-list wa-recipient">
                <Row lead={<span className="lk-avatar lk-tone-sky">{contact.name.slice(0, 1).toUpperCase()}</span>} title={contact.name} meta={contact.address}
                    end={<button type="button" className="lk-mini-action" disabled={busy} onClick={() => { setContact(null); setAmount(''); setInlineError(''); setInput(''); }}>
                        {t('wallet.contacts.remove', 'Remove')}</button>} />
            </div> : <Field label={t('wa.send.recipient')} name="recipient" data-testid="wallet-send-input" value={input}
                placeholder={t('wa.send.recipientHint')} autoCapitalize="none" autoComplete="off" autoCorrect="off" spellCheck={false}
                disabled={step === 'resolving'} onChange={(e) => { setInput(e.target.value); setInlineError(''); }} />}
            {!contact && <div className="lk-actions wa-send-tools">
                {contactsOwner && !initialInput && <Btn className="lk-mini-action" variant="secondary" icon={Users} disabled={busy}
                    onClick={() => setSelectingContact(true)}>{t('wa.send.chooseContact')}</Btn>}
                <Btn className="lk-mini-action" variant="secondary" icon={ClipboardPaste} disabled={step === 'resolving'} onClick={handlePaste}>
                    {t('wa.send.paste')}</Btn>
            </div>}
            <Field label={t('wa.send.amount')} type="number" inputMode="numeric" min="1" step="1" data-testid="wallet-send-amount"
                value={bolt11Detected && decodedAmount != null ? String(decodedAmount) : amount}
                disabled={step === 'resolving' || bolt11Detected} placeholder="1000"
                onChange={(e) => { setAmount(e.target.value); setInlineError(''); }} />
            {balance != null && <p className="lk-meta">{t('wa.send.available', { amount: count(Math.floor(balance / 1000)) })}</p>}
            {(inlineError || liveError) && <p className="wa-alert" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{inlineError || liveError}</p>}
            <Btn block type="submit" data-testid="wallet-send-submit" disabled={step === 'resolving' || !!liveError}
                icon={step === 'resolving' ? Loader2 : undefined}>
                {step === 'resolving' ? t('wallet.send.resolving', 'Fetching invoice...') : t('wa.send.review')}</Btn>
            <Btn block variant="secondary" icon={ScanLine} disabled={busy} onClick={scan}>{t('wa.send.scan')}</Btn>
        </form>;
        // paymentReview
        if (showConfirm && resolved) return <div data-testid="wallet-send-confirm">
            <PageTitle title={t('wa.send.reviewTitle')} />
            <div className="wa-balance">
                <small>{t('wa.send.sendingTo', { name: resolved.name || resolved.destination || t('wallet.send.invoiceDest', 'Lightning invoice') })}</small>
                <p><strong>{count(resolved.amountSats)}</strong> sats</p>
            </div>
            {resolved.name && resolved.destination && <span className="lk-meta">{resolved.destination}</span>}
            <span className="lk-meta"><WalletIcon strokeWidth={STROKE} aria-hidden="true" />{walletType === 'satlantis' ? t('wa.wallet.satlantis') : t('wa.wallet.nwc')}</span>
            {insufficient && <p className="wa-alert" role="alert"><AlertTriangle strokeWidth={STROKE} aria-hidden="true" />{t('wallet.send.insufficient', 'Not enough balance for this payment')}</p>}
            <Btn block data-testid="wallet-send-pay" disabled={step === 'paying' || insufficient} icon={step === 'paying' ? Loader2 : Check} onClick={handlePay}>
                {step === 'paying' ? t('wallet.send.paying', 'Paying...') : t('wa.send.confirm')}</Btn>
            <Btn block variant="secondary" icon={Pencil} disabled={step === 'paying'} onClick={() => setStep('input')}>{t('wa.send.edit')}</Btn>
        </div>;
        // The outcome: a state page.
        const outcome = step === 'success' ? { title: t('wa.send.sentTitle'), icon: CheckCircle, tone: 'leaf', tag: true,
                body: '−' + count(resolved?.amountSats) + ' sats' + (resolved?.destination ? ' → ' + resolved.destination : '') }
            : step === 'unknown' ? { title: t('wallet.send.unknownTitle', 'Payment status unknown'), icon: AlertTriangle, tone: 'gold',
                body: t('wallet.send.unknownBody', 'Your wallet did not respond in time, but the payment may still have gone through. Check your balance and transactions before trying again — paying again could send the sats twice.') }
            : { title: t('wa.send.failedTitle'), icon: XCircle, tone: 'rose', body: payError };
        return <div data-testid={'wallet-send-' + step}>
            <PageTitle title={outcome.title} />
            <div className="lk-over"><TileIcon icon={outcome.icon} tone={outcome.tone} /></div>
            <div className="lk-box"><p>{outcome.body}</p>{outcome.tag && <Tag tone="good">{t('wa.send.sentTag')}</Tag>}</div>
            {step === 'error'
                ? <Btn block variant="secondary" onClick={() => setStep('confirm')}>{t('common.back', 'Back')}</Btn>
                : <Btn block icon={ArrowRight} onClick={onClose}>{t(step === 'success' ? 'wa.send.done' : 'lk.close')}</Btn>}
            {step === 'unknown' && <Btn block variant="secondary" onClick={() => setStep('confirm')}>{t('wallet.send.retryAnyway', 'I checked — it did not go through')}</Btn>}
        </div>;
    }

    return createPortal(
        <div
            className="sm-overlay"
            onClick={(e) => {
                if (e.target === e.currentTarget && !busy) onClose();
            }}
        >
            <div className="sm-card" role="dialog" aria-modal="true" data-testid="wallet-send-modal">
                <div className="sm-header">
                    <h3 className="sm-title">{t('wallet.send.title', 'Send sats')}</h3>
                    <button
                        className="sm-close"
                        data-swipe-back="" aria-label={t('common.close', 'Close')}
                        disabled={busy}
                        onClick={onClose}
                    >
                        <X size={20} />
                    </button>
                </div>

                <div className="sm-body">
                    {/* input / resolving */}
                    {showInput && selectingContact && <WalletContactPicker owner={contactsOwner} onBack={() => setSelectingContact(false)} onSelect={person => {
                        setContact(person);
                        setAmount('');
                        setInlineError('');
                        setSelectingContact(false);
                    }} />}
                    {showInput && !selectingContact && (
                        <>
                            {contact ? <div className="wallet-contact-selected">
                                <span className="wallet-contact-identity"><strong>{contact.name}</strong><small>{contact.address}</small></span>
                                <button type="button" className="sm-paste-btn" disabled={busy} onClick={() => {
                                    setContact(null);
                                    setAmount('');
                                    setInlineError('');
                                    setInput('');
                                }}>{t('wallet.contacts.remove', 'Remove')}</button>
                            </div> : <>
                                {contactsOwner && !initialInput && <button type="button" className="sm-btn-ghost" disabled={busy}
                                    onClick={() => setSelectingContact(true)}><Users size={16} /> {t('wallet.contacts.choose', 'Choose a BIES contact')}</button>}
                                <label className="sm-field">
                                    <span className="sm-label">
                                        {t('wallet.send.inputLabel', 'Invoice or Lightning address')}
                                    </span>
                                    <textarea
                                        className="sm-input sm-textarea"
                                        data-testid="wallet-send-input"
                                        placeholder={t('wallet.send.inputPlaceholder', 'lnbc... or name@domain.com')}
                                        value={input}
                                        rows={3}
                                        disabled={step === 'resolving'}
                                        onChange={(e) => { setInput(e.target.value); setInlineError(''); }}
                                    />
                                </label>

                                <button
                                    className="sm-paste-btn"
                                    disabled={step === 'resolving'}
                                    onClick={handlePaste}
                                >
                                    <ClipboardPaste size={15} />
                                    {t('wallet.send.paste', 'Paste from clipboard')}
                                </button>

                            </>}

                            {bolt11Detected && decodedAmount != null && (
                                <p className="sm-preview">
                                    <Zap size={14} />
                                    {t('wallet.send.invoicePreview', {
                                        defaultValue: 'Invoice for {{amount}} sats',
                                        amount: decodedAmount.toLocaleString(),
                                    })}
                                </p>
                            )}

                            {needsAmount && (
                                <label className="sm-field">
                                    <span className="sm-label">{t('wallet.send.amountLabel', 'Amount (sats)')}</span>
                                    <input
                                        type="number"
                                        inputMode="numeric"
                                        min="1"
                                        step="1"
                                        className="sm-input"
                                        data-testid="wallet-send-amount"
                                        placeholder="1000"
                                        value={amount}
                                        disabled={step === 'resolving'}
                                        onChange={(e) => { setAmount(e.target.value); setInlineError(''); }}
                                        onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
                                    />
                                </label>
                            )}

                            {(inlineError || liveError) && (
                                <p className="sm-error"><AlertCircle size={14} /> {inlineError || liveError}</p>
                            )}

                            <button
                                className="sm-submit"
                                data-testid="wallet-send-submit"
                                disabled={step === 'resolving' || !!liveError}
                                onClick={handleSubmit}
                            >
                                {step === 'resolving'
                                    ? <><Loader2 size={16} className="sm-spin" /> {t('wallet.send.resolving', 'Fetching invoice...')}</>
                                    : t('wallet.send.continue', 'Continue')}
                            </button>
                        </>
                    )}

                    {/* confirm / paying */}
                    {showConfirm && resolved && (
                        <div className="sm-confirm" data-testid="wallet-send-confirm">
                            <div className="sm-confirm-row">
                                <span className="sm-confirm-label">{t('wallet.send.to', 'To')}</span>
                                <span className="sm-confirm-value sm-confirm-dest">
                                    {resolved.name && <><strong>{resolved.name}</strong><br /></>}
                                    {resolved.destination || t('wallet.send.invoiceDest', 'Lightning invoice')}
                                </span>
                            </div>
                            <div className="sm-confirm-row">
                                <span className="sm-confirm-label">{t('wallet.send.amountLabel', 'Amount (sats)')}</span>
                                <span className="sm-confirm-value sm-confirm-amount">
                                    {resolved.amountSats.toLocaleString()} {t('wallet.sats', 'sats')}
                                </span>
                            </div>

                            {insufficient && (
                                <p className="sm-warning">
                                    <AlertTriangle size={14} />
                                    {t('wallet.send.insufficient', 'Not enough balance for this payment')}
                                </p>
                            )}

                            <div className="sm-confirm-actions">
                                <button
                                    className="sm-btn-ghost"
                                    disabled={step === 'paying'}
                                    onClick={() => setStep('input')}
                                >
                                    {t('common.back', 'Back')}
                                </button>
                                <button
                                    className="sm-submit sm-submit-inline"
                                    data-testid="wallet-send-pay"
                                    disabled={step === 'paying' || insufficient}
                                    onClick={handlePay}
                                >
                                    {step === 'paying'
                                        ? <><Loader2 size={16} className="sm-spin" /> {t('wallet.send.paying', 'Paying...')}</>
                                        : <><Zap size={16} /> {t('wallet.send.pay', 'Pay')}</>}
                                </button>
                            </div>
                        </div>
                    )}

                    {/* success */}
                    {step === 'success' && resolved && (
                        <div className="sm-result" data-testid="wallet-send-success">
                            <CheckCircle size={48} className="sm-result-icon-ok" />
                            <h4 className="sm-result-title">{t('wallet.send.successTitle', 'Payment sent!')}</h4>
                            <p className="sm-result-sub">
                                -{resolved.amountSats.toLocaleString()} {t('wallet.sats', 'sats')}
                                {resolved.destination && (
                                    <span className="sm-result-dest"> → {resolved.destination}</span>
                                )}
                            </p>
                            <button className="sm-submit" onClick={onClose}>
                                {t('common.done', 'Done')}
                            </button>
                        </div>
                    )}

                    {/* error */}
                    {step === 'error' && (
                        <div className="sm-result" data-testid="wallet-send-error">
                            <AlertCircle size={40} className="sm-result-icon-err" />
                            <h4 className="sm-result-title">{t('wallet.send.errorTitle', 'Payment failed')}</h4>
                            <p className="sm-result-sub">{payError}</p>
                            <button className="sm-btn-ghost" onClick={() => setStep('confirm')}>
                                {t('common.back', 'Back')}
                            </button>
                        </div>
                    )}

                    {/* unknown — wallet timed out, payment may still have settled */}
                    {step === 'unknown' && (
                        <div className="sm-result" data-testid="wallet-send-unknown">
                            <AlertTriangle size={40} className="sm-result-icon-warn" />
                            <h4 className="sm-result-title">{t('wallet.send.unknownTitle', 'Payment status unknown')}</h4>
                            <p className="sm-result-sub">
                                {t('wallet.send.unknownBody', 'Your wallet did not respond in time, but the payment may still have gone through. Check your balance and transactions before trying again — paying again could send the sats twice.')}
                            </p>
                            <button className="sm-submit" onClick={onClose}>
                                {t('common.close', 'Close')}
                            </button>
                            <button className="sm-btn-ghost" onClick={() => setStep('confirm')}>
                                {t('wallet.send.retryAnyway', 'I checked — it did not go through')}
                            </button>
                        </div>
                    )}
                </div>
            </div>

            <style jsx>{`
                .sm-overlay {
                    position: fixed;
                    inset: 0;
                    z-index: 10001;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    background: rgba(0, 0, 0, 0.6);
                    backdrop-filter: blur(4px);
                }

                .sm-card {
                    background: var(--color-surface);
                    border-radius: var(--radius-lg);
                    width: 92vw;
                    max-width: 400px;
                    max-height: 90vh;
                    max-height: calc(100dvh - 2rem);
                    display: flex;
                    flex-direction: column;
                    box-shadow: var(--shadow-lg);
                    overflow: hidden;
                }

                .sm-header {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    padding: 1rem 1.25rem;
                    border-bottom: 1px solid var(--color-gray-200);
                    flex-shrink: 0;
                }

                .sm-title {
                    margin: 0;
                    font-size: 1.13rem;
                    font-weight: 700;
                    color: var(--color-gray-900);
                }

                .sm-close {
                    display: flex;
                    padding: 4px;
                    border: none;
                    background: none;
                    color: var(--color-gray-500);
                    cursor: pointer;
                }

                .sm-close:hover:not(:disabled) { color: var(--color-gray-900); }
                .sm-close:disabled { opacity: 0.5; cursor: default; }

                .sm-body {
                    padding: 1.25rem;
                    overflow-y: auto;
                    display: flex;
                    flex-direction: column;
                    gap: 0.9rem;
                }

                .sm-field {
                    display: flex;
                    flex-direction: column;
                    gap: 0.4rem;
                }

                .sm-label {
                    font-size: 0.89rem;
                    font-weight: 600;
                    color: var(--color-gray-500);
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                }

                .sm-input {
                    width: 100%;
                    padding: 0.6rem 0.75rem;
                    border: 1.5px solid var(--color-gray-300);
                    border-radius: var(--radius-md);
                    font-size: 0.97rem;
                    font-family: monospace;
                    background: var(--color-surface);
                    color: var(--color-gray-900);
                    outline: none;
                    box-sizing: border-box;
                    transition: border-color 0.15s;
                }

                .sm-input::placeholder { color: var(--color-gray-400); }
                .sm-input:focus { border-color: var(--color-primary); }

                .sm-textarea {
                    resize: vertical;
                    word-break: break-all;
                }

                .sm-paste-btn {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 0.35rem;
                    padding: 0.5rem 0.75rem;
                    border: 1.5px dashed var(--color-gray-300);
                    border-radius: var(--radius-md);
                    background: none;
                    font-size: 0.91rem;
                    font-weight: 600;
                    font-family: inherit;
                    color: var(--color-primary);
                    cursor: pointer;
                }

                .sm-paste-btn:hover:not(:disabled) { border-color: var(--color-primary); }

                .sm-preview {
                    display: flex;
                    align-items: center;
                    gap: 0.35rem;
                    margin: 0;
                    font-size: 0.94rem;
                    font-weight: 600;
                    color: var(--color-gray-900);
                }

                .sm-preview :global(svg) { color: #f59e0b; }

                .sm-error {
                    display: flex;
                    align-items: flex-start;
                    gap: 0.35rem;
                    margin: 0;
                    font-size: 0.91rem;
                    line-height: 1.4;
                    color: var(--color-error, #EF4444);
                }

                .sm-error :global(svg) { flex-shrink: 0; margin-top: 2px; }

                .sm-warning {
                    display: flex;
                    align-items: center;
                    gap: 0.35rem;
                    margin: 0;
                    font-size: 0.91rem;
                    color: var(--color-warning, #f59e0b);
                }

                .sm-submit {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 0.4rem;
                    width: 100%;
                    padding: 0.75rem;
                    border: none;
                    border-radius: var(--radius-md);
                    background: var(--color-secondary);
                    color: white;
                    font-size: 0.98rem;
                    font-weight: 600;
                    cursor: pointer;
                    transition: background 0.15s;
                }

                .sm-submit:hover:not(:disabled) {
                    background: var(--color-secondary-dark, #CC4A00);
                }

                .sm-submit:disabled { opacity: 0.6; cursor: not-allowed; }

                .sm-submit-inline { flex: 1; width: auto; }

                .sm-btn-ghost {
                    padding: 0.7rem 1rem;
                    border: 1.5px solid var(--color-gray-300);
                    border-radius: var(--radius-md);
                    background: var(--color-surface);
                    font-size: 0.97rem;
                    font-weight: 600;
                    font-family: inherit;
                    color: var(--color-gray-600, var(--color-gray-500));
                    cursor: pointer;
                }

                .sm-btn-ghost:hover:not(:disabled) {
                    border-color: var(--color-primary);
                    color: var(--color-primary);
                }

                .sm-btn-ghost:disabled { opacity: 0.5; cursor: default; }

                :global(.sm-spin) { animation: sm-spin 1s linear infinite; }

                @keyframes sm-spin {
                    to { transform: rotate(360deg); }
                }

                /* ── Confirm ────────────────────────────────────────────── */
                .sm-confirm {
                    display: flex;
                    flex-direction: column;
                    gap: 0.75rem;
                }

                .sm-confirm-row {
                    display: flex;
                    flex-direction: column;
                    gap: 0.15rem;
                }

                .sm-confirm-label {
                    font-size: 0.81rem;
                    font-weight: 600;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    color: var(--color-gray-400);
                }

                .sm-confirm-value { color: var(--color-gray-900); }

                .sm-confirm-dest {
                    font-family: monospace;
                    font-size: 0.97rem;
                    word-break: break-all;
                }

                .sm-confirm-amount {
                    font-size: 1.4rem;
                    font-weight: 800;
                }

                .sm-confirm-actions {
                    display: flex;
                    gap: 0.5rem;
                    margin-top: 0.25rem;
                }

                /* ── Result (success / error) ───────────────────────────── */
                .sm-result {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 0.6rem;
                    text-align: center;
                    padding: 0.5rem 0;
                }

                .sm-result :global(.sm-result-icon-ok) { color: var(--color-success, #22c55e); }
                .sm-result :global(.sm-result-icon-err) { color: var(--color-error, #EF4444); }
                .sm-result :global(.sm-result-icon-warn) { color: var(--color-warning, #f59e0b); }

                .sm-result-title {
                    margin: 0;
                    font-size: 1.08rem;
                    color: var(--color-gray-900);
                }

                .sm-result-sub {
                    margin: 0;
                    font-size: 0.99rem;
                    color: var(--color-gray-500);
                    word-break: break-all;
                }

                .sm-result-dest { font-family: monospace; font-size: 0.91rem; }

                @media (max-width: 768px) {
                    .sm-overlay {
                        align-items: flex-end;
                    }

                    .sm-card {
                        width: 100%;
                        max-width: none;
                        max-height: 92vh;
                        max-height: calc(100dvh - env(safe-area-inset-top, 0px) - 0.5rem);
                        border-radius: var(--radius-lg) var(--radius-lg) 0 0;
                    }

                    .sm-body {
                        padding-bottom: calc(1.25rem + env(safe-area-inset-bottom));
                    }
                }
            `}</style>
        </div>,
        document.body,
    );
};

export default SendModal;
