// The label normaliser, ported from the prototype (design/prototype/.../search.js). It runs in two
// places: in the browser, for search and for showing how a label will be saved, and in the API,
// which normalises every label given with an upload itself (the browser decides nothing).
//
// Labels and searches share these rules:
//  - lowercase; a sentence keeps at most 20 words; trailing punctuation is dropped
//  - a single word is reduced to its base form: plurals to the singular, verbs to the plain form
// A query is one label, or several joined with "/": the images carrying ALL of them.
//
// Saving a label (labelToSave) never swaps one word for another (Sahor, 2026-11-24): no spelling
// correction, and no verb forms reduced, since `rose`, `saw`, `left` and `used` are words in their own
// right. Only a plural becomes its singular, and only when the singular is a known word. Search
// (normLabel, parseQuery) may still correct a typo and reduce verbs against the vocabulary (common
// words + every word already used in a label), so the search route, when it's built, must also look
// for the words as typed.
//
// The API never calls learnLabel: its vocabulary is the built-in one only, the same for everyone, and
// never learns from what people type. Learning only from opened labels comes later (plan.md, stage 1).
// Still open, for the upload panel: capitals, exception lists, and spelling suggestions offered as a
// "did you mean…?" the person accepts.

/**
 * Saved with every label (normaliser_version), so labels can be normalised again if the rules change.
 * 1: normLabel, with spelling correction (staging only, 2026-11-20 to 2026-11-24). 2: labelToSave.
 * 3: a curly apostrophe inside a word is an apostrophe (pull request 26).
 */
export const normaliserVersion = 3;

const BI_MAX_WORDS = 20;
const CJK = /[\u3400-\u9fff\uac00-\ud7af\u3040-\u30ff\uf900-\ufaff]/;

/** Whether text is written without spaces between words: Chinese, Japanese or Korean. */
export const writtenWithoutSpaces = (text: string) => CJK.test(text);

/**
 * The apostrophe phones and editors type (’) written as a plain one where it's inside a word, so
 * "women’s" is one word, as "women's" is. Curly quotes around a word stay punctuation.
 */
export const plainApostrophes = (text: string) => text.replace(/(?<=\p{L})[’ʼ](?=\p{L})/gu, "'");

const BI_WORDS = ('a about above across after again against air all alone along always am among an and animal animals another any are arm arms around art as at away baby back bad bag ball bar bare be beach bed bedroom before behind being below beside between big bird birds black blank blue boat body bodies book books bottle box boy bread bridge bright brother brown building burn bus but by cake camera can car card cat chair child children church city clean clock close closed cloth clothes cloud coat coffee cold colour color company corner could country crowd cup curtain dance dark daughter day dead death desk did do dog door down dream dress drink dry each ear early earth eat edge empty end evening every eye eyes face fall family far father field fire fish flag floor flower flowers fly food foot for forest friend from front fruit full game games garden girl glass go gold good green grey ground group hair half hand hands happy hard has hat have he head heart heavy her here high hill him his history hole home horse hot house how i ice if image images in inside interior intimacy into is it its jacket key kiss kitchen knife lake lamp land last late leaf leg legs letter life light like line lip lips little live long look lost love low machine made make mall malls man many map me memory men mirror money moon morning mother mountain mouth much music my name near neck new night no nobody not nothing now nude object objects of off office old on one only open or orange other our out outside over own page paint painting paper park party past people performance person phone photo photograph picture piece pink place plant plate pool portrait portraits pose power private public purple quiet rain red river road rock room rope round run runway sad same sand school sea seat see shadow she ship shirt shoe shoes shop short sign silence silver sister sit skin sky sleep small smile smoke snow so soft some someone something son song sound space speak stage stair stairs stand standing star still stone stop store street string sun table tables talk tall tea the their them then there these they thing things this those through time to together tomorrow tongue too tooth top touch towel town toy train tree trees two under uniform up us very view wait walk wall walls war warm was watch water way we weather were what when where white who whose why wife wind window windows wine winter with woman women wood word work world write year yellow yes yesterday you young your').split(' ');
const BI_VERBS = 'ask bake bark bathe beg begin bend bite bleed blow boil break breathe bring build burn buy call carry catch change chase chew choose clap climb close collect come cook count cover crawl cry cut dance dig dive draw dream dress drink drive drop dry eat fall feed feel fight fill find fish float fly fold follow forget freeze give glow go grow hang hate hear hide hit hold hop hope hug hunt hurry jump keep kick kneel knit know laugh lay lead lean leave lie lift listen live lose love make marry meet melt mix move need open pack paint pass pay pick plan play pour pray pull push put read rest ride ring rise roll run rush say scream see sell send sew shake shine shoot shop shout show shut sing sink sit skip sleep slide smell smile smoke sneeze speak spend spill spin spit split stand stare start stay steal step stick stir stop study swim swing take talk taste teach tear tell think throw tie touch try turn type wait wake walk wash watch wave wear weep win wish work worry write yell'.split(' ');
const VOCAB = new Set([...BI_WORDS, ...BI_VERBS]);
function learn(words: string[]) { words.forEach(w => { if (/^[a-z]+$/.test(w)) VOCAB.add(w); }); }

