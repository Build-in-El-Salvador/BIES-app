import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Inbox, MessageCircle, Search } from 'lucide-react';
import { adminApi } from '../../services/api';
import { Btn, Empty, Tag } from '../../design/kit';
import { MemberAvatar } from '../directory/listingParts';
import { StaffError, StaffQueue, dayLabel, useDebounced } from './staffParts';
import { ChatThread, Composer } from './BuildyChatParts';
import { statusTag } from './AdminExplorer';

const FILTERS = ['reply', 'enquiries', 'all'];
/** A WhatsApp number as people dial it: "+503 7000 0000". */
const shownNumber = (number) => { const local = /^\+503(\d{4})(\d{4})$/.exec(number || ''); return local ? '+503 ' + local[1] + ' ' + local[2] : number || ''; };
const LIST = '/admin/buildy/inbox';

/**
 * Staff → Buildy → Inbox (/admin/buildy/inbox): every WhatsApp chat on the
 * BIES number, newest first. General enquiries open here
 * (/admin/buildy/inbox/:id), where staff answer them; Explorer applicants'
 * chats open on their application page. Buildy never answers an enquiry.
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
    const [params, setParams] = useSearchParams();
    const filter = FILTERS.includes(params.get('show')) ? params.get('show') : 'reply';
    const [search, setSearch] = useState(params.get('q') || '');
    const q = useDebounced(search.trim());
    const [data, setData] = useState({ chats: [], counts: null, status: 'loading' });
    const ask = useRef(0);

    const load = useCallback(async () => {
        const n = ++ask.current;
        setData((d) => ({ ...d, status: 'loading' }));
        try {
            const res = await adminApi.explorerInbox({ filter, q });
            if (n === ask.current) setData({ chats: res?.chats || [], counts: res?.counts || null, status: 'ready' });
        } catch {
            if (n === ask.current) setData((d) => ({ ...d, status: 'error' }));
        }
    }, [filter, q]);
    useEffect(() => { load(); }, [load]);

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
        : { icon: Inbox, title: t('lks.inbox.empty.' + filter), hint: t('lks.inbox.empty.' + filter + 'Hint') };

    return <StaffQueue title={t('lks.inbox.title')}
        search={search} onSearch={setSearch} searchLabel={t('lks.inbox.search')}
        seg={{
            items: FILTERS.map((key) => [key, <>{t('lks.inbox.filters.' + key)}{count(key) != null && <span className="lks-seg-count">{count(key)}</span>}</>]),
            value: filter, onChange: (key) => remember({ show: key === 'reply' ? '' : key }),
        }}
        state={data.status} onRetry={load} empty={empty}
        rows={data.chats.map((chat) => {
            const [tag, tone] = chat.kind === 'application' ? statusTag(t, chat.status, false, chat.status === 'interview' && chat.withStaff)
                : [t('lks.inbox.enquiry'), undefined];
            const shownTag = chat.needsReply ? t('lks.inbox.needsReply') : tag;
            const preview = (chat.unread ? '● ' : '') + chat.preview;
            return { id: chat.kind + chat.id, title: shownNumber(chat.name) || t('lks.inbox.noName'),
                meta: [dayLabel(chat.lastAt, t, i18n.language), preview].filter(Boolean).join(' · '),
                tag: shownTag, tone: chat.needsReply ? 'warm' : tone, className: 'lks-oneline',
                lead: <MemberAvatar person={{ name: chat.name || '?' }} />,
                to: chat.kind === 'application' ? '/admin/buildy/explorer/' + encodeURIComponent(chat.id) : LIST + '/' + encodeURIComponent(chat.id) };
        })} />;
}

function ChatRoute() {
    const { id } = useParams();
    return <EnquiryChat key={id} id={id} />;
}

/** One general enquiry: the chat, and a reply box while WhatsApp's 24 hours are open. */
function EnquiryChat({ id }) {
    const { t, i18n } = useTranslation();
    const [state, setState] = useState({ chat: null, status: 'loading' });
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

    const { chat, status } = state;
    if (status === 'missing') return <Empty icon={MessageCircle} title={t('lks.inbox.missing')}>
        <p>{t('lks.inbox.missingHint')}</p>
        <Btn variant="secondary" to={LIST}>{t('lks.inbox.title')}</Btn>
    </Empty>;
    if (!chat) return status === 'error' ? <StaffError onRetry={load}>{t('lks.inbox.loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>;

    const number = shownNumber(chat.number);
    const name = chat.name || number || t('lks.inbox.noName');
    return <>
        <div className="lks-applicant">
            <MemberAvatar person={{ name }} />
            <div>
                <h1 className="lk-title">{name}</h1>
                <p className="lk-meta"><Tag>{t('lks.inbox.enquiry')}</Tag>{number && chat.name && <span>{number}</span>}</p>
            </div>
        </div>
        {status === 'error' && <StaffError onRetry={load}>{t('lks.inbox.loadFailed')}</StaffError>}
        <ChatThread messages={chat.messages} contactName={name} lang={i18n.language} />
        <Composer windowOpen={chat.windowOpen} blocked closed={t('lks.inbox.windowClosedPhone')}
            onSend={async (text) => { const res = await adminApi.replyExplorerChat(chat.id, text); load(); return res; }} />
    </>;
}
