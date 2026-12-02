import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { setKnownWriteMode } from '../api/write-mode';

// Vitest runs without globals, so Testing Library cannot unmount on its own between tests.
afterEach(cleanup);

// The stores of drafts kept in the browser open only when the server says `open` (api/write-mode.ts). Tests run
// against an open knowledge base unless they set otherwise; write-mode.test.ts checks how the mode is learned.
beforeEach(() => setKnownWriteMode('open'));
