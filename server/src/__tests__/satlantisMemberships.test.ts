import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessDeadline, day, membershipStatus, readMembership } from '../services/satlantisMembershipPolicy';
import { renewalPhase } from '../services/satlantisRenewals';
import { generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure';
import { communityId, createRosterReader, setRenewalTerms, ProviderError, fetchRoster, paidUntil, satlantisAccess, verifyPersonalMembership,
    forgetMember, ownAccount, rememberMembershipLink, setMembershipLinks, connectOrganizer, disconnectOrganizer, rosterStatus } from '../services/satlantisMemberships';

const now = Date.parse('2026-11-24T15:00:00Z');
const end = '2026-12-01T00:00:00Z';
const key = 'a'.repeat(64);
const member = {id:9, communityId, accountId:7, account:{id:7,pubKey:key}, tierId:1000084,
    engagementStage:'member', isExpired:false, isInvited:false, isBanned:false, expiryDate:end};
const subscription = {accountId:7, communityId, tierId:1000084, status:'active', currentPeriodEnd:end};
afterEach(() => { setRenewalTerms([]); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('BIES membership on Satlantis', () => {
    it('admits current Builder and Pioneer memberships, including the remaining paid period after turning off renewal', () => {
        expect(paidUntil({...member, openSubscriptions:[{...subscription, cancelAtPeriodEnd:true}]}, 7, now)).toBe(Date.parse(end));
        expect(paidUntil({...member, tierId:1000085}, 7, now)).toBe(Date.parse(end));
        expect(paidUntil(member, 7, Date.parse(end))).toBe(0);
    });
    it.each([{tierId:1000083}, {tierId:123}, {accountId:8}, {communityId:12}, {engagementStage:'event_attendee'},
        {isExpired:true}, {isInvited:true}, {isBanned:true}, {expiryDate:'invalid'}, {startDate:end},
        {openSubscriptions:[]}, {openSubscriptions:[{...subscription,status:'past_due'}]},
        {openSubscriptions:[{...subscription,status:'cancelled'}]}, {openSubscriptions:[{...subscription,status:'pending_payment'}]},
        {openSubscriptions:[{...subscription,accountId:8}]}])('denies inactive or unrelated records %j', patch => {
        expect(paidUntil({...member, ...patch}, 7, now)).toBe(0);
    });
    it('indexes free and paid members and fetches billing details for paid tiers', async () => {
        const pages = [[member], [{...member, id:11, accountId:8, account:{id:8,pubKey:'b'.repeat(64)}, tierId:1000083}]];
        const get = vi.fn(async (path:string) => { if(path.endsWith('/admins')) return {admins:[]}; if(path.endsWith('/members/9')) return member; const page = 3-pages.length; return {records:pages.shift(),pagination:{page,limit:1,total:2,totalPages:2}}; });
        const snapshot = await fetchRoster('fixture',get,now);
        expect(snapshot.keys.get(key)).toBe(7);
        expect(snapshot.accounts.get(7)?.expiresAt).toBe(Date.parse(end));
        expect([...snapshot.accounts.keys()]).toEqual([7,8]);
        expect(get).toHaveBeenCalledTimes(4);
    });
    it('matches accepted organizers by verified account or pubkey without requiring a paid subscription', async () => {
        const role = {accountId:7,account:member.account,communityId,type:'admin',invitationAcceptedAt:'2026-11-03T10:00:00Z'};
        const owner = {...role,type:'owner',invitationAcceptedAt:null,accountId:8,account:{id:8,pubKey:'b'.repeat(64)}};
        const roles = [role,owner,...[9,10,11,3443293].map((id,i)=>({...role,accountId:id,account:{id,pubKey:String(i).repeat(64)},
            ...(i===0 && {invitationAcceptedAt:null}), ...(i===1 && {communityId:123}),...(i===2 && {invitationDeclinedAt:end})}))];
        const get = async (path:string) => path.endsWith('/admins') ? {admins:roles} : {records:[],pagination:{page:1,limit:100,total:0,totalPages:0}};
        const result = await fetchRoster('fixture',get,now);
        expect([...result.organizers.entries()]).toEqual([[7,'admin'],[8,'owner']]);
        expect(result.keys.get(key)).toBe(7);
        expect(result.accounts.size).toBe(0);
    });
    it('recognizes a paid member who originally joined by invitation only with subscription evidence', () => {
        expect(paidUntil({...member,isInvited:true,openSubscriptions:[subscription]},7,now)).toBe(Date.parse(end));
        expect(paidUntil({...member,isInvited:true,engagementStage:'invited',openSubscriptions:[subscription]},7,now)).toBe(0);
    });
    it('rejects a missing or duplicate page', async () => {
        let page = 0;
        await expect(fetchRoster('fixture', async () => ({records:[member],pagination:{page:++page,limit:1,total:2,totalPages:2}}), now)).rejects.toThrow();
        await expect(fetchRoster('fixture', async () => ({records:[],pagination:{page:1,limit:100,total:5,totalPages:1}}), now)).rejects.toThrow();
    });
    it('binds personal access to the authenticated account, expires stale proof and removes a fresh downgrade', async () => {
        vi.useFakeTimers(); vi.setSystemTime(now);
        let record = member;
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(record)));
        expect(await verifyPersonalMembership(key,7,'fixture')).toBe(true);
        expect(satlantisAccess(key, now)).toBe(true);
        expect(satlantisAccess('b'.repeat(64), now)).toBe(false);
        expect(satlantisAccess(key, now+180_000)).toBe(false);
        record = {...member, tierId:1000083};
        expect(await verifyPersonalMembership(key,7,'fixture')).toBe(false);
        expect(satlantisAccess(key, now)).toBe(false);
    });
    it('while the roster is stale, a member who has just paid gets in on their own proof', async () => {
        vi.useFakeTimers(); vi.setSystemTime(now);
        const newcomer = 'c'.repeat(64);
        const paid = {...member, id:12, accountId:9, account:{id:9, pubKey:newcomer}};
        vi.stubGlobal('fetch', vi.fn(async (url:string) => {
            if (url.endsWith('/admins')) return Response.json({admins:[]});
            if (url.includes('/members?')) return Response.json({records:[], pagination:{page:1, limit:100, total:0, totalPages:0}});
            return Response.json(paid); // their own membership, read with their session
        }));
        try {
            await connectOrganizer('fixture'); // a roster without them
            // Ten minutes on, Satlantis can't be read: the roster is stale, but still used.
            vi.setSystemTime(now + 10 * 60_000);
            expect(rosterStatus().connected).toBe(false);
            expect(satlantisAccess(newcomer, Date.now())).toBe(false);
            expect(await verifyPersonalMembership(newcomer, 9, 'fixture')).toBe(true);
            expect(satlantisAccess(newcomer, Date.now())).toBe(true);
            // Not once the proof is old: it's checked again every minute while the roster is stale.
            expect(satlantisAccess(newcomer, Date.now() + 4 * 60_000)).toBe(false);
        } finally { disconnectOrganizer(); forgetMember(newcomer); }
    });
});


describe('Satlantis renewal policy', () => {
    const expiry = Date.parse(end);
    it.each([['monthly',7],['annual',30],[undefined,7]] as const)('enforces the %s grace deadline at the exact boundary', (period,days) => {
        const m = readMembership({...member, startDate:'2026-01-01T00:00:00Z',
            openSubscriptions:[{...subscription,period,currentPeriodStart:'2026-11-01T00:00:00Z'}]},7,now)!;
        expect(m.expiresAt).toBe(expiry);
        expect(membershipStatus(m,expiry-1)).toBe('active');
        expect(renewalPhase(m,expiry-7*day)).toBe('upcoming');
        expect(renewalPhase(m,expiry)).toBe('grace');
        expect(accessDeadline(m,expiry+days*day-1)).toBe(expiry+days*day);
        expect(accessDeadline(m,expiry+days*day)).toBe(0);
        expect(membershipStatus(m,expiry+days*day)).toBe('expired');
    });
    it('allows grace for a confirmed overdue term, and denies pending, removed, and banned records', () => {
        const term = {...subscription,period:'annual',currentPeriodStart:'2025-12-01T00:00:00Z',status:'past_due'};
        const record = {...member,isExpired:true,openSubscriptions:[term]};
        expect(accessDeadline(readMembership(record,7,expiry),expiry)).toBe(expiry+30*day);
        for (const edit of [{isBanned:true},{isInvited:true,engagementStage:'invited'},{tierId:1000083},{engagementStage:'unknown'},
            {openSubscriptions:[{...term,status:'pending_payment'}]},
            {openSubscriptions:[{...term,status:'cancelled',cancellationReason:'member_removed'}]}]) {
            expect(accessDeadline(readMembership({...record,...edit},7,expiry),expiry)).toBe(0);
        }
    });
    it('admits one BIES account per membership: a linked Satlantis account stops admitting its own key separately', () => {
        const keys = new Map([[key, 7]]);
        const other = 'c'.repeat(64);
        try {
            setMembershipLinks([]);
            expect(ownAccount(keys, key)).toBe(7);
            setMembershipLinks([{pubkey:other, accountId:7}]);
            expect(ownAccount(keys, key)).toBeUndefined();
            rememberMembershipLink(key, 7); // the account's own key links it instead
            expect(ownAccount(keys, key)).toBe(7);
            forgetMember(key);
            expect(ownAccount(keys, key)).toBe(7);
            rememberMembershipLink(other, 7);
            forgetMember(other); // a deleted linked account frees it again
            expect(ownAccount(keys, key)).toBe(7);
        } finally { setMembershipLinks([]); }
    });
    it('uses a verified closed subscription after natural expiry and rejects other termination reasons', async () => {
        setRenewalTerms([{accountId:7,subscriptionId:12,tierId:1000084,expiresAt:end}]);
        const summary = {...member,tierId:null,isExpired:true,openSubscriptions:[]};
        let reason='subscription_expired';
        const get = async (path:string) => path.endsWith('/admins') ? {admins:[]} : path.endsWith('/members/9') ? summary : path.endsWith('/subscriptions/12') ?
            {...subscription,id:12,period:'annual',status:'cancelled',cancellationReason:reason,currentPeriodStart:'2025-12-01T00:00:00Z'} :
            {records:[summary],pagination:{page:1,limit:100,total:1,totalPages:1}};
        expect(accessDeadline((await fetchRoster('fixture',get,expiry)).accounts.get(7),expiry)).toBe(expiry+30*day);
        reason='member_removed';
        expect(accessDeadline((await fetchRoster('fixture',get,expiry)).accounts.get(7),expiry)).toBe(0);
    });
});

describe('unattended BIES roster reader', () => {
    const secret = generateSecretKey();
    const identity = {id:3443293, pubkey:getPublicKey(secret)};
    const serviceAccount = {id:identity.id, pubKey:identity.pubkey};
    function provider() {
        const state = {listed:true, type:'community_admin_invitation', community:communityId,
            responseId:identity.id, unauthorized:false, accepted:false};
        const get = vi.fn(async (path:string, token?:string, body?:unknown, method?:string): Promise<unknown> => {
            if (path === '/login/nostr') {
                const proof = body as Event;
                expect(verifyEvent(proof)).toBe(true);
                expect(proof.pubkey).toBe(identity.pubkey);
                expect(proof.tags).toEqual([['auth','satlantis']]);
                return {account:{...serviceAccount, id:state.responseId}, token:'service-fixture'};
            }
            if (path === '/communities/' + communityId) return {id:communityId, admins:state.listed ? [serviceAccount] : []};
            expect(token).toBe('service-fixture');
            if (path.startsWith('/secure/getNotifications')) return {notifications:[{type:state.type,payload:{communityId:state.community}}]};
            if (path.endsWith('/admins/accept-invitation')) {
                expect(method).toBe('PUT'); state.listed = true; state.accepted = true; return {};
            }
            if (path.endsWith('/admins')) return {admins:[]};
            if (path.endsWith('/members/9')) return member;
            expect(path.startsWith('/secure/communities/' + communityId + '/members?')).toBe(true);
            if (state.unauthorized) throw new ProviderError(401);
            return {records:[member], pagination:{page:1,limit:100,total:1,totalPages:1}};
        });
        const loadKey = vi.fn(async () => Buffer.from(secret));
        return {state, get, loadKey, read:createRosterReader('fixture.key', get, loadKey, identity)};
    }
    it('refreshes new service sessions after expiry, provider rejection and a process restart', async () => {
        vi.useFakeTimers(); vi.setSystemTime(now);
        const {state,get,loadKey,read} = provider();
        expect((await read()).keys.has(key)).toBe(true);
        await read(); expect(loadKey).toHaveBeenCalledTimes(1);
        vi.setSystemTime(now + 46 * 60_000);
        await read(); expect(loadKey).toHaveBeenCalledTimes(2);
        state.unauthorized = true; await expect(read()).rejects.toMatchObject({status:401});
        state.unauthorized = false; await read(); expect(loadKey).toHaveBeenCalledTimes(3);
        await createRosterReader('fixture.key', get, loadKey, identity)();
        expect(loadKey).toHaveBeenCalledTimes(4);
    });
    it('accepts only an organizer invite for BIES and stops reading when the role is removed', async () => {
        const {state,read} = provider(); state.listed = false;
        state.type = 'community_membership_invitation';
        await expect(read(true)).rejects.toMatchObject({status:403});
        state.type = 'community_admin_invitation'; state.community = 99;
        await expect(read(true)).rejects.toMatchObject({status:403});
        expect(state.accepted).toBe(false);
        state.community = communityId;
        await read(true); expect(state.accepted).toBe(true);
        state.listed = false; state.type = 'removed';
        await expect(read()).rejects.toMatchObject({status:403});
    });
    it('rejects a different local key before sign-in and a mismatched provider identity before roster access', async () => {
        const {state,get,read} = provider();
        await expect(createRosterReader('wrong.key', get, async () => Buffer.from(generateSecretKey()), identity)()).rejects.toThrow('Invalid roster reader key');
        expect(get).not.toHaveBeenCalled();
        state.responseId = 17;
        await expect(read()).rejects.toThrow('Unexpected Satlantis reader identity');
        expect(get).toHaveBeenCalledTimes(1);
    });
});
