import { saveOfflineIntent } from './persistence';

const DB_NAME = 'sautipay-offline';
const STORE = 'intents';
const memory = new Map();
function openDb() {
  if (!('indexedDB' in window)) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function run(mode, operation) {
  const db = await openDb();
  if (!db) return operation(null);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    try { result = operation(store); } catch (e) { reject(e); }
    tx.oncomplete = () => resolve(result?.result);
    tx.onerror = () => reject(tx.error);
  });
}
export async function enqueueIntent(intent) {
  const record = { ...intent, status: 'queued', attempts: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const db = await openDb();
  if (!db) { memory.set(record.id, record); await saveOfflineIntent(record); return record; }
  await new Promise((resolve, reject) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(record); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  await saveOfflineIntent(record);
  return record;
}
export async function listIntents() {
  const db = await openDb();
  if (!db) return [...memory.values()].sort((a,b) => a.createdAt.localeCompare(b.createdAt));
  return new Promise((resolve, reject) => { const req = db.transaction(STORE).objectStore(STORE).getAll(); req.onsuccess = () => resolve(req.result.sort((a,b) => a.createdAt.localeCompare(b.createdAt))); req.onerror = () => reject(req.error); });
}
export async function updateIntent(id, patch) {
  const items = await listIntents(); const old = items.find(x => x.id === id); if (!old) return null;
  const next = { ...old, ...patch, updatedAt: new Date().toISOString() };
  const db = await openDb();
  if (!db) { memory.set(id, next); await saveOfflineIntent(next); return next; }
  await new Promise((resolve, reject) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(next); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  await saveOfflineIntent(next);
  return next;
}
export async function removeIntent(id) {
  const db = await openDb(); if (!db) return memory.delete(id);
  await new Promise((resolve, reject) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete(id); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}
