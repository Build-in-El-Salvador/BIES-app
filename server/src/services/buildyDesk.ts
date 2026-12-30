// Buildy at the front desk: what it says to people who message the BIES
// WhatsApp number about anything but an Explorer application. Like the
// interview engine it's pure: a state and a message in, replies out.
//
// A new conversation gets a greeting and WhatsApp's tappable menu. Every
// answer carries the menu too, so going back to it is one tap. The menu:
// - Join BIES: sign up right here. Buildy asks their name, then their email
//   (their number is the one they're writing from), then asks them to agree
//   to the terms with an I agree button. Once they agree, the server starts
//   the Explorer interview in the same chat.
// - Ask a question: they type it or send a voice note (Claude answers when
//   it's on).
// - Español / English.
// Typed messages reach more than the menu shows: what BIES is and its
// events get a short answer from the website; sponsors and media get two
// quick questions, then the link to book a call; asking for a person gets
// a topic to pick and a line to write, and the chat goes to the team. Taps
// on rows earlier menus had (What is BIES?, Events, Sponsor an event, Media
// & advertising, Talk to the team) still work.
// A photo or file mid-conversation, or two messages in a row Buildy can't
// place, also go to the team. It answers in Spanish when that's what they
// write in, and the menu can switch.

import { normal } from './explorerInterview';

export type Lang = 'en' | 'es';
export type Topic = 'sponsor' | 'media';
export type TeamTopic = 'membership' | 'events' | 'sponsor' | 'media' | 'other';
export type Step = 'menu' | 'company' | 'idea' | 'done' | 'ask' | 'teamTopic' | 'teamDetails'
    | 'joinOffer' | 'joinName' | 'joinEmail' | 'joinPhone' | 'joinNumber' | 'joinAgree' | 'applied';
export type Choice = 'about' | 'join' | 'events' | 'ask' | 'sponsor' | 'media' | 'team' | 'lang' | 'menu';

/**
 * `linkSent`: a partnership lead got the link to book a call. `misses`: messages in a row Buildy couldn't place.
 * `teamReason`: why Claude passed the chat to the team (buildyClaude.ts).
 * `teamTopic` and `teamDetails`: what they want to talk to the team about, and what they wrote.
 * `signup`: what they've given so far while signing up for Explorer; `applicationId` once they have.
 */
export interface DeskState {
    lang: Lang; step: Step; topic: '' | Topic; company: string; idea: string; linkSent: boolean; misses: number; teamReason?: string;
    teamTopic?: '' | TeamTopic; teamDetails?: string;
    signup?: { name: string; email: string; phone: string };
    applicationId?: string;
    /** The team handed the chat back and Buildy sent nothing: its next reply says it's back. */
    back?: boolean;
}

export interface Option { id: string; title: string; description?: string }
/**
 * A WhatsApp message: plain text; the topic menu (a list behind a Menu
 * button); another list (`options`, behind `button`); or up to three reply
 * buttons (`options`).
 */
export interface Reply { kind: 'text' | 'menu' | 'list' | 'buttons'; body: string; lang: Lang; options?: Option[]; button?: string; section?: string }

export interface DeskInput {
    /** Their message, or a voice note's transcript; '' for a photo, sticker or file. */
    text: string;
    /** The id of the menu row or button they tapped ("desk.events"). */
    choice?: string;
    /** Their WhatsApp profile name. */
    name: string;
    /** The number they're writing from, digits only; '' when WhatsApp didn't give it. */
    number?: string;
    /** The language to answer in, when something else (Claude) has read it. */
    lang?: Lang;
    /** A voice note: `text` is its transcript, '' when there's none. */
    voice?: boolean;
}
export interface DeskOptions {
    partnerLink: string; partnerWith: string;
    /** Who an Explorer has their call with. */
    callWith?: string;
    /** The interview can run in Spanish (Claude runs interviews). */
    spanishInterview?: boolean;
}
export interface DeskResult {
    state: DeskState;
    replies: Reply[];
    /** Buildy steps back: 'team' when they asked or it couldn't help; 'partner' for a sponsorship or media lead. */
    handOff: '' | 'team' | 'partner';
    /** Why, for the team's notification. 'claude': Claude judged the team should answer. */
    reason: '' | 'asked' | 'unclear' | 'file' | 'partner' | 'claude';
    /**
     * They finished signing up for Explorer: the server makes the application and starts the interview.
     * `agreed`: how they agreed to the terms, by tapping I agree or typing it.
     */
    signUp?: SignUpDetails;
}

