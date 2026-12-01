import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    AlertCircle, Ban, BookOpen, Bookmark, BookmarkCheck, Clock, Flag, Globe, Mail, MessageCircle,
    Navigation, Pencil, Phone, SearchX, Share, Check, Zap,
} from 'lucide-react';
import { coursesApi, discoveryApi } from '../../services/api';
import { getAssetUrl } from '../../utils/assets';
import { isNativePlatform } from '../../utils/platform';
import { openExternal } from '../../utils/openExternal';
import { publicUrl } from '../../utils/publicUrl';
import { isAppleDevice } from '../../utils/mapApps';
import { isPlaceholderName } from '../../utils/profileComplete';
import { useAuth } from '../../context/AuthContext';
import { useFeature } from '../../context/FeatureFlagsContext';
import { useLightbox } from '../../context/LightboxContext';
import MarkdownView from '../../components/courses/MarkdownView';
import CertificateCard from '../../components/courses/CertificateCard';
import CourseUnlockModal from '../../components/courses/CourseUnlockModal';
import EmailSheet from '../../components/EmailSheet';
import { useModerationDialogs } from '../../components/moderation/useModerationDialogs';
import '../../components/moderation/Moderation.css';
import { Actions, Btn, Empty, GroupBox, Row, SectionHead, STROKE, Tag } from '../../design/kit';
import { BottomSheet } from '../../design/sheets';
import { usePageActions } from '../../design/chrome';
import { CreditPill, ListingHero, MemberAvatar, PhotoMosaic, PlaceHeader } from '../directory/listingParts';
import { courseMinutes, LessonRow, lessonsLine, levelLabel } from './courseParts';

/**
 * A course as the design study's course page: the inset cover with
 * "Instructor" and who, the title, its summary, its level and length, the
 * one action (Enroll in course, Continue learning, or the builder for its
 * author), the lessons, then Photos and Team. Save, Share, how to reach the
 * instructor, report and block are in the app bar's "…" sheet.
 *
 * The store apps sell nothing: a paid course shows no price there, and its
 * locked lessons say only that they aren't open in the app. On the website
 * a course is bought with a zap, so only while Zaps is on.
 */
