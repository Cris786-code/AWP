// js/app.js - Lógica principal de DevConnect
// Arquitectura híbrida: App Shell + IndexedDB (local) + Cloud Firestore (nube)

document.addEventListener('DOMContentLoaded', () => {
    const feed = document.getElementById('feed');

    // 1. Arranque instantáneo: primero pintamos lo que hay en IndexedDB
    cargarDesdeIndexedDB();

    // 2. En segundo plano nos suscribimos a Firestore (tiempo real)
    activarEscuchaEnTiempoReal();

    // Indicador visual de conexión (En línea / Sin conexión)
    actualizarEstadoConexion();
    window.addEventListener('online', () => {
        actualizarEstadoConexion();
        // Si hay Background Sync, la cola la vacía el Service Worker (evento sync)
        if (!tieneBackgroundSync()) sincronizarPostsPendientes();
    });
    window.addEventListener('offline', actualizarEstadoConexion);
    if (navigator.onLine && !tieneBackgroundSync()) sincronizarPostsPendientes();

    // Eliminar publicaciones locales (pendientes de sincronizar)
    feed?.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const button = event.target.closest('[data-delete-post]');
        if (button) borrarPostHandler(JSON.parse(button.dataset.deletePost));
    });

    // Botón de sincronización manual del header
    document.getElementById('btn-sync')?.addEventListener('click', sincronizarAhora);

    // Modal de nueva publicación
    inicializarModal();

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js')
            .then(registro => {
                console.log('¡Éxito! Service Worker registrado correctamente.', registro);
            })
            .catch(error => {
                console.warn('Error al registrar el Service Worker:', error);
            });
    } else {
        console.error('Este navegador no soporta Service Workers.');
    }
});

// ─────────────────────────────────────────────
// MODAL FLOTANTE (FAB + formulario)
// ─────────────────────────────────────────────
function inicializarModal() {
    const modal = document.getElementById('modal-post');
    const btnAbrir = document.getElementById('btn-nuevo-post');
    const btnCerrar = document.getElementById('btn-cerrar-modal');
    const form = document.getElementById('form-firestore-test');
    if (!modal || !form) return;

    // Recordamos el último autor usado para no escribirlo cada vez
    const inputAutor = document.getElementById('input-autor');
    try {
        const autorGuardado = localStorage.getItem('devconnect-autor');
        if (autorGuardado && inputAutor) inputAutor.value = autorGuardado;
    } catch (_) { /* localStorage no disponible */ }

    btnAbrir?.addEventListener('click', abrirModal);
    btnCerrar?.addEventListener('click', cerrarModal);

    // Cerrar al hacer clic fuera de la tarjeta o con la tecla Escape
    modal.addEventListener('click', event => {
        if (event.target === modal) cerrarModal();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !modal.classList.contains('hidden')) cerrarModal();
    });

    form.addEventListener('submit', publicarMensaje);
}

function abrirModal() {
    const modal = document.getElementById('modal-post');
    modal.classList.remove('hidden');
    const inputAutor = document.getElementById('input-autor');
    const inputMensaje = document.getElementById('input-mensaje');
    (inputAutor && !inputAutor.value ? inputAutor : inputMensaje)?.focus();
}

function cerrarModal() {
    document.getElementById('modal-post')?.classList.add('hidden');
    document.getElementById('btn-nuevo-post')?.focus();
}

// ─────────────────────────────────────────────
// PUBLICAR: Firestore si hay red, cola + Background Sync si no
// ─────────────────────────────────────────────
async function publicarMensaje(e) {
    e.preventDefault();

    const autor = document.getElementById('input-autor').value.trim();
    const contenido = document.getElementById('input-mensaje').value.trim();
    if (!autor || !contenido) return;

    try { localStorage.setItem('devconnect-autor', autor); } catch (_) { /* sin localStorage */ }

    const ahora = new Date();
    const nuevoPost = {
        id: ahora.getTime().toString(),
        autor: autor,
        contenido: contenido,
        fecha: ahora.toLocaleString(),
        orden: ahora.getTime()
    };

    // Limpiamos el mensaje (el autor se conserva) y cerramos el modal
    document.getElementById('input-mensaje').value = '';
    cerrarModal();

    // 1. Con conexión: publicación directa hacia Firestore.
    //    El listener onSnapshot pintará la tarjeta automáticamente.
    if (navigator.onLine && firestoreDisponible()) {
        try {
            await guardarPostEnFirebase(nuevoPost);
            return;
        } catch (error) {
            console.error('[Firestore] No se pudo guardar el post en la nube:', error);
        }
    }

    // 2. Sin conexión (o si falló el envío): guardamos local + cola de sincronización
    await guardarPost(nuevoPost);
    await cargarDesdeIndexedDB();
    await encolarParaSincronizar(nuevoPost);
}

