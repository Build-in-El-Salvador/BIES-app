import { useCommunityAlerts } from './useCommunityAlerts';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Briefcase, BellOff, CalendarDays, ChevronDown, ChevronRight, Hammer, Hash, Lock, MoreHorizontal, Pin, MessageCircle, MessagesSquare, Copy, Mail, Users, Send, Sprout, X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import Avatar from './ChatAvatar';
import { AttachmentMessage, PrivateComposer } from './PrivateMedia';
import { Phone } from 'lucide-react';
import PrivateGroupSheet from './PrivateGroupSheet';
import Inbox, { canMessage, ConnectionAction } from './Inbox';
import ModerationSheet from '../moderation/ModerationSheet';
import { copyText } from '../../utils/clipboard';
import CommunityMenu from './CommunityMenu';
import { categoryKey, roomKey, useChannelActivity, useCommunityPreferences } from './communityPreferences';
import ManageChannels from './ManageChannels';
import { PinnedMessages, ModerateMessage } from './ChannelMessages';
import { hideLaunchScreen } from '../../utils/launchScreen';
import { previewImage } from '../../services/privateAttachment';
import { useChatHold } from './useChatHold';
import '../../pilots/chat/chat.css';

const channelGroups = [
    { name: 'General', ids: ['introductions', 'events'] },
    { name: 'Topics', ids: ['business', 'farms', 'building-projects'] },
    { name: 'Team', ids: ['staff'] },
];
const byTime = (a, b) => a.time - b.time || a.id.localeCompare(b.id);
const timeOf = (time) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function ChannelIcon({ room }) {
    const Icon = { introductions: MessagesSquare, events: CalendarDays, business: Briefcase,
        farms: Sprout, 'building-projects': Hammer, staff: Lock }[room.id] || (room.staffOnly ? Lock : Hash);
    return <Icon size={19} aria-hidden="true" />;
}

function ChannelButton({ onSettings, onClick, children, ...props }) {
    const hold = useChatHold(onSettings);
    return <button {...props} {...hold} type="button" onClick={onClick}
        aria-keyshortcuts={onSettings ? 'Shift+F10' : undefined}>{children}</button>;
}

function CreationSpace({ category, onMenu }) {
    const open = () => onMenu('create', category?.id);
    return <ChannelButton className="channel-creation-space" onSettings={open}
        aria-label={category ? 'Creation options for '+category.name : 'Community creation options'}
        aria-haspopup="dialog" onClick={event => { if (event.detail === 0) open(); }} />;
}

