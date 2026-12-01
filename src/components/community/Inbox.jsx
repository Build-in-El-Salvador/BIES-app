import { useState } from 'react';
import { Plus, Archive, ArchiveRestore, ChevronRight, Eye, EyeOff, Mail, MailOpen, MoreHorizontal, Pin, PinOff, Star, UserPlus, Users } from 'lucide-react';
import ModerationSheet from '../moderation/ModerationSheet';
import Avatar from './ChatAvatar';
import SearchField from '../SearchField';
import SwipeConversation from './SwipeConversation';
import './Inbox.css';

function searchName(value) {
    return value.toLocaleLowerCase().normalize('NFD').replace(/\p{Mark}/gu, '');
}

export function canMessage(contact, ownPubkey, friendsOnly) {
    if (contact.group) return contact.canSend;
    return !friendsOnly || contact.id === ownPubkey || (contact.following && contact.followsYou);
}

export function ConnectionAction({ contact, onFollow }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    return <div className="pilot-connection-action">
        {contact.following ? <span>{'Waiting for ' + contact.name + ' to follow back'}</span> :
            <button type="button" className="pilot-follow-button" disabled={busy} aria-label={(contact.followsYou ? 'Follow back ' : 'Follow ') + contact.name} onClick={async () => {
                setBusy(true);
                setError(false);
                try { await onFollow(contact); }
                catch { setError(true); }
                finally { setBusy(false); }
            }}><UserPlus size={16} />{contact.followsYou ? 'Follow back' : 'Follow'}</button>}
        {error && <span role="alert">Could not follow. Try again.</span>}
    </div>;
}

const filters = ['All','Unread','Favourites','Groups','Archived','Hidden'];
const emptyText = {All:'No conversations yet.',Unread:'No unread conversations.',Favourites:'No favourites yet.',
    Groups:'No private groups yet.',Archived:'No archived conversations.',Hidden:'No hidden conversations.'};

