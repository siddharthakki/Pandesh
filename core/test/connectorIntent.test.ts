import { describe, it, expect } from 'vitest';
import { judgeCalendarMutationIntent, judgeConnectorMutationIntent, saysNobodyMailed } from '../domain/connectorIntent';

const verdict = (tool: string, text: string) => judgeCalendarMutationIntent(tool, text).allowed;

describe('calendar mutation needs the user to have asked for one', () => {
  it('refuses a draft for the observed failure: three slots without creating events', () => {
    const text = 'Suggest three available 30-minute meeting slots next week for me and Anna, without creating any events.';
    const result = judgeCalendarMutationIntent('calendar_draft_event', text);
    expect(result.allowed).toBe(false);
    expect((result as { reason: string }).reason).toMatch(/no approval was requested/);
    for (const tool of ['calendar_create_event', 'calendar_update_event', 'calendar_delete_event']) expect(verdict(tool, text)).toBe(false);
  });

  it.each([
    'When am I free tomorrow afternoon?',
    'Find me three free slots for a 45 minute call this week',
    "What's my availability on Thursday",
    "Don't book anything, just show open times",
    'Suggest some times for a meeting with Sam. No events please.',
    'This is read-only: when is Friday free?',
  ])('refuses a mutation for a read-only request: %s', (text) => {
    expect(verdict('calendar_draft_event', text)).toBe(false);
  });

  it.each([
    'Schedule a meeting with Anna tomorrow at 15:00',
    'Book the Tuesday 10:00 slot',
    'Suggest three slots next week and then create the first one',
    'Find a time on Friday and book a 30 minute call with Sam',
    'Please add a dentist appointment on 3 November at 9',
    'Cancel my 2pm meeting',
    'Yes, go ahead',
    "Don't forget to schedule the review for Monday 10:00",
    'Without asking me again, book the Friday slot',
  ])('allows a mutation (still behind the approval card) when it was asked for: %s', (text) => {
    expect(verdict('calendar_draft_event', text)).toBe(true);
    expect(verdict('calendar_create_event', text)).toBe(true);
  });

  it('never judges read tools or other connectors', () => {
    expect(verdict('calendar_check_availability', 'without creating events')).toBe(true);
    expect(verdict('calendar_list_events', 'without creating events')).toBe(true);
    expect(verdict('gmail_search', 'without creating events')).toBe(true);
    expect(verdict('calendar_draft_event', '')).toBe(true);
    expect(verdict('calendar_draft_event', undefined)).toBe(true);
  });
});

