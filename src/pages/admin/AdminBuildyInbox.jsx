import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Archive, Inbox, MessageCircle, Search } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Empty, GroupBox, Tag } from '../../design/kit';
import { MemberAvatar } from '../directory/listingParts';
import { SegLabel, StaffError, StaffNote, StaffQueue, dayLabel, useDebounced } from './staffParts';
import { ChatThread, Composer, Handling, LeadCard, RequestCard, useBuildyLive } from './BuildyChatParts';
import { SwitchRow } from './AdminExplorerSettings';
import { statusTag } from './AdminExplorer';
import { BuildyMenu, MenuHint, Notice, RowMenuButton, handBackNotice, shortName, useNotice } from './BuildyMenu';
import { AlertBoxes, TeamActions } from './TeamActions';

const FILTERS = ['reply', 'buildy', 'enquiries', 'all'];
/** A WhatsApp number as people dial it: "+503 7000 0000". */
const shownNumber = (number) => { const local = /^\+503(\d{4})(\d{4})$/.exec(number || ''); return local ? '+503 ' + local[1] + ' ' + local[2] : number || ''; };
const LIST = '/admin/buildy/inbox';

/** A chat as the ⋯ menu sees it (BuildyMenu.jsx): an enquiry, or an applicant's chat (their application). */
const menuRecord = (t, chat, sub) => ({
    kind: chat.kind || 'enquiry', id: chat.id, name: shownNumber(chat.name) || t('lks.inbox.noName'), sub,
    status: chat.status || '', withStaff: chat.withStaff, groupInvited: Boolean(chat.groupInvited), owesReply: Boolean(chat.owesReply),
    needsReply: Boolean(chat.needsReply), replied: chat.replied || null, canRemindCall: Boolean(chat.canRemindCall),
    canHandBack: Boolean(chat.canHandBack), archived: Boolean(chat.archived), application: chat.application || '',
    lastId: chat.lastId ?? chat.messages?.at(-1)?.id,
});

/**
 * Staff → Buildy → Inbox (/admin/buildy/inbox): every WhatsApp chat on the
 * BIES number, newest first, updating as messages come in. General enquiries
 * open here (/admin/buildy/inbox/:id), where staff answer them or watch
 * Buildy's menu answer them; Explorer applicants' chats open on their
 * application page.
 */
export default function AdminBuildyInbox() {
    return <Routes>
        <Route index element={<InboxList />} />
        <Route path=":id" element={<ChatRoute />} />
        <Route path="*" element={<Navigate to={LIST} replace />} />
    </Routes>;
}

