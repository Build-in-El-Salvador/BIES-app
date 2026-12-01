import NostrGifPicker from '../NostrGifPicker';
import ListingRecommendation from '../ListingRecommendation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUp, ChevronRight, Download, FileText, Folder, Image as ImageIcon, Loader2, Mail, Mic, Paperclip, Plus, Share2, Smile, Store, Trash2, X } from 'lucide-react';
import { MoreSheet } from '../../design/AppChrome';
import { BottomSheet } from '../../design/sheets';
import { STROKE } from '../../design/kit';
import ModerationSheet from '../moderation/ModerationSheet';
import { useLightbox } from '../../context/LightboxContext';
import { communityApi } from '../../services/api';
import { encryptAttachment, maxAttachmentBytes, maxPhotoDescriptionLength, previewImage } from '../../services/privateAttachment';
import { receiveAttachment, storeAttachment } from '../../services/deviceAttachments';
import VoiceMessage from './VoiceMessage';
import './PrivateMedia.css';

function useFileUrl(file, voice=false) {
    const [url,setUrl]=useState('');
    useEffect(()=>{
        if (!file) {setUrl('');return;}
        const preview=voice || previewImage(file.type);
        const value=URL.createObjectURL(preview ? file : new Blob([file],{type:'application/octet-stream'}));
        setUrl(value);
        return ()=>URL.revokeObjectURL(value);
    },[file,voice]);
    return url;
}
function FilePreview({file,url,voice}) {
    if (!url || !file) return null;
    if (voice) return <audio preload="metadata" aria-label="Voice message" controls src={url}/>;
    if (previewImage(file.type)) return <img className="dm-photo" alt="Photo preview" src={url}/>;
    return null;
}
/**
 * An encrypted attachment in a conversation: a photo (opened full screen),
 * a voice message or a file (fetched, decrypted and saved on demand). A
 * long press opens its actions, with the conversation's own (`menuActions`:
 * reply, report, block) after Save or share. `variant="row"` draws a file
 * as a list row (Shared files).
 */
export function AttachmentMessage({owner, message, name, avatar, button:MessageButton, onMarkUnread, menuActions, variant, meta: rowMeta}) {
    const { t } = useTranslation();
    const meta=message.attachment;
    const isPhoto=previewImage(meta.type);
    const [file,setFile]=useState(null), [loading,setLoading]=useState(false), [error,setError]=useState('');
    const [menu,setMenu]=useState(false), [sharing,setSharing]=useState(false), [badPhoto,setBadPhoto]=useState(false);
    const url=useFileUrl(file,meta.voice);
    const { open: showPhoto } = useLightbox() || {};
    const live=useRef(false), fetching=useRef(false), preview=useRef(null), photoRequested=useRef(false), closePhoto=useRef(null);

    useEffect(()=>{
        live.current=true;
        return ()=>{live.current=false;closePhoto.current?.();};
    },[]);

    const load = useCallback(async () => {
        if (fetching.current || file) return;
        fetching.current=true;
        setLoading(true);setError('');
        try {
            const {file:clear,saved} = await receiveAttachment(owner,message);
            if (live.current) {
                setFile(clear);
                if (!saved) setError('Opened for this session. Check your device storage to keep a copy.');
            }
        } catch(e) {
            photoRequested.current=false;
            if (live.current) setError(e.message || 'Could not open this attachment.');
        } finally {
            fetching.current=false;
            if (live.current) setLoading(false);
        }
    },[file,owner,message]);

    useEffect(() => {
        if (!isPhoto || file || loading || error || !window.IntersectionObserver) return;
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            load();
        });
        observer.observe(preview.current);
        return () => observer.disconnect();
    }, [isPhoto,file,loading,error,load]);

    const viewPhoto = useCallback(() => {
        photoRequested.current=false;
        closePhoto.current = showPhoto?.(url, [], {
            title: meta.name,
            description: meta.description || `Shared by ${name}`,
            origin: preview.current,
        });
    }, [url,showPhoto,meta.name,meta.description,name]);

    useEffect(() => {
        if (url && photoRequested.current) viewPhoto();
    }, [url,viewPhoto]);

    function openMenu() {
        photoRequested.current=false;
        setMenu(true);
        if (!file) load();
    }
    // Save or share chosen before the file was fetched: share once it's here.
    const shareWanted=useRef(false);
    useEffect(()=>{
        if (file && url && shareWanted.current) {shareWanted.current=false;share();}
    });

    async function share() {
        if (!file || !url || sharing) return;
        setSharing(true);
        setError('');
        try {
            if (window.Capacitor?.isPluginAvailable?.('MemberFiles')) {
                const {registerPlugin}=await import('@capacitor/core');
                const encoded=await new Promise((resolve,reject)=>{
                    const reader=new FileReader();
                    reader.onload=()=>resolve(String(reader.result).split(',')[1]);
                    reader.onerror=()=>reject(Error('Could not read this file.'));
                    reader.readAsDataURL(file);
                });
                await registerPlugin('MemberFiles').share({name:file.name,data:encoded});
            } else if (navigator.canShare?.({files:[file]})) {
                await navigator.share({files:[file]});
            } else {
                const a=document.createElement('a');
                a.href=url;
                a.download=file.name;
                a.click();
            }
        } catch(e) {
            if (live.current && e.name!=='AbortError') setError('Could not save this file.');
        } finally {
            if (live.current) setSharing(false);
        }
    }

    return <>
        {meta.voice ? <VoiceMessage {...{meta,name,avatar,file,url,loading,load,onMenu:openMenu,onError:setError}} /> :
            isPhoto ? <div className="dm-photo-preview" ref={preview}>
                <MessageButton className="dm-photo-open" onSettings={openMenu} aria-busy={loading || undefined}
                    aria-label={badPhoto ? 'Photo options' : url ? 'Open photo full screen' : error ? 'Retry loading photo' : 'Open photo'}
                    onClick={()=>{
                        if (badPhoto) openMenu();
                        else if (url) viewPhoto();
                        else {photoRequested.current=true;load();}
                    }}>
                    {url && !badPhoto ?
                        <img alt="" src={url} draggable={false} onError={()=>{setBadPhoto(true);setError('This photo could not be displayed.');}} /> :
                        loading ? <Loader2 className="dm-media-spinner" size={23} aria-hidden="true" /> : <ImageIcon size={23} aria-hidden="true" />}
                </MessageButton>
            </div> :
            variant==='row' ? <MessageButton className="lk-row lk-file-row" onSettings={openMenu} onClick={file ? openMenu : load}>
                <span className="lk-tileicon lk-tone-fig" aria-hidden="true"><FileText strokeWidth={STROKE}/></span>
                <span className="lk-rowtext"><strong>{meta.name}</strong>{rowMeta && <small>{rowMeta}</small>}</span>
                {loading ? <Loader2 className="dm-media-spinner lk-arrow" aria-hidden="true" /> : <ChevronRight className="lk-arrow" strokeWidth={STROKE} aria-hidden="true"/>}
            </MessageButton> :
            <MessageButton className="lk-message-file" onSettings={openMenu} onClick={file ? openMenu : load}>
                <FileText strokeWidth={STROKE} aria-hidden="true"/><span>{meta.name}</span>{loading ? <Loader2 className="dm-media-spinner" aria-hidden="true" /> : !file && <Download strokeWidth={STROKE} aria-label={t('lkChat.download')}/>}
            </MessageButton>}
        {error && <small className="dm-media-error" role="alert">{error}</small>}
        {menu && <MoreSheet onClose={()=>setMenu(false)} actions={{
            title: t('lkChat.messageActions'),
            tiles: [],
            commands: [
                {id:'share', label: t('lkChat.saveOrShare'), icon: Share2, onClick: ()=>{ if (file) share(); else {shareWanted.current=true; load();} }},
                ...(onMarkUnread ? [{id:'unread', label:t('lkChat.markUnread'), icon:Mail, onClick:onMarkUnread}] : []),
                ...(menuActions || []),
            ],
        }}/>}
    </>;
}


