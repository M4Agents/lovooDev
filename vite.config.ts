import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { assertBrowserSafeKey } from './src/lib/supabaseKeyFetch.js';

function rejectAdminBrowserKey() {
  return {
    name: 'reject-admin-browser-key',
    config(_config: unknown, env: { mode: string }) {
      const loaded = loadEnv(env.mode, process.cwd(), 'VITE_');
      assertBrowserSafeKey(loaded.VITE_SUPABASE_ANON_KEY);
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), rejectAdminBrowserKey()],
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom'],
          supabase: ['@supabase/supabase-js'],
          router: ['react-router-dom'],
          icons: ['lucide-react']
        }
      }
    }
  },
  server: {
    port: 3000,
    host: true
  },
  preview: {
    port: 3000,
    host: true
  }
});
