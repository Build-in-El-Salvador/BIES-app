import { describe, it, expect } from 'vitest';
import { fromClaude } from '../buildyInbox.service';
import { newDesk } from '../buildyDesk';
import type { DeskAnswer } from '../buildyClaude';

const answer = (fields: Partial<DeskAnswer>): DeskAnswer => ({ reply: 'Sure.', language: 'en', action: 'answer', topic: 'none', company: '', idea: '', team_reason: '', ...fields });
const link = { partnerLink: 'https://calendly.com/example/partners' };

describe('What the server makes of Claude’s answers', () => {
    it('opens a conversation with Buildy’s greeting and the menu, and answers later with the menu too', () => {
        const first = fromClaude(null, answer({ reply: 'We meet most months.' }), 'Ana Rivera', link);
        expect(first.replies).toEqual([{ kind: 'menu', lang: 'en', body: 'Hi Ana! 👋 I’m Buildy, BIES’s AI assistant. We meet most months.' }]);
        const later = fromClaude(newDesk(), answer({ reply: 'Yes, in San Salvador.' }), 'Ana Rivera', link);
        expect(later.replies[0]).toEqual({ kind: 'menu', lang: 'en', body: 'Yes, in San Salvador.' });
        expect(fromClaude(newDesk(), answer({ action: 'show_menu' }), 'Ana', link).replies[0]!.kind).toBe('menu');
        expect(fromClaude(null, answer({ reply: 'Claro.', language: 'es' }), 'Ana', link).replies[0]!.body).toMatch(/^¡Hola, Ana! 👋 Soy Buildy/);
    });

    it('keeps track of a partnership lead until the call is booked', () => {
        const asking = fromClaude(newDesk(), answer({ topic: 'media', idea: 'A newsletter feature' }), 'Ana', link);
        expect(asking).toMatchObject({ handOff: '', state: { topic: 'media', step: 'company', idea: 'A newsletter feature' } });
        const booked = fromClaude(asking.state, answer({ reply: 'Thanks! Next is a short call.', action: 'book_call', topic: 'media', company: 'Acme' }), 'Ana', link);
        expect(booked).toMatchObject({ handOff: 'partner', reason: 'partner', state: { step: 'done', company: 'Acme', idea: 'A newsletter feature', linkSent: true } });
        expect(booked.replies[0]).toMatchObject({ kind: 'text', body: 'Thanks! Next is a short call.\nhttps://calendly.com/example/partners' });
        // No link set: Claude's words alone, and the team follows up.
        const noLink = fromClaude(asking.state, answer({ reply: 'The team will be in touch here.', action: 'book_call', topic: 'media' }), 'Ana', { partnerLink: '' });
        expect(noLink).toMatchObject({ handOff: 'partner', state: { linkSent: false }, replies: [{ body: 'The team will be in touch here.' }] });
    });

    it('hands to the team with Claude’s reason, also for a call with no partnership behind it', () => {
        expect(fromClaude(newDesk(), answer({ action: 'hand_to_team', team_reason: 'Wants a refund.' }), 'Ana', link))
            .toMatchObject({ handOff: 'team', reason: 'claude', state: { step: 'done', teamReason: 'Wants a refund.' } });
        expect(fromClaude(newDesk(), answer({ action: 'book_call' }), 'Ana', link)).toMatchObject({ handOff: 'team', reason: 'claude' });
    });

    it('starts the sign-up, or the questions for the team, with Buildy’s own messages', () => {
        const join = fromClaude(newDesk(), answer({ reply: 'Great!', action: 'join', language: 'es' }), 'Ana', { ...link, callWith: 'Michael Ruiz', spanishInterview: true, number: '50370000000' });
        expect(join).toMatchObject({ handOff: '', state: { step: 'joinOffer', lang: 'es' }, replies: [{ kind: 'buttons', lang: 'es' }] });
        expect(join.replies[0]!.body).toMatch(/^Explorer es nuestra membresía gratuita/);
        const first = fromClaude(null, answer({ reply: 'Sure.', action: 'talk_to_team' }), 'Ana', link);
        expect(first).toMatchObject({ handOff: '', state: { step: 'teamTopic' }, replies: [{ kind: 'list' }] });
        expect(first.replies[0]!.body).toMatch(/^Hi Ana! 👋 I’m Buildy/);
    });

    it('sends only BIES’s own links and the booking link', () => {
        const r = fromClaude(newDesk(), answer({ reply: 'Try https://evil.example/a, https://app.buildinelsalvador.com/ or https://calendly.com/example/partners.' }), 'Ana', link);
        expect(r.replies[0]!.body).toBe('Try https://app.buildinelsalvador.com/ or https://calendly.com/example/partners.');
    });
});
