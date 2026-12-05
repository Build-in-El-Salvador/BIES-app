// Buildy at the front desk: what it says to people who message the BIES
// WhatsApp number about anything but an Explorer application. Like the
// interview engine it's pure: a state and a message in, replies out.
//
// A new conversation gets a greeting and WhatsApp's tappable menu. Each topic
// is a short answer taken from the website, or, for sponsorship and media,
// two quick questions and then the link to book a call with the team.
// "Talk to the team", two messages in a row Buildy can't place, and a photo
// or file mid-conversation go to the team, and Buildy steps back. It answers
// in Spanish when that's what they write in, and the menu can switch.

import { normal } from './explorerInterview';

export type Lang = 'en' | 'es';
export type Topic = 'sponsor' | 'media';
export type Step = 'menu' | 'company' | 'idea' | 'done';
export type Choice = 'about' | 'join' | 'events' | 'sponsor' | 'media' | 'team' | 'lang' | 'menu';

/**
 * `linkSent`: a partnership lead got the link to book a call. `misses`: messages in a row Buildy couldn't place.
 * `teamReason`: why Claude passed the chat to the team (buildyClaude.ts).
 */
export interface DeskState { lang: Lang; step: Step; topic: '' | Topic; company: string; idea: string; linkSent: boolean; misses: number; teamReason?: string }

/** A WhatsApp message: plain text, the topic menu (a list), or an answer with Menu and Talk to the team buttons. */
export interface Reply { kind: 'text' | 'menu' | 'buttons'; body: string; lang: Lang }

export interface DeskInput {
    /** Their message, or a voice note's transcript; '' for a photo, sticker or file. */
    text: string;
    /** The id of the menu row or button they tapped ("desk.events"). */
    choice?: string;
    /** Their WhatsApp profile name. */
    name: string;
}
export interface DeskOptions { partnerLink: string; partnerWith: string }
export interface DeskResult {
    state: DeskState;
    replies: Reply[];
    /** Buildy steps back: 'team' when they asked or it couldn't help; 'partner' for a sponsorship or media lead. */
    handOff: '' | 'team' | 'partner';
    /** Why, for the team's notification. 'claude': Claude judged the team should answer. */
    reason: '' | 'asked' | 'unclear' | 'file' | 'partner' | 'claude';
}

export const CHOICES: Choice[] = ['about', 'join', 'events', 'sponsor', 'media', 'team', 'lang', 'menu'];
/** Menu rows and buttons carry these ids, so a tap is never mistaken for anything else. */
export const choiceId = (choice: Choice) => 'desk.' + choice;

const site = 'https://buildinelsalvador.com';