function InboxList() {
    const { t, i18n } = useTranslation();
    const location = useLocation();
    const [params, setParams] = useSearchParams();
    const archivedView = params.get('show') === 'archived';
    const filter = archivedView ? 'archived' : FILTERS.includes(params.get('show')) ? params.get('show') : 'reply';
    const [menu, setMenu] = useState(null);
    const [notice, setNotice] = useNotice();
    useEffect(() => { if (location.state?.notice) setNotice(location.state.notice); }, [location.state]);
    const [search, setSearch] = useState(params.get('q') || '');
    const q = useDebounced(search.trim());
    const [data, setData] = useState({ chats: [], counts: null, bells: null, liveAlerts: null, status: 'loading' });
    const [alertsBusy, setAlertsBusy] = useState(false);
    const [alertsError, setAlertsError] = useState('');
    const ask = useRef(0);

    // A live update reloads quietly, without the loading line; after an action ('after'), it still says when it couldn't.
    const load = useCallback(async (quiet = false) => {
        const n = ++ask.current;
        if (!quiet) setData((d) => ({ ...d, status: 'loading' }));
        try {
            const res = await adminApi.explorerInbox({ filter, q });
            if (n === ask.current) setData({ chats: res?.chats || [], counts: res?.counts || null, bells: res?.bells || null, liveAlerts: Boolean(res?.liveAlerts), status: 'ready' });
        } catch {
            if (n === ask.current && quiet !== true) setData((d) => ({ ...d, status: 'error' }));
        }
    }, [filter, q]);
    useEffect(() => { load(); }, [load]);
    useBuildyLive(() => load(true));

    async function setAlerts(on) {
        if (alertsBusy) return;
        setAlertsBusy(true);
        setAlertsError('');
        setData((d) => ({ ...d, liveAlerts: on }));
        try {
            const res = await adminApi.saveBuildyLiveAlerts(on);
            setData((d) => ({ ...d, liveAlerts: Boolean(res?.liveAlerts) }));
        } catch {
            setData((d) => ({ ...d, liveAlerts: !on }));
            setAlertsError(t('lks.inbox.liveAlertsFailed'));
        } finally {
            setAlertsBusy(false);
        }
    }

    const remember = (changes) => setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value); else next.delete(key);
        }
        return next;
    }, { replace: true });
    useEffect(() => { if ((params.get('q') || '') !== q) remember({ q }); }, [q]);

    const count = (key) => data.counts?.[key];
    const empty = q ? { icon: Search, title: t('lks.explorer.empty.match'), hint: t('lks.inbox.empty.matchHint') }
        : { icon: archivedView ? Archive : Inbox, title: t('lks.inbox.empty.' + filter), hint: t('lks.inbox.empty.' + filter + 'Hint') };
    const archived = count('archived');

    const undone = (next) => { setNotice(next || ''); load('after'); };
    const alerts = data.liveAlerts === null ? null : <div className="lks-inbox-alerts">
        <GroupBox>
            <SwitchRow label={t('lks.inbox.liveAlerts')} hint={t('lks.inbox.liveAlertsHint')} checked={data.liveAlerts} disabled={alertsBusy} onChange={setAlerts} />
        </GroupBox>
        {alertsError && <StaffError>{alertsError}</StaffError>}
    </div>;

    return <StaffQueue title={t(archivedView ? 'lks.inbox.archivedTitle' : 'lks.inbox.title')}
        before={archivedView ? <>
            <button type="button" className="lk-textlink lks-back-link" onClick={() => { setNotice(''); remember({ show: '' }); }}>{t('lks.inbox.backToList')}</button>
            <Notice text={notice} onUndone={undone} />
        </> : <>{alerts}<Notice text={notice} onUndone={undone} /></>}
        search={search} onSearch={setSearch} searchLabel={t('lks.inbox.search')}
        seg={archivedView ? undefined : {
            items: FILTERS.map((key) => [key, <SegLabel key={key} label={t('lks.inbox.filters.' + key)} count={count(key)} bell={data.bells?.[key]} />]),
            value: filter, onChange: (key) => remember({ show: key === 'reply' ? '' : key }),
        }}
        state={data.status} onRetry={() => load()} empty={empty}
        rows={data.chats.map((chat) => {
            const [kindTag, kindTone] = chat.kind === 'application' ? statusTag(t, chat.status, false, chat.status === 'interview' && chat.withStaff)
                : [t('lks.inbox.enquiry'), undefined];
            // One tag: what needs doing first, then whether Buildy has it.
            const [tag, tone] = chat.needsReply ? [t('lks.inbox.needsReply'), 'warm']
                : chat.live ? [t('lks.inbox.live'), 'good']
                    : !chat.withStaff && chat.kind === 'enquiry' ? [t('lks.inbox.withBuildy'), undefined] : [kindTag, kindTone];
            const topic = chat.topic ? t('lks.inbox.topic.' + (chat.topic === 'media' ? 'media' : 'sponsor'))
                : chat.teamTopic ? t('lks.inbox.request.topics.' + chat.teamTopic) : '';
            const preview = (chat.unread ? '● ' : '') + chat.preview;
            return { id: chat.kind + chat.id, title: shownNumber(chat.name) || t('lks.inbox.noName'),
                // A message that never reached them says so first: the end of the line is cut off on a phone.
                meta: [chat.undelivered && t('lks.inbox.undelivered'), dayLabel(chat.lastAt, t, i18n.language), topic, preview].filter(Boolean).join(' · '),
                tag, tone, className: 'lks-oneline', bell: chat.bell,
                lead: <MemberAvatar person={{ name: chat.name || '?' }} />,
                to: chat.kind === 'application' ? '/admin/buildy/explorer/' + encodeURIComponent(chat.id) : LIST + '/' + encodeURIComponent(chat.id),
                onMenu: () => setMenu(menuRecord(t, chat, chat.kind === 'application' ? kindTag : chat.withStaff ? t('lks.inbox.enquiry') : t('lks.inbox.withBuildy'))) };
        })}>
        {data.chats.length > 0 && <MenuHint />}
        {!archivedView && archived > 0 && <button type="button" className="lk-textlink lks-archived-link" onClick={() => { setNotice(''); remember({ show: 'archived' }); }}>
            {t('lks.inbox.archivedLink', { count: archived })}</button>}
        {menu && <BuildyMenu record={menu} onClose={() => setMenu(null)} onDone={(result) => { setMenu(null); setNotice(result?.notice || ''); load('after'); }} />}
    </StaffQueue>;
}

function ChatRoute() {
    const { id } = useParams();
    return <EnquiryChat key={id} id={id} />;
}

/**
 * One general enquiry: who has it (Buildy's menu or the team), what Buildy
 * found out from a sponsor or media enquiry, what they asked the team for,
 * the Explorer application they signed up with here, the chat as it happens,
 * and a reply box while WhatsApp's 24 hours are open.
 */
