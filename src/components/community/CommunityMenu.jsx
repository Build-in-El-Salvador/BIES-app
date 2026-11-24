import { useState } from 'react';
import { Bell, BellOff, Check, Copy, Eye, Folder, FolderPlus, Hash, Link2, ListOrdered, Pin, Settings, Star, UserPlus } from 'lucide-react';
import ModerationSheet from '../moderation/ModerationSheet';
import { copyText } from '../../utils/clipboard';
import { isNativePlatform } from '../../utils/platform';

function Item({icon: Icon, children, onClick, selected, disabled}) {
    return <button type="button" className="community-menu-item" onClick={onClick} disabled={disabled} aria-pressed={selected}>
        <Icon size={19} aria-hidden="true"/><span>{children}</span>{selected && <Check size={17}/>}
    </button>;
}

export default function CommunityMenu({channel, category, creationOnly, entry, alertsReady, alertError, canManage, onEdit, onChange, onRead, onClose}) {
    const [view,setView]=useState('menu');
    const [copied,setCopied]=useState(false);
    const kind=channel ? 'channel' : 'category';
    const targetName=channel ? '#'+channel.name : category?.name || 'Community';
    const title=view==='alerts'?'Notification settings':view==='invite'?'Invite to channel':view==='link'?'Channel link':targetName;
    const Icon=channel ? Hash : Folder;
    const url=channel && (isNativePlatform() ? 'bies-community://channel/'+encodeURIComponent(channel.id)
        : new URL('/community?channel='+encodeURIComponent(channel.id),window.location.origin).href);
    const creationActions = canManage && !channel && <>
        {category && <Item icon={Hash} onClick={()=>onEdit('newChannel')}>New channel</Item>}
        <Item icon={FolderPlus} onClick={()=>onEdit('newCategory')}>New category</Item>
    </>;
    const save=async patch=>{if (await onChange(patch)) onClose();};
    async function copy() {
        if (await copyText(url)) setCopied(true);
        setView('link');
    }
    async function share() {
        if (navigator.share) {
            try { await navigator.share({title:'BIES Community',text:'Join '+targetName+' in BIES Community. '+url});onClose();return; }
            catch(err) { if (err.name==='AbortError') return; }
        }
        setView('link');
    }
    return <ModerationSheet className="community-context-sheet" title={<><i className="community-menu-icon"><Icon size={22}/></i>{title}</>} onClose={onClose}>
        {alertError && <p role="alert">Could not load or save notification settings. Reopen Community to retry.</p>}
        {creationOnly ? <div className="community-menu-group">{creationActions}</div>
        : view==='alerts' ? <><p className="community-menu-note">Choose which posts can alert you in Community or on your phone.</p>
            <div className="community-menu-group">{[['',channel?'Use category setting':'Use community default'],['all','All messages'],['mentions','Mentions of me'],['none','No alerts']].map(([value,label])=>
                <Item key={value} disabled={!alertsReady} icon={value==='none'?BellOff:Bell} selected={(entry.alerts || '')===value} onClick={()=>save({alerts:value})}>{label}</Item>)}</div></>
        : view==='link' || view==='invite' ? <>
            <p className="community-menu-note">Members with access to {targetName} can open this link in BIES.</p>
            <input className="chat-share-link" aria-label="Channel link" readOnly value={url} onFocus={e=>e.target.select()}/>
            <div className="community-menu-group">
                {view==='invite' && <Item icon={UserPlus} onClick={share}>Share invitation</Item>}
                <Item icon={copied?Check:Link2} onClick={copy}>{copied?'Link copied':'Copy link'}</Item>
            </div></>
        : <>
            {channel && <><div className="community-menu-group"><Item icon={Star} onClick={()=>save({favorite:!entry.favorite})}>{entry.favorite?'Remove from favorites':'Add to favorites'}</Item></div>
                <div className="community-menu-group">
                    <Item icon={UserPlus} onClick={()=>setView('invite')}>Invite</Item>
                    <Item icon={Pin} onClick={()=>save({pinned:!entry.pinned})}>{entry.pinned?'Unpin channel':'Pin channel to top'}</Item>
                    <Item icon={Link2} onClick={copy}>Copy link</Item>
                </div></>}
            <div className="community-menu-group">
                <Item icon={Eye} onClick={onRead}>Mark as read</Item>
                <Item disabled={!alertsReady} icon={entry.muted?Bell:BellOff} onClick={()=>save({muted:!entry.muted})}>{(entry.muted?'Unmute ':'Mute ')+kind}</Item>
                <Item icon={Bell} onClick={()=>setView('alerts')}>Notification settings</Item>
            </div>
            {canManage && <div className="community-menu-group">
                {creationActions}
                <Item icon={Settings} onClick={()=>onEdit('edit')}>Edit {kind}</Item>
                {channel && <Item icon={Copy} onClick={()=>onEdit('duplicate')}>Duplicate channel</Item>}
                <Item icon={ListOrdered} onClick={()=>onEdit('organize')}>Organize channels</Item>
            </div>}
        </>}
    </ModerationSheet>;
}
