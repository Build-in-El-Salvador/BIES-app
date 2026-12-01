import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, UserCheck, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { profilesApi } from '../services/api';
import { isPlaceholderName } from '../utils/profileComplete';
import { Btn, Empty, PageTitle, Row, SectionHead } from '../design/kit';
import { MemberAvatar } from './directory/listingParts';
import '../design/areas/courses.css';

const PAGE = 50;

/**
 * Following activity as the design study has it: the people the member
 * follows, each with what they do and where (as their privacy allows), and
 * Members to find more. Rows open each member's profile.
 */
export default function Following() {
    const { t } = useTranslation();
    const { user } = useAuth();
    const { flags } = useFeatureFlags();
    const [people, setPeople] = useState(null);
    const [page, setPage] = useState(1);
    const [more, setMore] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!user?.id) return undefined;
        let current = true;
        profilesApi.getFollowing(user.id, { page, limit: PAGE })
            .then((res) => {
                if (!current) return;
                const list = Array.isArray(res?.data) ? res.data : [];
                setPeople((prev) => (page > 1 ? [...(prev || []), ...list] : list));
                setMore(!!res?.pagination && res.pagination.page < res.pagination.totalPages);
                setFailed(false);
            })
            .catch(() => { if (current) { setFailed(true); setPeople((prev) => prev || []); } });
        return () => { current = false; };
    }, [user?.id, page]);

    const membersOn = flags.members !== false;
    return (
        <div className="lk-page lkco-page lkco-following">
            <PageTitle title={t('lkco.follow.title')} />
            <SectionHead title={t('lkco.follow.people')} />
            {people === null ? <p className="lk-status" role="status">{t('lkco.loading')}</p>
                : failed && !people.length ? <Empty icon={AlertCircle} title={t('lkco.follow.failed')}>{t('lkco.follow.failedHint')}</Empty>
                    : people.length ? <div className="lk-list">{people.map((p) => {
                        const profile = p.profile || {};
                        const name = isPlaceholderName(profile.name) ? t('profileView.newMember') : profile.name;
                        return <Row key={p.id} title={name} meta={[profile.title, profile.location].filter(Boolean).join(' · ')}
                            lead={<MemberAvatar person={p} />} to={`/builder/${p.nostrPubkey || p.id}`} />;
                    })}</div>
                        : <Empty icon={UserCheck} title={t('lkco.follow.none')}>{t('lkco.follow.noneHint')}</Empty>}
            {more && <Btn block variant="secondary" onClick={() => setPage((n) => n + 1)}>{t('lkco.follow.more')}</Btn>}
            {membersOn && <Btn block variant="secondary" icon={Users} to="/members">{t('lkco.follow.members')}</Btn>}
        </div>
    );
}