function dist(a: string, b: string, max: number) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  // One flat table, row by row: d[i][j] is at i * width + j.
  const width = b.length + 1;
  const d = new Array<number>((a.length + 1) * width).fill(0);
  const at = (i: number, j: number) => d[i * width + j] ?? 0;
  for (let i = 0; i <= a.length; i++) d[i * width] = i;
  for (let j = 1; j <= b.length; j++) d[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, at(i - 2, j - 2) + 1);
      d[i * width + j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
  }
  return at(a.length, b.length);
}
function correct(w: string) {
  if (!/^[a-z]+$/.test(w) || w.length < 4 || VOCAB.has(w)) return w;
  const max = w.length >= 8 ? 2 : 1;
  let best = w, bd = max + 1;
  /* A word still being typed is not a typo: never complete a prefix into a longer word. */
  VOCAB.forEach(v => { if (v.length > w.length && v.startsWith(w)) return; const k = dist(w, v, max); if (k < bd || (k === bd && v[0] === w[0] && best[0] !== w[0])) { bd = k; best = v; } });
  return bd <= max ? best : w;
}

const KEEP = new Set(['news','series','species','glasses','scissors','trousers','pants','jeans','shorts','clothes','arts','physics','politics','ethics','lens','canvas','chaos','gas','bus','yes','this','his','its','is','was','us','plus','always','perhaps','across','thus','glass','grass','dress','kiss','press','class','loss','moss','cross','mass']);
const ADJ = new Set(['red','blue','green','black','white','yellow','pink','grey','gray','gold','silver','purple','brown','beige','orange','dark','light','soft','hard','warm','cold','old','new','young','dead','alive','alone','still','wet','dry','tall','small','big','long','short','quiet','loud','bright','pale','calm','slow','fast','blank','empty','full','nude','bare','raw','hot','late','early','lost','far','near','high','low','deep','flat','open','shut','closed','free','wild','tender','private','public','happy','sad','good','bad','heavy','clean','round','intimacy','silence','history','memory','performance','love','death','life']);
const IRREG: Record<string, string> = { man:'men', woman:'women', child:'children', person:'people', foot:'feet', tooth:'teeth', mouse:'mice', goose:'geese', leaf:'leaves', knife:'knives', life:'lives', wife:'wives', wolf:'wolves', shelf:'shelves', half:'halves', thief:'thieves', loaf:'loaves', ox:'oxen', sheep:'sheep', fish:'fish', deer:'deer' };
const IRREG_BACK: Record<string, string> = Object.fromEntries(Object.entries(IRREG).map(([s, p]) => [p, s]));

