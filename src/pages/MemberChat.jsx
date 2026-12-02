import { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, X } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { communityApi, profilesApi } from '../services/api';
import { createPoll, temporaryFailure } from '../utils/recoveringPoll';
import { memberTransport } from '../services/memberChat';
import { isPlaceholderName, withPreviewProfile } from '../utils/profileComplete';
import { Btn, STROKE } from '../design/kit';
import ChatView from '../components/community/ChatView';

const directView = { view: 'direct', groups: '1' };

// Bump the revision when the encryption disclosure changes.
const noticeRevision = '1';
const seenNotices = new Set();

/** Once per device: how a BIES email account's messages are encrypted. */
function EncryptionNotice({ memberId }) {
    const { t } = useTranslation();
    const key = 'bies.encryption-notice.' + memberId;
    const [visible, setVisible] = useState(() => {
        if (seenNotices.has(key)) return false;
        try { return localStorage.getItem(key) !== noticeRevision; }
        catch { return true; }
    });
    useEffect(() => {
        if (!visible) return;
        seenNotices.add(key);
        try { localStorage.setItem(key, noticeRevision); } catch { /* Session memory still applies. */ }
    }, [key, visible]);
    return visible && <div className="lk-chat-notice">
        <Lock strokeWidth={STROKE} aria-hidden="true" />
        <span>{t('lkChat.encryptionNotice')}</span>
        <button type="button" aria-label={t('lkChat.dismissNotice')} onClick={() => setVisible(false)}><X strokeWidth={STROKE} aria-hidden="true" /></button>
    </div>;
}

function MemberConversation({ user, direct, previewProfile }) {
    const { t } = useTranslation();
    const [roster,setRoster]=useState(null);
    const [error,setError]=useState(false);
    const retry = useRef(null);
    const view = direct ? directView : undefined;
    useEffect(()=>{
        let live=true, loaded=false;
        const poll=createPoll(async () => {
            if (document.hidden || loaded) return null;
            try {
                const rooms=await communityApi.read('rooms', view);
                if (live) { loaded=true; setRoster(rooms); setError(null); }
            } catch (problem) {
                if (live) setError(temporaryFailure(problem) ? 'reconnecting' : 'failed');
                throw problem;
            }
            return null;
        });
        const wake=()=>{ if (!document.hidden && !loaded) poll.wake(); };
        retry.current=wake;
        wake();
        window.addEventListener('online',wake);
        document.addEventListener('visibilitychange',wake);
        return ()=>{
            live=false; retry.current=null; poll.close();
            window.removeEventListener('online',wake);
            document.removeEventListener('visibilitychange',wake);
        };
    },[view]);
    const updateDirectory=useCallback(directory=>setRoster(previous=>previous ? {...previous,...directory} : previous),[]);
    const reload=useCallback(async()=>setRoster(await communityApi.read('rooms', view)),[view]);
    async function followMember(person) {
        try {
            await profilesApi.follow(person.userId);
        } catch (error) {
            if (error.status !== 409) throw error;
        }
        await reload();
    }
    async function createGroup(body) {
        const result = await communityApi.write('groups', body);
        await reload();
        return result.id;
    }
    async function changeMembership(group, action, data) {
        await communityApi.write('groups/'+group.id+'/'+(data ? action : 'membership'), data || { action });
        await reload();
        window.dispatchEvent(new Event('bies:direct-message'));
        window.dispatchEvent(new Event('bies:notifications-changed'));
    }
    const connect=useCallback((...args)=>memberTransport(user,direct,updateDirectory,...args),[user,direct,updateDirectory]);
    if(error) return <div className="lk-page lk-chat-loading"><p className="lk-chat-status" role="alert">
        {error === 'reconnecting' ? t('lkChat.reconnecting') : t('lkChat.loadFailed')}</p>
        <Btn variant="secondary" onClick={()=>retry.current?.()}>{t('lkChat.retry')}</Btn></div>;
    if(!roster) return <div className="lk-page lk-chat-loading"><p className="lk-chat-status" role="status">{t('lkChat.loading')}</p></div>;
    const me = withPreviewProfile(user.profile, previewProfile);
    const ownName = isPlaceholderName(me?.name) ? t('lkChat.you') : me.name;
    // The viewer's own entry keeps their name; only the inbox calls it Notes to self.
    const people = roster.people.map(person => person.id === user.nostrPubkey ? { ...person, name: ownName, avatar: me?.avatar || person.avatar } : person);
    return <div className="member-chat">
        <ChatView categories={roster.categories} archivedRooms={roster.archivedRooms} permissions={roster.permissions} reloadDirectory={reload}
            communityRooms={roster.rooms} privateRooms={direct ? [...people,...(roster.groups || [])] : people} inboxSummary={roster.inbox}
            onReadRoom={async room=>{await communityApi.write('inbox/read',{room}); window.dispatchEvent(new Event('bies:notifications-changed'));}}
            onCreateGroup={direct ? createGroup : undefined} onMembership={changeMembership} onFollow={direct ? followMember : undefined}
            ownPubkey={user.nostrPubkey} ownName={ownName} ownAvatar={me?.avatar} connectChat={connect}
            notice={direct && user.hostedKey ? <EncryptionNotice memberId={user.id}/> : null}/>
    </div>;
}
export default function MemberChat() {
    const { user, previewProfile } = useAuth();
    const {pathname}=useLocation();
    return <MemberConversation key={user.id+pathname} user={user} previewProfile={previewProfile} direct={pathname==='/messages'}/>;
}
