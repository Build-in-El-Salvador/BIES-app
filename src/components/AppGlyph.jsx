import React from 'react';
import { MessagesSquare } from 'lucide-react';
import './AppGlyph.css';

const themes = {
    community: 'marine', messages: 'sky', members: 'violet', events: 'orange',
    trusted: 'navy', farms: 'leaf', talent: 'berry', opportunities: 'gold', marketplace: 'orange',
    profile: 'violet', wallet: 'teal', feed: 'sky', notifications: 'gold', settings: 'slate',
    media: 'berry', courses: 'violet', cowork: 'gold', leaderboard: 'gold', admin: 'navy',
    dashboard: 'teal', news: 'teal', feedback: 'marine', bounties: 'berry',
};

export default function AppGlyph({ page }) {
    const Icon = page.id === 'community' ? MessagesSquare : page.icon;
    return <span aria-hidden="true" className={'app-glyph glyph-' + (themes[page.id] || 'navy')}>
        <Icon size={26} strokeWidth={1.8} />
    </span>;
}