export interface SignUpDetails { name: string; email: string; phone: string; agreed: 'button' | 'typed' }

export const CHOICES: Choice[] = ['about', 'join', 'events', 'ask', 'sponsor', 'media', 'team', 'lang', 'menu'];
export const TEAM_TOPICS: TeamTopic[] = ['membership', 'events', 'sponsor', 'media', 'other'];
/** Menu rows and buttons carry these ids, so a tap is never mistaken for anything else. */
export const choiceId = (choice: Choice) => 'desk.' + choice;
const teamTopicId = (topic: TeamTopic) => 'desk.team.' + topic;
// Buttons from the sign-up as it was until December 2026 (Sign me up, then
// "is this your number?"): still tappable in older chats.
const SIGN_UP = 'desk.signup.yes', NOT_NOW = 'desk.signup.no', SAME_NUMBER = 'desk.number.yes', OTHER_NUMBER = 'desk.number.other';
// The last step of signing up: I agree, or Not now.
const AGREE = 'desk.agree.yes', DISAGREE = 'desk.agree.no';
/** A tap on I agree or Not now: once they've applied, it's not an answer to the interview. */
export const isAgreeTap = (id: string | undefined) => id === AGREE || id === DISAGREE;

type Tap = { kind: 'choice'; choice: Choice } | { kind: 'teamTopic'; topic: TeamTopic } | { kind: 'signup'; yes: boolean } | { kind: 'number'; same: boolean }
    | { kind: 'agree'; yes: boolean };
function readTap(id: string | undefined): Tap | null {
    if (!id) return null;
    const choice = CHOICES.find(c => id === choiceId(c));
    if (choice) return { kind: 'choice', choice };
    const topic = TEAM_TOPICS.find(t => id === teamTopicId(t));
    if (topic) return { kind: 'teamTopic', topic };
    if (id === SIGN_UP || id === NOT_NOW) return { kind: 'signup', yes: id === SIGN_UP };
    if (id === SAME_NUMBER || id === OTHER_NUMBER) return { kind: 'number', same: id === SAME_NUMBER };
    if (isAgreeTap(id)) return { kind: 'agree', yes: id === AGREE };
    return null;
}
/** A tap on one of Buildy's menus or buttons. */
export const isTap = (id: string | undefined) => readTap(id) !== null;

const site = 'https://buildinelsalvador.com';

