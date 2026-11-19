// sw.js - Service Worker con Cache API

// 1. Definimos el nombre y la versión de la caché estática
const CACHE_NAME = 'devconnect-shell-v6';

// 2. Listamos todos los recursos estáticos esenciales que forman el App Shell
const LOCAL_ASSETS = [
    '/',
    '/index.html',
    '/css/style.css',
    '/js/db.js',
    '/js/app.js',
    '/manifest.json',
    '/images/icon-192x192.png',
    '/images/icon-512x512.png'
];

const EXTERNAL_ASSETS = [
    'https://cdn.jsdelivr.net/npm/idb@7/build/umd.js',
    'https://cdn.tailwindcss.com',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css'
];

self.addEventListener('install', event => {
    console.log('SW: Guardando recursos estáticos en la caché...');

    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        console.log('SW: Caché abierta con éxito:', CACHE_NAME);

        await cache.addAll(LOCAL_ASSETS);

        await Promise.all(EXTERNAL_ASSETS.map(async url => {
            try {
                await cache.add(url);
            } catch (err) {
                console.warn('SW: No se pudo precargar un recurso externo:', url, err);
            }
        }));

        console.log('SW: Recursos del App Shell almacenados.');
        await self.skipWaiting();
    })().catch(err => {
        console.error('SW: Falló el almacenamiento en caché del App Shell:', err);
        throw err;
    }));
});

// FASE DE ACTIVACIÓN
self.addEventListener('activate', event => {
    console.log('SW: Activado y listo.');
    event.waitUntil(
        caches.keys()
            .then(cacheNames => Promise.all(
                cacheNames
                    .filter(name => name.startsWith('devconnect-shell-') && name !== CACHE_NAME)
                    .map(name => caches.delete(name))
            ))
            .then(() => self.clients.claim())
    );
});

// FASE FETCH (Escuchando peticiones)
self.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') {
        return;
    }

    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const cachedResponse = await cache.match(event.request);

        if (cachedResponse) {
            console.log('SW: Sirviendo desde Caché', event.request.url);
            return cachedResponse;
        }

        const networkResponse = await fetch(event.request);
        if (networkResponse.ok || networkResponse.type === 'opaque') {
            try {
                await cache.put(event.request, networkResponse.clone());
            } catch (err) {
                console.warn('SW: No se pudo guardar el recurso en caché:', event.request.url, err);
            }
        }
        return networkResponse;
    })());
});
// sw.js - Listener del evento sync

// Importamos la librería idb dentro del Service Worker usando importScripts
importScripts('https://cdn.jsdelivr.net/npm/idb@7/build/umd.js');

self.addEventListener('sync', event => {
    console.log('[SW] Evento Sync disparado:', event.tag);

    if (event.tag === 'sync-nuevos-posts') {
        // event.waitUntil asegura que el SW no se duerma hasta procesar la cola
        event.waitUntil(enviarPostsEncolados());
    }
});

async function enviarPostsEncolados() {
    try {
        // Abrimos la base de datos desde el Service Worker
        const db = await idb.openDB('devconnect-db', 2);
        const postsPendientes = await db.getAll('sync-posts');

        console.log(`[SW] Procesando ${postsPendientes.length} publicaciones pendientes...`);

        for (const post of postsPendientes) {
            try {
                // Simulamos la llamada HTTP hacia el servidor (ej. mockapi, firebase o backend propio)
                console.log('[SW] Sincronizando con el servidor ->', post.contenido);
                
                // En un entorno real se haría:
                // await fetch('[suspicious link removed]', {
                //     method: 'POST',
                //     body: JSON.stringify(post),
                //     headers: { 'Content-Type': 'application/json' }
                // });

                // Una vez confirmado el envío al servidor, lo eliminamos de la cola
                const tx = db.transaction('sync-posts', 'readwrite');
                await tx.objectStore('sync-posts').delete(post.id);
                await tx.done;
                console.log(`[SW] Post ${post.id} sincronizado y eliminado de la cola.`);
            } catch (errorEnvio) {
                console.error('[SW] Error al enviar post individual:', errorEnvio);
                // Si el servidor falla, lanzamos el error para que el navegador vuelva a reintentar el sync más tarde
                throw errorEnvio;
            }
        }
    } catch (error) {
        console.error('[SW] Error general en el proceso de Background Sync:', error);
        throw error;
    }
}