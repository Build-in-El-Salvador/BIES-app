// Messages' pages, as in the design study: the inbox, the contact picker
// (New message, and Add members for a group), New group, a group's members
// and settings, and a conversation's shared files.
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, ArchiveRestore, Book, Check, ChevronRight, Eye, EyeOff, Flag, Folder, Info, LogOut, Mail, MailOpen, MessageCircle, MoreHorizontal, Pin, PinOff, Search, Shield, Star, UserMinus, UserPlus, Users } from 'lucide-react';
import { Badge, Btn, Empty, Field, GroupBox, PageTitle, Row, SearchField, SectionHead, STROKE } from '../../design/kit';
import { TopSheet } from '../../design/sheets';
import { previewImage } from '../../services/privateAttachment';
import { AttachmentMessage } from './PrivateMedia';
import SwipeConversation from './SwipeConversation';
import { Face, HoldButton } from './ChatParts';
import { PageBack, PersonRows } from './CommunityPages';
import { firstName, hiddenContact, matchesAll } from './chatFormat';

export const MAX_GROUP_FRIENDS = 11;

export function canMessage(contact, ownPubkey, friendsOnly) {
    if (contact.group) return contact.canSend;
    return !friendsOnly || contact.id === ownPubkey || (contact.following && contact.followsYou);
}

export function ConnectionAction({ contact, onFollow }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    return <div className="lk-connection-action">
        {contact.following ? <span>{t('lkChat.waitingFollowBack', { name: contact.name })}</span> :
            <Btn variant="secondary" icon={UserPlus} disabled={busy} aria-label={t(contact.followsYou ? 'lkChat.followBackName' : 'lkChat.followName', { name: contact.name })} onClick={async () => {
                setBusy(true);
                setError(false);
                try { await onFollow(contact); }
                catch { setError(true); }
                finally { setBusy(false); }
            }}>{t(contact.followsYou ? 'lkChat.followBack' : 'lkChat.follow')}</Btn>}
        {error && <span role="alert">{t('lkChat.followFailed')}</span>}
    </div>;
}

const FILTERS = ['all', 'unread', 'favourites', 'groups', 'archived', 'hidden'];

/**
 * Messages: Notes to self first, then groups, then people, each with its
 * last message and an unread count. Rows keep the app's swipe trays and
 * long-press menu (read, pin, archive, favourite, hide); the filters sit
 * behind the title's filter key.
 */