const COPY = {
    en: {
        hi: (first: string) => (first ? 'Hi ' + first + '! 👋' : 'Hi! 👋') + ' I’m Buildy, BIES’s AI assistant.',
        greet: 'How can we help? Tap Menu, or type your question. You can also send me a voice message.',
        again: 'What else can I help with? Tap Menu to pick a topic.',
        missed: 'Sorry, I didn’t quite catch that. Tap Menu to pick a topic, or type your question another way.',
        passOn: 'Thanks! I’ve passed your message to the team, and someone will reply here soon.',
        file: 'Thanks! I’ve passed this to the team, and someone will reply here soon.',
        team: 'Sure! I’ve let the team know, and someone will reply here as soon as they can.',
        thanks: 'You’re welcome! Message us here any time.',
        about: 'BIES (Build in El Salvador) is a network for entrepreneurs and builders in El Salvador. We connect members with the right people, resources and capital so they can take action from day one, through events, workshops, a member chat and the BIES app.\n\nMore about us: ' + site + '/about',
        events: 'We host networking nights, roundtables, workshops and other meetups. See what’s coming up and get tickets here: ' + site + '/events',
        ask: 'Sure! Type your question, or send me a voice message, and I’ll answer it here.',
        badVoice: 'Sorry, I couldn’t make out that voice message. Could you type it, or record it again?',
        joinName: 'Let’s get you signed up! What’s your full name?',
        // The last step: the terms, the privacy notice and the I agree button (WhatsApp caps the text at 1,024 characters).
        agreeAsk: (_englishOnly: boolean) => 'Last step before I send your application.\n\nPlease read the BIES Membership Terms:\n' + site + '/membership-terms\n\nAnd our Privacy notice:\n' + site + '/privacy\n\n'
            + 'By tapping I agree, you accept the Membership Terms and agree to WhatsApp messages from BIES about your application. You also agree that your answers are handled by our service providers, some of them outside El Salvador.',
        agreeAgain: 'To send your application, tap I agree. If you’d rather not, tap Not now.',
        notSent: 'No problem, I haven’t sent your application. If you change your mind, tap Menu and choose Join BIES.',
        badName: 'Could you send me your full name?',
        joinEmail: (first: string) => 'Thanks' + (first ? ', ' + first : '') + '! And what’s your email address?',
        badEmail: 'That doesn’t look like an email address. Could you send it again? For example: ana@gmail.com',
        onlyEmail: 'Could you send just your email address? For example: ana@gmail.com',
        exampleEmail: 'That looks like an example address. Could you send the email you use?',
        numberCheck: (shown: string) => 'And is ' + shown + ' the best number to reach you?',
        askNumber: 'What number should we use? Please include the country code, for example +503 7000 0000.',
        lastNumber: 'And what’s the best number to reach you? Please include the country code, for example +503 7000 0000.',
        badNumber: 'That doesn’t look like a phone number. Please send it with the country code, for example +503 7000 0000.',
        notNow: 'No problem! Anything else I can help with? Tap Menu to pick a topic.',
        teamAsk: 'Sure! What would you like to talk to the team about? Tap Choose a topic.',
        teamDetails: 'Got it. Please write your question, or a few details about what you need, and I’ll pass it to the team.',
        teamDone: (first: string) => 'Thanks' + (first ? ', ' + first : '') + '! I’ve passed this to the team, and someone will reply here soon.',
        partner: (both: boolean) => 'Great, thanks for thinking of BIES! ' + (both ? 'Two quick questions so the team is ready for you. ' : 'One quick question so the team is ready for you: ') + 'What’s the name of your company or brand?',
        idea: { sponsor: 'And what do you have in mind? For example, which event, and roughly when.', media: 'And what do you have in mind? For example, what kind of coverage or promotion, and roughly when.' },
        call: (first: string, who: string, link: string) => 'Thanks' + (first ? ', ' + first : '') + '! The best next step is a short call with ' + who + '. Pick a time that suits you:\n' + link + '\n\nIf you’d rather keep chatting here, someone from the team will reply.',
        passPartner: (first: string) => 'Thanks' + (first ? ', ' + first : '') + '! I’ve passed this to the team, and someone will reply here soon.',
        teamDefault: 'the BIES team',
        button: 'Menu', section: 'Topics',
        yes: 'Yes', otherNumber: 'Another number',
        agree: 'I agree', notNowButton: 'Not now',
        teamButton: 'Choose a topic', teamSection: 'Talk to the team',
        rows: {
            join: ['Join BIES', 'Sign up right here in the chat'],
            ask: ['Ask a question', 'Type it, or send a voice message'],
            lang: ['Español', 'Ver el menú en español'],
        },
        teamRows: {
            membership: ['Membership', 'Joining, plans and your membership'],
            events: ['Events', 'Tickets, bookings and event questions'],
            sponsor: ['Sponsorship', 'Sponsoring or partnering on an event'],
            media: ['Media & advertising', 'Coverage, promotion and press'],
            other: ['Something else', 'Anything not listed here'],
        },
    },
    es: {
        hi: (first: string) => (first ? '¡Hola, ' + first + '! 👋' : '¡Hola! 👋') + ' Soy Buildy, el asistente de IA de BIES.',
        greet: '¿En qué le podemos ayudar? Toque Menú, o escriba su pregunta. También puede enviarme un mensaje de voz.',
        again: '¿En qué más le puedo ayudar? Toque Menú para elegir un tema.',
        missed: 'Disculpe, no le entendí bien. Toque Menú para elegir un tema, o escriba su pregunta de otra forma.',
        passOn: '¡Gracias! Le pasé su mensaje al equipo y alguien le responderá por aquí pronto.',
        file: '¡Gracias! Se lo pasé al equipo y alguien le responderá por aquí pronto.',
        team: '¡Claro! Ya le avisé al equipo y alguien le responderá por aquí lo antes posible.',
        thanks: '¡Con gusto! Escríbanos por aquí cuando quiera.',
        about: 'BIES (Build in El Salvador) es una red de emprendedores y creadores en El Salvador. Conectamos a nuestros miembros con las personas, los recursos y el capital adecuados para que puedan actuar desde el primer día, a través de eventos, talleres, un chat de miembros y la app de BIES.\n\nMás sobre nosotros: ' + site + '/about',
        events: 'Organizamos noches de networking, mesas redondas, talleres y otros encuentros. Vea los próximos eventos y consiga sus boletos aquí: ' + site + '/events',
        ask: '¡Claro! Escriba su pregunta, o envíeme un mensaje de voz, y le respondo por aquí.',
        badVoice: 'Disculpe, no pude entender ese mensaje de voz. ¿Me lo puede escribir, o grabarlo de nuevo?',
        joinName: '¡Vamos a inscribirle! ¿Cuál es su nombre completo?',
        agreeAsk: (englishOnly: boolean) => 'Último paso antes de enviar su solicitud.\n\nLea los Términos de Membresía de BIES:\n' + site + '/membership-terms\n\nY nuestro Aviso de privacidad:\n' + site + '/privacidad\n\n'
            + 'Al tocar Acepto, acepta los Términos de Membresía y recibir mensajes de WhatsApp de BIES sobre su solicitud. También acepta que sus respuestas sean tratadas por nuestros proveedores de servicios, algunos de ellos fuera de El Salvador.'
            + (englishOnly ? '\n\nLas preguntas que siguen son en inglés; si prefiere español, una persona del equipo sigue con usted.' : ''),
        agreeAgain: 'Para enviar su solicitud, toque Acepto. Si prefiere no hacerlo, toque Ahora no.',
        notSent: '¡No hay problema! No he enviado su solicitud. Si cambia de opinión, toque Menú y elija Unirse a BIES.',
        badName: '¿Me puede enviar su nombre completo?',
        joinEmail: (first: string) => '¡Gracias' + (first ? ', ' + first : '') + '! ¿Y cuál es su correo electrónico?',
        badEmail: 'Ese correo no parece válido. ¿Me lo puede enviar de nuevo? Por ejemplo: ana@gmail.com',
        onlyEmail: '¿Me puede enviar solo su correo electrónico? Por ejemplo: ana@gmail.com',
        exampleEmail: 'Ese parece un correo de ejemplo. ¿Me puede enviar el correo que usa?',
        numberCheck: (shown: string) => '¿Y ' + shown + ' es el mejor número para contactarle?',
        askNumber: '¿Qué número usamos? Incluya el código de país, por ejemplo +503 7000 0000.',
        lastNumber: '¿Y cuál es el mejor número para contactarle? Incluya el código de país, por ejemplo +503 7000 0000.',
        badNumber: 'Ese número no parece válido. Envíelo con el código de país, por ejemplo +503 7000 0000.',
        notNow: '¡No hay problema! ¿Le puedo ayudar en algo más? Toque Menú para elegir un tema.',
        teamAsk: '¡Claro! ¿Sobre qué tema quiere hablar con el equipo? Toque Elegir tema.',
        teamDetails: 'Entendido. Escriba su pregunta, o algunos detalles de lo que necesita, y se lo paso al equipo.',
        teamDone: (first: string) => '¡Gracias' + (first ? ', ' + first : '') + '! Se lo pasé al equipo y alguien le responderá por aquí pronto.',
        partner: (both: boolean) => '¡Excelente, gracias por pensar en BIES! ' + (both ? 'Dos preguntas rápidas para que el equipo esté listo. ' : 'Una pregunta rápida para que el equipo esté listo: ') + '¿Cómo se llama su empresa o marca?',
        idea: { sponsor: '¿Y qué tiene en mente? Por ejemplo, qué evento y más o menos para cuándo.', media: '¿Y qué tiene en mente? Por ejemplo, qué tipo de cobertura o promoción y más o menos para cuándo.' },
        call: (first: string, who: string, link: string) => '¡Gracias' + (first ? ', ' + first : '') + '! El siguiente paso es una llamada corta con ' + who + '. Elija el horario que le quede mejor:\n' + link + '\n\nSi prefiere seguir por aquí, alguien del equipo le responderá.',
        passPartner: (first: string) => '¡Gracias' + (first ? ', ' + first : '') + '! Se lo pasé al equipo y alguien le responderá por aquí pronto.',
        teamDefault: 'el equipo de BIES',
        button: 'Menú', section: 'Temas',
        yes: 'Sí', otherNumber: 'Otro número',
        agree: 'Acepto', notNowButton: 'Ahora no',
        teamButton: 'Elegir tema', teamSection: 'Hablar con el equipo',
        rows: {
            join: ['Unirse a BIES', 'Inscríbase aquí mismo en el chat'],
            ask: ['Hacer una pregunta', 'Escríbala, o envíe un mensaje de voz'],
            lang: ['English', 'See the menu in English'],
        },
        teamRows: {
            membership: ['Membresía', 'Unirse, planes y su membresía'],
            events: ['Eventos', 'Boletos, reservas y preguntas de eventos'],
            sponsor: ['Patrocinio', 'Patrocinar o aliarse en un evento'],
            media: ['Medios y publicidad', 'Cobertura, promoción y prensa'],
            other: ['Otro tema', 'Cualquier cosa que no esté aquí'],
        },
    },
} as const;

