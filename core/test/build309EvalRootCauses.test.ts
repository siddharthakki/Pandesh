import { describe, expect, it } from 'vitest';
import { stripInternalMarkers } from '../runtime/internalMarkers';
import { TURN_STATE_CLOSE, TURN_STATE_OPEN } from '../runtime/turnState';
import { asksToMakeSomething, withoutPastedData } from '../runtime/makeIntent';
import { BUTLER_PERSONA_PROMPT_SECTION } from '../domain/replyPersona';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';
import { extractWeatherLocation } from '../shared/weatherLocation';
import { evaluateExpression } from '../runtime/arithmeticCheck';

describe('Build 309: execution metadata stays out of replies', () => {
  it('removes the turn-state markers Core writes, and nothing else', () => {
    const reply = `I have updated the details for your trip.\n\n${TURN_STATE_CLOSE}`;
    expect(stripInternalMarkers(reply)).toBe('I have updated the details for your trip.');
    expect(stripInternalMarkers(`${TURN_STATE_OPEN}\nHello`)).toBe('Hello');
  });
  it('leaves a reply without markers exactly as it is', () => {
    const reply = 'The end of the state of play is near.  ';
    expect(stripInternalMarkers(reply)).toBe(reply);
  });
});

describe('Build 309: material after a text-work instruction is not a request', () => {
  it('a short sentence to translate that contains "send" is not a send', () => {
    expect(asksToMakeSomething('Translate into German: Please send the updated quotation by Friday.')).toBe(false);
    expect(withoutPastedData('Translate into German: Please send the updated quotation by Friday.')).not.toMatch(/send/i);
  });
  it('a real send is still an action', () => {
    expect(asksToMakeSomething('Please send the updated quotation to Bob by email.')).toBe(true);
  });
});

describe('Build 309: memory-operation claims are checked when a memory operation is in scope', () => {
  const promise = 'I have noted that for your hypothetical trip to Paris, you intend to travel by bus on Monday. I will keep that in mind.';
  it('plain conversation: "I will keep that in mind" stands', () => {
    expect(withholdUnsupportedActionClaims(promise, [], { memoryOperationInScope: false }).withheld).toHaveLength(0);
  });
  it('a memory request with no memory write: the same promise is still withheld', () => {
    expect(withholdUnsupportedActionClaims(promise, [], { memoryOperationInScope: true }).withheld.map((w) => w.kind)).toContain('memory');
  });
  it('the strict default is unchanged when the caller does not say', () => {
    expect(withholdUnsupportedActionClaims(promise, []).withheld.map((w) => w.kind)).toContain('memory');
  });
  it('an explicit storage claim is checked even in plain conversation', () => {
    expect(withholdUnsupportedActionClaims("I've saved that to your memory.", [], { memoryOperationInScope: false }).withheld.map((w) => w.kind)).toContain('memory');
  });
});

describe('Build 309: a tool object counts only as the object of the verb', () => {
  it('a message about an appointment is text, not a calendar action', () => {
    expect(asksToMakeSomething('Draft a short message to a teacher about appointment request.')).toBe(false);
  });
  it('putting something in a tool is still an action', () => {
    expect(asksToMakeSomething('Add the dentist appointment to my calendar.')).toBe(true);
    expect(asksToMakeSomething('Create two tasks: buy milk and call Bob.')).toBe(true);
    expect(asksToMakeSomething('Schedule an appointment with Dr. Weber on Friday.')).toBe(true);
  });
  it('a pronoun can stand for a tool object named earlier; text verbs stay text', () => {
    expect(asksToMakeSomething('Check my reminders, then add one for today at 6 pm to water the plants.')).toBe(true);
    expect(asksToMakeSomething('I got an appointment invite from the school. Draft one reply that accepts it.')).toBe(false);
  });
});

describe('Build 309: a place named before a weather word must be right before it', () => {
  it('a season in another clause is not a place', () => {
    expect(extractWeatherLocation('Explain what happens with bike tire in winter when temperature is involved.')).toBeNull();
    expect(extractWeatherLocation('I am planning a picnic. What should I consider about dry weather?')).toBeNull();
  });
  it('real places still resolve', () => {
    expect(extractWeatherLocation('What is the temperature in Ulm?')).toBe('Ulm');
    expect(extractWeatherLocation('in Munich weather today')).toBe('Munich');
    expect(extractWeatherLocation('What will the weather be in Berlin tomorrow, and should I take an umbrella?')).toBe('Berlin');
  });
});

describe('Build 309: calculate handles H:MM clock times and durations', () => {
  it('adds and subtracts times exactly', () => {
    expect(evaluateExpression('16:25 + 2:35')).toBe('19:00');
    expect(evaluateExpression('11:30 + 0:45')).toBe('12:15');
    expect(evaluateExpression('17:10 - 9:45')).toBe('7:25');
    expect(evaluateExpression('3:15 + 4:15 + 1:30 + 1:15')).toBe('10:15');
  });
  it('says when a time of day passes midnight', () => {
    expect(evaluateExpression('22:30 + 3:00')).toBe('25:30 (1:30 on a 24-hour clock, 1 day later)');
  });
  it('plain arithmetic is unchanged', () => {
    expect(evaluateExpression('34 * 2 + 6')).toBe('74');
    expect(() => evaluateExpression('1 / 0')).toThrow(/division by zero/);
  });
});

describe('Build 309: the butler persona is a voice, not content', () => {
  it('tells the model to keep its address out of what it writes for the owner', () => {
    expect(BUTLER_PERSONA_PROMPT_SECTION).toMatch(/never part of what you produce/);
    expect(BUTLER_PERSONA_PROMPT_SECTION).toMatch(/translation, draft/);
  });
});
