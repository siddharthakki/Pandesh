import { describe, expect, it } from 'vitest';
import { inTheirLanguage } from '../runtime/fileLanguage';

// Packaged app, 29 Dec 2026; found and repaired by Pandesh itself: the question was English, every source was a German page, and the
// answer went out in German. The guard must hand such an answer back in the language of the question.
const QUESTION = 'Roughly what will a new heat pump cost me for a 140 square metre house in Germany, and what does the state pay of it?';

const REPLY = `**Kosten für 140 qm (2026, Luft-Wasser-Wärmepumpe inkl. Einbau):**
- Sanierter Bestand/Neubau mit Fußbodenheizung: ca. **26.000–32.000 €** [S2]
- Teilsanierter Altbau (Heizkörpertausch u. a. nötig): ca. **33.000–42.000 €** [S2]
- Richtwerte je nach Quelle: 150 qm → 28.000–40.000 € [S2]; 120–150 qm → 27.000–35.000 € laut enerix [S5]

**Was der Staat zahlt (KfW-Programm 458, seit 21.07.2026):**
- Grundförderung: **30 %** der förderfähigen Kosten, max. 28.000 € förderfähig → **8.400 €**
- Klimageschwindigkeitsbonus (Tausch von Öl/Gas/ Nachtspeicher bzw. ≥ 20 Jahre alter Gasheizung): **+16 %**
- Einkommensbonus: bis zu +40 % bei niedrigem Einkommen (bis 30.000 € zu versteuerndes Haushaltseinkommen, mit Kind +10.000 € Freibetrag); bei Einkommen über 60.000 €: 0 % [S2, S3]
- Obergrenze: 70 %, bei geringem Einkommen bis 80 %

**Rechenbeispiel** (Eigenheim, echtes Einkommen über 60.000 €, also nur Grund- + Klimageschwindigkeitsbonus = 46 %):
- Förderfähige Kosten gedeckelt bei 28.000 € → Zuschuss **12.880 €**
- Kosten 38.000 € → Eigenanteil **ca. 25.120 €**

**Wichtig:** Den förderfähigen Kostendeckel von 28.000 €/Wohneinheit senkt die KfW ab dem 1.2.2027 halbjährlich um 750 € — je früher der Antrag, desto mehr. Der Antrag muss **vor** Auftragserteilung bei der KfW (mit Bestätigung zum Antrag des Fachbetriebs) gestellt werden.

Quellen: [KfW 458](https://www.kfw.de/), [Eigenheimradar](https://eigenheimradar.de/), [ADAC](https://www.adac.de/)

Genauere Zahlen hängen von Dämmstandard, Altheizung und Einkommen ab — soll ich das auf Ihre Situation zuspitzen?`;

// A correct translation may keep every figure written as it stands in the German text...
const KEPT = `**Costs for 140 sqm (2026, air-water heat pump incl. installation):**
- Renovated existing/new build with underfloor heating: approx. **26,000–32,000 EUR** [S2]
- Partly renovated older building (radiator exchange etc. needed): approx. **33,000–42,000 EUR** [S2]
- Rough values by source: 150 sqm -> 28,000–40,000 EUR [S2]; 120–150 sqm -> 27,000–35,000 EUR per enerix [S5]

**What the state pays (KfW programme 458, since 21.07.2026):**
- Basic subsidy: **30 %** of eligible costs, max. 28,000 EUR eligible -> **8,400 EUR**
- Climate speed bonus (exchange of oil/gas/night storage or >= 20-year-old gas heating): **+16 %**
- Income bonus: up to +40 % at low income (up to 30,000 EUR taxable household income, +10,000 EUR allowance per child); above 60,000 EUR income: 0 % [S2, S3]
- Cap: 70 %, up to 80 % at low income

**Worked example** (owner-occupied, actual income above 60,000 EUR, so only basic + climate speed bonus = 46 %):
- Eligible costs capped at 28,000 EUR -> grant **12,880 EUR**
- Costs 38,000 EUR -> own share **approx. 25,120 EUR**

**Important:** KfW reduces the eligible cost cap of 28,000 EUR per dwelling every six months from 1.2.2027 by 750 EUR — the earlier the application, the more. The application must be submitted **before** placing the order with KfW (with the specialist company's confirmation of the application).

Sources: [KfW 458](https://www.kfw.de/), [Eigenheimradar](https://eigenheimradar.de/), [ADAC](https://www.adac.de/)

More precise figures depend on insulation standard, old heating and income — shall I narrow it down to your situation?`;