type MenuChoice = keyof typeof COPY.en.rows;
const MENU_ORDER: MenuChoice[] = ['join', 'ask', 'lang'];

/** The menu's rows, for WhatsApp's list message (titles ≤ 24 characters, descriptions ≤ 72). */
export function menuRows(lang: Lang): Option[] {
    return MENU_ORDER.map(key => ({ id: choiceId(key), title: COPY[lang].rows[key][0], description: COPY[lang].rows[key][1] }));
}
export const menuLabels = (lang: Lang) => ({ button: COPY[lang].button, section: COPY[lang].section });
/** The topics someone can pick to talk to the team about. */
export function teamTopicRows(lang: Lang): Option[] {
    return TEAM_TOPICS.map(key => ({ id: teamTopicId(key), title: COPY[lang].teamRows[key][0], description: COPY[lang].teamRows[key][1] }));
}

/** A list message's button, section and rows: the topic menu unless the reply brings its own. */
export function listParts(reply: Reply) {
    const labels = menuLabels(reply.lang);
    return reply.kind === 'list'
        ? { button: reply.button || labels.button, section: reply.section || labels.section, rows: reply.options || [] }
        : { button: labels.button, section: labels.section, rows: menuRows(reply.lang) };
}

/** How a menu or buttons message reads in the team's copy of the chat. */
export function storedBody(reply: Reply): string {
    if (reply.kind === 'menu' || reply.kind === 'list') {
        const { button, rows } = listParts(reply);
        return reply.body + '\n\n☰ ' + button + ': ' + rows.map(r => r.title).join(' · ');
    }
    if (reply.kind === 'buttons') return reply.body + '\n\n' + (reply.options || []).map(b => '[' + b.title + ']').join(' ');
    return reply.body;
}

