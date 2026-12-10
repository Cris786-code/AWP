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

    // Modal de nueva publicación
    inicializarModal();

    // Módulos de interacción
    inicializarBotonRecargar();   // Módulo 1: Recargar / Sincronizar
    inicializarBuscador();        // Módulo 2: Búsqueda reactiva
    inicializarPerfil();          // Módulo 3: Perfil (IndexedDB + Firestore)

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
// PUBLICAR: estrategia Offline-First con carrera de promesas (Promise.race)
// ─────────────────────────────────────────────
const TAG_SYNC = 'sync-firebase-posts';
const TIMEOUT_RED_MS = 3000;

async function publicarMensaje(e) {
    e.preventDefault();

    const autor = document.getElementById('input-autor').value.trim();
    const contenido = document.getElementById('input-mensaje').value.trim();
    if (!autor || !contenido) return;

    try { localStorage.setItem('devconnect-autor', autor); } catch (_) { /* sin localStorage */ }

    const btnGuardar = document.getElementById('btn-guardar-firestore');
    btnGuardar.disabled = true;
    btnGuardar.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i> Publicando...';

    const ahora = new Date();
    const nuevoPost = {
        id: ahora.getTime().toString(),
        autor: autor,
        contenido: contenido,
        fecha: ahora.toLocaleString(),
        fechaISO: ahora.toISOString(),
        orden: ahora.getTime()
    };

    try {
        // 1. Guardamos SIEMPRE primero en IndexedDB ('posts' y 'sync-posts')
        await guardarPost(nuevoPost);
        await guardarPostSincronizacion(nuevoPost);
        console.log('[App] Post guardado en IndexedDB y en la cola sync-posts:', nuevoPost.id);
        await cargarDesdeIndexedDB();

        // Limpiamos el mensaje (el autor se conserva) y cerramos el modal
        document.getElementById('input-mensaje').value = '';
        cerrarModal();

        // 2. Intentamos subir a Firestore con un límite de 3 segundos
        if (!navigator.onLine || !firestoreDisponible()) {
            throw new Error('Navegador en modo offline');
        }

        const envioFirestore = guardarPostEnFirebase(nuevoPost);
        const timeoutRed = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Timeout de red: sin acceso real a internet')), TIMEOUT_RED_MS)
        );
        await Promise.race([envioFirestore, timeoutRed]);

        // Si se completó dentro de los 3 s, ya está en la nube: lo quitamos de la cola
        await borrarPostSincronizacion(nuevoPost.id);
        console.log('[App] Publicado online con éxito.');
    } catch (error) {
        // 3. Sin conexión real: el post se queda en la cola y lo enviará el Service Worker
        console.warn('[App] Sin conexión real. Dejando en cola sync-posts:', error.message);
        await registrarBackgroundSync();
    } finally {
        btnGuardar.disabled = false;
        btnGuardar.innerHTML = '<i class="fa-solid fa-paper-plane mr-2"></i> Publicar Mensaje';
    }
}

// Usamos el id local como id del documento: si el Service Worker también
// lo envía, Firestore no lo duplica.
async function guardarPostEnFirebase(post) {
    await dbFirestore.collection('posts').doc(String(post.id)).set({
        autor: post.autor,
        contenido: post.contenido,
        fecha: firebase.firestore.FieldValue.serverTimestamp()
    });
    console.log('[Firestore] Documento guardado con ID:', post.id);
    return post.id;
}

