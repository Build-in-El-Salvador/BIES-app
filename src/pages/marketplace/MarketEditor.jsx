import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Globe } from 'lucide-react';
import { uploadApi, marketplaceApi } from '../../services/api';
import { nostrService } from '../../services/nostrService';
import { nostrSigner } from '../../services/nostrSigner';
import { MARKETPLACE_CATEGORIES } from '../../utils/nip99';
import { getAssetUrl } from '../../utils/assets';
import { marketCategoryLabel, priceHidden } from '../../components/marketplace/MarketListingCard';
import { ticketsOnly } from '../../utils/storeBuild';
import { findObjectionable } from '../../utils/contentFilter';
import { objectionableMessage } from '../../components/moderation/objectionable';
import { Btn, Empty, Field, STROKE } from '../../design/kit';
import { FieldError, ListingActionsFields, PhotosField } from '../directory/editorParts';
import { CheckList, DetailsGroup, MoreDetailsPage, MoreDetailsRow, useMoreDetails } from '../directory/moreDetails';
import '../../design/areas/directory.css';

const MAX_IMAGES = 5;
const ACTION_FIELDS = ['phone', 'whatsapp', 'email', 'location', 'website', 'social'];
const CONTACT_KEYS = ['phone', 'whatsapp', 'email', 'website', 'social'];

