import { useDirectPreviews } from '../hooks/useDirectPreviews';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Bell, Heart, Repeat, MessageCircle, Info } from 'lucide-react';
import { nostrService, BIES_RELAY } from '../services/nostrService';
import { nostrSigner } from '../services/nostrSigner';
import { notificationsApi } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { pathOrNotifications } from '../utils/appPaths';
import { newestNoticeAt, noticeShown, relayNoticeKeys } from '../utils/noticeKinds';
import { isNativePlatform } from '../utils/platform';
import { useBlocks, useMuted } from '../hooks/useBlocks';
import { nip19 } from 'nostr-tools';
import InitialAvatar from './InitialAvatar';

// The app's own notices that belong in the bell beside the Feed activity:
// a listing approved or taken down, a request to hand a listing over, a new
// follower, a profile view, an invite to a meetup (Settings → Notifications:
// "everything also shows under the bell").
const APP_TYPES = new Set(['COMMUNITY_MESSAGE', 'SYSTEM', 'FOLLOW', 'PROFILE_VIEW']);
const appData = (n) => {
    if (n.data && typeof n.data === 'object') return n.data;
    try { return JSON.parse(n.data || '{}'); } catch { return {}; }
};
const isInvite = (n) => n.type === 'EVENT_RSVP' && appData(n).status === 'INVITED';
const inBell = (n) => APP_TYPES.has(n.type) || isInvite(n) || (n.type === 'NEW_MESSAGE' && !!appData(n).link);
// The member a follow, a profile view or an invite is from.
const appActor = (n) => {
    const { followerId, viewerId, inviterId, senderId } = appData(n);
    const id = followerId || viewerId || inviterId || senderId;
    return typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
};
// Only links inside the app; an invite opens its event, a follow or a view
// that member's profile.
const appLink = (n) => {
    const { link, eventId } = appData(n);
    if (typeof link === 'string' && /^\/(?![\/\\])/.test(link)) return link;
    if (isInvite(n) && typeof eventId === 'string' && /^[A-Za-z0-9_-]+$/.test(eventId)) return `/events/${eventId}`;
    const actor = appActor(n);
    return actor ? `/builder/${actor}` : null;
};

// BIES's relay asks who's reading (NIP-42). Never with a signer that needs a
// tap (Amber): these subscriptions open again by themselves, with no one
// there to tap (as nostrService's handleRelayAuth).
const relayAuth = async (evt) => {
    if (!nostrSigner.canSignSilently) return undefined;
    try { return await nostrSigner.signEvent(evt); } catch { return undefined; }
};

const sameIds = (a, b) => a.size === b.size && [...a].every((id) => b.has(id));

const RETRY_FIRST_MS = 5000;
const RETRY_MAX_MS = 30000;

/**
 * Keeps a subscription on BIES's relay open while the bell is up. It closes
 * by itself when the connection goes: the app in the background, the Feed
 * or sign-out closing the shared pool's connection, the relay dropping it.
 * Then it's opened again after 5 s (longer while that keeps failing, up to
 * 30 s), and at once when the page is shown again (the connection may have
 * died in the background without a word).
 * open({ onclose, oneose }) subscribes, passing both on to subscribeMany.
 * Returns stop(): it closes the subscription, which then isn't reopened.
 */
function keepSubscribed(open) {
    let sub = null;
    let live = null; // the open one's token: a close from an older one is ours
    let timer = null;
    let wait = RETRY_FIRST_MS;
    let stopped = false;
    const start = () => {
        clearTimeout(timer);
        timer = null;
        if (stopped) return;
        const previous = sub;
        const token = {};
        live = token;
        sub = open({
            oneose: () => { if (live === token) wait = RETRY_FIRST_MS; },
            onclose: () => {
                // Not when we closed it (replaced, or stopped), nor twice.
                if (stopped || live !== token || timer) return;
                timer = setTimeout(start, wait);
                wait = Math.min(wait * 2, RETRY_MAX_MS);
            },
        });
        previous?.close();
    };
    // After the page's other listeners: the Feed's closes the connection then.
    const onVisible = () => {
        if (stopped || document.visibilityState !== 'visible') return;
        clearTimeout(timer);
        wait = RETRY_FIRST_MS;
        timer = setTimeout(start, 0);
    };
    document.addEventListener('visibilitychange', onVisible);
    start();
    return () => {
        stopped = true;
        clearTimeout(timer);
        timer = null;
        document.removeEventListener('visibilitychange', onVisible);
        sub?.close();
        sub = null;
    };
}

