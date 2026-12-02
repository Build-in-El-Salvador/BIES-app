// Community's pages, as in the design study: the channel list, a channel's
// details, members and pins, and the staff pages that organize and edit
// channels and categories. ChatView decides which one is open.
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, BellOff, ChevronDown, ChevronRight, ChevronUp, FolderPlus, Hash, Layers, Pin, Search, Users, Volume2 } from 'lucide-react';
import { Btn, Empty, Field, GroupBox, PageTitle, Row, SearchField, SectionHead, STROKE, Badge } from '../../design/kit';
import BackButton from '../BackButton';
import { useLongPressMenu } from '../../hooks/useLongPressMenu';
import { communityApi } from '../../services/api';
import { ChannelIconPicker } from './ChannelIcon';
import { ChannelTile, Face } from './ChatParts';
import { categoryKey, roomKey } from './communityPreferences';
import { categoryTone, channelName, matchesAll, moveTarget } from './chatFormat';

/** A sub-page's back control: the app bar's key presses it on a phone; on a desktop it shows. */
export function PageBack({ onBack }) {
    const { t } = useTranslation();
    return <div className="lk-chat-back"><BackButton onClick={onBack} label={t('lk.back')} /></div>;
}

/** The tone each channel's tile takes: its category's. */
export function useRoomTones(categories) {
    return useMemo(() => {
        const tones = new Map();
        (categories || []).forEach((category, index) => tones.set(category.id, categoryTone(category, index)));
        return (room) => tones.get(room?.categoryId) || 'sky';
    }, [categories]);
}

function ChannelRow({ room, tone, entry, mutedCategory, unread, onOpen, onMenu }) {
    const { t } = useTranslation();
    const hold = useLongPressMenu(onMenu ? () => onMenu('channel', room.id) : undefined);
    const muted = entry.muted || mutedCategory;
    const name = channelName(room.name);
    return <button type="button" className="lk-row lk-channel-row" {...hold} onClick={() => onOpen(room)}
        aria-keyshortcuts={onMenu ? 'Shift+F10' : undefined}>
        <ChannelTile room={room} tone={tone} />
        <span className="lk-rowtext"><strong>{name}</strong><small>{room.topic?.trim() || t('lkChat.communityChannel')}</small></span>
        {entry.pinned && <Pin className="lk-row-flag" strokeWidth={STROKE} aria-label={t('lkChat.pinnedChannel')} />}
        {muted && <BellOff className="lk-row-flag" strokeWidth={STROKE} aria-label={t('lkChat.muted')} />}
        {!muted && <Badge count={unread} label={t('lkChat.unreadCount', { count: unread })} />}
        <ChevronRight className="lk-arrow" strokeWidth={STROKE} aria-hidden="true" />
    </button>;
}

function CategoryHeading({ group, expanded, onToggle, onMenu, muted }) {
    const { t } = useTranslation();
    const hold = useLongPressMenu(onMenu);
    const Chevron = expanded ? ChevronDown : ChevronRight;
    return <h2 className="lk-community-heading">
        <button type="button" aria-expanded={expanded} onClick={onToggle} {...hold} aria-keyshortcuts={onMenu ? 'Shift+F10' : undefined}>
            {group.name}{muted && <BellOff strokeWidth={STROKE} aria-label={t('lkChat.muted')} />}<Chevron strokeWidth={STROKE} aria-hidden="true" />
        </button>
    </h2>;
}

