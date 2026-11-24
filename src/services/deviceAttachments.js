import { communityApi } from './api';
import { decryptAttachment } from './privateAttachment';
import { sessionGeneration } from './session';

const transfers = new Map();
let database;
export function hasPhoneMediaStore() {
    return !!window.Capacitor?.isNativePlatform?.() && !!window.Capacitor?.isPluginAvailable?.('ChatMediaStore');
}
function webDatabase() {
    if (!database) database = new Promise((resolve,reject) => {
        const request = indexedDB.open('bies-encrypted-chat-media', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('files');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => { db.close(); database = null; };
            resolve(db);
        };
    }).catch(error => { database = null; throw error; });
    return database;
}
async function webFile(owner, id, bytes) {
    const db = await webDatabase();
    return new Promise((resolve,reject) => {
        const tx = db.transaction('files', bytes ? 'readwrite' : 'readonly');
        const files = tx.objectStore('files'), key = [owner,id];
        const request = bytes ? files.put(bytes,key) : files.get(key);
        tx.oncomplete = () => resolve(bytes ? undefined : request.result);
        tx.onabort = () => reject(tx.error || Error('Local storage unavailable'));
    });
}
function encode(bytes) {
    return new Promise((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob([bytes]));
    });
}
export async function storeAttachment(owner,id,bytes) {
    if (!hasPhoneMediaStore()) return webFile(owner,id,bytes);
    await (await import('./nativeAttachmentStore.js')).store.put({owner,id,data:await encode(bytes)});
}
export async function eraseAccountAttachments(owner) {
    if (!/^[a-f0-9]{64}$/.test(owner)) return;
    if (hasPhoneMediaStore()) {
        await (await import('./nativeAttachmentStore.js')).store.eraseAccount({owner});
    }
    if (!window.indexedDB) return;
    const db = await webDatabase();
    await new Promise((resolve,reject) => {
        const tx = db.transaction('files','readwrite');
        tx.objectStore('files').delete(IDBKeyRange.bound([owner],[owner,[]]));
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
    });
}
async function readLocal(owner,id) {
    if (!hasPhoneMediaStore()) return webFile(owner,id);
    const {data} = await (await import('./nativeAttachmentStore.js')).store.get({owner,id});
    return data && Uint8Array.from(atob(data),char=>char.charCodeAt(0)).buffer;
}
async function load(owner, meta, generation) {
    try {
        const local = await readLocal(owner,meta.id);
        if (local) return {file:await decryptAttachment(meta,local), saved:true};
    } catch { /* Try to restore an unreadable local copy while the relay still has it. */ }
    const bytes = await communityApi.downloadAttachment(meta.id);
    const file = await decryptAttachment(meta,bytes);
    if (sessionGeneration() !== generation) throw Error('Account changed');
    try {
        await storeAttachment(owner,meta.id,bytes);
        return {file,saved:true};
    } catch { return {file,saved:false}; }
}
export async function receiveAttachment(owner,message) {
    const meta = message.attachment;
    const generation = sessionGeneration();
    // Verification includes the encryption parameters in the signed message.
    const key = [generation,owner,meta.id,meta.key,meta.iv,meta.name,meta.type].join('|');
    let transfer = transfers.get(key);
    if (!transfer) {
        transfer = load(owner,meta,generation).finally(() => transfers.delete(key));
        transfers.set(key,transfer);
    }
    const result = await transfer;
    if (sessionGeneration() !== generation) throw Error('Account changed');
    if (result.saved && hasPhoneMediaStore() && !message.attachmentSaved && message.recipient === owner) {
        try {
            await communityApi.write('attachments/'+meta.id+'/received',{messageId:message.id});
        } catch { return {...result, confirmed:false}; }
    }
    return {...result,confirmed:result.saved};
}

// Pick up incoming private media while this member's inbox syncs, including files
// they haven't tapped. One transfer at a time bounds memory on older phones.
export function phoneDeliveryQueue(owner) {
    const queue = new Map(), retryAt = new Map();
    let running = false, closed = false;
    async function drain() {
        if (running || closed) return;
        running = true;
        try {
            while (!closed && queue.size) {
                const [id,message] = queue.entries().next().value;
                try {
                    const result = await receiveAttachment(owner,message);
                    retryAt.set(id,result.confirmed ? Infinity : Date.now()+60_000);
                } catch (error) { retryAt.set(id,error.status===410 ? Infinity : Date.now()+60_000); }
                queue.delete(id);
            }
        } finally { running = false; }
    }
    return {
        update(messages) {
            if (closed || !hasPhoneMediaStore()) return;
            const current = new Set(messages.map(m=>m.id));
            for (const id of retryAt.keys()) if (!current.has(id)) retryAt.delete(id);
            for (const id of queue.keys()) if (!current.has(id)) queue.delete(id);
            for (const m of messages) {
                if (m.attachment && !m.attachmentSaved && m.recipient===owner && (!m.group || m.author!==owner) &&
                    !(retryAt.get(m.id)>Date.now())) queue.set(m.id,m);
            }
            void drain();
        },
        close() { closed = true; queue.clear(); retryAt.clear(); },
    };
}
