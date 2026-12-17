import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';

export const DEFAULT_CLINIC_API_URL = 'https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev';
export const DEFAULT_FIRESTORE_DB_ID = 'ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f';
export const DEFAULT_FIREBASE_PROJECT_ID = 'gen-lang-client-0473210133';

const env = import.meta.env;

export const FIREBASE_PROJECT_ID =
  typeof env.VITE_FIREBASE_PROJECT_ID === 'string' && env.VITE_FIREBASE_PROJECT_ID.trim().length > 0
    ? env.VITE_FIREBASE_PROJECT_ID.trim()
    : DEFAULT_FIREBASE_PROJECT_ID;

export const CLINIC_API_URL =
  typeof env.VITE_CLINIC_API_URL === 'string' && env.VITE_CLINIC_API_URL.startsWith('https://')
    ? env.VITE_CLINIC_API_URL.replace(/\/+$/, '')
    : DEFAULT_CLINIC_API_URL;

export const FIRESTORE_DB_ID =
  typeof env.VITE_FIRESTORE_DATABASE_ID === 'string' && env.VITE_FIRESTORE_DATABASE_ID.trim().length > 0
    ? env.VITE_FIRESTORE_DATABASE_ID.trim()
    : DEFAULT_FIRESTORE_DB_ID;

export const FIREBASE_CONFIG = {
  apiKey: (env.VITE_FIREBASE_API_KEY as string | undefined)?.trim() || '',
  authDomain: (env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined)?.trim() || '',
  projectId: (env.VITE_FIREBASE_PROJECT_ID as string | undefined)?.trim() || '',
  appId: (env.VITE_FIREBASE_APP_ID as string | undefined)?.trim() || undefined,
  messagingSenderId: (env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined)?.trim() || '',
};

export const isFirebaseConfigured = [
  FIREBASE_CONFIG.apiKey,
  FIREBASE_CONFIG.authDomain,
  FIREBASE_CONFIG.projectId,
  FIREBASE_CONFIG.messagingSenderId,
].every((v) => typeof v === 'string' && v.length > 8);

let firebaseApp: FirebaseApp | null = null;
let firebaseAuth: Auth | null = null;
let firestoreDb: Firestore | null = null;
let googleProvider: GoogleAuthProvider | null = null;

if (isFirebaseConfigured) {
  firebaseApp = getApps().length > 0 ? getApps()[0] : initializeApp(FIREBASE_CONFIG);
  firebaseAuth = getAuth(firebaseApp);
  firestoreDb = getFirestore(firebaseApp, FIRESTORE_DB_ID);
  googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({ prompt: 'select_account' });
}

export { firebaseApp, firebaseAuth, firestoreDb, googleProvider };
