/**
 * Requests to make, change or fix a thing, and messages that only talk about one. Written before the rule in makingThing.ts and kept as they
 * were: a miss is reported, not reworded. `needs`: at least one tool of every group must be offered on the first call.
 */
export type Need = 'files' | 'page' | 'browserCheck' | 'run' | 'word' | 'sheet' | 'slides' | 'pdf' | 'video' | 'app';
export interface Wording { text: string; needs: readonly Need[]; /** No folder is open. */ noFolder?: true }

export const MAKING: readonly Wording[] = [
  // Pages
  { text: 'build me a small site for my dog walking business', needs: ['files', 'page'] },
  { text: 'I want a page where my neighbours can see when the street party is', needs: ['files', 'page'] },
  { text: 'can u make a landingpage for my yoga classes pls', needs: ['files', 'page'] },
  { text: 'Put together a one page website about our holiday flat', needs: ['files', 'page'] },
  { text: 'the headline on the page is too big, make it smaller', needs: ['files', 'page'] },
  { text: 'Change the colours of my website to green and white', needs: ['files', 'page'] },
  { text: 'add a contact form to the site', needs: ['files', 'page'] },
  { text: 'Mach mir eine Internetseite für unseren Kleingartenverein', needs: ['files', 'page'] },
  { text: 'Ich brauche eine Webseite für meine Nachhilfe', needs: ['files', 'page'] },
  { text: 'bau mir ne seite mit den öffnungszeiten vom hofladen', needs: ['files', 'page'] },
  { text: 'Kannst du auf der Seite noch ein Bild vom Garten einbauen?', needs: ['files', 'page'] },
  { text: 'Die Homepage sieht auf dem Handy komisch aus, bitte reparieren', needs: ['files', 'page'] },
  { text: 'Erstell eine Einladungsseite für Omas 80. Geburtstag', needs: ['files', 'page'], noFolder: true },
  { text: 'make me a website for my band', needs: ['page'], noFolder: true },
  // Games: create_design makes a page, not a game, so what counts is that it can be run and looked at
  { text: 'make a little snake game for my son', needs: ['files', 'browserCheck', 'run'] },
  { text: 'write me a quiz about animals that I can click through', needs: ['files', 'browserCheck'] },
  { text: 'The ball goes through the wall in my game, can you fix that', needs: ['files', 'run'] },
  { text: 'Programmier ein Memory mit Obst', needs: ['files', 'run'] },
  { text: 'ich hätte gern ein kleines spiel wo man sterne fängt', needs: ['files', 'browserCheck', 'run'] },
  { text: 'Das Spiel ist zu schwer, mach die Gegner langsamer', needs: ['files', 'run'] },
  // Apps and scripts
  { text: 'I need a small app to track who has paid for the class trip', needs: ['app'] },
  { text: 'write a script that renames my photos by date', needs: ['files', 'run'] },
  { text: 'my python script crashes when the list is empty, please fix it', needs: ['files', 'run'] },
  { text: 'Make a calculator for paint, walls in, litres out', needs: ['files', 'run'] },
  { text: 'Schreib mir ein Programm, das Rechnungsnummern hochzählt', needs: ['files', 'run'] },
  { text: 'das skript läuft nicht mehr, kannst du es reparieren', needs: ['files', 'run'] },
  { text: 'Ich möchte eine kleine App für die Einkaufsliste', needs: ['app'] },
  { text: 'bau einen timer mit gong', needs: ['files', 'run'] },
  // Letters and documents
  { text: 'write a letter to my landlord about the broken heating, as a Word file', needs: ['word'] },
  { text: 'Turn my notes into a proper letter', needs: ['files', 'word'] },
  { text: 'make a nice invitation I can print', needs: ['files', 'word'] },
  { text: 'Mach aus den Stichpunkten einen Brief an die Versicherung', needs: ['files', 'word'] },
  { text: 'schreib mir ne kündigung fürs fitnessstudio in word', needs: ['word'] },
  { text: 'Ich brauche ein Anschreiben für die Stelle als Gärtner', needs: ['files', 'word'] },
  { text: 'Setz ein Mietschreiben auf und speicher es als PDF', needs: ['pdf'] },
  // Tables and slides
  { text: 'make a table of our monthly costs', needs: ['files', 'sheet'] },
  { text: 'I need a spread sheet for the club fees', needs: ['sheet'] },
  { text: 'Erstelle eine Tabelle mit den Geburtstagen der Familie', needs: ['files', 'sheet'] },
  { text: 'mach mir ne exel liste für die inventur', needs: ['sheet'] },
  { text: 'Five slides about bees for school', needs: ['slides'] },
  { text: 'prepare a short presentation on our summer camp', needs: ['slides'] },
  { text: 'Mach mir eine Präsentation über Vulkane', needs: ['slides'] },
  { text: 'ich brauch folien fürs elterngespräch', needs: ['slides'] },
  // Video
  { text: 'make a short video that explains how our compost works, with a voice', needs: ['video'] },
  { text: 'Turn these three points into a narrated clip', needs: ['video'] },
  { text: 'Mach ein kurzes Video mit Sprecher über unseren Verein', needs: ['video'] },
  { text: 'erklärvideo zur mülltrennung bitte', needs: ['video'] },
];

