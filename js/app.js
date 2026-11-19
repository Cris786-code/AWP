document.addEventListener('DOMContentLoaded', () => {
    const feed = document.getElementById('feed');

    cargarYRenderizarPosts();

    // Indicador visual de conexión (En línea / Sin conexión)
    actualizarEstadoConexion();
    window.addEventListener('online', actualizarEstadoConexion);
    window.addEventListener('offline', actualizarEstadoConexion);

    feed?.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const button = event.target.closest('[data-delete-post]');
        if (button) borrarPostHandler(JSON.parse(button.dataset.deletePost));
    });

    document.getElementById('btn-sync')?.addEventListener('click', () => {
        alert('Pronto aquí implementaremos la sincronización con Background Sync.');
    });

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

async function cargarYRenderizarPosts() {
    const feed = document.getElementById('feed');
    if (!feed) return;

    try {
        const postsGuardados = await obtenerPosts();
        feed.replaceChildren();

        if (postsGuardados.length === 0) {
            const vacio = document.createElement('p');
            vacio.className = 'text-center text-gray-500 py-4';
            vacio.textContent = 'No hay publicaciones locales.';
            feed.append(vacio);
            return;
        }

        postsGuardados
            .sort((a, b) => Number(b.id) - Number(a.id)) // más recientes primero
            .forEach(post => {
                const tarjeta = document.createElement('article');
                tarjeta.className = 'bg-white p-4 rounded-lg shadow mb-4 flex justify-between items-start';

                const contenidoPost = document.createElement('div');
                const encabezado = document.createElement('div');
                encabezado.className = 'flex items-center mb-1';

                const autor = document.createElement('span');
                autor.className = 'font-bold text-gray-800 text-sm mr-2';
                autor.textContent = post.autor || 'Desarrollador Local';

                const fecha = document.createElement('span');
                fecha.className = 'text-xs text-gray-400';
                fecha.textContent = post.tiempo || post.fecha || '';

                const texto = document.createElement('p');
                texto.className = 'text-gray-700 break-words';
                texto.textContent = post.contenido || post.titulo || '';

                encabezado.append(autor, fecha);
                contenidoPost.append(encabezado, texto);

                const eliminar = document.createElement('button');
                eliminar.type = 'button';
                eliminar.className = 'text-red-500 hover:text-red-700 text-xs p-1 ml-3';
                eliminar.dataset.deletePost = JSON.stringify(post.id);
                eliminar.setAttribute('aria-label', `Eliminar publicación de ${autor.textContent}`);

                const iconoEliminar = document.createElement('i');
                iconoEliminar.className = 'fa-solid fa-trash';
                iconoEliminar.setAttribute('aria-hidden', 'true');
                eliminar.append(iconoEliminar);

                tarjeta.append(contenidoPost, eliminar);
                feed.append(tarjeta);
            });
    } catch (error) {
        console.error('No se pudieron cargar las publicaciones:', error);
    }
}

function actualizarEstadoConexion() {
    const estado = document.getElementById('estado-conexion');
    if (!estado) return;
    if (navigator.onLine) {
        estado.className = 'text-xs font-semibold text-green-600';
        estado.innerHTML = '<i class="fa-solid fa-wifi"></i> En línea';
    } else {
        estado.className = 'text-xs font-semibold text-red-600';
        estado.innerHTML = '<i class="fa-solid fa-plane"></i> Sin conexión (guardando en IndexedDB)';
    }
}

async function borrarPostHandler(id) {
    try {
        await eliminarPost(id);
        await cargarYRenderizarPosts();
    } catch (error) {
        console.error('No se pudo eliminar la publicación:', error);
    }
}

// js/app.js - Registro de la tarea de sincronización
document.getElementById('form-post')?.addEventListener('submit', async (e) => {
    e.preventDefault();

    const contenido = document.getElementById('input-contenido').value;
    if (!contenido.trim()) return;

    const nuevoPost = {
        id: Date.now().toString(),
        autor: 'Carlos Sosa',
        contenido: contenido,
        fecha: new Date().toLocaleTimeString()
    };

    // 1. Guardamos localmente en el feed para actualización visual inmediata
    await guardarPost(nuevoPost);
    await cargarYRenderizarPosts();
    document.getElementById('form-post').reset();

    // 2. Verificamos soporte de Background Sync y Service Worker
    if ('serviceWorker' in navigator && 'SyncManager' in window) {
        try {
            const registration = await navigator.serviceWorker.ready;
            // Guardamos en la cola temporal de IndexedDB
            await guardarPostSincronizacion(nuevoPost);
            // Registramos la etiqueta de sincronización
            await registration.sync.register('sync-nuevos-posts');
            console.log('[App] Tarea de Background Sync registrada con éxito.');
        } catch (error) {
            console.warn('[App] Error al registrar Sync, intentando envío normal:', error);
            enviarAlServidor(nuevoPost);
        }
    } else {
        // Fallback para navegadores que no soportan SyncManager
        enviarAlServidor(nuevoPost);
    }
});

async function enviarAlServidor(post) {
    // Simulación de envío a un endpoint backend o API REST externa
    console.log('[API] Enviando post al servidor en tiempo real:', post);
}
