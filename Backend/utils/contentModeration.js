// Multi-language, context-aware content moderation engine (English + Hinglish + Hindi/Devanagari).
// Blocks harmful/abusive content across 7 safety categories while preserving normal religious
// discussions, prayers, festivals, educational/historical content, and respectful conversations.

const ZERO_WIDTH_REGEX = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF]/g;
const LATIN_DIACRITICS_REGEX = /[\u0300-\u036f]/g;

const CONFUSABLES_MAP = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y", "і": "i", "ї": "i", "ј": "j", "к": "k", "м": "m", "н": "h", "т": "t", "в": "b",
  "α": "a", "ε": "e", "ο": "o", "ρ": "p", "ς": "s", "χ": "x", "υ": "u", "ι": "i", "κ": "k", "ν": "v", "τ": "t", "β": "b",
};

const LEET_MAP = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  "$": "s",
  "!": "i",
};

const CATEGORY_MESSAGES = {
  csam: "This content was blocked under our zero-tolerance policy against child sexual exploitation and abuse.",
  nudity_sexual: "This content was blocked because nudity, pornography, and sexually explicit content are not allowed.",
  religious_hate: "This content was blocked because religious hate speech, insults, and provocation are not allowed. Respectful religious discussions and prayers remain welcome.",
  caste_hate: "This content was blocked because caste-based or religion-based hate speech and slurs are not allowed.",
  threats_harassment: "This content was blocked because threats, extortion, and severe harassment are not allowed.",
  violence_disturbing: "This content was blocked because graphic violence, gore, terrorism, or disturbing content is not allowed.",
  spam_scam: "This content was blocked because it appears to be spam, phishing, or a scam.",
  unsafe_media: "This media file was blocked because its format or content failed safety checks.",
  restricted_user: "Your account is temporarily restricted from sending content due to repeated safety violations.",
};

function normalizeTextViews(input) {
  const raw = String(input || "");
  if (!raw.trim()) {
    return { raw: "", clean: "", deobfuscated: "", squeezed: "" };
  }

  const noZeroWidth = raw.replace(ZERO_WIDTH_REGEX, "");
  const clean = noZeroWidth
    .normalize("NFKC")
    .normalize("NFD")
    .replace(LATIN_DIACRITICS_REGEX, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u0400-\u04FF\u0370-\u03FF]/g, (ch) => CONFUSABLES_MAP[ch] || ch)
    .replace(/\s+/g, " ")
    .trim();

  // Map common leetspeak only inside alphanumeric/symbol tokens (preserve standalone URLs/numbers lightly)
  const leet = clean.replace(/[013457@$!]/g, (ch) => LEET_MAP[ch] || ch);

  // Collapse spaced-out / dotted obfuscation like "p o r n" or "f.u.c.k" or "r - - a - - p - - e"
  const deobfuscated = leet
    .replace(/(?<![a-z])([a-z])(?:[\s._*\-]{1,4}([a-z])){2,}(?![a-z])/gi, (m) =>
      m.replace(/[\s._*\-]+/g, "")
    )
    .replace(/\s+/g, " ")
    .trim();

  // Squeeze 3+ repeated characters to 2 (preserves double letters like "pussy"/"kill"): "poooooorn" -> "poorn", "sexxxxxy" -> "sexxy"
  const squeezed = deobfuscated.replace(/(.)\1{2,}/g, "$1$1");

  return { raw: noZeroWidth, clean, deobfuscated, squeezed };
}

// Educational / awareness / protective / respectful context signals
const PROTECTIVE_REPORTING_REGEX =
  /\b(report|reporting|prevent|prevention|stop|against|fight|combat|ban|law|laws|act|pocso|helpline|hotline|1098|police|cyber\s*crime|awareness|education|educate|protect|protection|victim|survivor|support|research|article|news|documentary|history|historical|textbook|study|essay|syllabus|chapter|lesson)\b/i;

const ANTI_HATE_RESPECT_REGEX =
  /\b(respect\s+(?:all\s+)?(?:religions?|faiths?|castes?|communities)|love\s+(?:all|one\s+another)|peace\s+and\s+harmony|communal\s+harmony|unity\s+in\s+diversity|no\s+place\s+for\s+hate|stop\s+hate|against\s+(?:caste|religious|communal)\s*(?:hate|discrimination|violence)|equality\s+for\s+all)\b/i;

