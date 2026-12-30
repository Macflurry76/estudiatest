const DB_NAME = 'estudiatest_offline_v1';
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('offline_sessions')) {
        db.createObjectStore('offline_sessions', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('sync_queue')) {
        db.createObjectStore('sync_queue', { keyPath: 'client_event_id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    try {
      result = fn(store);
    } catch (err) {
      reject(err);
      return;
    }
    tx.oncomplete = () => {
      db.close();
      resolve(result && typeof result === 'object' && 'result' in result ? result.result : result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export const offlineStore = {
  async saveSnapshot(snapshot) {
    return withStore('meta', 'readwrite', (store) => store.put({ key: 'snapshot', ...snapshot }));
  },

  async getSnapshot() {
    return withStore('meta', 'readonly', (store) => store.get('snapshot'));
  },

  async hasSnapshot() {
    const snap = await this.getSnapshot();
    return Boolean(snap && Array.isArray(snap.subjects));
  },

  async saveSession(session) {
    return withStore('offline_sessions', 'readwrite', (store) => store.put(session));
  },

  async getSession(id) {
    return withStore('offline_sessions', 'readonly', (store) => store.get(String(id)));
  },

  async getAllSessions() {
    return withStore('offline_sessions', 'readonly', (store) => store.getAll());
  },

  async deleteSession(id) {
    return withStore('offline_sessions', 'readwrite', (store) => store.delete(String(id)));
  },

  async enqueueSyncEvent(event) {
    return withStore('sync_queue', 'readwrite', (store) => store.put(event));
  },

  async getPendingSyncEvents() {
    return withStore('sync_queue', 'readonly', (store) => store.getAll());
  },

  async clearSyncEvents(eventIds) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('sync_queue', 'readwrite');
      const store = tx.objectStore('sync_queue');
      for (const id of eventIds) {
        store.delete(id);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  },

  async clearAll() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['meta', 'offline_sessions', 'sync_queue'], 'readwrite');
      tx.objectStore('meta').clear();
      tx.objectStore('offline_sessions').clear();
      tx.objectStore('sync_queue').clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  },

  async getStatusSummary() {
    const [snap, pending, sessions] = await Promise.all([
      this.getSnapshot().catch(() => null),
      this.getPendingSyncEvents().catch(() => []),
      this.getAllSessions().catch(() => []),
    ]);
    return {
      hasSnapshot: Boolean(snap && Array.isArray(snap.subjects)),
      syncedAt: snap?.synced_at || null,
      subjectsCount: snap?.subjects?.length || 0,
      questionsCount: snap?.questions?.length || 0,
      pendingCount: pending?.length || 0,
      inProgressOfflineCount: (sessions || []).filter((s) => s.status === 'in_progress').length,
    };
  },
};