/** Community: the channels by category, with a search and, for staff, Manage channels. */
export function CommunityHome({ categories, rooms, prefs, unread, canManage, onOpen, onMenu, onOrganize, status }) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [collapsed, setCollapsed] = useState({});
    const toneOf = useRoomTones(categories);
    const searching = query.trim().length > 0;
    const categoryName = (room) => categories?.find((c) => c.id === room.categoryId)?.name || '';
    const visible = (room) => matchesAll(query, room.name, channelName(room.name), categoryName(room), room.topic || '');
    const pinnedFirst = (list) => [...list].sort((a, b) => Number(!!prefs[roomKey(b.id)]?.pinned) - Number(!!prefs[roomKey(a.id)]?.pinned));
    const groups = categories
        ? categories.map((category) => ({ key: categoryKey(category.id), name: category.name, category, rooms: pinnedFirst(rooms.filter((r) => r.categoryId === category.id && visible(r))) }))
        : [{ key: 'all', name: t('lk.sections.community'), rooms: rooms.filter(visible) }];
    const favorites = rooms.filter((room) => prefs[roomKey(room.id)]?.favorite && visible(room));
    if (categories && favorites.length) groups.unshift({ key: 'favorites', name: t('lkChat.favorites'), rooms: favorites });
    const shown = groups.filter((group) => group.rooms.length || (canManage && group.category && !searching && onMenu));

    return <div className="lk-page lk-community">
        <PageTitle title={t('lk.sections.community')} browse />
        <SearchField value={query} onChange={setQuery} placeholder={t('lkChat.findChannel')} />
        {status}
        {shown.map((group) => {
            const expanded = searching || !collapsed[group.key];
            const categoryMuted = !!prefs[group.key]?.muted;
            return <section key={group.key} data-community-section={group.key}>
                <CategoryHeading group={group} expanded={expanded} muted={categoryMuted}
                    onToggle={() => setCollapsed((prior) => ({ ...prior, [group.key]: expanded }))}
                    onMenu={group.category && onMenu ? () => onMenu('category', group.category.id) : undefined} />
                {expanded && group.rooms.length > 0 && <GroupBox className="lk-channel-box">
                    {group.rooms.map((room) => <ChannelRow key={room.id} room={room} tone={toneOf(room)} entry={prefs[roomKey(room.id)] || {}}
                        mutedCategory={!!prefs[categoryKey(room.categoryId)]?.muted} unread={unread[room.id] || 0} onOpen={onOpen} onMenu={onMenu} />)}
                </GroupBox>}
            </section>;
        })}
        {!shown.length && (searching
            ? <Empty icon={Search} title={t('lkChat.noMatchingChannels')}>{t('lkChat.tryChannelSearch')}</Empty>
            : <Empty icon={Hash} title={t('lkChat.noChannels')}>{t('lkChat.noChannelsHint')}</Empty>)}
        {canManage && <Btn variant="secondary" block icon={Layers} onClick={onOrganize}>{t('lkChat.manageChannels')}</Btn>}
    </div>;
}

/** A channel's details: what it's for, then its pins, members, alerts and (staff) settings. */
export function ChannelDetails({ room, canManage, onPins, onMembers, onEdit, onBack }) {
    const { t } = useTranslation();
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={channelName(room.name)} lede={t('lkChat.communityChannel')} />
        <SectionHead title={t('lkChat.aboutChannel')} />
        <p className="lk-about">{room.topic?.trim() || t('lkChat.noDescription')}</p>
        <GroupBox>
            <Row icon={Pin} tone="rose" title={t('lkChat.pinnedMessages')} onClick={onPins} />
            <Row icon={Users} tone="rose" title={t('lkChat.channelMembers')} onClick={onMembers} />
            <Row icon={Volume2} tone="sand" title={t('lk.settings.communityAlerts')} to="/settings/community-notifications" />
            {canManage && <Row icon={Hash} tone="rose" title={t('lkChat.channelSettings')} onClick={onEdit} />}
        </GroupBox>
    </div>;
}

/** People in a list: a photo, the name and what they do, to their profile. */
export function PersonRows({ people, meta }) {
    return people.map((person) => <Row key={person.id} lead={<Face name={person.name} src={person.avatar} />} title={person.name}
        meta={meta(person)} to={person.to} chevron={Boolean(person.to)} />);
}

/** Who can read a channel: everyone, or staff for a staff channel. */
export function ChannelMembers({ room, people, ownPubkey, onBack }) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    // Members who hid themselves from Members aren't listed (their posts still show who wrote them).
    const members = people.filter((p) => !p.bot && !p.unlisted && (!room.staffOnly || p.staff))
        .filter((p) => matchesAll(query, p.name, p.role, p.place))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((p) => ({ ...p, to: p.id === ownPubkey ? '/profile' : p.userId ? '/builder/' + p.userId : null }));
    const meta = (p) => [p.role || (p.staff ? t('lkChat.staff') : ''), p.place].filter(Boolean).join(' · ');
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={t('lkChat.channelMembers')} browse />
        <SearchField value={query} onChange={setQuery} placeholder={t('lkChat.findMember')} />
        {members.length ? <div className="lk-list"><PersonRows people={members} meta={meta} /></div>
            : <Empty icon={Search} title={t('lkChat.noMatchingMembers')}>{t('lkChat.tryAnotherName')}</Empty>}
    </div>;
}

