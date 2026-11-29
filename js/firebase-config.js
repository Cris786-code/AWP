// js/firebase-config.js - Inicialización de Firebase en la PWA
const firebaseConfig = {
    apiKey: "AIzaSyAfTIacQmQQbIAHMUzonX0QlumrDagAPSo",
    authDomain: "devconnect-pwa-9e7cc.firebaseapp.com",
    projectId: "devconnect-pwa-9e7cc",
    storageBucket: "devconnect-pwa-9e7cc.firebasestorage.app",
    messagingSenderId: "524600141930",
    appId: "1:524600141930:web:4743371524e1ff882f0213"
};

let dbFirestore = null;

if (typeof firebase !== 'undefined') {
    try {
        if (firebase.apps.length === 0) {
            firebase.initializeApp(firebaseConfig);
        }
        dbFirestore = firebase.firestore();
        console.log('[Firebase] SDK conectado e inicializado correctamente.');
    } catch (error) {
        console.error('[Firebase] No se pudo inicializar Firebase:', error);
    }
} else {
    console.error('[Firebase] No se cargó el SDK de Firebase.');
}