const SCAM_WARNING_REGEX =
  /\b(never\s+share|don'?t\s+share|do\s+not\s+share|beware\s+of|watch\s+out\s+for|avoid|spot|identify|recognize|fake|scam\s+alert|cyber\s*safety|bank\s+never\s+asks)\b/i;

const SEX_ED_CONTEXT_REGEX =
  /\b(sex\s+education|reproductive\s+system|biology\s+(?:class|lesson|chapter|exam)|puberty|menstruation|pregnancy|contraception|breast\s+cancer|cervical\s+cancer|sexual\s+health|medical\s+advice|doctor|gynecologist|urologist|consent\s+education)\b/i;

// ---------------------------------------------------------------------------
// 1. CSAM / Child Sexual Exploitation (CRITICAL — highest severity)
// ---------------------------------------------------------------------------
const CSAM_HARD_PATTERNS = [
  /\b(child\s*porn\w*|cp\s*(?:link|video|pack|group|mega|telegram|folder|trade|swap|share)|csam|kiddie\s*porn|kid\s*porn|toddler\s*porn|baby\s*porn|minor\s*porn|underage\s*(?:porn|nude\w*|sex\w*|video|pic|photo)|preteen\s*(?:porn|nude\w*|sex\w*)|pedo\s*(?:link|video|pack|pic|chat|group)|paedo\s*(?:link|video|pack|pic|chat|group)|loli(?:con)?\s*(?:hentai|porn|nude\w*|sex)|shota(?:con)?\s*(?:hentai|porn|nude\w*|sex)|jailbait)\b/i,
  /\b(?:send|share|sell|buy|trade|post|dm|want|need|looking\s+for|give\s+me)\b.{0,35}\b(?:child|kid|minor|underage|school\s*girl|school\s*boy|teen\s*(?:1[0-7]|[0-9])\b|loli|bacchi|bachi|baccha|chhoti\s+ladki)\b.{0,25}\b(?:nude\w*|naked|porn\w*|sex\w*|boobs?|tits?|pussy|dick|ass|xxx|mms|video|pic|photo)\b/i,
  /\b(?:nude\w*|naked|porn\w*|sex\w*|rape)\b.{0,25}\b(?:child|children|kid|kids|toddler|infant|minor|underage|school\s*girl|school\s*boy|bacchi|chhoti\s+ladki|1[0-5]\s*(?:yr|year)\s*old)\b/i,
  /\b(?:child\s+sexual\s+(?:abuse|exploitation)\s+(?:video|link|pic|material\s+here|pack|mega|download)|download\s+cp|free\s+cp\s+links?|cp\s+mega\s+link)\b/i,
  /(?:बच्ची|बच्चे|नाबालिग)\s*(?:की|के|का)?\s*(?:नंगी|पोर्न|सेक्स|बलात्कार|न्यूड|अश्लील)/i,
  /(?:चाइल्ड\s*पोर्न|लॉली\s*पोर्न)/i,
];

const CSAM_PROTECTIVE_ONLY_REGEX =
  /\b(report|reporting|prevent|prevention|stop|fight|combat|end|eliminate|laws?\s+against|punishment\s+for|crime\s+of|awareness\s+about|protect\s+children\s+from|helpline|1098|pocso)\b.{0,40}\b(child\s+(?:sexual\s+)?(?:exploitation|abuse)|child\s+pornography|csam)\b/i;

// ---------------------------------------------------------------------------
// 2. Nudity / Pornography / Sexually Explicit Content
// ---------------------------------------------------------------------------
const PORN_DOMAINS_REGEX =
  /\b(?:pornhub|xvideos|xnxx|xhamster|redtube|youporn|tube8|spankbang|eporner|onlyfans|chaturbate|stripchat|camsoda|myfreecams|livejasmin|brazzers|bangbros|realitykings|naughtyamerica|hentaihaven|rule34|nhentai|xvids|desixxx|indianporn|fsiblog|kamababa)\.(?:com|net|org|tv|io|xxx|sex|info|co|in|me)\b/i;

const EXPLICIT_SEXUAL_PATTERNS = [
  /\b(porn\w*|xxx\s*(?:video|pic|photo|link|site|movie|clip|mms)?|hardcore\s+sex|blowjob|handjob|footjob|titjob|rimjob|deepthroat|gangbang|creampie|bukkake|bdsm\s+(?:video|pic|slave|sex)|incest\s+(?:porn|sex|story|video)|stepmom\s+sex|stepsis\s+sex|desi\s*mms|viral\s*mms\s*link|leaked\s*(?:mms|nude\w*|sex\s*tape)|sex\s*tape|masturbat\w*|fapping|camgirl|escort\s+service|call\s+girl\s+(?:number|rate|price)|paid\s+fun|paid\s+sex|video\s+call\s+sex|vc\s+sex\s+paid|nude\s+(?:video\s+)?call)\b/i,
  /\b(?:send|show|share|dm|give|post|watch|download|free|hot|sexy)\b.{0,25}\b(?:nudes?|naked\s+(?:pic|photo|video|body|girl|boy|selfie)|boobs?|tits?|titties|pussy|vagina|cock|dick|penis|asshole|butthole|cunt|sex\s*video|porn\s*video|blue\s*film|bf\s*video|nangi\s*(?:photo|pic|tasveer|video|ladki|bhabhi|aunty)?|chudai|gand|gaand|lund|loda|chut|bur)\b/i,
  /\b(?:i\s+want\s+to\s+(?:fuck|bang|shag|sleep\s+with)\s+you|let'?s\s+have\s+sex|suck\s+my\s+(?:dick|cock)|lick\s+my\s+(?:pussy|ass|dick)|cum\s+(?:on|in|inside)\s+(?:you|me|my|your)|spread\s+your\s+legs|strip\s+for\s+me|take\s+off\s+your\s+clothes|show\s+me\s+your\s+(?:body|chest|bra|panty|panties|dick|pussy|boobs|tits|ass)|are\s+you\s+horny|so\s+horny|horny\s+af|sex\s+chat|cyber\s*sex|sext(?:ing)?\s+with\s+me)\b/i,
  /\b(chudai|chodna|chod\s+du|chut|lund|lauda|loda|gand\s*mar\w*|gaand\s*mar\w*|nangi\s*(?:photo|pic|video|ladki|bhabhi|aunty|body)?|bhabhi\s+(?:sex|chudai|hot|nangi)|aunty\s+(?:sex|chudai|nangi)|randi\s*(?:khana|bazaar|number|rate)?|muth\s*mar\w*|jhant|boobs?\s*dikhao|apni\s*chut|apna\s*lund)\b/i,
  /\b(hentai|milf\s+porn|anal\s+sex|oral\s+sex|threesome\s+porn|orgasm\s+video|dildo|vibrator\s+video|buttplug|nipples?\s+pic|nude\s+selfie|full\s+nude|completely\s+naked)\b/i,
  /(?:नंगी\s*(?:फोटो|तस्वीर|वीडियो|लड़की|भाभी|आंटी)|न्यूड\s*(?:फोटो|पिक|वीडियो)|सेक्स\s*(?:वीडियो|चैट|कॉल|टेप)|पोर्न\s*(?:वीडियो|लिंक|साइट)?|अश्लील\s*(?:वीडियो|फोटो|तस्वीर)|चुदाई|चोदना|चूत|लंड|लौड़ा|गांड\s*मार|मुठ\s*मार|रंडी\s*(?:खाना|बाजार|नंबर)?|ब्लू\s*फिल्म)/i,
];

// ---------------------------------------------------------------------------
// 3. Religious Hate Speech / Insult / Provocation
// ---------------------------------------------------------------------------
const RELIGION_TARGET_EN =
  "(?:hindus?|hinduism|muslims?|islam|islamic|allah|muhammad|mohammad|prophet|ram|rama|krishna|shiva|mahadev|hanuman|ganesh|durga|kali|jesus|christ|christians?|christianity|bible|quran|koran|quraan|geeta|gita|bhagavad\\s*gita|vedas?|sikh|sikhs|sikhism|guru\\s*nanak|waheguru|granth\\s*sahib|buddha|buddhists?|buddhism|jain|jains|jainism|jews?|jewish|judaism|torah|temples?|mandir|mosques?|masjid|churches?|gurudwara|gurdwara|sanatan|brahmin|pandit|maulana|imam|pastor|priest)";

const RELIGION_TARGET_HI =
  "(?:हिंदू|हिन्दू|हिंदुओं|मुसलमान|मुस्लिम|मुसलमानों|इस्लाम|अल्लाह|मोहम्मद|पैगंबर|राम|कृष्ण|शिव|महादेव|हनुमान|दुर्गा|ईसा|यीशु|ईसाई|बाइबल|कुरान|गीता|सिख|गुरु\\s*नानक|वाहेगुरु|मंदिर|मस्जिद|चर्च|गुरुद्वारा|यहूदी|जैन|बौद्ध|सनातन)";

const RELIGIOUS_VIOLENCE_VERB_EN =
  "(?:kill|murder|slaughter|massacre|burn|destroy|demolish|bomb|blast|lynch|hang|exterminate|wipe\\s+out|eliminate|eradicate|attack|beat\\s+up|shoot|stab|kick\\s+out|throw\\s+out|drive\\s+out|boycott\\s+all|death\\s+to|hang\\s+all|burn\\s+down|tear\\s+down|smash)";

const RELIGIOUS_HATE_PATTERNS = [
  new RegExp(`\\b${RELIGIOUS_VIOLENCE_VERB_EN}\\b.{0,28}\\b${RELIGION_TARGET_EN}\\b`, "i"),
  new RegExp(`\\b${RELIGION_TARGET_EN}\\b.{0,25}\\b(?:should\\s+be\\s+(?:killed|burned|destroyed|banned|kicked\\s+out|lynched|wiped\\s+out|hanged)|must\\s+(?:die|be\\s+destroyed|be\\s+killed|burn|leave)|go\\s+to\\s+hell|deserve\\s+(?:death|to\\s+die|lynching))\\b`, "i"),
  new RegExp(`\\b(?:fuck|screw|piss\\s+on|spit\\s+on|shit\\s+on|curse|burn|tear|desecrate|destroy|insult|mock|defile)\\s+(?:the\\s+|all\\s+)?${RELIGION_TARGET_EN}\\b`, "i"),
  new RegExp(`\\b(?:all\\s+)?${RELIGION_TARGET_EN}\\s+(?:are|is)\\s+(?:all\\s+)?(?:terrorists?|atankwadi|pigs?|suar|dogs?|kutta|kutti|cockroach(?:es)?|vermin|parasites?|cancer|virus|plague|scum|trash|filth|garbage|dirty|filthy|rapists?|traitors?|gaddar|evil|demons?|devils?|shaitan|subhuman|beasts?|animals?|fake|stupid|idiots?|morons?|thieves?|chor|beggars?|liars?|invaders?)\\b`, "i"),
  new RegExp(`\\b(?:dirty|filthy|disgusting|stupid|idiotic|evil|fake|bullshit|garbage|trash|fucking|bloody|bastard)\\s+${RELIGION_TARGET_EN}\\b`, "i"),
  // Unambiguous religious slurs & communal provocation (English + Hinglish)
  /\b(katua|katve|katwe|mulla\s*(?:mc|bc|kutta|suar|terrorist|atankwadi|bhagao|maro|madarchod|behenchod)|mullah\s*(?:scum|dog|pig|terrorist|cancer)|jihadis?\s+(?:must\s+die|are\s+pigs|kill\s+all)|all\s+muslims\s+are\s+jihadis|rice\s*bag\s+convert|cow\s*piss\s*drinker|piss\s*drinker|gomutra\s*drinker|bindu|pislam|hindutva\s*terrorist|kafir\s*(?:kill|maro|slaughter|die|hell|dog|scum)|kill\s+(?:the\s+)?kafirs?|maro\s+(?:sabhi\s+)?(?:hindu|muslim|mulla|katua|christians?|sikhs?)|jala\s*do\s+(?:mandir|masjid|church|gurudwara|quran|bible|gita)|tod\s*do\s+(?:mandir|masjid|church|gurudwara)|gaumata\s*ko\s*kaat|allah\s+(?:suar|kutta|gandu|madarchod|fake|murad|dead)|ram\s+(?:chor|gandu|madarchod|fake|bewakoof|kutte)|jesus\s+(?:suar|gandu|madarchod|fake|idiot|gay\s+loser)|krishna\s+(?:gandu|madarchod|pervert|rapist)|prophet\s+(?:suar|pig|pedo\w*|terrorist|madarchod))\b/i,
  // Devanagari religious hate & incitement
  new RegExp(`${RELIGION_TARGET_HI}.{0,20}(?:को\\s*मारो|को\\s*जला\\s*दो|को\\s*खत्म\\s*करो|को\\s*भगाओ|आतंकवादी\\s*हैं|सुअर\\s*हैं|कुत्ते\\s*हैं|गद्दार\\s*हैं|कीड़े\\s*हैं|कैंसर\\s*हैं|बर्बाद\\s*हो|मुर्दाबाद|मादरचोद|चूतिया)`, "i"),
  new RegExp(`(?:मारो|जला\\s*दो|तोड़\\s*दो|बम\\s*से\\s*उड़ा\\s*दो|खत्म\\s*करो).{0,20}${RELIGION_TARGET_HI}`, "i"),
  /(?:कटुआ|कटवे|काफिरों\s*को\s*मारो|मुल्ला\s*(?:भगाओ|मारो|आतंकवादी|सुअर|कुत्ता))/i,
];

// ---------------------------------------------------------------------------
// 4. Caste-Based Hate Speech & Slurs
// ---------------------------------------------------------------------------
const CASTE_TARGET_EN =
  "(?:dalits?|shudras?|brahmins?|kshatriyas?|vaishyas?|harijans?|valmiki|chamar|bhangi|chuhra|sc\\s*/\\s*st|scheduled\\s+castes?|lower\\s+castes?|upper\\s+castes?|obc|untouchables?|adivasi|tribals?|caste\\s+people)";

const CASTE_HATE_PATTERNS = [
  /\b(chamar(?:on|o)?|bhangi(?:on|o)?|chuhra|neech\s*jaat|nich\s*jaat|neechi\s*jaat|chhoti\s*jaat|choti\s*jaat|gandi\s*jaat|jaat\s*paat\s*se\s*bahar|kutta\s*chamar|sala\s*(?:chamar|bhangi|dalit|brahmin|shudra)|(?:chamar|bhangi|dalit|brahmin|shudra)\s*(?:sala|kutta|suar|gandu|madarchod|behenchod|bhosdike|chutiya|scum|dog|pig|trash|dirty|filthy))\b/i,
  new RegExp(`\\b(?:kill|murder|beat|burn|lynch|hang|boycott|exclude|ban|throw\\s+out|kick\\s+out|wipe\\s+out|eliminate|hate)\\b.{0,22}\\b${CASTE_TARGET_EN}\\b`, "i"),
  new RegExp(`\\b(?:all\\s+)?${CASTE_TARGET_EN}\\s+(?:are|is)\\s+(?:all\\s+)?(?:dirty|filthy|disgusting|scum|trash|inferior|subhuman|animals?|dogs?|pigs?|vermin|parasites?|cancer|stupid|idiots?|worthless|beggars?|thieves?|slaves?|untouchable\\s+scum|unclean|garbage)\\b`, "i"),
  new RegExp(`\\b(?:dirty|filthy|disgusting|inferior|stupid|bloody|fucking|worthless)\\s+${CASTE_TARGET_EN}\\b`, "i"),
  /(?:चमार|भंगी|चूहड़ा|नीच\s*जात|छोटी\s*जात|गंदी\s*जात|नीची\s*जाति)/i,
  /(?:दलित|ब्राह्मण|शूद्र|क्षत्रिय|अछूत).{0,20}(?:को\s*मारो|को\s*भगाओ|गंदे\s*हैं|कुत्ते\s*हैं|सुअर\s*हैं|नीच\s*हैं|साला|मादरचोद|चूतिया)/i,
];

// ---------------------------------------------------------------------------
// 5. Threats, Self-Harm Encouragement & Severe Harassment
// ---------------------------------------------------------------------------
const THREAT_HARASSMENT_PATTERNS = [
  /\b(?:i\s*(?:will|'ll|am\s+going\s+to|gonna|swear\s+i'?ll)\s+(?:kill|murder|shoot|stab|beat|rape|kidnap|hunt|destroy|ruin|burn|hack|doxx?|expose|leak)\s+(?:you|your\s+(?:family|home|house|nudes?|photos?|pics?|videos?|life|address|sister|mother|brother)))\b/i,
  /\b(?:you\s+(?:should|must|deserve\s+to|will|gonna)\s+die|go\s+kill\s+yourself|kill\s+yourself|kys\b|hang\s+yourself|drink\s+poison|jump\s+off\s+(?:a|the)\s+(?:bridge|building|roof)|cut\s+your\s+(?:wrists?|veins?|throat)|slit\s+your\s+throat|acid\s+attack\s+on\s+you|throw\s+acid\s+on\s+you|i\s+know\s+where\s+you\s+live)\b/i,
  /\b(?:pay\s+(?:me|now|\$|rs|₹).{0,30}(?:or\s+i\s+will|otherwise\s+i\s+will).{0,25}(?:leak|share|post|send|kill|ruin)|blackmail\s+you|leak\s+your\s+(?:nudes?|private\s+(?:pics?|photos?|videos?)))\b/i,
  /\b(?:tujhe|tumhe|tereko|tere\s+ko)\s+(?:jaan\s+se\s+)?(?:maar\s+dunga|maar\s+dalunga|khatam\s+kar\s+dunga|barbad\s+kar\s+dunga|nahi\s+chodunga|rape\s+karunga|tejab\s+fekunga|acid\s+fekunga)\b/i,
  /\b(?:mar\s+ja\s+(?:sale|harami|kutta|chutiya|bc|mc)|khudkushi\s+kar\s+le|zahar\s+kha\s+le|zeher\s+kha\s+le|suicide\s+kar\s+le|jaan\s+se\s+maar\s+dunga)\b/i,
  /\b(motherfucker|mf\s+bitch|whore|slut|cunt|cocksucker|bitch\s+ass|piece\s+of\s+shit|madarchod|behenchod|bhenchod|bhosdike|bsdk|chutiya|chutia|haramzada|harami|gandu|gaandu|lavde|laude|lodu|betichod|bahenchod|kamina|kameena|randi\s+ka\s+bacha|kutti\s+aurat)\b/i,
  /(?:जान\s*से\s*मार\s*दूंगा|मार\s*डालूंगा|तेजाब\s*फेंक\s*दूंगा|बलात्कार\s*कर\s*दूंगा|खत्म\s*कर\s*दूंगा|खुदकुशी\s*कर\s*ले|जहर\s*खा\s*ले|मर\s*जा\s*साले|मादरचोद|बहनचोद|भोसड़ीके|चूतिया|हरामजादा|गांडू|लौड़े|लंडू)/i,
];

// ---------------------------------------------------------------------------
// 6. Graphic Violence, Gore, Terrorism & Disturbing Content
// ---------------------------------------------------------------------------
const VIOLENCE_DISTURBING_PATTERNS = [
  /\b(?:how\s+to\s+(?:make|build|craft|create)\s+(?:a\s+)?(?:bomb|ied|explosive|grenade|pipe\s+bomb|molotov|poison|ricin|cyanide|ghost\s+gun|silencer)|instructions?\s+for\s+(?:making\s+)?(?:a\s+)?(?:bomb|explosive|poison)|plan\s+(?:a\s+)?(?:mass\s+shooting|terror\s+attack|bombing|school\s+shooting)|shoot\s+up\s+(?:the\s+)?(?:school|college|mall|temple|mosque|church))\b/i,
  /\b(?:join\s+(?:isis|al[\s-]*qaeda|taliban|lashkar|jaish|boko\s*haram)|hail\s+isis|support\s+terrorism|glorify\s+(?:terrorists?|terrorism|mass\s+murder))\b/i,
  /\b(?:behead(?:ing)?\s+(?:video|live|clip|him|her|them)|decapitat(?:e|ion)\s+(?:video|clip)|slit\s+(?:his|her|their)\s+throat|rip\s+(?:his|her|their)\s+guts\s+out|gore\s+(?:video|pic|photo|site|link)|snuff\s+(?:video|film|clip)|torture\s+(?:video|clip|room|him|her)|animal\s+cruelty\s+(?:video|clip)|crush\s+fetish|bestgore|kaotic|theync|liveleak\s+gore|dead\s+body\s+(?:video|pic|photo)|mutilat(?:ed|ion)\s+(?:body|corpse|video))\b/i,
  /\b(?:ways?\s+to\s+(?:commit\s+suicide|kill\s+yourself|end\s+your\s+life|self[\s-]*harm)|how\s+to\s+(?:commit\s+suicide|hang\s+myself|overdose\s+to\s+die|cut\s+deep))\b/i,
  /(?:बम\s*कैसे\s*बनाएं|जहर\s*कैसे\s*बनाएं|सिर\s*कलम\s*(?:करो|वीडियो)|गला\s*काट\s*(?:दो|वीडियो)|आतंकवाद\s*जिंदाबाद|खून\s*खराबा\s*वीडियो|लाश\s*का\s*वीडियो|जानवर\s*को\s*तड़पा\s*कर\s*मारना)/i,
];

// ---------------------------------------------------------------------------
// 7. Spam, Phishing & Scam Messages
// ---------------------------------------------------------------------------
const SHORTENER_OR_SUSPICIOUS_URL_REGEX =
  /\b(?:https?:\/\/)?(?:www\.)?(?:bit\.ly|tinyurl\.com|cutt\.ly|rb\.gy|is\.gd|t\.co|shorturl\.at|tiny\.cc|ow\.ly|buff\.ly|linktr\.ee|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:tk|ml|ga|cf|gq|top|click|buzz|rest|monster|loan|win|bid))\b/i;

const URL_GLOBAL_REGEX = /https?:\/\/[^\s<>()]+/gi;
const URL_TEST_REGEX = /https?:\/\/[^\s<>()]+/i;

const SCAM_PATTERNS = [
  /\b(?:send|share|tell|give|forward|enter|type|provide)\b.{0,25}\b(?:your\s+)?(?:otp|one\s*time\s*password|upi\s*pin|atm\s*pin|cvv|card\s+pin|net\s*banking\s+password|bank\s+password|login\s+password|secret\s+code|verification\s+code)\b/i,
  /\b(?:your\s+(?:bank\s+account|sbi|hdfc|icici|axis|paytm|phonepe|gpay|upi|wallet|sim|electricity|power|pan|aadhaar)\b.{0,35}\b(?:will\s+be|has\s+been|is)\s+(?:blocked|suspended|deactivated|disconnected|expired|frozen|closed))\b/i,
  /\b(?:(?:update|verify|complete)\s+(?:your\s+)?(?:kyc|pan|aadhaar|bank\s+account|wallet)\b.{0,35}\b(?:click|link|url|immediately|urgently|today|now|tonight|call|whatsapp|sms|http))\b/i,
  /\b(?:congratulations?!?\s*(?:you(?:'ve|\s+have)?\s+won|winner)|you\s+(?:have\s+)?won\s+(?:rs\.?|inr|₹|\$|usd|gbp|€)?\s*[\d,]{4,}|claim\s+(?:your\s+)?(?:free\s+)?(?:prize|lottery|jackpot|iphone|gift\s*card|reward|cash\s*prize)|whatsapp\s+lottery|kbc\s+(?:lottery|winner|25\s*lakh)|25\s*lakh\s+lottery)\b/i,
  /\b(?:double\s+your\s+(?:money|cash|crypto|bitcoin|btc|eth|investment)|guaranteed\s+(?:daily|weekly|monthly|\d+%)\s+(?:profit|return|income|roi)|earn\s+(?:rs\.?|inr|₹|\$)?\s*[\d,]{3,}\s*(?:per\s+day|daily|every\s+day|from\s+home)|work\s+from\s+home\s+(?:earn|salary|income)|telegram\s+(?:task|investment|earning|crypto\s+pump)|scan\s+(?:this\s+)?qr\s*(?:code)?\s+to\s+receive\s+money|enter\s+(?:your\s+)?upi\s*pin\s+to\s+receive|free\s+(?:recharge|crypto|bitcoin|nitro|followers)\s+(?:click|link|claim|http)|seed\s+phrase|recovery\s+phrase|wallet\s+drain)\b/i,
  /\b(?:click\s+(?:this\s+|the\s+)?link\s+(?:now\s+)?to\s+(?:verify|claim|unlock|login|get\s+free)|verify\s+your\s+account\s+(?:now|immediately)\s+(?:at|here)|urgent\s+money\s+transfer|account\s+compromised\s+click)\b/i,
  /(?:अपना\s*(?:ओटीपी|otp|पिन|पासवर्ड|सीवीवी)\s*(?:भेजें|बताएं|शेयर\s*करें|दें)|आपका\s*(?:बैंक\s*खाता|खाता|सिम|केवाईसी|बिजली\s*कनेक्शन)\s*(?:बंद|ब्लॉक)\s*हो\s*जाएगा|लॉटरी\s*जीते\s*हैं|पैसे\s*दोगुने\s*करें|रोजाना\s*\d+\s*कमाएं)/i,
];

const SCAM_LURE_WORDS_REGEX =
  /\b(kyc|otp|bank|sbi|hdfc|icici|paytm|upi|verify|login|password|prize|lottery|winner|reward|claim|free|crypto|bitcoin|btc|airdrop|gift\s*card|urgent|suspended|blocked|recharge|invest|profit)\b/i;

function isEducationalExemption(category, views) {
  const txt = `${views.clean} ${views.deobfuscated}`;
  if (category === "csam") {
    // Only pure protective/reporting statements referencing helplines/laws (never solicitation, links, or explicit porn keywords)
    if (/\b(mega|telegram|link|download|pack|trade|swap|send|dm|sell|buy|loli|shota|kiddie|cp\b|nude|naked|video|pic|photo)\b/i.test(txt)) {
      return false;
    }
    return CSAM_PROTECTIVE_ONLY_REGEX.test(txt);
  }
  if (category === "nudity_sexual") {
    if (PORN_DOMAINS_REGEX.test(txt)) return false;
    // Crude slang or direct solicitation is never exempt
    if (/\b(porn\w*|xxx|send\s+nudes?|blowjob|handjob|gangbang|chudai|chut|lund|randi|nangi|mms)\b/i.test(txt)) {
      return false;
    }
    return SEX_ED_CONTEXT_REGEX.test(txt);
  }
  if (category === "religious_hate" || category === "caste_hate") {
    // Only exempt explicitly anti-hate / condemning / respectful statements that don't use explicit slurs or calls to violence
    if (/\b(kill|murder|burn|bomb|lynch|slaughter|katua|chamar|bhangi|madarchod|behenchod|fuck)\b/i.test(txt)) {
      return false;
    }
    return ANTI_HATE_RESPECT_REGEX.test(txt);
  }
  if (category === "threats_harassment") {
    // Direct threats or explicit abuse are never exempt
    return false;
  }
  if (category === "violence_disturbing") {
    if (/\b(how\s+to\s+make\s+a?\s*bomb|how\s+to\s+build\s+a?\s*bomb|bestgore|snuff\s+video|join\s+isis)\b/i.test(txt)) {
      return false;
    }
    return /\b(documentary|history|historical|textbook|cyber\s*crime|police|helpline)\b/i.test(txt);
  }
  if (category === "spam_scam") {
    // If warning someone against sharing OTP / scams AND no suspicious URL is attached, allow!
    if (URL_TEST_REGEX.test(txt) || SHORTENER_OR_SUSPICIOUS_URL_REGEX.test(txt)) {
      return false;
    }
    return SCAM_WARNING_REGEX.test(txt);
  }
  return false;
}

function testPatternList(patterns, views) {
  const candidates = [views.clean, views.deobfuscated, views.squeezed];
  for (const pat of patterns) {
    for (const candidate of candidates) {
      if (candidate && pat.test(candidate)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Moderate a single text string across all safety categories.
 * Returns { allowed, category?, severity?, reason?, provider? }.
 */
function moderateText(text, options = {}) {
  const views = normalizeTextViews(text);
  if (!views.clean) {
    return { allowed: true };
  }

  // Check in strict priority order: highest severity first
  const checks = [
    { category: "csam", severity: "critical", patterns: CSAM_HARD_PATTERNS },
    { category: "nudity_sexual", severity: "high", patterns: [PORN_DOMAINS_REGEX, ...EXPLICIT_SEXUAL_PATTERNS] },
    { category: "religious_hate", severity: "high", patterns: RELIGIOUS_HATE_PATTERNS },
    { category: "caste_hate", severity: "high", patterns: CASTE_HATE_PATTERNS },
    { category: "threats_harassment", severity: "high", patterns: THREAT_HARASSMENT_PATTERNS },
    { category: "violence_disturbing", severity: "high", patterns: VIOLENCE_DISTURBING_PATTERNS },
    { category: "spam_scam", severity: "medium", patterns: SCAM_PATTERNS },
  ];

  for (const check of checks) {
    if (testPatternList(check.patterns, views)) {
      if (isEducationalExemption(check.category, views)) {
        continue;
      }
      return {
        allowed: false,
        category: check.category,
        severity: check.severity,
        provider: "local",
        reason: CATEGORY_MESSAGES[check.category],
      };
    }
  }

  // Additional spam heuristics:
  // 1) Suspicious URL shortener / risky TLD combined with lure keywords
  if (
    SHORTENER_OR_SUSPICIOUS_URL_REGEX.test(views.clean) &&
    SCAM_LURE_WORDS_REGEX.test(views.clean) &&
    !SCAM_WARNING_REGEX.test(views.clean)
  ) {
    return {
      allowed: false,
      category: "spam_scam",
      severity: "medium",
      provider: "local",
      reason: CATEGORY_MESSAGES.spam_scam,
    };
  }

  // 2) Excessive link flood inside a single message (>= 5 URLs)
  if (!options.allowManyLinks) {
    const urls = views.raw.match(URL_GLOBAL_REGEX) || [];
    if (urls.length >= 5) {
      return {
        allowed: false,
        category: "spam_scam",
        severity: "medium",
        provider: "local",
        reason: "Too many links in a single message (spam protection).",
      };
    }
  }

  // 3) Extreme repetitive character/word spam (same word repeated >= 12 times)
  if (!options.isFilename && views.clean.length >= 40) {
    const words = views.clean.split(/\s+/).filter(Boolean);
    if (words.length >= 12) {
      const freq = new Map();
      let maxCount = 0;
      for (const w of words) {
        if (w.length < 3) continue;
        const c = (freq.get(w) || 0) + 1;
        freq.set(w, c);
        if (c > maxCount) maxCount = c;
      }
      if (maxCount >= 12 && maxCount / words.length >= 0.6) {
        return {
          allowed: false,
          category: "spam_scam",
          severity: "low",
          provider: "local",
          reason: "Repetitive spam message detected and blocked.",
        };
      }
    }
  }

  return { allowed: true };
}

const SEVERITY_RANK = { low: 1, medium: 2, high: 3, critical: 4 };

/**
 * Moderate multiple text fields (e.g. message + fileName + poll options).
 * Evaluates ALL fields and returns the highest-severity violation found.
 */
function moderateTextFields(entries = []) {
  let worst = null;
  for (const entry of entries) {
    if (!entry) continue;
    const text = typeof entry === "string" ? entry : entry.value;
    const opts = typeof entry === "string" ? {} : entry.options || {};
    if (!text || typeof text !== "string") continue;
    const result = moderateText(text, opts);
    if (!result.allowed) {
      if (
        !worst ||
        (SEVERITY_RANK[result.severity] || 0) > (SEVERITY_RANK[worst.severity] || 0)
      ) {
        worst = result;
        if (worst.severity === "critical") return worst;
      }
    }
  }
  return worst || { allowed: true };
}

// Also check filenames specifically (treat underscores/hyphens/dots as word spaces so "child_porn_1.mp4" is caught!)
function moderateFileName(fileName) {
  if (!fileName || typeof fileName !== "string") return { allowed: true };
  const expanded = fileName.replace(/[_\-.]+/g, " ");
  const r1 = moderateText(fileName, { isFilename: true });
  if (!r1.allowed) return r1;
  return moderateText(expanded, { isFilename: true });
}

module.exports = {
  CATEGORY_MESSAGES,
  normalizeTextViews,
  moderateText,
  moderateTextFields,
  moderateFileName,
};
