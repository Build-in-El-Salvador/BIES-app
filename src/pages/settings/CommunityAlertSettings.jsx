import { useTranslation } from 'react-i18next';
import { Bell, Folder, Hash, Smartphone } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useCommunityAlerts } from '../../components/community/useCommunityAlerts';
import { SettingsPage, SettingsGroup, SettingsRow, SettingsSelect } from '../../components/settings/SettingsUI';

export default function CommunityAlertSettings() {
    const { t }=useTranslation();
    const { user }=useAuth();
    const { data,busy,error,save,refresh }=useCommunityAlerts(user?.nostrPubkey);
    const label=key=>t('communityAlerts.'+key);
    function choice(scope,title,icon) {
        const entry=data.prefs[scope];
        const value=entry?.muted ? 'muted' : entry?.alerts || (scope==='default' ? 'mentions' : '');
        const options=[
            ...(scope==='default' ? [] : [{value:'',label:label('inherit')}]),
            ...['all','mentions','none'].map(value=>({value,label:label(value)})),
            ...(value==='muted' ? [{value:'muted',label:label('muted')}] : []),
        ];
        return <SettingsRow key={scope} icon={icon} label={title}>
            <SettingsSelect value={value} label={title} disabled={busy} options={options}
                onChange={alerts=>save(scope,{alerts,muted:false})}/>
        </SettingsRow>;
    }
    return <SettingsPage title={label('title')} back="/settings">
        {error && <p role="alert" className="set-error">{label('failed')} <button type="button" onClick={refresh}>{label('retry')}</button></p>}
        {!data && !error && <p role="status">{label('loading')}</p>}
        {data && <>
            <SettingsGroup footer={label('about')}>
                {choice('default',label('default'),Bell)}
                <SettingsRow icon={Smartphone} label={label('push')} to="/settings/notifications"/>
            </SettingsGroup>
            {data.categories.map(category=><SettingsGroup title={category.name} key={category.id}>
                {choice('category:'+category.id,label('category'),Folder)}
                {data.rooms.filter(room=>room.categoryId===category.id).map(room=>choice('room:'+room.id,'#'+room.name,Hash))}
            </SettingsGroup>)}
        </>}
    </SettingsPage>;
}
