// A talent's proof of work on the form's More details page (the old
// TalentForm's card, on the design kit): up to MAX_WORKS examples, each with
// photos or videos, a title, what was done, a link and the year. Styles:
// design/areas/directory.css (.lkd-md-work*).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUp, ImagePlus, Loader2, Play, Plus, Trash2, X } from 'lucide-react';
import { uploadApi } from '../../services/api';
import { mediaService } from '../../services/mediaService';
import { getAssetUrl } from '../../utils/assets';
import { Btn, Field, STROKE } from '../../design/kit';
import { FieldError } from '../directory/editorParts';
import {
    MAX_VIDEO_MB, MAX_VIDEO_SECONDS, MAX_WORK_MEDIA, MAX_WORKS, isVideo, mediaOf, pictureOf,
} from '../../components/talent/talentOptions';

// Each work has a key of its own, so its fields stay with it while works move.
let nextWorkKey = 0;
export const newWork = (work = {}) => ({
    key: `work-${++nextWorkKey}`,
    title: work.title || '',
    details: work.details || '',
    link: work.link || '',
    year: work.year || '',
    media: mediaOf(work),
});
export const hasContent = (w) => !!(w.title.trim() || w.details.trim() || w.link.trim() || w.year.trim() || w.media.length);
/** The field to fix first: a work with something in it but no title. */
export const untitledWork = (works) => works.find((w) => hasContent(w) && !w.title.trim()) || null;

/**
 * `works` and `setWorks` are the form's; `uploading` / `setUploading` say a
 * work's photos are on their way (Save waits); `error` is { key, message }
 * for a work's title the form asked for.
 */
