import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Shield } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useAuth } from '../../context/AuthContext';
import { useBlocks, useMuted } from '../../hooks/useBlocks';
import { loadBlocks, unblock } from '../../services/blockStore';
import { unmute } from '../../services/muteStore';
import BackButton from '../../components/BackButton';
import Avatar from '../../components/Avatar';
import InitialAvatar from '../../components/InitialAvatar';
import { Empty, PageTitle, Row, SectionHead, STROKE, Tag } from '../../design/kit';
import { ErrorLine, Note } from './SettingsKit';

const shortNpub = (pubkey) => {
    try {
        const npub = nip19.npubEncode(pubkey);
        return `${npub.slice(0, 12)}…${npub.slice(-6)}`;
    } catch {
        return `${pubkey.slice(0, 12)}…`;
    }
};

/** The study's trailing "Unblock" tag, as a button with a full-size target. */
function TagButton({ label, busy, onClick, name }) {
    return <button type="button" className="st-tag-button" onClick={onClick} disabled={busy} aria-label={name ? `${label}: ${name}` : label}>
        <Tag>{busy && <Loader2 className="st-spin" strokeWidth={STROKE} aria-hidden="true" />}{label}</Tag>
    </button>;
}

/**
 * Settings → Blocked members (the design study's blocked): who this member
 * blocked, each with Unblock; then the accounts outside BIES muted on this
 * device, each with Unmute. What a block does is in BlockDialog
 * (components/moderation).
 */
const BlockedMembers = () => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const { loaded, error: loadFailed, members } = useBlocks();
    const muted = useMuted();
    const [busyId, setBusyId] = useState(null);
    const [error, setError] = useState('');
    const [retrying, setRetrying] = useState(false);

    const doUnblock = async (id) => {
        setBusyId(id);
        setError('');
        try {
            await unblock(user?.id, id);
        } catch {
            setError(t('moderation.blocked.unblockFailed'));
        } finally {
            setBusyId(null);
        }
    };

    const retry = async () => {
        setRetrying(true);
        await loadBlocks(user?.id);
        setRetrying(false);
    };

    let list;
    if (!loaded) list = <p className="st-note" role="status">{t('common.loading')}</p>;
    else if (loadFailed && members.length === 0) {
        list = <ErrorLine action={<button type="button" className="lk-textlink" onClick={retry} disabled={retrying}>{t('common.tryAgain')}</button>}>
            {t('moderation.blocked.loadFailed')}</ErrorLine>;
    } else if (members.length === 0) {
        list = <Empty icon={Shield} title={t('st.blocked.emptyTitle')}>{t('st.blocked.emptyBody')}</Empty>;
    } else {
        list = <div className="lk-list">{members.map((m) => {
            const name = m.name || t('common.unnamed');
            return <Row key={m.id} title={name} meta={t('st.blocked.meta')}
                lead={<span className="lk-avatar" aria-hidden="true"><Avatar src={m.avatar} fallback={<InitialAvatar name={m.name} />} /></span>}
                end={<TagButton label={t('moderation.unblock')} name={name} busy={busyId === m.id} onClick={() => doUnblock(m.id)} />} />;
        })}</div>;
    }

    return (
        <div className="lk-page st-page">
            <BackButton fallback="/settings" label={t('account.backToSettings')} />
            <PageTitle title={t('moderation.blocked.title')} />
            {error && <ErrorLine>{error}</ErrorLine>}
            {list}

            {muted.size > 0 && <>
                <SectionHead title={t('moderation.blocked.mutedTitle')} />
                <Note>{t('moderation.blocked.mutedIntro')}</Note>
                <div className="lk-list">{[...muted].map((pubkey) => <Row key={pubkey} title={<span className="st-npub">{shortNpub(pubkey)}</span>}
                    end={<TagButton label={t('moderation.unmute')} onClick={() => unmute(user?.id, pubkey)} />} />)}</div>
            </>}
        </div>
    );
};

export default BlockedMembers;
