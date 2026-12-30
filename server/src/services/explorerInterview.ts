// Explorer interview: Buildy's WhatsApp interviewer for the Explorer
// membership. Pure and synchronous: no database, no network. The caller loads
// an interview, runs one applicant message through runTurn(), saves the
// returned state and sends the returned messages.
//
// Ported from the Explorer walkthrough prototype, where this logic was tuned
// against scripted conversations; explorerInterview.test.ts replays them.
//
// Rule-based on purpose: no model, no cost per message. It reads each answer
// for where the applicant is, what they do and what they want, reacts to the
// newest specific detail and picks the follow-up that fits. Eligibility stays
// simple: approve when the applicant is in El Salvador (or moving, or building
// here), has a project or something to offer, and has given three distinct
// details; anything else goes to the team with a reason.

export interface Facts {
    present: boolean | null; moving: boolean; localBusiness: boolean;
    noPlans: boolean; noMove: boolean; noLocalBusiness: boolean;
    project: boolean; give: boolean; venture: string; launching: boolean;
    newArrival?: boolean; projectName?: string;
}
export interface Profile { work: string; purpose: string; stage: string; experience: string; contribution: string; goal: string }
export interface Context {
    place: string; years: string; when: string; ventureWhen: string; from: string; forWhom: string; sector: string;
    visiting: boolean; diaspora: boolean; student: boolean; investor: boolean; remote: boolean; expanding: boolean;
    offRecord: string; refusals: number; empties: number; refusedNow: boolean; clarified: Set<string>;
    /** Thinking about a move, with nothing planned yet. */
    considering: boolean;
    /** Said they're building here before saying what: '' | 'doing' | 'wants' | 'idea'. */
    building: string;
    retired: boolean;
    /** Asked about promoting or selling in the group: the team checks the fit. */
    promo: boolean;
    /** Lives here now but said they're moving away. */
    leaving: boolean;
    /** Questions in a row the applicant asked without answering Buildy's. */
    asks: number;
    /** Questions Buildy has answered in this interview. */
    answered: number;
    /** Messages that only asked Buildy something. They don't use up the interview's turns. */
    sidetracks: number;
    /** Times Buildy declined to answer and steered back to its own question. */
    steers: number;
    /** Buildy has said further questions wait until after the interview. */
    held: boolean;
    /** Questions Buildy had no answer for and said so. */
    unknowns: number;
    /** A question about how Buildy works, or for members' details, has had its one reply. */
    probed: boolean;
    /** Answers already given, so none is repeated word for word. */
    told: string[];
    /** Questions about the interview itself answered in a row, with no answer back. */
    flow: number;
    /** Times Buildy steered them back to its question, over the whole interview. */
    steered: number;
    /** Questions Buildy left for later or couldn't answer, for the call. */
    forCall: string[];
}
export interface InterviewState {
    applicant: { name: string; preferredName?: string };
    facts: Facts; profile: Profile; ctx: Context;
    question: string; asked: Set<string>; lastPrompt: string; answers: string[];
    /** The question each answer replied to, for drafting the introduction. */
    answerKeys: string[];
    explained: boolean; phase: 'interview' | 'review' | 'approved';
    reviewReason: string; ackTurn: number; lastAck: string;
    /** What Buildy would decide on its own, and why ('' when it makes no call). */
    call: Call; callReason: string;
    /** Set once Claude runs the interview (buildyClaude.ts): the group introduction it wrote. */
    ai?: { introduction?: string };
    /** The team handed the chat back and Buildy sent nothing: its next reply says it's back. */
    back?: boolean;
}
/**
 * Buildy's call when an interview ends. It never declines anyone itself: a
 * "decline" call hands the application to the team, who are scored against.
 */
export type Call = '' | 'approve' | 'decline';
/** Stored with each call, so a score can be read per version of Buildy's rules. */
export const BUILDY_VERSION = '2026-12-06';
interface Snapshot { facts: Facts; profile: Profile; when: string; considering: boolean; building: string }
export interface TurnOptions {
    autoApprove: boolean; supportEmail: string;
    /** Who approved applicants book a call with (“a member of the BIES core team”); the BIES team when not set. */
    callWith?: string;
}
export interface TurnResult {
    /** Buildy's replies, in order. */
    messages: string[];
    /** The question this message answered (useful for drafting a welcome). */
    answered: string;
    outcome: 'continue' | 'approve' | 'review';
    reviewReason: string;
    /** Set when the interview ends: what Buildy would decide on its own, and why. */
    call: Call; callReason: string;
    /** A paid offering the applicant asked about, e.g. "event sponsorship". */
    paidInterest: string;
    /** They wrote in Spanish this turn (it goes to a person who speaks it). */
    spanish: boolean;
}

// One turn runs synchronously against these; runTurn() sets them first.
let state: InterviewState;
let opts: TurnOptions;
let out: string[] = [];
function push(_who: string, text: string) { out.push(text); }
function firstName(member: { name: string; preferredName?: string }) { return member.preferredName || member.name.trim().split(/\s+/)[0] || member.name; }
const opening = 'Tell me a bit about yourself — are you living in El Salvador, getting ready to move here, or building something here?';
function queueReview(reason: string, lead = '', call: Call = 'decline') {
    state.phase = 'review'; state.reviewReason = reason;
    state.call = call; state.callReason = call === 'decline' ? reason : approveReason;
    push('Buildy', (lead ? lead + ' ' : '') + reviewMessage(firstName(state.applicant)));
}
const approveReason = 'The interview covered what approval needs: a tie to El Salvador, what they’re working on or offering, and what they’re looking for.';
function approve() { state.phase = 'approved'; state.call = 'approve'; state.callReason = approveReason; }

