import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';

// Service worker со списком файлов сборки: приложение открывается без сети.
const offline = (): Plugin => ({
  name: 'offline-sw',
  generateBundle(_, bundle) {
    const files = ['./', './index.html', ...Object.keys(bundle).filter(f => f !== 'index.html').map(f => './' + f)];
    const version = createHash('sha1').update(files.join()).digest('hex').slice(0, 8);
    this.emitFile({ type: 'asset', fileName: 'sw.js', source: `
const CACHE = 'sr-${version}', FILES = ${JSON.stringify(files)};
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k =>
  Promise.all(k.filter(n => n.startsWith('sr-') && n !== CACHE).map(n => caches.delete(n))))));
self.addEventListener('fetch', e => {
  if (e.request.method === 'GET') e.respondWith(caches.match(e.request, { ignoreVary: true }).then(r => r || fetch(e.request)));
});
` });
  },
});

export default defineConfig({ base: './', plugins: [react(), offline()] });
