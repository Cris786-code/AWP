// sw.js - Service Worker con Cache API

// 1. Definimos el nombre y la versión de la caché estática
const CACHE_NAME = 'devconnect-shell-v12';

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
// ─────────────────────────────────────────────
// BACKGROUND SYNC: sincronización en segundo plano con Cloud Firestore (API REST)
// ─────────────────────────────────────────────

// Importamos la librería idb para acceder a IndexedDB desde el Worker
importScripts('https://cdn.jsdelivr.net/npm/idb@7/build/umd.js');

// Constantes de configuración de Cloud Firestore REST API
const FIREBASE_PROJECT_ID = 'devconnect-pwa-9e7cc';
const FIRESTORE_COLLECTION = 'posts';
const FIRESTORE_ENDPOINT = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${FIRESTORE_COLLECTION}`;

self.addEventListener('sync', event => {
    console.log('[SW-Sync] Evento de sincronización detectado:', event.tag);

    if (event.tag === 'sync-firebase-posts') {
        // event.waitUntil asegura que el SW no se duerma hasta procesar la cola
        event.waitUntil(sincronizarPostsConFirestore());
    }
});

async function sincronizarPostsConFirestore() {
    try {
        // Sin número de versión: abre la versión actual (v3) sin modificarla
        const db = await idb.openDB('devconnect-db');
        const postsPendientes = await db.getAll('sync-posts');

        if (postsPendientes.length === 0) {
            console.log('[SW-Sync] No hay publicaciones pendientes en la cola local.');
            return;
        }

        console.log(`[SW-Sync] Sincronizando ${postsPendientes.length} publicaciones pendientes...`);

        for (const post of postsPendientes) {
            // Formateamos el documento según los tipos de la API REST de Firestore
            const payloadFirestore = {
                fields: {
                    autor: { stringValue: post.autor || 'Desarrollador PWA' },
                    contenido: { stringValue: post.contenido },
                    fecha: { timestampValue: post.fechaISO || new Date().toISOString() }
                }
            };

            // Usamos el id local como id del documento (?documentId=) para no duplicarlo
            const respuesta = await fetch(`${FIRESTORE_ENDPOINT}?documentId=${encodeURIComponent(post.id)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payloadFirestore)
            });

            if (respuesta.ok || respuesta.status === 409) {
                if (respuesta.ok) {
                    const data = await respuesta.json();
                    console.log('[SW-Sync] ¡Éxito! Documento creado en Firestore:', data.name);
                } else {
                    // 409 = el documento ya existía (se subió antes desde la app)
                    console.log('[SW-Sync] El documento ya existía en Firestore:', post.id);
                }

                // Eliminamos el registro de la cola offline 'sync-posts'
                const txSync = db.transaction('sync-posts', 'readwrite');
                await txSync.objectStore('sync-posts').delete(post.id);
                await txSync.done;

                // Eliminamos también el registro temporal local de 'posts'
                // (onSnapshot pintará la versión definitiva que viene de la nube)
                const txPosts = db.transaction('posts', 'readwrite');
                await txPosts.objectStore('posts').delete(post.id);
                await txPosts.done;

                console.log(`[SW-Sync] Publicación ${post.id} retirada de la cola offline.`);
            } else {
                const errorDetalle = await respuesta.text();
                console.error('[SW-Sync] Error devuelto por Firestore REST API:', errorDetalle);
                throw new Error('Fallo al sincronizar con Firestore');
            }
        }

        console.log('[SW-Sync] Cola offline vaciada y sincronizada con éxito.');
    } catch (error) {
        console.error('[SW-Sync] Fallo en el proceso de sincronización:', error);
        throw error; // Permite al navegador reintentar el sync más tarde si la red falló
    }
}
