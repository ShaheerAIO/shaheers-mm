import { supabaseBackend } from './supabaseBackend';
import type { Backend } from './types';

export type * from './types';

/** The only module that knows which server the app talks to. */
export const backend: Backend = supabaseBackend;
