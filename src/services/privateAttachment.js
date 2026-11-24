export const maxAttachmentBytes = 8 * 1024 * 1024;
export const maxPhotoDescriptionLength = 180;
const waveformPattern = /^[0-9a-f]{32}$/;
const toHex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
const fromHex = value => Uint8Array.from(value.match(/../g), byte => parseInt(byte,16));
const digest = async bytes => toHex(await crypto.subtle.digest('SHA-256',bytes));
const hex64=/^[a-f0-9]{64}$/;
const safeName = name => String(name || 'File').replace(/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'_').slice(0,140) || 'File';
const safeType = type => /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) ? type : 'application/octet-stream';
export const previewImage = type => ['image/jpeg','image/png','image/gif','image/webp','image/avif'].includes(type);
const playableAudio = type => ['audio/mp4','audio/mpeg','audio/aac','audio/ogg','audio/webm','audio/wav','audio/x-m4a'].includes(type);

export async function describeVoice(file) {
    const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OfflineContext) return {};
    try {
        const decoder = new OfflineContext(1, 1, 8000);
        const audio = await decoder.decodeAudioData(await file.arrayBuffer());
        const samples = audio.getChannelData(0);
        const peaks = Array.from({ length: 32 }, (_, bar) => {
            const start = Math.floor(bar * samples.length / 32);
            const end = Math.floor((bar + 1) * samples.length / 32);
            let peak = 0;
            for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]));
            return peak;
        });
        const max = Math.max(...peaks, 0.01);
        const waveform = peaks.map(peak => Math.round(15 * Math.sqrt(peak / max)).toString(16)).join('');
        return { duration: audio.duration, waveform };
    } catch {
        return {};
    }
}

export async function encryptAttachment(file, voice = false, { description, duration, waveform } = {}) {
    if (!file.size || file.size > maxAttachmentBytes) throw Error('Choose a file between 1 byte and 8 MB.');
    const key = await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({name:'AES-GCM',iv},key,await file.arrayBuffer());
    const id = await digest(bytes);
    const type=safeType(file.type.split(';')[0].toLowerCase());
    const tags=[['x',id],['file-type',type],['encryption-algorithm','aes-gcm'],
        ['decryption-key',toHex(await crypto.subtle.exportKey('raw',key))],['decryption-nonce',toHex(iv)],
        ['name',safeName(file.name)],['size',String(bytes.byteLength)],['bies-media',voice?'voice':'file']];
    if (previewImage(type) && description?.trim()) tags.push(['description', description.trim().slice(0, maxPhotoDescriptionLength)]);
    if (voice && Number.isFinite(duration) && duration > 0) tags.push(['duration', String(duration)]);
    if (voice && waveformPattern.test(waveform || '')) tags.push(['waveform', waveform]);
    return {bytes,id,tags};
}
export function readAttachment(tags, id) {
    if (!Array.isArray(tags) || !hex64.test(id || '')) throw Error('Invalid attachment');
    const field=k=>tags.find(t=>Array.isArray(t) && t[0]===k)?.[1];
    const key=field('decryption-key'), iv=field('decryption-nonce');
    if (field('x')!==id || field('encryption-algorithm')!=='aes-gcm' || !hex64.test(key || '') || !/^[a-f0-9]{24}$/.test(iv || '')) throw Error('Invalid attachment');
    const type=safeType(field('file-type')), name=safeName(field('name'));
    const voice=field('bies-media')==='voice' && playableAudio(type);
    const description=field('description');
    const duration=Number(field('duration'));
    const waveform=field('waveform');
    return {id,key,iv,type,name,voice,label:voice?'Voice message':previewImage(type)?'Photo':name,
        description:previewImage(type) && typeof description === 'string' ? description.slice(0, maxPhotoDescriptionLength) : undefined,
        duration:voice && Number.isFinite(duration) && duration > 0 ? duration : undefined,
        waveform:voice && typeof waveform === 'string' && waveformPattern.test(waveform) ? waveform : undefined};
}
export async function decryptAttachment(attachment, bytes) {
    if (bytes.byteLength > maxAttachmentBytes+16 || await digest(bytes)!==attachment.id) throw Error('This file could not be verified.');
    const key=await crypto.subtle.importKey('raw',fromHex(attachment.key),'AES-GCM',false,['decrypt']);
    const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:fromHex(attachment.iv)},key,bytes);
    return new File([clear],attachment.name,{type:attachment.type});
}

