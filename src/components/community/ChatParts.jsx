// The pieces Community and Messages share, drawn as in the design study:
// member faces, channel tiles, the day-grouped thread (channel posts and
// private bubbles) and the conversation frame with its floating composer.
import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ProfilePhoto from '../Avatar';
import InitialAvatar from '../InitialAvatar';
import ChannelIcon from './ChannelIcon';
import { AttachmentMessage } from './PrivateMedia';
import { useLongPressMenu } from '../../hooks/useLongPressMenu';
import { clockTime, dateLocale, dayLabel } from './chatFormat';
import { previewImage } from '../../services/privateAttachment';

const cx = (...names) => names.filter(Boolean).join(' ');

/** A member's photo, or their initials disc, in the study's round avatar. */
export function Face({ name, src, size = '', className }) {
    return <span className={cx('lk-avatar', size && 'lk-face-' + size, className)}>
        <ProfilePhoto src={src} fallback={<InitialAvatar name={name} />} />
    </span>;
}

/** A channel's glyph in a tile of its category's tone. */
export function ChannelTile({ room, tone = 'sky' }) {
    return <span className={'lk-tileicon lk-tone-' + tone} aria-hidden="true"><ChannelIcon room={room} /></span>;
}

/** A button that also opens a menu on a long press, a right click or Shift+F10. */
export function HoldButton({ onSettings, onClick, children, ...props }) {
    const hold = useLongPressMenu(onSettings);
    return <button {...props} {...hold} type="button" onClick={onClick}
        aria-keyshortcuts={onSettings ? 'Shift+F10' : undefined}>{children}</button>;
}

/** A private reply's quote ("> Name: text" before the message), split out. */
export function splitQuote(content) {
    const match = /^> ([^\n]+)\n\n([\s\S]+)$/.exec(content || '');
    if (!match) return { text: content || '' };
    const at = match[1].indexOf(': ');
    return { text: match[2], quote: at > 0 ? { name: match[1].slice(0, at), text: match[1].slice(at + 2) } : { text: match[1] } };
}

function DayChip({ time }) {
    const { t, i18n } = useTranslation();
    const locale = dateLocale(i18n.language);
    const date = new Date(time);
    return <div className="lk-thread-date">
        <time dateTime={date.toISOString().slice(0, 10)} title={date.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}>
            {dayLabel(time, Date.now(), { today: t('lkChat.today'), yesterday: t('lkChat.yesterday'), locale })}
        </time>
    </div>;
}

/** Messages grouped by day, each day under its chip. */
function Days({ messages, render }) {
    const days = useMemo(() => {
        const list = [];
        for (const message of messages) {
            const key = new Date(message.time).toDateString();
            if (list.at(-1)?.key !== key) list.push({ key, time: message.time, messages: [] });
            list.at(-1).messages.push(message);
        }
        return list;
    }, [messages]);
    return days.map((day) => <div className="lk-thread-day" key={day.key}>
        <DayChip time={day.time} />
        {day.messages.map(render)}
    </div>);
}