export const TALKING: readonly string[] = [
  'what makes a good website?', 'How long does it take to learn to make games?', 'Do I need an app for that or is paper fine?', 'Which is better for a letter, Word or PDF?', 'I watched a great video yesterday',
  'Why do so many web pages show cookie banners?', 'what does a script do', 'My son loves that game', 'The presentation went well, thanks!', 'How much does a website cost per year?',
  'Was macht eine gute Webseite aus?', 'Wie lange dauert es, programmieren zu lernen?', 'Was ist der Unterschied zwischen einer App und einem Programm?', 'Der Brief ist heute angekommen', 'Welches Spiel eignet sich für Sechsjährige?',
  'Warum ist mein Lieblingsspiel so teuer geworden?', 'Lohnt sich eine eigene Homepage noch?', 'gestern lief ein gutes video über bienen', 'Ist eine Tabelle oder eine Liste übersichtlicher?', 'Tell me a joke about spreadsheets',
];

/** A second set, written after the rule had been seen at work on the first one and before it was tried on these. Asked once; what it missed is in the report. */
export const UNSEEN: readonly Wording[] = [
  { text: 'My sister gets married in June, she would love a page with all the details for the guests', needs: ['files', 'page'] },
  { text: 'pls redo the menu bar on our website, it overlaps the logo', needs: ['files', 'page'] },
  { text: 'website for a bakery, warm colours, three sections', needs: ['files', 'page'] },
  { text: 'The button at the bottom of my page does nothing', needs: ['files', 'page'] },
  { text: 'Could you whip up a quick site for the school fair?', needs: ['files', 'page'] },
  { text: 'Zaubere mir eine schöne Seite für unsere Ferienwohnung', needs: ['files', 'page'] },
  { text: 'die schrift auf meiner webseite ist viel zu klein', needs: ['files', 'page'] },
  { text: 'Unser Verein braucht dringend eine neue Homepage', needs: ['files', 'page'] },
  { text: 'let’s build a game where you catch falling apples', needs: ['files', 'run'] },
  { text: 'a hangman game in german please', needs: ['files', 'run'] },
  { text: 'My game freezes after level two', needs: ['files', 'run'] },
  { text: 'Kannst du mir ein Quiz über Hauptstädte basteln?', needs: ['files', 'run'] },
  { text: 'das spiel startet nicht, schau mal bitte', needs: ['files', 'run'] },
  { text: 'I want to turn my recipe list into a little app', needs: ['app'] },
  { text: 'app to split the bill between friends', needs: ['app'] },
  { text: 'Schreibst du mir ein kleines Programm zum Umbenennen von Dateien?', needs: ['files', 'run'] },
  { text: 'theres a bug in my script it prints everything twice', needs: ['files', 'run'] },
  { text: 'Automate this: every photo in the folder should get the date in its name, write the code for it', needs: ['files', 'run'] },
  { text: 'Need a cover letter for a job at the library', needs: ['word'] },
  { text: 'type my notes up nicely as a document', needs: ['files', 'word'] },
  { text: 'Formulier mir bitte einen Brief ans Finanzamt', needs: ['word'] },
  { text: 'Lebenslauf aufhübschen bitte', needs: ['files', 'word'] },
  { text: 'Mach eine Einladung zum Sommerfest fertig zum Ausdrucken', needs: ['word'] },
  { text: 'put the prices from my notes in a table', needs: ['files', 'sheet'] },
  { text: 'Excel für die Vereinskasse, mit Summen', needs: ['sheet'] },
  { text: 'Kannst du die Zahlen als Tabelle aufbereiten?', needs: ['files', 'sheet'] },
  { text: 'I have to present our project tomorrow, can you do the slides', needs: ['slides'] },
  { text: 'Bitte 6 Folien zum Thema Wasser sparen', needs: ['slides'] },
  { text: 'could we get a one minute video for the neighbours about the new bins', needs: ['video'] },
  { text: 'Vertone mir das als kurzes Video', needs: ['video'] },
];
export const UNSEEN_TALK: readonly string[] = [
  'Is it hard to build a website yourself?', 'I made a game once, long ago', 'Which spreadsheet program do most people use?', 'Our website got a lot of visitors last week', 'How do people even make those little videos?',
  'Mein Neffe programmiert gerade ein Spiel, süß oder?', 'Wie schreibt man eigentlich einen guten Brief?', 'Die Seite 12 im Buch war mein Highlight', 'Brauche ich für eine Präsentation wirklich Folien?', 'Ich habe gestern einen langen Brief geschrieben',
];