export function Inbox({ messages, privateRooms, ownPubkey, prefs, onPatch, onRead, summary = {}, onOpen, onNew, onFollow, notice }) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const [filtering, setFiltering] = useState(false);
    const [tray, setTray] = useState(null);
    const [menu, setMenu] = useState(null);
    const [error, setError] = useState('');
    const { last, unread } = useMemo(() => {
        const last = new Map(), unread = new Map();
        for (const message of messages) {
            last.set(message.room, message);
            if (message.author !== ownPubkey && message.unread) {
                if (!unread.has(message.room)) unread.set(message.room, []);
                unread.get(message.room).push(message.id);
            }
        }
        return { last, unread };
    }, [messages, ownPubkey]);
    const searching = query.trim().length > 0;
    const unreadCount = (id) => unread.get(id)?.length || Number(summary[id]?.unread || 0) || (prefs[id]?.unread ? 1 : 0);
    const preview = (contact) => {
        if (contact.id === ownPubkey) return t('lkChat.notesMeta');
        const latest = last.get(contact.id);
        if (latest) return latest.content;
        if (contact.group) return contact.state === 'invited' ? t('lkChat.groupInvitation') : t('lkChat.groupCreated');
        return summary[contact.id]?.time ? t('lkChat.openConversation') : t('lkChat.startConversation');
    };
    const rank = (c) => (c.id === ownPubkey ? 0 : c.group ? 1 : 2);
    const timeOf = (c) => last.get(c.id)?.time ?? summary[c.id]?.time ?? 0;
    const rows = privateRooms.filter((contact) => {
        const id = contact.id, p = prefs[id] || {};
        if (hiddenContact(contact)) return false;
        // Archived and Hidden are folders (saved as 'Archived' / 'Hidden'); every other filter shows neither.
        const wanted = filter === 'archived' ? 'Archived' : filter === 'hidden' ? 'Hidden' : null;
        if ((p.folder || null) !== wanted) return false;
        if (!matchesAll(query, contact.id === ownPubkey ? t('lkChat.notesToSelf') : contact.name, last.get(id)?.content || '')) return false;
        if (filter === 'unread') return unreadCount(id) > 0;
        if (filter === 'favourites') return p.favourite;
        if (filter === 'groups') return contact.group;
        return searching || id === ownPubkey || summary[id]?.time || last.has(id) || contact.group || Object.values(p).some(Boolean);
    }).sort((a, b) => rank(a) - rank(b) || Number(!!prefs[b.id]?.pinned) - Number(!!prefs[a.id]?.pinned) || timeOf(b) - timeOf(a) || a.name.localeCompare(b.name));

    function actions(contact) {
        const id = contact.id, p = prefs[id] || {};
        const isUnread = unreadCount(id) > 0;
        function patch(fields) {
            onPatch(id, fields); setTray(null); setMenu(null); setError('');
        }
        return [
            { label: isUnread ? t('lkChat.read') : t('lkChat.unread'), Icon: isUnread ? MailOpen : Mail, color: 'read', run: async () => {
                const ids = unread.get(id);
                if ((ids?.length || summary[id]?.unread) && await onRead(id, ids || []) === false) { setError(t('lkChat.readFailed')); return; }
                patch({ unread: !isUnread });
            } },
            { label: p.pinned ? t('lkChat.unpin') : t('lkChat.pin'), Icon: p.pinned ? PinOff : Pin, color: 'pin', run: () => patch({ pinned: !p.pinned }) },
            { label: t('lkChat.more'), Icon: MoreHorizontal, color: 'more', run: () => { setTray(null); setMenu(id); } },
            { label: p.folder === 'Archived' ? t('lkChat.unarchive') : t('lkChat.archive'), Icon: p.folder === 'Archived' ? ArchiveRestore : Archive, color: 'archive', run: () => patch({ folder: p.folder === 'Archived' ? null : 'Archived' }) },
            { label: p.favourite ? t('lkChat.removeFavourite') : t('lkChat.addFavourite'), Icon: Star, color: 'favourite', run: () => patch({ favourite: !p.favourite }) },
            { label: p.folder === 'Hidden' ? t('lkChat.unhide') : t('lkChat.hide'), Icon: p.folder === 'Hidden' ? Eye : EyeOff, color: 'hide', run: () => patch({ folder: p.folder === 'Hidden' ? null : 'Hidden' }) },
        ];
    }
    const selected = privateRooms.find((p) => p.id === menu);
    const emptyTitle = searching ? t('lkChat.noMatchingConversations') : t('lkChat.empty.' + filter);

    return <div className="lk-page lk-inbox">
        <PageTitle title={t('lk.sections.messages')} add={{ label: t('lkChat.startConversation'), onClick: onNew }}
            filter={{ label: t('lkChat.filterConversations'), onClick: () => setFiltering(true), active: filter !== 'all', expanded: filtering }} />
        <SearchField value={query} onChange={(value) => { setQuery(value); setTray(null); }} placeholder={t('lkChat.findConversation')} />
        {notice}
        {filter !== 'all' && <p className="lk-chat-filter-note"><span>{t('lkChat.filters.' + filter)}</span>
            <button type="button" onClick={() => setFilter('all')}>{t('lkChat.showAll')}</button></p>}
        {error && <p className="lk-chat-status" role="alert">{error}</p>}
        <div className="lk-list lk-inbox-list" onScroll={() => { if (tray) setTray(null); }}>
            {rows.map((contact) => {
                const id = contact.id, own = id === ownPubkey, p = prefs[id] || {};
                const name = own ? t('lkChat.notesToSelf') : contact.name;
                if (onFollow && !own && !contact.group && !last.get(id) && !summary[id]?.time && !canMessage(contact, ownPubkey, true)) {
                    return <div className="lk-row lk-connection-row" key={id}>
                        <Face name={contact.name} src={contact.avatar} />
                        <span className="lk-rowtext"><strong>{contact.name}</strong>
                            <small>{contact.following ? t('lkChat.following') : contact.followsYou ? t('lkChat.followsYou') : t('lkChat.followToMessage')}</small></span>
                        <ConnectionAction contact={contact} onFollow={onFollow} />
                    </div>;
                }
                const count = unreadCount(id);
                return <SwipeConversation key={id} name={name} side={tray?.id === id ? tray.side : 0}
                    onReveal={(side) => setTray(side ? { id, side } : null)} onMenu={() => { setMenu(id); setTray(null); }}
                    actions={actions(contact)} onOpen={() => { setTray(null); onOpen(contact); }}>
                    {own ? <span className="lk-tileicon lk-tone-gold" aria-hidden="true"><Book strokeWidth={STROKE} /></span>
                        : contact.group ? <span className="lk-tileicon lk-tone-leaf" aria-hidden="true"><Users strokeWidth={STROKE} /></span>
                            : <Face name={contact.name} src={contact.avatar} />}
                    <span className="lk-rowtext"><strong>{name}</strong><small>{preview(contact)}</small></span>
                    {(p.pinned || p.favourite) && <span className="lk-row-flags" aria-label={[p.pinned && t('lkChat.pinned'), p.favourite && t('lkChat.favourite')].filter(Boolean).join(', ')} />}
                    {count > 0 ? <Badge count={count} label={t('lkChat.unreadCount', { count })} />
                        : <ChevronRight className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" />}
                </SwipeConversation>;
            })}
        </div>
        {!rows.length && <Empty icon={searching ? Search : MessageCircle} title={emptyTitle}>{searching ? t('lkChat.tryConversationSearch') : null}</Empty>}
        {filtering && <TopSheet title={t('lkChat.filterConversations')} onClose={() => setFiltering(false)}>
            {FILTERS.map((key) => <button key={key} type="button" className="lk-menu-command" aria-pressed={filter === key}
                onClick={() => { setFilter(key); setFiltering(false); setTray(null); setError(''); }}>
                <span>{t('lkChat.filters.' + key)}</span>{filter === key && <Check className="lk-menu-chev" strokeWidth={STROKE} aria-hidden="true" />}
            </button>)}
        </TopSheet>}
        {selected && <TopSheet title={selected.id === ownPubkey ? t('lkChat.notesToSelf') : selected.name} onClose={() => setMenu(null)}>
            {actions(selected).filter((a) => a.color !== 'more').map(({ label, run, color, Icon }) =>
                <button type="button" key={color} className="lk-menu-command" onClick={run}><Icon strokeWidth={STROKE} aria-hidden="true" /><span>{label}</span>
                    <ChevronRight className="lk-menu-chev" strokeWidth={STROKE} aria-hidden="true" /></button>)}
            {error && <p className="lk-chat-status" role="alert">{error}</p>}
        </TopSheet>}
    </div>;
}

