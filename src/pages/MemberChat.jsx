import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { communityApi, profilesApi } from '../services/api';
import { createPoll, temporaryFailure } from '../utils/recoveringPoll';
import { memberTransport } from '../services/memberChat';
import { isPlaceholderName, withPreviewProfile } from '../utils/profileComplete';
import './VisitorPages.css';
import ChatView from '../components/community/ChatView';

const directView = { view: 'direct', groups: '1' };

// Bump the revision when the encryption disclosure changes.
const noticeRevision = '1';
const seenNotices = new Set();

function EncryptionNotice({ memberId }) {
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
    return visible && <div className="member-chat-notice">
        <span>Your BIES email account uses BIES-managed message encryption.</span>
        <button type="button" aria-label="Dismiss encryption notice" onClick={() => setVisible(false)}><X size={17}/></button>
    </div>;
}

function ChatViewport({ children }) {
    const ref = useRef(null);
    useLayoutEffect(() => {
        const el = ref.current;
        // The member app bar (design/AppChrome.jsx) is see-through: the chat
        // starts where its pages do, 13px under it (--lk-page-top).
        const appBar = document.querySelector('.lk-appbar');
        const header = appBar || document.querySelector('.navbar');
        const nav = document.querySelector('.mobile-bottom-nav');
        const viewport = window.visualViewport;
        function resize() {
            const top = Math.max((header?.getBoundingClientRect().bottom || 0) + (appBar ? 13 : 0), viewport?.offsetTop || 0);
            const bottom = Math.min((viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight),
                nav?.getClientRects().length ? nav.getBoundingClientRect().top : Infinity);
            el.style.setProperty('--chat-top', top + 'px');
            el.style.setProperty('--chat-height', Math.max(0, bottom - top) + 'px');
        }
        const observer = new ResizeObserver(resize);
        if (header) observer.observe(header);
        if (nav) observer.observe(nav);
        viewport?.addEventListener('resize', resize);
        viewport?.addEventListener('scroll', resize);
        window.addEventListener('resize', resize);
        resize();
        return () => {
            observer.disconnect();
            viewport?.removeEventListener('resize', resize);
            viewport?.removeEventListener('scroll', resize);
            window.removeEventListener('resize', resize);
        };
    }, []);
    return <div ref={ref} className="member-chat">{children}</div>;
}

function MemberConversation({ user, direct, previewProfile }) {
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
                if (live) setError(temporaryFailure(problem)
                    ? 'Conversations are temporarily unavailable. Reconnecting…'
                    : 'Could not open these conversations.');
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
    if(error) return <main className="visitor-page"><p role="alert">{error}</p><button onClick={()=>retry.current?.()}>Retry</button></main>;
    if(!roster) return <main className="visitor-page" role="status">Loading conversations…</main>;
    const me = withPreviewProfile(user.profile, previewProfile);
    const ownName = isPlaceholderName(me?.name) ? 'You' : me.name;
    const people = roster.people.map(person => person.id === user.nostrPubkey
        ? { ...person, name: direct ? 'Notes to self' : ownName, avatar: me?.avatar || person.avatar }
        : person);
    return <ChatViewport>
        {direct && user.hostedKey && <EncryptionNotice memberId={user.id}/>}
        <ChatView categories={roster.categories} archivedRooms={roster.archivedRooms} permissions={roster.permissions} reloadDirectory={reload} communityRooms={roster.rooms} privateRooms={direct ? [...people,...(roster.groups || [])] : people} inboxSummary={roster.inbox} onReadRoom={async room=>{await communityApi.write('inbox/read',{room}); window.dispatchEvent(new Event('bies:notifications-changed'));}} onCreateGroup={direct ? createGroup : undefined} onMembership={changeMembership} onFollow={direct ? followMember : undefined} ownPubkey={user.nostrPubkey} ownName={ownName} ownAvatar={me?.avatar} connectChat={connect}/>
    </ChatViewport>;
}
export default function MemberChat() {
    const { user, previewProfile } = useAuth();
    const {pathname}=useLocation();
    return <MemberConversation key={user.id+pathname} user={user} previewProfile={previewProfile} direct={pathname==='/messages'}/>;
}