const CourseDetail = () => {
    const { id } = useParams();
    const { t } = useTranslation();
    const { user } = useAuth();
    const lightbox = useLightbox();
    const native = isNativePlatform();
    // Paying for a course is a zap: it needs Zaps on, and never in the store apps.
    const zapsOn = useFeature('zaps');
    const selling = !native && zapsOn;

    const [course, setCourse] = useState(null);
    const [loading, setLoading] = useState(true);
    const [notFound, setNotFound] = useState(false);
    const [enrolling, setEnrolling] = useState(false);
    const [problem, setProblem] = useState('');
    const [unlockInfo, setUnlockInfo] = useState(null);
    const [unlockLoading, setUnlockLoading] = useState(false);
    const [contactOpen, setContactOpen] = useState(false);
    const [emailOpen, setEmailOpen] = useState(false);
    const [copied, setCopied] = useState(false);

    const fetchCourse = useCallback(async () => {
        try {
            setCourse(await coursesApi.get(id));
            setNotFound(false);
        } catch (err) {
            setCourse(null);
            setNotFound(true);
            if (err?.status !== 404) setProblem(err?.message || '');
        } finally {
            setLoading(false);
        }
    }, [id]);

    useEffect(() => {
        setLoading(true);
        setProblem('');
        fetchCourse();
    }, [fetchCourse]);

    const { openReport, openBlock, dialogs } = useModerationDialogs({ onBlocked: () => fetchCourse() });

    // Saved (the study's Save): a discovery mark, as for a listing.
    const [saved, setSaved] = useState(null);
    useEffect(() => {
        if (!user?.id || course?.status !== 'active') { setSaved(null); return undefined; }
        let current = true;
        discoveryApi.state([{ kind: 'course', id }])
            .then((r) => { if (current) setSaved(!!r?.items?.['course:' + id]?.saved); })
            .catch(() => {});
        return () => { current = false; };
    }, [id, user?.id, course?.status]);
    const toggleSave = async () => {
        const next = !saved;
        setSaved(next);
        try { await discoveryApi.mark('course', id, 'saved', next); } catch { setSaved(!next); }
    };

    // The app bar's "…" (the study's course actions), set once the course is here.
    const more = useRef(null);
    usePageActions(course && !loading ? { title: t('lkco.course.actions'), context: true, ...(more.current || {}) } : null);

    const enroll = async () => {
        setEnrolling(true);
        setProblem('');
        try {
            await coursesApi.enroll(id);
            await fetchCourse();
        } catch (err) {
            setProblem(err?.data?.error || err?.message || t('lkco.course.enrollFailed'));
        } finally {
            setEnrolling(false);
        }
    };
    const openUnlock = async () => {
        if (!selling) return;
        setUnlockLoading(true);
        setProblem('');
        try {
            const info = await coursesApi.purchaseStatus(id);
            if (info?.purchased) {
                await coursesApi.enroll(id).catch(() => {});
                await fetchCourse();
            } else {
                setUnlockInfo(info);
            }
        } catch (err) {
            setProblem(err?.data?.error || err?.message || '');
        } finally {
            setUnlockLoading(false);
        }
    };

    if (loading) return <div className="lk-page lkco-page lkco-detail"><p className="lk-status" role="status">{t('lkco.loading')}</p></div>;

    if (notFound || !course) {
        return <div className="lk-page lkco-page lkco-detail">
            <Empty icon={SearchX} title={t('lkco.course.notFound')}>{problem || t('lkco.course.notFoundHint')}</Empty>
            <Btn block to="/courses">{t('lkco.courses.title')}</Btn>
        </div>;
    }

    const author = course.author || {};
    const isOwner = !!user?.id && user.id === course.authorId;
    const authorName = isPlaceholderName(author.profile?.name) ? t('profileView.newMember') : author.profile.name;
    const authorPath = isOwner ? '/profile' : `/builder/${author.nostrPubkey || course.authorId}`;
    const isPaid = (course.priceSats || 0) > 0;
    const enrolled = !!course.enrolled;
    const purchased = !!course.purchased;
    const completedIds = course.myEnrollment?.completedLessonIds || [];
    const lessons = [...(course.lessons || [])].sort((a, b) => a.position - b.position);
    const lessonCount = course.lessonCount ?? lessons.length;
    const completedAt = course.myEnrollment?.completedAt;
    const locked = (lesson) => isPaid && !purchased && !lesson.isFreePreview && !isOwner;
    const opens = (lesson) => !locked(lesson) && (isOwner || enrolled || purchased || lesson.isFreePreview);
    const next = lessons.find((l) => !completedIds.includes(l.id)) || lessons[0];
    const info = course.listingDetails || {};
    const photos = (Array.isArray(info.photos) ? info.photos : []).filter(Boolean);
    const photoUrls = photos.map((p) => getAssetUrl(p));
    const team = Array.isArray(course.team) ? course.team : [];

    const share = async () => {
        const url = publicUrl(`/courses/${course.id}`);
        try {
            if (navigator.share) { await navigator.share({ title: course.title, url }); return; }
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch { /* cancelled */ }
    };
    const waDigits = (info.whatsapp || '').replace(/\D/g, '');
    const telDigits = (info.phone || '').replace(/[^+0-9]/g, '');
    const contactRows = [
        telDigits && { key: 'phone', icon: Phone, tone: 'leaf', title: t('lkco.course.call'), meta: info.phone, href: 'tel:' + telDigits },
        waDigits && { key: 'whatsapp', icon: MessageCircle, tone: 'leaf', title: 'WhatsApp', meta: info.whatsapp, onClick: () => openExternal(`https://wa.me/${waDigits}`) },
        info.email && { key: 'email', icon: Mail, tone: 'sky', title: t('luma.email'), meta: info.email, onClick: () => { setContactOpen(false); setEmailOpen(true); } },
    ].filter(Boolean);
    const mapsQuery = encodeURIComponent(info.location || '');
    more.current = {
        tiles: [
            user && saved !== null && { id: 'save', label: t(saved ? 'directory.actions.saved' : 'directory.actions.save'), icon: saved ? BookmarkCheck : Bookmark, onClick: toggleSave },
            { id: 'share', label: t(copied ? 'directory.actions.copied' : 'directory.actions.share'), icon: copied ? Check : Share, onClick: share },
        ].filter(Boolean),
        commands: [
            contactRows.length > 0 && { id: 'contact', label: t('luma.contact'), icon: Phone, onClick: () => setContactOpen(true) },
            info.location && { id: 'location', label: t('lkd.detail.location'), detail: info.location, icon: Navigation,
                onClick: () => openExternal(isAppleDevice() ? `https://maps.apple.com/?q=${mapsQuery}` : `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`) },
            /^https?:\/\//i.test(info.website || '') && { id: 'website', label: t('luma.website'), icon: Globe, onClick: () => openExternal(info.website) },
            /^https?:\/\//i.test(info.social || '') && { id: 'social', label: t('lkd.detail.socials'), icon: Globe, onClick: () => openExternal(info.social) },
            isOwner && { id: 'builder', label: t('lkco.builder.title'), icon: Pencil, to: `/dashboard/builder/course/${course.id}` },
            !isOwner && user && { id: 'report', label: t('lkco.course.report'), icon: Flag, report: true,
                onClick: () => openReport({ type: 'course', id: course.id }, { name: course.title, blockTarget: { userId: course.authorId } }) },
            !isOwner && user && { id: 'block', label: t('moderation.menu.blockMember'), icon: Ban, report: true,
                onClick: () => openBlock({ userId: course.authorId }, { name: authorName }) },
        ].filter(Boolean),
    };

    // The one action under the title.
    let action = null;
    let note = '';
    if (isOwner) {
        action = <Btn variant="secondary" icon={Pencil} to={`/dashboard/builder/course/${course.id}`}>{t('lkco.course.toBuilder')}</Btn>;
    } else if (enrolled && next && !completedAt) {
        action = <Btn icon={BookOpen} to={`/courses/${course.id}/lesson/${next.id}`}>{t('lkco.course.continue')}</Btn>;
    } else if (enrolled && completedAt && lessons[0]) {
        action = <Btn variant="secondary" icon={BookOpen} to={`/courses/${course.id}/lesson/${lessons[0].id}`}>{t('lkco.course.review')}</Btn>;
    } else if (isPaid && !purchased) {
        if (!selling) note = t(native ? 'lkco.course.notInApp' : 'lkco.course.unavailable');
        else {
            const canPay = !!author.profile?.lightningAddress;
            action = <Btn icon={Zap} onClick={openUnlock} disabled={unlockLoading || !canPay}>{t('lkco.course.unlock', { n: course.priceSats })}</Btn>;
            note = canPay ? t('courses.unlock.body') : t('courses.unlock.noLightning');
        }
    } else if (!enrolled) {
        action = <Btn icon={BookOpen} onClick={enroll} disabled={enrolling}>{enrolling ? t('lkco.course.enrolling') : t('lkco.course.enroll')}</Btn>;
    }

    const minutes = courseMinutes(lessons);
    const level = levelLabel(t, course.level);
    return (
        <div className="lk-page lkco-page lkco-detail">
            {dialogs}
            <ListingHero photo={course.coverImage} alt={course.title} icon={BookOpen}
                onOpen={course.coverImage ? () => lightbox.open(getAssetUrl(course.coverImage)) : undefined} />
            <PlaceHeader credit={<CreditPill role={t('lkco.course.instructor')} person={author} name={authorName} to={authorPath} />}
                title={course.title} lede={course.summary}>
                {(level || (isPaid && selling)) && <div className="lkco-tagline">
                    {level && <Tag>{level}</Tag>}
                    {isPaid && selling && <Tag tone="warm">{t('courses.priceSats', { n: course.priceSats })}</Tag>}
                </div>}
                <p className="lk-meta lkco-meta"><Clock strokeWidth={STROKE} aria-hidden="true" />
                    <span>{lessonsLine(t, lessonCount, minutes)}{enrolled && !completedAt && lessonCount > 0 ? ' · ' + t('lkco.course.done', { n: completedIds.length, total: lessonCount }) : ''}</span></p>
                {enrolled && !completedAt && lessonCount > 0 && <progress className="lkco-progress" value={completedIds.length} max={lessonCount}
                    aria-label={t('dashboard.lessonsComplete', { completed: completedIds.length, total: lessonCount })} />}
            </PlaceHeader>

            {action && <Actions>{action}</Actions>}
            {note && <p className="lkco-note">{note}</p>}
            {problem && <p className="lkco-error" role="alert"><AlertCircle strokeWidth={STROKE} aria-hidden="true" />{problem}</p>}
            {completedAt && <div className="lkco-certificate">
                <SectionHead title={t('lkco.course.complete')} />
                <CertificateCard courseTitle={course.title} coverImage={course.coverImage} issuedAt={completedAt}
                    certificateEventId={course.myEnrollment.certificateEventId} />
            </div>}

            <SectionHead title={t('lkco.course.lessons')} />
            {lessons.length > 0
                ? <div className="lk-list">{lessons.map((lesson, i) => <LessonRow key={lesson.id} t={t} lesson={lesson} index={i}
                    done={completedIds.includes(lesson.id)} locked={locked(lesson)}
                    to={opens(lesson) ? `/courses/${course.id}/lesson/${lesson.id}` : undefined} />)}</div>
                : <Empty icon={BookOpen} title={t('lkco.course.noLessons')}>{t('lkco.course.noLessonsHint')}</Empty>}

            {course.description && course.description.trim() !== (course.summary || '').trim() && <section className="lkco-about">
                <SectionHead title={t('lkco.course.about')} />
                <MarkdownView markdown={course.description} />
            </section>}

            {photos.length > 0 && <section>
                <SectionHead title={t('lkd.form.photos')} />
                <PhotoMosaic photos={photos} label={course.title} onOpen={(i) => lightbox.open(photoUrls[i], photoUrls)} />
            </section>}

            {team.length > 0 && <section className="lkd-team">
                <SectionHead title={t('directory.team.title')} />
                <div className="lk-list">{team.map((m) => <Row key={m.id} title={isPlaceholderName(m.name) ? t('profileView.newMember') : m.name}
                    meta={m.role} lead={<MemberAvatar person={{ profile: m }} />}
                    to={m.id === user?.id ? '/profile' : `/builder/${m.nostrPubkey || m.id}`} />)}</div>
            </section>}

            {contactOpen && <BottomSheet title={t('luma.contact')} onClose={() => setContactOpen(false)}>
                <GroupBox>{contactRows.map(({ key, ...row }) => <Row key={key} {...row} />)}</GroupBox>
            </BottomSheet>}
            {emailOpen && <EmailSheet email={info.email} onClose={() => setEmailOpen(false)} />}
            {unlockInfo && selling && <CourseUnlockModal course={course} purchaseInfo={unlockInfo}
                instructorName={authorName}
                instructorAvatar={author.profile?.avatar ? getAssetUrl(author.profile.avatar) : undefined}
                onClose={() => setUnlockInfo(null)}
                onUnlocked={async () => { await coursesApi.enroll(id).catch(() => {}); await fetchCourse(); }} />}
        </div>
    );
};

export default CourseDetail;
