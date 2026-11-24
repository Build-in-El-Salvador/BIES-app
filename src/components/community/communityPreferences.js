import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { npubEncode } from 'nostr-tools/nip19';
import { alertLevel, mentionsMember, roomKey } from '../../../server/src/shared/communityAlerts.ts';
export { alertLevel, categoryKey, roomKey } from '../../../server/src/shared/communityAlerts.ts';
export const cursorOf = message => String(message.time).padStart(16,'0')+'-'+message.id;

function load(key) {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}

// Preferences and read markers are private to the signed-in account on this device.
export function useCommunityPreferences(pubkey, section='community') {
    const key='bies.'+section+'.preferences.'+pubkey;
    const [prefs,setPrefs]=useState(()=>load(key));
    useEffect(()=>{
        const sync=e=>{if (e.key===key || e.key===null) setPrefs(load(key));};
        window.addEventListener('storage',sync);
        return ()=>window.removeEventListener('storage',sync);
    },[key]);
    const update=useCallback(change=>{
        const current=load(key);
        const next=change(current);
        if (next===current) return;
        localStorage.setItem(key,JSON.stringify(next));
        setPrefs(next);
    },[key]);
    return [prefs,update];
}

export function markRoomsRead(prefs, ids, latest) {
    const next={...prefs};
    let changed=false;
    for (const id of ids) {
        const key=roomKey(id), cursor=latest[id];
        if (!cursor || cursor<=(prefs[key]?.read || '')) continue;
        next[key]={...prefs[key],read:cursor};
        changed=true;
    }
    return changed ? next : prefs;
}

export function useChannelActivity({messages,rooms,owner,name,openId,enabled,ready,serverPrefs}) {
    const [local,update]=useCommunityPreferences(owner);
    const prefs=useMemo(()=>{
        const merged={...local};
        for (const [key,value] of Object.entries(serverPrefs || {})) merged[key]={...local[key],...value};
        return merged;
    },[local,serverPrefs]);
    const [notice,setNotice]=useState(null);
    const previous=useRef(null);
    const latest=useMemo(()=>{
        const result={};
        for (const msg of Object.values(messages)) {
            if (msg.author===owner) continue;
            const cursor=cursorOf(msg);
            if (cursor>(result[msg.room] || '')) result[msg.room]=cursor;
        }
        return result;
    },[messages,owner]);
    const markRead=useCallback(ids=>update(current=>markRoomsRead(current,ids,latest)),[latest,update]);
    useEffect(()=>{
        if (!enabled || !ready || !openId) return;
        const read=()=>{if (document.visibilityState==='visible') markRead([openId]);};
        read();
        document.addEventListener('visibilitychange',read);
        return ()=>document.removeEventListener('visibilitychange',read);
    },[enabled,ready,openId,markRead]);
    useEffect(()=>{
        if (!enabled || !ready) return;
        const prior=previous.current;
        previous.current=latest;
        if (!prior || prior===latest || document.visibilityState!=='visible') return;
        const byRoom=new Map(rooms.map(r=>[r.id,r]));
        const incoming=Object.values(messages).filter(msg=>{
            const room=byRoom.get(msg.room);
            if (!room || room.id===openId || msg.author===owner || cursorOf(msg)<=(prior[room.id] || '')) return false;
            const mode=alertLevel(room,prefs);
            return mode==='all' || (mode==='mentions' && mentionsMember(msg.content,[name,owner,/@npub1/i.test(msg.content) && /^[a-f0-9]{64}$/.test(owner) ? npubEncode(owner) : null]));
        });
        if (incoming.length) {
            incoming.sort((a,b)=>cursorOf(a).localeCompare(cursorOf(b)));
            setNotice(incoming.at(-1).room);
        }
    },[enabled,ready,latest,messages,rooms,prefs,openId,owner,name]);
    useEffect(()=>{
        if (!notice) return;
        const timer=setTimeout(()=>setNotice(null),6500);
        return ()=>clearTimeout(timer);
    },[notice]);
    return {prefs,update,latest,markRead,notice,setNotice};
}