/**
 * NostrNotifications — subscribes to the BIES private relay for reactions,
 * reposts, and replies targeting the current user's posts.  Renders a bell
 * icon with unread count badge and a dropdown list of clickable notifications,
 * with the app's own notices (APP_TYPES) mixed in by time.
 */
/**
 * `appBar`: the member app bar's bell (design study F1/F32): a key that opens
 * the Notifications page, with the unread count in a red pill: what's unread
 * there, so no relay subscriptions.
 */
const NostrNotifications = ({ mobile = false, appBar = false }) => {
    const { t } = useTranslation();
    const [isOpen, setIsOpen] = useState(false);
    const [notifications, setNotifications] = useState([]);
    const [profiles, setProfiles] = useState({});
    const [myPubkey, setMyPubkey] = useState(null);
    const [myPostIds, setMyPostIds] = useState(new Set());
    const { user, notifications: appNotifications, refreshNotifications, notificationsSeenAt, markNotificationsSeen } = useAuth();
    const { seen: seenKey, read: readKey } = relayNoticeKeys(user?.id || '');
    const [readIds, setReadIds] = useState(() => {
        try {
            return new Set(JSON.parse(localStorage.getItem(readKey) || '[]'));
        } catch { return new Set(); }
    });
    const navigate = useNavigate();
    const fetchedProfiles = useRef(new Set());

    // The bell counts what came since its list was last opened (as on Facebook):
    // the app's notices since the server's seenAt, the relay's since this browser's.
    // Per account, so another member signed in on this browser starts from their own.
    const [relaySeen, setRelaySeen] = useState(() => Number(localStorage.getItem(seenKey)) || 0);
    const requestedSeen = useRef(null);
    const previews = useDirectPreviews(user, appNotifications, isOpen);
    const { flags } = useFeatureFlags();
    useEffect(() => { refreshNotifications?.(); }, []);
    // Nothing from members blocked either way, or muted on this device:
    // filtered when shown, so a new block clears what came before too.
    const blocks = useBlocks();
    const muted = useMuted();
    const hiddenActor = (pubkey) => blocks.pubkeys.has(pubkey) || muted.has(pubkey);
    // The phone app's bell leads to Notifications, which lists the app's own
    // notices (a Feed like or reply reaches those too, through the server):
    // it counts what that page shows, and nothing from the relay, which it
    // could neither show nor clear. The website's dropdown lists Feed activity
    // from the relay, while Feed is on.
    const relayOn = !appBar && flags.feed !== false;
    const native = isNativePlatform();
    const appItems = (appNotifications || [])
        .filter((n) => (appBar || inBell(n)) && noticeShown(n, flags, native) && !(appActor(n) && blocks.ids.has(appActor(n))))
        .map((n) => ({ id: `app:${n.id}`, app: n, at: new Date(n.createdAt).getTime(), createdAt: Math.floor(new Date(n.createdAt).getTime() / 1000) }));
    const relayItems = relayOn ? notifications.filter((n) => !hiddenActor(n.actorPubkey)) : [];
    const items = [...relayItems, ...appItems].sort((a, b) => b.createdAt - a.createdAt);
    const isUnread = (item) => (item.app ? !item.app.isRead : !readIds.has(item.id));
    // To the millisecond for the app's (as the server counts them), to the second for the relay's.
    const appSeen = notificationsSeenAt ? new Date(notificationsSeenAt).getTime() : 0;
    const isNew = (item) => isUnread(item) && (item.app ? item.at > appSeen : item.createdAt > relaySeen);
    const unreadCount = items.filter(isUnread).length;
    const newCount = items.filter(isNew).length;

    const newestApp = newestNoticeAt(appItems.map(item => item.app));
    const newestRelay = relayItems.reduce((at, item) => Math.max(at, item.createdAt), 0);
    useEffect(() => {
        if (!isOpen || appBar) {
            requestedSeen.current = null;
            return;
        }
        if (newestRelay > relaySeen) {
            const at = Math.max(newestRelay, Number(localStorage.getItem(seenKey)) || 0);
            setRelaySeen(at);
            localStorage.setItem(seenKey, String(at));
        }
        if (newestApp && Date.parse(newestApp) > appSeen && newestApp !== requestedSeen.current) {
            requestedSeen.current = newestApp;
            markNotificationsSeen?.(newestApp);
        }
    }, [isOpen, appBar, newestApp, appSeen, newestRelay, relaySeen, seenKey, markNotificationsSeen]);

    // Persist read IDs
    const markAllRead = useCallback(() => {
        const allIds = new Set(notifications.map(n => n.id));
        setReadIds(allIds);
        localStorage.setItem(readKey, JSON.stringify([...allIds]));
        // The bell's count starts again when it opens, so ask the list itself whether any are unread.
        if ((appNotifications || []).some((n) => !n.isRead)) {
            notificationsApi.markAllRead().then(() => refreshNotifications?.()).catch(() => {});
        }
    }, [notifications, appNotifications, refreshNotifications, readKey]);

    const markRead = useCallback((id) => {
        setReadIds(prev => {
            const next = new Set(prev);
            next.add(id);
            localStorage.setItem(readKey, JSON.stringify([...next]));
            return next;
        });
    }, [readKey]);

    // My key, to find replies and likes on my posts: my BIES account's, at
    // once, as on the Feed. The signer only without one (a signer app may
    // never answer); nothing is signed with it here.
    const accountPubkey = user?.nostrPubkey || null;
    useEffect(() => {
        if (accountPubkey) { setMyPubkey(accountPubkey); return undefined; }
        if (!relayOn) return undefined;
        let cancelled = false;
        nostrSigner.getPublicKey().then(pk => {
            if (pk && !cancelled) setMyPubkey(pk);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [accountPubkey, relayOn]);

    // Batch-fetch profiles for notification actors
    const fetchProfiles = useCallback(async (pubkeys) => {
        const toFetch = pubkeys.filter(pk => !fetchedProfiles.current.has(pk));
        if (toFetch.length === 0) return;
        toFetch.forEach(pk => fetchedProfiles.current.add(pk));
        try {
            const profileMap = await nostrService.getProfiles(toFetch);
            if (profileMap.size > 0) {
                setProfiles(prev => {
                    const next = { ...prev };
                    for (const [pk, p] of profileMap) next[pk] = p;
                    return next;
                });
            }
        } catch { /* ignore */ }
    }, []);

    // Step 1: Subscribe to the user's own posts on BIES relay to know which post IDs are "mine"
    // (kept open: keepSubscribed). Opened again, the same posts leave step 2
    // as it is; a post that's new (since, or after it was opened) opens step 2 again with it.
    useEffect(() => {
        if (!myPubkey || !relayOn) return undefined;

        return keepSubscribed(({ onclose, oneose }) => {
            const postIds = new Set();
            let eosed = false;
            return nostrService.pool.subscribeMany(
                [BIES_RELAY],
                { kinds: [1], authors: [myPubkey], limit: 200 },
                {
                    onevent: (event) => {
                        postIds.add(event.id);
                        if (eosed) setMyPostIds(prev => (prev.has(event.id) ? prev : new Set([...prev, event.id])));
                    },
                    oneose: () => {
                        oneose();
                        eosed = true;
                        setMyPostIds(prev => (sameIds(prev, postIds) ? prev : new Set(postIds)));
                    },
                    onclose,
                    onauth: relayAuth,
                }
            );
        });
    }, [myPubkey, relayOn]);

    // Step 2: Subscribe to reactions, reposts, and replies on the BIES relay
    // (kept open: keepSubscribed; what it sends again is skipped by id).
    useEffect(() => {
        if (!relayOn || !myPubkey || myPostIds.size === 0) return undefined;

        const postIdArray = [...myPostIds];
        const profileQueue = new Set();
        let debounceTimer = null;

        const stop = keepSubscribed(({ onclose, oneose }) => nostrService.pool.subscribeMany(
            [BIES_RELAY],
            { kinds: [7, 6, 1], '#e': postIdArray, limit: 200 },
            {
                onevent: (event) => {
                    // Skip own events
                    if (event.pubkey === myPubkey) return;

                    // Determine which post this targets
                    const eTags = event.tags.filter(t => t[0] === 'e');
                    const targetPostId = eTags.map(t => t[1]).find(id => myPostIds.has(id));
                    if (!targetPostId) return;

                    let type;
                    if (event.kind === 7) type = 'like';
                    else if (event.kind === 6) type = 'repost';
                    else if (event.kind === 1) type = 'reply';
                    else return;

                    const notif = {
                        id: event.id,
                        type,
                        actorPubkey: event.pubkey,
                        targetPostId,
                        content: event.kind === 1 ? event.content : null,
                        createdAt: event.created_at,
                    };

                    setNotifications(prev => {
                        if (prev.some(n => n.id === event.id)) return prev;
                        const next = [notif, ...prev];
                        next.sort((a, b) => b.createdAt - a.createdAt);
                        return next.slice(0, 100); // Keep max 100
                    });

                    // Queue profile fetch
                    profileQueue.add(event.pubkey);
                    clearTimeout(debounceTimer);
                    debounceTimer = setTimeout(() => {
                        fetchProfiles([...profileQueue]);
                        profileQueue.clear();
                    }, 500);
                },
                oneose: () => {
                    oneose();
                    // Fetch all queued profiles
                    if (profileQueue.size > 0) {
                        fetchProfiles([...profileQueue]);
                        profileQueue.clear();
                    }
                },
                onclose,
                onauth: relayAuth,
            }
        ));

        return () => {
            clearTimeout(debounceTimer);
            stop();
        };
    }, [relayOn, myPubkey, myPostIds, fetchProfiles]);

    // Format timestamp
    const timeAgo = (ts) => {
        const diff = Math.floor(Date.now() / 1000) - ts;
        if (diff < 60) return 'just now';
        if (diff < 3600) return `${Math.floor(diff / 60)}m`;
        if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
        if (diff < 604800) return `${Math.floor(diff / 86400)}d`;
        return new Date(ts * 1000).toLocaleDateString();
    };

    const getDisplayName = (pubkey) => {
        const p = profiles[pubkey];
        if (p?.display_name) return p.display_name;
        if (p?.name) return p.name;
        const npub = nip19.npubEncode(pubkey);
        return npub.slice(0, 12) + '...';
    };

    const getAvatar = (pubkey) => {
        return profiles[pubkey]?.picture || null;
    };

    const getIcon = (type) => {
        switch (type) {
            case 'like': return <Heart size={10} style={{ color: '#ef4444' }} fill="#ef4444" />;
            case 'repost': return <Repeat size={10} style={{ color: '#22c55e' }} />;
            case 'reply': return <MessageCircle size={10} style={{ color: '#7c3aed' }} />;
            default: return <Bell size={10} />;
        }
    };

    const getLabel = (type) => {
        switch (type) {
            case 'like': return 'liked your post';
            case 'repost': return 'reposted your post';
            case 'reply': return 'replied to your post';
            default: return 'interacted with your post';
        }
    };

    const handleNotificationClick = (notif) => {
        setIsOpen(false);
        if (notif.app) {
            if (!notif.app.isRead) {
                notificationsApi.markRead(notif.app.id).then(() => refreshNotifications?.()).catch(() => {});
            }
            // Not to a page this copy of the app doesn't have (utils/appPaths.js).
            navigate(pathOrNotifications(appLink(notif.app) || '/notifications', flags));
            return;
        }
        markRead(notif.id);
        // Navigate to feed — the post should be visible in the private relay feed
        navigate('/feed', { state: { scrollToPost: notif.targetPostId } });
    };

    if (appBar) {
        const label = newCount > 0 ? t('lk.unread', { count: newCount }) : t('lk.notifications');
        return (
            <button type="button" className="lk-key" data-lk-key="bell" aria-label={label} title={label} onClick={() => navigate('/notifications')}>
                <Bell size={18} strokeWidth={1.8} aria-hidden="true" />
                {newCount > 0 && <span className="lk-badge" aria-hidden="true">{newCount > 9 ? '9+' : newCount}</span>}
            </button>
        );
    }

    return (
        <div className={`nostr-notif-wrap ${mobile ? 'nostr-notif-mobile' : ''}`}>
            <button
                className="nostr-notif-btn"
                aria-label="Notifications"
                onClick={() => setIsOpen(!isOpen)}
            >
                <Bell size={mobile ? 20 : 20} />
                {newCount > 0 && (
                    <span className="nostr-notif-badge">
                        {newCount > 9 ? '9+' : newCount}
                    </span>
                )}
            </button>

            {isOpen && (
                <>
                    <div className="nostr-notif-overlay" onClick={() => setIsOpen(false)} />
                    <div className="nostr-notif-dropdown">
                        <div className="nostr-notif-header">
                            <span>Notifications</span>
                            {unreadCount > 0 && (
                                <button className="nostr-notif-mark-read" onClick={markAllRead}>
                                    Mark all read
                                </button>
                            )}
                        </div>
                        <div className="nostr-notif-list">
                            {items.length === 0 ? (
                                <div className="nostr-notif-empty">
                                    <Bell size={24} style={{ opacity: 0.3, marginBottom: '8px' }} />
                                    <p>No notifications yet</p>
                                    <p style={{ fontSize: '0.84rem', opacity: 0.6 }}>
                                        Likes, reposts, and replies to your posts will appear here
                                    </p>
                                </div>
                            ) : (
                                items.map(notif => notif.app ? (
                                    <button
                                        key={notif.id}
                                        className={`nostr-notif-item ${isUnread(notif) ? 'unread' : ''}`}
                                        onClick={() => handleNotificationClick(notif)}
                                    >
                                        <div className="nostr-notif-item-avatar">
                                            <div className="nostr-notif-item-avatar-placeholder nostr-notif-app-icon"><Info size={18} /></div>
                                        </div>
                                        <div className="nostr-notif-item-body">
                                            <p><strong>{notif.app.title}</strong></p>
                                            {notif.app.body && <p className="nostr-notif-item-preview">{previews[notif.app.id] || notif.app.body}</p>}
                                            <span className="nostr-notif-item-time">{timeAgo(notif.createdAt)}</span>
                                        </div>
                                        {isUnread(notif) && <div className="nostr-notif-dot" />}
                                    </button>
                                ) : (
                                    <button
                                        key={notif.id}
                                        className={`nostr-notif-item ${!readIds.has(notif.id) ? 'unread' : ''}`}
                                        onClick={() => handleNotificationClick(notif)}
                                    >
                                        <div className="nostr-notif-item-avatar">
                                            {getAvatar(notif.actorPubkey) ? (
                                                <img src={getAvatar(notif.actorPubkey)} alt="" />
                                            ) : (
                                                <InitialAvatar name={profiles[notif.actorPubkey]?.display_name || profiles[notif.actorPubkey]?.name} />
                                            )}
                                            <div className="nostr-notif-item-icon">{getIcon(notif.type)}</div>
                                        </div>
                                        <div className="nostr-notif-item-body">
                                            <p>
                                                <strong>{getDisplayName(notif.actorPubkey)}</strong>{' '}
                                                {getLabel(notif.type)}
                                            </p>
                                            {notif.content && (
                                                <p className="nostr-notif-item-preview">
                                                    {notif.content.slice(0, 80)}{notif.content.length > 80 ? '...' : ''}
                                                </p>
                                            )}
                                            <span className="nostr-notif-item-time">{timeAgo(notif.createdAt)}</span>
                                        </div>
                                        {!readIds.has(notif.id) && <div className="nostr-notif-dot" />}
                                    </button>
                                ))
                            )}
                        </div>
                    </div>
                </>
            )}

            <style jsx>{`
                .nostr-notif-wrap {
                    position: relative;
                    display: flex;
                    align-items: center;
                }

                .nostr-notif-btn {
                    position: relative;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    padding: 8px;
                    color: white;
                    background: none;
                    border: none;
                    border-radius: 50%;
                    cursor: pointer;
                    transition: background 0.2s;
                }
                .nostr-notif-btn:hover {
                    background: rgba(255, 255, 255, 0.1);
                }

                .nostr-notif-badge {
                    position: absolute;
                    top: 2px;
                    right: 2px;
                    background: #ef4444;
                    color: white;
                    font-size: 11.5px;
                    min-width: 16px;
                    height: 16px;
                    border-radius: 8px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    border: 2px solid var(--color-primary);
                    font-weight: 700;
                    padding: 0 3px;
                    line-height: 1;
                }

                .nostr-notif-overlay {
                    position: fixed;
                    top: 0;
                    left: 0;
                    right: 0;
                    bottom: 0;
                    z-index: 199;
                }

                .nostr-notif-dropdown {
                    position: fixed;
                    top: 73px;
                    right: 16px;
                    width: 280px;
                    background: var(--color-surface, #fff);
                    border: 1px solid var(--color-gray-100, #f3f4f6);
                    border-radius: var(--radius-md, 8px);
                    box-shadow: var(--shadow-lg, 0 4px 16px rgba(0,0,0,0.12));
                    z-index: 200;
                    animation: nostrNotifSlide 0.2s ease-out;
                    overflow: hidden;
                }

                @keyframes nostrNotifSlide {
                    from { opacity: 0; transform: translateY(-10px); }
                    to { opacity: 1; transform: translateY(0); }
                }

                .nostr-notif-header {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    padding: 0.5rem 0.75rem;
                    color: var(--color-gray-400, #9ca3af);
                    text-transform: uppercase;
                    font-size: 0.79rem;
                    font-weight: 600;
                    letter-spacing: 0.03em;
                }

                .nostr-notif-mark-read {
                    background: none;
                    border: none;
                    color: var(--color-primary, #1a2b6b);
                    font-size: 0.79rem;
                    font-weight: 600;
                    cursor: pointer;
                    padding: 2px 6px;
                    border-radius: var(--radius-sm, 4px);
                    text-transform: none;
                    transition: background 0.15s;
                }
                .nostr-notif-mark-read:hover {
                    background: var(--color-gray-100, #f3f4f6);
                }

                .nostr-notif-list {
                    overflow-y: auto;
                    max-height: 320px;
                }

                .nostr-notif-empty {
                    padding: 1.25rem 0.75rem;
                    text-align: center;
                    color: var(--color-gray-400, #9ca3af);
                    font-size: 0.89rem;
                }
                .nostr-notif-empty p { margin: 0; }

                .nostr-notif-item {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    width: 100%;
                    padding: 0.5rem 0.75rem;
                    background: transparent;
                    border: none;
                    cursor: pointer;
                    text-align: left;
                    transition: background 0.12s;
                    font-family: inherit;
                    color: var(--color-neutral-dark, #111);
                    border-radius: var(--radius-sm, 4px);
                    margin: 0 0.25rem;
                    width: calc(100% - 0.5rem);
                }
                .nostr-notif-item:hover {
                    background: var(--color-gray-100, #f3f4f6);
                }
                .nostr-notif-item.unread {
                    background: rgba(59, 130, 246, 0.05);
                }
                .nostr-notif-item.unread:hover {
                    background: rgba(59, 130, 246, 0.1);
                }

                .nostr-notif-item-avatar {
                    position: relative;
                    flex-shrink: 0;
                    width: 30px;
                    height: 30px;
                }
                .nostr-notif-item-avatar img {
                    width: 30px;
                    height: 30px;
                    border-radius: 50%;
                    object-fit: cover;
                }
                .nostr-notif-item-avatar-placeholder {
                    width: 30px;
                    height: 30px;
                    border-radius: 50%;
                    background: var(--color-gray-200, #e5e7eb);
                }
                .nostr-notif-app-icon {
                    display: flex; align-items: center; justify-content: center;
                    background: #e8eefb; color: var(--color-primary, #0047AB);
                }
                .nostr-notif-item-icon {
                    position: absolute;
                    bottom: -2px;
                    right: -4px;
                    background: var(--color-surface, #fff);
                    border-radius: 50%;
                    width: 16px;
                    height: 16px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    box-shadow: 0 1px 2px rgba(0,0,0,0.1);
                }

                .nostr-notif-item-body {
                    flex: 1;
                    min-width: 0;
                }
                .nostr-notif-item-body p {
                    font-size: 0.89rem;
                    line-height: 1.3;
                    margin: 0;
                }
                .nostr-notif-item-body strong {
                    font-weight: 600;
                }

                .nostr-notif-item-preview {
                    color: var(--color-gray-400, #9ca3af);
                    font-size: 0.81rem !important;
                    margin-top: 1px !important;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }

                .nostr-notif-item-time {
                    font-size: 0.77rem;
                    color: var(--color-gray-400, #9ca3af);
                    margin-top: 1px;
                    display: block;
                }

                .nostr-notif-dot {
                    width: 6px;
                    height: 6px;
                    border-radius: 50%;
                    background: var(--color-primary, #1a2b6b);
                    flex-shrink: 0;
                }

                @media (max-width: 768px) {
                    .nostr-notif-dropdown {
                        top: calc(73px + env(safe-area-inset-top, 0px));
                        right: 8px;
                        width: 300px;
                        max-width: calc(100vw - 16px);
                    }
                }

                /* Dark mode */
                :global([data-theme="dark"]) .nostr-notif-dropdown {
                    background: var(--color-surface, #1e1e2e);
                    border-color: rgba(255, 255, 255, 0.1);
                }
                :global([data-theme="dark"]) .nostr-notif-item:hover {
                    background: rgba(255, 255, 255, 0.05);
                }
                :global([data-theme="dark"]) .nostr-notif-item.unread {
                    background: rgba(59, 130, 246, 0.1);
                }
                :global([data-theme="dark"]) .nostr-notif-item.unread:hover {
                    background: rgba(59, 130, 246, 0.15);
                }
                :global([data-theme="dark"]) .nostr-notif-item-icon {
                    background: var(--color-surface, #1e1e2e);
                }
                :global([data-theme="dark"]) .nostr-notif-mark-read:hover {
                    background: rgba(255, 255, 255, 0.08);
                }
                :global([data-theme="dark"]) .nostr-notif-close:hover {
                    background: rgba(255, 255, 255, 0.08);
                }
                :global([data-theme="dark"]) .nostr-notif-badge {
                    border-color: var(--color-primary, #1a2b6b);
                }
            `}</style>
        </div>
    );
};

export default function AccountBell(props) {
    const { user } = useAuth();
    return <NostrNotifications key={user?.id} {...props} />;
}