function EnquiryChat({ id }) {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const [state, setState] = useState({ chat: null, status: 'loading' });
    const [menu, setMenu] = useState(false);
    const [notice, setNotice] = useNotice();
    const ask = useRef(0);
    const load = useCallback(async () => {
        const n = ++ask.current;
        try {
            const chat = await adminApi.explorerChat(id);
            if (n === ask.current) setState({ chat, status: 'ready' });
        } catch (err) {
            if (n === ask.current) setState((s) => ({ chat: s.chat, status: err?.status === 404 ? 'missing' : 'error' }));
        }
    }, [id]);
    useEffect(() => { load(); }, [load]);
    useBuildyLive(load, (chat) => chat.kind === 'enquiry' && chat.id === id);

    const { chat, status } = state;
    if (status === 'missing') return <Empty icon={MessageCircle} title={t('lks.inbox.missing')}>
        <p>{t('lks.inbox.missingHint')}</p>
        <Btn variant="secondary" to={LIST}>{t('lks.inbox.title')}</Btn>
    </Empty>;
    if (!chat) return status === 'error' ? <StaffError onRetry={load}>{t('lks.inbox.loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>;

    const number = shownNumber(chat.number);
    const name = chat.name || number || t('lks.inbox.noName');
    const buildyTalking = !chat.withStaff;
    const record = menuRecord(t, { ...chat, kind: 'enquiry', name: chat.name || chat.number, archived: Boolean(chat.archivedAt), application: chat.application?.id || '' },
        [buildyTalking ? t('lks.inbox.withBuildy') : t('lks.inbox.enquiry'), chat.name ? number : ''].filter(Boolean).join(' · '));
    const first = chat.name ? shortName(chat.name) : name;
    const menuDone = (result) => {
        setMenu(false);
        if (result?.deleted) { navigate(LIST, { replace: true, state: { notice: result.notice } }); return; }
        setNotice(result?.notice || '');
        load();
    };
    return <>
        <div className="lks-applicant">
            <MemberAvatar person={{ name }} />
            <div>
                <h1 className="lk-title">{name}</h1>
                <p className="lk-meta">
                    {chat.live ? <Tag tone="good">{t('lks.inbox.live')}</Tag> : <Tag>{buildyTalking ? t('lks.inbox.withBuildy') : t('lks.inbox.enquiry')}</Tag>}
                    {number && chat.name && <span>{number}</span>}
                </p>
            </div>
            <RowMenuButton name={name} onClick={() => setMenu(true)} />
        </div>
        {status === 'error' && <StaffError onRetry={load}>{t('lks.inbox.loadFailed')}</StaffError>}
        <Notice text={notice} onUndone={(next) => { setNotice(next || ''); load(); }} />
        <AlertBoxes actions={chat.actions} lang={i18n.language} onChange={load} setNotice={setNotice} />
        {chat.archivedAt && <StaffNote>{t('lks.inbox.archivedNote')}</StaffNote>}
        <LeadCard lead={chat.lead} />
        <RequestCard request={chat.request} />
        {chat.application && <div className="lks-callout lks-signed-up">
            <p>{t('lks.inbox.signedUp')}</p>
            <Btn variant="secondary" to={'/admin/buildy/explorer/' + encodeURIComponent(chat.application.id)}>{t('lks.inbox.openApplication')}</Btn>
        </div>}
        {chat.teamReason && <StaffNote>{t('lks.inbox.teamReason', { reason: chat.teamReason })}</StaffNote>}
        {/* Once they've signed up, the chat carries on with the application: staff answer from there. */}
        {!chat.application && <Handling buildyTalking={buildyTalking} showStaff={chat.canHandBack} withStaffBy={chat.withStaffBy} canHandBack={chat.canHandBack}
            buildyText={t('lks.inbox.buildyAnswering')} onChange={load}
            take={() => adminApi.takeOverExplorerChat(chat.id)} back={() => adminApi.handBackExplorerChat(chat.id)} onHandedBack={(res) => setNotice(handBackNotice(t, res, first))} />}
        <ChatThread messages={chat.messages} contactName={name} lang={i18n.language} />
        {!chat.application && <Composer windowOpen={chat.windowOpen} blocked closed={t('lks.inbox.windowClosedPhone')}
            hint={buildyTalking ? t('lks.inbox.takesOver') : undefined} last={chat.messages.at(-1)} needsReply={chat.needsReply} replied={chat.replied}
            onReplied={async (replied, seen) => { try { await adminApi.setReplied('enquiry', chat.id, replied, seen); setNotice(''); } finally { await load(); } }}
            onSend={async (text) => { const res = await adminApi.replyExplorerChat(chat.id, text); load(); return res; }} />}
        <TeamActions actions={chat.actions} record={{ kind: 'enquiry', id: chat.id, name }} first={first} lang={i18n.language} onChange={load} />
        {menu && <BuildyMenu record={record} onClose={() => setMenu(false)} onDone={menuDone} />}
    </>;
}