async function registrarBackgroundSync() {
    if (tieneBackgroundSync()) {
        try {
            const registration = await serviceWorkerListo();
            await registration.sync.register(TAG_SYNC);
            console.log('[App] Background Sync registrado:', TAG_SYNC);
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
        mostrarPosts(ordenarPosts(postsLocales));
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

            mostrarPosts(ordenarPosts([...postsRemotos, ...pendientesSinSubir]));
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

function renderizarFeed(posts, mensajeVacio) {
    const feed = document.getElementById('feed');
    if (!feed) return;

    feed.replaceChildren();
    if (posts.length === 0) {
        const vacio = document.createElement('p');
        vacio.className = 'text-center text-gray-500 py-8';
        vacio.textContent = mensajeVacio || 'Aún no hay publicaciones. ¡Toca el botón + para escribir la primera!';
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
            pendiente.innerHTML = '<i class="fa-solid fa-clock" aria-hidden="true"></i> Pendiente de red';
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

// navigator.serviceWorker.ready nunca se resuelve si el SW aún no está activo:
// le ponemos un límite para que la interfaz no se quede esperando
function serviceWorkerListo(ms = 3000) {
    return Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, reject) =>
            setTimeout(() => reject(new Error('El Service Worker aún no está activo')), ms))
    ]);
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

// =========================================================================
// MÓDULO 1: LÓGICA DEL BOTÓN RECARGAR / SINCRONIZAR
// =========================================================================
function inicializarBotonRecargar() {
    const btnRecargar = document.getElementById('btn-recargar');
    const iconoRecargar = document.getElementById('icono-recargar');

    if (!btnRecargar) return;

    btnRecargar.addEventListener('click', async () => {
        console.log('[UI] Botón Recargar presionado.');

        // 1. Efecto visual: la clase fa-spin de FontAwesome hace girar el ícono
        iconoRecargar?.classList.add('fa-spin');
        btnRecargar.disabled = true;

        try {
            // 2. Si hay red, pedimos al Service Worker que vacíe la cola sync-posts
            if (navigator.onLine) {
                if (tieneBackgroundSync()) {
                    const swReg = await serviceWorkerListo();
                    await swReg.sync.register(TAG_SYNC);
                    console.log('[UI] Sincronización en segundo plano solicitada.');
                } else {
                    await sincronizarPostsPendientes();
                }
            } else {
                console.log('[UI] Sin conexión: los posts pendientes se enviarán al volver la red.');
            }

            // 3. Volvemos a leer desde IndexedDB para refrescar la vista local
            await cargarDesdeIndexedDB();
            console.log('[UI] Feed recargado con éxito.');
        } catch (error) {
            console.warn('[UI] Error durante la recarga/sincronización:', error);
        } finally {
            // 4. Detenemos la animación tras 800 ms para que se alcance a percibir
            setTimeout(() => {
                iconoRecargar?.classList.remove('fa-spin');
                btnRecargar.disabled = false;
            }, 800);
        }
    });
}

// =========================================================================
// MÓDULO 2: LÓGICA DE BÚSQUEDA Y FILTRADO EN EL CLIENTE
// =========================================================================

// Variable en memoria que almacena la lista completa actual de posts
let postsCache = [];

// Guarda la lista completa en memoria y la pinta respetando la búsqueda activa
function mostrarPosts(posts) {
    postsCache = posts;
    aplicarFiltroBusqueda();
}

function aplicarFiltroBusqueda() {
    const inputBusqueda = document.getElementById('input-busqueda');
    const termino = (inputBusqueda?.value || '').toLowerCase().trim();

    // Si el término está vacío, pintamos todo
    if (!termino) {
        renderizarFeed(postsCache);
        return;
    }

    // Filtramos sobre el arreglo en memoria (sin tocar la red)
    const filtrados = postsCache.filter(post => {
        const autor = (post.autor || '').toLowerCase();
        const contenido = (post.contenido || '').toLowerCase();
        return autor.includes(termino) || contenido.includes(termino);
    });

    // Renderizamos únicamente las coincidencias
    renderizarFeed(filtrados, `No hay publicaciones que coincidan con "${inputBusqueda.value.trim()}".`);
}

function inicializarBuscador() {
    const navBuscar = document.getElementById('nav-buscar');
    const barraBusqueda = document.getElementById('barra-busqueda');
    const inputBusqueda = document.getElementById('input-busqueda');
    const btnLimpiar = document.getElementById('btn-limpiar-busqueda');

    if (!navBuscar || !barraBusqueda || !inputBusqueda) return;

    // 1. Mostrar/Ocultar la barra de búsqueda al tocar la lupa
    navBuscar.addEventListener('click', () => {
        barraBusqueda.classList.toggle('hidden');
        navBuscar.classList.toggle('text-blue-600', !barraBusqueda.classList.contains('hidden'));

        if (!barraBusqueda.classList.contains('hidden')) {
            inputBusqueda.focus();
        } else {
            // Si la ocultamos, restauramos el feed completo
            inputBusqueda.value = '';
            btnLimpiar?.classList.add('hidden');
            renderizarFeed(postsCache);
        }
    });

    // 2. Filtrado reactivo mientras el usuario escribe (evento input)
    inputBusqueda.addEventListener('input', () => {
        // Control del botón 'X' para limpiar
        btnLimpiar?.classList.toggle('hidden', inputBusqueda.value.trim().length === 0);
        aplicarFiltroBusqueda();
    });

    // 3. Limpiar campo con el botón 'X'
    btnLimpiar?.addEventListener('click', () => {
        inputBusqueda.value = '';
        btnLimpiar.classList.add('hidden');
        inputBusqueda.focus();
        renderizarFeed(postsCache);
    });
}

// =========================================================================
// MÓDULO 3: LÓGICA DEL PERFIL CON PERSISTENCIA DUAL (LOCAL + FIRESTORE)
// =========================================================================
function inicializarPerfil() {
    const navPerfil = document.getElementById('nav-perfil');
    const modalPerfil = document.getElementById('modal-perfil');
    const btnCerrarPerfil = document.getElementById('btn-cerrar-perfil');
    const formPerfil = document.getElementById('form-perfil');
    const inputNombre = document.getElementById('perfil-nombre');
    const inputRol = document.getElementById('perfil-rol');
    const inputBio = document.getElementById('perfil-bio');
    const btnGuardar = document.getElementById('btn-guardar-perfil');

    if (!navPerfil || !modalPerfil || !formPerfil) return;

    // Al arrancar: si ya hay perfil guardado, lo usamos como autor de las publicaciones
    obtenerPerfilLocal()
        .then(perfil => {
            if (perfil?.nombre) {
                actualizarAvatarVisual(perfil.nombre);
                const inputAutor = document.getElementById('input-autor');
                if (inputAutor) inputAutor.value = perfil.nombre;
            }
        })
        .catch(error => console.warn('[DB] No se pudo leer el perfil local:', error));

    // 1. Abrir Modal y cargar datos previos (Offline-First)
    navPerfil.addEventListener('click', async () => {
        modalPerfil.classList.remove('hidden');

        // Consultamos primero IndexedDB para carga inmediata
        try {
            const perfilGuardado = await obtenerPerfilLocal();
            if (perfilGuardado) {
                inputNombre.value = perfilGuardado.nombre || '';
                inputRol.value = perfilGuardado.rol || '';
                inputBio.value = perfilGuardado.bio || '';
                actualizarAvatarVisual(perfilGuardado.nombre);
            }
        } catch (error) {
            console.warn('[DB] No se pudo leer el perfil local:', error);
        }
        inputNombre.focus();
    });

    // 2. Cerrar Modal (botón X, clic fuera o tecla Escape)
    const cerrarPerfil = () => modalPerfil.classList.add('hidden');
    btnCerrarPerfil?.addEventListener('click', cerrarPerfil);
    modalPerfil.addEventListener('click', (e) => {
        if (e.target === modalPerfil) cerrarPerfil();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !modalPerfil.classList.contains('hidden')) cerrarPerfil();
    });

    // El avatar se actualiza mientras se escribe el nombre
    inputNombre.addEventListener('input', () => actualizarAvatarVisual(inputNombre.value));

    // 3. Guardar Perfil con estrategia dual
    formPerfil.addEventListener('submit', async (e) => {
        e.preventDefault();

        const nombre = inputNombre.value.trim();
        const rol = inputRol.value.trim();
        const bio = inputBio.value.trim();
        if (!nombre) return;

        btnGuardar.disabled = true;
        btnGuardar.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i> Guardando...';

        const datosPerfil = {
            id: 'usuario_activo',
            nombre: nombre,
            rol: rol,
            bio: bio,
            actualizado: new Date().toISOString()
        };

        try {
            // PASO 1: Guardamos en IndexedDB (persistencia garantizada offline)
            await guardarPerfilLocal(datosPerfil);
            actualizarAvatarVisual(nombre);

            // Actualizamos automáticamente el campo de autor en el modal de nueva publicación
            const inputAutor = document.getElementById('input-autor');
            if (inputAutor) inputAutor.value = nombre;
            try { localStorage.setItem('devconnect-autor', nombre); } catch (_) { /* sin localStorage */ }

            // PASO 2: Intentamos sincronizar en Cloud Firestore si hay conexión
            let mensaje = '¡Perfil actualizado con éxito!';
            if (navigator.onLine && firestoreDisponible()) {
                try {
                    // Colección 'perfiles' con un ID fijo por dispositivo
                    const envio = dbFirestore.collection('perfiles').doc('usuario_activo').set({
                        nombre: nombre,
                        rol: rol,
                        bio: bio,
                        fechaActualizacion: firebase.firestore.FieldValue.serverTimestamp()
                    });
                    const timeoutRed = new Promise((_, reject) =>
                        setTimeout(() => reject(new Error('Timeout de red')), TIMEOUT_RED_MS)
                    );
                    await Promise.race([envio, timeoutRed]);
                    console.log('[Firestore] Perfil sincronizado exitosamente en la nube.');
                } catch (err) {
                    console.warn('[Firestore] Error al sincronizar perfil en la nube:', err);
                    mensaje = 'Perfil guardado en este dispositivo. Se subirá a la nube cuando haya conexión.';
                }
            } else {
                console.log('[App] Perfil guardado solo en local (modo offline).');
                mensaje = 'Perfil guardado en este dispositivo (sin conexión).';
            }

            cerrarPerfil();
            alert(mensaje);
        } catch (error) {
            console.error('[App] No se pudo guardar el perfil:', error);
            alert('No se pudo guardar el perfil. Intenta de nuevo.');
        } finally {
            btnGuardar.disabled = false;
            btnGuardar.innerHTML = '<i class="fa-solid fa-floppy-disk mr-2"></i> Guardar Perfil';
        }
    });
}

// Función auxiliar para actualizar la inicial del avatar
function actualizarAvatarVisual(nombre) {
    const avatar = document.getElementById('avatar-perfil');
    const limpio = (nombre || '').trim();
    if (avatar) avatar.textContent = limpio ? limpio.charAt(0).toUpperCase() : 'U';
}
