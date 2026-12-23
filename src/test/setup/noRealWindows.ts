/** Tests open no file on the screen of the PC they run on: Pandesh opens a finished file by itself when the person asked to see it. */
import { vi } from 'vitest';

vi.mock('../../../core/runtime/fileOpener', () => ({ fileOpener: { open: vi.fn() } }));
