/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `aws` builds against the same-origin API (src/lib/backend/awsBackend.ts); anything else uses Supabase. */
  readonly VITE_BACKEND?: 'aws' | 'supabase';
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
