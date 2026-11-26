import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Download, File as FileIcon, Folder, Image as ImageIcon, Loader2, Mail, Mic, Plus, Send, Share2, Square, Trash2 } from 'lucide-react';
import { useLightbox } from '../../context/LightboxContext';
import { communityApi } from '../../services/api';
import { describeVoice, encryptAttachment, maxAttachmentBytes, maxPhotoDescriptionLength, previewImage } from '../../services/privateAttachment';
import { receiveAttachment, storeAttachment } from '../../services/deviceAttachments';
import ModerationSheet from '../moderation/ModerationSheet';
import LiveVoiceWaveform from './LiveVoiceWaveform';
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
export function AttachmentMessage({owner, message, name, avatar, button:MessageButton, onMarkUnread}) {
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
            if (live.current) setMenu(false);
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
            <MessageButton className="dm-file-title" onSettings={openMenu} onClick={file ? openMenu : load}>
                <FileIcon size={19}/><span>{meta.name}</span>{loading ? <Loader2 className="dm-media-spinner" size={15} /> : !file && <Download size={15}/>}
            </MessageButton>}
        {error && !menu && <small className="dm-media-error" role="alert">{error}</small>}
        {menu && <ModerationSheet title="Message actions" className="community-context-sheet" onClose={()=>setMenu(false)}>
            <div className="community-menu-group">
                <button type="button" className="community-menu-item" disabled={loading || sharing}
                    onClick={file ? share : load}><Share2 size={18}/>{loading ? 'Loading attachment…' : 'Save or share'}</button>
                {onMarkUnread && <button type="button" className="community-menu-item" onClick={()=>{setMenu(false);onMarkUnread();}}>
                    <Mail size={18}/>Mark conversation unread
                </button>}
            </div>
            {error && <p role="alert">{error}</p>}
        </ModerationSheet>}
    </>;
}