/**
 * Encrypts a file, uploads it and keeps a copy on this device; `prior` (a
 * failed try) skips the steps that already worked. Returns what the
 * transport sends: { id, url, tags }.
 */
export async function prepareAttachment(owner, file, prior, details, voice, unverified) {
    let prepared = prior || await encryptAttachment(file, voice, details);
    if (!prepared.url) {
        const uploaded = await communityApi.uploadAttachment(prepared.bytes);
        if (uploaded.id !== prepared.id) throw Error(unverified);
        await storeAttachment(owner, prepared.id, prepared.bytes);
        prepared = { id: uploaded.id, url: uploaded.url, tags: prepared.tags };
    }
    return prepared;
}

/**
 * The study's composer (#chat-entry): "+" for attachments, the message,
 * an optional voice-note key, and a dark round send key. A chosen file
 * waits above it until it's sent or discarded. `attachments` false (the
 * dev pilot) leaves out the "+".
 */
export function PrivateComposer({owner,label,draft,onChange,onText,onFile,status,sending,error,onReconnect,quote,onVoice,onFiles,attachments=true}) {
    const { t } = useTranslation();
    const [sheet,setSheet]=useState(false), [file,setFile]=useState(null);
    const [description,setDescription]=useState('');
    const [phase,setPhase]=useState('idle'), [issue,setIssue]=useState('');
    const pickers = useRef({});
    const prepared = useRef(null);
    const live = useRef(false);
    const lock = useRef(false);
    const url = useFileUrl(file, false);
    useEffect(() => {
        live.current = true;
        return () => { live.current = false; };
    }, []);
    function select(next) {
        prepared.current = null;
        setFile(null);
        setIssue('');
        setDescription('');
        if (next && (!next.size || next.size > maxAttachmentBytes)) setIssue(t('lkChat.fileSize'));
        else setFile(next);
    }
    async function submit(e) {
        e.preventDefault();
        if (!file) {onText(e);return;}
        if (lock.current || status!=='ready') return;
        lock.current=true;setPhase('sending');setIssue('');
        try {
            // Encrypt once: a retry after a failed upload sends the same file.
            if (!prepared.current) prepared.current=await encryptAttachment(file,false,{description});
            prepared.current=await prepareAttachment(owner,file,prepared.current,{description},false,t('lkChat.uploadUnverified'));
            if (!live.current) return;
            await onFile(prepared.current);
            if (live.current) select(null);
        } catch(e) {if(live.current)setIssue(e.message || t('lkChat.sendFailed'));}
        finally {lock.current=false;if(live.current)setPhase('idle');}
    }
    const busy=phase!=='idle' || sending;
    const photo=previewImage(file?.type);
    const ready=status==='ready' && !busy && (file || draft.trim());
    const command=(Icon,text,onClick,detail)=><button type="button" className="lk-sheet-command" onClick={onClick}>
        <Icon strokeWidth={STROKE} aria-hidden="true"/><span>{text}{detail && <small>{detail}</small>}</span></button>;
    return <>
        {status==='offline' && <p className="lk-chat-status" role="status">{t('lkChat.offline')} <button type="button" onClick={onReconnect}>{t('lkChat.reconnect')}</button></p>}
        {(issue || error) && <p className="lk-chat-status" role="alert">{issue || error}</p>}
        {quote}
        {file && <div className="lk-reply-preview">
            {photo ? <img className="lk-preview-photo" alt="" src={url}/> : <span className="lk-tileicon lk-tone-fig" aria-hidden="true"><FileText strokeWidth={STROKE}/></span>}
            <div>
                {!photo && <strong>{file.name}</strong>}
                <small>{Math.max(1,Math.ceil(file.size/1024))} KB · {phase==='sending' ? t('lkChat.sending') : t('lkChat.readyToSend')}</small>
                {photo && <input type="text" aria-label={t('lkChat.photoDescription')} placeholder={t('lkChat.addDescription')}
                    maxLength={maxPhotoDescriptionLength} disabled={busy} value={description}
                    onChange={e=>{setDescription(e.target.value);prepared.current=null;}}/>}
            </div>
            <button type="button" className="lk-icon" aria-label={t('lkChat.discardAttachment')} disabled={busy} onClick={()=>select(null)}><Trash2 strokeWidth={STROKE}/></button>
        </div>}
        <form className={'lk-composer'+(onVoice ? ' lk-composer-compact' : '')} onSubmit={submit}>
            {attachments && <button type="button" className="lk-icon" aria-label={t('lkChat.addToMessage')} aria-haspopup="dialog" disabled={busy} onClick={()=>setSheet(true)}><Plus strokeWidth={STROKE}/></button>}
            {file ? <span className="lk-composer-file" role="status">{phase==='sending' ? t('lkChat.sending') : t('lkChat.readyToSend')}</span> :
                <input type="text" aria-label={label} maxLength={2500} placeholder={t('lkChat.writeMessage')} value={draft} onChange={e=>onChange(e.target.value)} enterKeyHint="send"/>}
            {onVoice && !file && <button type="button" className="lk-icon" aria-label={t('lkChat.voiceNote')} onClick={onVoice}><Mic strokeWidth={STROKE}/></button>}
            <button className="lk-icon lk-send" aria-label={t('lkChat.send')} aria-disabled={!ready || undefined} disabled={busy}><ArrowUp strokeWidth={STROKE}/></button>
        </form>
        {['photos','files'].map(kind=><input key={kind} hidden type="file" aria-label={kind==='files'?t('lkChat.attachFile'):t('lkChat.photoOrVideo')} ref={el=>{pickers.current[kind]=el;}}
            accept={kind==='files'?undefined:'image/*,video/*'} onChange={e=>{const next=e.target.files?.[0];e.target.value='';if(next)select(next);}}/>)}
        {sheet==='gif' && <ModerationSheet className="luma-gif-sheet" title={t('lkChat.gifs')} onClose={()=>setSheet(false)}>
            <NostrGifPicker onClose={()=>setSheet(false)} onSelect={value=>{onChange([draft,value].filter(Boolean).join('\n'));setSheet(false);}}/>
        </ModerationSheet>}
        {sheet==='recommend' && <ListingRecommendation onClose={()=>setSheet(false)} onChoose={value=>{onChange((draft ? draft+'\n' : '')+value);setSheet(false);}}/>}
        {sheet===true && <BottomSheet title={t('lkChat.addToMessage')} onClose={()=>setSheet(false)} className="lk-add-sheet">
            {command(ImageIcon,t('lkChat.photoOrVideo'),()=>{setSheet(false);pickers.current.photos?.click();})}
            {command(Paperclip,t('lkChat.attachFile'),()=>{setSheet(false);pickers.current.files?.click();})}
            {command(Smile,t('lkChat.gifs'),()=>setSheet('gif'))}
            {command(Store,t('lkChat.recommendListing'),()=>setSheet('recommend'),t('lkChat.searchDirectory'))}
            {onFiles && <div className="lk-room-shortcuts">{command(Folder,t('lkChat.sharedFiles'),()=>{setSheet(false);onFiles();})}</div>}
        </BottomSheet>}
    </>;
}