/** A third set, written before the changed rule was run on it. Asked once. */
export const UNSEEN_2: readonly Wording[] = [
  { text: 'Hi! We are opening a café in March and there is no website yet, could you sort that out for us?', needs: ['files', 'page'] },
  { text: 'more space between the photos on the page', needs: ['files', 'page'] },
  { text: 'one page about our rabbit breeding, with prices', needs: ['files', 'page'] },
  { text: 'Impressum fehlt noch auf der Webseite', needs: ['files', 'page'] },
  { text: 'Auf der Startseite soll oben ein Video laufen', needs: ['files', 'page'] },
  { text: 'hau mir mal ne landingpage raus für den flohmarkt', needs: ['files', 'page'] },
  { text: 'I would like the snake to go faster in the game', needs: ['files', 'run'] },
  { text: 'two player ping pong game, same keyboard', needs: ['files', 'run'] },
  { text: 'Ein Kartenspiel für zwei, bitte mit Punktestand', needs: ['files', 'run'] },
  { text: 'im spiel fehlt ein pause knopf', needs: ['files', 'run'] },
  { text: 'something is wrong with my script, it stops halfway', needs: ['files', 'run'] },
  { text: 'Skript das alle leeren Ordner auflistet', needs: ['files', 'run'] },
  { text: 'countdown app until our holiday', needs: ['app'] },
  { text: 'Die App soll sich merken, was ich eingegeben habe', needs: ['files', 'run'] },
  { text: 'a polite letter to the council because of the noise', needs: ['word'] },
  { text: 'Kündigungsschreiben für meinen Handyvertrag', needs: ['word'] },
  { text: 'in dem Brief fehlt das Datum', needs: ['files', 'word'] },
  { text: 'Make me a certificate for the best cake', needs: ['word'] },
  { text: 'sort out my receipts into a spreadsheet', needs: ['files', 'sheet'] },
  { text: 'Tabelle: wer bringt was mit zum Grillen', needs: ['sheet'] },
  { text: 'slides for a talk about sleep, not too much text', needs: ['slides'] },
  { text: 'Kürze die Präsentation auf zehn Folien', needs: ['files', 'slides'] },
  { text: 'help me with a video that shows how to fold the tent', needs: ['video'] },
  { text: 'kleiner Film mit Stimme über unsere Schule', needs: ['video'] },
];
export const UNSEEN_TALK_2: readonly string[] = [
  'The website of the town hall was down again this morning', 'Are games bad for children?', 'My daughter wants to become a game designer', 'Do you like presentations?', 'Can you tell me what an app is?',
  'Der Film gestern war langweilig', 'Welche App nutzt ihr so fürs Wandern?', 'Kannst du mir erklären, was ein Skript ist?', 'Ich finde Webseiten mit viel Werbung furchtbar', 'Open the letter in my folder',
];

/** The thing in one sentence, the order in another. Written after a request of that shape was missed, before the fix for it. */
export const TWO_SENTENCES: readonly Wording[] = [
  { text: 'The opening hours on our page are wrong. Please write 9 to 5 instead.', needs: ['files', 'page'] },
  { text: 'Unsere Seite nennt noch den alten Vorstand. Trag bitte Frau Lenz ein.', needs: ['files', 'page'] },
  { text: 'I have a memory game with birds here. Put six more cards in.', needs: ['files', 'run'] },
  { text: 'Hier liegt mein Skript für die Fotos. Lass es auch Videos umbenennen.', needs: ['files', 'run'] },
  { text: 'There is a table with our members in the folder. Mr Hahn has left, take him out.', needs: ['files', 'sheet'] },
  { text: 'Die Präsentation hat zwölf Folien. Das ist zu viel, kürz sie auf acht.', needs: ['files', 'slides'] },
  { text: 'My letter to the bank is in this folder. The tone is too harsh.', needs: ['files', 'word'] },
  { text: 'Die Preisliste auf der Seite ist von letztem Jahr. Die neuen Preise stehen in preise.txt.', needs: ['files', 'page'] },
];
