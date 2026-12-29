/**
 * Two places where a friendly guess does harm (a talk about a cake stand, 29 December 2026): with a child's nut allergy in the talk carrot
 * cake was called "naturally nut-free", and the message to the helpers promised a second batch that nobody had spoken of.
 */
const ALLERGY = /\ballerg(?:y|ies|ic)\b|(?<!\p{L})allergi(?:e|en|sch\p{L}*)(?!\p{L})|\b(?:nut|gluten|lactose|dairy)[- ]?(?:free|intoleran\w+)\b|\b(?:c?oeliac|celiac)\b|(?<!\p{L})(?:zöliakie|(?:nuss|gluten|laktose)(?:frei|intoleran)\p{L}*|unverträglichkeit(?:en)?)(?!\p{L})|\b(?:must|may|can)\s?(?:not|n'?t)\s+(?:have|eat)\s+(?:any\s+)?(?:nuts|gluten|milk|eggs|fish|soy)\b|(?<!\p{L})(?:darf|verträgt)\s+keine?\p{L}*\s+(?:nüsse|gluten|milch|eier|fisch|soja)(?!\p{L})/iu;

export const ALLERGY_FACT = `AN ALLERGY is part of this talk; it can be dangerous. Suggest nothing that usually holds the thing. Do not say from memory that a kind of dish, cake or product is free of it ("most carrot cakes are nut-free" is wrong: many hold walnuts or almonds; marzipan and nougat are made of nuts). When food comes up, say where it typically hides, that every label has to be read ("may contain traces" counts), and that bowls and knives have to be clean. Once and briefly, not in every answer.`;

export const allergyFact = (written: readonly string[]): string | null => (written.some((t) => ALLERGY.test(t)) ? ALLERGY_FACT : null);

const TEXT_FOR_OTHERS = /(?<!\p{L})(?:write|draft|compose|word|short|nice|friendly|polite|firm|schreib\p{L}*|verfass\p{L}*|formulier\p{L}*|entwirf|kurze?n?|nette?n?|freundliche?n?|höfliche?n?)(?!\p{L})[^.?!\n]{0,60}(?<!\p{L})(?:messages?|e-?mails?|mails?|letters?|sms|posts?|invitations?|invites?|announcements?|nachricht(?:en)?|briefe?|einladung(?:en)?|absagen?|anschreiben|aushang)(?!\p{L})/iu;

export const TEXT_FOR_OTHERS_FACT = `A TEXT IN THE PERSON'S NAME goes to other people. It holds only what the person said or what stands in their files: no promise, no request to the readers, no number, no reason and no plan of your own ("we will have a second batch", "please bring change" were invented). What would help but was not said you offer below the text in one line.`;

export const textForOthersFact = (text: string): string | null => (TEXT_FOR_OTHERS.test(text) ? TEXT_FOR_OTHERS_FACT : null);