async function guardarPostEnFirebase(post) {
    const docRef = await dbFirestore.collection('posts').add({
        autor: post.autor,
        contenido: post.contenido,
        fecha: firebase.firestore.FieldValue.serverTimestamp()
    });
    console.log('[Firestore] Documento guardado con ID:', docRef.id);
    return docRef.id;
}

async function encolarParaSincronizar(post) {
    // Guardamos en la cola temporal de IndexedDB (sync-posts)
    await guardarPostSincronizacion(post);
    console.log('[App] Post guardado en la cola sync-posts:', post.id);

    // Verificamos soporte de Background Sync y Service Worker
    if (tieneBackgroundSync()) {
        try {
            const registration = await navigator.serviceWorker.ready;
            // Registramos la etiqueta de sincronización
            await registration.sync.register('sync-nuevos-posts');
            console.log('[App] Tarea de Background Sync registrada con éxito.');
        } catch (error) {
            console.warn('[App] Error al registrar Sync, se sincronizará al volver la red:', error);
        }
    } else {
        // Fallback para navegadores sin SyncManager: se envía en el evento 'online'
        console.log('[App] SyncManager no disponible; se usará el evento online.');
    }
}

// ─────────────────────────────────────────────
// LECTURA: IndexedDB (instantáneo) + Firestore (tiempo real)
// ─────────────────────────────────────────────
async function cargarDesdeIndexedDB() {
    try {
        const postsLocales = await obtenerPosts();
        renderizarFeed(ordenarPosts(postsLocales));
    } catch (error) {
        console.error('No se pudieron cargar las publicaciones locales:', error);
    }
}

function activarEscuchaEnTiempoReal() {
    if (!firestoreDisponible()) return;

    dbFirestore.collection('posts')
        .orderBy('fecha', 'desc')
        .onSnapshot(async snapshot => {
            console.log('[Firestore] Cambio detectado en la nube. Actualizando feed...');

            const postsRemotos = snapshot.docs.map(doc => {
                // 'estimate' evita fechas nulas mientras el servidor confirma el timestamp
                const datos = doc.data({ serverTimestamps: 'estimate' });
                const fecha = datos.fecha && typeof datos.fecha.toDate === 'function'
                    ? datos.fecha.toDate()
                    : new Date();
                return {
                    id: doc.id,
                    autor: datos.autor,
                    contenido: datos.contenido,
                    fecha: fecha.toLocaleString(),
                    orden: fecha.getTime(),
                    remoto: true
                };
            });

            // Los posts que siguen en la cola offline aún no están en la nube: los conservamos
            const pendientes = await obtenerPostsSincronizacion();
            const idsRemotos = new Set(postsRemotos.map(p => String(p.id)));
            const pendientesSinSubir = pendientes.filter(p => !idsRemotos.has(String(p.id)));

            // Actualizamos el almacenamiento local con los datos frescos de la nube
            await reemplazarPostsLocales([...postsRemotos, ...pendientesSinSubir]);

            renderizarFeed(ordenarPosts([...postsRemotos, ...pendientesSinSubir]));
        }, error => {
            console.warn('[Firestore] Error en snapshot listener:', error);
        });
}

async function reemplazarPostsLocales(posts) {
    try {
        await limpiarPostsLocales();
        for (const post of posts) {
            await guardarPost(post);
        }
    } catch (error) {
        console.error('[DB] No se pudo actualizar el respaldo local:', error);
    }
}

function ordenarPosts(posts) {
    const ordenDe = p => p.orden || Number(p.id) || 0;
    return [...posts].sort((a, b) => ordenDe(b) - ordenDe(a)); // más recientes primero
}