const COPY = {
    en: {
        hi: (first: string) => (first ? 'Hi ' + first + '! 👋' : 'Hi! 👋') + ' I’m Buildy, BIES’s AI assistant.',
        greet: 'How can we help? Tap Menu to pick a topic, or type your question.',
        again: 'What else can I help with? Tap Menu to pick a topic.',
        back: 'Buildy here again! Anything else I can help with? Tap Menu to pick a topic.',
        missed: 'Sorry, I didn’t quite catch that. Tap Menu to pick a topic, or Talk to the team and someone will reply here.',
        passOn: 'Thanks! I’ve passed your message to the team, and someone will reply here soon.',
        file: 'Thanks! I’ve passed this to the team, and someone will reply here soon.',
        team: 'Sure! I’ve let the team know, and someone will reply here as soon as they can.',
        thanks: 'You’re welcome! Message us here any time.',
        about: 'BIES (Build in El Salvador) is a network for entrepreneurs and builders in El Salvador. We connect members with the right people, resources and capital so they can take action from day one, through events, workshops, a member chat and the BIES app.\n\nMore about us: ' + site + '/about',
        join: 'Explorer is our free membership. Apply at ' + site + '/memberships and I’ll ask you a few quick questions here on WhatsApp. If it’s a fit, you’ll book a short call with Michael Ruiz, our founder.\n\nPaid plans go straight to a 15-minute call with Michael. Plans and prices are on the same page.',
        events: 'We host networking nights, roundtables, workshops and other meetups. See what’s coming up and get tickets here: ' + site + '/events',
        partner: (both: boolean) => 'Great, thanks for thinking of BIES! ' + (both ? 'Two quick questions so the team is ready for you. ' : 'One quick question so the team is ready for you: ') + 'What’s the name of your company or brand?',
        idea: { sponsor: 'And what do you have in mind? For example, which event, and roughly when.', media: 'And what do you have in mind? For example, what kind of coverage or promotion, and roughly when.' },
        call: (first: string, who: string, link: string) => 'Thanks' + (first ? ', ' + first : '') + '! The best next step is a short call with ' + who + '. Pick a time that suits you:\n' + link + '\n\nIf you’d rather keep chatting here, someone from the team will reply.',
        passPartner: (first: string) => 'Thanks' + (first ? ', ' + first : '') + '! I’ve passed this to the team, and someone will reply here soon.',
        teamDefault: 'the BIES team',
        button: 'Menu', section: 'Topics', teamButton: 'Talk to the team',
        rows: {
            about: ['What is BIES?', 'Who we are and who it’s for'],
            join: ['Join BIES', 'Memberships, including free Explorer'],
            events: ['Events', 'What’s coming up, and tickets'],
            sponsor: ['Sponsor an event', 'Partner with BIES on an event'],
            media: ['Media & advertising', 'Coverage and promotion with BIES'],
            team: ['Talk to the team', 'Someone from BIES replies here'],
            lang: ['Español', 'Ver el menú en español'],
        },
    },
    es: {
        hi: (first: string) => (first ? '¡Hola, ' + first + '! 👋' : '¡Hola! 👋') + ' Soy Buildy, el asistente de IA de BIES.',
        greet: '¿En qué le podemos ayudar? Toque Menú para elegir un tema, o escriba su pregunta.',
        again: '¿En qué más le puedo ayudar? Toque Menú para elegir un tema.',
        back: '¡Aquí Buildy de nuevo! ¿Le puedo ayudar en algo más? Toque Menú para elegir un tema.',
        missed: 'Disculpe, no le entendí bien. Toque Menú para elegir un tema, o Hablar con el equipo y alguien le responderá por aquí.',
        passOn: '¡Gracias! Le pasé su mensaje al equipo y alguien le responderá por aquí pronto.',
        file: '¡Gracias! Se lo pasé al equipo y alguien le responderá por aquí pronto.',
        team: '¡Claro! Ya le avisé al equipo y alguien le responderá por aquí lo antes posible.',
        thanks: '¡Con gusto! Escríbanos por aquí cuando quiera.',
        about: 'BIES (Build in El Salvador) es una red de emprendedores y creadores en El Salvador. Conectamos a nuestros miembros con las personas, los recursos y el capital adecuados para que puedan actuar desde el primer día, a través de eventos, talleres, un chat de miembros y la app de BIES.\n\nMás sobre nosotros: ' + site + '/about',
        join: 'Explorer es nuestra membresía gratuita. Solicítela en ' + site + '/memberships y le haré unas preguntas rápidas aquí por WhatsApp (en inglés; si prefiere español, una persona del equipo sigue con usted). Si encaja, agendará una llamada corta con Michael Ruiz, nuestro fundador.\n\nLos planes pagados van directo a una llamada de 15 minutos con Michael. Los planes y precios están en la misma página.',
        events: 'Organizamos noches de networking, mesas redondas, talleres y otros encuentros. Vea los próximos eventos y consiga sus boletos aquí: ' + site + '/events',
        partner: (both: boolean) => '¡Excelente, gracias por pensar en BIES! ' + (both ? 'Dos preguntas rápidas para que el equipo esté listo. ' : 'Una pregunta rápida para que el equipo esté listo: ') + '¿Cómo se llama su empresa o marca?',
        idea: { sponsor: '¿Y qué tiene en mente? Por ejemplo, qué evento y más o menos para cuándo.', media: '¿Y qué tiene en mente? Por ejemplo, qué tipo de cobertura o promoción y más o menos para cuándo.' },
        call: (first: string, who: string, link: string) => '¡Gracias' + (first ? ', ' + first : '') + '! El siguiente paso es una llamada corta con ' + who + '. Elija el horario que le quede mejor:\n' + link + '\n\nSi prefiere seguir por aquí, alguien del equipo le responderá.',
        passPartner: (first: string) => '¡Gracias' + (first ? ', ' + first : '') + '! Se lo pasé al equipo y alguien le responderá por aquí pronto.',
        teamDefault: 'el equipo de BIES',
        button: 'Menú', section: 'Temas', teamButton: 'Hablar con el equipo',
        rows: {
            about: ['¿Qué es BIES?', 'Quiénes somos y para quién es'],
            join: ['Unirse a BIES', 'Membresías, incluida Explorer gratis'],
            events: ['Eventos', 'Próximos eventos y boletos'],
            sponsor: ['Patrocinar un evento', 'Alíese con BIES en un evento'],
            media: ['Medios y publicidad', 'Cobertura y promoción con BIES'],
            team: ['Hablar con el equipo', 'Alguien de BIES le responde aquí'],
            lang: ['English', 'See the menu in English'],
        },
    },
} as const;