/** What Buildy says when the team hands a chat back. */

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
// Typed instead of tapped, while signing up.
const YES = /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|correct|right|that'?s (?:right|it|correct|fine)|sign me up|si|claro|dale|correcto|asi es|ese|ese mismo|inscribirme)[\s.,!]*$/;
const CANCEL = /^(?:no|nope|not now|no thanks|no thank you|cancel|stop|never ?mind|ahora no|no gracias|cancelar|para|olvidalo)[\s.,!]*$/;
// Agreeing to the terms in words: it has to say so ("I agree", "Acepto"), not just "yes" or "ok".
const AGREES = /^(?:(?:yes|si|ok(?:ay)?)[\s,]+)?(?:i (?:agree|accept)|agreed?|accept(?:ed)?|acepto|lo acepto|estoy de acuerdo|de acuerdo)(?:[\s,]+(?:to (?:the )?(?:terms|everything|all|it|them)|(?:the |los )?(?:terms|terminos)|todo|thanks?|thank you|gracias))*[\s.,!]*$/;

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

/** Steps where Buildy is waiting for one particular answer: the set questions take it, not Claude. */
const FIXED_STEPS: Step[] = ['teamTopic', 'teamDetails', 'joinName', 'joinEmail', 'joinPhone', 'joinNumber', 'joinAgree'];
export function wantsDesk(prev: DeskState | null, text: string): boolean {
    if (!prev) return false;
    return FIXED_STEPS.includes(prev.step) || (prev.step === 'joinOffer' && YES.test(normal(text)));
}

/** The line that opens Buildy's first reply in a conversation. */
export const hiLine = (lang: Lang, name: string) => COPY[lang].hi(firstName(name));

/** How Buildy starts its first message after the team hands a chat back to it. `first`: their first name, if known. */
export const againLine = (lang: Lang, first: string) => lang === 'es'
    ? '¡Hola' + (first ? ', ' + first : '') + '! Soy Buildy otra vez. ' : 'Hi' + (first ? ' ' + first : '') + ', it’s Buildy again! ';

