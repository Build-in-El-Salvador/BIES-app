import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { membershipApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import MembershipDetails from '../../components/MembershipDetails';
import { SettingsGroup, SettingsPage, SettingsRow } from '../../components/settings/SettingsUI';

export default function MembershipSettings() {
    const {user} = useAuth();
    const es = useTranslation().i18n.language.startsWith('es');
    const [info,setInfo] = useState(null);
    useEffect(() => {
        let active = true;
        membershipApi.me().then(data => {if (active) setInfo(data);}).catch(() => {if (active) setInfo({status:'unavailable'});});
        return () => {active=false;};
    },[user.id]);
    return <SettingsPage title={es ? 'Membresía de BIES' : 'BIES membership'} back={user.communityAccess ? '/settings' : '/events'}>
        <SettingsGroup>
            <div className="set-pad">{info ? <MembershipDetails membership={info} /> : (es ? 'Cargando…' : 'Loading…')}</div>
            <SettingsRow icon={ExternalLink} label={es ? 'Administrar membresía en Satlantis' : 'Manage membership on Satlantis'}
                href="https://www.satlantis.io/communities/1000093" external />
        </SettingsGroup>
    </SettingsPage>;
}