function ContactFace({ person, multiple, checked, onToggle, disabled, compact, onChoose }) {
    const { t } = useTranslation();
    const face = <span className="lk-contact-face"><Face name={person.name} src={person.avatar} />
        {multiple && compact && <span className="lk-contact-tick"><Check strokeWidth={2.4} aria-hidden="true" /></span>}</span>;
    const text = compact ? <span className="lk-contact-name">{firstName(person.name)}</span>
        : <span className="lk-rowtext"><strong>{person.name}</strong>{person.role && <small>{person.role}</small>}</span>;
    const cls = compact ? 'lk-frequent-person' : 'lk-row lk-contact-person';
    if (!multiple) return <button type="button" className={cls} onClick={() => onChoose(person)} aria-label={t('lkChat.messageName', { name: person.name })}>{face}{text}</button>;
    return <label className={cls + (disabled ? ' lk-disabled' : '')}>
        <input type="checkbox" className="lk-member-check" checked={checked} disabled={disabled} onChange={() => onToggle(person.id)} aria-label={person.name} />
        {face}{text}
        {!compact && <span className="lk-contact-tick"><Check strokeWidth={2.4} aria-hidden="true" /></span>}
    </label>;
}

/**
 * New message (one person) and Add members (several, with a counter and
 * Next): frequent contacts as a strip of faces, then everyone you can
 * message. Only people who follow each other can message.
 */
