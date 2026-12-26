import { describe, expect, it } from 'vitest';
import { asksForOwnBooking } from '../runtime/ownBookings';

describe('own tickets and bookings come before the web', () => {
  it.each(['City museum tickets', 'my cinema tickets', 'which tickets did i book for todays tour', 'train tickets tomorrow', 'show me the boarding pass', 'hotel booking number', 'where are our tickets for the tower',
    'how much did our tickets cost', 'check-in code for the apartment', 'unsere Fahrkarten nach Hamburg', 'Buchungsnummer vom Hotel', 'did i book the planetarium? tickets?'])('means what the person has: %s', (t) => { expect(asksForOwnBooking(t)).toBe(true); });
  it.each(['buy tickets for the circus', 'how much are tickets for the tower', 'book two tickets for the opera', 'cheap train tickets to Rome', 'are there tickets available for Friday', 'close the Jira ticket', 'fix the ticket list in app.js',
    'add a booking page to my website', 'what is the weather', 'Tickets für die Oper kaufen', ''])('is about something else: %s', (t) => { expect(asksForOwnBooking(t)).toBe(false); });
});