export default function WorksField({ works, setWorks, uploading, setUploading, error }) {
    const { t } = useTranslation();
    const [video, setVideo] = useState(false);
    const [mediaError, setMediaError] = useState(null); // { key, message }

    const update = (key, field, value) => setWorks((list) => list.map((w) => (w.key === key ? { ...w, [field]: value } : w)));
    const remove = (key) => setWorks((list) => list.filter((w) => w.key !== key));
    const moveUp = (index) => setWorks((list) => {
        if (index < 1) return list;
        const next = [...list];
        [next[index - 1], next[index]] = [next[index], next[index - 1]];
        return next;
    });

    // Too big or too long for the server, said before it's sent.
    const videoProblem = async (file) => {
        if (file.size > MAX_VIDEO_MB * 1000 * 1000) return t('talent.form.videoTooBig', { size: Math.ceil(file.size / 1000 / 1000), max: MAX_VIDEO_MB });
        const seconds = await mediaService.getVideoDuration(file);
        return seconds > MAX_VIDEO_SECONDS + 1 ? t('talent.form.videoTooLong', { max: MAX_VIDEO_SECONDS / 60 }) : null;
    };
    const uploadProblem = (err) => {
        const reason = err?.data?.reason;
        if (reason === 'too_long') return t('talent.form.videoTooLong', { max: MAX_VIDEO_SECONDS / 60 });
        if (reason === 'too_large') return t('talent.form.videoTooLarge');
        if (reason === 'busy') return t('talent.form.videoBusy');
        return err?.message || t('talent.form.uploadFailed');
    };
    // One after another, each on its own: one that fails doesn't stop the rest.
    // The server makes a video smaller and sends back a still from it.
    const addMedia = async (e, key) => {
        const work = works.find((w) => w.key === key);
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        if (!files.length) return;
        setUploading(key);
        setMediaError(null);
        let room = MAX_WORK_MEDIA - (work?.media.length || 0);
        let problem = null;
        for (const file of files) {
            if (room <= 0) break;
            const isClip = file.type.startsWith('video/');
            const tooMuch = isClip ? await videoProblem(file) : null;
            if (tooMuch) { problem = problem || tooMuch; continue; }
            setVideo(isClip);
            try {
                const result = await uploadApi.media(file, { poster: isClip });
                const item = result.poster ? { url: result.url, poster: result.poster } : { url: result.url };
                setWorks((list) => list.map((w) => (w.key === key && w.media.length < MAX_WORK_MEDIA ? { ...w, media: [...w.media, item] } : w)));
                room -= 1;
            } catch (err) {
                problem = problem || uploadProblem(err);
            }
        }
        setUploading(null);
        setVideo(false);
        if (problem) setMediaError({ key, message: problem });
    };
    const removeMedia = (key, url) => setWorks((list) => list.map((w) => (w.key === key ? { ...w, media: w.media.filter((m) => m.url !== url) } : w)));

    return <>
        {works.map((work, index) => {
            const n = index + 1;
            const busyHere = uploading === work.key;
            return <div key={work.key} className="lkd-md-work" role="group" aria-labelledby={work.key + '-name'}>
                <div className="lkd-md-work-head">
                    <strong id={work.key + '-name'}>{t('talent.form.workN', { n })}</strong>
                    {index > 0 && <button type="button" className="lkd-md-icon" onClick={() => moveUp(index)} disabled={!!uploading}
                        aria-label={t('talent.form.moveUp', { n })}><ArrowUp strokeWidth={STROKE} aria-hidden="true" /></button>}
                    <button type="button" className="lkd-md-icon lkd-md-danger" onClick={() => remove(work.key)} disabled={!!uploading}
                        aria-label={t('talent.form.removeWork', { n })}><Trash2 strokeWidth={STROKE} aria-hidden="true" /></button>
                </div>
                {work.media.length > 0 && <div className="lkd-md-thumbs">{work.media.map((item) => {
                    const clip = isVideo(item.url);
                    const picture = pictureOf(item);
                    return <span key={item.url}>
                        {picture ? <img src={getAssetUrl(picture)} alt="" /> : null}
                        {clip && <span className="lkd-md-play" role="img" aria-label={t('talent.video')}><Play fill="currentColor" strokeWidth={STROKE} aria-hidden="true" /></span>}
                        <button type="button" onClick={() => removeMedia(work.key, item.url)} disabled={!!uploading}
                            aria-label={t(clip ? 'talent.form.removeVideo' : 'talent.form.removePhoto')}>
                            <span><X strokeWidth={STROKE} aria-hidden="true" /></span></button>
                    </span>;
                })}</div>}
                {work.media.length < MAX_WORK_MEDIA && <>
                    <button type="button" className="lkd-extras-link" disabled={!!uploading}
                        onClick={() => document.getElementById(work.key + '-files')?.click()}>
                        {busyHere ? <Loader2 className="lkd-spin" strokeWidth={STROKE} aria-hidden="true" /> : <ImagePlus strokeWidth={STROKE} aria-hidden="true" />}
                        {busyHere ? t(video ? 'talent.form.uploadingVideo' : 'lkf.talent.uploading') : t('lkf.talent.addMedia')}
                    </button>
                    <input id={work.key + '-files'} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => addMedia(e, work.key)} />
                </>}
                {busyHere && video && <p className="lkd-md-note" role="status">{t('talent.form.videoWait')}</p>}
                <FieldError id={work.key + '-media-error'}>{mediaError?.key === work.key ? mediaError.message : ''}</FieldError>
                <Field label={t('talent.form.workTitleLabel')} id={'lkd-' + work.key + '-title'} value={work.title} maxLength={100}
                    placeholder={t('talent.form.workTitlePlaceholder')} autoComplete="off" onChange={(e) => update(work.key, 'title', e.target.value)}
                    aria-invalid={error?.key === work.key ? true : undefined} aria-describedby={error?.key === work.key ? 'lkd-' + work.key + '-title-error' : undefined} />
                <FieldError id={'lkd-' + work.key + '-title-error'}>{error?.key === work.key ? error.message : ''}</FieldError>
                <Field as="textarea" label={t('talent.form.workDetailsLabel')} value={work.details} maxLength={1000}
                    placeholder={t('talent.form.workDetailsPlaceholder')} onChange={(e) => update(work.key, 'details', e.target.value)} />
                <div className="lkd-md-pair">
                    <Field label={t('talent.form.workLinkLabel')} type="url" inputMode="url" value={work.link} maxLength={300}
                        placeholder="https://…" autoComplete="off" onChange={(e) => update(work.key, 'link', e.target.value)} />
                    <Field label={t('talent.form.workYearLabel')} inputMode="numeric" value={work.year} maxLength={20}
                        placeholder={String(new Date().getFullYear())} autoComplete="off" onChange={(e) => update(work.key, 'year', e.target.value)} />
                </div>
            </div>;
        })}
        {works.length < MAX_WORKS && <Btn variant="secondary" block icon={Plus} disabled={!!uploading}
            onClick={() => setWorks((list) => (list.length < MAX_WORKS ? [...list, newWork()] : list))}>
            {t(works.length ? 'talent.form.addAnotherWork' : 'talent.form.addWork')}</Btn>}
    </>;
}