export function ContactPicker({ multiple, title, contacts, frequent, selected = [], onToggle, onChoose, onNewGroup, onNext, nextLabel, onBack }) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const searching = query.trim().length > 0;
    const matches = contacts.filter((p) => matchesAll(query, p.name));
    const full = selected.length >= MAX_GROUP_FRIENDS;
    const choice = (person, compact) => <ContactFace key={person.id} person={person} multiple={multiple} compact={compact}
        checked={selected.includes(person.id)} disabled={multiple && full && !selected.includes(person.id)} onToggle={onToggle} onChoose={onChoose} />;
    return <div className="lk-page lk-chat-sub lk-contact-picker">
        <PageBack onBack={onBack} />
        <div className="lk-picker-heading">
            <h1 className="lk-title">{title}</h1>
            {multiple && <button type="button" className="lk-picker-next" disabled={!selected.length} onClick={onNext}>
                {nextLabel || t('lkChat.next')}<ChevronRight strokeWidth={STROKE} aria-hidden="true" /></button>}
        </div>
        <SearchField value={query} onChange={setQuery} placeholder={multiple ? t('lkChat.searchMembers') : t('lkChat.searchContacts')} />
        {multiple ? <p className="lk-member-count" aria-live="polite">{t('lkChat.selectedCount', { count: selected.length })}{full ? ' · ' + t('lkChat.groupLimit', { count: MAX_GROUP_FRIENDS }) : ''}</p>
            : onNewGroup && <Row className="lk-new-group" icon={Users} tone="leaf" title={t('lkChat.newGroup')} onClick={onNewGroup} />}
        {!searching && frequent.length > 0 && <section className="lk-contact-section">
            <h2>{t('lkChat.frequentlyContacted')}</h2>
            <div className="lk-frequent-people">{frequent.map((p) => choice(p, true))}</div>
        </section>}
        {matches.length ? <section className="lk-contact-section">
            <h2>{searching ? t('lkChat.searchResults') : t('lkChat.allContacts')}</h2>
            {matches.map((p) => choice(p, false))}
        </section> : <Empty icon={Search} title={searching ? t('lkChat.noMatchingContacts') : t('lkChat.noContacts')}>
            {searching ? t('lkChat.tryAnotherName') : t('lkChat.noContactsHint')}</Empty>}
    </div>;
}

/** New group: its name and the members picked, then Create group. */
export function NewGroup({ members, onChoose, onCreate, onBack }) {
    const { t } = useTranslation();
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function submit(event) {
        event.preventDefault();
        if (busy || !name.trim() || !members.length) return;
        setBusy(true); setError('');
        try { await onCreate(name.trim()); }
        catch (e) { setError(e.message || t('lkChat.groupFailed')); setBusy(false); }
    }
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={t('lkChat.newGroup')} />
        {!members.length ? <Btn block icon={Users} onClick={onChoose}>{t('lkChat.chooseMembers')}</Btn> :
            <form onSubmit={submit}>
                <Field label={t('lkChat.groupName')} required maxLength={64} autoComplete="off" placeholder={t('lkChat.groupNamePlaceholder')}
                    value={name} onChange={(e) => setName(e.target.value)} />
                <SectionHead title={t('lkChat.membersCount', { count: members.length })} action={{ label: t('lkChat.edit'), onClick: onChoose }} />
                <div className="lk-list">{members.map((p) => <Row key={p.id} lead={<Face name={p.name} src={p.avatar} />} title={p.name} />)}</div>
                <p className="lk-hint">{t('lkChat.groupHistoryHint')}</p>
                {error && <p className="lk-chat-status" role="alert">{error}</p>}
                <Btn type="submit" block disabled={busy || !name.trim()}>{busy ? t('lkChat.creating') : t('lkChat.createGroup')}</Btn>
            </form>}
    </div>;
}

