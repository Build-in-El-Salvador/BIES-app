// Community (/community) and Messages (/messages) in the member app, as the
// design study draws them. One component keeps the chat connection, the
// messages and drafts; the page on show is a history entry on the same path
// (location.state.lkChat: { kind, id }), so the app bar's back key, the
// system back and the iOS swipe go back a page, as on the study's pushed
// pages. On a desktop the list stays beside the open page.
//
// Delivery, encryption and the transport (services/memberChat.js) are as
// they were: this file only presents them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Ban, Copy, Flag, Folder, Info, Lock, Mail, MessageCircle, Paperclip, Phone, Pin, Reply, Settings2, Shield, User, Users, X } from 'lucide-react';
import { STROKE, Btn, Empty } from '../../design/kit';
import { MoreSheet } from '../../design/AppChrome';
import { usePageActions } from '../../design/chrome';
import { useFeature } from '../../context/FeatureFlagsContext';
import useMediaQuery from '../../hooks/useMediaQuery';
import { useModerationDialogs } from '../moderation/useModerationDialogs';
import { copyText } from '../../utils/clipboard';
import { hideLaunchScreen } from '../../utils/launchScreen';
import { PrivateComposer } from './PrivateMedia';
import CommunityMenu from './CommunityMenu';
import { ModerateMessage } from './ChannelMessages';
import { useCommunityAlerts } from './useCommunityAlerts';
import { categoryKey, cursorOf, roomKey, useChannelActivity, useCommunityPreferences } from './communityPreferences';
import { ChannelThread, DirectThread, Face, RoomFrame, splitQuote, useAuthors } from './ChatParts';
import { CategoryForm, ChannelDetails, ChannelForm, ChannelMembers, ChannelPins, CommunityHome, OrganizeChannels, PageBack } from './CommunityPages';
import { canMessage, ConnectionAction, ContactPicker, GroupMembers, Inbox, NewGroup, SharedFiles } from './MessagesPages';
import { channelName } from './chatFormat';
import VoiceNote from './VoiceNote';
import '../../pilots/chat/chat.css';
import '../../design/areas/chat.css';

export { canMessage, ConnectionAction };

const byTime = (a, b) => a.time - b.time || a.id.localeCompare(b.id);

// Pages that belong to an open channel or conversation.
const COMMUNITY_ROOM = ['channel', 'details', 'members', 'pins', 'files'];

/** Registers a page's "…" actions with the app bar while it's on show. */
function PageActions({ actions }) {
    usePageActions(actions);
    return null;
}

