import { Briefcase, CalendarDays, Camera, Coffee, Hammer, Hash, Lightbulb, Lock, Megaphone, MessagesSquare, Sprout, Users } from 'lucide-react';

const icons = {
    hash: [Hash, 'Hash'], chat: [MessagesSquare, 'Conversation'], calendar: [CalendarDays, 'Calendar'],
    briefcase: [Briefcase, 'Business'], sprout: [Sprout, 'Farming'], hammer: [Hammer, 'Building'],
    lock: [Lock, 'Lock'], people: [Users, 'People'], announcement: [Megaphone, 'Announcements'],
    idea: [Lightbulb, 'Ideas'], coffee: [Coffee, 'Social'], camera: [Camera, 'Photos'],
};
const defaults = { introductions: 'chat', events: 'calendar', business: 'briefcase', farms: 'sprout', 'building-projects': 'hammer', staff: 'lock' };
export function channelIconKey(room) {
    return Object.hasOwn(icons, room.icon) ? room.icon : defaults[room.id] || (room.staffOnly ? 'lock' : 'hash');
}
export default function ChannelIcon({ room, size = 19 }) {
    const [Icon] = icons[channelIconKey(room)];
    return <Icon size={size} aria-hidden="true" />;
}
export function ChannelIconPicker({ room, onChange }) {
    const selected = channelIconKey(room);
    return <fieldset className="chat-icon-picker"><legend>Channel icon</legend>
        <div>{Object.entries(icons).map(([key, [Icon, label]]) =>
            <button type="button" key={key} aria-label={label} title={label} aria-pressed={key === selected}
                onClick={() => onChange(key)}><Icon size={20} aria-hidden="true"/></button>)}</div>
    </fieldset>;
}
