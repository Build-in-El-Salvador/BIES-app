import { useEffect, useState } from 'react';
import { communityApi } from '../services/api';
import { readDirect } from '../services/memberChat';

function snippet(message) {
    if (message.fileTags) {
        const field = key => message.fileTags.find(tag => tag[0] === key)?.[1] || '';
        if (field('bies-media') === 'voice') return 'Voice message';
        if (field('file-type').startsWith('image/')) return 'Photo';
        if (field('file-type').startsWith('video/')) return 'Video';
        return 'Attachment';
    }
    const chars = Array.from(String(message.content || '').replace(/\s+/gu, ' ').trim());
    return chars.length > 100 ? chars.slice(0,100).join('') + '…' : chars.join('');
}

// Clear decrypted text when the surface closes or the account changes. Only the
// recipient's authenticated bell can request a preview, including for older DMs.
export function useDirectPreviews(user, notifications, open) {
    const pubkey = user?.nostrPubkey;
    const ids = open && pubkey ? (notifications || []).filter(n => n.type === 'NEW_MESSAGE' && /^dm-[a-f0-9]{64}$/.test(n.id))
        .slice(0,50).map(n=>n.id.slice(3)).sort().join(',') : '';
    const [result,setResult] = useState(null);
    useEffect(() => {
        let active = true;
        setResult(null);
        if (!ids) return;
        async function load() {
            const {messages} = await communityApi.write('direct/previews', {ids:ids.split(',')});
            const previews = {};
            for (const row of messages) {
                if (!active) return;
                try {
                    previews['dm-'+row.id] = snippet(row.envelope ? await readDirect(row,pubkey) : row);
                } catch { /* A locked signer can still open the notification. */ }
            }
            if (active) setResult({pubkey,ids,previews});
        }
        load().catch(()=>{});
        return () => { active = false; };
    },[pubkey,ids]);
    return ids && result?.pubkey === pubkey && result.ids === ids ? result.previews : {};
}