const toAbsoluteUrl = (url) => {
    if (!url) return '';
    const resolved = getAssetUrl(url);
    if (/^https?:\/\//i.test(resolved)) return resolved;
    try { return new URL(resolved, window.location.origin).toString(); } catch { return resolved; }
};

/**
 * Sell an item, or edit a market listing: the design study's listing form
 * (Mike's choice, 1 Dec 2026): the title, one category, the price (with
 * its currency, which NIP-99 listings carry), the description, the Listing
 * actions and up to five photos, then Save. More details
 * (directory/moreDetails.jsx) lists it under other categories as well, as
 * the old form could. It's published to Nostr, so Shopstr and other Nostr
 * marketplaces show it too, as the note says.
 *
 * The price is in US dollars, bitcoin or sats; in the store apps in US dollars
 * only, and a listing priced in bitcoin there keeps its price unless the
 * seller sets one in dollars.
 */
export default function MarketEditor({ editMode = false }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { naddr } = useParams();
    // The store apps price in US dollars only (utils/storeBuild.js).
    const store = ticketsOnly();
    const CURRENCIES = store ? ['USD'] : ['USD', 'BTC', 'SATS'];
    const [form, setForm] = useState({ title: '', category: 'other', amount: '', currency: CURRENCIES[0], description: '', phone: '', whatsapp: '', email: '', location: '', website: '', social: '' });
    const [images, setImages] = useState([]);
    // keptPrice: a price the form can't show (one in bitcoin, in the store apps).
    const [kept, setKept] = useState({ dTag: '', publishedAt: null, status: 'active', categories: [], keptPrice: null });
    const [loading, setLoading] = useState(editMode);
    const [loadError, setLoadError] = useState('');
    const [open, setOpen] = useState(() => new Set());
    const [errors, setErrors] = useState({});
    const [submitError, setSubmitError] = useState('');
    const [busy, setBusy] = useState('');
    const [alsoIn, setAlsoIn] = useState([]); // More details: its other categories
    const more = useMoreDetails();

    useEffect(() => {
        if (!editMode) return undefined;
        let cancelled = false;
        (async () => {
            try {
                const listing = await nostrService.fetchMarketplaceListing(naddr);
                if (cancelled) return;
                if (!listing) throw new Error(t('marketplace.loadError'));
                const contact = listing.contact || {};
                const categories = Array.isArray(listing.categories) ? listing.categories : [];
                const keptPrice = priceHidden(listing.price) ? listing.price : null;
                const currency = String(listing.price?.currency || '').toUpperCase();
                setForm({
                    title: listing.title || '',
                    category: categories.find((c) => MARKETPLACE_CATEGORIES.includes(c)) || 'other',
                    amount: !keptPrice && listing.price?.amount != null ? String(listing.price.amount) : '',
                    currency: CURRENCIES.includes(currency) ? currency : CURRENCIES[0],
                    description: listing.content || '',
                    location: listing.location || '',
                    ...Object.fromEntries(CONTACT_KEYS.map((k) => [k, contact[k] || ''])),
                });
                setImages(Array.isArray(listing.images) ? listing.images.filter(Boolean).slice(0, MAX_IMAGES) : []);
                setKept({ dTag: listing.dTag || '', publishedAt: listing.publishedAt || null, status: listing.status === 'sold' ? 'sold' : 'active', categories, keptPrice });
                const first = categories.find((c) => MARKETPLACE_CATEGORIES.includes(c)) || 'other';
                setAlsoIn([...new Set(categories.filter((c) => c !== first && MARKETPLACE_CATEGORIES.includes(c)))]);
            } catch (err) {
                if (!cancelled) setLoadError(err.message || t('marketplace.loadError'));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [editMode, naddr]);

    const set = (key, value) => {
        setForm((f) => ({ ...f, [key]: value }));
        if (errors[key]) setErrors((e) => ({ ...e, [key]: '' }));
    };
    const toggleGroup = (key, isOpen) => setOpen((s) => {
        const next = new Set(s);
        if (isOpen) next.add(key); else next.delete(key);
        return next;
    });
    const addPhotos = async (files) => {
        setBusy('photos');
        setSubmitError('');
        try {
            for (const file of files) {
                const result = await uploadApi.media(file);
                const url = toAbsoluteUrl(result?.url || result?.data?.url);
                if (url) setImages((list) => (list.length < MAX_IMAGES ? [...list, url] : list));
            }
        } catch (err) {
            setSubmitError(err.message || t('lkd.form.uploadFailed'));
        } finally {
            setBusy('');
        }
    };
    const focus = (fieldId) => requestAnimationFrame(() => {
        const el = document.getElementById(fieldId);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus({ preventScroll: true });
    });

    const submit = async (e) => {
        e.preventDefault();
        setSubmitError('');
        const amount = Number(form.amount);
        // Left empty, a price the form can't show stays as it was.
        const keepPrice = !!kept.keptPrice && !form.amount.trim();
        const problems = {};
        if (!form.title.trim()) problems.title = t('marketplace.titleRequired');
        // A bitcoin price is a satoshi at least.
        else if (!keepPrice && (!form.amount || !Number.isFinite(amount) || amount <= 0 || (form.currency === 'BTC' && amount < 1e-8))) problems.amount = t('marketplace.priceRequired');
        setErrors(problems);
        const first = Object.keys(problems)[0];
        if (first) { focus('lkd-' + first); return; }
        const description = form.description.trim();
        // The community rules' word filter, as for every post (it's signed
        // here, or by the server for an email account, then sent to relays).
        if (['title', 'description', 'location'].some((key) => findObjectionable(form[key]))) {
            setSubmitError(t('moderation.objectionable'));
            return;
        }
        // The category picked first, then the others from More details; an
        // older listing's other topics (not categories here) stay.
        const categories = [...new Set([form.category, ...alsoIn.filter((c) => c !== form.category),
            ...kept.categories.filter((c) => !MARKETPLACE_CATEGORIES.includes(c))])];
        const payload = {
            title: form.title.trim(),
            summary: description.slice(0, 160),
            description,
            price: keepPrice ? kept.keptPrice : { amount, currency: form.currency },
            images,
            location: form.location.trim(),
            contact: Object.fromEntries(CONTACT_KEYS.map((k) => [k, form[k].trim()]).filter(([, v]) => v)),
            categories,
            status: kept.status,
            ...(editMode && kept.dTag ? { dTag: kept.dTag } : {}),
            ...(editMode && kept.publishedAt ? { publishedAt: kept.publishedAt } : {}),
        };
        setBusy('saving');
        try {
            const result = nostrSigner.signsOnDevice ? await nostrService.publishMarketplaceListing(payload) : await marketplaceApi.publish(payload);
            const published = result?.data || result;
            if (editMode && window.history.state?.idx > 0) navigate(-1);
            else navigate(`/market/${published?.naddr || naddr}`, { replace: true });
        } catch (err) {
            setSubmitError(objectionableMessage(t, err) || err.message || t('lkd.form.saveFailed'));
        } finally {
            setBusy('');
        }
    };

    if (loading) return <div className="lk-page lkd-form"><p className="lk-status" role="status">{t('common.loading', 'Loading...')}</p></div>;
    if (loadError) return <div className="lk-page lkd-form">
        <Empty icon={AlertCircle} title={t('marketplace.loadError')}>{loadError}</Empty>
        <Btn block to="/market">{t('marketplace.title')}</Btn>
    </div>;

    if (more.open) return <MoreDetailsPage more={more}>
        <DetailsGroup title={t('lkf.market.categories')} hint={t('lkf.market.categoriesHint', { category: marketCategoryLabel(t, form.category) })}>
            <CheckList columns options={MARKETPLACE_CATEGORIES.filter((c) => c !== form.category).map((c) => [c, marketCategoryLabel(t, c)])}
                value={alsoIn.filter((c) => c !== form.category)} onChange={setAlsoIn} />
        </DetailsGroup>
    </MoreDetailsPage>;

    const fieldProps = (key) => ({
        id: 'lkd-' + key, value: form[key], onChange: (e) => set(key, e.target.value),
        'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? 'lkd-' + key + '-error' : undefined,
    });
    return <div className="lk-page lkd-form">
        <h1 className="lk-title">{t(editMode ? 'lkd.market.editTitle' : 'lkd.market.add')}</h1>
        <form className="lkd-editor" onSubmit={submit} noValidate>
            <Field label={t('lkd.market.title')} maxLength={120} autoComplete="off" required {...fieldProps('title')} />
            <FieldError id="lkd-title-error">{errors.title}</FieldError>
            <Field label={t('lkd.list.category')}>
                <select {...fieldProps('category')}>
                    {MARKETPLACE_CATEGORIES.map((c) => <option key={c} value={c}>{marketCategoryLabel(t, c)}</option>)}
                </select>
            </Field>
            {!store
                ? <div className="lkd-price-row">
                    <Field label={t('lkd.market.price')} type="number" inputMode="decimal" min="0" step="any" required {...fieldProps('amount')} />
                    <Field label={t('lkd.market.currency')}>
                        <select {...fieldProps('currency')}>{CURRENCIES.map((c) => <option key={c} value={c}>{c === 'SATS' ? 'sats' : c}</option>)}</select>
                    </Field>
                </div>
                : <Field label={t('lkd.market.priceUsd')} hint={kept.keptPrice ? t('lkd.market.keepPrice') : undefined}
                    type="number" inputMode="decimal" min="0" step="any" required={!kept.keptPrice} {...fieldProps('amount')} />}
            <FieldError id="lkd-amount-error">{errors.amount}</FieldError>
            <Field as="textarea" label={t('lkd.form.description')} maxLength={5000} {...fieldProps('description')} />

            <ListingActionsFields fields={ACTION_FIELDS} values={form} onChange={set} open={open} onToggle={toggleGroup} errors={errors} />
            <MoreDetailsRow more={more} count={alsoIn.filter((c) => c !== form.category).length} />
            <PhotosField photos={images} max={MAX_IMAGES} busy={busy === 'photos'} onAdd={addPhotos} onChange={setImages} />

            {submitError && <p className="lkd-form-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{submitError}</p>}
            <p className="lkd-quiet lkd-note"><Globe strokeWidth={STROKE} aria-hidden="true" />{t(store ? 'lkd.market.noteApp' : 'lkd.market.note')}</p>
            <Btn type="submit" block disabled={!!busy}>{busy === 'saving' ? t('lkd.form.saving') : t(editMode ? 'lkd.form.saveChanges' : 'lkd.form.save')}</Btn>
        </form>
    </div>;
}