/** A channel's pinned messages; each opens the channel at that message. */
export function ChannelPins({ room, onJump, onBack }) {
    const { t } = useTranslation();
    const [pins, setPins] = useState(null);
    const [error, setError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let active = true;
        setError(false);
        communityApi.read('rooms/' + room.id + '/pins').then((r) => { if (active) setPins(r.messages); }).catch(() => { if (active) setError(true); });
        return () => { active = false; };
    }, [room.id, attempt]);
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={t('lkChat.pinnedMessages')} lede={channelName(room.name)} />
        {error ? <Empty icon={Pin} title={t('lkChat.pinsFailed')}>
            <Btn variant="secondary" onClick={() => setAttempt((n) => n + 1)}>{t('lkChat.retry')}</Btn>
        </Empty> : !pins ? <p className="lk-chat-status" role="status">{t('lkChat.loadingPins')}</p>
            : pins.length ? pins.map((pin) => <button key={pin.id} type="button" className="lk-channel-pin" onClick={() => onJump(pin.id)}
                aria-label={t('lkChat.jumpToPin', { text: pin.content })}>
                <Pin strokeWidth={STROKE} aria-hidden="true" /><span><strong>{pin.name}</strong> {pin.content}</span><ChevronRight strokeWidth={STROKE} aria-hidden="true" />
            </button>)
                : <Empty icon={Pin} title={t('lkChat.noPins')} />}
    </div>;
}

function MoveKeys({ item, list, kind, busy, onMove }) {
    const { t } = useTranslation();
    const up = moveTarget(list, item.id, -1), down = moveTarget(list, item.id, 1);
    return <>
        <button type="button" className="lk-community-move" disabled={busy || !up} onClick={() => onMove(kind, item, up)}
            aria-label={t('lkChat.moveUp', { name: channelName(item.name) })}><ChevronUp strokeWidth={STROKE} aria-hidden="true" /></button>
        <button type="button" className="lk-community-move" disabled={busy || !down} onClick={() => onMove(kind, item, down)}
            aria-label={t('lkChat.moveDown', { name: channelName(item.name) })}><ChevronDown strokeWidth={STROKE} aria-hidden="true" /></button>
    </>;
}

/** Staff: the categories and channels in order, each moved up or down, each opening its editor. */
export function OrganizeChannels({ categories, rooms, archivedRooms, onEditCategory, onEditChannel, onNewChannel, onNewCategory, onSaved, onBack }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function move(kind, item, target) {
        if (busy || !target) return;
        setBusy(true); setError('');
        try {
            await communityApi.write('manage/' + kind + '/' + item.id + '/move', { ...target, ...(kind === 'channels' ? { categoryId: item.categoryId } : {}), revision: item.revision });
            await onSaved();
        } catch (err) {
            setError(err.message || t('lkChat.orderFailed'));
            if (err.status === 409) await onSaved().catch(() => {});
        } finally { setBusy(false); }
    }
    return <div className="lk-page lk-chat-sub lk-organize-page">
        <PageBack onBack={onBack} />
        <PageTitle title={t('lkChat.organizeChannels')} />
        {error && <p className="lk-chat-status" role="alert">{error}</p>}
        {categories.map((category) => {
            const list = rooms.filter((r) => r.categoryId === category.id);
            return <section key={category.id}>
                <div className="lk-community-organize">
                    <h2><button type="button" className="lk-community-edit" onClick={() => onEditCategory(category)}>{category.name}</button></h2>
                    <MoveKeys item={category} list={categories} kind="categories" busy={busy} onMove={move} />
                </div>
                {list.length > 0 && <GroupBox>{list.map((room) => <div key={room.id} className="lk-community-organize">
                    <Row icon={Hash} tone="sky" title={channelName(room.name)} onClick={() => onEditChannel(room)} />
                    <MoveKeys item={room} list={list} kind="channels" busy={busy} onMove={move} />
                </div>)}</GroupBox>}
            </section>;
        })}
        {archivedRooms.length > 0 && <>
            <SectionHead title={t('lkChat.archivedChannels')} />
            <GroupBox>{archivedRooms.map((room) => <Row key={room.id} icon={Archive} tone="sand" title={channelName(room.name)} onClick={() => onEditChannel(room)} />)}</GroupBox>
        </>}
        <Btn variant="secondary" block icon={Hash} onClick={onNewChannel} disabled={!categories.length}>{t('lkChat.newChannel')}</Btn>
        <Btn variant="secondary" block icon={FolderPlus} onClick={onNewCategory}>{t('lkChat.newCategory')}</Btn>
    </div>;
}

/** Staff: a category's name. */
export function CategoryForm({ category, onSaved, onDone, onBack }) {
    const { t } = useTranslation();
    const [name, setName] = useState(category?.name || '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function save(event) {
        event.preventDefault();
        if (busy) return;
        setBusy(true); setError('');
        try {
            await communityApi.write('manage/categories' + (category?.id ? '/' + category.id : ''), { name: name.trim(), ...(category?.id ? { revision: category.revision } : {}) });
            await onSaved();
            onDone();
        } catch (err) { setError(err.message || t('lkChat.saveFailed')); }
        finally { setBusy(false); }
    }
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={category?.id ? t('lkChat.editCategory') : t('lkChat.newCategory')} />
        <form onSubmit={save}>
            <Field label={t('lkChat.categoryName')} autoComplete="off" required maxLength={48} value={name} onChange={(e) => setName(e.target.value)} />
            {error && <p className="lk-chat-status" role="alert">{error}</p>}
            <Btn type="submit" block disabled={busy || !name.trim()}>{busy ? t('lkChat.saving') : category?.id ? t('lkChat.saveChanges') : t('lkChat.createCategory')}</Btn>
        </form>
    </div>;
}

