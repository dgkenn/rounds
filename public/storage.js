const memory = new Map();
// Some embedded frames throw on any touch of indexedDB; the app then keeps its workspace in memory.
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('rounds-local-v1', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('workspace');
  request.onsuccess = () => {
    // Let a reset in another tab delete this database instead of waiting on this connection forever.
    request.result.onversionchange = () => request.result.close();
    resolve(request.result);
  };
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error('Close other Rounds tabs to restore local storage.'));
}).catch(() => null);

export const hasDurableStorage = async () => Boolean(await database);

export async function read(key, fallback = null) {
  const db = await database;
  if (!db) return memory.get(key) ?? fallback;
  return new Promise((resolve, reject) => {
    const request = db.transaction('workspace').objectStore('workspace').get(key);
    request.onsuccess = () => resolve(request.result ?? fallback);
    request.onerror = () => reject(request.error);
  });
}

export async function update(key, change, { durable = false } = {}) {
  const db = await database;
  if (!db) {
    if (durable) throw new Error('Persistent browser storage is required to send this request safely.');
    const result = change(memory.get(key));
    memory.set(key, result);
    return result;
  }
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('workspace', 'readwrite', { durability: 'strict' });
    const store = transaction.objectStore('workspace');
    const request = store.get(key);
    let result;
    let failure;
    request.onsuccess = () => {
      try {
        result = change(request.result);
        store.put(result, key);
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(failure ?? transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

export const write = (key, value) => update(key, () => value);
