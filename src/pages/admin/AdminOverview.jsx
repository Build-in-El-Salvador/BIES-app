import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Bot, Calendar, ChevronRight, ClipboardList, Flag, Folder, GraduationCap, MessageSquare, SlidersHorizontal, Trophy, Users } from 'lucide-react';
import { adminApi } from '../../services/api';
import { COURSES_ENABLED, MEMBER_TEST } from '../../config/featureFlags';

export default function AdminOverview() {
    const { i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    const text = (en, spanish) => es ? spanish : en;
    const [counts, setCounts] = useState({});
    useEffect(() => {
        let active = true;
        const load = (key, request, count) => request.then(r => {
            const value = count(r);
            if (active && Number.isSafeInteger(value)) setCounts(prev => ({...prev,[key]:value}));
        }).catch(() => {});
        load('members',adminApi.users({limit:1}),r => r.pagination?.total);
        load('reports',adminApi.reports({status:'OPEN',limit:1}),r => r.total ?? r.pagination?.total);
        if (MEMBER_TEST) load('buildy',adminApi.buildyJobs(),r => r.jobs?.length);
        return () => {active = false;};
    },[]);
    const tools = [
        ['users',text('Member management','Gestión de miembros'),Users],
        ['events',text('Events','Eventos'),Calendar],
        ['features',text('Feature controls','Control de funciones'),SlidersHorizontal],
        ...(MEMBER_TEST ? [['buildy',text('Buildy jobs','Tareas de Buildy'),Bot]] : []),
        ['projects',text('Opportunities','Oportunidades'),Folder],
        ...(COURSES_ENABLED ? [['courses',text('Courses','Cursos'),GraduationCap]] : []),
        ['points',text('Points','Puntos'),Trophy],['audit-log',text('Audit log','Registro de auditoría'),ClipboardList],
    ];
    return <><h1>{text('Staff','Equipo')}</h1>
        <div className="staff-stats">{[['reports',text('Open reports','Reportes abiertos'),'reports'],['members',text('Members','Miembros'),'users'],...(MEMBER_TEST ? [['buildy',text('Buildy jobs','Tareas de Buildy'),'buildy']] : [])].map(([key,label,path]) => <Link key={key} to={'/admin/'+path}><b>{counts[key] ?? '—'}</b><span>{label}</span></Link>)}</div>
        <h2>{text('Review queues','Pendientes de revisión')}</h2>
        <div className="staff-queues">{[['reports',text('Reports','Reportes'),Flag],['feedback',text('Feedback','Comentarios'),MessageSquare]].map(([path,label,Icon]) => <Link key={path} to={'/admin/'+path}><Icon size={20}/><span>{label}</span><ChevronRight size={16}/></Link>)}</div>
        <h2>{text('Administration','Administración')}</h2>
        <div className="staff-tools">{tools.map(([path,label,Icon]) => <Link key={path} to={'/admin/'+path}><Icon size={22}/><span>{label}</span></Link>)}</div>
    </>;
}
