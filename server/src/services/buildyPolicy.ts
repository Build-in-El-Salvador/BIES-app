import type { Prisma } from '@prisma/client';
import { categoryKey, roomKey } from '../shared/communityAlerts';

const defaults = {
    welcomeEn: 'Welcome to BIES, {member}! I’m Buildy. What are you building, where are you based, and who would you like to meet? Introduce yourself here and answer whichever questions you like.',
    welcomeEs: '¡Bienvenido a BIES, {member}! Soy Buildy. Cuéntanos un poco sobre ti: ¿qué estás construyendo, en qué parte de El Salvador estás y con quién te gustaría conectar? Responde aquí con lo que quieras compartir.',
};
const order = [{position:'asc'},{name:'asc'}] satisfies Prisma.CommunityCategoryOrderByWithRelationInput[];

export async function buildyDirectory(tx: Prisma.TransactionClient) {
    const [categories, policies, rules] = await Promise.all([
        tx.communityCategory.findMany({orderBy:order, select:{id:true, name:true, channels:{
            orderBy:order, where:{archived:false}, select:{id:true,name:true,staffOnly:true,readOnly:true},
        }}}),
        tx.buildyPolicy.findMany(),
        tx.buildyJob.findMany({where:{kind:'moderation',enabled:true},orderBy:[{name:'asc'},{id:'asc'}],
            select:{id:true,name:true,body:true,scope:true,staffOnly:true}}),
    ]);
    const byScope = new Map(policies.map(row => [row.scope, row]));
    function localRules(key:string, staffOnly=false) {
        return rules.filter(rule=>rule.scope===key && (!key.startsWith('room:') || rule.staffOnly===staffOnly));
    }
    function scope(key: string) {
        return byScope.get(key) ?? {scope:key, revision:0, welcomeEn:'', welcomeEs:'', instructions:'', destination:null};
    }
    const community = scope('default');
    const communityRules = localRules('default');
    const base = inherit(community,{...defaults,instructions:''},communityRules);
    const groups = categories.map(cat => {
        const policy = scope(categoryKey(cat.id));
        const inherited = base;
        const rules = localRules(policy.scope);
        const effective = inherit(policy, inherited,rules);
        const destination = policy.destination ?? (cat.channels.some(channel => channel.id === 'introductions') ? 'introductions' : '');
        const rooms = cat.channels.map(channel => {
            const room = scope(roomKey(channel.id));
            const rules = localRules(room.scope,channel.staffOnly);
            return {...channel, policy:room, rules, inherited:effective, effective:inherit(room,effective,rules)};
        });
        return {id:cat.id,name:cat.name,policy,inherited,effective,rooms,rules,
            destination:rooms.some(room=>room.id===destination && !room.staffOnly && !room.readOnly) ? destination : ''};
    });
    return {community:{policy:community,rules:communityRules,inherited:{...defaults,instructions:''},effective:base},categories:groups};
}

type TextPolicy = {welcomeEn:string; welcomeEs:string; instructions:string};
function inherit(policy:TextPolicy, parent:TextPolicy,rules:{body:string}[]):TextPolicy {
    return {
        welcomeEn:policy.welcomeEn || parent.welcomeEn,
        welcomeEs:policy.welcomeEs || parent.welcomeEs,
        instructions:[parent.instructions,policy.instructions,...rules.map(rule=>rule.body)].filter(Boolean).join('\n\n'),
    };
}

export function formatWelcome(template:string, name:string) {
    // Use a replacement function so a dollar sign in a profile name stays literal.
    const mention = '@' + name.trim();
    return template.includes('{member}') ? template.replaceAll('{member}', () => mention) : mention + ' ' + template;
}
