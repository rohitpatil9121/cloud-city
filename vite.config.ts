import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

// Relative links, so the build works at any address, including a sub-folder.
export default defineConfig({base: './', plugins: [react()], build: {target: 'es2022', chunkSizeWarningLimit: 900}});