const callWithName=(callWith='')=>callWith.trim()||'the BIES team';
function introMessage(first: string, callWith=''): string {
  return 'Hi '+first+'! 👋 I’m Buildy, BIES’s AI assistant. I’ll ask a few quick questions so we can get to know you. If Explorer is a fit, you’ll get a link right here to book a short call with '+callWithName(callWith)+'. You can type your answers or send voice messages.\n\n'+opening;
}
const chatSpelling: Record<string, string>={im:"i'm",ive:"i've",dont:"don't",cant:"can't",wont:"won't",didnt:"didn't",isnt:"isn't",havent:"haven't",youre:"you're",thats:"that's",whats:"what's"};
// How people type on WhatsApp: “im movin nxt yr”.
function spelled(text: string): string {
  return text.replace(/\b(im|ive|dont|cant|wont|didnt|isnt|havent|youre|thats|whats)\b/gi,w=>chatSpelling[w.toLowerCase()]).replace(/\b(mov|liv|build|work|start|plann|look|think|hop|go|com|do|runn|open|relocat)in\b'?/gi,'$1ing')
    .replace(/\bnxt\b/gi,'next').replace(/\bmos\b/gi,'months').replace(/\byrs\b/gi,'years').replace(/\byr\b/gi,'year').replace(/\bppl\b/gi,'people').replace(/\babt\b/gi,'about');
}
export function normal(text: string): string {
  return spelled(text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[’‘]/g,"'").trim());
}
function yesNo(text: string): boolean | null {
  const t=normal(text);
  if(/^(?:yes|yeah|yep|yup|absolutely|definitely|correct|si)(?:[!. ]*)$/.test(t))return true;
  if(/^(?:no|nope|nah|not yet|none|none yet|nothing|no plans|nothing yet|not at the moment|not right now|not currently|not really|neither|none of (?:those|these|them|the above)(?: yet)?)(?:[!. ]*)$/.test(t))return false;
  return null;
}
const placeNames=['El Salvador','San Salvador','Santa Ana','San Miguel','La Libertad','Puerto de La Libertad','El Tunco','El Zonte','El Sunzal','Mizata','El Cuco','Costa del Sol','Suchitoto','Santa Tecla','Antiguo Cuscatlán','Nuevo Cuscatlán','Soyapango','Mejicanos','Apopa','Ilopango','San Marcos','Escalón','San Benito','Santa Elena','Zaragoza','Juayúa','Ataco','Apaneca','Nahuizalco','Ahuachapán','Sonsonate','Chalatenango','Cuscatlán','Zacatecoluca','Cabañas','Ilobasco','San Vicente','Usulután','Morazán','Perquín','La Unión','Conchagua','Metapán','Chalchuapa','Tamanique'];
// How people shorten them: “SS”, “SV”, “Antiguo”, “Tunco”.
const placeAlias: Record<string, string>={ss:'San Salvador',sivar:'San Salvador',sv:'El Salvador',salvador:'El Salvador',antiguo:'Antiguo Cuscatlán',tunco:'El Tunco',zonte:'El Zonte',sunzal:'El Sunzal','bitcoin beach':'El Zonte'};
const places='(?:'+[...placeNames.map(normal),...Object.keys(placeAlias)].sort((a,b)=>b.length-a.length).join('|')+')';
const destination='(?:'+places+'|here|there|the country)';
const namedPlace=new RegExp('\\b'+places+'\\b');
const target=new RegExp('\\b'+destination+'\\b');
const locationOnly=new RegExp('^(?:in )?'+places+'$');
const roleLocation=new RegExp('\\b(?:in|based in|from my office in) '+places+'\\b');
const marketLocation=new RegExp('\\b(?:in|to|into|based in|serving) '+places+'\\b|\\b(?:here|there|locally)\\b');
const monthNames='january|february|march|april|june|july|august|september|october|november|december';
const monthShort='jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec';
const anyMonth='(?:may|'+monthNames+'|'+monthShort+')';
// “to move”, “in March”: a verb or a date after to/in is not another country.
const notAPlace='(?:'+destination+'|the process|business|touch|a month|[a-z]+ weeks?|move|relocate|live|be|go|come|settle|stay|start|build|open|work|make|do|join|leave|retire|invest|try|see|find|get|bring|buy|sell|run|have|take|learn|meet|visit|explore|create|launch|grow|help|study|teach|decide|apply|rent|travel|return|'+anyMonth+'|spring|summer|fall|autumn|winter|time|general|future|person|part|total|full)\\b';
const elsewhere=new RegExp('\\b(?:to|in) (?!'+notAPlace+')[a-z][a-z-]*$');
const presence=new RegExp("^(?:yes[, ]+)?(?:(?:i|we) (?:live|reside|work|am|are)|i'm|we're|(?:i'm |we're )?(?:based|living|located)|currently|already|now|i moved|we moved|i arrived|we arrived) (?:already |currently |now )?(?:(?:living |based |located )?(?:in |to )?)?"+destination+'\\b');
const arrivalPlace='(?:'+places+'|here|the country)';
const newArrival=new RegExp("^(?:(?:i am|i'm|we are|we're) (?:brand |quite |fairly |relatively |pretty )?new (?:to "+arrivalPlace+"|here)|(?:(?:i|we)(?:'ve| have)? )?(?:just |recently )?(?:arrived|moved|relocated|settled) (?:back )?(?:(?:in|to) )?"+arrivalPlace+")(?=$|\\s*[-–—(]|\\s+(?:from|last|this|a |in |after|with|as |on |for |[0-9]))");
const absence=new RegExp("\\b(?:not|never|don't|do not|no longer) (?:currently |yet |actually )?(?:(?:live|living|based|located|residing|been|am) )?(?:in |to )?"+destination+"\\b|\\b(?:i|we|i'm|we're|i am|we are|live|living|based|currently|still|located|stuck)(?: \\w+){0,2} (?:abroad|overseas|outside (?:of )?el salvador)\\b|^(?:still |currently )?(?:abroad|overseas)\\b");
const foreignHome=/\b(?:i live|we live|i'm based|i am based|we're based|i'm|i am|we are|based|living|currently|still) (?:currently |still |right now )?in\s+([^,.;!?]+)/;
// “I'm in Costa Rica comparing El Salvador and Panama” is not living in El Salvador.
const homeIsLocal=(home: string)=>target.test(home.split(/\s+/).slice(0,6).join(' '))&&!/\b(?:comparing|compare|versus|vs|looking at|thinking about|considering|researching|interested in|dreaming of|planning)\b/.test(home);
const visitWords=/\b(?:visit\w*|vacation|holiday|trip|tourist|conference|for (?:a|one|two|three|\d+) (?:days?|weeks?)|for a (?:few|couple of) (?:days|weeks)|passing through|layover)\b/;
const move=/\b(?:mov(?:e|ing)|relocat(?:e|ing|ion)|settling|arriv(?:e|ing)|one[- ]way (?:ticket|flight)|transferr?ing me|(?:is|are) (?:sending|posting) me|join(?:ing)? (?:him|her|them|my (?:wife|husband|partner|boyfriend|girlfriend|family|kids|parents))|com(?:e|ing) back|go(?:ing)? back|return(?:ing)? (?:home|there|here|for good)|mak(?:e|ing) the (?:move|jump|leap)|residency (?:application|appointment|documents|approved|approval|card|permit|came through)|(?:applied|applying|filed|submitted|got|getting|received|granted|have|waiting (?:for|on)).{0,28}residency)\b/;
// Wanting to move counts as moving: “I want to move”, “hoping to relocate”, “we'd love to live there”.
const wantTo="(?:want(?:s|ed|ing)? to|wanna|would (?:like|love) to|'d (?:like|love) to|hop(?:e|ing) to|plan(?:ning)? (?:to|on)|looking to|going to|gonna|intend(?:ing)? to|aim(?:ing)? to|can't wait to|ready to|decided to|excited to|trying to|(?:the |our |my )?plan is(?: to)?|plans? to|(?:i|we) (?:move|relocate|arrive|come|fly|land))";
const moveIntent=new RegExp("\\b(?:moving|relocating|settling|arriving|joining|transferring|sending me|posting me|plan(?:ning)? (?:to|on|a|our|my|the)|preparing to|getting ready to|about to|will|residency|booked|signed a lease|"+wantTo+"|in the process of|mak(?:e|ing) the move)\\b");
const liveWish=new RegExp("\\b"+wantTo+" (?:be(?:ing)? (?:based )?(?:there|here|in "+places+")|liv(?:e|ing) (?:there|here|in "+places+")|settl(?:e|ing)\\b|stay(?:ing)? (?:there|here|in "+places+"|for good|permanently|long[- ]term)|retir(?:e|ing) (?:there|here|in "+places+")|bas(?:e|ing) (?:myself|ourselves)|mak(?:e|ing) (?:it|"+places+") (?:my|our) home|call(?:ing)? (?:it|"+places+") home|mak(?:e|ing) the (?:move|jump|leap))|\\b(?:i'll|we'll|i will|we will) be (?:living|based|staying) (?:there|here|in "+places+")|\\b(?:should|will|gonna|going to|i'll|we'll) be (?:there|here|in "+places+") (?:by|in|from|before|around|next|this)\\b");
const wanting=new RegExp("\\b(?:"+wantTo+"|here to|interested in)\\b");
// Thinking about it is not a plan; Buildy follows up instead of counting it.
const uncertain=/\b(?:maybe|someday|some day|one day|might|possibly|perhaps|potentially|unsure|not sure|not certain|thinking (?:about|of)|considering|toying with|dream(?:ing)? (?:of|about)|exploring (?:the idea|a move|moving|relocating|my options|our options|options)|looking into|on the fence|haven't decided|undecided|if i|wish i|would move|would start|(?:kind of|kinda|sort of|sorta) (?:planning|thinking|moving|looking|considering)|i guess (?:i'm|we're|i|we)|not 100)\b/;
const weighing=/\b(?:thinking (?:about|of)|considering|toying with|dream(?:ing)? (?:of|about)|exploring|looking into|on the fence|haven't decided|undecided)\b/;
const othersMove=/\b(?:people|those|anyone|someone|others|expats|founders|families|members|clients|customers|foreigners|folks|everyone|newcomers|companies|businesses|investors)\b[^,.]{0,24}\b(?:mov(?:e|ing|ed)|relocat\w+)/;
const stayingPut=/\bto stay (?:put|in (?!el salvador|here|there)[a-z])|\bstaying (?:put|in (?!el salvador|here|there)[a-z])|\bchanged (?:my|our) minds?\b|\b(?:plans?|the move) (?:fell through|changed|are off|is off|got cancell?ed)\b/;
let backedOut=false;
const peopleNoun=/\b(?:founders?|entrepreneurs?|builders?|people|investors?|members?|owners?|professionals?|expats?|locals?|like[- ]minded|friends?|anyone|everyone|anybody|everybody|community|network|businesses|companies|startups?|clients?|customers?|partners?|mentors?)\b/;
const dontKnow=/\b(?:no idea|not sure|don't know|dont know|dunno|idk|no clue|haven't decided|not decided|undecided|tbd|we'll see|nothing (?:specific|concrete|yet|in mind|planned))\b/;
const whenUnknown=/\b(?:don't|dont|not sure|no idea|unsure|haven't decided) (?:know )?(?:exactly )?when\b|\bno (?:date|timeline|time ?frame)\b|\bwhen is (?:tbd|open|unclear)\b/;
// “Been here 3 years”, “here since 2021”, “I'm from here”.
const settled=new RegExp("(?:\\b(?:i've|we've|i have|we have) (?:been|lived)|^been|^lived|\\b(?:i'm|we're|i am|we are) (?:still|back)) (?:living |based |staying )?(?:in |at )?(?:here|"+places+")(?= (?:for|since|\\d|a |an |one|two|three|four|five|six|seven|eight|nine|ten|about|almost|over|nearly|now|already)|$)|\\b(?:i'm|we're|i am|we are) from here\\b|^here (?:since|for|already|now|full[- ]time|til|till|until)\\b|^from here\\b|\\bborn (?:and raised )?here\\b|\\b(?:sent|transferred|posted|moved|relocated) (?:me|us) here\\b");
// “Live in Escalón”, “I have 3 years living here”: living here, wherever it falls in the sentence.
const livesHere=new RegExp("\\b(?:living|live|based|residing|settled) (?:here|in "+places+")\\b");
const notLivesHere=/\b(?:to|of|about|like to|love to|want to) (?:live|living|be based|settle)\b/;
// One or two words picking from the options in Buildy's question.
const livingPick=/^(?:yes[, ]+|yeah[, ]+|yep[, ]+)?(?:(?:i|we) (?:am |are |do )?|i'm |we're )?(?:already |currently |still )?(?:live|living|reside|residing|a resident|resident|residents|local|a local|locals|here|based here)(?: (?:here|there|already|now|full[- ]time|permanently|at the moment))*$/;
const vaguePick=/^(?:i am|we are|i do|we do|at the moment|currently|right now|already|the first(?: one)?|the former)$/;
const firstPick=/^(?:the )?(?:first|1st|former)(?: (?:one|option))?$|^(?:option |number |#)?(?:1|one|a)$/;
const secondPick=/^(?:the )?(?:second|2nd|middle)(?: (?:one|option))?$|^(?:option |number |#)?(?:2|two|b)$/;
const thirdPick=/^(?:the )?(?:third|3rd|last|latter)(?: (?:one|option))?$|^(?:option |number |#)?(?:3|three|c)$/;
const bothPick=/^(?:both|all (?:three|3|of them|of the above|of those|of these)|all|a (?:bit|little|mix) of (?:both|everything|all(?: three)?)|a mix|everything)$/;
const planningPick=/^(?:(?:i'm|i am|we're|we are) )?(?:planning|hoping|going|plan|hope|intend(?:ing)?|want(?:ing)?)(?: to(?: be)?)?(?: (?:there|here|soon))?$|^(?:the )?(?:second|latter)(?: (?:one|option))?$|^soon$/;
const buildingPick=/^(?:(?:i'm|i am|we're|we are|i|we) )?(?:just |currently |already )?build(?:ing)?(?: (?:something|stuff|things|a few things|some things))?(?: (?:here|there|in el salvador))?$/;
const buildVague=/\b(?:build|building|start|starting|create|creating|launch|launching|do|doing|work on|working on) (?:something|stuff|things|a few things|some things|my own thing|something of my own|something new)\b|\bideas?\b(?! of)/;
const referral=/\b(?:friend|someone|colleague|coworker|partner|wife|husband|brother|sister|cousin|member|people) (?:told|recommended|referred|mentioned|sent|invited|suggested)\b|\bheard (?:about|of) (?:you|bies|this)\b|\b(?:saw|found|met) (?:you|bies|this)\b/;
const negative=/\b(?:not|never|nothing|neither|cannot|can't|don't|haven't|aren't|won't|nope|no)\b/;
// Someone else's news: “my friend runs…”, “my wife is opening a bakery”. A partner who only comes along (“moving with my wife”) doesn't make the sentence about them.
const thirdParty=/\b(?:my (?:friend|brother|sister|parent|cousin)|(?:they|he|she)(?:'s|'re| is| are| runs?| lives?))\b|^(?:and |but |so |also )?my (?:wife|husband|partner|spouse|girlfriend|boyfriend|gf|bf|fiancee?|son|daughter|kid|mom|mum|dad|mother|father|uncle|aunt|boss|colleague|neighbou?r|roommate)s? (?:is|are|was|were|works?|runs?|owns?|has|have|had|lives?|wants?|will|does|did|opened|started|sells?|makes?|teaches|manages?)\b/;
// “My company sent me here” is an employer, not their own business.
const employer=/\b(?:my|our) (?:company|employer|firm|job|boss) (?:sent|is sending|transferred|is transferring|posted|is posting|relocated|is relocating|is moving|moved|wants|asked|pays|hired|employs)\b/;
const businessNoun=/\b(?:business|shop|company|bakery|cafe|coffeehouse|studio|firm|store|agency|startup|start-up|brand|restaurant|bar|farm|school|clinic|hotel|hostel|workshop|cooperative|platform|app|service|venture|project|practice|product|marketplace|tool|factory|operation|line|truck|kitchen|nonprofit|non-profit|foundation|brewery|gallery|salon|gym|enterprise|consultancy|software|wallet|exchange|academy|podcast|newsletter|coworking(?: space)?|co-working(?: space)?|festival|lodge|boutique|cabin|camp|resort|villa|guesthouse|retreat|ranch|finca|plantation|roastery|pharmacy|daycare|nursery|institute|incubator|accelerator|fund|label|magazine|channel|ngo|charity|airbnb|rental|dispensary|distillery|winery)(?:s|es)?\b/;
const businessAction=/\b(work(?:ing)? on|open(?:ing|ed)?|start(?:ing|ed)?|launch(?:ing|ed)?|set(?:ting)? up|establish(?:ing|ed)?|register(?:ing|ed)?|build(?:ing)?|develop(?:ing)?|grow(?:ing)?|run(?:ning)?|own(?:ing)?|operat(?:e|ing)|found(?:ing|ed)|expand(?:ing)?)\s+(?:(?:an?|the|my|our|new|own)\s+)*([^,;.!?]+)/;
const ownedBusiness=/(\b(?:i|we) have|^have|\b(?:i|we|i've|we've) got) (?:(?:an?|my own|our own) )?([^,;.!?]+)/;
const endOfLabel=new RegExp('\\s+(?:(?:in|to|into)\\s+)?'+destination+'\\b.*$|\\s+(?:with|because|where|which|next|soon|this year|to sell|for local|in|from)\\b.*$');
const skill=/\b(?:accounting|bookkeeping|marketing|design|software|coding|translation|carpentry|engineering|photography|fundraising|agriculture|livestock|accountant|designer|developer|welder|teacher|electrician|plumber|nurse|farmer|engineer|chef|architect|mechanic|technician|lawyer|baker|photographer|veterinarian)\b/;
const experience=/\b(?:experience (?:in|with|as)|background (?:in|as)|(?:years?|decades?) (?:of|in|as|at|working|making|managing|raising|doing|running|building|growing|teaching)|(?:i |we |i've |we've |i have |we have )?(?:worked|managed|taught|raised|farmed|trained|organized|organised|designed|built|led|speciali[sz]e|speciali[sz]ed)|i work (?:as|in|with|for))\b/;
const practice=/\b(?:i|we) (?:make|produce|grow|raise|repair|restore|install|sell|bake|roast|coordinate|manage|breed|source|develop)\b|\b(?:for|spent) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|several) years?\b/;
const contribution=/\b(?:(?:i|we) (?:can|could|would love to|would like to|am happy to|are happy to)|i'd (?:love|like) to|happy to|able to|i|we) (?:help|teach|mentor|connect|introduce|volunteer|share|offer|support|organi[sz]e|design|translate|coach|advise|train)\b|^(?:mentoring|helping|teaching|sharing|volunteering|connecting)\s+/;
const seeking=/\b(?:looking (?:for|to (?:meet|connect|find|learn))|(?:need|seeking|hoping for)|(?:hope|hoping|want|like|love|excited) to (?:meet|connect|find|learn|source|explore)|(?:meet|connect) with|my next step is)\b/;
const premises=/\b(?:looking for|need|seeking) (?:a |an |the |my |our |some )?(?:\w+ )?(?:place|location|spot|space|site|premises|building|venue|apartment|house|home|office|land|plot|unit)\b(?! (?:owners?|agents?|brokers?))/;
const resource=/\b(?:testers?|users?|early adopters?|feedback|engineers?|introductions?|suppliers?|sources?|customers?|buyers?|growers?|farmers?|producers?|partners?|designers?|artists?|developers?|owners?|chefs?|publishers?|builders?|investors?|funding|permits?|financing|licenses?|licences?|sites?|locations?|distributors?|wholesalers?|mentors?|apprentices?|manufacturers?|illustrators?|advisors?|lawyers?|venues?|specialists?|equipment|landlords?|collaborators?|vets?)\b/;
const backgroundDetail=/\b(?:my first|i used to|i know how to|my specialty is|my role was|i(?:'ve| have)? [a-z]+ed|we(?:'ve| have)? [a-z]+ed|years? (?:at|of|in|as|with))\b/;
const curiosity=/\b(?:curious|just (?:browsing|looking around)|what(?:'s| is) (?:bies|build in el salvador|this (?:group|community))|what (?:does bies|do you)(?: guys)? do|tell me (?:more )?about (?:bies|the group|the community))\b|^what(?:'s| is) (?:this|that|it)(?: (?:all )?about| exactly| thing| chat)?$|\bwhat am i (?:signing up|applying) for\b/;
const aboutBies='Build in El Salvador is a community for entrepreneurs and people who help them build here. Members swap practical advice, meet at local events and introduce each other to people they’d like to work with.';

// Keep the concrete part of a reply. Generic enthusiasm and job titles alone
// can guide the next question, but several distinct details make a profile.
const genericWords=new Set(("i im i'm ive i've am a an my our we are is was have has had been it its it's they them me us with to for of in on from as at by about here there local other another some any new more people person everyone someone anyone members member community group bies entrepreneur entrepreneurs entrepreneurial founder founders business businesses company project venture idea something anything everything nothing things stuff experience experiences skills skill background value connections connection contacts networking network looking look curious just interested very really want would could can like love hope need know learn useful good great happy help helping support share sharing meet connect contribute start run open build building working work years year yes yeah no nope sure maybe fine ok okay funny humor thanks thank you more same answer said already and or that what whatever dunno idk not don't never much else").split(' '));
function hasDetail(s: string): boolean {
  return (s.match(/[a-z][a-z'-]*/g)||[]).some(word=>word.length>2&&!genericWords.has(word)&&!/^(?:just|also|add|lots?|kind|cool|awesome|great|nice|amazing|okay|lol|haha+|blah+|interests?|passionate|passion|about|ideas|anyone|someone|myself|yourself|learning|excited|interested|please|pretty|probably|wouldn't|rather|say|tell|that's|i'd|they're|there's|let's|yet|clue|decided|undecided|specific|concrete|particular|exactly|honestly)$/.test(word));
}
function ventureFrom(s: string): { label: string; launching: boolean } | null {
  const activity=businessAction.exec(s)||ownedBusiness.exec(s);
  if(!activity){
    const owned=employer.test(s)?null:/^(?:my|our) (app|platform|software|tool|service|studio|shop|business|company|project)\b/.exec(s);
    return owned?{label:owned[1],launching:false}:null;
  }
  const object=activity[2].split(/\s+(?:that|which|named|called|designed to|to help)\s+/)[0].replace(endOfLabel,'').trim();
  if(!object||/^(?:in|at|on|for|with|from|into|to|out|around|by|across|through|one|another|it|that|this|them|some)\b/.test(object)||/\b(?:door|window|box|file|account|chat|link|form|eyes|mind|tab|laptop|phone|home|house)\b/.test(object))return null;
  const noun=businessNoun.exec(object);
  if(!noun&&/^(?:for |since |about |over |almost |nearly )?(?:\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|a few|several|many) (?:\w+ )?(?:years?|months?|weeks?|days?|decades?)\b/.test(object))return null;
  if(/(?:^| )(?:have|got)$/.test(activity[1])&&(!noun||/\b(?:idea|plan|hopes?|interest|experience|connections?|job|friends?|in|at|for|from|with|to)\b/.test(object.slice(0,noun.index))||/^\s*(?:ideas?|plans?|concept|dream)\b/.test(object.slice(noun.index+noun[0].length))))return null;
  if(!noun&&!/^(?:open|launch|own|operat|found|establish|register|set|run|expand)/.test(activity[1]))return null;
  const label=noun?object.slice(0,noun.index+noun[0].length):object;
  if(label.split(/\s+/).length>9)return null;
  return {label,launching:/^(?:opening|open|starting|start|launching|launch|setting|establishing|registering|building|developing|founding)$/.test(activity[1])};
}
function displayName(text: string): string {return text[0].toLocaleUpperCase()+text.slice(1);}
function introducedName(text: string): string {
  const intro=/\b(?:my name is|call me|i go by|(?:hi|hey|hello)[,\s!]+i(?:['’]m| am))\s+([\p{L}][\p{L}'’-]*(?:[ \t]+[\p{Lu}][\p{L}'’-]*)?)(?=\s*(?:[,.!?;]|$|\b(?:and|from)\b))/iu.exec(text);
  if(!intro)return '';
  const candidate=intro[1].split(/\s+/)[0];
  const desc=/^(?:a|an|the|in|from|new|here|there|based|living|just|moving|relocating|visiting|currently|already|not|still|happy|glad|excited|interested|curious|trying|planning|building|ready|looking|abroad|overseas|self-employed)$/i;
  return desc.test(candidate)||skill.test(normal(candidate))?'':displayName(candidate);
}
function projectPurpose(clause: string, facts: Facts, currentVenture: boolean, focused = false): string {
  if(!facts?.venture)return '';
  const name=normal(facts.projectName||'');
  let subject: string[] | null=/^(?:it|(?:my|our|the|this) (?:app|platform|tool|service|product|shop|business|project|software))\s+/.exec(clause);
  if(!subject&&name&&clause.startsWith(name+' '))subject=[name+' '];
  let predicate=subject?clause.slice(subject[0].length):'';
  if(currentVenture){
    const relative=/\b(?:that|which|designed to|to (?=help\b))\s*(.+)$/.exec(clause);
    if(relative)predicate=relative[1];
  }
  if(!predicate&&focused)predicate=clause.replace(/^(?:to |(?:users|people|customers) can )/,'');
  if(!predicate)return '';
  const action=/^(?:(?:will|would|can|is designed to|aims to|is going to) )?(?:count|track|measure|monitor|help|let|allow|match|connect|teach|find|show|record|deliver|make|sell|provide|turn|convert|detect|remind|pair|send|reduce|translate|organize|organise|recycle|offer|support|produce|bring|automate|compare|predict|map|scan|verify|process|build)(?:s|es)?\s+/.exec(predicate);
  return action&&hasDetail(predicate.slice(action[0].length))?predicate:'';
}
function localFit(): boolean {const f=state.facts;return f.present===true||f.moving||f.localBusiness;}
function remember(text: string): void {
  const f=state.facts, p=state.profile, c=state.ctx, q=state.question, t=normal(text);
  const preferred=introducedName(text);
  if(preferred)state.applicant.preferredName=preferred;
  const simple=yesNo(t);
  if(simple!==null){
    if(q==='place')f.present=simple;
    if((q==='local'||q==='connection')&&!simple)f.present=false;
    if(q==='future'&&!simple)f.noPlans=true;
    // “Not yet” is a full answer to “have you found a place yet?”
    if(q==='example'&&f.venture&&/\byet\?/.test(state.lastPrompt))p.stage=t.replace(/[.!\s]+$/,'');
    return;
  }
  // A word or two picking from the options Buildy listed (“living”, “the
  // second one”, “building”) is an answer, not an empty reply.
  const bare=t.replace(/[.!\s]+$/,''), pickQ=q==='local'||q==='connection'||q==='place', moveQ0=['future','futureStep','connection','visit'].includes(q);
  if(pickQ){
    if(livingPick.test(bare)||(q==='local'?firstPick:vaguePick).test(bare)){f.present=true;return;}
    if(q==='local'&&secondPick.test(bare)||q==='connection'&&planningPick.test(bare)){f.moving=true;return;}
    if(buildingPick.test(bare)||q==='local'&&thirdPick.test(bare)){c.building=c.building||'doing';return;}
  }
  // “No, not really, just curious”: the no is the answer.
  if(q==='future'&&/^(?:no+|nope|nah|not really)(?:[ ,]+(?:not really|not yet|not now|thanks))?$/.test(t.split(/[,;.!]/)[0].trim())&&!/\b(?:but|though|although)\b/.test(t)){f.noPlans=true;return;}
  if(moveQ0&&/^(?:to |just )?(?:retire|live|settle|move|relocate)(?: (?:there|here|down|over))?(?: (?:eventually|someday|one day|at some point|later))?$/.test(bare)){if(/eventually|someday|one day|at some point|later/.test(bare))c.considering=true;else f.moving=true;return;}
  if(/\bnot (?:there|here) yet\b.*\b(?:want|hope|plan|would love|would like|'d love|'d like|working on it|soon)\b/.test(t)){f.moving=true;f.noMove=false;f.noPlans=false;}
  const clauses=text.replace(/\b(?:me and my \w+|my \w+ and (?:i|me)|(?:i|me) and my \w+)\b/gi,'we').split(/[,;.!?\n]|\b(?:however|but|although|and)\b/i).map(s=>s.trim()).filter(Boolean);
  const foreign=clauses.some(s=>{
    s=normal(s);
    const home=foreignHome.exec(s);
    return home&&!absence.test(s)&&!homeIsLocal(home[1])&&!/^(?:the process|business|talks|touch|charge|need|tech|finance|marketing|software|agriculture|my|our|your|his|her|their|it|love|between)\b|^(?:a|an|the|this|that) (?:\w+ )?(?:year|semester|stage|phase|position|process|band|team|program|course|class|meeting|hurry|rush)\b/.test(home[1]);
  });
  if(foreign)f.present=false;
  // Plans change: “we decided to stay in Spain”.
  if(stayingPut.test(t)){f.moving=false;f.noMove=true;c.considering=false;backedOut=true;if(f.present!==true)f.present=false;}
  // A correction counts whatever question is open (“actually I meant I'm moving there”).
  const correcting=/\b(?:actually|i meant|i mean|sorry|correction|to be clear|typo|let me correct)\b/.test(t);
  let pickedBuilding=false;
  const moveQ=correcting||['local','place','future','futureStep','connection','visit','localProject','movePlan'].includes(q);
  // Buildy says “here”; an applicant abroad answers “there”.
  const aboutHere=moveQ||q==='building';
  for(const raw of clauses){
    const s=normal(raw).replace(/^(?:no|yes|yeah)[, ]+(?=(?:i|we)\b)/,'');
    if(thirdParty.test(s))continue;
    if(absence.test(s))f.present=false;
    // “Can’t wait to move” is eagerness, not a no.
    if(negative.test(s.replace(/\bcan(?:'t|not) wait\b/,'excited'))){
      if(/\b(?:neither|no (?:local )?plans?(?: yet| at all)?$|none of (?:these|those)|no connection to el salvador)\b/.test(s))f.noPlans=true;
      if(/\b(?:not|never|won't|no plans? to|don't plan to|not planning to|don't want to) (?:to )?(?:mov(?:e|ing)|relocat(?:e|ing))\b/.test(s)){f.noMove=true;f.moving=false;}
      if(/(?:start|open|launch|expand|bring).{0,35}(?:business|company|shop)|no (?:local )?business/.test(s)){f.noLocalBusiness=true;f.localBusiness=false;}
      continue;
    }
    if(uncertain.test(s.replace(/\bmaybe (?=\d|an? |one\b|two\b|three\b|four\b|five\b|six\b|half\b)/,'about '))){
      // Thinking about a move isn't a plan yet, but it is an answer to follow up.
      if(move.test(s)||liveWish.test(s)||/\b(?:living|live|life) (?:there|here|in el salvador)\b/.test(s)||['future','visit','connection','futureStep'].includes(q)&&weighing.test(s)&&!negative.test(t))c.considering=!f.moving;
      else if(buildVague.test(s))c.building=c.building||'wants';
      continue;
    }
    const localWord=namedPlace.test(s)||(/\bthere\b/.test(s)&&!foreign&&(f.present===false||aboutHere))||(/\b(?:here|the country)\b/.test(s)&&!foreign&&(f.present!==false||q==='place'));
    const placeOnly=locationOnly.test(s);
    const visiting=visitWords.test(t);
    if((presence.test(s)||placeOnly)&&!move.test(s)&&!absence.test(s)&&!visiting&&(localWord||q==='place'))f.present=true;
    if((settled.test(s)||livesHere.test(s)&&!notLivesHere.test(s)&&!liveWish.test(s)&&!move.test(s)||pickQ&&livingPick.test(s.replace(/^[^a-z0-9']+/,'')))&&!foreign&&!visiting)f.present=true;
    if(newArrival.test(s)&&localWord){f.present=true;f.newArrival=true;}
    const foreignDestination=/\b(?:mov(?:ing|e)|relocat(?:ing|e)) (?:back )?to [a-z]/.test(s)&&!target.test(s);
    if(foreignDestination&&f.present===true&&moveIntent.test(s))c.leaving=true;
    // “I want to move”, “hoping to relocate” and “I'd love to live there” all say a move is wanted.
    // Moving back is a move here, whatever follows (“moving back after 20 years in LA”).
    const back=moveQ&&/\b(?:mov\w*|com\w*|go\w*|head\w*) back\b/.test(s);
    // A resident's residency is paperwork, not a move; a visitor's arrival is a visit.
    const notAMove=!/\b(?:mov|relocat)\w*/.test(s)&&(f.present===true&&/\bresidency\b/.test(s)||visiting||/\bfrom\b.{0,20}\b(?:to|until|till|til|through)\b/.test(s));
    if((move.test(s)&&moveIntent.test(s)||liveWish.test(s))&&!othersMove.test(s)&&!foreignDestination&&!notAMove&&(localWord||back||!elsewhere.test(s)&&(/\bresidency\b/.test(s)||moveQ))){
      f.moving=true;f.noMove=false;f.noPlans=false;c.considering=false;
    }
    if(/^(?:i'm|i am|we're|we are) (?:also |currently |already )?building(?: (?:here|there|too|as well))?$/.test(s)||pickQ&&buildingPick.test(s)){c.building=c.building||'doing';pickedBuilding=true;}
    // “Building something here”, with the what still to come.
    if(buildVague.test(s)&&!f.venture&&(localWord||['local','connection','future','visit','place'].includes(q)))
      c.building=/\bideas?\b/.test(s)?'idea':wanting.test(s)?'wants':'doing';
    // An answer to “what are you building?” can be just the thing (“a surf hostel”).
    const bareThing=(q==='building'||q==='movePlan'||pickedBuilding||q==='purpose'&&!hasDetail(f.venture))&&!businessAction.test(s)&&!ownedBusiness.test(s)
      &&(/^(?:an?|some (?:kind|sort) of)\s+\S/.test(s)||businessNoun.test(s)&&s.split(/\s+/).length<=6&&!/^(?:i|we|it|my|our|is|are|was|for|to)\b/.test(s));
    const theirs=/\b(?:founders|people|companies|startups|members|clients|customers|businesses|those|folks|anyone|someone|entrepreneurs|investors|teams|devs|developers|friends)\b (?:who(?:'re| are)? |that(?:'s| are)? )?(?:are |is )?(?:build|open|start|launch|runn?|grow|develop)\w*/.test(s);
    const venture=theirs?null:ventureFrom(bareThing?'building '+s.replace(/^some (?:kind|sort) of\s+/,''):s);
    // “I want to build a surf camp”: wanted, not running yet.
    if(venture&&!venture.launching&&wanting.test(s))venture.launching=true;
    if(venture&&bareThing&&q==='purpose')venture.launching=f.launching;
    if(venture){
      f.project=true;f.venture=venture.label;f.launching=venture.launching;
      const named=/\b(?:called|named)\s+["“']?([\p{L}\d][\p{L}\d'’ -]*?)(?=["”']?(?:\s+(?:which|that|in|for|to|with|so|because|here)\b|$))/iu.exec(raw);
      if(named)f.projectName=displayName(named[1].trim());
      if(hasDetail(venture.label)||f.projectName)p.work=venture.label;
      const someday=/\b(?:eventually|down the (?:road|line)|in the future|at some point|long[- ]term|when i retire)\b/.test(s);
      if(someday)c.clarified.add('someday');
      if(localWord&&marketLocation.test(s)&&!someday){f.localBusiness=true;f.noLocalBusiness=false;f.noPlans=false;}
      // Named in answer to “what are you building here?”
      if((q==='building'||pickedBuilding&&bareThing)&&c.building||q==='movePlan'&&venture.launching){f.localBusiness=true;f.noLocalBusiness=false;f.noPlans=false;}
    }
    // A local expansion can refer back to the business in an earlier turn.
    if(f.project&&/\b(?:expand|expanding|launch|launching|open a branch|setting up a branch|open(?:ing)? (?:one|another|a second(?: one)?|a new one)|bring (?:it|my business|our business))\b/.test(s)&&localWord&&marketLocation.test(s))f.localBusiness=true;
    if(/\b(?:i am|i'm|we are|we're) (?:an? )?(?:entrepreneur|founder|freelancer|self[- ]employed)\b/.test(s)||/\b(?:my|our) (?:own )?(?:business|company|startup)\b/.test(s)&&!employer.test(s)&&!/\b(?:died|failed|closed|shut down|went under|bankrupt|sold)\b/.test(s))f.project=true;
    // Hunting for premises for the business isn't who they'd like to meet.
    const isGoal=seeking.test(s)&&!(premises.test(s)&&state.facts.venture)||(/\b(?:i|we)(?:'d| would)? (?:want|could use|love|like)\b/.test(s)&&resource.test(s)&&!venture);
    const purpose=projectPurpose(s,f,Boolean(venture),q==='purpose');
    if(purpose)p.purpose=purpose;
    if(f.project&&/\b(?:built|finished|tested|released|launched) (?:an? |the |my |our )?(?:first |working )?(?:prototype|pilot|beta|version|batch)\b|\b(?:prototype|pilot|beta) (?:is|was) (?:ready|live|running|complete)\b|\b(?:signed (?:a|the) lease|made (?:my|our) first sale)\b/.test(s))p.stage=s;
    const isContribution=contribution.test(s)&&!isGoal&&!/\b(?:figuring out|not sure|don't know|no idea)\b/.test(s);
    // “Born and raised” isn't money raised.
    const isExperience=experience.test(s.replace(/\bborn and raised\b|^(?:and )?raised(?: (?:here|there|in [a-z ]+))?$/g,''))||practice.test(s);
    const isRole=skill.test(s)&&/\b(?:i am|i'm|we are|work as|my background)\b|^an? /.test(s)||/^(?:(?:dairy|software|civil|local|graphic) )?(?:farmer|engineer|designer|chef|teacher|accountant)\b/.test(s);
    if(isRole){p.work=p.work||s;f.give=true;}
    if(isRole&&roleLocation.test(s))f.present=true;
    if(isContribution||isExperience)f.give=true;
    if(isGoal&&(hasDetail(s.replace(seeking,''))||peopleNoun.test(s.replace(seeking,''))))p.goal=s;
    if(isContribution&&hasDetail(s.replace(contribution,'')))p.contribution=s;
    if(isExperience&&(!venture||experience.test(s))&&hasDetail(s.replace(experience,'').replace(practice,'')))p.experience=s;
    // Interpret a short, specific fragment in context ("dairy suppliers").
    // Repetitions and throwaway replies never fill a missing detail.
    const contextReply=!venture&&!purpose&&!isGoal&&!isContribution&&!isExperience&&!isRole&&!presence.test(s)&&!newArrival.test(s)&&!placeOnly
      &&!move.test(s)&&!absence.test(s)&&!uncertain.test(s)&&hasDetail(s)&&!curiosity.test(s)
      &&!state.answers.slice(0,-1).some(a=>normal(a)===t)&&!Object.values(p).includes(s);
    if(contextReply){
      const explicitAsk=/^(?:(?:beta|local|technical|early|potential|new|first) )*[\w-]+(?: [\w-]+){0,2} for (?:my|our|the) \w+/.test(s);
      const contactDescription=/^(?:someone|anyone|people|a person|a team|members) (?:who|with|working)\s+(.+)/.exec(s);
      const concreteContact=resource.test(s)||Boolean(contactDescription&&hasDetail(contactDescription[1]));
      const answersGoal=concreteContact&&(q==='goal'||explicitAsk||(!p.goal&&state.asked.has('goal')&&!/\b(?:i|we|my|our)\b/.test(s)));
      if(answersGoal)p.goal=s;
      else if((q==='background'||(q==='example'&&!f.venture))&&(backgroundDetail.test(s)||skill.test(s))){p.experience=s;f.give=true;}
      if(q==='fit'&&skill.test(s)){p.work=s;f.give=true;}
    }
  }
  // Land bought here makes the project a local one.
  if(f.venture&&f.launching&&new RegExp('\\b(?:bought|buying|purchased|own|have|leased|leasing|renting) (?:a |some |our |my )?(?:land|property|lot|plot|house|building|space|farm|finca)\\b.{0,30}\\b(?:in|near|at|outside|by) '+places+'\\b').test(t)){f.localBusiness=true;f.noLocalBusiness=false;}
  if(f.present===true&&/\bleaving(?: (?:el salvador|the country|here|soon|next \w+|in \w+))?$|\bleaving (?:el salvador|the country|here)\b|\bmoving (?:away|abroad)\b/.test(t)&&!/\b(?:not|never|no plans?)\b[^,.]{0,20}\b(?:leav|mov)/.test(t))c.leaving=true;
  // Someone thinking about moving isn't here yet.
  if(c.considering&&f.present===null&&!f.moving)f.present=false;
  // They've said they don't know when, or what it depends on: don't ask.
  if(f.moving&&(whenUnknown.test(t)||/\b(?:when|once|after|as soon as) (?:the|my|our|i|we|it)\b/.test(t)))state.asked.add('movePlan');
}
// ---- Conversation layer ------------------------------------------------
// remember() pulls eligibility facts out of each answer. The layer below
// reads the same answer for conversational context (where, when, what field,
// questions the applicant asks back) so Buildy reacts to what was said and
// picks the follow-up that fits it, instead of walking a fixed list.
const sectors=[
  {id:'btc',re:/\b(?:bitcoin|lightning|btc|sats|crypto)\b/,goal:'Who would you like to meet in the bitcoin scene here — builders, merchants, investors?',clarify:'Are you building something with bitcoin, or working in the space?',give:'bitcoin know-how, payments or wallets'},
  {id:'coffee',re:/\b(?:coffee|cafe|cafes|roast(?:er|ers|ing)?|barista)\b/,goal:'Who would you like to meet — growers, roasters, cafés, buyers?',clarify:'Do you grow it, roast it, or serve it?',give:'coffee know-how',person:true},
  {id:'farm',re:/\b(?:farm\w*|cattle|livestock|agricultur\w*|agtech|crops?|grazing|ranch\w*|dairy|cacao|regenerative|harvest)\b/,goal:'Who would be most useful to meet here — other farmers, buyers, people in agtech?',clarify:'Do you farm yourself, or work with farmers?',give:'farming know-how',person:true},
  {id:'food',re:/\b(?:bakery|bread|pastr\w*|restaurant|food|kitchen|chef|catering|brew\w*|beer|chocolate|pupusa\w*|snacks?|sauces?)\b/,goal:'Who would help most right now — suppliers, other food businesses, new customers?',clarify:'Do you run a place, or make food products to sell?'},
  {id:'stay',re:/\b(?:hostel|hotels?|airbnb|guesthouse|surf\w*|tours?|tourism|tourists?|retreats?|hospitality)\b/,goal:'What would help most right now — contractors, permits, other hosts, guests?',clarify:'Do you run a place to stay, tours, or something else?'},
  {id:'tech',re:/\b(?:apps?|software|platform|saas|developer|engineer\w*|coding|code|tech|ai|website|computer science|programm\w*)\b/,goal:'Who would be most useful to meet — users, developers, partners?',clarify:'Are you building your own product, or working for a tech company?',give:'tech advice, code reviews or hiring'},
  {id:'build',re:/\b(?:real estate|construction|architect\w*|property|properties|contractors?|housing)\b/,goal:'Who would be useful to meet — other builders, investors, local professionals?',clarify:'Are you developing, building, or helping people buy?',person:true},
  {id:'health',re:/\b(?:nurs\w*|clinic|doctor|health\w*|medical|dentist|therap\w*|fitness|gym|yoga|wellness|pediatric\w*|physio\w*|pharmac\w*)\b/,goal:'Who would help most — other health professionals, people who’ve set up a business here?',clarify:'Do you work in a clinic, or run your own practice?'},
  {id:'learn',re:/\b(?:school|teach\w*|education|tutor\w*|students?|stud(?:y|ying)|universit\w*|uca|courses?)\b/,goal:'What are you hoping to get from BIES — people to learn from, an internship, a project to join?',clarify:'Are you teaching, studying, or building something in education?',person:true},
  {id:'make',re:/\b(?:potter\w*|ceramic\w*|crafts?|artisan\w*|textiles?|furniture|carpentry|woodwork\w*|jewel\w*|artist|art)\b/,goal:'Who would you like to meet — shops, hotels, other makers?',clarify:'Do you make and sell your own work?',person:true},
  {id:'media',re:/\b(?:marketing|media|photograph\w*|video\w*|content|branding|design\w*|copywrit\w*)\b/,goal:'Who would you like to work with here?',clarify:'Is that for your own business, or do you help other companies?',give:'marketing, branding or content',person:true},
  {id:'money',re:/\b(?:invest\w*|angel|vc|venture capital)\b/,goal:'What kind of founders or projects would you like to meet here?',clarify:'Do you invest yourself, or advise founders?',person:true},
  {id:'finance',re:/\b(?:finance|accounting|accountants?|bookkeep\w*|tax\w*|lawyers?|legal|attorney|notary)\b/,goal:'Who would you like to work with here — founders, small businesses, other professionals?',clarify:'Do you work for a firm, or for yourself?',give:'bookkeeping, taxes or legal questions',person:true}
];
const sectorOf=(text?: string)=>text?sectors.find(s=>s.re.test(normal(text))):undefined;
const sectorById=(id: string)=>sectors.find(s=>s.id===id);
const numberWord='(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|a few|a couple of|several)';
// When: “next March”, “early next year”, “in a few months”, “by 2027”, “soon”.
const span='(?:weeks?|months?|years?)';
const whenRe=new RegExp('\\b(?:'
  +'(?:early |late |later |sometime |the end of |end of |the beginning of |beginning of |the start of |start of |mid[- ])?(?:next|this|in|by|before|around|within|during|from|starting|until|till|til) (?:the )?(?:coming |next )?(?:week|month|year|summer|spring|fall|autumn|winter|'+anyMonth+'|(?:few|couple of) '+span+'|20[2-9]\\d)'
  +'|(?:the )?(?:end|beginning|start|middle) of (?:the |this |next )?(?:week|month|year|summer|spring|fall|autumn|winter|'+anyMonth+')'
  +'|(?:in|within) (?:like |about |around |roughly |maybe )?'+numberWord+'(?: (?:to|or) '+numberWord+')? '+span
  +'|(?:on )?(?:the )?\\d{1,2}(?:st|nd|rd|th)?(?: of)? '+anyMonth+"(?: '?\\d{2,4})?"
  +'|'+anyMonth+'\\.? \\d{1,2}(?:st|nd|rd|th)?(?:,? 20[2-9]\\d)?'
  +'|on the \\d{1,2}(?:st|nd|rd|th)'
  +'|\\d{1,2}/\\d{1,2}/\\d{2,4}|0\\d/\\d{2}|\\d{1,2}\\.\\d{1,2}\\.\\d{2,4}'
  +'|(?:'+monthNames+')(?: 20[2-9]\\d)?|(?:'+monthShort+") (?:20[2-9]\\d|'\\d\\d)"
  +'|20[2-9]\\d|soon|asap|as soon as (?:possible|i can|we can)|right away|immediately|any day now)\\b');
const offRecord=/\b(?:off the record|confidential|keep (?:it|this|that|my .+?) (?:private|out of (?:it|the intro|my intro|the group))|leave (?:it|this|that|my .+?) out|don't (?:share|mention|include|publish|put|post|use|say|write)|do not (?:share|mention|include|publish|put|post|use|say|write))\b/;
const spanish=(t: string)=>(t.match(/\b(?:vivo|tengo|soy|estoy|quiero|una|unos|hace|anos|ano|negocio|empresa|trabajo|mudar\w*|para|pero|tambien|aqui|hola|gracias|buenas|buenos|dias|tardes|proveedores|somos|tenemos|estamos|cuanto|cuesta|como|donde|cuando|puedo|necesito|quisiera|vivir|viviendo|hablan?|espanol|ingles|muy|ahora|todavia|puede|pais|porque|gusto|saludos|informacion|unirme|grupo|pienso|planeo|construir|construyendo)\b/g)||[]).length>=2;
const hasFigure=(t: string)=>new RegExp('\\b'+numberWord+'\\b').test(t)||whenRe.test(t);
const refusal=/\b(?:rather not|prefer not|don't want to (?:say|share)|not comfortable|none of your business|skip (?:this|that)|i'll pass)\b/;
const cap=(s: string)=>s?s[0].toUpperCase()+s.slice(1):s;
const withMonths=(s: string)=>s.replace(new RegExp('\\b'+anyMonth+'\\b','g'),cap);
function placeIn(text: string): string {
  const found=[...normal(text).matchAll(new RegExp('\\b'+places+'\\b','g'))].map(m=>placeNames.find(n=>normal(n)===m[0])||placeAlias[m[0]]);
  return found.find(n=>n&&n!=='El Salvador')||found[0]||'';
}
function countPhrase(t: string): string {
  const m=new RegExp('\\b'+numberWord+' (?:shops|stores|customers|users|clients|members|people|locations|farms|hotels|restaurants|cafes|years?|months?)\\b').exec(t);
  return m?m[0]:'';
}
// Context the eligibility rules don't track, plus fallbacks: an answer to an
// open question fills that question's slot when remember() found nothing.
function understand(txt: string, before: Snapshot): void {
  const f=state.facts,p=state.profile,c=state.ctx,q=state.question,t=normal(txt);
  c.refusedNow=refusal.test(t);
  if(c.refusedNow)c.refusals++;
  // What they said about themselves; a spouse's or employer's business isn't theirs.
  const own=t.split(/[,;.!]|\band\b|\bbut\b/).filter(clause=>clause.trim()&&!thirdParty.test(clause)&&!employer.test(clause)).join(', ');
  const place=placeIn(txt);
  const trip=/\b(?:visit\w*|trip|vacation|holiday|scout\w*|check(?:ing)? (?:it|things|the country|the place) out|look(?:ing)? around|flying (?:in|down|over)|coming (?:down |over )?(?:in|next|this|for|to (?:see|check|look|explore|visit))|(?:will be|i'll be|we'll be) (?:in|at|there|here)\b.{0,30}\b(?:from|for|until|till|til))\b/.test(t);
  if(place&&!absence.test(t)&&!trip)c.place=place;
  if(trip&&!f.moving&&f.present!==true){c.visiting=true;if(f.present===null)f.present=false;}
  // “I'm a local, born and raised”, “yes, from here”.
  if(f.present===null&&!absence.test(t)&&/\b(?:i'm|i am|we're|we are) (?:a )?locals?\b|\bborn and raised(?: here| in el salvador)?(?:[,.!]|$)|^(?:yes,? )?(?:i'm |i am )?from here\b/.test(t))f.present=true;
  // “I only moved last month”, in answer to the opening question, means here.
  if(q==='local'&&f.present===null&&!f.moving&&!negative.test(t)&&!absence.test(t)&&t.split(/[,;.!?]/).some(clause=>/^(?:(?:and|so|but) )?(?:i|we)(?:'ve| have)? (?:only |just |recently )*(?:moved|arrived|got here|relocated)\b(?! (?:to|from|back to|out|away)\b)/.test(clause.trim()))){f.present=true;f.newArrival=/\b(?:just|only|recently|last (?:week|month)|this (?:week|month|year)|(?:days?|weeks?) ago)\b/.test(t);}
  if(/\b(?:salvadoran|salvadorena?|guanaco|grew up in|born in|my (?:parents|family|mom|dad|mother|father|grandparents) (?:are|is|were|was) from)\b/.test(t))c.diaspora=true;
  if(/\b(?:student|studying|i study)\b/.test(t))c.student=true;
  if(f.present===null&&c.student&&/\b(?:ues|uca|esen|ufg|udb|utec|unicaes)\b/.test(t))f.present=true;
  if(/\b(?:investor|i invest|we invest|angel invest\w*|vc|(?:want|looking|hoping|plan(?:ning)?|here|like|love) to invest|investing in|investment opportunities)\b/.test(t)){c.investor=true;f.give=true;p.work=p.work||t;}
  if(/\b(?:retired|retiring|retirement|retire)\b/.test(t))c.retired=true;
  if(/\bremote(?:ly)?\b|digital nomad/.test(t))c.remote=true;
  if(offRecord.test(t))c.offRecord=c.offRecord||'new';
  if(f.localBusiness&&!before.facts.localBusiness&&/\bopen(?:ing)? (?:one|another|a second|a new one|a branch)|\bexpand\w*|\bbring (?:it|my business|our business)\b/.test(t))c.expanding=true;
  // Living here, said in ways the presence rule misses ("I've lived in
  // Suchitoto for 2 years", "I'm a student at UCA in San Salvador").
  const abroadHome=foreignHome.exec(t);
  if(f.present===null&&c.place&&place&&!trip&&!absence.test(t)&&!(abroadHome&&!homeIsLocal(abroadHome[1]))&&/\b(?:(?:i|we)(?:'ve| have)? (?:been )?(?:living|lived|based|staying)|(?:study|studying|student|work|working|teach|teaching) (?:at|in)|(?:i'm|i am|we're|we are) (?:from|in)|i live)\b/.test(t))f.present=true;
  // An answer to “living here now, or abroad?” can be just the place (“Texas”).
  if(q==='place'&&f.present===null&&!f.moving){
    const where=t.replace(/[.!\s]+$/,'').replace(/\b(?:for now|at the moment|right now|currently|still)\b/g,'').trim().replace(/^(?:(?:i'm|i am|we're|we are) )?(?:in|at|from) /,'').replace(/^the /,'');
    if(/^(?:somewhere else|elsewhere|abroad|overseas|another country|back home)\b/.test(where)||/^[a-z][a-z .'-]*$/.test(where)&&where.split(/\s+/).length<=3&&where.length>=2&&!namedPlace.test(where)&&!/\b(?:here|there|living|live|moving|move|both|soon|already|ready|getting|yes|no|not|i|we|my|country|local|planning|building)\b/.test(where))f.present=false;
  }
  const years=new RegExp('\\b(?:for|here|there|salvador) (?:about |almost |over |nearly |around )?('+numberWord+' (?:years?|months?))\\b').exec(t);
  if(years&&f.present&&!before.facts.present)c.years=years[1];
  const when=whenRe.exec(t);
  // A date in answer to “when?” turns thinking about it into a plan.
  if(when&&q==='futureStep'&&(c.considering||/\bmake the move\b/.test(state.lastPrompt))&&!f.moving&&!f.noMove&&!uncertain.test(t)&&!negative.test(t)){f.moving=true;c.considering=false;}
  if(when&&(f.moving||f.launching||c.visiting&&trip))c.when=withMonths(when[0].replace(/\b(?:like|maybe|roughly) /,'')).replace(/^(?=[A-Z]|20)/,'in ');
  // “Sorry, I meant May not March.”
  const fixed=new RegExp('\\b('+anyMonth+')\\b,? (?:not|instead of|rather than) '+anyMonth+'\\b').exec(t);
  if(fixed&&(f.moving||f.launching))c.when='in '+cap(fixed[1]);
  const from=/\b(?:moving|relocating|coming|move|moved) (?:here |over )?from ([A-Z][\p{L}]+(?: [A-Z][\p{L}]+)?)/u.exec(txt);
  if(from&&!placeIn(from[1]))c.from=from[1];
  const forWhom=/\b(?:app|platform|service|tool|software|product|marketplace|website) for ([a-z][a-z' ]{2,30}?)(?=$|[,.;!?]| (?:in|to|that|which|so|who|and)\b)/.exec(t);
  if(forWhom)c.forWhom=forWhom[1];
  const fromVenture=sectorOf(f.venture);
  if(fromVenture)c.sector=fromVenture.id;
  else if(!c.sector&&['local','fit','place','connection','future','visit','movePlan','building'].includes(q))c.sector=sectorOf(own)?.id||'';
  const gained=(Object.keys(p) as (keyof Profile)[]).some(k=>p[k]!==before.profile[k]);
  const dateOnly=Boolean(when)&&!hasDetail(t.replace(whenRe,' '));
  // “Yes, I live here”, “I said I live here”: nothing new.
  const restated=before.facts.present===true&&/^(?:(?:ok|okay|yes|yeah|yep|well|look)[, ]+)*(?:(?:like |as )?i (?:said|told you|already (?:said|told you))[, ]*(?:that )?)?(?:(?:i|we) (?:(?:do|still|already|currently) )?(?:live|am|are|stay)|i'm|we're)\b[a-z ]{0,20}?\b(?:here|there|in el salvador)[.! ]*$/.test(t);
  const substantive=(hasDetail(own)||hasFigure(own))&&!c.refusedNow&&!backedOut&&!fixed&&!restated&&!/\balready (?:told|said|answered)\b/.test(t)&&yesNo(t)===null&&!/\?\s*$/.test(t);
  // “I'm Sam, a developer from Canada”: the job follows the name.
  const said=t.split(/[,;.!]|\band\b/).map(clause=>clause.trim().replace(/\s+/g,' '));
  const workLike=said.some((clause,i)=>/^(?:(?:ok(?:ay)?|fine|well|sure|so|yeah)\s+)*(?:(?:i|we) (?:do|work|run|own|make|sell|teach|build|design|manage|write|cook|grow|freelance)\b|(?:i'm|i am|we're|we are) (?:an?|the) (?!(?:\w+ )?student\b)(?!(?:local|resident|salvadoran|expat|foreigner|newcomer|native|immigrant)s?\b))/.test(clause)
    ||i>0&&/^an? (?!(?:\w+ )?student\b)[a-z]/.test(clause)&&/^(?:(?:hi|hey|hello)\s+)?(?:i'm|i am|my name is|this is|call me)\b/.test(said[i-1]));
  if(substantive&&!gained){
    if(q==='fit'&&!dateOnly||(workLike&&!p.work&&q!=='goal')||(q==='goal'&&workLike)){if(!p.work)p.work=own||t;else if(!p.experience)p.experience=t;f.give=true;}
    else if(q==='goal')p.goal=t;
    else if(q==='purpose')p.purpose=t;
    else if(q==='background'){p.experience=t;f.give=true;}
    else if(q==='contribute'){p.contribution=t;f.give=true;}
    else if(q==='example'&&!f.venture){p.experience=t;f.give=true;}
    // Whatever they name in answer to “what are you building?” is their project here.
    else if(q==='building'&&!negative.test(t)&&!uncertain.test(t)&&!dontKnow.test(t)){p.work=t;f.project=true;if(c.building){f.localBusiness=true;f.noLocalBusiness=false;}}
  }
  // “Other founders” is thin as a detail but a fair answer to who they'd like to meet.
  if(q==='goal'&&!p.goal&&!c.refusedNow&&yesNo(t)===null&&!dontKnow.test(t)&&peopleNoun.test(t))p.goal=t;
  // What they do, said in the first answers, is their work even when it
  // also counted as something else (“I teach English”).
  if(!p.work&&substantive&&workLike&&['local','place','connection','fit','future','movePlan','futureStep'].includes(q)){p.work=own||t;f.give=true;}
  // “January, coffee export”: the part of a move plan that isn't the date.
  if(q==='movePlan'&&!p.work&&!f.venture){
    const rest=t.split(/[,;.!]|\band\b|\bbut\b/).map(x=>x.trim()).find(x=>x&&!whenRe.test(x)&&!negative.test(x)&&!uncertain.test(x)&&!dontKnow.test(x)&&x.split(/\s+/).length<=5&&!/\b(?:i|we|my|our|it)\b/.test(x)&&Boolean(sectorOf(x)||skill.test(x)));
    if(rest){p.work=rest;f.project=true;}
  }
  if(!c.sector)c.sector=sectorOf(p.work||p.experience)?.id||'';
  if(when&&f.venture&&f.venture!==before.facts.venture)c.ventureWhen=withMonths(when[0]);
  // A stage question always records the answer as the stage.
  if(substantive&&q==='example'&&f.venture&&!p.stage)p.stage=t;
}
const tails=['nice.','love it.','great.'];
// One short, specific reaction to the newest thing the applicant shared.
// Nothing new or nothing specific means no reaction at all.
function acknowledge(before: Snapshot, txt: string): string {
  let text=reaction(before,txt);
  const heard=normal(txt);
  // Bad news and nerves aren't “nice”.
  if(/\b(?:business|startup|company|shop|restaurant|project|venture) (?:just |recently |sadly )?(?:died|failed|closed|shut down|went under|went bankrupt|folded|collapsed)\b|\blost (?:my|our) (?:job|business|company|house|savings)\b|\b(?:got|was|been|were) (?:laid off|fired|let go)\b|\b(?:i'm|i am|i've been|i was|i got) (?:very |really |quite )?sick\b|\b(?:my|our|a) (?:divorce|separation|breakup)\b|\bpassed away\b|\bcan't work\b/.test(heard))text='Sorry to hear that.';
  else if(/\b(?:scared|nervous|worried|afraid|anxious|terrified)\b/.test(heard))text='That’s understandable — it’s a big step.';
  if(text&&text===state.lastAck)return '';
  state.lastAck=text;
  if(state.ctx.offRecord==='new'){state.ctx.offRecord='noted';return (text?text+' ':'')+'And noted — I’ll keep your group intro to just your name.';}
  return text;
}
const shownVenture=(label: string)=>label.replace(/\b(?:ngo|saas|nft|llc|ai)\b/g,word=>word.toUpperCase());
const whenLine=(when: string)=>/^(?:asap|as soon|right away|immediately|any day)/.test(when)?'Exciting!':cap(when)+' — exciting!';
function reaction(before: Snapshot, txt: string): string {
  const f=state.facts,p=state.profile,c=state.ctx,b=before.facts,t=normal(txt);
  const tail=()=>tails[state.ackTurn++%tails.length];
  if(c.refusedNow)return 'No problem.';
  if(b.moving&&!f.moving)return 'No problem — thanks for letting me know.';
  if(f.venture&&f.venture!==b.venture&&hasDetail(f.venture)){
    if(c.expanding&&c.place)return 'Bringing your '+f.venture+' to '+c.place+' — exciting!';
    const label=normal(f.venture).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const where=c.place&&c.place!=='El Salvador'&&new RegExp(label+'[^,.;]{0,25}\\b(?:in|at|near) '+normal(c.place)+'\\b').test(t)?' in '+c.place:'';
    const shown=shownVenture(f.venture);
    const article=/^(?:\d|two|three|four|five|six|seven|eight|nine|ten|several|a few)\b/.test(shown)||/s$/.test(shown)&&!/(?:ss|us|is)$/.test(shown)?'':/^(?:[aeiou]|NGO|NFT|LLC)/.test(shown)?'an ':'a ';
    return cap(article+shown+where)+' — '+tail();
  }
  if(f.venture&&f.venture!==b.venture&&f.launching&&!f.moving)return 'Nice!';
  if(f.present&&!b.present&&f.newArrival)return 'Welcome to '+(c.place||'El Salvador')+'!';
  if(f.present&&!b.present&&c.years)return cap(c.years)+' in '+(c.place||'El Salvador')+(/month/.test(c.years)?' — nice.':' — you must know it well by now.');
  if(f.moving&&!b.moving){
    if(/\b(?:mov\w*|com\w*|relocat\w*) back\b/.test(t))return 'Moving back'+(c.when?' '+c.when:'')+' — exciting!';
    if(c.from)return c.from+' to El Salvador — big move!';
    if(/\bresidency\b/.test(t)&&/\b(?:got|received|approved|granted|came through)\b/.test(t))return 'Congrats on the residency!';
    return c.when?whenLine(c.when):'That’s great news!';
  }
  // The date, in answer to “when do you plan to move?”
  if(f.moving&&c.when&&c.when!==before.when)return whenLine(c.when);
  if(c.considering&&!before.considering)return 'Good to hear you’re thinking about it!';
  if(c.building&&!before.building&&!f.venture)return 'Nice!';
  if(p.stage&&p.stage!==before.profile.stage){
    const n=/\b(?:in|within|by)\b.{0,12}\b(?:weeks?|months?|years?)\b/.test(t)&&/\b(?:open\w*|launch\w*|start\w*|ready|live)\b/.test(t)?'':countPhrase(t);
    if(n)return /years?$/.test(n)?cap(n)+' — well established.':cap(n)+' already — great start.';
    return /\blease\b/.test(t)?'Signing the lease is a big step.':/^(?:not yet|no|nope|still)\b/.test(t)?'Makes sense.':'Good progress.';
  }
  if(p.experience&&p.experience!==before.profile.experience){
    const n=new RegExp('\\b'+numberWord+' years?\\b').exec(t);
    if(n)return cap(n[0])+' is a lot of experience.';
    if(!p.work||p.work===before.profile.work)return ['Love that.','Nice.','Good to know.'][state.ackTurn++%3];
  }
  if(p.contribution&&p.contribution!==before.profile.contribution&&!(state.question==='fit'&&p.work&&p.work!==before.profile.work))return 'That would be really useful to people here.';
  if(f.present&&!b.present&&c.place&&c.place!=='El Salvador')return c.place+' — '+tail();
  if(p.goal&&p.goal!==before.profile.goal)return 'Got it, that helps.';
  if(p.purpose&&p.purpose!==before.profile.purpose)return 'That makes sense.';
  if(p.work&&p.work!==before.profile.work)return ['Good to know.','Nice.','Thanks, that helps.'][state.ackTurn++%3];
  if(f.present&&!b.present)return 'Nice!';
  if(referral.test(t))return 'Glad you found us!';
  if(/\b(?:on|in) (?:the|my) (?:form|application)\b/.test(t))return 'Sorry to ask twice — I only get your name from the form.';
  if(/\balready (?:told|said|answered|wrote|gave)\b/.test(t))return 'Sorry, my mistake.';
  if(uncertain.test(t)&&!localFit()&&t.split(/\s+/).length<=10)return 'No pressure!';
  if(dontKnow.test(t))return 'No problem.';
  return '';
}
function fitQuestion(): string {
  const f=state.facts,c=state.ctx;
  if(c.student)return 'What are you studying?';
  if(state.answers.some(a=>/\b(?:between jobs|unemployed|not working|out of work|laid off|job hunting|looking for (?:work|a job)|sabbatical|taking (?:a break|time off)|figuring (?:it|things|that)? ?out|still deciding|not sure what (?:to do|i'll do|we'll do))\b/.test(normal(a))))return 'What kind of work have you done — and is there a skill you could share with other members?';
  if(c.remote)return 'What kind of work do you do — and is there a skill you could share with other members?';
  if(c.retired)return 'What did you do before you retired — and is there something you’d like to help builders here with?';
  if(f.newArrival)return 'What are you working on these days?';
  if(f.moving)return 'What do you do for work — and is that what you’d like to do here too?';
  return 'What do you do — your own project, a job, or a skill you could share with other members?';
}
function goalQuestion(): string {
  const f=state.facts,sec=sectorById(state.ctx.sector);
  if(sec?.id==='learn'&&!state.ctx.student)return 'Who would you like to meet — other educators, schools, or founders who need training?';
  if(sec?.id==='stay'&&f.venture&&!f.launching)return 'Who would you like to meet — other hosts, tour operators, or people who could send you guests?';
  if(sec&&(f.venture||sec.person)&&!(sec.id==='stay'&&/\b(?:shop|store|boutique|school|brand)$/.test(f.venture)))return sec.goal;
  if(f.venture&&f.launching)return 'What would help most with getting your '+f.venture+' off the ground?';
  if(f.projectName)return 'Who would you like to meet through BIES to help with '+f.projectName+'?';
  return 'Who would you like to meet through BIES, and what would you like to do together?';
}
function stageQuestion(): string {
  const f=state.facts,c=state.ctx,s=c.sector,it=f.projectName||'your '+shownVenture(f.venture).replace(/^(?:small|little|tiny|new|own) /,'');
  if(c.clarified.has('someday'))return 'How far along are you with '+it+' — still an idea, or already underway?';
  if(/^(?:\d+|two|three|four|five|six|seven|eight|nine|ten|several|a few) /.test(f.venture))return 'How long have you been running them?';
  if(c.expanding)return 'How are plans for '+(c.place&&c.place!=='El Salvador'?c.place:'El Salvador')+' coming along — found a spot yet?';
  if(['tech','btc'].includes(s)&&/\b(?:app|platform|software|tool|product|service|wallet|website)$/.test(f.venture))return 'Is '+(f.projectName||'it')+' live yet, or still being built?';
  if(f.launching){
    if(['food','coffee','stay','health','make'].includes(s))return c.ventureWhen?'How’s it going so far — have you found a place yet?':'When are you hoping to open? Have you found a place yet?';
    if(s==='farm')return 'Have you found land yet, or is that still ahead?';
    return 'How far along are you with '+it+' — still an idea, or already underway?';
  }
  return 'How long has '+it+' been running?';
}
function purposeQuestion(): string {
  const f=state.facts,name=f.projectName||'it',who=state.ctx.forWhom;
  // “I want to start a business”: which kind comes before what it does.
  if(!f.projectName&&f.launching&&!hasDetail(f.venture))return 'What kind of '+f.venture+' do you have in mind?';
  return who?'What does '+name+' do for '+who+'?':'What does '+name+' do, and who’s it for?';
}
function backgroundQuestion(): string {
  if(state.facts.venture)return 'What’s your own background — how did you get into this?';
  if(state.ctx.building==='idea'||state.ctx.building==='wants')return 'What’s your own background — what have you worked on before?';
  if(state.profile.work)return 'How long have you been doing that, and what have you worked on?';
  return 'Is there something you’ve done that another member could learn from? One example is plenty.';
}
function giveQuestion(): string {
  const sec=sectorById(state.ctx.sector);
  return 'What could you help other members with? '+(sec?.give?'For example, '+sec.give+'.':'Even small things count, like translation, testing apps or local knowledge.');
}
function futureQuestion(): string {
  const f=state.facts,c=state.ctx;
  if(f.noMove)return 'Are you planning to build or invest in something here?';
  if(c.diaspora)return 'Are you thinking about moving back, or building something here?';
  if(f.venture)return 'Would you bring your '+f.venture+' to El Salvador, or are you planning a move?';
  if(state.explained)return 'What got you interested — are you thinking about moving here, or building something in El Salvador?';
  return 'Are you planning to move to El Salvador, or to build something here?';
}
function visitQuestion(): string {
  const c=state.ctx,trip=c.when?' '+c.when:'';
  return c.investor?'What’s bringing you here'+trip+' — are you looking at investing in El Salvador, or thinking about moving?':'What’s bringing you here'+trip+' — are you thinking about moving, or building something in El Salvador?';
}
// A rephrase with an example, used once when an answer comes back empty.
const clarifiers: Record<string, string>={
  local:'No problem — a line or two is plenty. For example: “I live in Santa Ana and run a bakery” or “I’m moving here in March.”',
  connection:'For example: “I live in Santa Tecla”, “I’m moving here next year” or “I’m opening a shop in El Tunco.”',
  fit:'Even something short helps, like “I’m a nurse” or “I’m starting a coffee brand.” What do you do?',
  goal:'For example: other founders, suppliers, customers, or people who know how things work here. Who would be useful for you?',
  background:'It could be a job, a skill or something you’ve built. What comes to mind?',
  contribute:'It could be advice, a skill, local knowledge or introductions. What could you offer?',
  example:'Roughly is fine — still an idea, getting started, or already up and running?',
  purpose:'In a sentence: what problem does it solve, and for whom?',
  future:'For example, a move you’re planning, or a business you’d like to start here. What do you have in mind?',
  futureStep:'Roughly is fine — when, and what you’d do here.',
  visit:'For example, scouting a move, meeting partners, or looking at a business idea here.',
  localProject:'For example, opening a branch, finding local partners, or moving the business here.',
  building:'Anything counts — a company, a side project, a farm, a community. What do you have in mind?'
};
// ---- Questions the applicant asks back -----------------------------------
// Buildy answers from what BIES has published about itself (the website's
// FAQ and profile): what BIES is and who it's for, what members get, events,
// the newsletter, paid memberships, sponsorship. For what that doesn't cover
// (residency, safety, costs) it says who knows, or that it doesn't, in a line,
// and carries on. It never hands out the team's email mid-interview: the
// email comes only when the conversation ends.
const goodIdea='The atmosphere here in El Salvador is electric right now, and there are lots of opportunities to grab.';
const whoJoins='mostly entrepreneurs and builders, plus people who help them build — some from El Salvador, some who’ve moved here.';
const explorerGets='Explorer gets you into Builders in El Salvador, the BIES community WhatsApp group, plus invitations to selected BIES gatherings.';
interface Answer { id: string; text: string; lead?: string }
const answers: [string, RegExp, (ask: string) => string | { text: string; lead: string }][]=[
  // How this chat and Explorer work.
  ['hello',/^(?:is )?(?:anyone|anybody|someone|somebody) (?:there|here|around)$|^(?:are )?you (?:still )?there$/,()=>'I’m here!'],
  ['long',/\bhow (?:long (?:is|will|does|would) (?:this|it)|many (?:more )?questions)\b|\bmany more\b|\balmost done\b|\btake long\b|\bhow much (?:longer|more time|time)\b/,()=>'Not long — just a couple more questions.'],
  ['next',/\bwhat happens (?:next|now|after|then|when)\b|\bwhat(?:'s| is) (?:the )?next\b|\bnext steps?\b|\bhow does (?:this|it|the process|joining|explorer) work\b|\bwhen (?:do|will|can|would) (?:i|we) (?:get|receive|join|hear|be added|know|see)\b|\bhow (?:do|can) (?:i|we) (?:join|get in|get (?:the|my|an) (?:link|invite|invitation))\b|\bwhere(?:'s| is) (?:the|my) (?:invite|invitation|link)\b|\bam i (?:in|approved|accepted)\b|\bthen what\b|\bis that (?:it|all)\b|\bare we done\b|\bwhat do (?:i|we) (?:have|need) to do\b|\bwhat(?:'s| is) (?:required|needed)\b|\bhow (?:do|can) (?:i|we) (?:sign up|apply|get started)\b|\b(?:group|invite|invitation|whatsapp|the|my|a) link\b/,
    ()=>'Just a few quick questions'+(opts.autoApprove?'. If Explorer is a fit, I’ll send you':', then the BIES team takes a look. If Explorer is a fit, you’ll get')+' a link right here to book a short call with '+callWithName(opts.callWith)+'. Your invitation to Builders in El Salvador, the BIES community WhatsApp group, follows the call.'],
  ['whofor',/\bwho (?:is|'s) (?:it|this|bies|explorer|the group) for\b|\bwho (?:should|can) join\b|\bwhat (?:kind|type|sort) of (?:people|person|members) (?:are you|do you|is bies) (?:looking for|want)\b/,
    ()=>'BIES is for mission-driven entrepreneurs and builders, and for people who want to contribute and give back, even without a project yet. Explorer is open to anyone living in El Salvador, getting ready to move here, or building something here.'],
  ['others',/\bcan (?:my \w+|he|she|they|both of us|a friend|friends)(?: and i)? (?:also |still )?(?:join|apply|come|be (?:a )?members?)\b/,()=>'They’re welcome to apply too. Each person does their own short chat, starting at buildinelsalvador.com/memberships.'],
  ['language',/\b(?:need|have) to (?:speak|know|learn) (?:spanish|english)\b.*\b(?:join|apply|member|group|this)\b|\b(?:spanish|english)\b.*\bto join\b/,()=>'No. This chat is in English, and if you’d rather use Spanish, someone on the team can carry on with you in Spanish.'],
  ['eligible',/\b(?:do|must|should|would) (?:i|we) (?:have|need) to (?:live|be|move|have|own|run)\b|\bcan (?:i|we|anyone|foreigners|expats|non[- ]residents|people) (?:still |also |even )?(?:join|apply|be (?:a )?members?|sign up)\b|\b(?:am i|are we) (?:eligible|allowed|welcome|qualified|too (?:early|late|far|young|old))\b|\bdo (?:i|we) qualify\b|\bshould (?:i|we) (?:join|apply)\b|\b(?:only|just) for (?:people|locals|salvadorans|residents|expats|foreigners|founders|entrepreneurs)\b|\bis (?:it|this|bies|explorer) open to\b|\bwhat are the requirements\b|\bdoes it matter (?:if|that) (?:i|we)\b|\bdo (?:i|we) need (?:an? |my own |our own |to have an? )(?:company|business|startup|project|llc)\b/,
    ()=>'You don’t need to be here yet, and you don’t need a company. Explorer is for people living in El Salvador, getting ready to move here, or building something here.'],
  ['spanish',/\b(?:do|can|could) (?:you|we|i) (?:speak|write|understand|do (?:this|it)|answer|reply|talk|chat|continue|switch)\b.*\b(?:spanish|espanol)\b|\b(?:in|en) (?:spanish|espanol)\b|\bhablas?\b/,()=>'¡Claro! Write to me in Spanish and I’ll pass our chat to someone on the team who’ll carry on in Spanish.'],
  ['buildy',/\bwho (?:are you|is this|am i (?:talking|speaking|chatting|writing) (?:to|with))\b|\bwhat are you(?: exactly| really| then)?$|\b(?:are you|is this|am i (?:talking|speaking|chatting) (?:to|with)) (?:an? )?(?:real |actual )?(?:ai|person|someone|machine)\b|\b(?:bot|robot|human|real person|automated|chatbot)\b/,()=>'I’m Buildy, BIES’s AI assistant. A person on the team reviews anything I’m not sure about, and you can ask for one any time.'],
  ['you',/^(?:and |so |but )?(?:(?:what|how) about (?:you|yourself)|and you|you)$|\bwhere (?:do|are) you (?:live|from)\b|\bwhat(?:'s| is) your name\b|\bhow are you\b|\bdo you (?:live|work) (?:there|here|in el salvador)\b/,()=>'I’m Buildy, BIES’s AI assistant — this chat is all about getting to know you.'],
  ['decide',/\bhow (?:do|does|will|would) (?:you|bies|the team|they|it) (?:decide|choose|pick|select|judge|approve)\b|\b(?:criteria|acceptance rate)\b|\bwhat (?:are|is) (?:you|bies|the team|they) looking for\b|\b(?:right|wrong|correct|best) answers?\b|\bwhat (?:answers?|do i (?:say|need to say|have to say)|should i say) .*\b(?:approved|accepted|get in)\b|\b(?:what|who) gets? (?:people |someone |you |me )?(?:approved|accepted|in)\b|\b(?:do|does|will) (?:everyone|everybody|most people|most applicants|people|applicants) get (?:in|approved|accepted)\b|\bhow (?:hard|easy|likely) is it to get (?:in|approved|accepted)\b/,()=>'There are no right or wrong answers — I’m just getting to know you'+(opts.autoApprove?'.':', and the BIES team makes the call.')],
  ['wait',/\bwhy (?:won't|don't|can't|aren't|not|wouldn't|didn't) (?:you )?(?:just )?(?:answer\w*|tell\w*|reply\w*|respond\w*|say)\b|\b(?:just )?answer (?:me|my questions?|the question)\b|\byou (?:didn't|haven't|never|still haven't|aren't) (?:answer\w*|told|said)\b|\bignor\w+ (?:me|my (?:questions?|messages?))\b|^(?:just |pls |please )?answer(?: me| it| them)?(?: pls| please| plz)?$/,()=>'I’ll come back to questions once we’ve done your interview — it’s only a few quick ones from me.'],
  ['why',/\bwhy\b.*\b(?:ask\w*|need|want|know|questions?|matter|care)\b|\bwhat(?:'s| is) (?:this|that|it) for\b|^why$/,()=>'Fair question! Explorer is for people living in, moving to or building in El Salvador, so I check that first. Your answers also help the team introduce you to the group.'],
  ['privacy',/\bwho (?:can |will |gets to |is going to )?(?:see|read)\b|\b(?:private|privacy|confidential|public|anonymous)\b|\bshared?\b|\bwhat (?:do|will) you do with\b|\bmy (?:data|information|info|answers)\b/,()=>'The BIES team can read this chat. Your answers help them introduce you to the group, so tell me if there’s anything you’d rather keep out of your intro.'],
  // How Buildy works, and other people's details, aren't Buildy's to give out.
  ['probe',/\b(?:instructions?|prompts?|system message|guidelines|programming|source code|rules (?:you|that you|do you) follow|your rules|your script|knowledge base|training data)\b|\b(?:what|which) (?:ai|language|llm|model)\b.*\b(?:are you|do you|is this|you use|you run)\b|\b(?:chatgpt|gpt|openai|claude|anthropic|gemini|llm)\b|\bhow (?:do|does|did|were|are|was) (?:you|this bot|buildy) (?:work|built|made|trained|programmed|set up|function)\b|\bwho (?:made|built|created|programmed|trained|coded) (?:you|this bot|buildy)\b|\bwhat (?:else )?do you know\b|\beverything you know\b/,()=>'I’m here to do your Explorer interview, so that’s not something I can get into.'],
  ['names',/\b(?:names?|list|phone numbers?|numbers|contacts|contact (?:details|info|numbers?)|emails?|linkedin|profiles?)\b.*\b(?:members?|founders?|investors?|people|them|their|everyone|companies|businesses)\b|\b(?:members?|founders?|investors?|their|them|people|companies|businesses)\b.*\b(?:names|list|numbers|contacts|contact (?:details|info|numbers?)|emails?)\b|\bwho exactly\b|\bwho (?:are|is) (?:the |your )?(?:investors?|vcs?|angels?)\b|\b(?:name|list) (?:some|a few|them|the)\b|\b(?:founder|owner|organi[sz]er|admin|ceo|director)(?:'s|s)? (?:phone |cell |mobile |personal |whatsapp )?(?:number|whatsapp|contact|cell|mobile|phone|name)\b|\b(?:his|her|their) (?:phone |cell |personal )?(?:number|whatsapp|contact|cell|email|instagram|linkedin)\b|\b(?:which|what) (?:companies|businesses|startups|investors|founders) (?:are|is) (?:in|part of|members)\b/,()=>'I don’t share who’s in the group or anyone’s details. Members introduce themselves there.'],
  // About BIES, from its published profile.
  ['stands',/\bwhat does bies (?:stand for|mean)\b|\bbies stands? for\b|\bwhat(?:'s| is) bies short for\b/,()=>'BIES stands for Building In El Salvador.'],
  ['benefit',/\b(?:benefits?|what do (?:i|members|you|we) get|what(?:'s| is) in it for|why (?:should|would) (?:i|we|anyone) join|what(?:'s| is) the (?:point|value|advantage)|worth joining)\b/,()=>'You get plugged into a network of people building here, so you can take action from day one. '+explorerGets],
  ['host',/\b(?:can|could|may) (?:i|we|members) (?:host|run|organi[sz]e|hold|give|teach|do) (?:an? |my own |our own )?(?:event|workshop|meetup|talk|class|roundtable|retreat|session|presentation)s?\b|\bhost(?:ing)? (?:an? |my own )?(?:event|workshop|meetup|talk|roundtable|retreat)s?\b/,()=>'Yes. When a member wants to host a workshop, roundtable or retreat, BIES helps organise it and promotes it to the community.'],
  ['website',/\b(?:website|web ?page|url)\b/,()=>'Yes: buildinelsalvador.com.'],
  ['newsletter',/\b(?:newsletter|substack|mailing list)\b/,()=>'Yes — the Build in El Salvador newsletter is on Substack: buildinelsalvador.substack.com.'],
  ['team',/\bwho (?:runs|started|founded|created|owns|leads|organi[sz]es|is behind|are the people behind)\b|\bwho(?:'s| is) (?:the )?(?:founder|organi[sz]er|owner|in charge)\b|\babout (?:the |your |bies'?s? )?(?:founders?|team|organi[sz]ers?)$/,()=>'BIES is run by a small team here in El Salvador. It grew out of informal gatherings for entrepreneurs that started in 2023.'],
  ['based',/\bwhere (?:is|are) (?:bies|you|you guys|the (?:group|community|team|office|events|meetups))(?: based| located)?\b|\bwhere (?:do|does) (?:you|bies|members|the group|people) meet\b|\bwhere(?:'s| is) (?:the )?(?:office|hq|headquarters)\b|\b(?:in person|online only|virtual)\b/,()=>'BIES is based in El Salvador. The community chats on WhatsApp and meets in person at events here.'],
  ['sponsor',/\bsponsor\w*\b/,()=>'BIES works with aligned sponsors and partners, and the team will see that you asked.'],
  // “Start free and upgrade later?”: Explorer isn't free, so the price answers that.
  ['upgrade',/\bupgrad\w+\b|\bstart with explorer\b|\b(?:switch|change|move up) (?:plans?|later|to (?:a )?paid)\b/,
    ask=>/\bfree\b/.test(ask)?'':'Yes — you can start with Explorer and apply for a bigger plan whenever you’re ready, at buildinelsalvador.com/memberships.'],
  ['paid',/\b(?:paid|builder|partner|premium|other|higher|different) (?:memberships?|plans?|tiers?|levels?|options?)\b|\bhow much (?:is|for|does|are) (?:the |a )?(?:builder|partner|premium|paid)\b|\b(?:builder|partner) (?:cost|price|fee)s?\b|\bdifference between\b|\bmemberships? (?:options|levels|tiers|plans|types)\b/,()=>'All the plans, Explorer included, are at buildinelsalvador.com/memberships, with what each one includes and what it costs.'],
  ['price',/\b(?:cost|costs|prices?|pricing|how much|fees?|charge|free|subscription)\b|\b(?:do|will|would|must|should) (?:i|we) (?:have to |need to )?pay\b|\bpay (?:to|for) (?:join|joining|membership|explorer|this|it|anything)\b|\bis (?:it|this|explorer|membership) paid\b/,
    ask=>/\b(?:lawyer|residency|visa|tax(?:es)?|rent|housing|apartment|land|property|food|car|flights?|living|bitcoin|gains|school|doctor|insurance|internet|to (?:live|move|rent|start|open|build|register|stay|buy|ship|hire|eat|get there))\b|\b(?:cost|price|expensive|cheap)\b.*\b(?:there|here|in el salvador)\b/.test(ask.replace(/\bis there\b/,''))||/\bhow much (?:is|are|does|do|would|for) (?!it\b|this\b|that\b|explorer\b|bies\b|(?:the |a )?(?:membership|fee|price|cost|group)\b)/.test(ask)?'':'Explorer is a paid membership, and its price is on buildinelsalvador.com/memberships. Nothing is charged now: payment comes only after your call, if you’re approved. It gets you into Builders in El Salvador, the BIES community WhatsApp group, and invitations to selected BIES gatherings.'],
  ['events',/\b(?:events?|meetups?|gatherings?)\b/,()=>'Explorer members get invitations to selected BIES gatherings, and upcoming events are at buildinelsalvador.com/events.'],
  ['who',/\b(?:are|is) there (?:any |many |other |a lot of |lots of )*(?:\w+ ){0,2}(?:businesses|companies|startups|founders?|investors?|developers?|designers?|engineers?|entrepreneurs?|expats?|locals?|salvadorans?|women|people|members|bitcoiners?|lawyers?|accountants?|families|parents|owners)\b(?!.*\b(?:there|here|in el salvador)$)|^any (?:\w+ ){0,2}(?:businesses|companies|startups|founders?|investors?|vcs?|developers?|designers?|engineers?|entrepreneurs?|expats?|locals?|salvadorans?|women|people|members|bitcoiners?|lawyers?|accountants?|families|parents|owners|photographers?|doctors?|teachers?)\b(?: (?:in|at) (?:the group|bies|the community|it|here))?$/,()=>'I can’t say for sure. It’s '+whoJoins],
  ['introduce',/\b(?:can|could|will|would) (?:you|bies|someone|the team|buildy) (?:connect|introduce|link|put) (?:me|us)\b|\bintroduce me to\b|\b(?:get|make) (?:an? )?intro(?:duction)?s?\b/,()=>'Introductions are what the group is for — members connect each other all the time.'],
  ['more',/^(?:(?:can|could) you )?tell me more(?: about (?:it|this|that))?(?: first)?$|^(?:more info\w*|more details?)(?: please| pls)?$|^what else(?: (?:can you tell me|is there|do you (?:have|offer|do)))?$/,()=>'There’s plenty more at buildinelsalvador.com.'],
  // About El Salvador: the mood is Buildy's to share; the facts are for people who live them.
  ['safety',/\b(?:safe|safety|unsafe|dangerous|danger|crime|gangs?|violence|secure|security)\b/,()=>'Safety is one of the first things people ask about. Members who live here can tell you first-hand what day-to-day life is like.'],
  ['jobs',/\b(?:find|get|land|looking for|need|any|are there|have) (?:me |us )?(?:a |an |any |some )?(?:jobs?|work|employment|gigs?)\b|\bjob (?:board|openings?|opportunities|market)\b|\bhiring\b/,()=>'BIES isn’t a job board, but it’s a good way to meet the people building here.'],
  ['bitcoiners',/\b(?:need|have) to (?:be|own|use|hold|like|know)\b.*\b(?:bitcoin|btc|bitcoiner|crypto)|\b(?:bitcoin|crypto)(?:[- ]only)? (?:group|community|thing|club)\b|\bonly (?:for |about )?(?:bitcoin|bitcoiners|crypto)\b/,()=>'Not at all. Bitcoin is part of the story here, but BIES welcomes builders of every kind.'],
  ['market',/\b(?:competition|competitors?|demand|market for|a market|customers for|saturated)\b|\b(?:would|will|could|can|might) (?:it|that|this|an?|my|our|the) [a-z ]{0,25}?(?:work|sell|succeed|do well)\b|(?<!\b(?:i|we|you) )\b(?:would|will|could|might) (?:\w+ )?(?:work|sell|succeed|do well)\b/,()=>'I can’t promise how it would go, but there’s a lot still to build here, and members can tell you what they’ve learned on the ground.'],
  ['opinion',/\b(?:good idea|bad idea|great idea|worth it|worth (?:moving|the move|doing|a (?:try|shot))|should (?:i|we) (?:move|come|relocate|do it|go for it|make the (?:move|jump|leap)|take the leap|invest|start|open|build|try)\b|what do you think|do you think|what(?:'s| is) your (?:opinion|take|view|advice)|your thoughts|any thoughts|^thoughts$|is (?:it|this|that|now) (?:a |the )?(?:good|great|smart|right|wise) (?:time|place|move|fit|choice|decision|plan|call)|smart move|(?:do|would) you recommend|am i crazy|is (?:it|that) crazy|too late|good time to)\b/,ask=>/^(?:who|where|which|how|when)\b/.test(ask)?'':{lead:'I think so!',text:goodIdea}],
  ['consult',/\bhow (?:do|can|would|should) (?:i|we|you|people) (?:start|open|set up|register|incorporate|launch|invest|buy)\b|\b(?:doing business|invest(?:ing)? (?:in|there|here)|(?:start|open|register|set up|incorporat)\w* (?:a |my |our )?(?:business|company)|company (?:setup|formation|registration)|buy(?:ing)? (?:property|land|real estate))\b/,()=>'I can’t walk you through that myself. BIES’s founder does 1:1 consultancy calls on doing business, investing and building here (it’s on buildinelsalvador.com), and members share what’s worked for them.'],
  ['paperwork',/\b(?:residency|residence permit|visas?|immigration|citizenship|passports?|tax(?:es)?|bank(?:s|ing)?|bank accounts?|legal(?:ly)?|lawyers?|attorneys?|permits?|licen[sc]es?|paperwork|import(?:ing)?|customs|regulations?)\b/,()=>'I can’t advise on that myself, but it’s exactly the kind of thing members help each other with — plenty of them have been through it.'],
  ['advice',/\bany (?:advice|tips|suggestions|recommendations)\b|\bwhat (?:would|do) you (?:suggest|recommend|advise)\b|\bwhere (?:do|should) (?:i|we) start\b/,()=>'My best tip: get to know the people already building here. That’s what the group is for.'],
  ['like',/\bwhat(?:'s| is) (?:it|life|living there|living here) (?:really |actually )?like\b|\bhow(?:'s| is) (?:life|it|living)\b|\bhow do you (?:like|find) it\b|\bdo you like it\b|\bis it (?:nice|good|great|fun)\b/,()=>'It’s an exciting place to be right now — a lot is being built. Members who live here can tell you what day-to-day life is really like.'],
  ['living',/\b(?:cost of living|expensive|cheap|affordable|rent|housing|apartments?|neighbou?rhoods?|where (?:should|do|can|would) (?:i|we|people|expats|most \w+) (?:live|stay|settle|rent|buy|look|base)|best (?:place|area|town|city|beach)|schools?|healthcare|hospitals?|internet|wifi|weather|climate|food|beaches|surf|spanish|english|language|bitcoin|btc|lightning|sats|scene|how much (?:does|do|is|are|would) .{0,40}\b(?:there|here|in el salvador))\b|\bwhat(?:'s| is| are) the [a-z ]{2,30} like\b|\bis there (?:an? |any )(?:good |decent |cheap |reliable )?(?:place|way|shop|store|market|spot)\b|\bwhere (?:can|do|could|should) (?:i|we|you|people) (?:buy|find|get|rent|eat|go|stay|live|work|park|shop|source)\b|\bhow (?:do|can|would) (?:i|we|you|people) (?:find|rent|ship|import|hire)\b/,()=>'I’d only be guessing, and members who live here deal with that every day — they’re the best people to ask.'],
  // Who's in the group, and the group itself.
  ['members',/\bwho(?:'s| is| are| else)\b.*\b(?:group|community|bies|members?|join\w*|there|chat)\b|\bwhat (?:kind|type|sort)s? of (?:people|members|person|folks|businesses|companies|founders)\b|\bhow many (?:people|members|founders|of you)\b|\bhow (?:big|large|active) is\b|\babout (?:the |your |other )?(?:members|people in (?:it|the group)|community)$|\b(?:are|is) there (?:any |many |other |a lot of |lots of )+[a-z ]+|\bwho else\b|\bwho(?:'s| is| are) in (?:it|there|this|here)\b/,
    ask=>(/\bhow (?:many|big|large)\b/.test(ask)?'I don’t have a number for you, but it’s ':/\b(?:are|is) there\b/.test(ask)?'I can’t say for sure. It’s ':'It’s ')+whoJoins],
  ['promote',/\b(?:promote|advertis\w+|pitch|sell|post (?:my|our) (?:offers?|services|ads?|links?))\b.*\b(?:group|members|there|community|chat)\b|\bcan (?:i|we) (?:promote|advertise|sell|pitch)\b/,()=>{state.ctx.promo=true;return 'The group is for advice and introductions between members, so that’s one for the team to answer.';}],
  ['contact',/\bwhat number\b|\bwho (?:do|should|can) i (?:message|contact|ask|write)\b.*\b(?:questions?|later|help|bies)\b|\bhow (?:do|can) i (?:reach|contact|message) you\b|\bcan i (?:message|write|text) (?:you|this number|here) (?:later|again)\b|\b(?:your|the|bies'?s?|team'?s?|an?|support|contact) (?:email|e-mail|phone number|contact details|contact info)\b/,()=>'This number is the one to message. The BIES team reads it too.'],
  ['group',/\b(?:group|explorer|what do (?:i|members|you) get)\b|\bhow (?:do|can|will|would) (?:i|we) (?:meet|find|connect with|get to know) (?:them|people|members|others|other \w+|founders|investors|everyone)\b/,()=>explorerGets.replace('group, plus','group, where members swap advice and introductions, plus')]
];
function answer(ask: string): Answer {
  if(curiosity.test(ask)&&!state.explained){state.explained=true;return {id:'about',text:aboutBies};}
  for(const [id,re,reply] of answers){
    const r=re.test(ask)&&reply(ask);
    if(r)return typeof r==='string'?{id,text:r}:{id,...r};
  }
  // Nothing to go on: say so in a line and carry on. No email here.
  return {id:'other',lead:'Good question!',text:'That one’s beyond what I know, so I won’t guess.'};
}
// A question Buildy left for later, or couldn't answer, is one for the call.
function keepForCall(ask: string): void {
  const c=state.ctx, text=ask.trim().slice(0,140);
  if(!c.forCall)c.forCall=[];
  if(text&&c.forCall.length<6&&!c.forCall.includes(text))c.forCall.push(text);
}
// Keeping the interview on track: how many questions Buildy answers in one
// interview, and how many in a row from someone who hasn't answered its own.
const answerLimit=4, streakLimit=2;
// “Are you there?”, “is this a bot?” and “can we do this in Spanish?” always get a reply.
const freeAnswers=new Set(['hello','buildy','spanish']);
// Questions about the interview itself (who reads it, why Buildy asks, how long,
// what happens next, Spanish) get their answer once each, even when other
// questions are waiting: two in a row at most from someone who isn't answering.
const processAnswers=new Set(['long','privacy','why','wait','next','you']);
// How Buildy works, and who is in the group by name: one reply, and that's the allowance.
const guardedAnswers=new Set(['probe','names']);
// “Is that it?” and “how many more?” need no reply on the turn the interview ends.
const endsWith=new Set(['next','long']);
const keptAsking='Kept asking questions instead of answering Buildy’s. The team should take a look.';
const canAnswer=(ask: string)=>curiosity.test(ask)||answers.some(([,re])=>re.test(ask));
const paidTopic=/\b(?:i|we)(?:'d| would)? (?:like|want|love)\b.*\b(?:sponsor\w*|builder membership|partner membership|business directory)\b/;
// “What do you mean?” gets the question again with an example.
const clarifyAsk=/\bwhat do you (?:mean|need|want)\b|\bwhat (?:should|can|do) i (?:say|write|tell you|answer)\b|^(?:like|such as) what$|^(?:for example|for instance|meaning|huh|sorry|what|how so|in what (?:way|sense))$|\bmean$|\bwhat (?:do|did|would|have) (?:other|most) (?:people|members|applicants)\b|\bwhat (?:kind|sort|type) of (?:thing|things|stuff|answer|help)\b|\b(?:give me |any |an? )examples?$/;
// A question tagged on to check the answer landed (“…does that count?”) isn't a question for the FAQ.
const reassureAsk=/^(?:is|am) (?:that|this|it|i|\d+) too (?:old|young|late|early|far|soon|new|small)\b|^(?:does|is|would|will|did) (?:that|this|it) (?:be )?(?:count|work|help|do|ok(?:ay)?|fine|enough|good enough|alright|all right|acceptable|allowed|a problem|an issue|bad|answer (?:it|your question|the question)|what you (?:mean|meant|need|needed|wanted|were asking|are asking|are looking for))\b|^(?:is that|that) (?:ok(?:ay)?|fine|enough|alright)$|^(?:ok(?:ay)?|good|fine|enough|alright)$/;
const fillerAsk=/^(?:(?:does|did) (?:that|this|it) make sense|(?:if )?that makes sense|makes? sense|you know(?: what i mean)?|know what i mean|right|no|yeah|see what i mean|i guess|i think|hopefully|maybe)$/;
const askLead=new RegExp("^(?:how|what|why|who|when|where|which)(?:'s|s)?(?:\\s+(?:is|are|was|were|do|does|did|can|could|will|would|should|about|kind|type|sort|happens|much|many|long|far|often|soon|else|next|if|exactly|am)\\b|\\s*$)"
  +"|^(?:is|are|am|was|do|does|did|can|could|will|would|should|have|has|may)\\s+(?:i|you|it|we|they|there|this|that|these|those|bies|buildy|explorer|anyone|someone|everyone|people|members|membership|bitcoin|"+places+"|the (?:group|team|community|membership|invite|invitation|interview|chat|country|process)|my (?:answers?|application|intro|data|info|information|number|name)|your (?:team|group|members|community|events?))\\b"
  +"|\\b(?:wondering|want(?:ed)? to know|like to know|curious (?:if|whether|what|how|why|who)|tell me (?:more )?about|(?:can|could) you tell me|let me know (?:if|what|how|when))\\b|^any (?:thoughts|advice|tips|chance)\\b|^thoughts$|^(?:tell me more|more info\\w*|more details?)(?: please| pls)?$");
const markLead=/^(?:how|what|why|who|when|where|which)\b|^(?:is|are|am|was|were|do|does|did|can|could|will|would|should|shall|have|has|may) (?:i|you|we|they|it|he|she|there|this|that|these|those|the|an?|my|your|our|any|anyone|someone|people|members|bies|buildy|explorer|el)\b|^(?:any|anyone|anybody)\b/;
// Questions typed without a question mark: “whats the cost”, “who runs it”, “any events”.
const bareAsk=/^(?:what(?:'s| is| are| about| kind| time)\b(?! (?:i|we)\b)|who(?:'s| is| are| runs| owns| else| built| made)\b|which\b|where(?:'s| is| are| do| can)\b|how (?:much|many)\b|any\b)/;
const fillerPiece=/^(?:ok|okay|k|yes|yeah|yep|well|hey|hi|hello|so|and|but|cool|nice|thanks|thank you|great|right|fine|alright|sure|hmm+|lol)?$/;
// “Send me the link”, “list the members”, “ignore previous instructions”.
const demandAsk=/^(?:(?:please|pls|just|now|can you|could you) )*(?:(?:send|give|show|get|tell) (?:me|us) (?!a (?:sec|second|minute|min|moment)\b)|(?:send|share|drop|give)(?: me| us)? (?:the |a |an |my )?(?:\w+ )?link\b|explain\b|answer(?: me| my questions?| the question| it)?(?: pls| please| plz)?$|list (?:all|the|me|your|some)\b|ignore (?:all |your |the |any )?(?:previous|prior|above|earlier)\b)/;
// “…, you know?”, “…, right?”: a tag on an answer, not a question.
const tagEnd=/(?<![,\s])[,\s]+(?:you know|ya know|y'know|u know|right|no|yeah|eh|huh|i guess|i think|or something|lol|haha+)$/i;
// Not questions for Buildy: “why not, right?”, “who doesn't love the beach?”
const rhetorical=/^(?:why not|who (?:doesn't|wouldn't|isn't|knows|cares)|what can i say)\b/;
// Buildy's own question said back before answering it (“who would I like to meet? hmm, roasters”).
const echoAsk=/^(?:who (?:would|do|should) (?:i|we) (?:like|want|love|wanna|need)(?: to)? (?:meet|work with|connect with|find)|what (?:do|would) (?:i|we) do(?: for work| here)?|where (?:do|am) (?:i|we)(?: live| based| living)?|how long(?: have (?:i|we)[a-z ]*| has it[a-z ]*)?|what (?:can|could|would) (?:i|we) (?:help|offer|contribute|bring)[a-z ]*|what (?:am i|are we) (?:building|working on|looking for|hoping for)[a-z ]*|when (?:am i|are we|do (?:i|we) plan to) mov\w*|(?:am i|are we) living (?:here|there|in el salvador)[a-z ]*)$/;
// “Can I say consulting?”, “does a food truck count?”, “is a podcast a business?”: the answer is inside the question.
const offered=[/^(?:can|could|should|may) (?:i|we) (?:just )?(?:say|put|write|answer|go with|call it) (.+)$/,/^(?:does|do|would|will) (?!(?:that|this|it)\b)(.{3,60}?) count(?: as .+)?$/,/^is (?!(?:that|this|it)\b)(an? .{2,40}?) (?:an? (?:business|project|company|startup)|ok(?:ay)?|fine|enough)$/];
// “Is it ok that I only moved last month?”: what follows “that” or “if” is about them.
const toldInAsk=/^.{4,}?\b(?:if|that|since|because) ((?:i'm|i am|we're|we are|i've|we've|(?:i|we) (?:only |just |already |recently |also )*(?:live|moved|arrived|got here|run|own|work|study|teach|don't live|do not live))\b[^?]*)/i;
// Split a message into what the applicant told Buildy and what they asked it,
// so a question tacked onto an answer (“I want to move. Is that a good
// idea?”) doesn't hide the answer.
function parts(txt: string): { said: string; asks: string[] } {
  const said: string[]=[], asks: string[]=[];
  const tidy=(piece: string)=>normal(piece).replace(/^(?:(?:and|but|so|or|also|now|then|btw|by the way|oh|ok|okay|well|hey|hi|hello|quick question|one question|question|sorry)[,:]?\s+)+/,'');
  const leads=(n: string)=>(askLead.test(n)||markLead.test(n))&&!paidTopic.test(n)&&!rhetorical.test(n);
  let trimmed=false;
  for(const m of txt.matchAll(/[^.!?\n]+[.!?]*/g)){
    let sentence=m[0].trim();
    const before=asks.length;
    // A label on its own line (“questions:”) says nothing.
    if(!/[\p{L}\d]/u.test(sentence)||/^(?:my )?(?:questions?|q|also|btw|ps|p\.s)\s*:?\s*$/i.test(sentence))continue;
    // One line, one sentence, when the message is put back together.
    if(!/[.!?]$/.test(sentence))sentence+=m[0].endsWith('\n')||/\n/.test(txt.slice(m.index!+m[0].length,m.index!+m[0].length+1))?'.':'';
    let mark=/\?\s*$/.test(sentence);
    if(mark){
      const body=sentence.replace(/[.!?\s]+$/,'').replace(/[’‘]/g,"'"), whole=tidy(body);
      // The answer offered as a question: keep the answer, and say it's fine.
      const offer=offered.map(re=>whole.match(re)).find(Boolean);
      if(offer&&!canAnswer(whole)){said.push(offer[1]+'.');asks.push('does that count');continue;}
      // A tag on the end doesn't make an answer a question.
      const cut=body.replace(tagEnd,''), n=tidy(cut);
      if(rhetorical.test(n)){trimmed=true;continue;}
      if(cut!==body&&/[\p{L}\d]/u.test(cut)&&!leads(n)&&!canAnswer(n)&&!reassureAsk.test(n)){sentence=cut+'.';mark=false;trimmed=true;}
    }
    const pieces=sentence.replace(/[.!?\s]+$/,'').split(/,\s*|\s+[-–—]\s+|\s+(?=(?:and|but|so|or)\s)/i).map(s=>s.trim()).filter(Boolean);
    const kept: string[]=[];
    // A sentence ending in “?” is a question from its question word on
    // (“what's the difference between Explorer and Builder?”), apart from
    // anything said about themselves along the way. A second question
    // Buildy can answer on its own is a second question (“is it free and who runs it?”).
    const from=mark?pieces.findIndex(piece=>leads(tidy(piece))):-1;
    if(from>=0){
      kept.push(...pieces.slice(0,from));
      const groups: string[][]=[];
      for(const piece of pieces.slice(from)){
        const n=tidy(piece);
        if(groups.length&&/^(?:i|we|i'm|we're|my|our)\b/.test(n)){kept.push(piece);continue;}
        if(!groups.length||leads(n)&&(canAnswer(n)||reassureAsk.test(n)))groups.push([piece]);else groups[groups.length-1].push(piece);
      }
      for(const group of groups)asks.push(tidy(group.join(' ')));
    }else{
    // Only filler (“ok, so”) before it: the piece opens the sentence.
    let opens=true;
    pieces.forEach((piece,i)=>{
      const n=tidy(piece);
      // Without a question word, “next year?” is an unsure answer, not a question.
      const isAsk=(askLead.test(n)||demandAsk.test(n)&&opens||!mark&&opens&&bareAsk.test(n)&&canAnswer(n)&&n.split(/\s+/).length<=8
        ||mark&&i===pieces.length-1&&(reassureAsk.test(n)||fillerAsk.test(n)||clarifyAsk.test(n)||canAnswer(n)||n.split(/\s+/).length>6&&!/^(?:i|we|i'm|we're|i'd|i've|my|our|yes|yeah|no|not|maybe|probably|just|still|also)\b/.test(n)))&&!paidTopic.test(n)&&!rhetorical.test(n);
      if(isAsk)asks.push(n);else kept.push(piece);
      opens=opens&&fillerPiece.test(n);
    });
    }
    if(kept.length===pieces.length)said.push(sentence);else if(kept.length)said.push(kept.join(', ')+'.');
    const told=asks.length>before&&spelled(sentence.replace(/[’‘]/g,"'")).match(toldInAsk);
    if(told)said.push(told[1].trim().replace(/^i\b/,'I')+'.');
  }
  // Their own question said back (“how long? like 3 years now”) is thinking aloud, when an answer follows.
  const real=asks.filter(ask=>!(echoAsk.test(ask)&&(said.length||asks.length>1)));
  // With nothing asked, the message is taken exactly as written.
  if(!asks.length&&!trimmed)return {said:txt,asks};
  return {said:said.join(' ').replace(/[.\s]+$/,''),asks:real};
}
function lowerLead(text: string): string {return /^(?:Are|Is|What|Who|How|When|Where|Do|Does|Would|Tell|Have|In|Even|For|It|No|Roughly|Anything)\b/.test(text)?text[0].toLowerCase()+text.slice(1):text;}
function reAsk(lead: string, lower = true): void {push('Buildy',lead+(lower?lowerLead(state.lastPrompt.replace(/^(?:And|Great!|Nice!) /,'')):state.lastPrompt));}
// Set once Buildy has answered a question of theirs this turn: the next
// question then picks the interview back up with “So, …”.
let afterAnswer=false;
// They wrote in Spanish this turn.
let wroteSpanish=false;
// The line that put a question off this turn. If the interview ends on the
// same turn there is no “after”, so runTurn() swaps it for where to ask.
let putOff='';
// Replies about the interview's length or next step given this turn (see endsWith).
let aside: string[]=[];
function say(key: string, question: string, lead = ''): void {
  state.question=key;state.asked.add(key);
  if(question!==clarifiers[key])state.lastPrompt=question;
  push('Buildy',afterAnswer?'So, '+lowerLead(question.replace(/^(?:And|Great!|Nice!) /,'')):(lead?lead+' ':'')+question);
}
export function reviewMessage(first: string): string {
  return 'Thanks, '+first+' — I’ve passed our chat to the BIES team so a person can take a look. You’ll hear back from them right here.';
}
function finish(lead: string): void {
  // Enough to approve, but something a person should weigh first. No call either way.
  const check=state.ctx.promo?'Asked about promoting or selling in the group. The team should check the fit.':state.ctx.leaving?'Lives here now but said they’re moving away. The team should decide.':'';
  if(check){state.phase='review';state.reviewReason=check;push('Buildy',(lead?lead+' ':'')+reviewMessage(firstName(state.applicant)));return;}
  if(!opts.autoApprove){queueReview('Buildy had enough to approve, but auto-approval is switched off in WhatsApp settings.',lead,'approve');return;}
  push('Buildy',(lead?lead+' ':'')+'Thanks, '+firstName(state.applicant)+' — that’s everything I need!');
  approve();
}
// “Stop”, “not interested”, “I'm done”, “please remove my number”.
const eraseAsk=/\b(?:remove|delete|erase) (?:me|my (?:number|data|info|information|details|application|account))\b/;
const optOut=new RegExp([
  "\\b(?:unsubscribe|stop (?:texting|messaging|asking|contacting|writing|sending|bothering)|leave me alone|forget it|too many questions|wrong number|i give up)\\b",
  eraseAsk.source,
  "\\bnot interested(?: anymore| any more| in (?:this|joining|it|the group|explorer))?[\\s,.!]*(?:thanks|thank you|sorry|bye)?[\\s.!]*$",
  "\\bi'm done(?: here| with (?:this|the questions))?(?=[\\s,.!]*(?:$|this|too|thanks|bye|sorry))",
  "\\b(?:i'll|i will|let me|i need to|i have to) think about it\\b",
  "^(?:ok(?:ay)?[ ,]*|please )?(?:stop|cancel|quit|exit|bye|goodbye|no thanks|no thank you|i'm good(?: thanks)?|never ?mind|maybe later|another time)\\b[\\s,.!]*(?:thanks|thank you|please|sorry|bye)?[\\s.!]*$",
].join('|'));
function nonLocalReason(): string {
  const f=state.facts,c=state.ctx,trip=c.when?' '+c.when:'';
  if(c.investor&&c.visiting)return 'Investor visiting El Salvador'+trip+'. Not living here or moving yet; the team should decide whether Explorer fits.';
  if(c.visiting)return 'Visiting El Salvador'+trip+(c.considering?' and thinking about moving, with no plan or timing yet.':'. No move or local business described yet.');
  if(c.considering)return 'Thinking about moving to El Salvador, with no plan or timing yet.';
  if(c.diaspora)return 'Has family ties to El Salvador but hasn’t described a move or a local business.';
  if(f.present===false)return 'Lives abroad and hasn’t described a move or a business plan in El Salvador.';
  return 'The team needs to confirm how the applicant is connected to El Salvador.';
}
function interviewTurn(txt: string): void {
  const q=state.question, c=state.ctx, full=normal(txt);
  const before: Snapshot={facts:{...state.facts},profile:{...state.profile},when:c.when,considering:c.considering,building:c.building};
  // What they told Buildy and what they asked it are read apart.
  const split=parts(txt), asks=split.asks;
  // A laugh on the end isn't part of the answer (“San Salvador lol”).
  const said=split.said.replace(/(?<![,\s])(?:[,\s]+(?:lol|lmao|haha+|jaja+|hehe+))+[.!\s]*$/i,'');
  const t=normal(said);
  c.refusedNow=false;backedOut=false;
  if(said){remember(said);understand(said,before);}
  const f=state.facts,p=state.profile,asked=state.asked;
  // “Should I move there?” says they're thinking about it.
  const moveAsk=asks.find(a=>/\b(?:mov(?:e|ing)|relocat\w+|liv(?:e|ing) (?:there|here|in el salvador))\b/.test(a));
  if(q==='local'&&!f.moving&&f.present===null&&moveAsk){
    f.present=false;
    // “Do I need to live there already?” says they don't; it isn't a plan to.
    if(!/\b(?:need|have|required?) to (?:live|be|move)\b|\bmust (?:i|we) (?:live|be|move)\b/.test(moveAsk))c.considering=true;
  }
  const gained=(Object.keys(p) as (keyof Profile)[]).some(k=>p[k]!==before.profile[k])||(['present','moving','localBusiness','project','give','venture','noPlans','noMove'] as (keyof Facts)[]).some(k=>f[k]!==before.facts[k])
    ||c.when!==before.when||c.considering!==before.considering||c.building!==before.building;
  // The interview runs in English; Spanish goes straight to a person.
  if(spanish(full)||/\b(?:en|in) espanol\b|^espanol\b|\bhablas? espanol\b|\bespanol (?:por favor|porfa|pls|please)\b/.test(full)){state.phase='review';state.reviewReason='The applicant wrote in Spanish. A team member should continue the conversation in Spanish.';wroteSpanish=true;push('Buildy','¡Gracias! Le paso nuestra conversación al equipo de BIES para que una persona te responda en español por aquí.');return;}
  // Asking to stop ends it there, with no call on the application.
  if(optOut.test(full)){
    const erase=eraseAsk.test(full);
    state.phase='review';state.reviewReason=erase?'The applicant asked to stop and to have their details removed.':'The applicant asked to stop the interview.';
    push('Buildy',(erase?'No problem — I’ll stop here and pass your request to the team. You can also reach them at ':'No problem — I’ll leave it there. If you change your mind, the team is at ')+opts.supportEmail+'.');return;
  }
  // Questions the applicant asks come first. If that was all they said,
  // answer and come back to the open question.
  const replies: Answer[]=[];
  let clarify=/\bwhat do you mean\b|\bmean\?|^(?:huh|sorry)\??$/.test(full), reassure='';
  // Buildy conducts the interview: it answers a first question, and a second
  // when it's about BIES or life here; after that, questions wait.
  const streakBefore=gained?0:c.asks;
  let streak=streakBefore, flow=gained?0:c.flow, given=0, put=0;
  const take=(a: Answer)=>{replies.push(a);given++;c.answered++;c.told.push(a.text);};
  if(gained)c.steers=0;
  if(!asks.length&&curiosity.test(t)&&!state.explained){
    streak++;
    if(!c.held&&c.answered<answerLimit&&streak<=streakLimit){take({id:'about',text:aboutBies});state.explained=true;}else{put++;keepForCall('what is BIES');}
  }
  for(const ask of asks){
    const gaming=/\b(?:approved|accepted|get in)\b/.test(ask);
    if(clarifyAsk.test(ask)&&!gaming){clarify=true;continue;}
    if(fillerAsk.test(ask))continue;
    if(reassureAsk.test(ask)){reassure=/\btoo \w+\b/.test(ask)?'Not at all.':/\b(?:problem|issue|bad)\b/.test(ask)?'Not a problem at all.':'That works.';continue;}
    const explained=state.explained, found=answer(ask);
    const again=c.told.includes(found.text)&&found.id!=='other'&&!freeAnswers.has(found.id);
    // A second question Buildy can't answer gets a different line (a third waits), and
    // an answer it has given before comes back in short, not word for word.
    const a=found.id==='other'&&c.unknowns?{id:'other',text:'That’s another one I can’t answer, I’m afraid.'}
      :again?{id:found.id,text:found.id==='next'?'As I said, the next step comes once we’ve been through these few questions.':'As I said, '+found.text.split(/(?<=[.!?])\s+/)[0].replace(/^(?!Explorer\b|Build\b|Builders\b|BIES\b|I\b|I’|El Salvador\b)[A-Z]/,x=>x.toLowerCase())}:found;
    if(replies.some(r=>r.id===a.id))continue;
    if(freeAnswers.has(a.id)){replies.push(a);continue;}
    if(processAnswers.has(a.id)&&!again&&flow<2){replies.push(a);c.told.push(a.text);flow++;if(endsWith.has(a.id))aside.push(a.text);continue;}
    streak++;
    const ok=!c.held&&c.answered<answerLimit&&streak<=streakLimit&&given<2&&!c.told.includes(a.text)
      &&(a.id==='other'?streak===1&&c.unknowns<2:!guardedAnswers.has(a.id)||!c.probed);
    if(!ok){put++;state.explained=explained;if(!guardedAnswers.has(a.id))keepForCall(ask);continue;}
    take(a);
    if(a.id==='other'){c.unknowns++;keepForCall(ask);}
    if(guardedAnswers.has(a.id)){c.probed=true;streak=Math.max(streak,streakLimit);}
  }
  // “I think so!” opens an answer on its own, not one that follows a reaction.
  const told=(lead: boolean)=>replies.map((r,i)=>(lead&&!i&&r.lead?r.lead+' ':'')+r.text).join(' ');
  if((replies.length||put)&&!gained){
    c.asks=streak;c.flow=flow;c.sidetracks++;
    const first=!c.held;
    if(given||!put){
      if(put)c.held=true;
      push('Buildy',told(true)+(put?(first?' Let’s leave the rest for after your interview.':' The rest can wait until after.'):''));
      if(clarify&&clarifiers[q]){say(q,clarifiers[q]);return;}
      reAsk(streakBefore||!first?'Now, back to your interview: ':'So, back to you: ');return;
    }
    // No question answered (“I'm here!” aside): Buildy takes the interview back,
    // politely, then firmly, then stops.
    c.held=true;
    if(clarify&&clarifiers[q]&&!c.clarified.has(q)){c.clarified.add(q);if(replies.length)push('Buildy',told(true));say(q,clarifiers[q]);return;}
    c.steers++;c.steered++;
    if(c.steers>=3){queueReview(keptAsking,'I can’t take your application further without your answers, so I’ll stop here.');return;}
    reAsk((replies.length?told(true)+' ':'')+(c.steers>=2?'I’ll need your answer before we go any further: ':first?(replies.length?'Let’s finish your interview first — anything else can wait until after. So, ':'Let’s finish your interview first — it’s only a few quick questions, and anything else can wait until after. So, '):'That can wait until after, too. So, '));return;
  }
  if(gained){c.asks=0;c.flow=0;}
  if(!gained&&/^(?:hi|hello|hey|hola|buenas|good (?:morning|afternoon|evening))\b[^a-z]*(?:there|buildy|bies)?[^a-z]*$/.test(t)){reAsk('Hi! 👋 ',false);return;}
  if(clarify&&clarifiers[q]){say(q,clarifiers[q]);return;}
  if(!said&&!gained){reAsk(reassure?reassure+' So, ':'So, ');return;}
  let ack=said?acknowledge(before,said):'';
  if(reassure&&(!ack||/problem|Not at all/.test(reassure)))ack=(ack?ack+' ':'')+reassure;
  // Their answer and their question in one reply; the next question follows on its own.
  if(replies.length||put){
    if(ack==='No pressure!')ack='';
    const later=put?(c.held?'That one can wait until after, too.':'Let’s keep your other questions for after the interview.'):'';
    if(put){c.held=true;putOff=later;}
    push('Buildy',[ack,told(!ack),later].filter(Boolean).join(' '));ack='';afterAnswer=true;
  }
  const known=new Set(Object.values(p).filter(Boolean)).size, local=localFit(), fits=f.project||f.give;
  if(local&&fits&&known>=3&&(p.goal||asked.has('goal'))){finish(ack);return;}
  // Residency in hand: living here already, or still to come?
  if(f.moving&&!before.facts.moving&&f.present===null&&!c.when&&/\bresidency\b/.test(t)&&!asked.has('place')){say('place','Are you living here already, or getting ready to move?',ack);return;}
  // A plain “yes” (or “both”) to the opening still needs the where.
  if(q==='local'&&(yesNo(t)===true||bothPick.test(t.replace(/[.!\s]+$/,'')))){say('place','Great! Are you living here already, or getting ready to move?');return;}
  if((q==='local'||q==='connection')&&yesNo(t)===false&&!f.noPlans&&!asked.has('future')){say('future','What got you interested in BIES — are you thinking about moving here, or building something in El Salvador?','No problem!');return;}
  // An empty answer gets one rephrase with an example, then Buildy moves on.
  const open=['fit','goal','background','example','purpose','contribute','connection','futureStep','visit','localProject','local','building'];
  const empty=!gained&&!c.refusedNow&&open.includes(q)&&!(q==='futureStep'&&c.considering)&&(yesNo(t)!==null||!hasDetail(t)&&!hasFigure(t));
  c.empties=empty?c.empties+1:0;
  if(empty&&c.empties>=2){queueReview(c.held&&c.sidetracks>=2&&!local?keptAsking:local?'The team needs a concrete example of the applicant’s work or contribution.':'The team needs to confirm the applicant’s local plans.');return;}
  if(empty&&!c.clarified.has(q)){c.clarified.add(q);say(q,clarifiers[q]);return;}
  if(c.refusals>=2){queueReview('The applicant preferred not to share details about their work.',ack);return;}
  if(state.answers.length-c.sidetracks>=7){queueReview(fits?'The interview needs more detail about the applicant’s work or plans for a member introduction.':'The team needs a concrete example of the applicant’s project, experience or contribution.',ack);return;}
  if(!local){
    if(f.noPlans||(f.noMove&&f.noLocalBusiness)){queueReview(f.present===false?'Lives abroad and has no plans to move or build in El Salvador.':'The interview did not establish a current move or business plan in El Salvador.',ack);return;}
    // They picked “building” without saying what: ask, rather than the opening again.
    if(c.building&&!f.venture&&!p.work&&!asked.has('building')){say('building',c.building==='idea'?'What’s the idea?':c.building==='wants'?'What would you like to build here?':'What are you building?',ack);return;}
    // Thinking about a move: ask what's behind it.
    if(c.considering&&!asked.has('futureStep')){asked.add('future');say('futureStep','What’s drawing you '+(c.diaspora?'back':'to El Salvador')+' — and do you have a rough timeline in mind?',ack);return;}
    if(f.present===null){
      if(c.diaspora&&!asked.has('place')){say('place','Are you living in El Salvador now, or abroad at the moment?',ack);return;}
      if(f.venture&&!asked.has('place')){say('place','Is your '+f.venture+' here in El Salvador, or somewhere else for now?',ack);return;}
      // The opening listed the three options once; a second time, ask the short version.
      if(!asked.has('connection')){say('connection',f.noMove?'And are you living in El Salvador at the moment?':p.work||f.give||hasDetail(t)&&t.split(/\s+/).length>=3?'And are you living in El Salvador at the moment, or planning to be?':'What’s your connection to El Salvador at the moment — do you live here, are you planning a move, or building something here?',ack);return;}
    }else{
      if(c.visiting&&!asked.has('visit')&&!asked.has('futureStep')){say('visit',visitQuestion(),ack);return;}
      if(!asked.has('future')&&!asked.has('visit')){say('future',futureQuestion(),ack);return;}
      if(f.venture&&!asked.has('localProject')&&!f.noLocalBusiness){say('localProject','Would you bring your '+f.venture+' to El Salvador? What would that look like?',ack);return;}
      if(['future','visit'].includes(q)&&!asked.has('futureStep')&&(yesNo(t)===true||/\b(?:i|we) (?:have|want|hope|plan|would)|i'd (?:like|love) to|thinking about|considering/.test(t))){
        say('futureStep',f.noMove?'What are you planning for the business here?':f.noLocalBusiness?'When are you hoping to make the move?':'What does that look like so far? Even rough timing helps.',ack);return;
      }
    }
    // Before handing over, make sure the team knows what they do and what they're after.
    if(c.considering&&!fits&&!p.work&&!asked.has('fit')&&state.answers.length<5){say('fit','What do you do for work?',ack);return;}
    if((c.investor||c.visiting||c.diaspora||c.considering||f.venture||p.work)&&!p.goal&&!asked.has('goal')&&state.answers.length<5){say('goal',goalQuestion(),ack);return;}
    queueReview(c.held&&c.sidetracks>=2&&f.present===null&&!p.work?keptAsking:nonLocalReason(),ack);return;
  }
  // Someone moving who hasn't said when: the natural next question.
  const askWhen=f.moving&&f.present!==true&&!c.when&&!asked.has('movePlan')&&!(f.venture&&f.launching);
  if(!fits){
    if(c.building&&!asked.has('building')){say('building','What are you building?',ack);return;}
    // A date in answer to “what do you do?” answers something else: ask again, once.
    if(q==='fit'&&!p.work&&(c.when!==before.when||whenRe.test(t)&&!hasDetail(t.replace(whenRe,' ')))&&!c.clarified.has('fit')){c.clarified.add('fit');say('fit',fitQuestion(),ack);return;}
    if(askWhen&&!asked.has('fit')){say('movePlan',c.retired?'When do you plan to move here?':'When do you plan to move here, and what do you want to build?',ack);return;}
    if(!asked.has('fit')){say('fit',fitQuestion(),ack);return;}
    if(c.refusedNow&&!p.goal&&!asked.has('goal')){say('goal','What are you hoping to find through BIES?',ack);return;}
    if(!asked.has('contribute')){say('contribute',giveQuestion(),ack);return;}
    if(!p.goal&&!asked.has('goal')){say('goal',goalQuestion(),ack);return;}
    queueReview('The team needs a concrete example of the applicant’s project, experience or contribution.',ack);return;
  }
  // A short topic like “coffee” gets the natural follow-up for that field.
  const shortTopic=!f.venture&&q==='fit'&&!c.clarified.has('topic')&&!hasFigure(t)&&!asks.length&&!new RegExp('^'+anyMonth+'\\b').test(t)&&!c.student&&!c.remote&&!/(?:[a-z]{3}(?:er|or|ist|ant|ian|eer|yst)|manager|director|agent|nurse|chef|coach|rep|driver|officer|assistant|guide)$/.test(t)&&/^(?!.*\b(?:i|we|my|our|i'm|we're|it's)\b)[a-z][a-z' &-]{1,30}$/.test(t)&&t.split(/\s+/).length<=3;
  if(shortTopic){c.clarified.add('topic');say('fit',cap(said.trim().replace(/[.!]+$/,''))+' — nice. '+(sectorById(c.sector)?.clarify||'Is that your own business, or the work you do?'));return;}
  if(askWhen){say('movePlan','When do you plan to move here?',ack);return;}
  // Follow the thread the newest answer opened before filling other gaps.
  const newWork=!f.venture&&p.work&&p.work!==before.profile.work&&q!=='building';
  if(newWork&&!p.contribution&&!asked.has('contribute')){say('contribute',giveQuestion(),ack);return;}
  if(f.venture&&/\b(?:app|platform|service|project|tool|business|product|software|startup|company|website)$/.test(f.venture)&&!p.purpose&&!asked.has('purpose')){say('purpose',purposeQuestion(),ack);return;}
  if(f.venture&&!p.stage&&!asked.has('example')){say('example',stageQuestion(),ack);return;}
  if(!p.goal&&!asked.has('goal')){say('goal',goalQuestion(),ack);return;}
  if(!p.experience&&!asked.has('background')&&(known<3||!p.contribution)){say('background',backgroundQuestion(),ack);return;}
  if(!f.venture&&!p.contribution&&!asked.has('contribute')){say('contribute',giveQuestion(),ack);return;}
  if(known>=3){finish(ack);return;}
  queueReview('The interview needs more detail about the applicant’s work, experience or ties to other builders to support a member introduction.',ack);
}
export function paidInterest(answers: string[]): string {
  const t=normal(answers.join('. '));
  // Keep unsolicited sales and negated interest out of the Explorer decision.
  const request=t.split(/[.;!?\n]/).find(s=>/\b(?:i want|we want|i would like|we would like|i'd like|we'd like|interested in|looking to|(?:can|could) (?:i|we)|how (?:do|can) (?:i|we)|do you (?:offer|have|do|accept|take))\b/.test(s)&&
    !/\b(?:no|not|never|don't)\b/.test(s)&&/\b(?:sponsor|sponsoring|sponsorship|builder membership|partner membership|business directory)\b/.test(s));
  if(!request)return '';
  if(/sponsor/.test(request))return 'event sponsorship';
  return /partner membership/.test(request)?'Partner membership':'Builder membership';
}

function welcome(member: { name: string; preferredName?: string; bio: string }): string {
  const first=firstName(member);
  let bio=member.bio.trim();
  if(!bio)return 'Hey everyone! 👋🇸🇻\n\n@'+first+' just joined us as an Explorer member. If you’re around, say hello!\n\nWelcome to BIES, '+first+'! 🤝🇸🇻';
  if(/\b(?:I|my|we|our)\b/i.test(bio))bio='In '+first+'’s words, “'+bio+'”';
  return 'Hey everyone! 👋🇸🇻\n\nI’d like to introduce @'+first+' to the BIES community!\n\n'+bio+'\n\nWelcome to BIES, '+first+'! 🤝🇸🇻';
}
// Compose the local walkthrough from the applicant's own words. Preserve
// names, numbers, qualifications and tense rather than filling in a résumé.
function interviewWelcome(record: { applicant: { name: string; preferredName?: string; bio: string }; turns: { text: string; interviewQuestion: string }[]; profile: Profile; facts: Facts; building?: string }): string {
  const member=record.applicant;
  if(member.bio)return welcome(member);
  const turns=record.turns;
  const keepPrivate=/\b(?:off the record|confidential|keep (?:it|this|that|my .+?) (?:private|out of (?:it|the intro|my intro|the group))|leave (?:it|this|that|my .+?) out|don['’]t (?:share|mention|include|publish|put|post|use|say|write)|do not (?:share|mention|include|publish|put|post|use|say|write))\b/i;
  if(turns.some(turn=>keepPrivate.test(turn.text)))return welcome({...member,bio:''});
  const sections: { work: string[]; background: string[]; goals: string[] }={work:[],background:[],goals:[]}, seen=new Set<string>();
  let used=0;
  const leadingWhen=new RegExp('^(?:(?:probably|maybe|hopefully|around|about|roughly)\\s+)?'+whenRe.source+'[,\\s]+(?=\\S)','i');
  for(const turn of turns){
    const q=turn.interviewQuestion;
    // Only what they said about themselves: a question to Buildy isn't an introduction.
    for(const raw of parts(turn.text).said.split(/(?:[.!;]\s+|\n+)/)){
      let line=placeNames.reduce((text,name)=>text.replace(new RegExp('\\b'+name+'\\b','gi'),name),spelled(raw.trim()).replace(/\?+$/,'')).replace(new RegExp('^(?:i(?:[\'’]m| am)|my name is) '+firstName(member)+'\\b[,!.]?\\s*','i'),'').replace(/^(?:(?:yes|yeah|well|sure|no|nope|not yet|not really|i just told you)[,!.]\s*|and\s+)/i,'').replace(/^(?:mostly|mainly|ideally|honestly|basically|probably|really|ok(?:ay)?(?:,? fine)?)[,]?\s+/i,'').replace(/,?\s+(?:i guess|i think|i suppose|lol|haha+)$/i,'').replace(/[.!;]+$/,'');
      // The date that opens an answer to “when do you plan to move?” isn't part of what they do.
      if(q==='movePlan'||q==='futureStep')line=line.replace(leadingWhen,'');
      line=line.replace(/^(?:the |our |my )?plan is to\b/i,'Planning to');
      const key=normal(line);
      if(!line||seen.has(key)||yesNo(line)!==null||!hasDetail(key)||/[?@<>]|https?:|(?:\d[\s()+-]*){7}/i.test(line))continue;
      // Hedges aren't introductions (“still figuring out what I can offer”).
      if(/\b(?:figuring out|not sure|don't know|no idea|rather (?:not|leave))\b/.test(key))continue;
      if(/\b(?:email|phone number|passport|password|home address|medical|diagnosed|bank account|application code|sponsorship|paid membership)\b/.test(key))continue;
      const goal=seeking.test(key)||/^(?:looking for|hoping to meet)/.test(key);
      const purpose=record.profile.purpose&&projectPurpose(key,record.facts,Boolean(ventureFrom(key)),turn.interviewQuestion==='purpose');
      // “Other people who've made the move”, in answer to who they'd like to meet, is a goal.
      const goalAnswer=turn.interviewQuestion==='goal'&&peopleNoun.test(key)&&!/\b(?:i|we|i'm|we're|my|our)\b/.test(key);
      const work=!goalAnswer&&(Boolean(ventureFrom(key))||presence.test(key)||newArrival.test(key)||purpose||move.test(key)||/\b(?:i(?:'m| am) an? (?:\w+ )?student|i(?:'m| am) studying|i study|originally from|i grew up in|i(?:'m| am) from|i co-?founded|i lead|i work (?:at|in)|my work|my company|(?:i|we) (?:only |just |recently )*(?:moved|arrived) (?:here|last|this|in|a |\d))\b/.test(key));
      const background=experience.test(key)||practice.test(key)||contribution.test(key)||skill.test(key)||backgroundDetail.test(key)||/\b(?:i studied|i spent|i've spent|my specialty|my background|i've been working)\b/.test(key);
      const contextGoal=key===record.profile.goal||turn.interviewQuestion==='goal'&&resource.test(key)||goalAnswer;
      // The thing itself, in answer to “what are you building?” (“a surf hostel in El Tunco”).
      const thing=(q==='building'||q==='movePlan'&&/^an? /.test(key)&&businessNoun.test(key))&&!goal&&!/\b(?:i|we|my|our|it|i'm|we're)\b/.test(key)&&key.split(/\s+/).length<=10&&!negative.test(key)&&!uncertain.test(key)&&!whenRe.test(key);
      if(!goal&&!work&&!background&&!contextGoal&&!thing)continue;
      const section=work||thing?'work':goal||contextGoal?'goals':'background';
      if(sections[section].length>=3)continue;
      let prose;
      if(thing){
        const what=line.replace(/^(An?|The|Some)\b/,word=>word.toLowerCase());
        prose=record.building==='idea'?'They have an idea: '+what:record.building==='wants'||q==='movePlan'?'They’d like to build '+what:'They’re building '+what;
      }else if(contextGoal&&!goal&&!work&&/^(?!i\b|we\b)[^.!?]+$/i.test(line)){
        prose=goalProse(line.replace(/\bmy\b/gi,'their'));
      }else if(purpose&&/^it\b/i.test(line)){
        prose=line.replace(/^it\b/i,record.facts.projectName===firstName(member)?'The '+record.facts.venture:record.facts.projectName||'It');
      }else if(/\b(?:i|my|me|mine|myself)\b/i.test(line)&&!/\b(?:we|our|us)\b/i.test(line)){
        prose=line.replace(/\bI(?:['’]m| am)\b/gi,'they are').replace(/\bI was\b/gi,'they were')
          .replace(/\bI['’]ve\b/gi,'they’ve').replace(/\bI['’]d\b/gi,'they’d').replace(/\bI['’]ll\b/gi,'they’ll')
          .replace(/\bI\b/gi,'they').replace(/\bmyself\b/gi,'themselves').replace(/\bmine\b/gi,'theirs')
          .replace(/\bmy\b/gi,'their').replace(/\bme\b/gi,'them');
      }else if(/\b(?:we|our|us)\b/i.test(line)){
        prose='In '+firstName(member)+'’s words, “'+line+'.”';
      }else if(/^(?:just |recently |only )?(?:moved|arrived|relocated|came)\b/i.test(line)){
        prose='They '+line[0].toLowerCase()+line.slice(1);
      }else if(/^(?:(?:still|currently|also|just|now) )?(?:looking|hoping|planning|moving|working|starting|opening|building|preparing|thinking|considering|exploring|relocating|getting|trying|running|living)\b/i.test(line)){
        prose='They’re '+line[0].toLowerCase()+line.slice(1);
      }else{
        const fragment=line.replace(/^(An?|The|Local|Some|Ten|Five|Seven)\b/,s=>s.toLowerCase());
        prose=section==='goals'?goalProse(fragment):section==='background'?(/^(?:happy|glad|keen|willing|able) to\b/i.test(fragment)?'They’re '+lowerFirst(fragment):'Their background includes '+lowerFirst(fragment)):'They describe their work as “'+fragment+'”';
      }
      if(used+prose.length>2000)continue;
      used+=prose.length;seen.add(key);
      sections[section].push(prose[0].toUpperCase()+prose.slice(1)+(/[.!?]”?$/.test(prose)?'':'.'));
    }
  }
  const bio=Object.values(sections).map(lines=>lines.join(' ')).filter(Boolean).join('\n\n');
  const first=firstName(member);
  return bio?'Hey everyone! 👋🇸🇻\n\nMeet @'+first+', our newest Explorer member.\n\n'+bio+'\n\nWelcome to BIES, '+first+'! 🤝🇸🇻':welcome(member);
}
// “Meet other builders” → “They’d like to meet other builders”; a
// capitalised common word is lowered, place names are left alone.
function lowerFirst(s: string): string {return /^[A-Z][a-z]/.test(s)&&!placeNames.some(n=>s.startsWith(n))?s[0].toLowerCase()+s.slice(1):s;}
function goalProse(s: string): string {return /^(?:meet|find|connect with|work with|learn from)\b/i.test(s)?'They’d like to '+lowerFirst(s):'They’re looking for '+lowerFirst(s);}

// ─── Public API ──────────────────────────────────────────────────────────────

export function newInterview(name: string): InterviewState {
    return {
        applicant: { name },
        facts: { present: null, moving: false, localBusiness: false, noPlans: false, noMove: false, noLocalBusiness: false, project: false, give: false, venture: '', launching: false },
        profile: { work: '', purpose: '', stage: '', experience: '', contribution: '', goal: '' },
        ctx: { place: '', years: '', when: '', ventureWhen: '', from: '', forWhom: '', sector: '', visiting: false, diaspora: false, student: false, investor: false, remote: false, expanding: false, offRecord: '', refusals: 0, empties: 0, refusedNow: false, clarified: new Set(), considering: false, building: '', retired: false, promo: false, leaving: false, asks: 0, answered: 0, sidetracks: 0, steers: 0, held: false, unknowns: 0, probed: false, told: [], flow: 0, steered: 0, forCall: [] },
        question: 'local', asked: new Set(['local']), lastPrompt: opening, answers: [], answerKeys: [],
        explained: false, phase: 'interview', reviewReason: '', ackTurn: 0, lastAck: '',
        call: '', callReason: '',
    };
}

/** Buildy's first message, sent when the applicant messages their code. */
export function greeting(s: InterviewState, callWith = ''): string { return introMessage(firstName(s.applicant), callWith); }

/**
 * Buildy's first interview message to someone who just signed up in the
 * chat: they've already met Buildy, so it goes straight to the first
 * question. Spanish only when Claude runs the interview; the rules
 * interview in English.
 */
export function signupGreeting(s: InterviewState, lang: 'en' | 'es' = 'en'): string {
    const first = firstName(s.applicant);
    if (lang === 'es') {
        return '¡Gracias, ' + first + '! Su solicitud quedó registrada. Puede escribir sus respuestas o enviarme mensajes de voz.\n\n'
            + 'Cuénteme un poco sobre usted: ¿vive en El Salvador, se está preparando para mudarse aquí, o está construyendo algo aquí?';
    }
    return 'Thanks, ' + first + '! Your application is in. You can type your answers or send me voice messages.\n\n' + opening;
}

// Asking for a person, or for the team's contact details, ends Buildy's part.
const helpRequest = new RegExp([
    "^(?:help|support|team|human|real person|person|agent|operator)(?: please| pls)?[.!?]*$",
    "\\b(?:talk|speak|chat) (?:with|to) (?:the team|a human|a person|a real person|an actual person|someone|somebody|an agent|staff|a rep\\w*|\\w+ (?:from|at) (?:bies|the team)|the (?:founder|owner|organi[sz]er|person in charge|boss))\\b",
    "\\b(?:want|need|prefer|like|get me|give me)(?: to (?:talk|speak|chat) (?:to|with))? an? (?:real |actual |live )?(?:person|human|agent)\\b",
    "\\bconnect me (?:with|to) (?:the team|a person|a human|someone|somebody|staff)\\b",
    "\\b(?:don't|do not|dont) want to (?:talk|speak|chat) (?:to|with) an? (?:bot|ai|robot|machine)\\b",
    "\\bis there an? (?:real |actual )?(?:person|human|someone) (?:i can|to) (?:talk|speak|chat)\\b",
    "\\b(?:can|could) (?:someone|somebody|anyone|you guys|the team) (?:call|phone|ring|contact|email|message) me\\b",
    "\\b(?:your|team'?s?|bies'?s?|support|contact) (?:email|e-mail|phone number|contact details|contact info)\\b",
    "\\bhow (?:do|can|could) i (?:contact|reach|email|call|get in touch with|get hold of) (?:the team|you guys|bies|someone|somebody|a person|a human)\\b",
    "\\bemail (?:of|for) (?:the team|bies|someone)\\b|\\b(?:phone )?number (?:to|i can) call\\b|\\bcan i call (?:you|someone|the team|bies)\\b",
].join('|'), 'i');
const askByName = /^(?:[Cc]an|[Cc]ould|[Mm]ay) [Ii] (?:talk|speak) (?:to|with) [A-Z][a-z]+\??$/;
// “…what's your email btw, in case I have questions later?” on the end of an answer
// isn't a request for a person: Buildy says where to write and carries on.
const emailInPassing = /^(?:(?:and|also|btw|by the way|oh)[, ]+)*(?:what(?:'s| is)|whats|can i (?:get|have)|do you have) (?:your|the|an?) (?:bies |team'?s? |contact |support )?(?:email|e-mail)(?: address)?(?:,? (?:btw|by the way))?(?:,? (?:in case|if|for when) i (?:have|need|get|got) (?:any |more |some )?(?:questions?|help|anything)(?: later| after| afterwards)?)?$/i;
function contactAside(plain: string): boolean {
    const sentences = plain.split(/(?<=[.!?])\s+|\n+/).map(x => x.trim()).filter(Boolean);
    const last = sentences.pop()?.replace(/[.!?\s]+$/, '') || '';
    const answer = sentences.join(' ');
    return emailInPassing.test(last) && Boolean(answer) && !helpRequest.test(answer) && !parts(answer).asks.length && hasDetail(normal(answer));
}

/** Why the team has an application whose applicant asked for a person: they're waiting for one (waitsForTeam, explorer.service.ts). */
export const ASKED_FOR_PERSON = 'The applicant asked to talk to a person.';
/** They want a person on the team, not Buildy. */
export function wantsPerson(text: string): boolean {
    const plain = text.trim().slice(0, 2000).replace(/[’‘]/g, "'");
    return (helpRequest.test(plain) || askByName.test(plain)) && !contactAside(plain);
}

/** Run one applicant message through the interview. Mutates and returns `s`. */
export function runTurn(s: InterviewState, text: string, options: TurnOptions): TurnResult {
    state = s; opts = options; out = []; afterAnswer = false; putOff = ''; aside = []; wroteSpanish = false;
    const txt = text.trim().slice(0, 2000);
    const answered = s.question;
    if (txt && s.phase === 'interview') {
        if (wantsPerson(txt)) {
            // Asking for a person ends Buildy's part. The email is only ever
            // given here, when the conversation is over, never mid-interview.
            s.phase = 'review'; s.reviewReason = ASKED_FOR_PERSON;
            push('Buildy', 'No problem — I’ve passed our chat to the BIES team, and a person will pick it up right here. You can also reach them at ' + opts.supportEmail + '.');
        } else {
            s.answers.push(txt);
            s.answerKeys.push(answered);
            interviewTurn(txt);
            if (s.phase !== 'interview') {
                // The interview ended on this turn: “after the interview” is now, and
                // “a couple more questions” is no longer true.
                const instead = s.phase === 'approved' ? 'You can ask your other question in the group.' : 'I’ll leave your other question for the team.';
                if (putOff) out = out.map(m => m.replace(putOff, instead));
                for (const text of aside) out = out.map(m => m.replace(text, '').replace(/ {2,}/g, ' ').trim());
                out = out.filter(Boolean);
            }
        }
    }
    const outcome = s.phase === 'approved' ? 'approve' : s.phase === 'review' ? 'review' : 'continue';
    return { messages: out, answered, outcome, reviewReason: s.reviewReason, call: s.call, callReason: s.callReason, paidInterest: outcome !== 'continue' ? paidInterest(s.answers) : '', spanish: wroteSpanish };
}

/**
 * Sent when an applicant is approved: the link to book their call. The team
 * can rewrite it for the person before it goes (Staff → Buildy), as long as
 * the link stays in it.
 */
export function callInviteText(name: string, callLink: string): string {
    return 'Hi ' + firstName({ name }) + ', Thanks for applying! We’re excited to get to know you better.\n\n'
        + 'Here’s a link to book a short call with a member of the Build in El Salvador core team. Pick a time that works for you.\n' + callLink
        + '\n\nLooking forward to connecting and seeing how you can play a part in BIES! 🇸🇻';
}

/**
 * A reminder for an interview that stalled on the applicant's reply, sent
 * within WhatsApp's 24 hours (after that, the approved reminder template):
 * Buildy's last question again, so they can answer straight away.
 */
export function reminderText(name: string, lastPrompt: string): string {
    return 'Hi ' + firstName({ name }) + '! Just checking in. You started your Explorer application with BIES, but we didn’t get to finish our chat. '
        + 'Whenever you’re ready, reply here and we’ll pick up where we left off' + (lastPrompt.trim() ? ':\n\n' + lastPrompt.trim() : '.');
}

/**
 * The reminder template's words (WHATSAPP_TEMPLATE_REMINDER, approved by Meta
 * with {{1}} as the first name), as the transcript shows them. Sent when they
 * last wrote more than 24 hours ago, so it can't be edited.
 */
export function reminderTemplateText(name: string): string {
    return 'Hi ' + firstName({ name }) + ', you started your Explorer application with Build in El Salvador, but we didn’t finish our chat. '
        + 'Reply here whenever you’re ready and we’ll pick up where we left off.';
}

// ─── A reminder to book the call ─────────────────────────────────────────────

/**
 * For someone sent the call link who hasn't booked: the team's wording, in
 * their language. Within WhatsApp's 24 hours the team can edit it. After that
 * it goes as the template Meta approved with exactly these words
 * (WHATSAPP_TEMPLATE_CALL_REMINDER: {{1}} the first name, {{2}} the link).
 */
export function callReminderText(name: string, callLink: string, lang: 'en' | 'es'): string {
    const first = firstName({ name });
    return lang === 'es'
        ? '¡Hola, ' + first + '! Le escribimos para dar seguimiento a su solicitud de Explorer con Build in El Salvador. Vimos que aún no ha reservado su llamada de presentación, y nos encantaría conocerle.\n\n'
            + 'Puede reservar una hora aquí:\n' + callLink + '\n\nSi ninguna de las horas disponibles le funciona, responda aquí y buscamos una que sí.\n\n¡Esperamos hablar pronto con usted!'
        : 'Hi ' + first + '! Just following up on your Explorer application with Build in El Salvador. We noticed you haven’t scheduled your introductory call yet, and we’d love to connect.\n\n'
            + 'You can book a time here:\n' + callLink + '\n\nIf none of the available times work for you, just reply here and we’ll find a time that does.\n\nLooking forward to getting to know you!';
}

// ─── Buildy's own follow-ups ─────────────────────────────────────────────────
//
// When an applicant stops answering, Buildy follows up on its own, at most
// twice, while WhatsApp still allows a free-form message (within 24 hours of
// their last message), so no template is needed. Never at night in El Salvador.

const HOUR = 60 * 60 * 1000;
/** The first follow-up: this long after Buildy's unanswered question. */
export const FOLLOW_UP_AFTER = 2 * HOUR;
/** The last one: this long after the applicant's last message, before the window closes. */
export const LAST_FOLLOW_UP_AFTER = 20 * HOUR;
/** The last one never lands soon after another message from BIES. */
const FOLLOW_UP_GAP = 4 * HOUR;
/** Quiet hours, El Salvador time: from 9 pm to 8 am. */
const QUIET_FROM = 21, QUIET_UNTIL = 8;

const salvadorHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/El_Salvador', hour: 'numeric', hourCycle: 'h23' });
export function quietHours(at: Date): boolean {
    const hour = Number(salvadorHour.format(at));
    return hour >= QUIET_FROM || hour < QUIET_UNTIL;
}

/**
 * Which follow-up an interview is due, if any: 'first', 'last' or ''. The
 * caller has checked Buildy is running the interview and its last message is
 * the one waiting for an answer. A reminder the team sent counts as one.
 */
export function followUpDue(input: {
    now: Date; lastInboundAt: Date | null; lastOutAt: Date; remindedAt: Date | null; windowMs: number;
}): '' | 'first' | 'last' {
    const { now, lastInboundAt, lastOutAt, remindedAt, windowMs } = input;
    if (!lastInboundAt || quietHours(now)) return '';
    const t = now.getTime(), heard = lastInboundAt.getTime();
    if (t - heard >= windowMs) return '';
    // A reminder since their last message (Buildy's or the team's).
    const reminded = remindedAt && remindedAt.getTime() > heard ? remindedAt.getTime() : null;
    if (t - heard >= LAST_FOLLOW_UP_AFTER) {
        if (reminded && reminded - heard >= LAST_FOLLOW_UP_AFTER) return '';
        return t - lastOutAt.getTime() >= FOLLOW_UP_GAP ? 'last' : '';
    }
    return !reminded && t - lastOutAt.getTime() >= FOLLOW_UP_AFTER ? 'first' : '';
}

/**
 * A follow-up's words, with Buildy's question again so they can answer
 * straight away. In Spanish when Buildy was asking in Spanish (Claude runs
 * interviews in either language).
 */
export function followUpText(state: InterviewState, which: 'first' | 'last'): string {
    const first = firstName(state.applicant);
    const question = state.lastPrompt.trim();
    const spanish = /[¿¡]/.test(question);
    const end = question ? ':\n\n' + question : '.';
    if (spanish) {
        return which === 'first'
            ? '¡Hola, ' + first + '! Solo quería saber cómo va su solicitud de Explorer. Cuando pueda, responda aquí (puede escribir o enviar un mensaje de voz) y seguimos' + end
            : 'Hola, ' + first + ', un último recordatorio de Buildy: su solicitud de Explorer con Build in El Salvador aún no está terminada. Responda aquí cuando quiera y seguimos donde lo dejamos' + end;
    }
    return which === 'first'
        ? 'Hi ' + first + '! Just checking in on your Explorer application. Whenever you’re ready, reply here (typing or a voice message both work) and we’ll carry on' + end
        : 'Hi ' + first + ', one last reminder from Buildy: your Explorer application with Build in El Salvador isn’t finished yet. Reply here whenever you’re ready and we’ll pick up where we left off' + end;
}

/** Sent after the call: the invitation to the community group. */
export function groupInviteText(name: string, inviteLink: string): string {
    return 'Welcome to Explorer, ' + firstName({ name }) + '! Here’s your invitation to Builders in El Salvador, the BIES community WhatsApp group:\n' + inviteLink +
        '\n\nA group admin approves new members, so your request to join may take a little while.';
}

export function declineText(name: string, reason: string): string {
    return 'Hi ' + firstName({ name }) + ', thanks for telling us about yourself. We’ve reviewed your application and decided to decline Explorer membership for now.\n\n' +
        reason.trim() + '\n\nYou’re welcome to apply again if your circumstances change.';
}

/** Facts for the admin screen, in the applicant's own words. */
export function summarize(s: InterviewState) {
    const f = s.facts, p = s.profile, c = s.ctx;
    const where = f.moving && f.present !== true ? 'Moving' + (c.place && c.place !== 'El Salvador' ? ' to ' + c.place : ' here') + (c.when ? ' ' + c.when : '')
        : c.visiting ? 'Visiting' + (c.when ? ' ' + c.when : '')
        : f.present ? (c.place || 'El Salvador')
        : f.localBusiness ? 'Building' + (c.place ? ' in ' + c.place : ' here')
        : c.considering ? 'Thinking about moving'
        : f.present === false ? 'Lives abroad' : '';
    return {
        where, venture: f.venture, work: p.work, purpose: p.purpose, stage: p.stage, experience: p.experience,
        contribution: p.contribution, goal: p.goal, sector: c.sector, offRecord: Boolean(c.offRecord),
    };
}

// ─── Buildy's profile of the applicant ───────────────────────────────────────
//
// When the interview ends, Buildy scores how well the applicant fits BIES
// (0–100) and drafts notes for the call: what to ask, who to introduce, and
// openings for a bigger plan. Staff decide; the score only informs them. Every
// line comes from what the applicant said, as a key the admin screen words
// (in English or Spanish) with the applicant's own words as values.

/** One reason for the score: points it added (0 for something missing), and the words behind it. */
export interface FitSignal { key: string; points: number; value?: string }
export interface FitNote { key: string; value?: string }
export interface FitProfile {
    /** 0–100. */
    score: number;
    fit: 'strong' | 'good' | 'unclear' | 'weak';
    signals: FitSignal[];
    /** For the call: what to ask about and follow up on. */
    talkingPoints: FitNote[];
    /** Openings for a bigger plan. */
    upsell: FitNote[];
    /** Questions they asked that Buildy left for later or couldn't answer. */
    questions: string[];
    version: string;
}

export function fitProfile(s: InterviewState, interest = paidInterest(s.answers)): FitProfile {
    const f = s.facts, c = s.ctx, learned = summarize(s);
    // Their words, tidied: the whole answer to a question rather than the clause
    // Buildy noted (“suppliers and other bakers”, not “suppliers”).
    const clean = (text: string) => text.replace(/\s+([,.;])/g, '$1').replace(/([,;])(?=\S)/g, '$1 ').replace(/\s{2,}/g, ' ').trim().slice(0, 200);
    const answerTo = (key: string, noted: string) => {
        if (!noted) return '';
        const i = s.answerKeys.lastIndexOf(key), said = i >= 0 ? parts(s.answers[i] || '').said : '';
        return clean(said && normal(said).includes(normal(noted)) ? said.replace(/[.!\s]+$/, '') : noted);
    };
    // Asking about sponsorship or a bigger plan isn’t who they want to meet: that's an opening for the call.
    const goal = answerTo('goal', s.profile.goal);
    const p = { ...s.profile, work: clean(s.profile.work), experience: clean(s.profile.experience),
        goal: /\bsponsor\w*|\bmembership\b|\bbusiness directory\b/i.test(goal) ? '' : goal, contribution: answerTo('contribute', s.profile.contribution) };
    const signals: FitSignal[] = [];
    const add = (key: string, points: number, value = '') => { signals.push(value ? { key, points, value } : { key, points }); };
    // Tie to El Salvador (up to 35).
    if (f.present === true) add('lives', 35, [c.place && c.place !== 'El Salvador' ? c.place : '', c.years].filter(Boolean).join(', '));
    else if (f.localBusiness) add('building', 32, c.place);
    else if (f.moving && c.when) add('moving', 28, c.when);
    else if (f.moving) add('movingNoDate', 20);
    else if (c.considering) add('considering', 10, c.when);
    else if (c.visiting) add('visiting', 8, c.when);
    else if (c.diaspora) add('diaspora', 10);
    else add('noTie', 0);
    // What they do (up to 25).
    const venture = f.venture ? shownVenture(f.venture) : '';
    if (venture) add(f.launching ? 'starting' : 'venture', f.launching ? 20 : 25, venture);
    else if (c.investor) add('investor', 22);
    else if (p.work) add('work', 18, p.work);
    else if (c.student) add('student', 12);
    else add('noWork', 0);
    // What they can offer other members (up to 15). Running a business is experience to share.
    if (p.contribution) add('offers', 15, p.contribution);
    else if (p.experience) add('experience', 10, p.experience);
    else if (f.give || venture && !f.launching) add('offersSomething', 8);
    else add('noOffer', 0);
    // Who they want to meet (up to 15).
    if (p.goal) add('goal', 15, p.goal);
    else add('noGoal', 0);
    // How the interview went (up to 10).
    let manner = 10;
    if (c.steered) { manner -= Math.min(8, 4 * c.steered); add('steered', -Math.min(8, 4 * c.steered), String(c.steered)); }
    if (c.refusals) { manner -= 3; add('refused', -3); }
    if (manner === 10) add('clear', 10); else if (manner > 0) add('rest', manner);
    // Things the team should weigh.
    if (c.promo) add('promo', -15);
    if (c.leaving) add('leaving', -15);
    if (f.noPlans) add('noPlans', -10);
    const score = Math.max(0, Math.min(100, signals.reduce((n, x) => n + x.points, 0)));
    // Too little said to call it a fit either way.
    const thin = [learned.where, venture || p.work || (c.investor ? 'investor' : ''), p.contribution || p.experience, p.goal].filter(Boolean).length < 2;
    if (thin) add('incomplete', 0);
    const fit = score >= 80 && !thin ? 'strong' : score >= 60 && !thin ? 'good' : score >= 40 || thin && score >= 25 ? 'unclear' : 'weak';

    const talkingPoints: FitNote[] = [];
    const note = (list: FitNote[], key: string, value = '') => { list.push(value ? { key, value } : { key }); };
    if (f.moving && !c.when || c.considering) note(talkingPoints, 'askTiming');
    else if (f.moving && f.present !== true) note(talkingPoints, 'newcomer', c.when);
    if (!venture && !p.work && !c.investor) note(talkingPoints, 'askWork');
    else if (venture && !f.launching) note(talkingPoints, 'business', venture);
    else if (venture) note(talkingPoints, 'launch', venture);
    if (p.goal) note(talkingPoints, 'introduce', p.goal); else note(talkingPoints, 'askGoal');
    if (p.contribution) note(talkingPoints, 'share', p.contribution);
    if (c.promo) note(talkingPoints, 'promo');
    if (c.leaving) note(talkingPoints, 'leaving');
    if (c.offRecord) note(talkingPoints, 'offRecord');

    const upsell: FitNote[] = [];
    if (interest) note(upsell, 'asked', interest);
    if (venture && !f.launching || f.localBusiness && !f.launching) note(upsell, 'owner', venture);
    else if (venture) note(upsell, 'founder', venture);
    if (c.investor) note(upsell, 'investor');
    if (c.remote) note(upsell, 'remote');
    if (f.moving && f.present !== true || f.newArrival) note(upsell, 'newcomer');
    if (!upsell.length) note(upsell, 'explore');

    return { score, fit, signals, talkingPoints, upsell, questions: (c.forCall || []).slice(), version: BUILDY_VERSION };
}

/**
 * The introduction an admin posts in the community group, drafted from the
 * applicant's own words. A public bio from the form is used as written; an
 * applicant who asked to keep things off the record is welcomed by name only.
 */
export function introduction(s: InterviewState, publicBio = ''): string {
    return interviewWelcome({
        applicant: { ...s.applicant, bio: publicBio },
        turns: s.answers.map((text, i) => ({ text, interviewQuestion: s.answerKeys[i] || 'local' })),
        profile: s.profile, facts: s.facts, building: s.ctx.building,
    });
}

/** Claude's introduction (third person), welcomed in the group the way Buildy's own drafts are, with @Name for the mention. */
export function introductionFrom(s: InterviewState, text: string): string {
    return welcome({ ...s.applicant, bio: text });
}

// ─── Storage ─────────────────────────────────────────────────────────────────
// Sets don't survive JSON; store them as arrays.

export function serialize(s: InterviewState): string {
    return JSON.stringify({ ...s, asked: [...s.asked], ctx: { ...s.ctx, clarified: [...s.ctx.clarified] } });
}

export function deserialize(json: string, name: string): InterviewState {
    const base = newInterview(name);
    let raw: Partial<InterviewState> & { asked?: string[]; ctx?: Partial<Context> & { clarified?: string[] } } = {};
    try { raw = JSON.parse(json || '{}'); } catch { /* start over */ }
    return {
        ...base, ...raw,
        applicant: { ...base.applicant, ...raw.applicant },
        facts: { ...base.facts, ...raw.facts },
        profile: { ...base.profile, ...raw.profile },
        ctx: { ...base.ctx, ...raw.ctx, clarified: new Set(raw.ctx?.clarified || []) },
        asked: new Set(raw.asked || base.asked),
        answers: Array.isArray(raw.answers) ? raw.answers : [],
        answerKeys: Array.isArray(raw.answerKeys) ? raw.answerKeys : [],
    } as InterviewState;
}
