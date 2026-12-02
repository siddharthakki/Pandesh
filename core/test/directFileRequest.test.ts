import { describe, it, expect } from 'vitest';
import { parseDirectFileRequest, directFileToolArgs } from '../runtime/directFileRequest';

/** Build 247: plain file requests skip the model; anything that is not unambiguous goes to the model. */
describe('direct file requests (no model)', () => {
  it.each([
    ['find all pdf files in my downloads', { tool: 'find_files', pattern: '*.pdf', folder: 'downloads' }],
    ['find *.csv in D:\\Data', { tool: 'find_files', pattern: '*.csv', folder: 'D:\\Data' }],
    ['please find invoice-2026.pdf in Documents', { tool: 'find_files', pattern: 'invoice-2026.pdf', folder: 'Documents' }],
    ['find files named "budget" in my documents folder', { tool: 'find_files', pattern: 'budget', folder: 'documents' }],
    ['search for "Acme GmbH" in D:\\Projects\\Pandesh\\docs', { tool: 'search_content', pattern: 'Acme GmbH', folder: 'D:\\Projects\\Pandesh\\docs' }],
    ['which files mention "Project Birch"?', { tool: 'search_content', pattern: 'Project Birch', folder: undefined }],
    ['show lines 10-40 of core/runtime/fastFiles.ts', { tool: 'read_file', path: 'core/runtime/fastFiles.ts', startLine: 10, endLine: 40 }],
    ['what is in my downloads?', { tool: 'list_directory', folder: 'downloads' }],
    ['list the files in D:\\Temp', { tool: 'list_directory', folder: 'D:\\Temp' }],
  ])('%s', (text, expected) => {
    expect(parseDirectFileRequest(text)).toEqual(expected);
  });

  it.each([
    'find the invoice from Acme and summarize it',
    'find my latest invoice',
    'search for invoices from last month',
    'what is the best way to organise my downloads?',
    'show me the code that handles login',
    'find all pdf files in downloads and delete them',
    'read lines 50-10 of a.ts',
    'write a website with cats',
    'which file is the newest?',
  ])('goes to the model: %s', (text) => {
    expect(parseDirectFileRequest(text)).toBeNull();
  });

  it('builds the tool arguments the tools expect', () => {
    expect(directFileToolArgs({ tool: 'find_files', pattern: '*.pdf', folder: 'downloads' })).toEqual({ pattern: '*.pdf', searchRoots: ['downloads'] });
    expect(directFileToolArgs({ tool: 'read_file', path: 'a.ts', startLine: 1, endLine: 5 })).toEqual({ filePath: 'a.ts', startLine: 1, endLine: 5 });
    expect(directFileToolArgs({ tool: 'list_directory', folder: 'D:\\Temp' })).toEqual({ dirPath: 'D:\\Temp' });
  });
});

describe('direct answers are readable', () => {
  it('turns list_directory JSON into a list', async () => {
    const { formatDirectAnswer } = await import('../runtime/directFileRequest');
    const json = JSON.stringify({ directory: 'D:/x', fileCount: 1, folderCount: 1, totalCount: 2, returnedCount: 2, items: [{ name: 'a.md', isDirectory: false, size: 2048, lastModified: '2026-11-15T12:00:00Z' }, { name: 'img', isDirectory: true }] });
    expect(formatDirectAnswer('list_directory', json)).toBe('D:/x: 1 file(s), 1 folder(s)\n- a.md (2.0 KB, 2026-11-15)\n- img\\ (folder)');
    expect(formatDirectAnswer('find_files', 'as is')).toBe('as is');
    expect(formatDirectAnswer('list_directory', 'not json')).toBe('not json');
  });
});
