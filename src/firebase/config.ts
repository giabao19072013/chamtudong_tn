import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
// CRITICAL: Always pass the provisioned firestoreDatabaseId explicitly
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const firebaseProjectId = firebaseConfig.projectId;
export const firestoreDatabaseId = firebaseConfig.firestoreDatabaseId;

export type ConnectionStatus = 'checking' | 'connected' | 'offline' | 'error';

export interface ConnectionCheckResult {
  status: ConnectionStatus;
  latencyMs: number;
  message?: string;
}

/**
 * Verifies live Firestore reachability on startup per the Firebase-First rule.
 * A document miss (exists() === false) still confirms the server responded cleanly.
 */
export async function testConnection(): Promise<ConnectionCheckResult> {
  const start = Date.now();
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { status: 'connected', latencyMs: Date.now() - start };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isOffline =
      message.toLowerCase().includes('offline') ||
      message.toLowerCase().includes('unavailable') ||
      message.toLowerCase().includes('network');
    return {
      status: isOffline ? 'offline' : 'error',
      latencyMs: Date.now() - start,
      message,
    };
  }
}
