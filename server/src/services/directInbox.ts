import prisma from '../lib/prisma';

type Person = { id:string; userId?:string };
export async function directInbox(owner:string, pubkey:string, people:Person[], groups:string[]) {
    const visible=people.map(p=>p.id);
    const [sent,received,groupRows,alerts] = await Promise.all([
        prisma.communityMessage.groupBy({by:['recipient'],where:{channel:'direct',author:pubkey,recipient:{in:visible},removedAt:null},_max:{createdAt:true}}),
        prisma.communityMessage.groupBy({by:['author'],where:{channel:'direct',recipient:pubkey,author:{in:visible},removedAt:null},_max:{createdAt:true}}),
        prisma.communityMessage.groupBy({by:['channel'],where:{channel:{in:groups},recipient:pubkey,author:{in:visible},removedAt:null},_max:{createdAt:true}}),
        prisma.notification.groupBy({by:['data'],where:{userId:owner,type:'NEW_MESSAGE',isRead:false},_count:{_all:true}}),
    ]);
    const entries:Record<string,{time:number;unread:number}>={};
    function entry(id:string) { return entries[id] ??= {time:0,unread:0}; }
    function latest(id:string|null,date:Date|null) { if(id && date) entry(id).time=Math.max(entry(id).time,date.getTime()); }
    for (const row of sent) latest(row.recipient,row._max.createdAt);
    for (const row of received) latest(row.author,row._max.createdAt);
    for (const row of groupRows) latest(row.channel,row._max.createdAt);
    const links=new Map(people.map(p=>['/messages?contact='+p.userId,p.id]));
    for (const id of groups) links.set('/messages?group='+id,id);
    const permitted=new Set(people.map(p=>p.userId));
    for (const row of alerts) {
        const data=JSON.parse(row.data);
        const id=links.get(data.link);
        if (id && permitted.has(data.senderId)) entry(id).unread+=row._count._all;
    }
    return entries;
}
