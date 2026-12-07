import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Play } from 'lucide-react';
import { openExternal } from '../../utils/openExternal';
import { isNativePlatform } from '../../utils/platform';
import '../../design/areas/courses.css';

const YT_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;

const youtube = (id) => ({
    kind: 'iframe',
    src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`,
    site: 'YouTube',
    watch: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
    poster: true,
    id,
});

/**
 * A YouTube video as its thumbnail with a play key that opens it on YouTube
 * (the in-app browser in the phone app). Used in the phone app, whose page
 * origin (capacitor://localhost) YouTube's embedded player refuses.
 */
export function YouTubePoster({ id }) {
    const { t } = useTranslation();
    const label = t('lkco.lesson.watchOn', { site: 'YouTube' });
    return <button type="button" className="lk-video-poster" onClick={() => openExternal(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`)} aria-label={label}>
        <img src={`https://img.youtube.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`} alt="" loading="lazy" />
        <span className="lk-video-play" aria-hidden="true"><Play strokeWidth={1.8} /></span>
        <span className="lk-video-site">{label}</span>
    </button>;
}
// An unlisted Vimeo video needs its hash (vimeo.com/<id>/<hash>) to play.
const vimeo = (id, hash = '') => ({
    kind: 'iframe', site: 'Vimeo',
    src: `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ''}`,
    watch: `https://vimeo.com/${id}${hash ? `/${hash}` : ''}`,
});

/**
 * Classifies a video URL into one of:
 *  - { kind: 'iframe', src, site, watch } — YouTube / Vimeo embed, and its page there
 *  - { kind: 'file', src }    — direct .mp4 / .webm
 *  - { kind: 'link', href }   — unknown but http(s): safe link-out
 *  - { kind: 'none' }         — empty or unusable
 */
const classify = (url) => {
    if (!url || typeof url !== 'string') return { kind: 'none' };

    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return { kind: 'none' };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { kind: 'none' };
    }

    const host = parsed.hostname.replace(/^www\.|^m\./, '').toLowerCase();

    // YouTube
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
        let id = '';
        if (parsed.pathname === '/watch') {
            id = parsed.searchParams.get('v') || '';
        } else if (/^\/(embed|shorts|live)\//.test(parsed.pathname)) {
            id = parsed.pathname.split('/')[2] || '';
        }
        if (YT_ID_RE.test(id)) return youtube(id);
    }
    if (host === 'youtu.be') {
        const id = parsed.pathname.slice(1).split('/')[0];
        if (YT_ID_RE.test(id)) return youtube(id);
    }

    // Vimeo
    if (host === 'vimeo.com') {
        const match = parsed.pathname.match(/^\/(\d+)(?:\/([0-9a-f]{6,20}))?(?:\/|$)/);
        if (match) return vimeo(match[1], match[2]);
    }
    if (host === 'player.vimeo.com') {
        const match = parsed.pathname.match(/^\/video\/(\d+)/);
        if (match) return vimeo(match[1], /^[0-9a-f]{6,20}$/.test(parsed.searchParams.get('h') || '') ? parsed.searchParams.get('h') : '');
    }

    // Direct video files (query strings allowed — pathname excludes them)
    if (/\.(mp4|webm)$/i.test(parsed.pathname)) {
        return { kind: 'file', src: url };
    }

    return { kind: 'link', href: url };
};

/**
 * A lesson's video. YouTube and Vimeo play embedded, with "Watch on YouTube"
 * under them in case the embed can't play here (it opens the video outside
 * the app). The embed sends the page's origin as its Referer: YouTube refuses
 * to play without one (its "Error 153").
 *
 * In the phone app the page's origin is capacitor://localhost, which YouTube
 * doesn't accept either, so there a YouTube lesson is its thumbnail with a
 * play key that opens the video in the in-app browser.
 */
const VideoEmbed = ({ url, caption }) => {
    const { t } = useTranslation();
    const video = useMemo(() => classify(url), [url]);

    if (video.kind === 'none') return null;
    const poster = video.poster && isNativePlatform();

    return (<>
        <figure style={{ margin: 0 }}>
            {poster && <YouTubePoster id={video.id} />}
            {video.kind === 'iframe' && !poster && (
                <div style={{
                    position: 'relative',
                    width: '100%',
                    paddingTop: '56.25%',
                    background: 'var(--color-gray-900)',
                    borderRadius: 'var(--radius-md)',
                    overflow: 'hidden',
                }}>
                    <iframe
                        src={video.src}
                        title={caption || 'Video'}
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: '100%',
                            border: 'none',
                        }}
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowFullScreen
                        loading="lazy"
                        referrerPolicy="strict-origin-when-cross-origin"
                    />
                </div>
            )}

            {video.kind === 'file' && (
                <video
                    controls
                    preload="metadata"
                    src={video.src}
                    style={{
                        maxWidth: '100%',
                        width: '100%',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--color-gray-900)',
                    }}
                >
                    <a href={video.src} target="_blank" rel="noopener noreferrer">{video.src}</a>
                </video>
            )}

            {video.kind === 'link' && (
                <a
                    href={video.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                        padding: '0.75rem 1rem',
                        border: '1px solid var(--color-gray-200)',
                        borderRadius: 'var(--radius-md)',
                        color: 'var(--color-primary)',
                        fontSize: '0.99rem',
                        fontWeight: 600,
                        textDecoration: 'none',
                        wordBreak: 'break-all',
                    }}
                >
                    <ExternalLink size={16} style={{ flexShrink: 0 }} /> {video.href}
                </a>
            )}

            {caption && (
                <figcaption style={{
                    margin: '0.5rem 0 0',
                    fontSize: '0.94rem',
                    color: 'var(--color-gray-500)',
                }}>
                    {caption}
                </figcaption>
            )}
        </figure>
        {video.kind === 'iframe' && !poster && (
            <div className="lk-actions">
                <button type="button" className="lk-mini-action" onClick={() => openExternal(video.watch)}>
                    <ExternalLink size={16} aria-hidden="true" />{t('lkco.lesson.watchOn', { site: video.site })}
                </button>
            </div>
        )}
    </>);
};

export default VideoEmbed;