export default function ChatView({ communityRooms, privateRooms, ownPubkey, ownName = 'You', ownAvatar, onFollow, inboxSummary, onReadRoom, onCreateGroup, onMembership,
    connectChat, categories, archivedRooms = [], permissions = {}, reloadDirectory, notice }) {
    const location = useLocation();
    const { pathname, search } = location;
    const navState = location.state || null;
    const navigate = useNavigate();
    const { t } = useTranslation();
    const feedbackOn = useFeature('feedback');
    const wide = useMediaQuery('(min-width: 769px)');
    const direct = pathname === '/messages';

    // ---------- Which page is open ----------
    let view = navState?.lkChat || null;
    if (!view && direct && navState?.pubkey) view = { kind: 'chat', id: navState.pubkey };
    const depth = navState?.lkDepth || 0;
    const open = useCallback((kind, id, extra) => navigate(pathname, {
        state: { fromPage: pathname, lkChat: { kind, id, ...extra }, lkDepth: depth + 1 },
    }), [navigate, pathname, depth]);
    const replaceView = useCallback((next) => navigate(pathname, {
        replace: true, state: next ? { fromPage: pathname, lkChat: next, lkDepth: depth } : null,
    }), [navigate, pathname, depth]);
    function parentOf(current) {
        if (!current) return null;
        const { kind, id } = current;
        if (direct) {
            if (['files', 'groupMembers', 'voice'].includes(kind) && id) return { kind: 'chat', id };
            if (kind === 'groupNew') return current.add ? { kind: 'groupMembers', id: current.add } : { kind: 'new' };
            if (kind === 'groupDetails') return { kind: 'groupNew' };
            return null;
        }
        if (['details', 'files'].includes(kind)) return { kind: 'channel', id };
        if (['members', 'pins'].includes(kind)) return { kind: 'details', id };
        if (['category', 'channelEdit'].includes(kind)) return { kind: 'organize' };
        return null;
    }
    function goUp() {
        const history = window.history.state;
        if (depth > 0 && history?.idx > (history?.biesSectionStart ?? history.idx)) navigate(-1);
        else replaceView(parentOf(view));
    }
    // Back to the list, then open `next` (after creating a group, leaving one).
    const pendingOpen = useRef(undefined);
    function resetTo(next) {
        if (depth > 0) { pendingOpen.current = next; navigate(-depth); }
        else replaceView(next);
    }
    useEffect(() => {
        if (pendingOpen.current === undefined || view) return;
        const next = pendingOpen.current;
        pendingOpen.current = undefined;
        if (next) open(next.kind, next.id);
    }, [location.key, view, open]);

    // ---------- Rooms ----------
    const room = useMemo(() => {
        if (direct) return view && ['chat', 'files', 'groupMembers', 'voice'].includes(view.kind) ? privateRooms.find((p) => p.id === view.id) || null : null;
        if (view && COMMUNITY_ROOM.includes(view.kind)) return communityRooms.find((r) => r.id === view.id) || null;
        if (!view && wide) return communityRooms[0] || null;
        return null;
    }, [direct, view, privateRooms, communityRooms, wide]);
    const chatOpen = direct ? view?.kind === 'chat' && !!room : (view?.kind === 'channel' || (!view && wide)) && !!room;

    // ---------- Connection and messages ----------
    const [messages, setMessages] = useState({});
    const [drafts, setDrafts] = useState({});
    const [status, setStatus] = useState('connecting');
    const [errors, setErrors] = useState({});
    const [sending, setSending] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const transport = useRef(null);
    const [blockedSenders, setBlockedSenders] = useState([]);
    const [replyTo, setReplyTo] = useState(null);
    const [actionFor, setActionFor] = useState(null);
    const [moderating, setModerating] = useState(null);
    const [menu, setMenu] = useState(null);
    const [toast, setToast] = useState('');
    const [linkError, setLinkError] = useState(false);
    const [groupDraft, setGroupDraft] = useState([]);
    // Whether the open conversation has earlier messages to load (FP-5).
    const [earlier, setEarlier] = useState(null);
    const [loadingEarlier, setLoadingEarlier] = useState(false);
    const { dialogs, openReport, openBlock } = useModerationDialogs({ onBlocked: ({ pubkey }) => {
        setBlockedSenders((keys) => [...keys, pubkey]);
        if (direct && view?.id === pubkey) resetTo(null);
        reloadDirectory?.().catch(() => setStatus('offline'));
    } });
    const [inboxPrefs, updateInbox] = useCommunityPreferences(ownPubkey, 'inbox');
    const patchInbox = useCallback((id, changes) => updateInbox((previous) => ({ ...previous, [id]: { ...previous[id], ...changes } })), [updateInbox]);

    useEffect(() => { hideLaunchScreen(); }, []);
    // The phone frame for an open conversation (chat.css), without :has(), which iOS 15.0–15.3 lack.
    useEffect(() => {
        if (!chatOpen) return undefined;
        document.documentElement.classList.add('lk-chat-open');
        return () => document.documentElement.classList.remove('lk-chat-open');
    }, [chatOpen]);
    useEffect(() => {
        const connection = connectChat((message) => setMessages((prior) => ({ ...prior, [message.id]: message })), setStatus,
            (list, more) => { setMessages(Object.fromEntries(list.map((item) => [item.id, item]))); setEarlier(more); });
        transport.current = connection;
        return () => connection.close();
    }, [connectChat, attempt]);
    // The open channel or conversation (FP-5): the server sends its newest messages too.
    const activeRoomId = room?.id ?? null;
    useEffect(() => { transport.current?.setRoom?.(activeRoomId); }, [activeRoomId, connectChat, attempt]);

    const sorted = useMemo(() => Object.values(messages).filter((m) => !blockedSenders.includes(m.author)).sort(byTime), [messages, blockedSenders]);
    const conversation = useMemo(() => (room ? sorted.filter((m) => m.room === room.id) : []), [sorted, room]);
    async function loadEarlier() {
        if (loadingEarlier || !room) return;
        setLoadingEarlier(true);
        try { await transport.current?.loadOlder?.(room.id); }
        catch { setToast(t('lkChat.earlierFailed')); }
        finally { setLoadingEarlier(false); }
    }
    const earlierKey = room && earlier?.room === room.id && earlier.more && conversation.length > 0
        && <div className="lk-chat-earlier"><Btn variant="secondary" disabled={loadingEarlier} onClick={loadEarlier}>
            {loadingEarlier ? t('lkChat.loadingEarlier') : t('lkChat.loadEarlier')}</Btn></div>;
    const authorOf = useAuthors(privateRooms, ownPubkey, ownName, ownAvatar);

    // ---------- Links in: ?contact= / ?group= (alerts), ?channel= (shared links) ----------
    useEffect(() => {
        const params = new URLSearchParams(search);
        if (direct) {
            const group = params.get('group'), id = params.get('contact');
            if (!group && !id) return;
            const person = privateRooms.find((p) => (group ? p.group && p.id === group : p.userId === id));
            // Consume the link so backing out or a later alert works.
            navigate(pathname, { replace: true, state: person ? { fromPage: pathname, lkChat: { kind: 'chat', id: person.id }, lkDepth: 0 } : null });
            return;
        }
        if (!categories) return;
        const id = params.get('channel');
        if (!id) return;
        const found = communityRooms.find((r) => r.id === id);
        setLinkError(!found);
        navigate(pathname, { replace: true, state: found ? { fromPage: pathname, lkChat: { kind: 'channel', id: found.id }, lkDepth: 0 } : null });
    }, [search, direct, categories, communityRooms, privateRooms, navigate, pathname]);

    // ---------- Unread ----------
    const contactId = direct && view?.kind === 'chat' ? view.id : null;
    useEffect(() => {
        if (contactId) updateInbox((prev) => (prev[contactId]?.unread ? { ...prev, [contactId]: { ...prev[contactId], unread: false } } : prev));
    }, [contactId, updateInbox]);
    useEffect(() => {
        if (!contactId) return;
        const unread = Object.values(messages).filter((m) => m.room === contactId && m.author !== ownPubkey && m.unread);
        if (!unread.length) return;
        const read = () => {
            if (document.visibilityState === 'visible') transport.current?.markDirectRead?.(unread.map((m) => m.id));
        };
        read();
        document.addEventListener('visibilitychange', read);
        return () => document.removeEventListener('visibilitychange', read);
    }, [messages, contactId, ownPubkey]);
    const alerts = useCommunityAlerts(categories && !direct ? ownPubkey : null);
    const activity = useChannelActivity({ messages, rooms: communityRooms, owner: ownPubkey, name: ownName,
        openId: !direct && chatOpen ? room.id : null, enabled: !!alerts.data && !direct, serverPrefs: alerts.data?.prefs, ready: status === 'ready' });
    const unreadCounts = useMemo(() => {
        const counts = {};
        if (direct) return counts;
        for (const m of sorted) {
            if (m.author === ownPubkey) continue;
            if (cursorOf(m) > (activity.prefs[roomKey(m.room)]?.read || '')) counts[m.room] = (counts[m.room] || 0) + 1;
        }
        return counts;
    }, [direct, sorted, ownPubkey, activity.prefs]);
    const notifiedRoom = communityRooms.find((r) => r.id === activity.notice);
    useEffect(() => {
        if (!toast) return;
        const timer = setTimeout(() => setToast(''), 4000);
        return () => clearTimeout(timer);
    }, [toast]);

    // ---------- Sending ----------
    async function sendMessage(event) {
        event.preventDefault();
        if (!room) return;
        const key = room.id;
        const original = drafts[key] ?? '';
        const content = original.trim();
        if (!content || sending || status !== 'ready') return;
        setSending(true);
        setErrors((prior) => ({ ...prior, [key]: '' }));
        try {
            const reply = replyTo?.room === room.id ? replyTo : null;
            if (direct) {
                const body = reply ? '> ' + reply.text + '\n\n' + content : content;
                if (body.length > 2500) throw new Error('Message too long');
                await transport.current.sendPrivate(room, body);
            } else await transport.current.sendCommunity(room, content, reply ? { id: reply.parent } : undefined);
            if (reply) setReplyTo(null);
            setDrafts((prior) => (prior[key] === original ? { ...prior, [key]: '' } : prior));
        } catch (error) {
            if (direct && error.status === 403) await transport.current.refresh?.();
            setErrors((prior) => ({ ...prior, [key]: t('lkChat.notSent') }));
        } finally {
            setSending(false);
        }
    }
    function startReply(message) {
        const author = authorOf(message);
        const text = (message.content || t('lkChat.attachment')).replace(/\s+/g, ' ');
        if (direct) setReplyTo({ room: room.id, name: author.name, text: (author.name + ': ' + text).slice(0, 170) });
        else setReplyTo({ room: room.id, parent: message.parent || message.id, name: author.name, text: text.slice(0, 170) });
        setActionFor(null);
        requestAnimationFrame(() => document.querySelector('.lk-composer input[type=text]')?.focus());
    }
    function markUnread() {
        patchInbox(room.id, { unread: true });
        setActionFor(null);
        resetTo(null);
    }
    const canPost = room && (direct ? canMessage(room, ownPubkey, Boolean(onFollow)) : !room.readOnly || permissions.moderate);

    // ---------- Moderation, on every message ----------
    function safety(message) {
        if (!reloadDirectory || !message || message.author === ownPubkey) return [];
        const author = authorOf(message);
        const blockTarget = author.sender?.bot ? undefined : { pubkey: message.author };
        // From Messages, the sender is reported with the message, so staff can find it.
        const target = direct ? { type: 'user', id: message.author, messageId: message.id } : { type: 'channel_message', id: message.id };
        return [
            { id: 'report', label: direct ? t('moderation.reportSender') : t('lkChat.reportMessage'), icon: Flag, report: true,
                onClick: () => openReport(target, { name: author.name, blockTarget }) },
            ...(blockTarget ? [{ id: 'block', label: t('lkChat.blockName', { name: author.name }), icon: Ban, report: true,
                onClick: () => openBlock(blockTarget, { name: author.name }) }] : []),
        ];
    }
    function messageActions(message) {
        const author = authorOf(message);
        const tiles = [];
        if (!message.attachment && message.content) tiles.push({ id: 'copy', label: t('lkChat.copyText'), icon: Copy, onClick: async () => {
            if (!await copyText(splitQuote(message.content).text)) setToast(t('lkChat.copyFailed'));
        } });
        if (author.to) tiles.push({ id: 'profile', label: t('lkChat.viewProfile'), icon: User, to: author.to });
        const commands = [];
        if (canPost) commands.push({ id: 'reply', label: t('lkChat.reply'), icon: Reply, onClick: () => startReply(message) });
        if (direct && !room.group && room.id !== ownPubkey) commands.push({ id: 'unread', label: t('lkChat.markUnread'), icon: Mail, onClick: markUnread });
        if (!direct && permissions.moderate) commands.push({ id: 'moderate', label: t('lkChat.moderate'), icon: Shield, onClick: () => setModerating(message.id) });
        return { title: t('lkChat.messageActions'), tiles, commands: [...commands, ...safety(message)] };
    }

    // An attachment's own menu (Save or share) ends with the conversation's actions.
    const menuFor = (message) => messageActions(message).commands.filter((c) => c.id !== 'unread');

    // ---------- Community menu (long press on a channel or category) ----------
    const selectedRoom = menu?.kind === 'channel' && communityRooms.find((r) => r.id === menu.id);
    const selectedCategory = menu && menu.kind !== 'channel' && categories?.find((c) => c.id === menu.id);
    const creationMenu = permissions.manage && menu?.kind === 'create';
    const menuKey = selectedRoom ? roomKey(selectedRoom.id) : selectedCategory && categoryKey(selectedCategory.id);
    function editFromMenu(action) {
        if (!permissions.manage) return;
        setMenu(null);
        if (action === 'organize') return open('organize');
        if (action === 'edit') return selectedRoom ? open('channelEdit', selectedRoom.id) : open('category', selectedCategory.id);
        if (action === 'newCategory') return open('category', null);
        if (action === 'newChannel' && selectedCategory) {
            const siblings = communityRooms.filter((r) => r.categoryId === selectedCategory.id);
            return open('channelEdit', null, { draft: { categoryId: selectedCategory.id,
                staffOnly: selectedCategory.id === 'team' || (siblings.length > 0 && siblings.every((r) => r.staffOnly)) } });
        }
        if (action === 'duplicate') {
            const usedNames = new Set([...communityRooms, ...archivedRooms].map((r) => r.name.toLowerCase()));
            const base = selectedRoom.name.slice(0, 52).trimEnd() + '-copy';
            let name = base, n = 2;
            while (usedNames.has(name.toLowerCase())) name = base + '-' + n++;
            return open('channelEdit', null, { draft: { name, icon: selectedRoom.icon, topic: selectedRoom.topic, categoryId: selectedRoom.categoryId,
                staffOnly: selectedRoom.staffOnly, readOnly: selectedRoom.readOnly } });
        }
    }
    const saved = async () => { await transport.current?.refresh(); await reloadDirectory?.(); };

    // ---------- Pages ----------
    function composer() {
        if (!room) return null;
        const key = room.id;
        if (!direct && room.readOnly && !permissions.moderate) return <p className="lk-channel-readonly"><Lock strokeWidth={STROKE} aria-hidden="true" />{t('lkChat.readOnly')}</p>;
        if (direct && !canPost) {
            if (room.group) return <div className="lk-connection-notice"><p>{room.state === 'invited' ? t('lkChat.invitedNotice')
                : room.recipients.length < 2 ? t('lkChat.waitingForFriend') : t('lkChat.groupUnavailable')}</p>
                <button type="button" className="lk-mini-action" onClick={() => open('groupMembers', room.id)}>{room.state === 'invited' ? t('lkChat.reviewInvitation') : t('lkChat.viewMembers')}</button></div>;
            return <div className="lk-connection-notice"><p>{t('lkChat.followEachOther')}</p><ConnectionAction key={room.id} contact={room} onFollow={onFollow} /></div>;
        }
        const reply = replyTo?.room === room.id && <div className="lk-quote-draft">
            <Reply strokeWidth={STROKE} aria-hidden="true" />
            <div><strong>{t('lkChat.replyingTo', { name: replyTo.name })}</strong><span>{direct ? replyTo.text.slice(replyTo.name.length + 2) : replyTo.text}</span></div>
            <button type="button" className="lk-icon" aria-label={t('lkChat.cancelReply')} onClick={() => setReplyTo(null)}><X strokeWidth={STROKE} /></button>
        </div>;
        return <PrivateComposer owner={ownPubkey} key={ownPubkey + key} attachments={Boolean(reloadDirectory)}
            label={direct ? t('lkChat.messageTo', { name: room.id === ownPubkey ? t('lkChat.notesToSelf') : room.name }) : t('lkChat.messageChannel', { name: channelName(room.name) })}
            draft={drafts[key] ?? ''} error={errors[key]} status={status} sending={sending} quote={reply}
            onChange={(value) => setDrafts((prior) => ({ ...prior, [key]: value }))} onText={sendMessage}
            onFile={(file) => (direct ? transport.current.sendPrivate(room, file.url, file) : transport.current.sendCommunity(room, file.url, undefined, file))}
            onFiles={room.group || !direct ? () => open('files', room.id) : undefined}
            onVoice={direct && room.id === ownPubkey && reloadDirectory ? () => open('voice', room.id) : undefined}
            onReconnect={() => { setStatus('connecting'); setAttempt((n) => n + 1); }} />;
    }

    function channelPage() {
        const pinned = [...conversation].reverse().find((m) => m.pinned && !m.parent);
        const report = feedbackOn ? [{ id: 'report', label: t('lk.actions.report'), icon: Flag, to: '/feedback', report: true }] : [];
        const actions = { title: channelName(room.name), context: true,
            tiles: [{ id: 'details', label: t('lkChat.channelDetails'), icon: Info, onClick: () => open('details', room.id) },
                { id: 'pins', label: t('lkChat.pinnedMessages'), icon: Pin, onClick: () => open('pins', room.id) }],
            commands: [
                ...(categories ? [{ id: 'options', label: t('lkChat.channelOptions'), icon: Settings2, onClick: () => setMenu({ kind: 'channel', id: room.id }) }] : []),
                { id: 'files', label: t('lkChat.sharedFiles'), icon: Folder, onClick: () => open('files', room.id) },
                ...report] };
        return <>
            <PageActions actions={actions} />
            <RoomFrame key={room.id} className="lk-channel-room" label={channelName(room.name)} count={conversation.length} firstId={conversation[0]?.id} lastOwn={conversation.at(-1)?.author === ownPubkey} jumpId={view?.jump}
                head={<>
                    {view && <PageBack onBack={goUp} />}
                    <h1 className="lk-title lk-room-title"><button type="button" onClick={() => open('details', room.id)} aria-haspopup="false">{channelName(room.name)}</button></h1>
                    {pinned && <button type="button" className="lk-channel-pin" onClick={() => {
                        const el = document.getElementById('post-' + pinned.id);
                        el?.scrollIntoView({ block: 'center' }); el?.focus({ preventScroll: true });
                    }} aria-label={t('lkChat.jumpToPin', { text: pinned.content })}>
                        <Pin strokeWidth={STROKE} aria-hidden="true" /><span>{pinned.content}</span>
                    </button>}
                </>}
                entry={composer()}>
                {earlierKey}
                <ChannelThread messages={conversation} authorOf={authorOf} ownPubkey={ownPubkey} jumpId={view?.jump} menuFor={menuFor}
                    onMenu={(m) => setActionFor(m.id)} onReply={canPost ? startReply : undefined}
                    onJump={(id) => { const el = document.getElementById('post-' + id); el?.scrollIntoView({ block: 'center' }); el?.focus({ preventScroll: true }); }} />
                {status === 'ready' && !conversation.length && (canPost
                    ? <Empty icon={MessageCircle} title={t('lkChat.startTheConversation')}>{t('lkChat.firstPost', { name: channelName(room.name) })}</Empty>
                    : <Empty icon={MessageCircle} title={t('lkChat.noPosts')} />)}
                {status === 'connecting' && !conversation.length && <p className="lk-chat-status" role="status">{t('lkChat.connecting')}</p>}
            </RoomFrame>
        </>;
    }

    function chatPage() {
        const notes = room.id === ownPubkey;
        const group = !!room.group;
        const canCall = Boolean(onCreateGroup) && !group && !notes && canMessage(room, ownPubkey, true);
        const members = group ? room.participants.filter((p) => p.state !== 'left').length : 0;
        let actions = null;
        if (group) actions = { title: room.name, context: true,
            tiles: [{ id: 'members', label: t('lkChat.members'), icon: Users, onClick: () => open('groupMembers', room.id) },
                { id: 'files', label: t('lkChat.sharedFiles'), icon: Folder, onClick: () => open('files', room.id) }],
            commands: [{ id: 'report', label: t('lkChat.reportGroup'), icon: Flag, report: true, onClick: () => openReport({ type: 'group', id: room.id }, { name: room.name }) }] };
        else if (!notes) actions = { title: room.name, context: true,
            tiles: [...(room.userId ? [{ id: 'profile', label: t('lkChat.viewProfile'), icon: User, to: '/builder/' + room.userId }] : []),
                { id: 'files', label: t('lkChat.sharedFiles'), icon: Folder, onClick: () => open('files', room.id) }],
            commands: [
                ...(canCall ? [{ id: 'call', label: t('lkChat.callName', { name: room.name }), icon: Phone, onClick: call }] : []),
                ...(reloadDirectory ? [{ id: 'report', label: t('lkChat.reportMember'), icon: Flag, report: true, onClick: () => openReport({ type: 'user', id: room.id }, { name: room.name, blockTarget: room.bot ? undefined : { pubkey: room.id } }) },
                    ...(room.bot ? [] : [{ id: 'block', label: t('lkChat.blockName', { name: room.name }), icon: Ban, report: true, onClick: () => openBlock({ pubkey: room.id }, { name: room.name }) }])] : [])] };
        function call() {
            window.dispatchEvent(new CustomEvent('bies:start-audio-call', { detail: { peer: room.id, name: room.name, avatar: room.avatar } }));
        }
        const head = notes ? <>
            <PageBack onBack={goUp} />
            <h1 className="lk-title">{t('lkChat.notesToSelf')}</h1>
            <p className="lk-lede">{t('lkChat.personalConversation')}</p>
            <div className="lk-actions"><button type="button" className="lk-mini-action" onClick={() => open('files', room.id)}><Paperclip strokeWidth={STROKE} aria-hidden="true" />{t('lkChat.files')}</button></div>
        </> : group ? <>
            <PageBack onBack={goUp} />
            <h1 className="lk-title lk-room-title"><button type="button" onClick={() => open('groupMembers', room.id)}>{room.name}</button></h1>
            <p className="lk-room-subtitle">{t('lkChat.groupSubtitle', { count: members })}</p>
        </> : <>
            <PageBack onBack={goUp} />
            <div className="lk-dm-heading">
                <h1 className="lk-title lk-room-title">{room.userId
                    ? <button type="button" onClick={() => navigate('/builder/' + room.userId)}><Face name={room.name} src={room.avatar} />{room.name}</button>
                    : <span><Face name={room.name} src={room.avatar} />{room.name}</span>}</h1>
                {canCall && <button type="button" className="lk-dm-call" aria-label={t('lkChat.callName', { name: room.name })} title={t('lkChat.callName', { name: room.name })} onClick={call}>
                    <Phone strokeWidth={STROKE} aria-hidden="true" /></button>}
            </div>
        </>;
        return <>
            <PageActions actions={actions} />
            <RoomFrame key={room.id} className={'lk-dm-room' + (group ? ' lk-group-room' : '')} label={notes ? t('lkChat.notesToSelf') : room.name} count={conversation.length} firstId={conversation[0]?.id} lastOwn={conversation.at(-1)?.author === ownPubkey}
                head={head} entry={composer()}>
                {earlierKey}
                <DirectThread messages={conversation} authorOf={authorOf} notes={notes} group={group} ownPubkey={ownPubkey} menuFor={menuFor}
                    onMenu={(m) => setActionFor(m.id)} onReply={canPost ? startReply : undefined} onMarkUnread={!group && !notes ? markUnread : undefined} />
                {status === 'ready' && !conversation.length && canPost && <Empty icon={MessageCircle} title={notes ? t('lkChat.notesEmpty') : t('lkChat.sayHello', { name: room.name })} />}
                {status === 'connecting' && !conversation.length && <p className="lk-chat-status" role="status">{t('lkChat.connecting')}</p>}
            </RoomFrame>
        </>;
    }

    const friends = useMemo(() => privateRooms.filter((p) => !p.group && p.id !== ownPubkey && canMessage(p, ownPubkey, Boolean(onFollow)))
        .sort((a, b) => a.name.localeCompare(b.name)), [privateRooms, ownPubkey, onFollow]);
    const frequent = useMemo(() => {
        const latest = new Map();
        for (const m of sorted) latest.set(m.room, m.time);
        return friends.filter((p) => latest.has(p.id) || inboxSummary?.[p.id]?.time)
            .sort((a, b) => (latest.get(b.id) || inboxSummary?.[b.id]?.time || 0) - (latest.get(a.id) || inboxSummary?.[a.id]?.time || 0)).slice(0, 4);
    }, [friends, sorted, inboxSummary]);

    function messagesPage() {
        const kind = view?.kind;
        if (kind === 'new') return <ContactPicker title={t('lkChat.newMessage')} contacts={friends} frequent={frequent} onBack={goUp}
            onChoose={(person) => replaceView({ kind: 'chat', id: person.id })} onNewGroup={onCreateGroup ? () => { setGroupDraft([]); open('groupNew'); } : undefined} />;
        if (kind === 'groupNew') {
            const adding = view.add && privateRooms.find((p) => p.id === view.add);
            const eligible = friends.filter((p) => p.following && p.followsYou && !adding?.participants.some((m) => m.id === p.id));
            return <ContactPicker multiple title={t('lkChat.addMembers')} contacts={eligible} frequent={frequent.filter((p) => eligible.includes(p))}
                selected={groupDraft} onBack={goUp} nextLabel={adding ? t('lkChat.invite') : undefined}
                onToggle={(id) => setGroupDraft((old) => (old.includes(id) ? old.filter((k) => k !== id) : [...old, id]))}
                onNext={async () => {
                    if (!adding) return open('groupDetails');
                    try { await onMembership(adding, 'invite', { friends: groupDraft }); setGroupDraft([]); goUp(); }
                    catch (e) { setToast(e.message || t('lkChat.groupFailed')); }
                }} />;
        }
        if (kind === 'groupDetails') return <NewGroup members={groupDraft.map((id) => privateRooms.find((p) => p.id === id)).filter(Boolean)}
            onBack={goUp} onChoose={goUp} onCreate={async (name) => {
                const nonce = crypto.randomUUID();
                const id = await onCreateGroup({ nonce, name, friends: groupDraft });
                setGroupDraft([]);
                resetTo({ kind: 'chat', id });
            }} />;
        if (kind === 'groupMembers' && room?.group) return <GroupMembers group={room} people={privateRooms} ownPubkey={ownPubkey} onBack={goUp}
            onMembership={onMembership} onAdd={() => { setGroupDraft([]); open('groupNew', null, { add: room.id }); }} onFiles={() => open('files', room.id)}
            onReport={() => openReport({ type: 'group', id: room.id }, { name: room.name })} onLeft={() => resetTo(null)} />;
        if (kind === 'files' && room) return <SharedFiles items={conversation.filter((m) => m.attachment)} authorOf={authorOf} ownPubkey={ownPubkey} onBack={goUp}
            menuFor={(m) => menuFor(m).filter((c) => c.id !== 'reply')} />;
        if (kind === 'voice' && room && canPost) return <VoiceNote owner={ownPubkey} status={status} onBack={goUp}
            onSend={(file) => transport.current.sendPrivate(room, file.url, file)} />;
        if (kind === 'chat' && room) return chatPage();
        return null;
    }

    function communityPage() {
        const kind = view?.kind;
        if (kind === 'organize' && permissions.manage) return <OrganizeChannels categories={categories || []} rooms={communityRooms} archivedRooms={archivedRooms} onBack={goUp} onSaved={saved}
            onEditCategory={(c) => open('category', c.id)} onEditChannel={(r) => open('channelEdit', r.id)}
            onNewCategory={() => open('category', null)} onNewChannel={() => open('channelEdit', null, { draft: { categoryId: categories?.[0]?.id } })} />;
        if (kind === 'category' && permissions.manage) {
            const category = view.id ? categories?.find((c) => c.id === view.id) : null;
            if (view.id && !category) return null;
            return <CategoryForm key={view.id || 'new'} category={category} onSaved={saved} onDone={goUp} onBack={goUp} />;
        }
        if (kind === 'channelEdit' && permissions.manage) {
            const channel = view.id ? [...communityRooms, ...archivedRooms].find((r) => r.id === view.id) : view.draft || {};
            if (view.id && !channel) return null;
            return <ChannelForm key={view.id || 'new'} channel={channel} categories={categories || []} rooms={communityRooms} archivedRooms={archivedRooms}
                onSaved={saved} onDone={goUp} onBack={goUp} />;
        }
        if (!room) return null;
        if (kind === 'details') return <ChannelDetails room={room} canManage={permissions.manage} onBack={goUp}
            onPins={() => open('pins', room.id)} onMembers={() => open('members', room.id)} onEdit={() => open('channelEdit', room.id)} />;
        if (kind === 'members') return <ChannelMembers room={room} people={privateRooms} ownPubkey={ownPubkey} onBack={goUp} />;
        if (kind === 'pins') return <ChannelPins room={room} onBack={goUp} onJump={(id) => open('channel', room.id, { jump: id })} />;
        if (kind === 'files') return <SharedFiles items={conversation.filter((m) => m.attachment)} authorOf={authorOf} ownPubkey={ownPubkey} onBack={goUp}
            menuFor={(m) => menuFor(m).filter((c) => c.id !== 'reply')} />;
        return channelPage();
    }

    const listPage = direct
        ? <Inbox messages={sorted} privateRooms={privateRooms} ownPubkey={ownPubkey} prefs={inboxPrefs} onPatch={patchInbox} summary={inboxSummary}
            notice={notice} onFollow={onFollow} onNew={() => open('new')} onOpen={(contact) => open('chat', contact.id)}
            onRead={async (id, ids) => {
                try {
                    if (!onReadRoom) return await transport.current?.markDirectRead?.(ids);
                    await onReadRoom(id);
                    await transport.current?.refresh();
                    return true;
                } catch { return false; }
            }} />
        : <CommunityHome categories={categories} rooms={communityRooms} prefs={activity.prefs} unread={unreadCounts} canManage={!!categories && permissions.manage}
            onOpen={(r) => { activity.setNotice(null); setLinkError(false); open('channel', r.id); }}
            onMenu={categories ? (kind, id) => setMenu({ kind, id }) : undefined} onOrganize={() => open('organize')}
            status={linkError && <p className="lk-chat-status" role="alert">{t('lkChat.channelUnavailable')} <button type="button" onClick={() => setLinkError(false)}>{t('lkChat.dismiss')}</button></p>} />;
    const page = direct ? messagesPage() : communityPage();
    const placeholder = <div className="lk-chat-placeholder"><Empty icon={MessageCircle} title={direct ? t('lkChat.chooseConversation') : t('lkChat.noChannels')} /></div>;
    // A page that's gone (a channel removed, a group left): back to the list.
    const lost = view && !page && !(view.kind === 'chat' && status === 'connecting');
    useEffect(() => { if (lost) replaceView(null); }, [lost]);

    const message = actionFor && conversation.find((m) => m.id === actionFor);
    const moderated = moderating && conversation.find((m) => m.id === moderating);
    return <div className={'lk-chat ' + (direct ? 'lk-chat-direct' : 'lk-chat-community') + (view ? ' lk-chat-paged' : '') + (chatOpen ? ' lk-chat-live' : '')}>
        {dialogs}
        {(wide || !view) && <div className="lk-chat-list">{listPage}</div>}
        {(wide || view) && <div className="lk-chat-main">{page || (wide ? placeholder : null)}</div>}
        {message && <MoreSheet actions={messageActions(message)} onClose={() => setActionFor(null)} />}
        {moderated && permissions.moderate && room && <ModerateMessage key={moderated.id} room={room} message={moderated}
            onSaved={() => transport.current.refresh()} onClose={() => setModerating(null)} />}
        {(creationMenu || menuKey) && <CommunityMenu key={creationMenu ? 'create' : menuKey} creationOnly={creationMenu} channel={selectedRoom} category={selectedCategory}
            entry={activity.prefs[menuKey] || {}} canManage={permissions.manage} onClose={() => setMenu(null)} onEdit={editFromMenu}
            alertsReady={!!alerts.data && !alerts.busy} alertError={alerts.error} onChange={async (patch) => {
                if ('alerts' in patch || 'muted' in patch) return alerts.save(menuKey, patch);
                activity.update((p) => ({ ...p, [menuKey]: { ...p[menuKey], ...patch } }));
                return true;
            }}
            onRead={() => { activity.markRead(selectedRoom ? [selectedRoom.id] : communityRooms.filter((r) => r.categoryId === selectedCategory.id).map((r) => r.id)); setMenu(null); }} />}
        {(toast || notifiedRoom) && <button type="button" className="lk-chat-toast" role="status"
            onClick={() => { if (notifiedRoom && !toast) { activity.setNotice(null); open('channel', notifiedRoom.id); } else setToast(''); }}>
            {toast || t('lkChat.newActivity', { name: channelName(notifiedRoom.name) })}</button>}
    </div>;
}