function renderizarFeed(posts) {
    const feed = document.getElementById('feed');
    if (!feed) return;

    feed.replaceChildren();
    if (posts.length === 0) {
        const vacio = document.createElement('p');
        vacio.className = 'text-center text-gray-500 py-8';
        vacio.textContent = 'Aún no hay publicaciones. ¡Toca el lápiz para escribir la primera!';
        feed.append(vacio);
        return;
    }

    posts.forEach(post => {
        const tarjeta = document.createElement('article');
        tarjeta.className = 'bg-white p-4 rounded-lg shadow mb-4 flex justify-between items-start';

        const contenidoPost = document.createElement('div');
        contenidoPost.className = 'min-w-0';
        const encabezado = document.createElement('div');
        encabezado.className = 'flex flex-wrap items-center gap-x-2 mb-1';

        const autor = document.createElement('span');
        autor.className = 'font-bold text-gray-800 text-sm';
        autor.textContent = post.autor || 'Desarrollador Local';

        const fecha = document.createElement('span');
        fecha.className = 'text-xs text-gray-400';
        fecha.textContent = typeof post.fecha === 'string' ? post.fecha : '';

        encabezado.append(autor, fecha);

        // Etiqueta para los posts que esperan sincronizarse
        if (!post.remoto) {
            const pendiente = document.createElement('span');
            pendiente.className = 'text-[10px] font-semibold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full';
            pendiente.innerHTML = '<i class="fa-solid fa-clock" aria-hidden="true"></i> Pendiente de sincronizar';
            encabezado.append(pendiente);
        }

        const texto = document.createElement('p');
        texto.className = 'text-gray-700 break-words';
        texto.textContent = post.contenido || post.titulo || '';

        contenidoPost.append(encabezado, texto);
        tarjeta.append(contenidoPost);

        if (!post.remoto) {
            const eliminar = document.createElement('button');
            eliminar.type = 'button';
            eliminar.className = 'text-red-500 hover:text-red-700 text-xs p-1 ml-3';
            eliminar.dataset.deletePost = JSON.stringify(post.id);
            eliminar.setAttribute('aria-label', `Eliminar publicación de ${autor.textContent}`);

            const iconoEliminar = document.createElement('i');
            iconoEliminar.className = 'fa-solid fa-trash';
            iconoEliminar.setAttribute('aria-hidden', 'true');
            eliminar.append(iconoEliminar);
            tarjeta.append(eliminar);
        }

        feed.append(tarjeta);
    });
}

// ─────────────────────────────────────────────
// SINCRONIZACIÓN
// ─────────────────────────────────────────────
function firestoreDisponible() {
    return typeof dbFirestore !== 'undefined' && dbFirestore !== null;
}

function tieneBackgroundSync() {
    return 'serviceWorker' in navigator && 'SyncManager' in window;
}

// Fallback cuando el navegador no soporta Background Sync
async function sincronizarPostsPendientes() {
    if (!firestoreDisponible() || !navigator.onLine) return;

    try {
        const pendientes = await obtenerPostsSincronizacion();
        for (const post of pendientes) {
            try {
                await dbFirestore.collection('posts').doc(String(post.id)).set({
                    autor: post.autor,
                    contenido: post.contenido,
                    fecha: firebase.firestore.FieldValue.serverTimestamp()
                });
                await borrarPostSincronizacion(post.id);
            } catch (error) {
                console.warn('[Firestore] No se pudo sincronizar el post pendiente:', error);
                break;
            }
        }
    } catch (error) {
        console.error('[Firestore] No se pudieron obtener los posts pendientes:', error);
    }
}

// Botón 🔄 del header: fuerza la sincronización de la cola
async function sincronizarAhora() {
    if (!navigator.onLine) {
        console.log('[App] Sin conexión: los posts se enviarán al volver la red.');
        return;
    }
    if (tieneBackgroundSync()) {
        try {
            const registration = await navigator.serviceWorker.ready;
            await registration.sync.register('sync-nuevos-posts');
            console.log('[App] Sincronización manual solicitada.');
            return;
        } catch (error) {
            console.warn('[App] No se pudo registrar el sync manual:', error);
        }
    }
    await sincronizarPostsPendientes();
}

function actualizarEstadoConexion() {
    const estado = document.getElementById('estado-conexion');
    if (!estado) return;
    if (navigator.onLine) {
        estado.className = 'text-xs font-semibold text-green-200';
        estado.innerHTML = '<i class="fa-solid fa-wifi"></i> En línea';
    } else {
        estado.className = 'text-xs font-semibold text-red-200';
        estado.innerHTML = '<i class="fa-solid fa-plane"></i> Sin conexión';
    }
}

async function borrarPostHandler(id) {
    try {
        await eliminarPost(id);
        await borrarPostSincronizacion(id); // también se retira de la cola
        await cargarDesdeIndexedDB();
    } catch (error) {
        console.error('No se pudo eliminar la publicación:', error);
    }
}
