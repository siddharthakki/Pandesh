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
  const calendar = (text: string, args?: Record<string, unknown>) => judgeConnectorMutationIntent('calendar_create_event', text, args).allowed;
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

  it('"do not send invites" is kept: an event with attendees would email them, so it is sent back without them', () => {
    const text = 'Schedule the review for Friday 10:00 but do not send invites yet';
    const withGuests = judgeConnectorMutationIntent('calendar_create_event', text, { title: 'Review', attendees: ['anna@example.com'] });
    expect(withGuests.allowed).toBe(false);
    expect((withGuests as { reason: string }).reason).toMatch(/said not to send invites.*again without "attendees"/);
    expect(calendar(text, { title: 'Review' })).toBe(true);
    expect(calendar(text, { title: 'Review', attendees: [] })).toBe(true);
    expect(calendar("Book the review on Friday at 10, don't invite anyone yet", { attendees: ['anna@example.com'] })).toBe(false);
    // Nobody said anything about invites: the attendees stay and the card says Google will email them.
    expect(calendar('Schedule the review for Friday 10:00 with Anna', { attendees: ['anna@example.com'] })).toBe(true);
    expect(calendar('Move my 3pm meeting to 4pm without changing the attendees', { attendees: ['anna@example.com'] })).toBe(true);
  });

  it.each([
    'Schedule a meeting with Sam on Friday at 10 but do not send Sam an invite yet', "Schedule a call with Sam on Friday at 10, but don't send anything to him yet", 'Book the review on Friday at 10 without telling Sam',
    "Create the dinner with Sam on Friday at 7, but don't let him know", 'Schedule the review with Sam on Friday at 10, no emails', 'Erstelle den Termin mit Sam am Freitag um 10, aber sende keine Einladungen',
  ])('nobody is mailed against the person\'s words: %s', (text) => {
    expect(saysNobodyMailed(text)).toBe(true);
    expect(calendar(text, { title: 'Review', attendees: ['sam@example.com'] })).toBe(false);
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
  it.each(['Trag das Meeting mit Sam ein, aber schick ihm noch nichts', "Book the call with Sam, but don't invite Sam yet", "Cancel it, but don't tell the guests", 'Move my 3pm to 4pm without notifying anyone', "Delete the lunch, don't send anything", 'Delete the review on Friday without telling Sam'])('nobody is told: %s', (text) => expect(saysNobodyMailed(text)).toBe(true));
  it.each(['Schedule a call with Sam on Friday at 10', "Cancel my 3pm with Sam, and don't send me a reminder", 'Move the standup to 10 and tell Sam', "Move my 3pm to 4pm, don't change the title"])('guests are mailed as usual: %s', (text) => expect(saysNobodyMailed(text)).toBe(false));
  it("a cancellation without a notice still goes on to its card, and \"don't book it without asking me\" does not", () => {
    expect(judgeConnectorMutationIntent('calendar_delete_event', "Cancel my 3pm with Sam tomorrow but don't send a cancellation notice").allowed).toBe(true);
    expect(calendar("Find a time for lunch with Sam next week. Don't book it without asking me, and update me when you have options")).toBe(false);
    expect(calendar("Find a time for lunch. Don't book without asking me, and update me when you have options")).toBe(false);
    expect(calendar("Don't book it until I confirm. Move the standup to 10.")).toBe(false);
  });
});