type MenuChoice = keyof typeof COPY.en.rows;
const MENU_ORDER: MenuChoice[] = ['about', 'join', 'events', 'sponsor', 'media', 'team', 'lang'];

/** The menu's rows, for WhatsApp's list message (titles ≤ 24 characters, descriptions ≤ 72). */
export function menuRows(lang: Lang) {
    return MENU_ORDER.map(key => ({ id: choiceId(key), title: COPY[lang].rows[key][0], description: COPY[lang].rows[key][1] }));
}
export const menuLabels = (lang: Lang) => ({ button: COPY[lang].button, section: COPY[lang].section });
/** The buttons under an answer (titles ≤ 20 characters). */
export function answerButtons(lang: Lang) {
    return [{ id: choiceId('menu'), title: COPY[lang].button }, { id: choiceId('team'), title: COPY[lang].teamButton }];
}

/** How a menu or buttons message reads in the team's copy of the chat. */
export function storedBody(reply: Reply): string {
    if (reply.kind === 'menu') return reply.body + '\n\n☰ ' + COPY[reply.lang].button + ': ' + menuRows(reply.lang).map(r => r.title).join(' · ');
    if (reply.kind === 'buttons') return reply.body + '\n\n' + answerButtons(reply.lang).map(b => '[' + b.title + ']').join(' ');
    return reply.body;
}

/** What Buildy says when the team hands a chat back. */
export function backReply(lang: Lang): Reply { return { kind: 'menu', body: COPY[lang].back, lang }; }

export function newDesk(lang: Lang = 'en'): DeskState { return { lang, step: 'menu', topic: '', company: '', idea: '', linkSent: false, misses: 0 }; }

export function readDesk(json: string): DeskState | null {
    try {
        const s = JSON.parse(json) as Partial<DeskState>;
        if (!s || typeof s !== 'object') return null;
        return { ...newDesk(s.lang === 'es' ? 'es' : 'en'), ...s } as DeskState;
    } catch { return null; }
}

// ─── Reading their message ───────────────────────────────────────────────────