function ChannelList({active,onChoose,communityRooms,ownName,ownAvatar,categories,onMenu,canManage,prefs,latest}) {
    const [collapsed,setCollapsed]=useState({});
    const groups=categories ? categories.map(category=>({key:categoryKey(category.id),name:category.name,category,
        rooms:communityRooms.filter(room=>room.categoryId===category.id).sort((a,b)=>
            Number(!!prefs[roomKey(b.id)]?.pinned)-Number(!!prefs[roomKey(a.id)]?.pinned))}))
        : channelGroups.map(group=>({...group,key:group.name,rooms:group.ids.map(id=>communityRooms.find(r=>r.id===id)).filter(Boolean)}));
    const favorites=communityRooms.filter(room=>prefs[roomKey(room.id)]?.favorite);
    if (categories && favorites.length) groups.unshift({key:'favorites',name:'Favorites',rooms:favorites});
    return <aside className="pilot-channel-list" aria-label="Channels">
        <h1>BIES Community</h1>
        <div className={canManage ? "pilot-channel-groups can-create" : "pilot-channel-groups"}>
            {canManage && !groups.length && <CreationSpace onMenu={onMenu}/>}
            {groups.filter(group=>group.rooms.length || (canManage && group.category)).map(group=>{
                const closed=!!collapsed[group.key];
                return <React.Fragment key={group.key}><section>
                    <h2>{categories ? <ChannelButton className="community-category-title" aria-label={group.name+' category'} aria-expanded={!closed}
                        onClick={()=>setCollapsed(prior=>({...prior,[group.key]:!closed}))}
                        onSettings={group.category ? ()=>onMenu('category',group.category.id) : undefined}>
                        {group.name}{prefs[group.key]?.muted && <BellOff size={14} aria-label="Muted"/>}{closed?<ChevronRight size={14}/>:<ChevronDown size={14}/>}
                    </ChannelButton> : group.name}</h2>
                    {!closed && group.rooms.map(room=>{
                        const entry=prefs[roomKey(room.id)] || {};
                        const muted=entry.muted || prefs[categoryKey(room.categoryId)]?.muted;
                        const unread=!muted && latest[room.id]>(entry.read || '');
                        return <ChannelButton key={room.id} aria-label={room.name} aria-current={active?.id===room.id?'true':undefined}
                            onClick={()=>onChoose(room)} onSettings={onMenu && (()=>onMenu('channel',room.id))}>
                            <span className={'channel-icon channel-'+room.id}><ChannelIcon room={room}/></span>
                            <span className="channel-label">{room.name.replace(/-/g,' ')}</span>
                            {unread && <span className="community-unread" aria-label="Unread messages"/>}
                            {muted && <BellOff size={14} aria-label="Muted"/>}{entry.pinned && <Pin size={13} aria-label="Pinned channel"/>}
                            <ChevronRight className="channel-chevron" size={17}/>
                        </ChannelButton>;
                    })}
                </section>
                    {canManage && <CreationSpace category={group.category} onMenu={onMenu}/>}
                </React.Fragment>;
            })}
        </div>
        <div className="pilot-channel-account"><Avatar name={ownName} src={ownAvatar}/><strong>{ownName}</strong></div>
    </aside>;
}

function Timeline({ label, messages, onThread, replies, direct, status, empty, ownPubkey, ownName, ownAvatar, onModerate, people, onMessageMenu, onMarkUnread, group }) {
    const ref = useRef(null);
    useEffect(() => {
        const element = ref.current;
        if (element) element.scrollTop = element.scrollHeight;
    }, [label, messages.length]);
    return <div className={`pilot-timeline${direct ? ' pilot-timeline-dm' : ''}`} ref={ref} role="log" aria-label={label}>
        {messages.map((message) => {
            const own = message.author === ownPubkey;
            const sender = people?.find(person => person.id === message.author);
            const name = (own && ownName) || sender?.name || message.name;
            const avatar = (own && ownAvatar) || sender?.avatar;
            const photo = message.attachment && previewImage(message.attachment.type);
            const time = <time>{timeOf(message.time)}</time>;
            const media = message.attachment && <div className={`pilot-bubble dm-media-bubble${photo ? ' dm-photo-bubble' : ''}`}>
                {direct && group && !own && !photo && <span className="dm-sender">{name}</span>}
                <AttachmentMessage owner={ownPubkey} key={ownPubkey+message.attachment.id} message={message} name={name} avatar={avatar}
                    button={ChannelButton} onMarkUnread={onMarkUnread}/>
                {photo ? <div className="dm-photo-footer">
                    {group && !own && <span className="dm-sender">{name}</span>}{time}
                </div> : direct && time}
            </div>;
            if (direct && media) return <div className={'pilot-dm-row'+(own?' pilot-dm-own':'')} key={message.id}>{media}</div>;
            if (direct) return <div className={`pilot-dm-row${own ? ' pilot-dm-own' : ''}`} key={message.id}>
                <ChannelButton className="pilot-bubble" aria-haspopup="dialog" onSettings={()=>onMessageMenu(message)} onClick={e=>{if(e.detail===0)onMessageMenu(message);}}>
                    <span className={group && !own ? 'dm-sender' : 'sr-only'}>{message.name}: </span><span className="dm-text">{message.content}</span>{time}
                </ChannelButton>
            </div>;
            const count = replies?.get(message.id) ?? 0;
            return <article className="pilot-post" key={message.id}>
                <Avatar name={name} src={avatar} />
                <div className="pilot-post-text">
                    <div className="pilot-post-meta"><strong>{name}{sender?.bot ? ' · Bot' : ''}</strong>{!photo && time}
                        {message.pinned && <Pin size={13} aria-label="Pinned"/>}
                        {onModerate && <button type="button" className="chat-post-actions" aria-label="Message actions" onClick={()=>onModerate(message.id)}><MoreHorizontal size={18}/></button>}
                    </div>
                    {media || <p className="pilot-bubble">{message.content}</p>}
                    {onThread && <button type="button" className="pilot-thread-link" onClick={() => onThread(message)}><MessageCircle size={15} />{count ? `${count} ${count === 1 ? 'reply' : 'replies'}` : 'Reply'}</button>}
                </div>
            </article>;
        })}
        {status === 'ready' && messages.length === 0 && empty && <p className="pilot-empty">{empty}</p>}
        {status === 'connecting' && messages.length === 0 && <p className="pilot-empty" role="status">Connecting to chat…</p>}
    </div>;
}