export function PrivateComposer({owner,label='Message',draft,onChange,onText,onFile,status,sending,error,onReconnect}) {
    const [sheet,setSheet]=useState(false), [file,setFile]=useState(null), [voice,setVoice]=useState(false);
    const [description,setDescription]=useState('');
    const [phase,setPhase]=useState('idle'), [seconds,setSeconds]=useState(0), [issue,setIssue]=useState('');
    const pickers=useRef({}), recorder=useRef(null), stream=useRef(null), timer=useRef(null), prepared=useRef(null), live=useRef(false);
    const meterContext = useRef(null);
    const lock=useRef(false);
    const url=useFileUrl(file,voice);
    function releaseMic() {
        clearInterval(timer.current);
        stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;
        meterContext.current?.close().catch(() => {});
        meterContext.current = null;
    }
    useEffect(()=>{
        live.current=true;
        return ()=>{
            live.current=false;
            if (recorder.current?.state==='recording') recorder.current.stop();
            recorder.current=null;
            releaseMic();
        };
    },[]);
    function select(next, isVoice=false) {
        prepared.current=null;
        setVoice(isVoice);setFile(null);setIssue('');setDescription('');
        if (next && (!next.size || next.size>maxAttachmentBytes)) setIssue('Choose a file between 1 byte and 8 MB.');
        else setFile(next);
    }
    async function record() {
        if (lock.current) return;
        lock.current=true;setIssue('');setPhase('permission');
        try {
            if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw Error('Voice recording is unavailable on this device.');
            // Unlock Web Audio during the mic tap, before a permission prompt can consume the gesture.
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (AudioContext) {
                try {
                    meterContext.current = new AudioContext();
                    meterContext.current.resume().catch(() => {});
                } catch { /* Metering is optional. */ }
            }
            const media=await navigator.mediaDevices.getUserMedia({audio:true});
            if (!live.current) {media.getTracks().forEach(t=>t.stop());return;}
            stream.current=media;
            const mime=['audio/mp4','audio/webm;codecs=opus','audio/ogg;codecs=opus'].find(t=>MediaRecorder.isTypeSupported(t));
            const rec=new MediaRecorder(media,mime?{mimeType:mime}:undefined);
            recorder.current=rec;
            const chunks=[];
            rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
            rec.onerror=()=>{
                if (recorder.current!==rec) return;
                recorder.current=null;releaseMic();lock.current=false;
                if (live.current) {setIssue('Recording stopped unexpectedly.');setPhase('idle');}
            };
            rec.onstop=()=>{
                if (recorder.current!==rec) return;
                recorder.current=null;releaseMic();lock.current=false;
                if (!live.current) return;
                const type=rec.mimeType.split(';')[0], ext=type==='audio/mp4'?'m4a':type==='audio/ogg'?'ogg':'webm';
                select(new File(chunks,'Voice message.'+ext,{type}),true);
                setPhase('idle');
            };
            rec.start(500);setPhase('recording');setSeconds(0);
            const start=Date.now();
            timer.current=setInterval(()=>{const elapsed=Math.floor((Date.now()-start)/1000);setSeconds(elapsed);
                if (elapsed>=180 && rec.state==='recording') rec.stop();
            },250);
        } catch(e) {releaseMic();lock.current=false;if(live.current){setPhase('idle');setIssue(e.name==='NotAllowedError'?'Allow microphone access to record a voice message.':e.message);}}
    }
    function discardRecording() {
        const rec = recorder.current;
        if (rec?.state !== 'recording') return;
        recorder.current = null; // Ignore the final chunk and stop event for this take.
        rec.stop();
        releaseMic();
        lock.current = false;
        setPhase('idle');
    }
    async function submit(e) {
        e.preventDefault();
        if (!file) {onText(e);return;}
        if (lock.current || status!=='ready') return;
        lock.current=true;setPhase('sending');setIssue('');
        try {
            if (!prepared.current) {
                const details=voice ? await describeVoice(file) : {description};
                if (!live.current) return;
                prepared.current=await encryptAttachment(file,voice,details);
            }
            if (!prepared.current.url) {
                const encrypted=prepared.current;
                const uploaded=await communityApi.uploadAttachment(encrypted.bytes);
                if (uploaded.id!==encrypted.id) throw Error('The upload could not be verified.');
                await storeAttachment(owner,encrypted.id,encrypted.bytes);
                prepared.current={id:uploaded.id,url:uploaded.url,tags:encrypted.tags};
            }
            if (!live.current) return;
            await onFile(prepared.current);
            if (live.current) select(null);
        } catch(e) {if(live.current)setIssue(e.message || 'Could not send. Try again.');}
        finally {lock.current=false;if(live.current)setPhase('idle');}
    }
    const busy=phase!=='idle' || sending;
    const photo=previewImage(file?.type);
    return <>
        {status==='offline' && <div className="pilot-status">Chat is offline. <button type="button" onClick={onReconnect}>Reconnect</button></div>}
        {(issue || error) && <p className="pilot-status" role="alert">{issue || error}</p>}
        {file && <div className="dm-draft-file"><div>{!photo && <strong>{voice?'Voice message':file.name}</strong>}
            <FilePreview file={file} url={url} voice={voice}/><small>{Math.max(1,Math.ceil(file.size/1024))} KB</small>
            {photo && <input type="text" aria-label="Photo description" placeholder="Add a description"
                maxLength={maxPhotoDescriptionLength} disabled={busy} value={description}
                onChange={e=>{setDescription(e.target.value);prepared.current=null;}}/>}</div>
            <button type="button" aria-label="Discard attachment" disabled={busy} onClick={()=>select(null)}><Trash2 size={18}/></button></div>}
        <form className="pilot-composer dm-media-composer" onSubmit={submit}>
            {phase === 'recording' ? <>
                <button type="button" className="dm-record-discard" aria-label="Discard recording" onClick={discardRecording}><Trash2 size={20}/></button>
                <div className="dm-record-meter">
                    <span role="status" className="sr-only">Recording voice message</span>
                    <span className="dm-record-light" aria-hidden="true" />
                    <span role="timer" aria-label="Recording duration" className="dm-record-time">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
                    <LiveVoiceWaveform audioContext={meterContext.current} stream={stream.current} />
                </div>
                <button type="button" className="btn btn-primary" aria-label="Stop recording" title="Stop and review" onClick={()=>{if(recorder.current?.state==='recording')recorder.current.stop();}}><Square size={16} fill="currentColor"/></button>
            </> : <>
                <button type="button" className="pilot-icon-button" aria-label="Add attachment" disabled={busy} onClick={()=>setSheet(true)}><Plus size={21}/></button>
                {phase==='permission' ? <span className="dm-recording" role="status">Opening microphone…</span> : file ? <span className="dm-recording">{phase==='sending'?'Sending…':'Ready to send'}</span> :
                <input type="text" aria-label={label} maxLength={2500} placeholder={label} value={draft} onChange={e=>onChange(e.target.value)}/>}
                {file || draft.trim() ? <button className="btn btn-primary" aria-label="Send message" disabled={busy || status!=='ready'}><Send size={18}/></button> :
                <button className="btn btn-primary" type="button" aria-label="Record voice message" disabled={busy || status!=='ready'} onClick={record}><Mic size={19}/></button>}
            </>}
        </form>
        {['camera','photos','files'].map(kind=><input key={kind} hidden type="file" aria-label={'Choose '+kind} ref={el=>{pickers.current[kind]=el;}}
            accept={kind==='files'?undefined:'image/*'} capture={kind==='camera'?'environment':undefined} onChange={e=>{const next=e.target.files?.[0];e.target.value='';if(next)select(next);}}/>)}
        {sheet && <ModerationSheet title="Add attachment" className="community-context-sheet" onClose={()=>setSheet(false)}>
            <div className="community-menu-group">{[[Camera,'Camera','camera'],[ImageIcon,'Photos','photos'],[Folder,'Files','files']].map(([Icon,label,kind])=>
                <button className="community-menu-item" key={kind} onClick={()=>{setSheet(false);pickers.current[kind]?.click();}}><Icon size={20}/>{label}</button>)}</div>
        </ModerationSheet>}
    </>;
}

