// Explorer interview: Buildy's WhatsApp interviewer for free Explorer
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
}
/**
 * Buildy's call when an interview ends. It never declines anyone itself: a
 * "decline" call hands the application to the team, who are scored against.
 */
export type Call = '' | 'approve' | 'decline';
/** Stored with each call, so a score can be read per version of Buildy's rules. */
export const BUILDY_VERSION = '2026-12-03';
interface Snapshot { facts: Facts; profile: Profile }
export interface TurnOptions { autoApprove: boolean; supportEmail: string }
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

function introMessage(first: string): string {
  return 'Hi '+first+'! 👋 I’m Buildy, BIES’s AI assistant. I’ll ask a few quick questions so we can get to know you. If Explorer is a fit, I’ll send your group invitation right here.\n\n'+opening;
}
export function normal(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[’‘]/g,"'").trim();
}
function yesNo(text: string): boolean | null {
  const t=normal(text);
  if(/^(?:yes|yeah|yep|yup|absolutely|definitely|correct|si)(?:[!. ]*)$/.test(t))return true;
  if(/^(?:no|nope|not yet|none|nothing|no plans|nothing yet|not at the moment|neither)(?:[!. ]*)$/.test(t))return false;
  return null;
}
const placeNames=['El Salvador','San Salvador','Santa Ana','San Miguel','La Libertad','Puerto de La Libertad','El Tunco','El Zonte','El Sunzal','Mizata','El Cuco','Costa del Sol','Suchitoto','Santa Tecla','Antiguo Cuscatlán','Nuevo Cuscatlán','Soyapango','Mejicanos','Apopa','Ilopango','San Marcos','Escalón','San Benito','Santa Elena','Zaragoza','Juayúa','Ataco','Apaneca','Nahuizalco','Ahuachapán','Sonsonate','Chalatenango','Cuscatlán','Zacatecoluca','Cabañas','Ilobasco','San Vicente','Usulután','Morazán','Perquín','La Unión','Conchagua','Metapán','Chalchuapa','Tamanique'];
const places='(?:'+placeNames.map(normal).sort((a,b)=>b.length-a.length).join('|')+')';
const destination='(?:'+places+'|here|there|the country)';
const namedPlace=new RegExp('\\b'+places+'\\b');
const target=new RegExp('\\b'+destination+'\\b');
const locationOnly=new RegExp('^(?:in )?'+places+'$');
const roleLocation=new RegExp('\\b(?:in|based in|from my office in) '+places+'\\b');
const marketLocation=new RegExp('\\b(?:in|to|into|based in|serving) '+places+'\\b|\\b(?:here|there|locally)\\b');
const elsewhere=new RegExp('\\b(?:to|in) (?!'+destination+'\\b|the process\\b|business\\b|touch\\b|a month\\b|[a-z]+ weeks?\\b)[a-z][a-z-]*$');
const presence=new RegExp("^(?:yes[, ]+)?(?:(?:i|we) (?:live|reside|work|am|are)|i'm|we're|(?:i'm |we're )?(?:based|living|located)|currently|already|now|i moved|we moved|i arrived|we arrived) (?:already |currently |now )?(?:(?:living |based |located )?(?:in |to )?)?"+destination+'\\b');
const arrivalPlace='(?:'+places+'|here|the country)';
const newArrival=new RegExp("^(?:(?:i am|i'm|we are|we're) (?:brand |quite |fairly |relatively |pretty )?new (?:to "+arrivalPlace+"|here)|(?:(?:i|we)(?:'ve| have)? )?(?:just |recently )?(?:arrived|moved|relocated|settled) (?:back )?(?:(?:in|to) )?"+arrivalPlace+")(?=$|\\s*[-–—(]|\\s+(?:from|last|this|a |in |after|with|as |on |for |[0-9]))");
const absence=new RegExp("\\b(?:not|never|don't|do not|no longer) (?:currently |yet |actually )?(?:(?:live|living|based|located|residing|been|am) )?(?:in |to )?"+destination+"\\b|\\b(?:abroad|overseas|outside (?:of )?el salvador)\\b");
const foreignHome=/\b(?:i live|we live|i'm based|i am based|we're based|i'm|i am|we are|based|living) (?:currently )?in\s+([^,.;!?]+)/;
const move=/\b(?:mov(?:e|ing)|relocat(?:e|ing)|settling|residency (?:application|appointment|documents)|(?:applied|applying|filed|submitted).{0,28}residency)\b/;
const moveIntent=/\b(?:moving|relocating|settling|plan(?:ning)? to|preparing to|getting ready to|about to|will|residency|booked|signed a lease)\b/;
const uncertain=/\b(?:maybe|someday|one day|might|possibly|unsure|not sure|not certain|thinking about|if i|wish i|would move|would start|would love to move)\b/;
const negative=/\b(?:not|never|nothing|neither|cannot|can't|don't|haven't|aren't|won't|nope|no)\b/;
const thirdParty=/\b(?:my (?:friend|brother|sister|parent|cousin)|(?:they|he|she) (?:is|are|runs?|lives?))\b/;
const businessNoun=/\b(?:business|shop|company|bakery|cafe|coffeehouse|studio|firm|store|agency|startup|start-up|brand|restaurant|bar|farm|school|clinic|hotel|hostel|workshop|cooperative|platform|app|service|venture|project|practice|product|marketplace|tool|factory|operation|line|truck|kitchen|nonprofit|non-profit|foundation|brewery|gallery|salon|gym|enterprise|consultancy|software|wallet|exchange|academy|podcast|newsletter|coworking|co-working|festival|lodge|boutique)\b/;
const businessAction=/\b(open(?:ing|ed)?|start(?:ing|ed)?|launch(?:ing|ed)?|set(?:ting)? up|establish(?:ing|ed)?|register(?:ing|ed)?|build(?:ing)?|develop(?:ing)?|grow(?:ing)?|run(?:ning)?|own(?:ing)?|operat(?:e|ing)|found(?:ing|ed)|expand(?:ing)?)\s+(?:(?:an?|the|my|our|new|own)\s+)*([^,;.!?]+)/;
const ownedBusiness=/\b((?:i|we) have) (?:an?|my own|our own) ([^,;.!?]+)/;
const endOfLabel=new RegExp('\\s+(?:(?:in|to|into)\\s+)?'+destination+'\\b.*$|\\s+(?:with|because|where|which|next|soon|this year|to sell|for local|in|from)\\b.*$');
const skill=/\b(?:accounting|bookkeeping|marketing|design|software|coding|translation|carpentry|engineering|photography|fundraising|agriculture|livestock|accountant|designer|developer|welder|teacher|electrician|plumber|nurse|farmer|engineer|chef|architect|mechanic|technician|lawyer|baker|photographer|veterinarian)\b/;
const experience=/\b(?:experience (?:in|with|as)|background (?:in|as)|(?:years?|decades?) (?:of|in|as|at|working|making|managing|raising|doing|running|building|growing|teaching)|(?:i |we |i've |we've |i have |we have )?(?:worked|managed|taught|raised|farmed|trained|organized|organised|designed|built|led|speciali[sz]e|speciali[sz]ed)|i work (?:as|in|with|for))\b/;
const practice=/\b(?:i|we) (?:make|produce|grow|raise|repair|restore|install|sell|bake|roast|coordinate|manage|breed|source|develop)\b|\b(?:for|spent) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|several) years?\b/;
const contribution=/\b(?:(?:i|we) (?:can|could|would love to|would like to|am happy to|are happy to)|i'd (?:love|like) to|happy to|able to|i|we) (?:help|teach|mentor|connect|introduce|volunteer|share|offer|support|organi[sz]e|design|translate|coach|advise|train)\b|^(?:mentoring|helping|teaching|sharing|volunteering|connecting)\s+/;
const seeking=/\b(?:looking (?:for|to (?:meet|connect|find|learn))|(?:need|seeking|hoping for)|(?:hope|hoping|want|like|love|excited) to (?:meet|connect|find|learn|source|explore)|(?:meet|connect) with|my next step is)\b/;
const resource=/\b(?:testers?|users?|early adopters?|feedback|engineers?|introductions?|suppliers?|sources?|customers?|buyers?|growers?|farmers?|producers?|partners?|designers?|artists?|developers?|owners?|chefs?|publishers?|builders?|investors?|funding|permits?|financing|licenses?|licences?|sites?|locations?|distributors?|wholesalers?|mentors?|apprentices?|manufacturers?|illustrators?|advisors?|lawyers?|venues?|specialists?|equipment|landlords?|collaborators?|vets?)\b/;
const backgroundDetail=/\b(?:my first|i used to|i know how to|my specialty is|my role was|i(?:'ve| have)? [a-z]+ed|we(?:'ve| have)? [a-z]+ed|years? (?:at|of|in|as|with))\b/;
const curiosity=/\b(?:curious|just (?:browsing|looking around)|what(?:'s| is) (?:bies|build in el salvador|this (?:group|community))|what (?:does bies|do you)(?: guys)? do|tell me (?:more )?about (?:bies|the group|the community))\b/;
const aboutBies='Build in El Salvador is a community for entrepreneurs and people who help them build here. Members swap practical advice, meet at local events and introduce each other to people they’d like to work with.';

// Keep the concrete part of a reply. Generic enthusiasm and job titles alone
// can guide the next question, but several distinct details make a profile.
const genericWords=new Set(("i im i'm ive i've am a an my our we are is was have has had been it its it's they them me us with to for of in on from as at by about here there local other another some any new more people person everyone someone anyone members member community group bies entrepreneur entrepreneurs entrepreneurial founder founders business businesses company project venture idea something anything everything nothing things stuff experience experiences skills skill background value connections connection contacts networking network looking look curious just interested very really want would could can like love hope need know learn useful good great happy help helping support share sharing meet connect contribute start run open build building working work years year yes yeah no nope sure maybe fine ok okay funny humor thanks thank you more same answer said already and or that what whatever dunno idk not don't never much else").split(' '));
function hasDetail(s: string): boolean {
  return (s.match(/[a-z][a-z'-]*/g)||[]).some(word=>word.length>2&&!genericWords.has(word)&&!/^(?:just|also|add|lots?|kind|cool|awesome|great|nice|amazing|okay|lol|haha+|blah+|interests?|passionate|passion|about|ideas|anyone|someone|myself|yourself|learning|excited|interested|please|pretty|probably|wouldn't|rather|say|tell|that's|i'd|they're|there's|let's)$/.test(word));
}
function ventureFrom(s: string): { label: string; launching: boolean } | null {
  const activity=businessAction.exec(s)||ownedBusiness.exec(s);
  if(!activity){
    const owned=/^(?:my|our) (app|platform|software|tool|service|studio|shop|business|company|project)\b/.exec(s);
    return owned?{label:owned[1],launching:false}:null;
  }
  const object=activity[2].split(/\s+(?:that|which|named|called|designed to|to help)\s+/)[0].replace(endOfLabel,'').trim();
  if(!object||/^(?:in|at|on|for|with|from|into|to|out|around|by|across|through|one|another|it|that|this|them|some)\b/.test(object)||/\b(?:door|window|box|file|account|chat|link|form|eyes|mind|tab|laptop|phone|home|house)\b/.test(object))return null;
  const noun=businessNoun.exec(object);
  if(activity[1].endsWith(' have')&&(!noun||/\b(?:idea|plan|hopes?|interest|experience|connections?|job|friends?|in|at|for|from|with|to)\b/.test(object.slice(0,noun.index))))return null;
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
  const f=state.facts, p=state.profile, q=state.question, t=normal(text);
  const preferred=introducedName(text);
  if(preferred)state.applicant.preferredName=preferred;
  const simple=yesNo(t);
  if(simple!==null){
    if(q==='place')f.present=simple;
    if(q==='local'&&!simple)f.present=false;
    if(q==='future'&&!simple)f.noPlans=true;
    return;
  }
  const clauses=text.split(/[,;.!?\n]|\b(?:however|but|although|and)\b/i).map(s=>s.trim()).filter(Boolean);
  const foreign=clauses.some(s=>{
    s=normal(s);
    const home=foreignHome.exec(s);
    return home&&!absence.test(s)&&!target.test(home[1])&&!/^(?:the process|business|talks|touch|charge|need|tech|finance|marketing|software|agriculture|my|our|your|his|her|their|it|love|between)\b|^(?:a|an|the|this|that) (?:\w+ )?(?:year|semester|stage|phase|position|process|band|team|program|course|class|meeting|hurry|rush)\b/.test(home[1]);
  });
  if(foreign)f.present=false;
  for(const raw of clauses){
    const s=normal(raw).replace(/^(?:no|yes|yeah)[, ]+(?=(?:i|we)\b)/,'');
    if(thirdParty.test(s))continue;
    if(absence.test(s))f.present=false;
    if(negative.test(s)){
      if(/\b(?:neither|no (?:local )?plans?(?: yet| at all)?$|none of (?:these|those)|no connection to el salvador)\b/.test(s))f.noPlans=true;
      if(/\b(?:not|never|won't|no plans? to|don't plan to|not planning to|don't want to) (?:to )?(?:mov(?:e|ing)|relocat(?:e|ing))\b/.test(s)){f.noMove=true;f.moving=false;}
      if(/(?:start|open|launch|expand|bring).{0,35}(?:business|company|shop)|no (?:local )?business/.test(s)){f.noLocalBusiness=true;f.localBusiness=false;}
      continue;
    }
    if(uncertain.test(s))continue;
    const localWord=namedPlace.test(s)||(/\bthere\b/.test(s)&&!foreign&&f.present===false)||(/\b(?:here|the country)\b/.test(s)&&!foreign&&(f.present!==false||q==='place'));
    const placeOnly=locationOnly.test(s);
    if((presence.test(s)||placeOnly)&&!move.test(s)&&!absence.test(s)&&(localWord||q==='place'))f.present=true;
    if(newArrival.test(s)&&localWord){f.present=true;f.newArrival=true;}
    const foreignDestination=/\b(?:mov(?:ing|e)|relocat(?:ing|e)) (?:back )?to [a-z]/.test(s)&&!target.test(s);
    if(move.test(s)&&moveIntent.test(s)&&!foreignDestination&&(localWord||!elsewhere.test(s)&&(/\bresidency\b/.test(s)||['local','place','future','futureStep','connection','visit','localProject'].includes(q)))){
      f.moving=true;f.noMove=false;f.noPlans=false;
    }
    const venture=ventureFrom(s);
    if(venture){
      f.project=true;f.venture=venture.label;f.launching=venture.launching;
      const named=/\b(?:called|named)\s+["“']?([\p{L}\d][\p{L}\d'’ -]*?)(?=["”']?(?:\s+(?:which|that|in|for|to|with|so|because|here)\b|$))/iu.exec(raw);
      if(named)f.projectName=displayName(named[1].trim());
      if(hasDetail(venture.label)||f.projectName)p.work=venture.label;
      if(localWord&&marketLocation.test(s)){f.localBusiness=true;f.noLocalBusiness=false;f.noPlans=false;}
    }
    // A local expansion can refer back to the business in an earlier turn.
    if(f.project&&/\b(?:expand|expanding|launch|launching|open a branch|setting up a branch|open(?:ing)? (?:one|another|a second(?: one)?|a new one)|bring (?:it|my business|our business))\b/.test(s)&&localWord&&marketLocation.test(s))f.localBusiness=true;
    if(/\b(?:i am|i'm|we are|we're) (?:an? )?(?:entrepreneur|founder|freelancer|self[- ]employed)\b|\b(?:my|our) (?:own )?(?:business|company|startup)\b/.test(s))f.project=true;
    const isGoal=seeking.test(s)||(/\b(?:i|we)(?:'d| would)? (?:want|could use|love|like)\b/.test(s)&&resource.test(s)&&!venture);
    const purpose=projectPurpose(s,f,Boolean(venture),q==='purpose');
    if(purpose)p.purpose=purpose;
    if(f.project&&/\b(?:built|finished|tested|released|launched) (?:an? |the |my |our )?(?:first |working )?(?:prototype|pilot|beta|version|batch)\b|\b(?:prototype|pilot|beta) (?:is|was) (?:ready|live|running|complete)\b|\b(?:signed (?:a|the) lease|made (?:my|our) first sale)\b/.test(s))p.stage=s;
    const isContribution=contribution.test(s)&&!isGoal&&!/\b(?:figuring out|not sure|don't know|no idea)\b/.test(s);
    const isExperience=experience.test(s)||practice.test(s);
    const isRole=skill.test(s)&&/\b(?:i am|i'm|we are|work as|my background)\b/.test(s)||/^(?:(?:dairy|software|civil|local|graphic) )?(?:farmer|engineer|designer|chef|teacher|accountant)\b/.test(s);
    if(isRole){p.work=p.work||s;f.give=true;}
    if(isRole&&roleLocation.test(s))f.present=true;
    if(isContribution||isExperience)f.give=true;
    if(isGoal&&hasDetail(s.replace(seeking,'')))p.goal=s;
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
  {id:'health',re:/\b(?:nurs\w*|clinic|doctor|health\w*|medical|dentist|therap\w*|fitness|gym|yoga|wellness)\b/,goal:'Who would help most — other health professionals, people who’ve set up a business here?',clarify:'Do you work in a clinic, or run your own practice?'},
  {id:'learn',re:/\b(?:school|teach\w*|education|tutor\w*|students?|stud(?:y|ying)|universit\w*|uca|courses?)\b/,goal:'What are you hoping to get from BIES — people to learn from, an internship, a project to join?',clarify:'Are you teaching, studying, or building something in education?',person:true},
  {id:'make',re:/\b(?:potter\w*|ceramic\w*|crafts?|artisan\w*|textiles?|furniture|carpentry|woodwork\w*|jewel\w*|artist|art)\b/,goal:'Who would you like to meet — shops, hotels, other makers?',clarify:'Do you make and sell your own work?',person:true},
  {id:'media',re:/\b(?:marketing|media|photograph\w*|video\w*|content|branding|design\w*|copywrit\w*)\b/,goal:'Who would you like to work with here?',clarify:'Is that for your own business, or do you help other companies?',give:'marketing, branding or content',person:true},
  {id:'money',re:/\b(?:invest\w*|angel|vc|venture capital)\b/,goal:'What kind of founders or projects would you like to meet here?',clarify:'Do you invest yourself, or advise founders?',person:true},
  {id:'finance',re:/\b(?:finance|accounting|accountants?|bookkeep\w*|tax\w*|lawyers?|legal|attorney|notary)\b/,goal:'Who would you like to work with here — founders, small businesses, other professionals?',clarify:'Do you work for a firm, or for yourself?',give:'bookkeeping, taxes or legal questions',person:true}
];
const sectorOf=(text?: string)=>text?sectors.find(s=>s.re.test(normal(text))):undefined;
const sectorById=(id: string)=>sectors.find(s=>s.id===id);
const numberWord='(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|a few|several)';
const monthNames='january|february|march|april|june|july|august|september|october|november|december';
const whenRe=new RegExp('\\b(?:(?:next|this|in|by) (?:week|month|year|summer|spring|fall|autumn|winter|may|'+monthNames+')|in '+numberWord+' (?:weeks?|months?|years?)|(?:'+monthNames+')(?: 20\\d\\d)?|soon)\\b');
const offRecord=/\b(?:off the record|confidential|keep (?:it|this|that|my .+?) private|don't (?:share|mention|include|publish)|do not (?:share|mention|include|publish))\b/;
const spanish=(t: string)=>(t.match(/\b(?:vivo|tengo|soy|estoy|quiero|una|unos|hace|anos|negocio|empresa|trabajo|mudar\w*|para|pero|tambien|aqui|hola|gracias|buenas|proveedores|somos|tenemos)\b/g)||[]).length>=2;
const hasFigure=(t: string)=>new RegExp('\\b'+numberWord+'\\b').test(t)||whenRe.test(t);
const refusal=/\b(?:rather not|prefer not|don't want to (?:say|share)|not comfortable|none of your business|skip (?:this|that)|i'll pass)\b/;
const cap=(s: string)=>s?s[0].toUpperCase()+s.slice(1):s;
const withMonths=(s: string)=>s.replace(new RegExp('\\b(?:may|'+monthNames+')\\b','g'),cap);
function placeIn(text: string): string {
  const found=[...normal(text).matchAll(new RegExp('\\b'+places+'\\b','g'))].map(m=>placeNames.find(n=>normal(n)===m[0]));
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
  const place=placeIn(txt);
  const trip=/\b(?:visit\w*|trip|vacation|holiday)\b/.test(t);
  if(place&&!absence.test(t)&&!trip)c.place=place;
  if(trip&&!f.moving&&f.present!==true){c.visiting=true;if(f.present===null)f.present=false;}
  if(/\b(?:salvadoran|salvadorena?|guanaco|grew up in|born in|my (?:parents|family|mom|dad|mother|father|grandparents) (?:are|is|were|was) from)\b/.test(t))c.diaspora=true;
  if(/\b(?:student|studying|i study)\b/.test(t))c.student=true;
  if(/\b(?:investor|i invest|we invest|angel invest\w*|vc)\b/.test(t)){c.investor=true;f.give=true;p.work=p.work||t;}
  if(/\bremote(?:ly)?\b|digital nomad/.test(t))c.remote=true;
  if(offRecord.test(t))c.offRecord=c.offRecord||'new';
  if(f.localBusiness&&!before.facts.localBusiness&&/\bopen(?:ing)? (?:one|another|a second|a new one|a branch)|\bexpand\w*|\bbring (?:it|my business|our business)\b/.test(t))c.expanding=true;
  // Living here, said in ways the presence rule misses ("I've lived in
  // Suchitoto for 2 years", "I'm a student at UCA in San Salvador").
  if(f.present===null&&c.place&&place&&!trip&&!absence.test(t)&&/\b(?:(?:i|we)(?:'ve| have)? (?:been )?(?:living|lived|based|staying)|(?:study|studying|student|work|working|teach|teaching) (?:at|in)|(?:i'm|i am|we're|we are) (?:from|in)|i live)\b/.test(t))f.present=true;
  const years=new RegExp('\\bfor ('+numberWord+' (?:years?|months?))\\b').exec(t);
  if(years&&f.present&&!before.facts.present)c.years=years[1];
  const when=whenRe.exec(t);
  if(when&&(f.moving||f.launching||c.visiting))c.when=withMonths(when[0]);
  const from=/\b(?:moving|relocating|coming|move|moved) (?:here |over )?from ([A-Z][\p{L}]+(?: [A-Z][\p{L}]+)?)/u.exec(txt);
  if(from&&!placeIn(from[1]))c.from=from[1];
  const forWhom=/\b(?:app|platform|service|tool|software|product|marketplace|website) for ([a-z][a-z' ]{2,30}?)(?=$|[,.;!?]| (?:in|to|that|which|so|who|and)\b)/.exec(t);
  if(forWhom)c.forWhom=forWhom[1];
  const fromVenture=sectorOf(f.venture);
  if(fromVenture)c.sector=fromVenture.id;
  else if(!c.sector&&['local','fit','place','connection','future','visit'].includes(q))c.sector=sectorOf(txt)?.id||'';
  const gained=(Object.keys(p) as (keyof Profile)[]).some(k=>p[k]!==before.profile[k]);
  const substantive=(hasDetail(t)||hasFigure(t))&&!c.refusedNow&&yesNo(t)===null&&!/\?\s*$/.test(t);
  const workLike=t.split(/[,;.!]|\band\b/).some(clause=>/^(?:(?:ok(?:ay)?|fine|well|sure|so|yeah)\s+)*(?:(?:i|we) (?:do|work|run|own|make|sell|teach|build|design|manage|write|cook|grow|freelance)\b|(?:i'm|i am|we're|we are) (?:an?|the) (?!(?:\w+ )?student\b))/.test(clause.trim().replace(/\s+/g,' ')));
  if(substantive&&!gained){
    if(q==='fit'||(workLike&&!p.work&&q!=='goal')||(q==='goal'&&workLike)){if(!p.work)p.work=t;else if(!p.experience)p.experience=t;f.give=true;}
    else if(q==='goal')p.goal=t;
    else if(q==='purpose')p.purpose=t;
    else if(q==='background'){p.experience=t;f.give=true;}
    else if(q==='contribute'){p.contribution=t;f.give=true;}
    else if(q==='example'&&!f.venture){p.experience=t;f.give=true;}
  }
  // What they do, said in the first answers, is their work even when it
  // also counted as something else (“I teach English”).
  if(!p.work&&substantive&&workLike&&['local','place','connection','fit','future'].includes(q)){p.work=t;f.give=true;}
  if(!c.sector)c.sector=sectorOf(p.work||p.experience)?.id||'';
  if(when&&f.venture&&f.venture!==before.facts.venture)c.ventureWhen=withMonths(when[0]);
  // A stage question always records the answer as the stage.
  if(substantive&&q==='example'&&f.venture&&!p.stage)p.stage=t;
}
const tails=['nice.','love it.','great.'];
// One short, specific reaction to the newest thing the applicant shared.
// Nothing new or nothing specific means no reaction at all.
function acknowledge(before: Snapshot, txt: string): string {
  const text=reaction(before,txt);
  if(text&&text===state.lastAck)return '';
  state.lastAck=text;
  if(state.ctx.offRecord==='new'){state.ctx.offRecord='noted';return (text?text+' ':'')+'And noted — I’ll keep your group intro to just your name.';}
  return text;
}
function reaction(before: Snapshot, txt: string): string {
  const f=state.facts,p=state.profile,c=state.ctx,b=before.facts,t=normal(txt);
  const tail=()=>tails[state.ackTurn++%tails.length];
  if(c.refusedNow)return 'No problem.';
  if(f.venture&&f.venture!==b.venture&&hasDetail(f.venture)){
    if(c.expanding&&c.place)return 'Bringing your '+f.venture+' to '+c.place+' — exciting!';
    const label=normal(f.venture).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const where=c.place&&c.place!=='El Salvador'&&new RegExp(label+'[^,.;]{0,25}\\b(?:in|at|near) '+normal(c.place)+'\\b').test(t)?' in '+c.place:'';
    return cap((/^[aeiou]/.test(f.venture)?'an ':'a ')+f.venture+where)+' — '+tail();
  }
  if(f.present&&!b.present&&f.newArrival)return 'Welcome to '+(c.place||'El Salvador')+'!';
  if(f.present&&!b.present&&c.years)return cap(c.years)+' in '+(c.place||'El Salvador')+' — you must know it well by now.';
  if(f.moving&&!b.moving){
    if(/\b(?:mov\w*|com\w*|relocat\w*) back\b/.test(t))return 'Moving back'+(c.when?' '+c.when:'')+' — exciting!';
    if(c.from)return c.from+' to El Salvador — big move!';
    return c.when?cap(c.when)+' — exciting!':'Exciting move!';
  }
  if(p.stage&&p.stage!==before.profile.stage){
    const n=countPhrase(t);
    if(n)return /years?$/.test(n)?cap(n)+' — well established.':cap(n)+' already — great start.';
    return /\blease\b/.test(t)?'Signing the lease is a big step.':/^(?:not yet|no|nope|still)\b/.test(t)?'Makes sense.':'Good progress.';
  }
  if(p.experience&&p.experience!==before.profile.experience){
    const n=new RegExp('\\b'+numberWord+' years?\\b').exec(t);
    if(n)return cap(n[0])+' is a lot of experience.';
    if(!p.work||p.work===before.profile.work)return ['Love that.','Nice.','Good to know.'][state.ackTurn++%3];
  }
  if(p.contribution&&p.contribution!==before.profile.contribution)return 'That would be really useful to people here.';
  if(f.present&&!b.present&&c.place&&c.place!=='El Salvador')return c.place+' — '+tail();
  if(p.goal&&p.goal!==before.profile.goal)return 'Got it, that helps.';
  if(p.purpose&&p.purpose!==before.profile.purpose)return 'That makes sense.';
  if(p.work&&p.work!==before.profile.work)return ['Good to know.','Nice.','Thanks, that helps.'][state.ackTurn++%3];
  if(uncertain.test(t)&&!localFit())return 'No pressure!';
  return '';
}
function fitQuestion(): string {
  const f=state.facts,c=state.ctx;
  if(c.student)return 'What are you studying?';
  if(f.newArrival)return 'What are you working on these days?';
  if(f.moving)return 'What do you do for work — and is that what you’d like to do here too?';
  return 'What do you do — your own project, a job, or a skill you could share with other members?';
}
function goalQuestion(): string {
  const f=state.facts,sec=sectorById(state.ctx.sector);
  if(sec?.id==='learn'&&!state.ctx.student)return 'Who would you like to meet — other educators, schools, or founders who need training?';
  if(sec?.id==='stay'&&f.venture&&!f.launching)return 'Who would you like to meet — other hosts, tour operators, or people who could send you guests?';
  if(sec&&(f.venture||sec.person))return sec.goal;
  if(f.venture&&f.launching)return 'What would help most with getting your '+f.venture+' off the ground?';
  if(f.projectName)return 'Who would you like to meet through BIES to help with '+f.projectName+'?';
  return 'Who would you like to meet through BIES, and what would you like to do together?';
}
function stageQuestion(): string {
  const f=state.facts,c=state.ctx,s=c.sector,it=f.projectName||'your '+f.venture.replace(/^(?:small|little|tiny|new|own) /,'');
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
  const name=state.facts.projectName||'it',who=state.ctx.forWhom;
  return who?'What does '+name+' do for '+who+'?':'What does '+name+' do, and who’s it for?';
}
function backgroundQuestion(): string {
  if(state.facts.venture)return 'What’s your own background — how did you get into this?';
  if(state.profile.work)return 'How long have you been doing that, and what have you worked on?';
  return 'Is there something you’ve done that another member could learn from? One example is plenty.';
}
function giveQuestion(): string {
  const sec=sectorById(state.ctx.sector);
  return 'What could you help other members with? '+(sec?.give?'For example, '+sec.give+'.':'Even small things count, like translation, testing apps or local knowledge.');
}
function futureQuestion(): string {
  const f=state.facts,c=state.ctx;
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
  localProject:'For example, opening a branch, finding local partners, or moving the business here.'
};
const askedBack=(t: string)=>/\?\s*$/.test(t)||/^(?:how|what|why|who|when|where|is|are|do|does|can|could|will|would)\b/.test(t);
const faqs: [RegExp, () => string][]=[
  [/\b(?:cost|costs|price|how much|fees?|pay|paid|charge|free)\b/,()=>'Explorer is free. It gets you into Builders in El Salvador, the BIES community WhatsApp group, and invitations to selected BIES gatherings. BIES has paid memberships too, but you don’t need one for Explorer.'],
  [/\bwhy\b.*\b(?:ask\w*|need|want|know|questions?)\b|\bwhat(?:'s| is) (?:this|that|it) for\b/,()=>'Fair question! Explorer is for people living in, moving to or building in El Salvador, so I check that first. Your answers also help me draft a short intro for the group, and you’ll see and edit it before anyone else does.'],
  [/\bwho (?:can |will |gets to )?(?:see|read)\b|\b(?:private|confidential|public)\b|\bshared?\b/,()=>'The BIES team can read this chat. Nothing goes to the group until you’ve seen your intro and chosen what it says.'],
  [/\bhow (?:long (?:is|will|does) (?:this|it)|many (?:more )?questions)\b|\bmany more\b|\balmost done\b/,()=>'Not long — just a couple more questions.'],
  [/\b(?:bot|robot|ai|human|real person|automated)\b/,()=>'I’m Buildy, an AI assistant for BIES. A person on the team reviews anything I’m not sure about, and you can always email '+opts.supportEmail+'.'],
  [/\b(?:events?|meetups?|gatherings?)\b/,()=>'Explorer members get invitations to selected BIES gatherings, and the group is the easiest place to hear about them.'],
  [/\b(?:group|explorer|benefits?|what do (?:i|members) get)\b/,()=>'Explorer gets you into Builders in El Salvador, the BIES community WhatsApp group, where members swap advice and introductions, plus invitations to selected BIES gatherings.']
];
function lowerLead(text: string): string {return /^(?:Are|Is|What|Who|How|When|Where|Do|Does|Would|Tell|Have|In|Even|For|It|No|Roughly)\b/.test(text)?text[0].toLowerCase()+text.slice(1):text;}
function reAsk(lead: string, lower = true): void {push('Buildy',lead+(lower?lowerLead(state.lastPrompt):state.lastPrompt));}
function say(key: string, question: string, lead = ''): void {
  state.question=key;state.asked.add(key);state.lastPrompt=question;
  push('Buildy',(lead?lead+' ':'')+question);
}
export function reviewMessage(first: string): string {
  return 'Thanks, '+first+' — I’ve passed our chat to the BIES team so a person can take a look. You’ll hear back from them right here.';
}
function finish(lead: string): void {
  if(!opts.autoApprove){queueReview('Buildy had enough to approve, but auto-approval is switched off in Interview settings.',lead,'approve');return;}
  push('Buildy',(lead?lead+' ':'')+'Thanks, '+firstName(state.applicant)+' — that’s everything I need!');
  approve();
}
function nonLocalReason(): string {
  const f=state.facts,c=state.ctx,trip=c.when?' '+c.when:'';
  if(c.investor&&c.visiting)return 'Investor visiting El Salvador'+trip+'. Not living here or moving yet; the team should decide whether Explorer fits.';
  if(c.visiting)return 'Visiting El Salvador'+trip+'. No move or local business described yet.';
  if(c.diaspora)return 'Has family ties to El Salvador but hasn’t described a move or a local business.';
  if(f.present===false)return 'Lives abroad and hasn’t described a move or a business plan in El Salvador.';
  return 'The team needs to confirm how the applicant is connected to El Salvador.';
}
function interviewTurn(txt: string): void {
  const t=normal(txt), q=state.question, c=state.ctx;
  const before={facts:{...state.facts},profile:{...state.profile}};
  const onlyAsking=askedBack(t)&&!/[.!]\s+\S/.test(t.trim());
  if(!onlyAsking){remember(txt);understand(txt,before);}else c.refusedNow=false;
  const f=state.facts,p=state.profile,asked=state.asked;
  const gained=(Object.keys(p) as (keyof Profile)[]).some(k=>p[k]!==before.profile[k])||(['present','moving','localBusiness','project','give','venture'] as (keyof Facts)[]).some(k=>f[k]!==before.facts[k]);
  // Questions the applicant asks come first. If that was all they said,
  // answer and come back to the open question.
  let answer='';
  if(curiosity.test(t)&&!state.explained){answer=aboutBies;state.explained=true;}
  else if(askedBack(t)&&!/\bwhat do you mean\b|\bmean\?/.test(t)){const hit=faqs.find(([re])=>re.test(t));answer=hit?hit[1]():'Good question — the team can answer that better than I can. You can email them at '+opts.supportEmail+'.';}
  if(answer){push('Buildy',answer);if(!gained){reAsk('So, back to you: ');return;}}
  // The demo interview runs in English; Spanish goes straight to a person.
  if(spanish(t)){state.phase='review';state.reviewReason='The applicant wrote in Spanish. A team member should continue the conversation in Spanish.';push('Buildy','¡Gracias! Le paso nuestra conversación al equipo de BIES para que una persona te responda en español por aquí.');return;}
  if(!gained&&/^(?:hi|hello|hey|hola|buenas|good (?:morning|afternoon|evening))\b[^a-z]*(?:there|buildy|bies)?[^a-z]*$/.test(t)){reAsk('Hi! 👋 ',false);return;}
  if(/\bwhat do you mean\b|\bmean\?|^(?:huh|sorry)\??$/.test(t)&&clarifiers[q]){say(q,clarifiers[q]);return;}
  const ack=acknowledge(before,txt);
  const known=new Set(Object.values(p).filter(Boolean)).size, local=localFit(), fits=f.project||f.give;
  if(local&&fits&&known>=3&&(p.goal||asked.has('goal'))){finish(ack);return;}
  // A plain “yes” to the opening still needs the where.
  if(q==='local'&&yesNo(t)===true){say('place','Great! Are you living here already, or getting ready to move?');return;}
  // An empty answer gets one rephrase with an example, then Buildy moves on.
  const open=['fit','goal','background','example','purpose','contribute','connection','futureStep','visit','localProject','local'];
  const empty=!gained&&!c.refusedNow&&open.includes(q)&&(yesNo(t)!==null||!hasDetail(t)&&!hasFigure(t));
  c.empties=empty?c.empties+1:0;
  if(empty&&c.empties>=2){queueReview(local?'The team needs a concrete example of the applicant’s work or contribution.':'The team needs to confirm the applicant’s local plans.');return;}
  if(empty&&!c.clarified.has(q)){c.clarified.add(q);say(q,clarifiers[q]);return;}
  if(c.refusals>=2){queueReview('The applicant preferred not to share details about their work.',ack);return;}
  if(state.answers.length>=7){queueReview(fits?'The interview needs more detail about the applicant’s work or plans for a member introduction.':'The team needs a concrete example of the applicant’s project, experience or contribution.',ack);return;}
  if(!local){
    if(f.noPlans||(f.noMove&&f.noLocalBusiness)){queueReview('The interview did not establish a current move or business plan in El Salvador.',ack);return;}
    if(f.present===null){
      if(f.venture&&!asked.has('place')){say('place','Is your '+f.venture+' here in El Salvador, or somewhere else for now?',ack);return;}
      if(!asked.has('connection')){say('connection',p.work||f.give?'And are you living in El Salvador at the moment, or planning to be?':'What’s your connection to El Salvador at the moment — do you live here, are you planning a move, or building something here?',ack);return;}
    }else{
      if(c.visiting&&!asked.has('visit')){say('visit',visitQuestion(),ack);return;}
      if(!asked.has('future')&&!asked.has('visit')){say('future',futureQuestion(),ack);return;}
      if(f.venture&&!asked.has('localProject')&&!f.noLocalBusiness){say('localProject','Would you bring your '+f.venture+' to El Salvador? What would that look like?',ack);return;}
      if(['future','visit'].includes(q)&&!asked.has('futureStep')&&(yesNo(t)===true||/\b(?:i|we) (?:have|want|hope|plan|would)|i'd (?:like|love) to|thinking about|considering/.test(t))){
        say('futureStep',f.noMove?'What are you planning for the business here?':f.noLocalBusiness?'When are you hoping to make the move?':'What does that look like so far? Even rough timing helps.',ack);return;
      }
    }
    // Before handing over, make sure the team knows what they're after.
    if((c.investor||c.visiting||c.diaspora||f.venture||p.work)&&!p.goal&&!asked.has('goal')&&state.answers.length<5){say('goal',goalQuestion(),ack);return;}
    queueReview(nonLocalReason(),ack);return;
  }
  if(!fits){
    if(!asked.has('fit')){say('fit',fitQuestion(),ack);return;}
    if(c.refusedNow&&!p.goal&&!asked.has('goal')){say('goal','What are you hoping to find through BIES?',ack);return;}
    if(!asked.has('contribute')){say('contribute',giveQuestion(),ack);return;}
    if(!p.goal&&!asked.has('goal')){say('goal',goalQuestion(),ack);return;}
    queueReview('The team needs a concrete example of the applicant’s project, experience or contribution.',ack);return;
  }
  // A short topic like “coffee” gets the natural follow-up for that field.
  const shortTopic=!f.venture&&q==='fit'&&!c.clarified.has('topic')&&/^(?!.*\b(?:i|we|my|our|i'm|we're|it's)\b)[a-z][a-z' &-]{1,30}$/.test(t)&&t.split(/\s+/).length<=3;
  if(shortTopic){c.clarified.add('topic');say('fit',cap(txt.trim().replace(/[.!]+$/,''))+' — nice. '+(sectorById(c.sector)?.clarify||'Is that your own business, or the work you do?'));return;}
  // Follow the thread the newest answer opened before filling other gaps.
  const newWork=!f.venture&&p.work&&p.work!==before.profile.work;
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
  // Keep unsolicited sales and negated interest out of the free decision.
  const request=t.split(/[.;!?\n]/).find(s=>/\b(?:i want|we want|i would like|we would like|i'd like|we'd like|interested in|looking to)\b/.test(s)&&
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
function interviewWelcome(record: { applicant: { name: string; preferredName?: string; bio: string }; turns: { text: string; interviewQuestion: string }[]; profile: Profile; facts: Facts }): string {
  const member=record.applicant;
  if(member.bio)return welcome(member);
  const turns=record.turns;
  const keepPrivate=/\b(?:off the record|confidential|keep (?:it|this|that|my .+?) private|don['’]t (?:share|mention|include|publish)|do not (?:share|mention|include|publish))\b/i;
  if(turns.some(turn=>keepPrivate.test(turn.text)))return welcome({...member,bio:''});
  const sections: { work: string[]; background: string[]; goals: string[] }={work:[],background:[],goals:[]}, seen=new Set<string>();
  let used=0;
  for(const turn of turns){
    for(const raw of turn.text.split(/(?:[.!;]\s+|\n+)/)){
      const line=raw.trim().replace(new RegExp('^(?:i(?:[\'’]m| am)|my name is) '+firstName(member)+'\\b[,!.]?\\s*','i'),'').replace(/^(?:(?:yes|yeah|well|sure|i just told you)[,!.]\s*|and\s+)/i,'').replace(/^(?:mostly|mainly|ideally|honestly|basically|probably|really|ok(?:ay)?(?:,? fine)?)[,]?\s+/i,'').replace(/[.!;]+$/,'');
      const key=normal(line);
      if(!line||seen.has(key)||yesNo(line)!==null||!hasDetail(key)||/[?@<>]|https?:|(?:\d[\s()+-]*){7}/i.test(line))continue;
      // Hedges aren't introductions (“still figuring out what I can offer”).
      if(/\b(?:figuring out|not sure|don't know|no idea|rather (?:not|leave))\b/.test(key))continue;
      if(/\b(?:email|phone number|passport|password|home address|medical|diagnosed|bank account|application code|sponsorship|paid membership)\b/.test(key))continue;
      const goal=seeking.test(key)||/^(?:looking for|hoping to meet)/.test(key);
      const purpose=record.profile.purpose&&projectPurpose(key,record.facts,Boolean(ventureFrom(key)),turn.interviewQuestion==='purpose');
      const work=Boolean(ventureFrom(key))||presence.test(key)||newArrival.test(key)||purpose||move.test(key)||/\b(?:i(?:'m| am) an? (?:\w+ )?student|i(?:'m| am) studying|i study|originally from|i grew up in|i(?:'m| am) from|i co-?founded|i lead|i work (?:at|in)|my work|my company)\b/.test(key);
      const background=experience.test(key)||practice.test(key)||contribution.test(key)||skill.test(key)||backgroundDetail.test(key)||/\b(?:i studied|i spent|i've spent|my specialty|my background|i've been working)\b/.test(key);
      const contextGoal=key===record.profile.goal||turn.interviewQuestion==='goal'&&resource.test(key);
      if(!goal&&!work&&!background&&!contextGoal)continue;
      const section=work?'work':goal||contextGoal?'goals':'background';
      if(sections[section].length>=3)continue;
      let prose;
      if(contextGoal&&!goal&&!work&&/^(?!i\b|we\b)[^.!?]+$/i.test(line)){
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
      }else if(/^(?:looking|hoping|planning|moving|working|starting|opening|building|preparing)\b/i.test(line)){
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
        ctx: { place: '', years: '', when: '', ventureWhen: '', from: '', forWhom: '', sector: '', visiting: false, diaspora: false, student: false, investor: false, remote: false, expanding: false, offRecord: '', refusals: 0, empties: 0, refusedNow: false, clarified: new Set() },
        question: 'local', asked: new Set(['local']), lastPrompt: opening, answers: [], answerKeys: [],
        explained: false, phase: 'interview', reviewReason: '', ackTurn: 0, lastAck: '',
        call: '', callReason: '',
    };
}

/** Buildy's first message, sent when the applicant messages their code. */
export function greeting(s: InterviewState): string { return introMessage(firstName(s.applicant)); }

const helpRequest = /^(?:help|support|team|human|real person)[.!?]?$|\b(?:talk|speak) (?:with|to) (?:the team|a human|a person|someone at bies)\b/i;

/** Run one applicant message through the interview. Mutates and returns `s`. */
export function runTurn(s: InterviewState, text: string, options: TurnOptions): TurnResult {
    state = s; opts = options; out = [];
    const txt = text.trim().slice(0, 2000);
    const answered = s.question;
    if (txt && s.phase === 'interview') {
        if (helpRequest.test(txt)) {
            push('Buildy', 'You can reach the BIES team at ' + opts.supportEmail + ' — a person will reply there.');
            reAsk('Happy to keep going here too: ');
        } else {
            s.answers.push(txt);
            s.answerKeys.push(answered);
            interviewTurn(txt);
        }
    }
    const outcome = s.phase === 'approved' ? 'approve' : s.phase === 'review' ? 'review' : 'continue';
    return { messages: out, answered, outcome, reviewReason: s.reviewReason, call: s.call, callReason: s.callReason, paidInterest: outcome === 'approve' ? paidInterest(s.answers) : '' };
}

/** Message sent with an approval: free-form inside the 24-hour window. */
export function approvalText(name: string, inviteLink: string, byTeam: boolean): string {
    const first = firstName({ name });
    return (byTeam ? 'We’ve reviewed your application. Welcome to Explorer, ' : 'Welcome to Explorer, ') + first +
        '! You’re approved for free membership. Here’s your invitation to Builders in El Salvador, the BIES community WhatsApp group:\n' + inviteLink +
        '\n\nA group admin approves new members, so your request to join may take a little while.';
}

export function declineText(name: string, reason: string): string {
    return 'Hi ' + firstName({ name }) + ', thanks for telling us about yourself. We’ve reviewed your application and decided to decline Explorer membership for now.\n\n' +
        reason.trim() + '\n\nYou’re welcome to apply again if your circumstances change.';
}

export function paidFollowUpQuestion(offer: string): string {
    return 'You mentioned ' + offer + '. Would you like someone from the BIES team to follow up about that? Your Explorer invitation is already above.';
}

/** Facts for the admin screen, in the applicant's own words. */
export function summarize(s: InterviewState) {
    const f = s.facts, p = s.profile, c = s.ctx;
    const where = f.moving ? 'Moving' + (c.place && c.place !== 'El Salvador' ? ' to ' + c.place : ' here') + (c.when ? ' ' + c.when : '')
        : c.visiting ? 'Visiting' + (c.when ? ' ' + c.when : '')
        : f.present ? (c.place || 'El Salvador')
        : f.localBusiness ? 'Building' + (c.place ? ' in ' + c.place : ' here')
        : f.present === false ? 'Lives abroad' : '';
    return {
        where, venture: f.venture, work: p.work, purpose: p.purpose, stage: p.stage, experience: p.experience,
        contribution: p.contribution, goal: p.goal, sector: c.sector, offRecord: Boolean(c.offRecord),
    };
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
        profile: s.profile, facts: s.facts,
    });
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
