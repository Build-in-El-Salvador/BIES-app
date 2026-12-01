import { useTranslation } from 'react-i18next';

const states = {
    active:['Active','Activa'], free:['Free','Gratuita'], grace:['In grace period','En período de gracia'],
    expired:['Expired','Vencida'], pending:['Pending','Pendiente'], suspended:['Suspended','Suspendida'],
    inactive:['Inactive','Inactiva'], unmatched:['No verified Satlantis match','Sin cuenta de Satlantis verificada'],
    organizer:['Member access','Acceso de miembro'], unavailable:['Membership data unavailable','Datos de membresía no disponibles'],
};
const periods = {monthly:['Monthly','Mensual'],annual:['Annual','Anual'],quarterly:['Quarterly','Trimestral']};

/** A membership status in words ("Active", "Expired"…). */
export const membershipStatus = (status, lang) => (states[status] || states.unavailable)[Number(String(lang).startsWith('es'))];

export default function MembershipDetails({membership}) {
    const { i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    const m = membership || {status:'unavailable'};
    const fmt = value => new Intl.DateTimeFormat(i18n.language,{dateStyle:'medium',timeZone:'America/El_Salvador'}).format(new Date(value));
    const status = (states[m.status] || states.unavailable)[Number(es)];
    return <div className="membership-details">
        <strong>{[m.tier, status].filter(Boolean).join(' · ')}</strong>
        {m.organizer && <div>{m.organizer === 'owner' ? (es ? 'Creador de la comunidad' : 'Community creator') : (es ? 'Coadministrador de la comunidad' : 'Community co-admin')}</div>}
        {m.exception && <div>{m.exception === 'admin'
            ? (es ? 'Acceso a la app: administrador de BIES' : 'App access: BIES admin')
            : m.exception === 'moderator' ? (es ? 'Acceso a la app: moderador de BIES' : 'App access: BIES moderator')
            : (es ? 'Acceso a la app dado por un administrador' : 'App access given by an admin')}</div>}
        {m.tier && <>
            {m.period && <div>{periods[m.period]?.[Number(es)] || m.period}</div>}
            <div>{es ? 'Inicio de membresía' : 'Membership start'} · {m.joinedAt ? fmt(m.joinedAt) : (es ? 'Sin informar' : 'Not provided')}</div>
            <div>{es ? 'Vencimiento' : 'Expiry'} · {m.expiresAt ? fmt(m.expiresAt) : (es ? 'Sin fecha indicada' : 'No date listed')}</div>
            {m.status === 'grace' && <div>{es ? 'Acceso hasta' : 'Access until'} · {fmt(m.graceEndsAt)}</div>}
        </>}
    </div>;
}