/**
 * A private group's members, then its settings: add members, roles (the
 * owner), shared files, report and leave. An invitation can be joined or
 * declined here.
 */
export function GroupMembers({ group, people, ownPubkey, onMembership, onAdd, onFiles, onReport, onLeft, onBack }) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [confirm, setConfirm] = useState(false);
    const [guide, setGuide] = useState(false);
    const [removing, setRemoving] = useState('');
    const invited = group.state === 'invited';
    const roleName = (p) => p.state === 'invited' ? t('lkChat.invited') : t('lkChat.roles.' + p.role, p.role);
    const roster = group.participants.map((p) => {
        const person = people.find((x) => x.id === p.id);
        const own = p.id === ownPubkey;
        return { ...p, name: person?.name || t('lkChat.member'), avatar: person?.avatar, title: person?.role, place: person?.place, own,
            to: own ? '/profile' : person?.userId ? '/builder/' + person.userId : null };
    }).filter((p) => matchesAll(query, p.name, p.title, p.place))
        .sort((a, b) => a.name.localeCompare(b.name));
    async function change(action, data) {
        if (busy) return;
        setBusy(true); setError('');
        try {
            await onMembership(group, action, data);
            if (action === 'leave') onLeft();
        } catch (e) { setError(e.message || t('lkChat.groupFailed')); }
        finally { setBusy(false); }
    }
    // As on Members: what they do and where; a group's owners, admins and invitees say so first.
    const meta = (p) => [p.state === 'invited' || p.role !== 'member' ? roleName(p) : null, p.title, p.place].filter(Boolean).join(' · ');
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={t('lkChat.groupMembers')} browse />
        {invited && <div className="lk-box">
            <p>{t('lkChat.invitedBy', { name: people.find((p) => p.id === group.founder)?.name || t('lkChat.aFriend') })} {t('lkChat.joinHint')}</p>
            <Btn block icon={Users} disabled={busy} onClick={() => change('join')}>{t('lkChat.joinGroup')}</Btn>
            <Btn block variant="secondary" disabled={busy} onClick={() => change('leave')}>{t('lkChat.declineInvitation')}</Btn>
        </div>}
        <SearchField value={query} onChange={setQuery} placeholder={t('lkChat.findMember')} />
        {roster.length ? <div className="lk-list"><PersonRows people={roster} meta={meta} /></div>
            : <Empty icon={Search} title={t('lkChat.noMatchingMembers')}>{t('lkChat.tryAnotherName')}</Empty>}
        {!invited && <>
            <SectionHead title={t('lkChat.settings')} />
            <GroupBox>
                {['admin', 'owner'].includes(group.role) && <Row icon={UserPlus} tone="leaf" title={t('lkChat.addMembers')} onClick={onAdd} />}
                <Row icon={Folder} tone="sky" title={t('lkChat.sharedFiles')} onClick={onFiles} />
            </GroupBox>
            {group.role === 'owner' && <details className="lk-disclosure lk-group-roles">
                <summary><Shield strokeWidth={STROKE} aria-hidden="true" />{t('lkChat.groupPermissions')}<ChevronRight className="lk-disclosure-chevron" strokeWidth={STROKE} aria-hidden="true" /></summary>
                <div>
                    <button type="button" className="lk-textlink" aria-expanded={guide} onClick={() => setGuide(!guide)}><Info strokeWidth={STROKE} aria-hidden="true" />{t('lkChat.aboutRoles')}</button>
                    {guide && <p className="lk-hint">{t('lkChat.rolesGuide')}</p>}
                    {group.participants.filter((p) => p.state === 'joined' || (p.state === 'invited' && p.id !== ownPubkey)).map((p) => {
                        const person = people.find((x) => x.id === p.id);
                        const name = person?.name || t('lkChat.member');
                        const sure = removing === p.id;
                        // Taking someone out: a second tap confirms.
                        const remove = p.id !== ownPubkey && <button type="button" className="lk-textlink lk-group-remove" disabled={busy}
                            onClick={() => (sure ? change('remove', { person: p.id }).then(() => setRemoving('')) : setRemoving(p.id))}>
                            <UserMinus strokeWidth={STROKE} aria-hidden="true" />{sure ? t('lkChat.confirmRemove', { name }) : t('lkChat.removeMember')}</button>;
                        if (p.state === 'invited') return <Field key={p.id} label={name} hint={t('lkChat.invited')}>{remove}</Field>;
                        return <Field key={p.id} label={p.id === ownPubkey ? t('lkChat.youName', { name }) : name}>
                            <select value={p.role} disabled={busy} aria-label={t('lkChat.roleFor', { name })} onChange={(e) => change('role', { person: p.id, role: e.target.value })}>
                                {['owner', 'admin', 'member'].map((role) => <option key={role} value={role}>{t('lkChat.roles.' + role)}</option>)}
                            </select>
                            {remove}
                        </Field>;
                    })}
                </div>
            </details>}
            <div className="lk-safety-actions lk-chat-safety">
                <button type="button" className="lk-menu-command lk-report-option" onClick={onReport}>
                    <Flag strokeWidth={STROKE} aria-hidden="true" /><span>{t('lkChat.reportGroup')}</span><ChevronRight className="lk-menu-chev" strokeWidth={STROKE} aria-hidden="true" /></button>
                <button type="button" className="lk-menu-command lk-report-option" disabled={busy} onClick={() => (confirm ? change('leave') : setConfirm(true))}>
                    <LogOut strokeWidth={STROKE} aria-hidden="true" /><span>{confirm ? t('lkChat.confirmLeave') : t('lkChat.leaveGroup')}
                        {confirm && <small>{t('lkChat.leaveHint')}</small>}</span><ChevronRight className="lk-menu-chev" strokeWidth={STROKE} aria-hidden="true" /></button>
            </div>
        </>}
        {error && <p className="lk-chat-status" role="alert">{error}</p>}
    </div>;
}

