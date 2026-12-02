import ProfilePhoto from '../Avatar';
import InitialAvatar from '../InitialAvatar';

export default function Avatar({ name, src }) {
    return <span className="pilot-avatar"><ProfilePhoto src={src} fallback={<InitialAvatar name={name} />} /></span>;
}