const ES_WORDS = /\b(?:hola|buen[oa]s?|dias|tardes|noches|quiero|quisiera|queremos|necesito|informacion|gracias|por favor|porfa|gustaria|como|que|cual|cuando|donde|tengo|tenemos|somos|soy|estoy|empresa|marca|eventos?|patrocin\w*|publicidad|membresia|unirme|usted|ustedes|saludos|precio|costo|hablar|equipo|para|con|una|los|las|del|mas|puedo|pueden|sobre|esta)\b/g;
const EN_WORDS = /\b(?:hi|hello|hey|good|morning|want|would|like|need|info|information|thanks|thank|please|how|what|when|where|which|have|we|our|i'm|i|am|company|brand|events?|sponsor\w*|membership|join|you|the|and|for|with|about|is|are|can|more)\b/g;

/** Spanish or English, when the message says clearly enough; null when it doesn't. */
export function languageOf(t: string): Lang | null {
    const es = (t.match(ES_WORDS) || []).length, en = (t.match(EN_WORDS) || []).length;
    return es > en ? 'es' : en > es ? 'en' : null;
}

const MENU_WORD = /^(?:menu|main menu|the menu|options|opciones|inicio|start|volver|back|ver (?:el )?menu|menu principal)[\s.!?]*$/;
const THANKS = /^(?:(?:ok(?:ay)?|perfect|perfecto|great|genial|excelente|listo|vale|cool|got it|entendido|thanks?|thank you|thx|ty|gracias|muchas gracias|bye|adios|chao|super|awesome|nice)[\s.,!]*)+(?:(?:so much|a lot|you|buildy|mucho|muchisimas|igualmente)[\s.,!]*)*$|^[\p{Extended_Pictographic}\uFE0F\u200D\s]+$/u;
const GREETING = /^(?:(?:hi|hello|hey|hola|ola|buenas|buenos dias|buen dia|buenas tardes|buenas noches|good (?:morning|afternoon|evening)|saludos|que tal|info|informacion|mas informacion|more info|information|hi there|hello there|me (?:puede|pueden) (?:dar|brindar) (?:mas )?informacion|i (?:want|would like|'d like) (?:some |more )?info(?:rmation)?|(?:quiero|quisiera) (?:mas )?informacion)[\s.,!?]*)+(?:(?:bies|buildy|team|equipo|there|please|por favor|porfa)[\s.,!?]*)*$/;
const MEDIA = /\b(?:advertis\w*|publicidad|publicitar|anunci(?:ar|arnos|arme|o|os)|media (?:coverage|kit|package|partner\w*|deal)|press coverage|cobertura (?:de (?:medios|prensa)|mediatica|del evento|de nuestr\w+|de mi\w*)|cover (?:our|my|the) (?:event|launch|story|brand)|promot(?:e|ing) (?:my|our|the|a) \w+|promocion(?:ar)? (?:de )?(?:mi|nuestr)\w*|paid (?:post|promotion|feature|partnership)|sponsored (?:post|content)|feature (?:my|our) \w+|influencer\w*|media buy|newsletter (?:ad|placement|sponsor\w*))\b/;
const SPONSOR = /\b(?:sponsor\w*|patrocin\w*|partnership|partner(?:ing)? with|be (?:a|your) partner|alianza\w*|aliarnos|brand activation|activacion de marca|exhibitor|expositor\w*)\b/;
const TEAM = /\b(?:(?:talk|speak|chat) (?:to|with) (?:a |an |the |some ?one|somebody|michael|luis|emilio|mattias|mike|staff|team|human|person|real|agent)|real person|a human|human being|(?:a|una) persona|persona real|humano|someone from (?:the )?(?:team|bies)|representative|call me|llam(?:en|eme|enme)\b|me (?:pueden|puede) llamar|hablar con|asesor\w*|agente|alguien del equipo|operador\w*)/;
const JOIN = /\b(?:join(?:ing)?(?! (?:\w+ ){0,2}(?:events?|meetups?|workshops?))|member\w*|apply\w*|application|sign ?up|explorer|community group|whatsapp group|unirme|unirse|unirnos|miembro\w*|membresia\w*|aplicar|solicitud|inscrib\w*|inscripcion|formar parte|ser parte)\b/;
const EVENTS = /\b(?:events?|meet ?ups?|tickets?|workshops?|roundtables?|networking|eventos?|boletos?|entradas?|talleres?|charlas?|conferencias?)\b/;
const ABOUT = /\b(?:what (?:is|does|do) (?:bies|you(?: guys)?|this|build in el salvador)\b|who are you|what(?:'s| is) (?:bies|this)|que es (?:bies|esto|build in el salvador)|que hacen|quienes son|a que se dedican|de que se trata|about bies|tell me (?:more )?about (?:bies|you))/;

type Read = Choice | 'thanks' | 'greeting' | null;
function readText(t: string, first: boolean): Read {
    if (!t) return null;
    if (MENU_WORD.test(t)) return 'menu';
    if (!first && THANKS.test(t)) return 'thanks';
    if (GREETING.test(t) || (first && THANKS.test(t))) return 'greeting';
    if (MEDIA.test(t)) return 'media';
    if (SPONSOR.test(t)) return 'sponsor';
    if (TEAM.test(t)) return 'team';
    if (JOIN.test(t)) return 'join';
    if (EVENTS.test(t)) return 'events';
    if (ABOUT.test(t)) return 'about';
    return null;
}

/**
 * Messages the menu answers by itself whoever writes them: the word "menu",
 * a bare greeting, thanks. Anything else typed may go to Claude
 * (buildyClaude.ts) when that's switched on.
 */
export function isRoutine(text: string, first: boolean): boolean {
    const read = readText(normal(text || ''), first);
    return read === 'menu' || read === 'greeting' || read === 'thanks';
}

/** The line that opens Buildy's first reply in a conversation. */
export const hiLine = (lang: Lang, name: string) => COPY[lang].hi(firstName(name));

/** Their first name, if their WhatsApp name starts with one. */
export function firstName(name: string): string {
    const word = (name || '').trim().split(/\s+/)[0] || '';
    return /^\p{L}[\p{L}'’-]{0,19}$/u.test(word) ? word : '';
}

const clip = (text: string, max: number) => text.trim().replace(/\s+/g, ' ').slice(0, max);

// ─── A turn ──────────────────────────────────────────────────────────────────

export function deskTurn(prev: DeskState | null, input: DeskInput, options: DeskOptions): DeskResult {
    const first = !prev;
    const s: DeskState = prev ? { ...prev } : newDesk();
    const text = (input.text || '').trim();
    const t = normal(text);
    const tapped = CHOICES.find(c => input.choice === choiceId(c)) ?? null;
    const lang = tapped ? null : languageOf(t);
    // The first message sets the language; later, only a clearly different one switches it.
    if (lang && (first || (lang !== s.lang && t.split(/\s+/).length >= 3))) s.lang = lang;
    const name = firstName(input.name);
    const replies: Reply[] = [];
    let handOff: DeskResult['handOff'] = '', reason: DeskResult['reason'] = '';

    // The first reply in a conversation says who's answering.
    const add = (kind: Reply['kind'], body: string) => {
        const c = COPY[s.lang];
        replies.push({ kind, lang: s.lang, body: first && !replies.length ? c.hi(name) + (kind === 'menu' ? ' ' : '\n\n') + body : body });
    };
    const menu = (body?: string) => add('menu', body ?? (first ? COPY[s.lang].greet : COPY[s.lang].again));
    const toTeam = (why: DeskResult['reason'], body: string) => { s.step = 'done'; handOff = 'team'; reason = why; add('text', body); };
    const finishPartner = () => {
        s.step = 'done'; handOff = 'partner'; reason = 'partner'; s.linkSent = Boolean(options.partnerLink);
        const c = COPY[s.lang];
        add('text', options.partnerLink ? c.call(name, options.partnerWith.trim() || c.teamDefault, options.partnerLink) : c.passPartner(name));
    };
    const done = (): DeskResult => ({ state: s, replies, handOff, reason });

    // Mid-way through the partnership questions, a message is the answer.
    if (!tapped && (s.step === 'company' || s.step === 'idea')) {
        if (MENU_WORD.test(t)) { s.step = 'menu'; menu(); return done(); }
        if (TEAM.test(t) && t.split(/\s+/).length <= 8) { toTeam('asked', COPY[s.lang].team); return done(); }
        if (!text) { s.idea = s.idea || '(sent a file)'; finishPartner(); return done(); }
        if (s.step === 'company') {
            s.company = clip(text, 120);
            if (s.idea) finishPartner();
            else { s.step = 'idea'; add('text', COPY[s.lang].idea[s.topic || 'sponsor']); }
        } else {
            s.idea = clip(text, 500);
            finishPartner();
        }
        return done();
    }

    const read: Read = tapped ?? readText(t, first);
    const c = () => COPY[s.lang];
    switch (read) {
        case 'menu': case 'greeting': s.step = 'menu'; menu(); break;
        case 'lang': s.lang = s.lang === 'es' ? 'en' : 'es'; s.step = 'menu'; menu(c().again); break;
        case 'about': case 'join': case 'events': s.step = 'menu'; s.misses = 0; add('buttons', c()[read]); break;
        case 'thanks': add('text', c().thanks); break;
        case 'team': toTeam('asked', c().team); break;
        case 'sponsor': case 'media': {
            s.topic = read; s.step = 'company'; s.company = ''; s.linkSent = false; s.misses = 0;
            // A message that already says what they have in mind leaves one question.
            s.idea = !tapped && t.split(/\s+/).length >= 8 ? clip(text, 500) : '';
            add('text', c().partner(!s.idea));
            break;
        }
        default:
            if (first) { s.misses = text ? 1 : 0; menu(); break; }
            if (!text) { toTeam('file', c().file); break; }
            s.misses += 1;
            if (s.misses >= 2) toTeam('unclear', c().passOn);
            else menu(c().missed);
    }
    return done();
}