// 2026-12-22: the word rules refused orders the person had really given, before any approval card could be shown.
describe('a polite or limited order is still an order', () => {
  const calendar = (text: string) => judgeConnectorMutationIntent('calendar_create_event', text).allowed;
  const gmail = (text: string) => judgeConnectorMutationIntent('gmail_apply_plan', text).allowed;

  it.each([
    'Can you book the first available time with Dr. Weber next week?',
    'Could you put the team sync into the next free slot on Thursday?',
    "I'd like to schedule a call with Anna; pick a free time on Monday",
    'I’d like to schedule a call with Anna; pick a free time on Monday',
    'Create a focus block tomorrow from 9 to 11, no meetings',
    "Add the dentist appointment on Tuesday at 3 and don't change anything else",
    'Move my 3pm meeting to 4pm without changing the attendees',
    'Schedule the review for Friday 10:00 but do not send invites yet',
    "Don't delete the 3pm meeting, move it to 4pm",
    'Hey Pandesh, can you please book the first free slot on Friday?',
  ])('calendar change goes on to the approval card: %s', (text) => {
    expect(calendar(text)).toBe(true);
  });

  it.each([
    'When am I free on Monday?',
    "Suggest a time for the call, but don't create anything",
    'Do not book it yet, just show me the slots',
    // The opposite mistake: an order that the person takes back, or a question that only looks like a request.
    "Book it. Actually don't book anything, just show me the slots",
    "Schedule the review but don't create it yet",
    'Find a free slot for the review and add nothing, this is read-only',
    'Can you tell me when I am free next week?',
    'Suggest three slots for Thursday, no new events',
  ])('calendar change stays refused: %s', (text) => {
    expect(calendar(text)).toBe(false);
  });

  it.each([
    'Can you archive all newsletters which are older than a month?',
    "Archive the newsletters but don't touch anything from my boss",
    'Please label everything from the bank as Finance, which I asked for last week too',
  ])('inbox change goes on to the approval card: %s', (text) => {
    expect(gmail(text)).toBe(true);
  });

  it.each([
    'How many newsletters are in my inbox?',
    'Preview which mails you would archive',
    'Which newsletters would you archive?',
    'Can you show me which newsletters I could archive?',
    "Archive the newsletters, but don't change anything yet",
  ])('inbox change stays refused: %s', (text) => {
    expect(gmail(text)).toBe(false);
  });

  it('"do not send invites" goes on to its card, where Core leaves the guests off', () => {
    for (const text of ['Schedule the review for Friday 10:00 but do not send invites yet', "Book the review on Friday at 10, don't invite anyone yet"]) {
      expect(calendar(text)).toBe(true); expect(saysNobodyMailed(text)).toBe(true);
    }
    // Nobody said anything about invites: the attendees stay and the card says Google will email them.
    for (const text of ['Schedule the review for Friday 10:00 with Anna', 'Move my 3pm meeting to 4pm without changing the attendees']) {
      expect(calendar(text)).toBe(true); expect(saysNobodyMailed(text)).toBe(false);
    }
  });

  it.each([
    'Schedule a meeting with Sam on Friday at 10 but do not send Sam an invite yet', "Schedule a call with Sam on Friday at 10, but don't send anything to him yet", 'Book the review on Friday at 10 without telling Sam',
    "Create the dinner with Sam on Friday at 7, but don't let him know", 'Schedule the review with Sam on Friday at 10, no emails', 'Erstelle den Termin mit Sam am Freitag um 10, aber sende keine Einladungen',
  ])('nobody is mailed against the person\'s words: %s', (text) => {
    expect(saysNobodyMailed(text)).toBe(true);
  });
  it.each([
    "Cancel the meeting with the team on Friday and notify everyone. Don't send the agenda either", 'Delete the kickoff and tell the guests. Do not email the caterer, I will call them',
    "Move the standup to 10 so the guests get the update, and don't tell my boss I asked", 'Reschedule the dentist to Tuesday. No notifications on my phone for it please',
    "Schedule the review with Sam and Ana on Friday at 10 and invite them. Don't send the agenda yet, I am still writing it", "Invite Sam and Ana to the review on Friday at 10. Don't invite Tom",
    "Schedule the kickoff with Sam for Monday 9 and send the invite today, don't send it tomorrow",
  ])('guests the person wants to have told are told: %s', (text) => expect(saysNobodyMailed(text)).toBe(false));
  // Second and third look of the review. When it is not clear, nobody is mailed and the card says so.
  it.each([
    "Schedule a meeting with Sam on Friday at 10 but don't send it yet", "Move the review to 4pm but don't send it out yet", 'Move the review to 4pm, do not send out anything yet', "Move the review to 4pm and don't send any emails",
    "Move the review to 4pm, don't send any emails to the guests", "Cancel Friday's lunch, don't send any mail about it", 'Schedule lunch with Sam on Friday at 12. Do not send a calendar mail', "Move the standup to 10 and don't notify the team",
    'Cancel the review on Friday without informing the team', "Cancel the workshop but don't let the team know yet", "Delete the kickoff. Don't email the client, I will call them myself", 'Move the 3pm to 4pm, no mail to the guests please',
    'Move the 3pm to 4pm. Nobody should be notified', 'Schedule the call with Sam, he should not get an invite yet', 'Book the review with Sam but hold the invitation back', 'Silently move the 3pm to 4pm',
    'Verschiebe das Meeting auf 16 Uhr, aber benachrichtige die Gäste nicht', 'Verschiebe das Meeting, bitte niemanden benachrichtigen', 'Lösche den Termin und sag den Gästen nichts', 'Verschiebe das Meeting, ohne die Teilnehmer zu informieren',
    'Erstelle den Termin mit Sam, die Einladung aber noch nicht verschicken', 'Trag das Essen mit Sam ein, lade ihn aber noch nicht ein', 'Verschiebe das Meeting, aber verschicke nichts', 'Lösche den Termin, Sam soll davon nichts mitbekommen',
  ])('no mail when in doubt: %s', (text) => expect(saysNobodyMailed(text)).toBe(true));
  it.each([
    "Move my 3pm with the team to 4pm and let them know. Don't send anything to my boss", 'Invite Sam to the lunch on Friday at 12. Do not tell Maria, it is a surprise for her', 'Move the review to 4pm and tell everyone. I never send updates late',
    'Book the offsite with Sam and Ana and invite them. No emails after 6pm is our team rule', 'Lade Sam und Ana zum Review ein. Tom bitte nicht einladen', 'Verschiebe das Review auf 16 Uhr und informiere alle. Ich will keine Absagen bekommen',
    'Verschiebe das Meeting mit Sam auf 16 Uhr', 'Schedule the review with Sam and Ana on Friday at 10', "Cancel the lunch with Sam, I can't be there", 'Move the call with Ana to 3, not to 4', 'Trag das Meeting mit Sam am Freitag ein, nicht am Donnerstag',
  ])('the guests are mailed: %s', (text) => expect(saysNobodyMailed(text)).toBe(false));
  it.each([
    'Cancel my 1:1 with my boss tomorrow, but don\'t notify my boss yet, I will tell him myself', "Move the meeting with my lawyer to Tuesday at 3 and don't email my lawyer about it", "Move the review to 4pm and tell Ana about the new room, but don't notify the guests",
    'Cancel the planning meeting, do not notify the attendees. Please tell Sarah to free the room', "Invite Sam to the review on Friday at 10, but don't tell him yet", "Move the review to 4pm. Don't send the guests a note about it", 'Verschiebe das Review auf 16 Uhr, die Gäste sollen keine Mail bekommen',
    'Move the review to 4pm without a notification to the guests', 'Cancel the review on Friday without any email to the attendees', 'Schedule the review with Sam on Friday at 10, no calendar invite for him please', 'Add Sam to the review on Friday but Sam does not need an invite',
    'Sag den Termin am Freitag ab, ohne Mail an die Teilnehmer', 'Sag den Termin am Freitag ab, bitte ohne dass die Gäste eine Nachricht bekommen', 'Move the review to 4pm and skip the notification', "Move the review to 4pm but don't announce it yet", "Move the review to 4pm, the guests shouldn't hear about it yet",
    'Cancel the review and do not alert the board members', "Cancel the review, please don't ping anyone about it", "Move the dinner to 7 and don't share it with the family", 'Verschiebe das Review und gib den Teilnehmern nicht Bescheid', 'Verschiebe das Review, aber schreib die Teilnehmer nicht an',
    'Verschiebe das Review, es soll niemand etwas davon erfahren', 'Lösche den Termin am Freitag stillschweigend', 'Schedule the review with Sam on Friday at 10. I will send the invites myself later', 'Erstelle das Review mit Sam am Freitag, die Einladung schicke ich später selbst',
    // Not from the review.
    'Schedule the review with Sam on Friday at 10, send the invites later', 'Book lunch with Sam on Friday and notify him once I confirm', "Move the 3pm to 4pm. Don't call, email or message the guests", "Invite Sam and Ana to lunch on Friday, but don't send anything yet", "Don't notify the guests yet that the review moves to 4pm. Tell them when the room is fixed",
    'Trag das Essen mit Sam und Ana ein. Ich informiere sie selbst', 'Verschiebe das Meeting und schreib Sam erst morgen', "Cancel the lunch, Sam mustn't find out yet", 'Move the review to 4pm and refrain from mailing the group', 'Cancel it. No word to anyone, no messages', 'Delete the sync; avoid notifying Ana', 'Lade Sam zum Essen ein, aber sag ihm noch nichts',
    // Typed in a hurry.
    'Delete the kickoff event, dont send out the cancellation', 'move standup to 10 dont tell anyone', 'push the 3pm to 4, dont email ppl', 'add ana to the review but dont send her anything', 'create the event with sam for fri 10 but he mustnt see it yet',
    'Lösche den Termin am Freitag, es soll keine Absage rausgehen', "cancel the 1:1 tomorrow, don't tell my boss", 'Move the review to 4 and tell Ana the new room; do not ping Tom and Lisa', 'Trag das Review mit Sam ein, bitte nicht rumschicken', 'Trag das Review mit Sam ein aber noch nix schicken',
    'Verschiebe das Review, ich sags den Leuten selber', 'Trag das Essen mit Ana ein, sie soll nichts merken', 'Trag das Essen mit Ana ein, behalt das bitte für dich', 'move the review to 4 w/o notifying anyone', 'book lunch with sam fri 12, invite comes later from me', 'move the review to 4, keep sam out of the loop for now',
    'cancel the sync, id rather tell them in person', 'move the sync to 4, guests will be told by me', 'cancel lunch with sam but keep it quiet between us, no msg, dont notify',
  ])('no mail, whatever the words: %s', (text) => expect(saysNobodyMailed(text)).toBe(true));
  it.each([
    'Lege den Termin mit Sam am Freitag um 10 an und lade ihn ein. Die Agenda noch nicht verschicken', 'Trag das Review mit Sam am Freitag um 10 ein, die Folien verschicke ich nicht vorher', 'Schedule the review with Sam on Friday at 10 and name it "Quietly brilliant ideas"', "Move the review to 4pm and don't forget to notify the guests",
    'Schedule lunch with Sam on Friday, not on Thursday', "Schedule the review with Sam. I don't know the room yet", 'Sag den Termin am Freitag ab, nicht den am Montag', 'Move the review quietly. Notify them.', 'Schedule a call with Sam on Friday at 10, no later than 11', 'and notify them', 'and invite them', "Book a table with Ana at 7, we don't need a projector",
    "Set up a call with Sam on Friday at 10. He doesn't know the address, so put it in the description", "Invite Sam and Tom to the review on Friday at 10. Don't invite Tom's assistant", 'Schedule the review event with Sam, I want it sent today', 'Cancel the lunch with Sam, I cant make it',
  ])('mail as usual: %s', (text) => expect(saysNobodyMailed(text)).toBe(false));
  it.each(['Trag das Meeting mit Sam ein, aber schick ihm noch nichts', "Book the call with Sam, but don't invite Sam yet", "Cancel it, but don't tell the guests", 'Move my 3pm to 4pm without notifying anyone', "Delete the lunch, don't send anything", 'Delete the review on Friday without telling Sam'])('nobody is told: %s', (text) => expect(saysNobodyMailed(text)).toBe(true));
  it.each(['Schedule a call with Sam on Friday at 10', "Cancel my 3pm with Sam, and don't send me a reminder", 'Move the standup to 10 and tell Sam', "Move my 3pm to 4pm, don't change the title"])('guests are mailed as usual: %s', (text) => expect(saysNobodyMailed(text)).toBe(false));
  it("a cancellation without a notice still goes on to its card, and \"don't book it without asking me\" does not", () => {
    expect(judgeConnectorMutationIntent('calendar_delete_event', "Cancel my 3pm with Sam tomorrow but don't send a cancellation notice").allowed).toBe(true);
    expect(calendar("Find a time for lunch with Sam next week. Don't book it without asking me, and update me when you have options")).toBe(false);
    expect(calendar("Find a time for lunch. Don't book without asking me, and update me when you have options")).toBe(false);
    expect(calendar("Don't book it until I confirm. Move the standup to 10.")).toBe(false);
  });
});
