const DB_NAME = 'devconnect-db';
const DB_VERSION = 3; // Versión 3: almacén 'perfil'
const STORE_NAME = 'posts';
const SYNC_STORE_NAME = 'sync-posts'; 
const PROFILE_STORE = 'perfil';

const dbPromise = idb.openDB(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
        // Versión 1: Almacén principal
        if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
        // Versión 2: Almacén de cola para sincronización en segundo plano
        if (!db.objectStoreNames.contains(SYNC_STORE_NAME)) {
            db.createObjectStore(SYNC_STORE_NAME, { keyPath: 'id' });
            console.log('[IndexedDB] Almacén de sincronización "sync-posts" creado.');
        }
        // Versión 3: Almacén para el perfil del usuario local
        if (!db.objectStoreNames.contains(PROFILE_STORE)) {
            db.createObjectStore(PROFILE_STORE, { keyPath: 'id' });
            console.log('[IndexedDB] Almacén "perfil" creado.');
        }
    }
});

// Insertar o Actualizar un registro
async function guardarEnIndexedDB(tabla, objeto) {
    const db = await dbPromise;
    const tx = db.transaction(tabla, 'readwrite');
    const store = tx.objectStore(tabla);
    await store.put(objeto);
    await tx.done;
    return objeto;
}

// Obtener todos los registros de una tabla
async function obtenerDeIndexedDB(tabla) {
    const db = await dbPromise;
    return await db.getAll(tabla);
}

// Borrar un registro por su ID
async function borrarDeIndexedDB(tabla, id) {
    const db = await dbPromise;
    const tx = db.transaction(tabla, 'readwrite');
    const store = tx.objectStore(tabla);
    await store.delete(id);
    await tx.done;
}


// C - CREATE / UPDATE: Guardar un post en IndexedDB 
async function guardarPost(post) { 
    const db = await dbPromise; 
    const tx = db.transaction(STORE_NAME, 'readwrite'); 
    await tx.objectStore(STORE_NAME).put(post); 
    await tx.done;
    console.log('[DB] Post guardado en IndexedDB:', post.id); 
}

// R - READ: Obtener todos los posts guardados 
async function obtenerPosts() { 
    const db = await dbPromise; 
    return await db.getAll(STORE_NAME); 
}

// D - DELETE: Eliminar un post por su ID 
async function eliminarPost(id) { 
    const db = await dbPromise; 
    const tx = db.transaction(STORE_NAME, 'readwrite'); 
    await tx.objectStore(STORE_NAME).delete(id); 
    await tx.done; console.log('[DB] Post eliminado de IndexedDB:', id); 
}

// Funciones auxiliares para la cola de sincronización
async function guardarPostSincronizacion(post) {
    const db = await dbPromise;
    const tx = db.transaction(SYNC_STORE_NAME, 'readwrite');
    await tx.objectStore(SYNC_STORE_NAME).put(post);
    await tx.done;
}

async function obtenerPostsSincronizacion() {
    const db = await dbPromise;
    return await db.getAll(SYNC_STORE_NAME);
}

async function borrarPostSincronizacion(id) {
    const db = await dbPromise;
    const tx = db.transaction(SYNC_STORE_NAME, 'readwrite');
    await tx.objectStore(SYNC_STORE_NAME).delete(id);
    await tx.done;
}

// Vacía el feed local para reemplazarlo con los datos frescos de Firestore
async function limpiarPostsLocales() {
    const db = await dbPromise;
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await tx.objectStore(STORE_NAME).clear();
    await tx.done;
}

// ─── PERFIL DEL USUARIO ('perfil') ───
async function guardarPerfilLocal(datosPerfil) {
    const db = await dbPromise;
    const tx = db.transaction(PROFILE_STORE, 'readwrite');
    await tx.objectStore(PROFILE_STORE).put(datosPerfil);
    await tx.done;
    console.log('[DB] Perfil guardado localmente en IndexedDB.');
}

async function obtenerPerfilLocal() {
    const db = await dbPromise;
    return await db.get(PROFILE_STORE, 'usuario_activo');
}
