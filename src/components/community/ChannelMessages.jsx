import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pin, PinOff, Trash2 } from 'lucide-react';
import { communityApi } from '../../services/api';
import { BottomSheet } from '../../design/sheets';
import { Btn } from '../../design/kit';

/** A moderator's choices for a channel message: pin or unpin it, or remove it (after a confirmation). */
export function ModerateMessage({ room, message, onSaved, onClose }) {
    const { t } = useTranslation();
    const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
    async function apply(action) {
        setBusy(true); setError('');
        try {
            await communityApi.write('moderation/' + room.id + '/' + message.id, { action });
            await onSaved();
            onClose();
        } catch (e) { setError(e.message || t('lkChat.moderation.failed')); }
        finally { setBusy(false); }
    }
    return <BottomSheet title={confirm ? t('lkChat.moderation.removeTitle') : t('lkChat.moderate')} onClose={busy ? () => {} : onClose}>
        <div className="lk-box lk-message-preview"><strong>{message.name}</strong><p>{message.content}</p></div>
        {error && <p className="lk-chat-status" role="alert">{error}</p>}
        {confirm ? <>
            <p className="lk-hint">{message.parent ? t('lkChat.moderation.removeReply') : t('lkChat.moderation.removePost')}</p>
            <Btn block variant="danger" icon={Trash2} disabled={busy} onClick={() => apply('remove')}>{t('lkChat.moderation.remove')}</Btn>
            <Btn block variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>{t('lkChat.moderation.cancel')}</Btn>
        </> : <>
            {!message.parent && <Btn block variant="secondary" icon={message.pinned ? PinOff : Pin} disabled={busy} onClick={() => apply(message.pinned ? 'unpin' : 'pin')}>
                {message.pinned ? t('lkChat.moderation.unpin') : t('lkChat.moderation.pin')}</Btn>}
            <Btn block variant="danger" icon={Trash2} disabled={busy} onClick={() => setConfirm(true)}>{t('lkChat.moderation.remove')}</Btn>
        </>}
    </BottomSheet>;
}
