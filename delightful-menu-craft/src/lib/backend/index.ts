import { createAwsBackend } from './awsBackend';
import { supabaseBackend } from './supabaseBackend';
import type { Backend } from './types';

export type * from './types';

/**
 * The only module that knows which server the app talks to, chosen at build
 * time: `VITE_BACKEND=aws` → the API served next to the app; otherwise Supabase.
 * Vite inlines the comparison, so the unused backend is never constructed and
 * Rollup drops it (vite.config.ts marks src/lib/supabase.ts side-effect free so
 * that holds for Supabase too).
 */
export const backend: Backend = import.meta.env.VITE_BACKEND === 'aws' ? createAwsBackend() : supabaseBackend;