function useSwipeReply(messages, onReply) {
    const gesture = useRef(null);
    if (!onReply) return {};
    return {
        onTouchStart(e) {
            if (e.touches.length !== 1) return;
            const id = e.target.closest('[data-message]')?.dataset.message;
            gesture.current = id ? { id, x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
        },
        onTouchEnd(e) {
            const start = gesture.current;
            gesture.current = null;
            const touch = e.changedTouches[0];
            if (start && touch.clientX - start.x >= 60 && Math.abs(touch.clientY - start.y) < 30) {
                const message = messages.find((m) => m.id === start.id);
                if (message) onReply(message);
            }
        },
        onTouchCancel() { gesture.current = null; },
    };
}

/** Who wrote a message: their name and photo, and their profile when there is one. */
export function useAuthors(people, ownPubkey, ownName, ownAvatar) {
    return useMemo(() => {
        const byId = new Map((people || []).map((p) => [p.id, p]));
        return (message) => {
            const own = message.author === ownPubkey;
            const sender = byId.get(message.author);
            return {
                own,
                sender,
                name: (own && ownName) || sender?.name || message.name || '',
                avatar: (own && ownAvatar) || sender?.avatar,
                to: own ? '/profile' : sender?.userId ? '/builder/' + sender.userId : null,
            };
        };
    }, [people, ownPubkey, ownName, ownAvatar]);
}

function ChannelPost({ message, author, parent, parentAuthor, onMenu, menuFor, onJump, ownPubkey, jumped }) {
    const { t, i18n } = useTranslation();
    const hold = useLongPressMenu(onMenu ? () => onMenu(message) : undefined);
    const date = new Date(message.time);
    const photo = message.attachment && previewImage(message.attachment.type);
    const face = <><Face name={author.name} src={author.avatar} /><strong>{author.name}{author.sender?.bot ? ' · ' + t('lkChat.bot') : ''}</strong></>;
    return <article id={'post-' + message.id} data-message={message.id} tabIndex={0} {...hold}
        className={cx('lk-channel-post', jumped && 'lk-jump-target')} aria-haspopup={onMenu ? 'dialog' : undefined}
        aria-keyshortcuts={onMenu ? 'Shift+F10' : undefined}>
        {message.parent && (parent
            ? <button type="button" className="lk-channel-reference" onClick={() => onJump(parent.id)}
                aria-label={t('lkChat.showOriginal', { name: parentAuthor.name })}>
                <Face name={parentAuthor.name} src={parentAuthor.avatar} /><strong>{parentAuthor.name}</strong>
                <span className="lk-reference-text">{parent.content}</span>
            </button>
            : <span className="lk-channel-reference lk-unavailable">{t('lkChat.originalUnavailable')}</span>)}
        <header className="lk-channel-post-heading">
            {author.to ? <Link className="lk-channel-author" to={author.to} aria-label={t('lkChat.viewProfileOf', { name: author.name })}>{face}</Link>
                : <span className="lk-channel-author">{face}</span>}
            <time className="lk-message-time" dateTime={date.toISOString()}>{clockTime(message.time, dateLocale(i18n.language))}</time>
        </header>
        <div className={cx('lk-channel-post-body', photo && 'lk-photo-body')}>
            {message.attachment ? <AttachmentMessage owner={ownPubkey} key={ownPubkey + message.attachment.id} message={message}
                name={author.name} avatar={author.avatar} button={HoldButton} menuActions={menuFor?.(message)} />
                : <p>{message.content}</p>}
        </div>
    </article>;
}

/** A channel: posts with their author, replies under a line to what they answer. */
export function ChannelThread({ messages, authorOf, onMenu, menuFor, onReply, onJump, ownPubkey, jumpId }) {
    const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
    const swipe = useSwipeReply(messages, onReply);
    return <div className="lk-thread lk-channel-thread" {...swipe}>
        <Days messages={messages} render={(message) => {
            const parent = message.parent ? byId.get(message.parent) : null;
            return <ChannelPost key={message.id} message={message} author={authorOf(message)} parent={parent}
                parentAuthor={parent ? authorOf(parent) : null} onMenu={onMenu} menuFor={menuFor} onJump={onJump} ownPubkey={ownPubkey}
                jumped={jumpId === message.id} />;
        }} />
    </div>;
}

function Bubble({ message, author, notes, group, onMenu, menuFor, onMarkUnread, ownPubkey }) {
    const { t, i18n } = useTranslation();
    const date = new Date(message.time);
    const time = <time className="lk-message-time" dateTime={date.toISOString()}>{clockTime(message.time, dateLocale(i18n.language))}</time>;
    const meta = <span className="lk-message-meta">{notes && <small>{t('lkChat.you')}</small>}{time}</span>;
    const own = author.own;
    const photo = message.attachment && previewImage(message.attachment.type);
    const label = own ? t('lkChat.yourMessage') : t('lkChat.messageFrom', { name: author.name });
    let bubble;
    if (message.attachment) {
        bubble = <div className={cx('lk-bubble lk-media-bubble', own && 'lk-mine', photo && 'lk-photo-bubble')} data-message={message.id} role="group" aria-label={label}>
            <AttachmentMessage owner={ownPubkey} key={ownPubkey + message.attachment.id} message={message} name={author.name} avatar={author.avatar}
                button={HoldButton} onMarkUnread={onMarkUnread} menuActions={menuFor?.(message)} />
            {meta}
        </div>;
    } else {
        const { text, quote } = splitQuote(message.content);
        bubble = <HoldButton className={cx('lk-bubble', own && 'lk-mine')} data-message={message.id} aria-haspopup="dialog"
            onSettings={() => onMenu(message)} onClick={(e) => { if (e.detail === 0) onMenu(message); }}>
            <span className="lk-sr">{label}: </span>
            {quote && <span className="lk-sent-quote">{quote.name && <strong>{quote.name}</strong>}<span>{quote.text}</span></span>}
            <span className="lk-bubble-text">{text}</span>
            {meta}
        </HoldButton>;
    }
    if (!group) return bubble;
    const face = author.to
        ? <Link className="lk-message-avatar" to={author.to} aria-label={t('lkChat.viewProfileOf', { name: author.name })}><Face name={author.name} src={author.avatar} /></Link>
        : <span className="lk-message-avatar"><Face name={author.name} src={author.avatar} /></span>;
    return <div className={cx('lk-room-message', own && 'lk-outgoing')}>{own ? <>{bubble}{face}</> : <>{face}{bubble}</>}</div>;
}

const isPhoto = (m) => m.attachment && previewImage(m.attachment.type);

/**
 * Photos one person sends in a row (within five minutes, the same day)
 * share one bubble, two to a row, as in the study; each keeps its own menu.
 */
export function groupPhotos(messages) {
    const items = [];
    for (const message of messages) {
        const last = items.at(-1);
        const run = last?.photos;
        if (isPhoto(message) && run && run[0].author === message.author && message.time - run.at(-1).time < 5 * 60_000
            && new Date(message.time).toDateString() === new Date(run[0].time).toDateString()) {
            run.push(message);
            last.time = message.time;
            continue;
        }
        items.push(isPhoto(message) ? { id: message.id, time: message.time, author: message.author, photos: [message] } : message);
    }
    return items;
}

function PhotoBubble({ item, author, group, ownPubkey, onMarkUnread, menuFor }) {
    const { t, i18n } = useTranslation();
    const own = author.own;
    const last = item.photos.at(-1);
    const date = new Date(last.time);
    const label = own ? t('lkChat.yourMessage') : t('lkChat.messageFrom', { name: author.name });
    const bubble = <div className={cx('lk-bubble lk-media-bubble lk-photo-bubble', own && 'lk-mine', item.photos.length > 1 && 'lk-photo-pair')} role="group" aria-label={label}>
        <div className="lk-photo-grid">{item.photos.map((m) => <div key={m.id} data-message={m.id}>
            <AttachmentMessage owner={ownPubkey} message={m} name={author.name} avatar={author.avatar} button={HoldButton} onMarkUnread={onMarkUnread} menuActions={menuFor?.(m)} />
        </div>)}</div>
        <span className="lk-message-meta"><time className="lk-message-time" dateTime={date.toISOString()}>{clockTime(last.time, dateLocale(i18n.language))}</time></span>
    </div>;
    if (!group) return bubble;
    const face = author.to
        ? <Link className="lk-message-avatar" to={author.to} aria-label={t('lkChat.viewProfileOf', { name: author.name })}><Face name={author.name} src={author.avatar} /></Link>
        : <span className="lk-message-avatar"><Face name={author.name} src={author.avatar} /></span>;
    return <div className={cx('lk-room-message', own && 'lk-outgoing')}>{own ? <>{bubble}{face}</> : <>{face}{bubble}</>}</div>;
}

/** A private conversation: bubbles, the viewer's on the right. */
export function DirectThread({ messages, authorOf, notes, group, onMenu, menuFor, onReply, onMarkUnread, ownPubkey }) {
    const swipe = useSwipeReply(messages, onReply);
    const items = useMemo(() => groupPhotos(messages), [messages]);
    return <div className="lk-thread lk-direct-thread" {...swipe}>
        <Days messages={items} render={(item) => <React.Fragment key={item.id}>
            {item.photos ? <PhotoBubble item={item} author={authorOf(item.photos[0])} group={group} ownPubkey={ownPubkey} onMarkUnread={onMarkUnread} menuFor={menuFor} />
                : <Bubble message={item} author={authorOf(item)} notes={notes} group={group} onMenu={onMenu} menuFor={menuFor}
                    onMarkUnread={onMarkUnread} ownPubkey={ownPubkey} />}
        </React.Fragment>} />
    </div>;
}

/**
 * A conversation's frame. On a phone it fills the screen between the top
 * of the visual viewport and its bottom (above the keyboard when it's up):
 * the page scrolls under the mist and the dock, and the composer card
 * floats 15px above the dock, as in the study (#chat-entry). On a desktop
 * it's a column with the composer at its foot.
 */
export function RoomFrame({ label, className, head, children, entry, count, firstId, lastOwn, jumpId }) {
    const frame = useRef(null);
    const scroller = useRef(null);
    const entryBox = useRef(null);
    const pinned = useRef(true);
    // Earlier messages loaded above (firstId changed): keep the reader where they were.
    const before = useRef({ firstId, height: 0 });

    useLayoutEffect(() => {
        const el = frame.current;
        const viewport = window.visualViewport;
        function measure() {
            const nav = document.querySelector('.mobile-bottom-nav');
            const dock = nav && nav.getClientRects().length && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect() : null;
            const top = viewport?.offsetTop || 0;
            const height = viewport?.height || window.innerHeight;
            const layoutBottom = window.innerHeight;
            const above = dock && dock.height ? Math.max(0, layoutBottom - dock.top) + 15 : 10;
            const entryHeight = entryBox.current?.offsetHeight || 0;
            el.style.setProperty('--chat-top', top + 'px');
            el.style.setProperty('--chat-height', height + 'px');
            el.style.setProperty('--chat-entry-bottom', above + 'px');
            el.style.setProperty('--chat-clear', (above + entryHeight + 18) + 'px');
            // The keyboard or a reply draft changed the room's size: stay at the newest message.
            if (pinned.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
        }
        const observer = new ResizeObserver(measure);
        const nav = document.querySelector('.mobile-bottom-nav');
        if (nav) observer.observe(nav);
        if (entryBox.current) observer.observe(entryBox.current);
        const classes = new MutationObserver(measure);
        classes.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        viewport?.addEventListener('resize', measure);
        viewport?.addEventListener('scroll', measure);
        window.addEventListener('resize', measure);
        measure();
        return () => {
            observer.disconnect();
            classes.disconnect();
            viewport?.removeEventListener('resize', measure);
            viewport?.removeEventListener('scroll', measure);
            window.removeEventListener('resize', measure);
        };
    }, []);

    // Open at the newest message; follow new ones while the reader is at the bottom.
    useLayoutEffect(() => {
        const el = scroller.current;
        if (!el) return;
        const prior = before.current;
        before.current = { firstId, height: el.scrollHeight };
        if (jumpId) return;
        if (prior.firstId && firstId !== prior.firstId && !pinned.current && prior.height) {
            el.scrollTop += el.scrollHeight - prior.height;
            return;
        }
        // Your own message always shows; others' follow while you're at the bottom.
        if (pinned.current || lastOwn) { el.scrollTop = el.scrollHeight; pinned.current = true; }
    }, [count, label, jumpId]); // lastOwn and firstId are read with the new count
    useEffect(() => {
        if (!jumpId) return;
        const target = document.getElementById('post-' + jumpId);
        target?.scrollIntoView({ block: 'center' });
        target?.focus({ preventScroll: true });
    }, [jumpId, count]);

    return <section ref={frame} className={cx('lk-room', className)} aria-label={label}>
        <div ref={scroller} className="lk-chat-scroll" onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}>
            <div className="lk-page lk-room-page">{head}{children}</div>
        </div>
        <div ref={entryBox} className="lk-chat-entry">{entry}</div>
    </section>;
}
