import { useId, useRef, useState } from 'react';
import {
    Accessibility, Baby, Bike, Bitcoin, BookOpen, Bot, Brain, BrainCircuit, Briefcase, Calculator,
    CalendarDays, Camera, CandlestickChart, Castle, Clapperboard, Code2, Coffee, Compass, Cpu, Dices, Dribbble,
    Droplets, Dumbbell, FlaskConical, Flower2, Footprints, Gamepad2, Globe, Goal, GraduationCap, Hammer, Hand,
    Hash, HeartHandshake, HeartPulse, Landmark, Languages, Leaf, Library, Lightbulb, Lock, MapPin,
    Megaphone, MessagesSquare, Mic, Minus, Moon, Mountain, Music, Network, Newspaper, Palette, PenLine,
    PiggyBank, Plus, Podcast, Presentation, Radio, Recycle, Rocket, Salad, Satellite, Scale, Search,
    ShieldCheck, Smartphone, Spade, Sprout, Stethoscope, Store, Sun, Tractor, Trees, TrendingUp, Trophy,
    Users, Video, Waves, Wheat, createLucideIcon,
} from 'lucide-react';
import catalog from '../../../server/src/shared/channelIcons.json';

const Venus = createLucideIcon('Venus', [
    ['circle', { cx: 12, cy: 8, r: 5, key: 'circle' }],
    ['path', { d: 'M12 13v9m-4-4h8', key: 'cross' }],
]);
const Mars = createLucideIcon('Mars', [
    ['circle', { cx: 9, cy: 15, r: 6, key: 'circle' }],
    ['path', { d: 'm13.25 10.75 7-7M14 3.75h6.25V10', key: 'arrow' }],
]);

const icons = {
    hash: Hash, chat: MessagesSquare, calendar: CalendarDays, briefcase: Briefcase, sprout: Sprout,
    hammer: Hammer, lock: Lock, people: Users, announcement: Megaphone, idea: Lightbulb, coffee: Coffee, camera: Camera,
    'womens-group': Venus, 'mens-group': Mars, family: Baby, volunteer: HeartHandshake, local: MapPin,
    languages: Languages, accessibility: Accessibility, global: Globe,
    trophy: Trophy, goal: Goal, basketball: Dribbble, cycling: Bike, running: Footprints, hiking: Mountain,
    swimming: Waves, poker: Spade, dice: Dices, chess: Castle, gaming: Gamepad2,
    ai: BrainCircuit, robot: Bot, cpu: Cpu, code: Code2, network: Network, phone: Smartphone, security: ShieldCheck, satellite: Satellite,
    leaf: Leaf, tractor: Tractor, harvest: Wheat, forest: Trees, garden: Flower2, water: Droplets, compost: Recycle, solar: Sun,
    wellness: HeartPulse, healthcare: Stethoscope, fitness: Dumbbell, 'mental-health': Brain, nutrition: Salad, rest: Moon,
    economics: Landmark, markets: CandlestickChart, growth: TrendingUp, bitcoin: Bitcoin, savings: PiggyBank,
    retail: Store, startup: Rocket, law: Scale,
    'book-club': BookOpen, library: Library, education: GraduationCap, workshop: Presentation, science: FlaskConical,
    math: Calculator, writing: PenLine,
    creators: Clapperboard, video: Video, podcast: Podcast, microphone: Mic, music: Music, art: Palette, press: Newspaper, broadcast: Radio,
    // Only as the built-in channels' defaults (the design study's glyphs), not in the picker.
    guide: Compass, rules: BookOpen, hello: Hand,
};
const defaults = { welcome: 'guide', rules: 'rules', announcements: 'announcement', introductions: 'hello', events: 'calendar', business: 'briefcase', farms: 'sprout', 'building-projects': 'hammer', staff: 'lock' };
const quickPicks = Object.keys(catalog['Quick picks']);
const details = Object.assign({}, ...Object.values(catalog));

export function channelIconKey(room) {
    if (Object.prototype.hasOwnProperty.call(icons, room.icon)) return room.icon;
    if (Object.prototype.hasOwnProperty.call(defaults, room.id)) return defaults[room.id];
    return room.staffOnly ? 'lock' : 'hash';
}

export default function ChannelIcon({ room, size = 19 }) {
    const Icon = icons[channelIconKey(room)];
    return <Icon size={size} aria-hidden="true" />;
}

function words(value) {
    return value.toLowerCase().replace(/['’]/g, '').match(/[a-z0-9]+/g) || [];
}
const groups = Object.entries(catalog).map(([name, entries]) => ({
    name,
    entries: Object.entries(entries).map(([id, [label, keywords]]) => ({
        id, keywords: words([label, keywords, name].join(' ')),
    })),
}));

function IconChoice({ id, selected, onChoose, showLabel = false }) {
    const Icon = icons[id];
    const [label] = details[id];
    return <button type="button" className="channel-icon-choice" aria-label={label} title={label}
        aria-pressed={selected === id} onClick={() => onChoose(id)}>
        <Icon size={20} aria-hidden="true" />{showLabel && <span>{label}</span>}
    </button>;
}

export function ChannelIconPicker({ room, onChange }) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const toggle = useRef(null);
    const panelId = useId();
    const selected = channelIconKey(room);
    // A built-in default that isn't in the catalog (the welcome channel's compass) isn't offered.
    const shortcuts = quickPicks.includes(selected) || !details[selected] ? quickPicks : [...quickPicks, selected];
    const searchWords = words(query);
    const terms = searchWords.filter(term => !['and', 'for', 'of'].includes(term)
        && (searchWords.length === 1 || !['group', 'groups', 'channel', 'channels'].includes(term)));
    const results = groups.filter(group => terms.length || group.name !== 'Quick picks').map(group => ({
        ...group, entries: group.entries.filter(({ keywords }) =>
            terms.every(term => keywords.some(word => word.startsWith(term)))),
    })).filter(group => group.entries.length);

    function close() {
        setOpen(false);
        setQuery('');
        toggle.current?.focus({ preventScroll: true });
    }
    function choose(id) {
        onChange(id);
        if (open) close();
    }
    return <fieldset className="chat-icon-picker"><legend>Channel icon</legend>
        <div className="channel-icon-shortcuts">
            {shortcuts.map(id => <IconChoice key={id} id={id} selected={selected} onChoose={choose} />)}
            <button type="button" className="channel-icon-toggle" ref={toggle} aria-controls={panelId}
                aria-expanded={open} aria-label={open ? 'Fewer icons' : 'More icons'} title={open ? 'Fewer icons' : 'More icons'}
                onClick={() => open ? close() : setOpen(true)}>
                {open ? <Minus size={20} aria-hidden="true" /> : <Plus size={20} aria-hidden="true" />}
            </button>
        </div>
        <div id={panelId} hidden={!open} className="channel-icon-library" onKeyDown={e => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        }}>
            {open && <>
                <label className="channel-icon-search"><Search size={17} aria-hidden="true" />
                    <input type="search" aria-label="Search icons" placeholder="Search icons" value={query}
                        onChange={e => setQuery(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
                </label>
                <div className="channel-icon-results" key={query}>
                    {results.map(({ name, entries }) => <section key={name} aria-label={name}>
                        <h3>{name}</h3>
                        <div className="channel-icon-grid">{entries.map(({ id }) =>
                            <IconChoice key={id} id={id} selected={selected} onChoose={choose} showLabel />)}</div>
                    </section>)}
                    {!results.length && <p role="status">No matching icons</p>}
                </div>
            </>}
        </div>
    </fieldset>;
}
