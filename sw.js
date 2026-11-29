// sw.js - Service Worker con Cache API

// 1. Definimos el nombre y la versión de la caché estática
const CACHE_NAME = 'devconnect-shell-v10';

// 2. Listamos todos los recursos estáticos esenciales que forman el App Shell
const LOCAL_ASSETS = [
    '/',
    '/index.html',
    '/css/style.css',
    '/js/firebase-config.js',
    '/js/db.js',
    '/js/app.js',
    '/manifest.json',
    '/images/icon-192x192.png',
    '/images/icon-512x512.png'
];

const EXTERNAL_ASSETS = [
    'https://www.gstatic.com/firebasejs/10.7.1/firebase-app-compat.js',
    'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore-compat.js',
    'https://cdn.jsdelivr.net/npm/idb@7/build/umd.js',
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

    // Las conexiones en tiempo real de Firestore no se cachean: las maneja el SDK
    const url = new URL(event.request.url);
    if (url.hostname.endsWith('googleapis.com') || url.hostname === 'www.google.com') {
        return;
    }

    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const cachedResponse = await cache.match(event.request);

        if (cachedResponse) {
            console.log('SW: Sirviendo desde Caché', event.request.url);
            return cachedResponse;
        }

        let networkResponse;
        try {
            networkResponse = await fetch(event.request);
        } catch (err) {
            // Sin conexión y sin copia en caché
            if (event.request.mode === 'navigate') {
                return (await cache.match('/index.html')) || Response.error();
            }
            return Response.error();
        }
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

// Endpoint REST de la colección "posts" en Firestore
const FIRESTORE_URL = 'https://firestore.googleapis.com/v1/projects/devconnect-pwa-9e7cc/databases/(default)/documents/posts';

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
                console.log('[SW] Sincronizando con el servidor ->', post.contenido);

                // Enviamos el post a Firestore mediante su API REST
                // (usamos el id local como id del documento para no duplicarlo)
                const respuesta = await fetch(`${FIRESTORE_URL}?documentId=${encodeURIComponent(post.id)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        fields: {
                            autor: { stringValue: post.autor },
                            contenido: { stringValue: post.contenido },
                            fecha: { timestampValue: new Date().toISOString() }
                        }
                    })
                });

                // 409 = el documento ya existía en Firestore (ya estaba sincronizado)
                if (!respuesta.ok && respuesta.status !== 409) {
                    throw new Error(`Firestore respondió ${respuesta.status}`);
                }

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