/** Staff: a channel's name, description, category, who sees it and who posts. */
export function ChannelForm({ channel, categories, rooms, archivedRooms, onSaved, onDone, onBack }) {
    const { t } = useTranslation();
    const [form, setForm] = useState(() => ({ name: '', topic: '', categoryId: categories[0]?.id, staffOnly: false, readOnly: false, archived: false, ...channel }));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [confirmShare, setConfirmShare] = useState(false);
    const field = (key, value) => setForm((old) => ({ ...old, [key]: value }));
    const original = [...rooms, ...archivedRooms].find((r) => r.id === form.id);
    const widening = original?.staffOnly && !form.staffOnly;
    async function save(event) {
        event.preventDefault();
        if (busy) return;
        setBusy(true); setError('');
        try {
            const { id, revision, name, position, categoryId, topic, staffOnly, readOnly, archived } = form;
            const append = !id || categoryId !== original?.categoryId;
            const placement = append ? Math.min(9999, rooms.reduce((max, r) => r.categoryId === categoryId ? Math.max(max, r.position) : max, -1) + 1) : position;
            const body = { name: name.trim(), icon: form.icon ?? null, categoryId, position: placement, topic: topic || '', staffOnly, readOnly, ...(id ? { revision, archived } : {}) };
            await communityApi.write('manage/channels' + (id ? '/' + id : ''), body);
            await onSaved();
            onDone();
        } catch (err) { setError(err.message || t('lkChat.saveFailed')); }
        finally { setBusy(false); }
    }
    const editing = Boolean(form.id);
    return <div className="lk-page lk-chat-sub">
        <PageBack onBack={onBack} />
        <PageTitle title={editing ? t('lkChat.channelSettings') : t('lkChat.newChannel')} />
        <form onSubmit={save}>
            <Field label={t('lkChat.channelName')} autoComplete="off" required maxLength={64} value={form.name} onChange={(e) => field('name', e.target.value)} />
            <Field as="textarea" label={t('lkChat.description')} hint={t('lkChat.optional')} maxLength={500} value={form.topic || ''}
                placeholder={t('lkChat.descriptionPlaceholder')} onChange={(e) => field('topic', e.target.value)} />
            <Field label={t('lkChat.category')}>
                <select value={form.categoryId} onChange={(e) => field('categoryId', e.target.value)}>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
            </Field>
            <Field label={t('lkChat.visibleTo')}>
                <select disabled={form.id === 'staff'} value={form.staffOnly ? 'staff' : 'members'} onChange={(e) => field('staffOnly', e.target.value === 'staff')}>
                    <option value="members">{t('lkChat.members')}</option><option value="staff">{t('lkChat.adminsModerators')}</option>
                </select>
            </Field>
            {widening && <label className="lk-check-field"><input type="checkbox" required checked={confirmShare} onChange={(e) => setConfirmShare(e.target.checked)} />
                <span>{t('lkChat.shareHistory')}</span></label>}
            <Field label={t('lkChat.whoCanPost')}>
                <select value={form.readOnly ? 'staff' : 'members'} onChange={(e) => field('readOnly', e.target.value === 'staff')}>
                    <option value="members">{t('lkChat.members')}</option><option value="staff">{t('lkChat.adminsModerators')}</option>
                </select>
            </Field>
            <details className="lk-disclosure">
                <summary><Hash strokeWidth={STROKE} aria-hidden="true" />{t('lkChat.channelIcon')}<ChevronRight className="lk-disclosure-chevron" strokeWidth={STROKE} aria-hidden="true" /></summary>
                <div><ChannelIconPicker room={form} onChange={(icon) => field('icon', icon)} /></div>
            </details>
            {editing && <label className="lk-check-field"><input type="checkbox" checked={!!form.archived} onChange={(e) => field('archived', e.target.checked)} />
                <span>{t('lkChat.archiveChannel')}<small>{t('lkChat.archiveHint')}</small></span></label>}
            {error && <p className="lk-chat-status" role="alert">{error}</p>}
            <Btn type="submit" block disabled={busy || !form.name.trim() || (widening && !confirmShare)}>
                {busy ? t('lkChat.saving') : editing ? t('lkChat.saveChanges') : t('lkChat.createChannel')}</Btn>
        </form>
    </div>;
}