/** Their first name, if their WhatsApp name starts with one. */
export function firstName(name: string): string {
    const word = (name || '').trim().split(/\s+/)[0] || '';
    return /^\p{L}[\p{L}'’-]{0,19}$/u.test(word) ? word : '';
}

const clip = (text: string, max: number) => text.trim().replace(/\s+/g, ' ').slice(0, max);

/** A WhatsApp number as people read it: "+503 7000 0000". */
export function shownNumber(digits: string): string {
    const local = /^503(\d{4})(\d{4})$/.exec(digits);
    return local ? '+503 ' + local[1] + ' ' + local[2] : '+' + digits;
}

// Words that make a reply a sentence rather than a name ("I want to join", "my name is…").
const NOT_A_NAME = /\b(?:i|i'm|im|me|my|you|your|want|wanna|would|like|please|is|are|am|was|the|to|and|or|join|ignore|instructions?|system|prompt|previous|quiero|mi|es|soy|por|favor|gracias|hola|hello|hi|thanks?)\b/;

/**
 * A name someone typed: a person's name (up to eight words of letters, with
 * apostrophes, hyphens and initials), not a sentence, an email or a link.
 */
function readName(text: string): string {
    const name = clip(text.replace(/^(?:my name is|my full name is|i'?m|i am|me llamo|mi nombre es|soy)\s+/i, ''), 100).replace(/[.!]+$/, '');
    const plain = normal(name);
    return name.length >= 2 && name.length <= 80 && name.split(' ').length <= 8
        && /^\p{L}[\p{L}\p{M}'’ .-]*$/u.test(name)
        && !NOT_A_NAME.test(plain) && !YES.test(plain) && !CANCEL.test(plain) ? name : '';
}

// What can come with an email address and still be just the answer: "it's", "my email is", "sure", "thanks".
const EMAIL_WORDS = new Set(['sure', 'ok', 'okay', 'yes', 'yeah', 'si', 'claro', 'dale', 'thanks', 'thank', 'you', 'gracias', 'please', 'por', 'favor',
    'here', 'aqui', 'aca', 'it', 'it\'s', 'its', 'is', 'es', 'my', 'mi', 'su', 'el', 'the', 'email', 'e', 'mail', 'address', 'correo', 'electronico']);
// Domains kept for examples and tests (RFC 2606, RFC 6761): never someone's own address.
const EXAMPLE_DOMAIN = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost|local)$/;

/**
 * The email address they sent: just the address (with a few words like
 * "it's" or "thanks" around it, at most), and not an example one. `problem`
 * says why there isn't one, so Buildy asks the right way.
 */
export function readEmail(text: string): { email: string; problem: '' | 'none' | 'more' | 'example' } {
    const match = /[^\s@<>(),;:"'|]+@[^\s@<>(),;:"'|]+\.[a-z]{2,}/i.exec(text);
    const email = match ? match[0].toLowerCase().replace(/[.]+$/, '') : '';
    if (!match || email.length > 254) return { email: '', problem: 'none' };
    const rest = normal(text.slice(0, match.index) + ' ' + text.slice(match.index + match[0].length)).split(/[^a-z']+/).filter(Boolean);
    if (rest.length > 6 || rest.some(word => !EMAIL_WORDS.has(word))) return { email: '', problem: 'more' };
    if (EXAMPLE_DOMAIN.test(email.split('@')[1]!)) return { email: '', problem: 'example' };
    return { email, problem: '' };
}
/** A phone number they typed, as +digits: with its country code, or an 8-digit El Salvador number. */
function readNumber(text: string): string {
    const body = text.trim().replace(/^(?:(?:my|the) )?(?:(?:phone|cell|whatsapp|mobile) )?(?:number )?(?:is|it'?s|use)\s+|^(?:mi )?(?:numero|número|telefono|teléfono|celular)(?: es)?\s+|^es\s+/i, '').replace(/[.!]+$/, '');
    if (/\p{L}{2,}/u.test(body)) return '';
    const digits = body.replace(/\D/g, '');
    if (body.startsWith('+') || body.startsWith('00')) {
        const d = body.startsWith('00') ? digits.slice(2) : digits;
        return d.length >= 7 && d.length <= 15 ? '+' + d : '';
    }
    if (digits.length === 8) return '+503' + digits;
    return digits.length >= 11 && digits.length <= 15 ? '+' + digits : '';
}

function teamTopicOf(read: Read): TeamTopic {
    return read === 'join' ? 'membership' : read === 'events' ? 'events' : read === 'sponsor' ? 'sponsor' : read === 'media' ? 'media' : 'other';
}

// ─── A turn ──────────────────────────────────────────────────────────────────

export function deskTurn(prev: DeskState | null, input: DeskInput, options: DeskOptions): DeskResult {
    const first = !prev;
    const s: DeskState = prev ? { ...prev } : newDesk();
    const text = (input.text || '').trim();
    const t = normal(text);
    const tap = readTap(input.choice);
    const lang = input.lang ?? (tap ? null : languageOf(t));
    // The first message sets the language; later, only a clearly different one switches it.
    if (lang && (first || input.lang || (lang !== s.lang && t.split(/\s+/).length >= 3 && !FIXED_STEPS.includes(s.step)))) s.lang = lang;
    const name = firstName(input.name);
    const number = (input.number || '').replace(/\D/g, '');
    const replies: Reply[] = [];
    let handOff: DeskResult['handOff'] = '', reason: DeskResult['reason'] = '', signUp: DeskResult['signUp'];
    const c = () => COPY[s.lang];

    // The first reply in a conversation says who's answering.
    const add = (kind: Reply['kind'], body: string, extra: Partial<Reply> = {}) => {
        replies.push({ kind, lang: s.lang, body: first && !replies.length ? c().hi(name) + (kind === 'menu' ? ' ' : '\n\n') + body : body, ...extra });
    };
    const menu = (body?: string) => { s.step = 'menu'; add('menu', body ?? (first ? c().greet : c().again)); };
    const toTeam = (why: DeskResult['reason'], body: string) => { s.step = 'done'; handOff = 'team'; reason = why; add('text', body); };
    const finishPartner = () => {
        s.step = 'done'; handOff = 'partner'; reason = 'partner'; s.linkSent = Boolean(options.partnerLink);
        add('text', options.partnerLink ? c().call(name, options.partnerWith.trim() || c().teamDefault, options.partnerLink) : c().passPartner(name));
    };
    const askTeamTopic = () => {
        s.step = 'teamTopic'; s.teamTopic = ''; s.teamDetails = '';
        add('list', c().teamAsk, { options: teamTopicRows(s.lang), button: c().teamButton, section: c().teamSection });
    };
    const finishTeam = (details: string) => {
        s.teamDetails = clip(details, 1000);
        toTeam('asked', c().teamDone(name));
    };
    // Signing up: their name, then their email. The number is the one
    // they're writing from; only when WhatsApp doesn't give it do they type
    // it. Then the terms, with I agree and Not now buttons: the application
    // is made only when they agree, by tapping I agree or typing it.
    const agreeButtons = (): Option[] => [{ id: AGREE, title: c().agree }, { id: DISAGREE, title: c().notNowButton }];
    const askAgree = () => { s.step = 'joinAgree'; add('buttons', c().agreeAsk(s.lang === 'es' && !options.spanishInterview), { options: agreeButtons() }); };
    const askName = () => { s.step = 'joinName'; s.signup = { name: '', email: '', phone: '' }; s.misses = 0; add('text', c().joinName); };
    const askEmail = (who: string) => { s.step = 'joinEmail'; add('text', c().joinEmail(who)); };
    const afterEmail = () => {
        if (number) withPhone('+' + number);
        else { s.step = 'joinNumber'; add('text', c().lastNumber); }
    };
    // A sign-up from before December 2026, stopped at "is this your number?".
    const askNumber = () => {
        if (number) { s.step = 'joinPhone'; add('buttons', c().numberCheck(shownNumber(number)), { options: [{ id: SAME_NUMBER, title: c().yes }, { id: OTHER_NUMBER, title: c().otherNumber }] }); }
        else { s.step = 'joinNumber'; add('text', c().askNumber); }
    };
    const withPhone = (phone: string) => { s.signup = { ...s.signup!, phone }; askAgree(); };
    const finishSignup = (agreed: SignUpDetails['agreed']) => {
        s.step = 'applied';
        signUp = { ...s.signup!, agreed };
    };
    const done = (): DeskResult => ({ state: s, replies, handOff, reason, ...(signUp ? { signUp } : {}) });

    // ── A voice note with no transcript ──
    if (input.voice && !text) {
        add(FIXED_STEPS.includes(s.step) || !first ? 'text' : 'menu', c().badVoice);
        return done();
    }

    // ── Taps on a step's own buttons ──
    if (tap?.kind === 'signup') {
        if (tap.yes) askName(); else menu(c().notNow);
        return done();
    }
    if (tap?.kind === 'number') {
        if (s.step === 'joinPhone' && s.signup) {
            if (tap.same && number) withPhone('+' + number);
            else { s.step = 'joinNumber'; add('text', c().askNumber); }
        } else menu();
        return done();
    }
    if (tap?.kind === 'agree') {
        if (s.step === 'joinAgree' && s.signup?.phone) {
            if (tap.yes) finishSignup('button');
            else { s.signup = undefined; menu(c().notSent); }
        } else if (tap.yes) askName(); // An older I agree, after Not now: they've changed their mind, so the questions start again.
        else menu();
        return done();
    }
    if (tap?.kind === 'teamTopic') {
        s.teamTopic = tap.topic; s.step = 'teamDetails';
        add('text', c().teamDetails);
        return done();
    }

    // ── A typed message mid-way through a step is the answer ──
    if (!tap) {
        const leave = MENU_WORD.test(t);
        if (s.step === 'company' || s.step === 'idea') {
            if (leave) { menu(); return done(); }
            if (TEAM.test(t) && t.split(/\s+/).length <= 8) { toTeam('asked', c().team); return done(); }
            if (!text) { s.idea = s.idea || '(sent a file)'; finishPartner(); return done(); }
            if (s.step === 'company') {
                s.company = clip(text, 120);
                if (s.idea) finishPartner();
                else { s.step = 'idea'; add('text', c().idea[s.topic || 'sponsor']); }
            } else {
                s.idea = clip(text, 500);
                finishPartner();
            }
            return done();
        }
        if (s.step === 'teamTopic') {
            if (leave) { menu(); return done(); }
            // They wrote what they need instead of picking a topic: that's enough for the team.
            if (t.split(/\s+/).length >= 3) { s.teamTopic = teamTopicOf(readText(t, false)); finishTeam(text); return done(); }
            askTeamTopic();
            return done();
        }
        if (s.step === 'teamDetails') {
            if (leave) { menu(); return done(); }
            finishTeam(text || '(sent a photo or file)');
            return done();
        }
        if (s.step === 'joinOffer' && YES.test(t)) { askName(); return done(); }
        if (s.step === 'joinOffer' && CANCEL.test(t)) { menu(c().notNow); return done(); }
        if (['joinName', 'joinEmail', 'joinPhone', 'joinNumber', 'joinAgree'].includes(s.step) && s.signup) {
            if (leave) { menu(); return done(); }
            if (CANCEL.test(t)) { menu(s.step === 'joinAgree' ? c().notSent : c().notNow); s.signup = undefined; return done(); }
            if (s.step === 'joinAgree') {
                if (AGREES.test(t)) finishSignup('typed');
                else add('buttons', c().agreeAgain, { options: agreeButtons() });
            } else if (s.step === 'joinName') {
                const typed = readName(text);
                if (typed) { s.signup = { ...s.signup, name: typed }; askEmail(firstName(typed)); }
                else add('text', c().badName);
            } else if (s.step === 'joinEmail') {
                const { email, problem } = readEmail(text);
                if (email) { s.signup = { ...s.signup, email }; afterEmail(); }
                else add('text', problem === 'more' ? c().onlyEmail : problem === 'example' ? c().exampleEmail : c().badEmail);
            } else {
                const typed = readNumber(text);
                if (typed) withPhone(typed);
                else if (s.step === 'joinPhone' && YES.test(t) && number) withPhone('+' + number);
                else if (s.step === 'joinPhone') askNumber();
                else add('text', c().badNumber);
            }
            return done();
        }
    }

    // ── The menu ──
    const asking = !tap && s.step === 'ask';
    const read: Read = tap?.kind === 'choice' ? tap.choice : readText(t, first);
    switch (read) {
        case 'menu': case 'greeting': menu(); break;
        case 'lang': s.lang = s.lang === 'es' ? 'en' : 'es'; menu(c().again); break;
        case 'about': case 'events': s.step = 'menu'; s.misses = 0; add('menu', c()[read]); break;
        case 'join': askName(); break;
        case 'ask': s.step = 'ask'; s.misses = 0; add('text', c().ask); break;
        case 'thanks': add('text', c().thanks); break;
        case 'team': askTeamTopic(); break;
        case 'sponsor': case 'media': {
            s.topic = read; s.step = 'company'; s.company = ''; s.linkSent = false; s.misses = 0;
            // A message that already says what they have in mind leaves one question.
            s.idea = !tap && t.split(/\s+/).length >= 8 ? clip(text, 500) : '';
            add('text', c().partner(!s.idea));
            break;
        }
        default:
            if (first) { s.misses = text ? 1 : 0; menu(); break; }
            if (!text) { toTeam('file', c().file); break; }
            // A question they chose to ask that the set answers don't cover goes to the team.
            if (asking) { toTeam('unclear', c().passOn); break; }
            s.misses += 1;
            if (s.misses >= 2) toTeam('unclear', c().passOn);
            else menu(c().missed);
    }
    return done();
}
