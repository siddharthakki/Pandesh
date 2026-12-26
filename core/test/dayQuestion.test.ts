import { describe, expect, it } from 'vitest';
import { asksAboutTheDay, bookedSinceCheck, directionsLink } from '../runtime/dayQuestion';

describe('questions about the own day', () => {
  it('are known without the word calendar', () => {
    for (const q of ["What's next?", 'whats next', 'Ok, what is next today?', 'Was kommt als nächstes?', 'Was steht als nächstes an?', 'Plan the rest of my day', 'plan our evening', 'Plane den Rest des Tages', 'We are running 20 minutes late, what does that change?', "we're late", 'I am 10 min late', 'Wir sind 20 Minuten zu spät', 'Is there time to eat something between the tower and the boat?', 'Do we have enough time for lunch?', 'Haben wir noch Zeit für ein Eis vor dem Turm?', 'When do we have to leave?', 'What do we have planned for tomorrow?', "What's the plan for tonight?", 'Where do we have to go now?', 'Was haben wir morgen?', 'can we still make it to the boat?', 'Next stop is the lighthouse? How to reach from the museum', 'How do we get there?', 'how far is it from the pier to the tower?', 'Wie kommen wir zum Hafen?', 'Wie lange dauert es zu Fuß zum Turm?'])
      expect(asksAboutTheDay(q), q).toBe(true);
  });
  it('are not work, knowledge or a chat about something else', () => {
    for (const q of ['Plan the sprint for my project tomorrow', "What's next in the build?", 'What is the next prime after 7?', 'Is there time complexity in quicksort?', 'The train was late in the story', 'Write a poem about the evening', 'What is love?', 'Remind me tomorrow at 9', "What's on the screen?", 'Thanks', 'Make a page about our trip', 'How do I save time in Excel?', 'How do I get to the settings?', 'How long is the way of the samurai book?'.replace('way', 'story'), 'How to go from beginner to level 5?', '']) expect(asksAboutTheDay(q), q).toBe(false);
    expect(asksAboutTheDay("What's next?", 'Fix the login of my app')).toBe(false);
    expect(asksAboutTheDay("What's next?", 'Plan the rest of my day')).toBe(true);
  });
  it('an entry that says not booked sends to the mail, any other does not', () => {
    for (const [title, text] of [['Glass Palace (not reserved)', ''], ['Rose Garden', 'We still have to buy the tickets'], ['Tower', '<a href="https://x.example">Book tickets</a>'], ['Turm', 'Noch nicht gebucht']])
      expect(bookedSinceCheck(title, text), title).toContain('gmail_search');
    expect(bookedSinceCheck('Glass Palace (not reserved)', '')).toContain('"Glass Palace"');
    for (const [title, text] of [['Star Tower (booked)', 'Order 778812'], ['Lunch', 'Bring cash'], ['Book club', 'Bring the book'], ['', 'not booked']]) expect(bookedSinceCheck(title, text), title).toBeNull();
  });
  it('a place gets a link to the way there, an online meeting none', () => {
    expect(directionsLink('Pier 2, North Quay')).toBe('https://www.google.com/maps/dir/?api=1&destination=Pier%202%2C%20North%20Quay');
    for (const none of ['', 'https://zoom.us/j/1', 'Microsoft Teams', 'Online']) expect(directionsLink(none), none).toBeNull();
  });
});