/** A conversation's or channel's shared photos (a two-up grid) and documents. */
export function SharedFiles({ items, authorOf, ownPubkey, menuFor, onBack }) {
    const { t } = useTranslation();
    const photos = items.filter((m) => previewImage(m.attachment.type));
    const documents = items.filter((m) => !previewImage(m.attachment.type));
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={t('lkChat.sharedFiles')} />
        {!items.length && <Empty icon={Folder} title={t('lkChat.noFiles')}>{t('lkChat.noFilesHint')}</Empty>}
        {photos.length > 0 && <>
            <SectionHead title={t('lkChat.photos')} />
            <div className="lk-photogrid">{photos.map((m) => {
                const author = authorOf(m);
                return <figure key={m.id}>
                    <AttachmentMessage owner={ownPubkey} message={m} name={author.name} avatar={author.avatar} button={HoldButton} menuActions={menuFor?.(m)} />
                    <figcaption>{m.attachment.description || t('lkChat.sharedBy', { name: author.own ? t('lkChat.you') : author.name })}</figcaption>
                </figure>;
            })}</div>
        </>}
        {documents.length > 0 && <>
            <SectionHead title={t('lkChat.documents')} />
            <div className="lk-list">{documents.map((m) => {
                const author = authorOf(m);
                const kind = m.attachment.voice ? t('lkChat.voiceMessage') : t('lkChat.document');
                return <AttachmentMessage key={m.id} owner={ownPubkey} message={m} name={author.name} avatar={author.avatar} button={HoldButton} menuActions={menuFor?.(m)}
                    variant={m.attachment.voice ? undefined : 'row'} meta={kind + ' · ' + t('lkChat.sharedBy', { name: author.own ? t('lkChat.you') : author.name })} />;
            })}</div>
        </>}
    </div>;
}
