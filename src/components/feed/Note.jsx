import { Link } from 'react-router-dom';
import {
  MoreHorizontal, Share, Link as LinkIcon, Type, Hash, Code, Trash2, VolumeX, Flag, Ban, Heart, MessageCircle, Repeat2, Zap, Globe, Lock,
} from 'lucide-react';
import InitialAvatar from '../InitialAvatar';
import NoteRepostHeader from './NoteRepostHeader';
import ParsedNote from './ParsedNote';
import NoteImage from './NoteImage';
import TranslatableText from '../TranslatableText';
import { STROKE } from '../../design/kit';
import { TopSheet } from '../../design/sheets';
import '../../design/areas/courses.css';

/**
 * A post as the design study's post card: who posted it (their photo, name
 * and place, and when), its text and pictures across the card, then Like,
 * Replies, Repost and Share. Its "…" opens the post's actions (copy, zap
 * where zaps are on, delete, mute, report, block). In `detail` (Post &
 * replies) there's no Replies key.
 */
const Note = ({
  post,
  profiles,
  stats,
  isLiked,
  isReposted,
  isOwnPost,
  myPubkey,
  postMenuOpen,
  repostMenuOpen,
  onToggleComments,
  onLike,
  onRepostMenuToggle,
  onRepost,
  onZap,
  onShare,
  allowPublicRepost,
  onPostMenuToggle,
  onDeletePost,
  onMuteUser,
  onBlockUser,
  onReport,
  onCopyLink,
  onCopyText,
  onCopyId,
  onCopyRaw,
  parseNoteContent,
  formatTime,
  formatCount,
  getDisplayName,
  getAvatar,
  onImageClick,
  renderOtherMedia,
  detail = false,
  t,
  children,
}) => {
  const { text, images, otherMedia } = parseNoteContent(post.content);
  const profile = profiles[post.pubkey];
  const avatar = getAvatar(post.pubkey);
  const name = getDisplayName(post.pubkey);
  const when = formatTime(post.created_at);
  const close = () => onPostMenuToggle?.();
  const count = (n) => (n ? <span className="lkco-post-count">{formatCount(n)}</span> : null);
  // In the app there's one place to repost to (the BIES feed): no choice to make.
  const repost = () => (allowPublicRepost ? onRepostMenuToggle() : !isReposted && onRepost('private'));
  const command = (key, Icon, label, onClick, danger) => <button key={key} type="button"
    className={'lk-menu-command' + (danger ? ' lk-report-option' : '')} onClick={onClick}>
    <Icon strokeWidth={STROKE} aria-hidden="true" /><span>{label}</span>
  </button>;

  return (
    <article className={'lkco-post' + (detail ? ' lkco-post-detail' : '')} data-post-id={post.id}>
      {post._reposters?.length > 0 && (
        <NoteRepostHeader reposters={post._reposters} myPubkey={myPubkey} getDisplayName={getDisplayName}
          repostTime={post._repostTime} formatTime={formatTime} t={t} />
      )}
      <div className="lkco-post-author">
        <Link className="lkco-feed-author" to={`/builder/${post.pubkey}`} aria-label={t('lkco.feed.viewProfile', { name })}>
          <span className="lk-avatar">{avatar ? <img src={avatar} alt="" /> : <InitialAvatar name={profile?.display_name || profile?.name} />}</span>
          <span><strong>{name}</strong><small>{[profile?.place, when].filter(Boolean).join(' · ')}</small></span>
        </Link>
        {onPostMenuToggle && <button type="button" className="lkco-item-overflow" onClick={onPostMenuToggle}
          aria-label={t('lkco.feed.postActions')} aria-haspopup="dialog" aria-expanded={!!postMenuOpen}>
          <MoreHorizontal strokeWidth={STROKE} aria-hidden="true" />
        </button>}
      </div>

      {text && <div className="lkco-post-text"><ParsedNote text={text} profiles={profiles} getDisplayName={getDisplayName} /></div>}
      {text && <TranslatableText text={text} buttonOnly />}
      <NoteImage images={images} onImageClick={onImageClick} />
      {otherMedia.length > 0 && renderOtherMedia(otherMedia)}
      {children}

      <div className="lkco-post-actions">
        <button type="button" className="lkco-post-action" data-act="like" aria-pressed={!!isLiked} onClick={onLike}
          aria-label={t('lkco.feed.like')}>
          <Heart strokeWidth={STROKE} aria-hidden="true" fill={isLiked ? 'currentColor' : 'none'} />{count(stats.likes)}
        </button>
        {!detail && <button type="button" className="lkco-post-action" onClick={onToggleComments} aria-label={t('lkco.feed.replies')}>
          <MessageCircle strokeWidth={STROKE} aria-hidden="true" />{count(stats.replies)}
        </button>}
        <span className="lkco-repost">
          <button type="button" className="lkco-post-action" data-act="repost" aria-pressed={!!isReposted} onClick={repost}
            aria-label={t('lkco.feed.repost')} title={t(isReposted ? 'lkco.feed.reposted' : 'lkco.feed.repostHint')}>
            <Repeat2 strokeWidth={STROKE} aria-hidden="true" />{count(stats.reposts)}
          </button>
        </span>
        {onShare
          ? <button type="button" className="lkco-post-action" onClick={onShare} aria-label={t('lkco.feed.share')}>
            <Share strokeWidth={STROKE} aria-hidden="true" /></button>
          : <span className="lkco-post-action" aria-hidden="true" />}
      </div>

      {repostMenuOpen && allowPublicRepost && <TopSheet title={t('lkco.feed.repost')} onClose={onRepostMenuToggle}>
        {command('private', Lock, t('lkco.feed.repostPrivate'), () => onRepost('private'))}
        {command('public', Globe, t('lkco.feed.repostPublic'), () => onRepost('public'))}
      </TopSheet>}

      {postMenuOpen && <TopSheet title={t('lkco.feed.postActions')} onClose={close} className="lk-actions-sheet">
        {onCopyLink && command('link', LinkIcon, t('lkco.feed.copyLink'), onCopyLink)}
        {onCopyText && command('text', Type, t('lkco.feed.copyText'), onCopyText)}
        {onZap && command('zap', Zap, t('lkco.feed.zap'), () => { close(); onZap(); })}
        {onCopyId && command('id', Hash, t('lkco.feed.copyId'), onCopyId)}
        {onCopyRaw && command('raw', Code, t('lkco.feed.copyRaw'), onCopyRaw)}
        <div className="lk-safety-actions">
          {isOwnPost
            ? command('delete', Trash2, t('lkco.feed.delete'), onDeletePost, true)
            : <>
              {command('mute', VolumeX, t('lkco.feed.mute', { name }), onMuteUser, true)}
              {command('report', Flag, t('lkco.feed.report'), onReport, true)}
              {onBlockUser && command('block', Ban, t('lkco.feed.block', { name }), () => { close(); onBlockUser(); }, true)}
            </>}
        </div>
      </TopSheet>}
    </article>
  );
};

export default Note;