export default function Inbox({active, messages, onChoose, onFollow, privateRooms, ownPubkey, prefs, onPatch, onRead, onNewGroup, summary={}}) {
    const [search,setSearch] = useState('');
    const [picking,setPicking]=useState(false);
    const [focused,setFocused] = useState(false);
    const [filter,setFilter] = useState('All');
    const [tray,setTray] = useState(null);
    const [menu,setMenu] = useState(null);
    const [error,setError] = useState('');
    const last = new Map(), unread = new Map();
    for (const message of messages) {
        last.set(message.room,message);
        if (message.author !== ownPubkey && message.unread) {
            if (!unread.has(message.room)) unread.set(message.room,[]);
            unread.get(message.room).push(message.id);
        }
    }
    const terms = searchName(search.trim()).split(/\s+/).filter(Boolean);
    const browsing = focused || terms.length > 0;
    const contacts = privateRooms.filter(contact=>{
        const id = contact.id, p = prefs[id] || {};
        const folder = p.folder || 'All';
        if (folder !== (filter==='Archived' || filter==='Hidden' ? filter : 'All')) return false;
        if (!terms.every(term=>searchName(contact.name).includes(term))) return false;
        if (filter==='Unread') return p.unread || unread.has(id) || summary[id]?.unread;
        if (filter==='Favourites') return p.favourite;
        if (filter==='Groups') return contact.group;
        return browsing || id===ownPubkey || summary[id]?.time || last.has(id) || contact.group || Object.values(p).some(Boolean);
    }).sort((a,b)=> Number(!!prefs[b.id]?.pinned)-Number(!!prefs[a.id]?.pinned)
        || (last.get(b.id)?.time ?? summary[b.id]?.time ?? 0)-(last.get(a.id)?.time ?? summary[a.id]?.time ?? 0) || a.name.localeCompare(b.name));
    function choose(contact) {
        setSearch(''); setPicking(false); setFocused(false); setTray(null); onChoose(contact.id);
    }
    function actions(contact) {
        const id = contact.id, p = prefs[id] || {};
        const isUnread = !!(p.unread || unread.has(id) || summary[id]?.unread);
        function patch(fields) {
            onPatch(id,fields); setTray(null); setMenu(null); setError('');
            if (active?.id===id && (fields.folder || fields.unread)) onChoose(null);
        }
        return [
            {label:isUnread?'Read':'Unread', Icon:isUnread?MailOpen:Mail, color:'read', run:async()=>{
                const ids=unread.get(id);
                if ((ids?.length || summary[id]?.unread) && await onRead(id,ids || [])===false) {setError('Could not mark this conversation read. Try again.');return;}
                patch({unread:!isUnread});
            }},
            {label:p.pinned?'Unpin':'Pin',Icon:p.pinned?PinOff:Pin,color:'pin',run:()=>patch({pinned:!p.pinned})},
            {label:'More',Icon:MoreHorizontal,color:'more',run:()=>{setTray(null);setMenu(id);}},
            {label:p.folder==='Archived'?'Unarchive':'Archive',Icon:p.folder==='Archived'?ArchiveRestore:Archive,color:'archive',
                run:()=>patch({folder:p.folder==='Archived'?null:'Archived'})},
            {label:p.favourite?'Remove from favourites':'Add to favourites',Icon:Star,color:'favourite',run:()=>patch({favourite:!p.favourite})},
            {label:p.folder==='Hidden'?'Unhide':'Hide',Icon:p.folder==='Hidden'?Eye:EyeOff,color:'hide',run:()=>patch({folder:p.folder==='Hidden'?null:'Hidden'})},
        ];
    }
    const selected=privateRooms.find(p=>p.id===menu);
    if (picking) {
        const friends=privateRooms.filter(p => !p.group && canMessage(p,ownPubkey,!!onFollow) && p.name.toLowerCase().includes(search.toLowerCase()));
        const frequent = friends.filter(p=>last.has(p.id) || summary[p.id]?.time).sort((a,b)=>(last.get(b.id)?.time || summary[b.id]?.time || 0)-(last.get(a.id)?.time || summary[a.id]?.time || 0)).slice(0,5);
        const contactRow = p => <button className="community-menu-item" key={p.id} onClick={()=>choose(p)}><Avatar name={p.name} src={p.avatar}/>{p.name}</button>;
        return <aside className="pilot-inbox"><header><button data-swipe-back="" onClick={()=>{setPicking(false);setSearch('');}}>Back</button><h1>New message</h1></header>
            <input autoFocus type="search" className="luma-contact-search" aria-label="Find a friend" placeholder="Find a friend" value={search} onChange={e=>setSearch(e.target.value)}/>
            {onNewGroup && <button className="community-menu-item" onClick={()=>{setPicking(false);setSearch('');onNewGroup();}}><Users size={18}/>New group</button>}
            <div className="pilot-inbox-list">{!!frequent.length && <><h3>Frequently contacted</h3>{frequent.map(contactRow)}</>}
            <h3>Contacts</h3>{friends.sort((a,b)=>a.name.localeCompare(b.name)).map(contactRow)}</div></aside>;
    }
    return <aside className="pilot-inbox" aria-label="Conversations">
        <header className="luma-page-head"><h1>Messages</h1><button className="luma-create" aria-label="New message" onClick={()=>{setPicking(true);setSearch('');}}><Plus size={23}/></button></header>
        <SearchField
            placeholder="Search members by name"
            value={search}
            onFocus={()=>{setFocused(true);setTray(null);}}
            onChange={e=>setSearch(e.target.value)}
            onKeyDown={e=>{if(e.key==='Escape'){setSearch('');setFocused(false);e.currentTarget.blur();}}}
        />
        <div className="dm-filters" role="group" aria-label="Filter conversations">
            {filters.map(f=><button key={f} type="button" aria-pressed={filter===f} onClick={()=>{
                setFilter(f);setTray(null);setFocused(false);setError('');
            }}>{f}</button>)}
        </div>
        {error && <p className="pilot-status" role="alert">{error}</p>}
        <div className="pilot-inbox-list" onScroll={()=>{if(tray)setTray(null);}}>
            {contacts.map(contact=>{
                const id=contact.id, latest=last.get(id), p=prefs[id] || {};
                if (onFollow && !latest && !summary[id]?.time && !canMessage(contact,ownPubkey,true) && !contact.group) return <div className="pilot-connection-row" key={id}>
                    <Avatar name={contact.name} src={contact.avatar}/><div className="pilot-inbox-text"><strong>{contact.name}</strong>
                    <span>{contact.following?'Following':contact.followsYou?'Follows you':'Follow each other to message'}</span></div>
                    <ConnectionAction contact={contact} onFollow={onFollow}/></div>;
                return <SwipeConversation key={id} name={contact.name} active={active?.id===id} side={tray?.id===id ? tray.side : 0}
                    onReveal={side=>setTray(side ? {id,side} : null)} onMenu={()=>{setMenu(id);setTray(null);}}
                    actions={actions(contact)} onOpen={()=>choose(contact)}>
                    {contact.group ? <i className="dm-group-icon"><Users size={20}/></i> : <Avatar name={contact.name} src={contact.avatar}/>}
                    <span className="pilot-inbox-text"><strong>{contact.name}</strong><span>{latest
                        ? (latest.author===ownPubkey?'You: ':'')+latest.content : contact.group?(contact.state==='invited'?'Group invitation':'Private group'):summary[id]?.time?'Open conversation':'Start a conversation'}</span></span>
                    <span className="dm-indicators">{latest && <time>{new Date(latest.time).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}</time>}
                        <span>{p.pinned && <Pin size={13} aria-label="Pinned"/>}{p.favourite && <Star size={13} aria-label="Favourite"/>}
                        {!!(p.unread || unread.has(id) || summary[id]?.unread) && <i className="community-unread" aria-label="Unread"/>}</span></span>
                    <ChevronRight className="channel-chevron" size={16}/>
                </SwipeConversation>;
            })}
            {!contacts.length && <p role="status" className="pilot-empty">{terms.length?'No matches.':emptyText[filter]}</p>}
        </div>
        {selected && <ModerationSheet title={selected.name} className="community-context-sheet" onClose={()=>setMenu(null)}>
            <div className="community-menu-group">{actions(selected).filter(a=>a.color!=='more').map(({label,Icon,run,color})=>
                <button type="button" key={color} className="community-menu-item" onClick={run}><Icon size={18}/>{label}</button>)}</div>
            {error && <p role="alert">{error}</p>}
        </ModerationSheet>}
    </aside>;
}
