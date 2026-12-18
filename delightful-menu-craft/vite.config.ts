import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "127.0.0.1",
    port: 3000,
  },
  plugins: [react(), mode === "development" && componentTagger()].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      // src/lib/supabase.ts creates the Supabase client at import. Declaring it
      // side-effect free lets an AWS build (VITE_BACKEND=aws), which imports but
      // never uses the Supabase backend, drop it and supabase-js entirely. A
      // Supabase build uses its exports, so it is bundled exactly as before.
      treeshake: {
        moduleSideEffects: (id) => !id.endsWith("/src/lib/supabase.ts"),
      },
    },
  },
}));
