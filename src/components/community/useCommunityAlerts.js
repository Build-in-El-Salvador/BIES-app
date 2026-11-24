import { useCallback, useEffect, useRef, useState } from 'react';
import { communityApi } from '../../services/api';

export function useCommunityAlerts(owner) {
    const [record,setRecord]=useState(null);
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState(false);
    const revision=useRef(0);
    const saving=useRef(false);
    const refresh=useCallback(async()=>{
        if (!owner || saving.current) return;
        const request=++revision.current;
        try {
            let data=await communityApi.read('alerts');
            if (revision.current!==request) return;
            let legacy={};
            try { legacy=JSON.parse(localStorage.getItem('bies.community.preferences.'+owner)) || {}; } catch { /* no saved choices */ }
            const scopes=[...data.rooms.map(r=>'room:'+r.id),...data.categories.map(c=>'category:'+c.id)];
            const entries=scopes.filter(k=>!data.prefs[k] && (legacy[k]?.alerts || legacy[k]?.muted)).map(scope=>({
                scope, alerts:legacy[scope].alerts || '', muted:!!legacy[scope].muted,
            }));
            if (entries.length) {
                for (let i=0;i<entries.length;i+=100) await communityApi.write('alerts/import',{entries:entries.slice(i,i+100)});
                data=await communityApi.read('alerts');
            }
            if (revision.current===request) {setRecord({owner,data});setError(false);}
        } catch { if (revision.current===request) setError(true); }
    },[owner]);
    useEffect(()=>{
        setError(false);
        refresh();
        window.addEventListener('focus',refresh);
        return ()=>{++revision.current;window.removeEventListener('focus',refresh);};
    },[refresh]);
    const data=record && record.owner===owner ? record.data : null;
    const save=async(scope,patch)=>{
        if (!data || saving.current) return false;
        saving.current=true;setBusy(true);setError(false);
        const request=++revision.current;
        try {
            const entry=await communityApi.write('alerts',{scope,...patch});
            if(revision.current===request) setRecord({owner,data:{...data,prefs:{...data.prefs,[scope]:entry}}});
            return true;
        } catch {if(revision.current===request)setError(true);return false;}
        finally {saving.current=false;setBusy(false);}
    };
    return {data,busy,error,refresh,save};
}
