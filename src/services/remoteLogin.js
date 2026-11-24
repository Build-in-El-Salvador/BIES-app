import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import { Relay } from 'nostr-tools/relay';
import { remoteLoginTarget } from '../../server/src/shared/remoteLogin.ts';

const KIND = 24133;
const now = () => Math.floor(Date.now() / 1000);

export function parseRemoteLogin(text) {
    if (typeof text !== 'string' || text.length > 8192) return null;
    try {
        const url = new URL(text.trim().replace(/^nostr:(?=nostrconnect:\/\/)/i, ''));
        if (url.protocol !== 'nostrconnect:' || !/^[a-f0-9]{64}$/i.test(url.hostname) ||
            url.username || url.password || url.port || !['','/'].includes(url.pathname) || url.hash) return null;
        const query = url.searchParams;
        const secret = query.get('secret');
        if (!secret || secret.length > 256 || query.getAll('secret').length !== 1) return null;
        const relays = [...new Set(query.getAll('relay').map(value => {
            const relay = new URL(value);
            if (relay.protocol !== 'wss:' || relay.username || relay.password || relay.hash) throw Error();
            return relay.href;
        }))];
        if (!relays.length || relays.length > 12) return null;
        const meta = JSON.parse(query.get('metadata') || '{}');
        const name = String(query.get('name') || meta?.name || '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,100);
        let website = '';
        try {
            const app = new URL(query.get('url') || meta?.url);
            if (app.protocol === 'https:' && !app.username && !app.password) website = app.origin;
        } catch { /* Website is optional and self-reported. */ }
        return { client: url.hostname.toLowerCase(), secret, relays, name, website };
    } catch { return null; }
}

// Each QR gets a disposable transport identity. The member's signer is called
// only by approve(), from the review button, for exactly the displayed event.
export function createRemoteLogin(pair, owner, { onRequest, onEnded, onUnsupported, onIdentity }) {
    const secretKey = generateSecretKey();
    const signerKey = getPublicKey(secretKey);
    const conversation = nip44.utils.getConversationKey(secretKey, pair.client);
    const sockets = new Set(), ready = new Set(), seen = new Set();
    const expires = now() + 300;
    let connecting = pair.relays.length;
    let paired = false;
    let closed = false, pending = null, signing = false, delivered = false;
    const lifetime = setTimeout(() => end('expired'), 300_000);

    function close() {
        if (closed) return;
        closed = true;
        clearTimeout(lifetime);
        for (const socket of sockets) socket.close();
        sockets.clear(); ready.clear(); seen.clear();
        secretKey.fill(0); conversation.fill(0); pending = null;
    }
    function end(reason) {
        if (closed) return;
        close(); onEnded(reason);
    }
    function packet(id, result, error) {
        return finalizeEvent({
            kind: KIND, created_at: now(), tags: [['p',pair.client]],
            content: nip44.encrypt(JSON.stringify(error ? { id, error } : { id, result }),conversation),
        },secretKey);
    }
    function send(id, result, error) {
        if (closed) return Promise.reject(Error('Session closed'));
        const event = packet(id,result,error);
        return Promise.any([...ready].map(socket => socket.publish(event)));
    }
    function receive(event) {
        if (closed || now() >= expires || event.kind !== KIND || event.pubkey !== pair.client ||
            !event.tags.some(tag => tag[0] === 'p' && tag[1] === signerKey) ||
            Math.abs(event.created_at-now()) > 300 || event.content.length > 24000 || !verifyEvent(event)) return;
        let request;
        try { request = JSON.parse(nip44.decrypt(event.content,conversation)); } catch { return; }
        if (!request || typeof request.id !== 'string' || !request.id || request.id.length > 128 ||
            !Array.isArray(request.params) || typeof request.method !== 'string' || seen.has(request.id)) return;
        if (seen.size >= 128) { end('expired'); return; }
        seen.add(request.id);
        const { id, method, params } = request;
        const reply = (result, error) => send(id,result,error).catch(() => end('offline'));
        switch (method) {
            case 'ping': return reply('pong');
            case 'get_public_key': return reply(owner).then(() => { if (!closed) onIdentity?.(); });
            case 'connect':
                if (params[0] !== signerKey || (params[1] && params[1] !== pair.secret)) return reply(null,'Invalid connection');
                return reply('ack');
            case 'switch_relays': return reply('null');
            case 'logout': return reply('ack').then(() => end('disconnected'));
            case 'sign_event': {
                if (pending || delivered) return reply(null,'Scan a new QR for another sign-in');
                let template;
                try { template = JSON.parse(params[0]); } catch { /* Invalid request below. */ }
                const target = remoteLoginTarget(template,owner);
                if (!target) {
                    onUnsupported?.();
                    return reply(null,'Only current sign-in requests are supported');
                }
                const { kind, created_at, tags, content } = template;
                pending = { id, template:{ kind, created_at, tags, content, pubkey:owner }, target };
                onRequest(pending);
                return;
            }
            default: return reply(null,'Unsupported method');
        }
    }

    return {
        close,
        async start() {
            // Install REQ before announcing the pairing on each relay.
            await Promise.any(pair.relays.map(async url => {
                const socket = new Relay(url, {enableReconnect:false});
                sockets.add(socket);
                const disconnected = () => {
                    ready.delete(socket);
                    if (paired && !connecting && !ready.size) end('offline');
                };
                socket.onclose = disconnected;
                try {
                    await socket.connect({timeout:8000});
                    if (closed) throw Error('Session closed');
                    socket.subscribe([{kinds:[KIND],authors:[pair.client],'#p':[signerKey],limit:0}], { onevent:receive });
                    ready.add(socket);
                    await socket.publish(packet(crypto.randomUUID(),pair.secret));
                    paired = true;
                } catch (error) {
                    socket.close();
                    throw error;
                } finally {
                    connecting--;
                    if (!socket.connected) disconnected();
                }
            }));
        },
        async decline() {
            const request = pending;
            pending = null; delivered = true;
            try { if (request) await send(request.id,null,'User declined'); }
            finally { close(); }
        },
        async approve(sign) {
            const request = pending;
            if (!request || closed || signing) throw Error('No pending request');
            signing = true;
            try {
                if (!remoteLoginTarget(request.template,owner) || now() >= expires) throw Error('Request expired');
                // A publish retry can reuse the approved signature (and a hosted account's one-use code).
                if (!request.signed) {
                    const signed = await sign(request.template);
                    if (!signed || signed.pubkey !== owner || signed.id !== getEventHash(request.template) || !verifyEvent(signed)) {
                        throw Error('The signature did not match this account or request.');
                    }
                    request.signed = signed;
                }
                if (closed || pending !== request || now() >= expires) throw Error('Session closed');
                await send(request.id,JSON.stringify(request.signed));
                delivered = true; pending = null;
            } finally { signing = false; }
        },
    };
}