function singular(w: string) {
  if (Object.hasOwn(IRREG_BACK, w) && IRREG_BACK[w] !== w) return IRREG_BACK[w] ?? w;
  if (KEEP.has(w) || w.length < 3 || /(ss|us|is|ous|ics)$/.test(w)) return w;
  if (/[^aeiou]ies$/.test(w) && w.length > 4) return w.slice(0, -3) + 'y';
  if (/(ches|shes|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}
const IRREG_VERB: Record<string, string> = { ran:'run', went:'go', gone:'go', goes:'go', does:'do', did:'do', done:'do', has:'have', had:'have', was:'be', were:'be', been:'be', saw:'see', seen:'see', ate:'eat', eaten:'eat', drank:'drink', drunk:'drink', swam:'swim', sang:'sing', sung:'sing', rang:'ring', began:'begin', begun:'begin', came:'come', became:'become', gave:'give', given:'give', took:'take', taken:'take', made:'make', wrote:'write', written:'write', rode:'ride', ridden:'ride', drove:'drive', driven:'drive', rose:'rise', risen:'rise', spoke:'speak', spoken:'speak', broke:'break', broken:'break', chose:'choose', chosen:'choose', froze:'freeze', frozen:'freeze', woke:'wake', stole:'steal', stolen:'steal', wore:'wear', worn:'wear', tore:'tear', torn:'tear', threw:'throw', thrown:'throw', grew:'grow', grown:'grow', knew:'know', known:'know', flew:'fly', flown:'fly', drew:'draw', drawn:'draw', blew:'blow', fell:'fall', fallen:'fall', held:'hold', told:'tell', sold:'sell', sat:'sit', stood:'stand', felt:'feel', kept:'keep', slept:'sleep', wept:'weep', left:'leave', meant:'mean', met:'meet', fed:'feed', led:'lead', bled:'bleed', fought:'fight', bought:'buy', brought:'bring', thought:'think', caught:'catch', taught:'teach', found:'find', built:'build', sent:'send', spent:'spend', bent:'bend', lost:'lose', paid:'pay', said:'say', laid:'lay', heard:'hear', hid:'hide', hidden:'hide', bit:'bite', bitten:'bite', slid:'slide', shook:'shake', shaken:'shake', shone:'shine', shot:'shoot', hung:'hang', swung:'swing', stuck:'stick', sank:'sink', sunk:'sink', spun:'spin', spat:'spit', dug:'dig', won:'win', lay:'lie', lain:'lie', dying:'die', lying:'lie', tying:'tie' };
const KEEP_ING = new Set(['building','ceiling','morning','evening','wedding','painting','thing','king','ring','string','spring','wing','sing','bring','swing','sting','nothing','something','anything','everything','sibling','darling','pudding','clothing','during','ping','interesting','feeling','meaning','beginning','ending','opening','drawing','writing','reading','setting','landing','dwelling','bedding','railing','herring','duckling','seedling','offspring','awning','lightning']);
const KEEP_ED = new Set(['bed','red','shed','sled','fed','led','wed','need','seed','speed','feed','breed','weed','greed','bleed','reed','deed','naked','sacred','wicked','hundred','beloved','rugged','ragged','crooked','kindred','shred','bred','sped','fled','bled']);
const DOUBLE = /([bdgklmnprtz])\1$/;

function pick(cands: (string | null)[]) { for (const c of cands) if (c && c.length >= 2 && VOCAB.has(c)) return c; return null; }

/* A verb form back to its plain form. Returns null when the word does not look like one. */
function verbBase(w: string): string | null {
  if (Object.hasOwn(IRREG_VERB, w)) return IRREG_VERB[w] ?? null;
  if (/ing$/.test(w) && w.length >= 5 && !KEEP_ING.has(w)) {
    const b = w.slice(0, -3);
    const cvc = !DOUBLE.test(b) && /^[^aeiou]*[aeiou][^aeiouwxy]$/.test(b);
    const found = pick([DOUBLE.test(b) ? b.slice(0, -1) : null, cvc ? b + 'e' : null, b, b + 'e']);
    if (found) return found;
    if (DOUBLE.test(b)) return b.slice(0, -1);
    return /[^aeiou][aeiou][^aeiouwxy]$/.test(b) && b.length <= 4 ? b + 'e' : b;
  }
  if (/ed$/.test(w) && w.length >= 4 && !KEEP_ED.has(w)) {
    if (/[^aeiou]ied$/.test(w)) return w.slice(0, -3) + 'y';
    const b = w.slice(0, -2);
    const cvc = !DOUBLE.test(b) && /^[^aeiou]*[aeiou][^aeiouwxy]$/.test(b);
    const found = pick([DOUBLE.test(b) ? b.slice(0, -1) : null, cvc ? w.slice(0, -1) : null, b, w.slice(0, -1)]);
    if (found) return found;
    if (DOUBLE.test(b)) return b.slice(0, -1);
    return /[^aeiou][aeiou][^aeiouwxy]$/.test(b) && b.length <= 4 ? w.slice(0, -1) : b;
  }
  return null;
}

/* One word to its base form: plurals to the singular, verb forms to the plain verb. */
function lemma(w: string) {
  if (ADJ.has(w) || KEEP.has(w)) return w;
  const v = verbBase(w);
  if (v) return v;
  if (/oes$/.test(w) && VOCAB.has(w.slice(0, -2))) return w.slice(0, -2);
  const s = singular(w);
  if (ADJ.has(s)) return w;
  return s;
}

function words(raw: string) {
  return plainApostrophes(String(raw || '').toLowerCase())
    .replace(/\([^)]*\)/g, '')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .trim().split(/\s+/).filter(Boolean);
}

export function normLabel(raw: string) {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (CJK.test(str)) return str.replace(/\s+/g, ' ');
  const raw0 = words(str).slice(0, BI_MAX_WORDS);
  if (!raw0.length) return '';
  const first = raw0[0] ?? '';
  if (raw0.length === 1) { const l = lemma(first); return VOCAB.has(l) ? l : lemma(correct(first)); }
  const ws = raw0.map(correct);
  return ws.join(' ');
}

/**
 * A label as it's saved (version 2): lowercase, punctuation dropped, at most 20 words, and nothing
 * swapped. Version 1 corrected spelling and reduced verbs, so it saved `test` as `rest`, `sofa` as
 * `soft`, `used` as `us` and `Texas` as `texa`. Now a single word becomes its singular only when that's
 * a known word (`Bedrooms` to `bedroom`) or an irregular plural (`children` to `child`); anything else
 * is kept as typed.
 */
export function labelToSave(raw: string) {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (CJK.test(str)) return str.replace(/\s+/g, ' ');
  // A dash or an apostrophe on its own is punctuation, not a word.
  const ws = words(str).filter((w) => /[\p{L}\p{N}]/u.test(w)).slice(0, BI_MAX_WORDS);
  const first = ws[0];
  if (first === undefined) return '';
  return ws.length === 1 ? singularToSave(first) : ws.join(' ');
}

/**
 * The forms one search term may match, best first, for the search route: as a label is saved
 * (labelToSave, nothing swapped), then the normaliser's own form (normLabel: verb forms reduced, and a
 * typo corrected toward the built-in words). Labels are saved as typed since version 2, so the first
 * form finds them; the second finds the labels version 1 saved. Learns nothing.
 */
export function searchForms(term: string): string[] {
  return [...new Set([labelToSave(term), normLabel(term)].filter((form) => form.length > 0))];
}

/* A plural to its singular, only when that's sure: an irregular plural, or a singular in the vocabulary. */
function singularToSave(w: string) {
  if (KEEP.has(w) || ADJ.has(w)) return w;
  const s = singular(w);
  if (s === w || ADJ.has(s)) return w;
  return Object.hasOwn(IRREG_BACK, w) || VOCAB.has(s) ? s : w;
}

export function parseQuery(raw: string) {
  return [...new Set(String(raw || '').split('/').map(s => {
    const t = s.trim().toLowerCase();
    return t && !/\s/.test(t) && t.length > 1 ? (/^[a-z]+$/.test(t) && !VOCAB.has(t) && !VOCAB.has(lemma(t)) ? t : normLabel(t)) : normLabel(t);
  }).filter(Boolean))];
}

/** Teaches the speller a label's words, so they are never "corrected". */
export function learnLabel(label: string) { learn(words(label)); }

['film', 'poster', 'masculinity', 'femininity', 'uniform', 'still', 'life', 'apartment', 'apple'].forEach(w => VOCAB.add(w));
