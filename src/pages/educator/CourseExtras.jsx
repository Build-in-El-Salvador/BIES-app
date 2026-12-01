import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Info } from 'lucide-react';
import { coursesApi, uploadApi } from '../../services/api';
import { Btn, Empty, PageTitle, STROKE } from '../../design/kit';
import { PhotosField } from '../directory/editorParts';
import { CourseTeamField, MAX_PHOTOS, photosOf, photosPayload, teamPayload } from './courseFormParts';
import '../../design/areas/directory.css';
import '../../design/areas/courses.css';

/**
 * A course's Team & photos, as the design study has them: the course's
 * name under the title, the team (members who work on it, with their
 * roles), the photos (the first is the cover), then Save changes or Cancel.
 */
export default function CourseExtras() {
    const { id } = useParams();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [course, setCourse] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [team, setTeam] = useState([]);
    const [photos, setPhotos] = useState([]);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        let cancelled = false;
        coursesApi.get(id).then((c) => {
            if (cancelled) return;
            setCourse(c);
            setTeam((c.team || []).map((m) => ({ id: m.id, name: m.name, avatar: m.avatar, role: m.role || '' })));
            setPhotos(photosOf(c));
        }).catch((err) => { if (!cancelled) setLoadError(err?.message || t('lkco.course.notFound')); });
        return () => { cancelled = true; };
    }, [id]);

    const leave = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate(`/dashboard/builder/course/${id}`, { replace: true }));
    const addPhotos = async (files) => {
        setBusy('photos');
        setError('');
        try {
            for (const file of files) {
                const result = await uploadApi.media(file);
                const url = result?.url || result?.data?.url;
                if (url) setPhotos((list) => (list.length < MAX_PHOTOS ? [...list, url] : list));
            }
        } catch (err) {
            setError(err.message || t('lkd.form.uploadFailed'));
        } finally {
            setBusy('');
        }
    };
    const save = async (e) => {
        e.preventDefault();
        setBusy('saving');
        setError('');
        const { coverImage, photos: gallery } = photosPayload(photos);
        try {
            await coursesApi.update(id, { coverImage, listingDetails: { ...(course.listingDetails || {}), photos: gallery, team: teamPayload(team) } });
            leave();
        } catch (err) {
            setError(err.message || t('lkco.form.saveFailed'));
            setBusy('');
        }
    };

    if (loadError) return <div className="lk-page lkco-page lkd-form">
        <Empty icon={AlertCircle} title={t('lkco.course.notFound')}>{loadError}</Empty>
        <Btn block to="/dashboard/courses">{t('lkco.mine.title')}</Btn>
    </div>;
    if (!course) return <div className="lk-page lkco-page lkd-form"><p className="lk-status" role="status">{t('lkco.loading')}</p></div>;

    return <div className="lk-page lkco-page lkd-form lkco-form lkco-extras">
        <PageTitle title={t('lkco.extras.title')} lede={course.title} />
        {course.status === 'active' && <p className="lk-box lkco-notice"><Info strokeWidth={STROKE} aria-hidden="true" />{t('lkco.form.backToReview')}</p>}
        <form className="lkd-editor" onSubmit={save}>
            <CourseTeamField team={team} onChange={setTeam} exclude={[course.authorId]} />
            <PhotosField photos={photos} max={MAX_PHOTOS} busy={busy === 'photos'} onAdd={addPhotos} onChange={setPhotos} note={t('lkco.form.photosHint')} />
            {error && <p className="lkd-form-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{error}</p>}
            <Btn type="submit" block disabled={!!busy}>{busy === 'saving' ? t('lkd.form.saving') : t('lkd.form.saveChanges')}</Btn>
            <Btn block variant="secondary" onClick={leave}>{t('common.cancel')}</Btn>
        </form>
    </div>;
}