// ...or write the two dates the way English writes them. Both are the same content.
const ENGLISH_DATES = KEPT
  .replace('since 21.07.2026', 'since 21 July 2026')
  .replace('from 1.2.2027', 'from 1 February 2027');

describe('BUG-language: an English question answered in German', () => {
  it('is given in the language of the question, however the translation writes the dates', async () => {
    expect(await inTheirLanguage(async () => KEPT, QUESTION, REPLY)).toBe(KEPT);
    expect(await inTheirLanguage(async () => ENGLISH_DATES, QUESTION, REPLY)).toBe(ENGLISH_DATES);
  });
  it('also when a long order says in which languages the thing is to be, but not when it says how to answer', async () => {
    const order = `This folder is the website of my shop. Make every page of it in German and in English. ${'The guest should see at once what is in the basket and what it costs, and the button to go on. '.repeat(8)}`;
    const reply = 'Alles ist repariert und geprüft. Die Auswahl steht jetzt fest unten und ist immer zu sehen. Die Leiste mit den Kategorien ist nur noch eine Zeile hoch, und der runde Knopf ist weg. Die Seite wurde gebaut und auf dem Handy und am Rechner angesehen.';
    let asked = 0; const ask = async () => { asked += 1; return 'Everything is repaired and checked. The selection now stands at the bottom and is always to be seen. The bar with the categories is only one line high, and the round button is gone. The page was built and looked at on the phone and on the computer.'; };
    expect(await inTheirLanguage(ask, order, reply)).toMatch(/^Everything is repaired/); expect(asked).toBe(1);
    expect(await inTheirLanguage(ask, `${order} Answer me in German when it is done.`, reply)).toBeNull(); expect(await inTheirLanguage(ask, 'Make the page in German and in English.', reply)).toBeNull(); expect(asked).toBe(1);
  });
  it('is still refused when the translation loses or changes a figure', async () => {
    expect(await inTheirLanguage(async () => KEPT.replace('26,000', '16,000'), QUESTION, REPLY)).toBeNull();
    expect(await inTheirLanguage(async () => ENGLISH_DATES.replace('since 21 July 2026', ''), QUESTION, REPLY)).toBeNull();
  });
  it('does not lose a figure that stands before a date', async () => {
    const said = (await inTheirLanguage(async () => ENGLISH_DATES.replace('since 21 July 2026', 'since July 21, 2026'), QUESTION, REPLY)); expect(said).toContain('July 21, 2026');
    expect(await inTheirLanguage(async () => ENGLISH_DATES.replace('since 21 July 2026', 'since 99 July 21, 2026'), QUESTION, REPLY)).toBeNull();
  });
  it('leaves an answer alone that is right or meant to be in its language', async () => {
    let asked = 0; const ask = async (): Promise<string> => { asked += 1; return ENGLISH_DATES; };
    expect(await inTheirLanguage(ask, 'Was kostet mich eine neue Wärmepumpe für ein 140-qm-Haus in Deutschland, und was zahlt der Staat davon?', REPLY)).toBeNull();
    expect(await inTheirLanguage(ask, 'Answer in German please: what will a heat pump cost for a 140 sqm house?', REPLY)).toBeNull();
    expect(asked).toBe(0);
  });
});