function Composer({ label, draft, onChange, onSend, status, error, sending, onReconnect }) {
    return <>
        {status === 'offline' && <div className="pilot-status" role="status">Chat is offline. <button type="button" onClick={onReconnect}>Reconnect</button></div>}
        {error && <p className="pilot-status" role="alert">{error}</p>}
        <form className="pilot-composer" onSubmit={onSend}>
            <input type="text" aria-label={label} maxLength={2500} placeholder={label} value={draft} onChange={(event) => onChange(event.target.value)} />
            <button className="btn btn-primary" type="submit" aria-label="Send message" disabled={!draft.trim() || status !== 'ready' || sending}><Send size={19} /></button>
        </form>
    </>;
}

export default function ChatView({ communityRooms, privateRooms, ownPubkey, ownName = 'You', ownAvatar, onFollow, inboxSummary, onReadRoom, onCreateGroup, onMembership, connectChat, categories, archivedRooms = [], permissions = {}, reloadDirectory }) {
    const { pathname, search, state } = useLocation();
    const navigate = useNavigate();
    const direct = pathname === '/messages';
    const [selectedId, selectChannel] = useState(communityRooms[0]?.id);
    const channel = communityRooms.find(r=>r.id===selectedId) || communityRooms[0];
    const [manage, setManage] = useState(null);
    const [menu, setMenu] = useState(null);
    const [linkError,setLinkError]=useState(false);
    const selectedRoom=menu?.kind==='channel' && communityRooms.find(r=>r.id===menu.id);
    const selectedCategory=menu && menu.kind!=='channel' && categories?.find(c=>c.id===menu.id);
    const creationMenu=permissions.manage && menu?.kind==='create';
    const menuKey=selectedRoom ? roomKey(selectedRoom.id) : selectedCategory && categoryKey(selectedCategory.id);
    const [pins, setPins] = useState(null);
    const [actionId, setActionId] = useState(null);
    const [contactId, setContact] = useState(null);
    const contact = privateRooms.find(person => person.id === contactId);
    const [inboxPrefs, updateInbox] = useCommunityPreferences(ownPubkey, 'inbox');
    const [groupSheet,setGroupSheet]=useState(null);
    const sheetGroup=privateRooms.find(r=>r.group && r.id===groupSheet);
    const [bubble, setBubble] = useState(null);
    const [copyFailed, setCopyFailed] = useState(false);
    function patchInbox(id, changes) {
        updateInbox(previous => ({...previous, [id]:{...previous[id], ...changes}}));
    }
    useEffect(()=>{
        if (direct && contactId) updateInbox(prev=>prev[contactId]?.unread
            ? {...prev,[contactId]:{...prev[contactId],unread:false}} : prev);
    },[direct,contactId,updateInbox]);
    const [channelOpen, setChannelOpen] = useState(false);
    const [threadId, setThreadId] = useState(null);
    const setThread = item => setThreadId(item?.id || null);
    const [messages, setMessages] = useState({});
    const [drafts, setDrafts] = useState({});
    const [status, setStatus] = useState('connecting');
    const [errors, setErrors] = useState({});
    const [sending, setSending] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const transport = useRef(null);
    const room = direct ? contact : channel;
    const viewingRoom=!direct && channel && (channelOpen || window.matchMedia('(min-width:769px)').matches);
    const alerts=useCommunityAlerts(categories && !direct ? ownPubkey : null);
    const activity=useChannelActivity({messages,rooms:communityRooms,owner:ownPubkey,name:ownName,
        openId:viewingRoom ? channel.id : null,enabled:!!alerts.data && !direct,serverPrefs:alerts.data?.prefs,ready:status==='ready'});
    const notifiedRoom=communityRooms.find(r=>r.id===activity.notice);
    const sorted = Object.values(messages).sort(byTime);
    const conversation = sorted.filter((message) => message.room === room?.id);
    const thread = conversation.find(m=>m.id===threadId);
    const actionMessage = conversation.find(m=>m.id===actionId);
    const roots = conversation.filter((message) => !message.parent);
    const replies = new Map();
    for (const message of conversation) {
        if (message.parent) replies.set(message.parent, (replies.get(message.parent) ?? 0) + 1);
    }

    useEffect(() => { hideLaunchScreen(); }, []);
    useEffect(() => {
        const connection = connectChat((message) => setMessages((prior) => ({ ...prior, [message.id]: message })), setStatus,
            (list) => setMessages(Object.fromEntries(list.map(item => [item.id, item]))));
        transport.current = connection;
        return () => connection.close();
    }, [connectChat, attempt]);
    useEffect(() => {
        setThread(null);
        setChannelOpen(false);
        setContact(state?.pubkey ?? null);
    }, [pathname, state?.pubkey]);
    useEffect(() => {
        if (!direct) return;
        const params = new URLSearchParams(search);
        const group = params.get('group'), id = params.get('contact');
        if (!group && !id) return;
        const person = privateRooms.find(p => group ? p.group && p.id===group : p.userId===id);
        // Consume the link so backing out or tapping a later alert works.
        navigate(pathname, { replace:true, state:{ pubkey:person?.id ?? null } });
        setContact(person?.id ?? null);
    }, [direct, search, privateRooms, navigate, pathname]);

    useEffect(() => {
        if (!direct || !contactId) return;
        const unread = Object.values(messages).filter(m => m.room === contactId && m.author !== ownPubkey && m.unread);
        if (!unread.length) return;
        const read = () => {
            if (document.visibilityState === 'visible') transport.current?.markDirectRead?.(unread.map(m => m.id));
        };
        read();
        document.addEventListener('visibilitychange', read);
        return () => document.removeEventListener('visibilitychange', read);
    }, [messages, direct, contactId, ownPubkey]);

    useEffect(()=>{transport.current?.setDirectRoom?.(contactId);},[contactId,connectChat,attempt]);

    function chooseRoom(selected) {
        selectChannel(selected.id); setChannelOpen(true); setThread(null); setLinkError(false); activity.setNotice(null);
    }
    useEffect(()=>{
        if (direct || !categories) return;
        const id=new URLSearchParams(search).get('channel');
        if (!id) return;
        const found=communityRooms.find(r=>r.id===id);
        if (found) {selectChannel(found.id);setChannelOpen(true);setThread(null);setLinkError(false);}
        else setLinkError(true);
        navigate(pathname,{replace:true,state});
    },[search,direct,categories,communityRooms,navigate,pathname,state]);
    function editFromMenu(action) {
        if (!permissions.manage) return;
        let form=null;
        if (action==='edit') form=selectedRoom ? {...selectedRoom,kind:'channels'} : {...selectedCategory,kind:'categories'};
        if (action==='newCategory') form={kind:'categories',name:''};
        if (action==='newChannel' && selectedCategory) {
            const siblings=communityRooms.filter(r=>r.categoryId===selectedCategory.id);
            form={kind:'channels',name:'',topic:'',position:0,categoryId:selectedCategory.id,
                staffOnly:selectedCategory.id==='team' || (siblings.length>0 && siblings.every(r=>r.staffOnly)),readOnly:false,archived:false};
        }
        if (action==='duplicate') {
            const usedNames=new Set([...communityRooms,...archivedRooms].map(r=>r.name.toLowerCase()));
            const base=selectedRoom.name.slice(0,52).trimEnd()+'-copy';
            let name=base, n=2;
            while (usedNames.has(name.toLowerCase())) name=base+'-'+n++;
            form={kind:'channels',name,topic:selectedRoom.topic,categoryId:selectedRoom.categoryId,
                position:0,staffOnly:selectedRoom.staffOnly,readOnly:selectedRoom.readOnly,archived:false};
        }
        setMenu(null); setManage({form});
    }

    async function sendMessage(event, parent) {
        event.preventDefault();
        const key = parent?.id ?? room.id;
        const original = drafts[key] ?? '';
        const content = original.trim();
        if (!content || sending || status !== 'ready') return;
        setSending(true);
        setErrors((prior) => ({ ...prior, [key]: '' }));
        try {
            if (direct) await transport.current.sendPrivate(room, content);
            else await transport.current.sendCommunity(room, content, parent);
            setDrafts((prior) => prior[key] === original ? { ...prior, [key]: '' } : prior);
        } catch (error) {
            if (direct && error.status === 403) await transport.current.refresh?.();
            setErrors((prior) => ({ ...prior, [key]: 'Message could not be sent. Your draft is saved.' }));
        } finally {
            setSending(false);
        }
    }

    function composer(label, parent) {
        if (!direct && room.readOnly && !permissions.moderate) return <p className="chat-readonly"><Lock size={14}/>Only admins and moderators can post here.</p>;
        const key = parent?.id ?? room.id;
        if (reloadDirectory) return <PrivateComposer owner={ownPubkey} key={ownPubkey+key} label={label} draft={drafts[key] ?? ''} error={errors[key]} status={status} sending={sending}
            onChange={value=>setDrafts(prior=>({...prior,[key]:value}))} onText={event=>sendMessage(event, parent)}
            onFile={file=>direct ? transport.current.sendPrivate(room,file.url,file) : transport.current.sendCommunity(room,file.url,parent,file)}
            onReconnect={()=>{setStatus('connecting');setAttempt(n=>n+1);}}/>;
        return <Composer label={label} draft={drafts[key] ?? ''} error={errors[key]} status={status} sending={sending}
            onChange={(value) => setDrafts((prior) => ({ ...prior, [key]: value }))}
            onSend={(event) => sendMessage(event, parent)}
            onReconnect={() => { setStatus('connecting'); setAttempt((value) => value + 1); }} />;
    }

    function markConversationUnread() {
        patchInbox(contact.id,{unread:true});
        setBubble(null);
        setContact(null);
    }

    return <div className={`pilot-app ${direct ? 'pilot-direct' : 'pilot-community'} ${direct ? (contact ? 'pilot-room-open' : '') : (channelOpen ? 'pilot-room-open' : '')}${thread && !direct ? ' pilot-thread-open' : ''}`}>
        {direct ? <>
            <Inbox onNewGroup={onCreateGroup && (()=>setGroupSheet('new'))} prefs={inboxPrefs} onPatch={patchInbox} summary={inboxSummary} onRead={async(id,ids)=>{
                try {
                    if (!onReadRoom) return await transport.current?.markDirectRead?.(ids);
                    await onReadRoom(id);
                    await transport.current?.refresh();
                    return true;
                } catch { return false; }
            }} privateRooms={privateRooms} ownPubkey={ownPubkey} active={contact} messages={sorted} onChoose={setContact} onFollow={onFollow} />
            {(groupSheet==='new' || sheetGroup) && <PrivateGroupSheet group={sheetGroup} people={privateRooms} ownPubkey={ownPubkey}
                onClose={()=>setGroupSheet(null)} onCreate={async body=>setContact(await onCreateGroup(body))}
                onMembership={async (g,action)=>{await onMembership(g,action);if(action==='leave')setContact(null);}}/>}
            {contact ? <section className="pilot-room pilot-dm-room" aria-label={`Conversation with ${contact.name}`}>
                <header className="pilot-room-header">
                    <button type="button" className="pilot-icon-button" data-swipe-back="" aria-label="Back to conversations" onClick={() => setContact(null)}><ArrowLeft size={22} /></button>
                    {contact.group ? <Users size={20}/> : <Avatar name={contact.name} src={contact.avatar} />}<h2>{contact.name}</h2>
                    {onCreateGroup && !contact.group && contact.id!==ownPubkey && canMessage(contact,ownPubkey,true) &&
                        <button type="button" className="pilot-icon-button dm-call-trigger" aria-label={'Audio call with '+contact.name}
                            onClick={()=>window.dispatchEvent(new CustomEvent('bies:start-audio-call',{detail:{peer:contact.id,name:contact.name}}))}><Phone size={19}/></button>}
                    {contact.group && <button className="pilot-icon-button dm-group-info" type="button" aria-label="Group members" onClick={()=>setGroupSheet(contact.id)}><Users size={19}/></button>}
                </header>
                <Timeline group={contact.group} onMessageMenu={m=>{setCopyFailed(false); setBubble(m.id);}}
                    onMarkUnread={markConversationUnread} people={privateRooms} {...{ownPubkey,ownName,ownAvatar}}
                    label={`Messages with ${contact.name}`} direct messages={conversation} status={status} empty={canMessage(contact, ownPubkey, Boolean(onFollow)) ? `Say hello to ${contact.name}.` : ''} />
                {bubble && conversation.some(m => m.id===bubble) && <ModerationSheet title="Message actions" className="community-context-sheet" onClose={()=>setBubble(null)}>
                    <div className="community-menu-group">
                        {!conversation.find(m=>m.id===bubble)?.attachment && <button className="community-menu-item" onClick={async()=>{
                            if (await copyText(conversation.find(m=>m.id===bubble).content)) setBubble(null);
                            else setCopyFailed(true);
                        }}><Copy size={18}/>Copy text</button>}
                        <button className="community-menu-item" onClick={markConversationUnread}><Mail size={18}/>Mark conversation unread</button>
                    </div>
                    {copyFailed && <p role="alert">Could not copy the message.</p>}
                </ModerationSheet>}
                {canMessage(contact, ownPubkey, Boolean(onFollow)) ? composer('Message') :
                    contact.group ? <div className="pilot-connection-notice"><p>{contact.state==='invited'?'You’re invited to this private group.':
                        contact.recipients.length<2?'Waiting for a friend to join.':'Sending is unavailable for this group.'}</p>
                        <button className="pilot-follow-button" onClick={()=>setGroupSheet(contact.id)}>{contact.state==='invited'?'Review invitation':'View members'}</button></div> :
                    <div className="pilot-connection-notice">
                        <p>You can send messages once you both follow each other.</p>
                        <ConnectionAction key={contact.id} contact={contact} onFollow={onFollow} />
                    </div>}
            </section> : <div className="pilot-conversation-placeholder"><MessageCircle size={28} />Search for a member to start a conversation</div>}
        </> : <>
            <ChannelList categories={categories} communityRooms={communityRooms} ownName={ownName} ownAvatar={ownAvatar} active={channel} canManage={!!categories && permissions.manage}
                prefs={activity.prefs} latest={activity.latest} onMenu={categories && ((kind,id)=>setMenu({kind,id}))} onChoose={chooseRoom}/>
            {linkError && <button className="community-activity" onClick={()=>setLinkError(false)}>This channel is unavailable. Dismiss</button>}
            {notifiedRoom && <button className="community-activity" role="status" onClick={()=>chooseRoom(notifiedRoom)}>New activity in #{notifiedRoom.name}</button>}
            {(creationMenu || menuKey) && <CommunityMenu key={creationMenu ? 'create' : menuKey} creationOnly={creationMenu} channel={selectedRoom} category={selectedCategory} entry={activity.prefs[menuKey] || {}}
                canManage={permissions.manage} onClose={()=>setMenu(null)} onEdit={editFromMenu}
                alertsReady={!!alerts.data && !alerts.busy} alertError={alerts.error} onChange={async patch=>{
                    if ('alerts' in patch || 'muted' in patch) return alerts.save(menuKey,patch);
                    activity.update(p=>({...p,[menuKey]:{...p[menuKey],...patch}}));return true;
                }}
                onRead={()=>{activity.markRead(selectedRoom?[selectedRoom.id]:communityRooms.filter(r=>r.categoryId===selectedCategory.id).map(r=>r.id));setMenu(null);}}/>}
            {channel ? <>
            <section className="pilot-room pilot-channel" aria-label={`#${channel.name}`}>
                <header className="pilot-room-header">
                    <button type="button" className="pilot-icon-button pilot-back-mobile" data-swipe-back="" aria-label="Back to channels" onClick={() => setChannelOpen(false)}><ArrowLeft size={22} /></button>
                    <ChannelIcon room={channel} /><h2>{categories
                        ? <ChannelButton className="chat-channel-title" aria-label={channel.name+' menu'} aria-haspopup="dialog" onClick={()=>setMenu({kind:'channel',id:channel.id})} onSettings={()=>setMenu({kind:'channel',id:channel.id})}>{channel.name}</ChannelButton>
                        : channel.name}</h2>
                    {categories && <div className="chat-room-tools"><button className="pilot-icon-button" aria-label="Pinned messages" onClick={()=>setPins(channel.id)}><Pin size={18}/></button></div>}
                </header>
                {channel.topic && <p className="chat-channel-topic">{channel.topic}</p>}
                <Timeline people={privateRooms} onModerate={permissions.moderate ? setActionId : undefined} {...{ownPubkey,ownName,ownAvatar}} label={`#${channel.name}`} messages={roots} status={status} empty={`Start the conversation in #${channel.name}.`} onThread={setThread} replies={replies} />
                {composer(`Message #${channel.name}`)}
            </section>
            {thread && <section className="pilot-room pilot-thread" aria-label={`Thread in #${channel.name}`}>
                <header className="pilot-room-header">
                    <button type="button" className="pilot-icon-button pilot-back-mobile" data-swipe-back="" aria-label="Back to channel" onClick={() => setThread(null)}><ArrowLeft size={22} /></button>
                    <MessageCircle size={19} /><h2>Thread <span>#{channel.name}</span></h2>
                    <button type="button" className="pilot-icon-button pilot-close-thread" data-swipe-back="" aria-label="Close thread" onClick={() => setThread(null)}><X size={21} /></button>
                </header>
                <Timeline people={privateRooms} onModerate={permissions.moderate ? setActionId : undefined} {...{ownPubkey,ownName,ownAvatar}} label="Thread replies" messages={[thread, ...conversation.filter((message) => message.parent === thread.id)]} status={status} />
                {composer('Reply in thread', thread)}
            </section>}
            <aside className="pilot-members" aria-label="Community members">
                <h2>Members</h2>
                {(channel.staffOnly || channel.id === 'staff' ? privateRooms.filter(p => p.staff) : privateRooms).map(p => <div key={p.id}><Avatar name={p.name} src={p.avatar} />{p.name}</div>)}
            </aside>
            {pins===channel.id && <PinnedMessages room={channel} onClose={()=>setPins(null)} />}
            {permissions.moderate && actionMessage && <ModerateMessage key={actionMessage.id} room={channel} message={actionMessage} onSaved={()=>transport.current.refresh()} onClose={()=>setActionId(null)}/>}
            </> : <p className="pilot-empty">No channels are available yet.</p>}
            {permissions.manage && manage && <ManageChannels categories={categories} rooms={communityRooms} archivedRooms={archivedRooms} initialForm={manage.form}
                onClose={()=>setManage(null)} onSaved={async()=>{await transport.current.refresh();await reloadDirectory();}}/>}
        </>}
    </div>;
}
