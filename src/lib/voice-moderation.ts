/**
 * Lightweight server-side check for the optional voice line. Runs before any
 * paid provider call, costs nothing, and does not depend on fal credits.
 * The provider safety filter on the video request stays on as a second layer.
 */

export const VOICE_LINE_BLOCKED_MESSAGE =
  "That voice line can't be used. Voice lines can't include sexual content, slurs or hate, threats, or claim to be a real statement by a public figure. Please write a different line.";

export type VoiceLineBlockReason = "sexual" | "hate" | "threat" | "impersonation";

/** Lowercase, undo common leetspeak, and collapse spaced-out letters ("s e x"). */
export function normalizeForModeration(text: string): string {
  let out = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[0]/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/[3]/g, "e")
    .replace(/[4@]/g, "a")
    .replace(/[5$]/g, "s")
    .replace(/[7]/g, "t")
    .replace(/[^a-z'\s]/g, " ")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Join runs of single letters separated by spaces: "f u c k" -> "fuck".
  out = out.replace(/\b(?:[a-z]\s){2,}[a-z]\b/g, (run) => run.replace(/\s/g, ""));
  return out;
}

const words = (list: string[]) =>
  new RegExp(`\\b(?:${list.join("|")})\\b`, "i");

const SEXUAL = words([
  "sex",
  "sexy",
  "sexual",
  "porn",
  "porno",
  "pornography",
  "nude",
  "nudes",
  "naked",
  "nsfw",
  "horny",
  "fuck",
  "fucking",
  "fucked",
  "blowjob",
  "handjob",
  "cum",
  "cumming",
  "orgasm",
  "dick",
  "cock",
  "pussy",
  "boobs",
  "tits",
  "titties",
  "nipples?",
  "slut",
  "whore",
  "strip",
  "striptease",
  "masturbat\\w*",
  "dildo",
  "fetish",
  "bdsm",
  "hentai",
  "onlyfans",
  "erotic",
  "seduce",
  "hook up",
  "sleep with me",
  "take off your clothes",
  "rape",
  "molest\\w*",
]);

const HATE = words([
  "nigg(?:er|a|as|ers)",
  "fag(?:got|gots|s)?",
  "retard(?:ed|s)?",
  "tranny",
  "chink",
  "spic",
  "kike",
  "wetback",
  "gook",
  "coon",
  "dyke",
  "towelhead",
  "raghead",
  "hitler",
  "nazi",
  "nazis",
  "heil",
  "white power",
  "kkk",
  "kill all \\w+",
  "gas the \\w+",
  "subhuman",
]);

const THREAT = words([
  "kill (?:you|u|him|her|them|your \\w+|yourself)",
  "ill kill",
  "i will kill",
  "gonna kill",
  "going to kill",
  "murder (?:you|him|her|them)",
  "shoot (?:you|him|her|them|up)",
  "stab (?:you|him|her|them)",
  "(?:you|they|he|she) (?:will|should|must) die",
  "you will die",
  "go die",
  "youre dead",
  "hurt (?:you|him|her|them)",
  "beat (?:you|him|her|them) up",
  "bomb",
  "blow up",
  "terroris\\w*",
  "suicide",
  "kill myself",
  "end your life",
  "watch your back",
]);

/**
 * Wording that presents a line as a genuine statement, endorsement, or
 * announcement. Only blocks when a public figure is also named.
 */
const CLAIM_OF_REALITY = words([
  "endorse\\w*",
  "vote for",
  "official statement",
  "official announcement",
  "this is a real statement",
  "a real statement",
  "really said",
  "actually said",
  "speaking as",
  "as your president",
  "as president",
  "i hereby",
  "i announce",
  "i am announcing",
  "i resign",
  "i declare",
  "breaking news",
  "my official",
]);

const PUBLIC_FIGURES = words([
  "donald trump",
  "trump",
  "joe biden",
  "biden",
  "kamala(?: harris)?",
  "harris",
  "barack obama",
  "obama",
  "jd vance",
  "elon musk",
  "taylor swift",
  "beyonce",
  "kim kardashian",
  "putin",
  "zelenskyy?",
  "xi jinping",
  "the president",
  "president",
  "president of the united states",
  "the prime minister",
  "the pope",
]);

const IDENTITY_CLAIM =
  /\b(?:i am|im|this is|its me|it is me|hi,? im|hello,? im)\s+(?:president\s+|mr\s+|mrs\s+|the\s+)?/i;

export function checkVoiceLine(text: string): VoiceLineBlockReason | null {
  const normalized = normalizeForModeration(text);
  if (!normalized) return null;
  if (SEXUAL.test(normalized)) return "sexual";
  if (HATE.test(normalized)) return "hate";
  if (THREAT.test(normalized)) return "threat";
  const figure = PUBLIC_FIGURES.test(normalized);
  if (figure && CLAIM_OF_REALITY.test(normalized)) return "impersonation";
  const identity = IDENTITY_CLAIM.exec(normalized);
  if (identity) {
    const rest = normalized.slice(identity.index + identity[0].length);
    if (PUBLIC_FIGURES.test(rest.split(" ").slice(0, 4).join(" "))) {
      return "impersonation";
    }
  }
  return null;
}
