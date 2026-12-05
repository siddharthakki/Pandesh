import { describe, expect, it } from 'vitest';
import { driveFileIdOf, googleDriveLinkIds } from '../runtime/connectors/gwsDriveAdapter';
import { INVENTED_APPROVAL } from '../runtime/piAgentEngine';

describe('Build 279: Google links the owner pastes', () => {
  it('takes the file id from Docs, Sheets, Slides and Drive links, and only from Google hosts', () => {
    expect(driveFileIdOf('https://docs.google.com/spreadsheets/d/1AbC-dEf_GhIjKlMnOp/edit?gid=1004898989#gid=1004898989')).toBe('1AbC-dEf_GhIjKlMnOp');
    expect(driveFileIdOf('https://docs.google.com/document/d/1Doc_IDxxxxxx/edit')).toBe('1Doc_IDxxxxxx');
    expect(driveFileIdOf('https://drive.google.com/file/d/1FileIDxxxxxx/view?usp=sharing')).toBe('1FileIDxxxxxx');
    expect(driveFileIdOf('https://drive.google.com/open?id=1OpenIDxxxxxx')).toBe('1OpenIDxxxxxx');
    expect(driveFileIdOf('https://drive.google.com/drive/folders/1FolderIDxxxx')).toBe('1FolderIDxxxx');
    expect(driveFileIdOf('plainId_123')).toBe('plainId_123');
    expect(driveFileIdOf('https://evil.example/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit')).toBeNull();
    expect(driveFileIdOf('http://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp')).toBeNull();
    expect(driveFileIdOf('not a link at all')).toBeNull();
    expect(driveFileIdOf('')).toBeNull();
  });

  it('finds every linked file in a message, once each', () => {
    const msg = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit?gid=1#gid=1  here the link to expenses, also (https://docs.google.com/document/d/1Doc_IDxxxxxx/edit) and again https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/view';
    expect(googleDriveLinkIds(msg)).toEqual(['1AbCdEfGhIjKlMnOp', '1Doc_IDxxxxxx']);
    expect(googleDriveLinkIds('check my expenses sheet in my drive')).toEqual([]);
  });

  it('recognises a reply that promises an approval card, and not ordinary talk about approvals', () => {
    // The production reply, 2026-12-05 20:28Z.
    expect(INVENTED_APPROVAL.test('Approve the request: A permission card should appear asking for access to this specific Google Drive file.')).toBe(true);
    expect(INVENTED_APPROVAL.test('An approval card will appear in Pandesh.')).toBe(true);
    expect(INVENTED_APPROVAL.test('Once you grant me permission, I can read it.')).toBe(true);
    expect(INVENTED_APPROVAL.test('Reading this file needs no approval.')).toBe(false);
    expect(INVENTED_APPROVAL.test('Your manager approved the budget request last week.')).toBe(false);
  });
});
