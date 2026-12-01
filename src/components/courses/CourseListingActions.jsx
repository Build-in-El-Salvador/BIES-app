import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Bookmark, Edit3, Flag, Globe, MapPin, MessageCircle, MoreHorizontal, Share } from 'lucide-react';
import { discoveryApi } from '../../services/api';
import { publicUrl } from '../../utils/publicUrl';
import ModerationSheet from '../moderation/ModerationSheet';
import { useModerationDialogs } from '../moderation/useModerationDialogs';

export default function CourseListingActions({ course, viewer }) {
    const { t } = useTranslation();
    const { openReport, dialogs } = useModerationDialogs();
    const [menu, setMenu] = useState('');
    const [saved, setSaved] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const info = course.listingDetails || {};
    const path = '/courses/' + encodeURIComponent(course.id);
    const isOwner = viewer?.id === course.authorId;

    useEffect(() => {
        let active = true;
        setSaved(null);
        if (viewer?.id && course.status === 'active') {
            discoveryApi
                .state([{ kind: 'course', id: course.id }])
                .then((result) => {
                    if (active) setSaved(result.items['course:' + course.id]?.saved ?? null);
                })
                .catch(() => {});
        }
        return () => {
            active = false;
        };
    }, [course.id, course.status, viewer?.id]);

    async function save() {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await discoveryApi.mark('course', course.id, 'saved', !saved);
            setSaved(!saved);
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }
    async function share() {
        const url = publicUrl(path);
        try {
            if (navigator.share) await navigator.share({ title: course.title, url });
            else await navigator.clipboard.writeText(url);
        } catch (err) {
            if (err.name !== 'AbortError') setError(err.message);
        }
    }
    return (
        <>
            <div className="luma-listing-actions">
                {(info.phone || info.whatsapp || info.email) && (
                    <button onClick={() => setMenu('contact')}>
                        <MessageCircle />
                        <small>{t('luma.contact')}</small>
                    </button>
                )}
                {info.location && (
                    <a
                        href={
                            'https://www.google.com/maps/search/?api=1&query=' +
                            encodeURIComponent(info.location)
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        <MapPin />
                        <small>{t('directory.actions.directions')}</small>
                    </a>
                )}
                {['website', 'social']
                    .filter((key) => /^https?:\/\//i.test(info[key]))
                    .map((key) => (
                        <a key={key} href={info[key]} target="_blank" rel="noopener noreferrer">
                            <Globe />
                            <small>{t('luma.' + key)}</small>
                        </a>
                    ))}
                {saved !== null && (
                    <button onClick={save} disabled={busy} aria-pressed={saved}>
                        <Bookmark fill={saved ? 'currentColor' : 'none'} />
                        <small>{t('luma.save')}</small>
                    </button>
                )}
                <button onClick={share}>
                    <Share />
                    <small>{t('directory.actions.share')}</small>
                </button>
                {viewer && (
                    <button aria-label={t('moderation.menu.more')} onClick={() => setMenu('actions')}>
                        <MoreHorizontal />
                    </button>
                )}
            </div>
            {error && <p role="alert">{error}</p>}
            {menu === 'contact' && (
                <ModerationSheet
                    className="luma-top-sheet"
                    title={t('luma.contact')}
                    onClose={() => setMenu('')}
                >
                    {info.phone && (
                        <a className="community-menu-item" href={'tel:' + info.phone.replace(/[^+0-9]/g, '')}>
                            {t('luma.phone')}
                        </a>
                    )}
                    {info.whatsapp && (
                        <a
                            className="community-menu-item"
                            href={'https://wa.me/' + info.whatsapp.replace(/\D/g, '')}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            WhatsApp
                        </a>
                    )}
                    {info.email && (
                        <a className="community-menu-item" href={'mailto:' + encodeURIComponent(info.email)}>
                            {t('luma.email')}
                        </a>
                    )}
                </ModerationSheet>
            )}
            {menu === 'actions' && (
                <ModerationSheet
                    className="luma-top-sheet"
                    title={t('moderation.menu.more')}
                    onClose={() => setMenu('')}
                >
                    {isOwner ? (
                        <Link className="community-menu-item" to={'/dashboard/builder/course/' + course.id}>
                            <Edit3 size={17} />
                            {t('courses.builder.title')}
                        </Link>
                    ) : (
                        <button
                            className="community-menu-item"
                            onClick={() => {
                                setMenu('');
                                openReport({ type: 'course', id: course.id }, { name: course.title });
                            }}
                        >
                            <Flag size={17} />
                            {t('moderation.menu.reportListing')}
                        </button>
                    )}
                    <button
                        className="community-menu-item"
                        onClick={() => {
                            setMenu('');
                            share();
                        }}
                    >
                        <Share size={17} />
                        {t('directory.actions.share')}
                    </button>
                </ModerationSheet>
            )}
            {dialogs}
        </>
    );
}
