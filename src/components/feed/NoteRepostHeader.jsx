import { Repeat2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { STROKE } from '../../design/kit';

/** Who reposted a post, over it: "You reposted", "Ana reposted", "Ana and Carlos reposted". */
const NoteRepostHeader = ({ reposters, myPubkey, getDisplayName, t }) => {
  if (!reposters || reposters.length === 0) return null;
  const mine = reposters.some((r) => r.pubkey === myPubkey);
  const others = reposters.filter((r) => r.pubkey !== myPubkey);
  const first = mine ? null : others[0];
  const label = mine
    ? t(others.length ? 'lkco.feed.youAndReposted' : 'lkco.feed.youReposted', { count: others.length })
    : others.length === 1 ? t('lkco.feed.reposted1', { name: getDisplayName(first.pubkey) })
      : others.length === 2 ? t('lkco.feed.reposted2', { name: getDisplayName(first.pubkey), other: getDisplayName(others[1].pubkey) })
        : t('lkco.feed.repostedMany', { name: getDisplayName(first.pubkey), count: others.length - 1 });
  return (
    <Link className="lkco-repost-credit" to={mine ? '/profile' : `/builder/${first.pubkey}`}>
      <Repeat2 strokeWidth={STROKE} aria-hidden="true" />{label}
    </Link>
  );
};

export default NoteRepostHeader;
