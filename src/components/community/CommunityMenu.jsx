// A channel's or category's long-press menu, as the design study's
// (communityMenu): favorite and pin, invite and link, read, mute and alerts,
// then staff's editing. A top sheet, like the app bar's "…".
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, BellOff, Check, CheckCheck, ChevronRight, Copy, FolderPlus, Hash, Layers, Link2, Pencil, Pin, Share2, Star, UserPlus } from 'lucide-react';
import { TopSheet } from '../../design/sheets';
import { Btn, Field, STROKE } from '../../design/kit';
import { copyText } from '../../utils/clipboard';
import { isNativePlatform } from '../../utils/platform';
import { channelName } from './chatFormat';

function Command({ icon: Icon, children, onClick, selected, disabled, drill }) {
    return <button type="button" className="lk-menu-command" onClick={onClick} disabled={disabled} aria-pressed={selected}>
        <Icon strokeWidth={STROKE} aria-hidden="true" /><span>{children}</span>
        {selected ? <Check className="lk-menu-chev" strokeWidth={STROKE} aria-hidden="true" /> : drill && <ChevronRight className="lk-menu-chev" strokeWidth={STROKE} aria-hidden="true" />}
    </button>;
}

export default function CommunityMenu({ channel, category, creationOnly, entry, alertsReady, alertError, canManage, onEdit, onChange, onRead, onClose }) {
    const { t } = useTranslation();
    const [view, setView] = useState('menu');
    const [copied, setCopied] = useState(false);
    const kind = channel ? 'channel' : 'category';
    const targetName = channel ? '# ' + channelName(channel.name) : category?.name || t('lk.sections.community');
    const url = channel && (isNativePlatform() ? 'bies-community://channel/' + encodeURIComponent(channel.id)
        : new URL('/community?channel=' + encodeURIComponent(channel.id), window.location.origin).href);
    const save = async (patch) => { if (await onChange(patch)) onClose(); };
    async function copy() {
        if (await copyText(url)) { setCopied(true); return true; }
        setView('link');
        return false;
    }
    async function share() {
        if (navigator.share) {
            try { await navigator.share({ title: t('lkChat.menu.shareTitle'), text: t('lkChat.menu.shareText', { name: targetName }) + ' ' + url }); onClose(); return; }
            catch (err) { if (err.name === 'AbortError') return; }
        }
        setView('link');
    }
    const title = view === 'alerts' ? t('lkChat.menu.alerts') : view === 'invite' ? t('lkChat.menu.inviteTo', { name: targetName }) : view === 'link' ? t('lkChat.menu.link') : targetName;
    const creation = canManage && !channel && <>
        {category && <Command icon={Hash} drill onClick={() => onEdit('newChannel')}>{t('lkChat.newChannel')}</Command>}
        <Command icon={FolderPlus} drill onClick={() => onEdit('newCategory')}>{t('lkChat.newCategory')}</Command>
    </>;
    let body;
    if (creationOnly) body = creation;
    else if (view === 'alerts') body = <>
        <p className="lk-menu-hint">{targetName}</p>
        {[['', channel ? t('lkChat.menu.useCategory') : t('lkChat.menu.useDefault')], ['all', t('lkChat.menu.allMessages')], ['mentions', t('lkChat.menu.mentions')], ['none', t('lkChat.menu.noAlerts')]].map(([value, label]) =>
            <Command key={value || 'default'} disabled={!alertsReady} icon={value === 'none' ? BellOff : Bell} selected={(entry.alerts || '') === value} onClick={() => save({ alerts: value })}>{label}</Command>)}
    </>;
    else if (view === 'link' || view === 'invite') body = <>
        <p className="lk-menu-hint">{t('lkChat.menu.linkHint', { name: targetName })}</p>
        <Field label={t('lkChat.menu.link')} readOnly value={url} onFocus={(e) => e.target.select()} />
        {view === 'invite' && navigator.share && <Btn variant="secondary" block icon={Share2} onClick={share}>{t('lkChat.menu.shareInvitation')}</Btn>}
        <Btn block icon={copied ? Check : Copy} onClick={async () => { if (await copy()) onClose(); }}>{copied ? t('lkChat.menu.copied') : t('lkChat.menu.copyLink')}</Btn>
    </>;
    else body = <>
        {channel && <>
            <div className="lk-menu-tiles">
                <button type="button" className="lk-quick-action" aria-pressed={!!entry.favorite} onClick={() => save({ favorite: !entry.favorite })}>
                    <Star strokeWidth={STROKE} aria-hidden="true" /><span>{entry.favorite ? t('lkChat.menu.unfavorite') : t('lkChat.menu.favorite')}</span></button>
                <button type="button" className="lk-quick-action" aria-pressed={!!entry.pinned} onClick={() => save({ pinned: !entry.pinned })}>
                    <Pin strokeWidth={STROKE} aria-hidden="true" /><span>{entry.pinned ? t('lkChat.menu.unpin') : t('lkChat.menu.pin')}</span></button>
            </div>
            <Command icon={UserPlus} drill onClick={() => setView('invite')}>{t('lkChat.menu.invite')}</Command>
            <Command icon={Link2} onClick={async () => { if (await copy()) onClose(); }}>{t('lkChat.menu.copyLink')}</Command>
        </>}
        <div className={channel ? 'lk-safety-actions lk-plain-actions' : undefined}>
            <Command icon={CheckCheck} onClick={onRead}>{t('lkChat.menu.markRead')}</Command>
            <Command disabled={!alertsReady} icon={entry.muted ? Bell : BellOff} onClick={() => save({ muted: !entry.muted })}>
                {t(entry.muted ? 'lkChat.menu.unmute.' + kind : 'lkChat.menu.mute.' + kind)}</Command>
            <Command icon={Bell} drill onClick={() => setView('alerts')}>{t('lkChat.menu.alerts')}</Command>
        </div>
        {canManage && <div className="lk-safety-actions lk-plain-actions">
            {creation}
            <Command icon={Pencil} drill onClick={() => onEdit('edit')}>{t('lkChat.menu.edit.' + kind)}</Command>
            {channel && <Command icon={Copy} drill onClick={() => onEdit('duplicate')}>{t('lkChat.menu.duplicate')}</Command>}
            <Command icon={Layers} drill onClick={() => onEdit('organize')}>{t('lkChat.organizeChannels')}</Command>
        </div>}
    </>;
    return <TopSheet title={title} onClose={onClose} className="lk-actions-sheet lk-community-menu">
        {alertError && <p className="lk-chat-status" role="alert">{t('lkChat.menu.alertError')}</p>}
        {body}
    </TopSheet>;
}
