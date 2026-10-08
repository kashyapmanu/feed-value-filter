// src/audit.js — audit store (IndexedDB). ES module, promise-wrapped,
// usable from both the MV3 service worker and extension pages.

const DB_NAME = "audit";
const DB_VERSION = 1;
const STORE = "records";

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, {
          keyPath: "id",
          autoIncrement: true,
        });
        store.createIndex("ts", "ts", { unique: false });
        store.createIndex("key", "key", { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error("audit DB open failed"));
    };
  });
  return dbPromise;
}

function reqResult(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("transaction aborted"));
  });
}

function keyOf(platform, itemId) {
  return `${platform}:${itemId}`;
}

/** Add a record; fills shown=false, shownTs=null (and the composite key). */
export async function addRecord(rec) {
  const db = await openDB();
  const record = { ...rec };
  delete record.id;
  record.key = keyOf(rec.platform, rec.itemId);
  record.shown = false;
  record.shownTs = null;
  const tx = db.transaction(STORE, "readwrite");
  const req = tx.objectStore(STORE).add(record);
  const [id] = await Promise.all([reqResult(req), txDone(tx)]);
  return id;
}

/** Mark the latest record with that platform:itemId key as shown by the user. */
export async function markShown(platform, itemId) {
  const db = await openDB();
  const key = keyOf(platform, itemId);
  const tx = db.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  const index = store.index("key");

  let latest = null;
  await new Promise((resolve, reject) => {
    // Within one key, index order breaks ties by primary key ascending,
    // so 'prev' lands on the highest id (the latest record) first.
    const req = index.openCursor(IDBKeyRange.only(key), "prev");
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      latest = cursor.value;
      resolve();
    };
    req.onerror = () => reject(req.error);
  });

  if (latest) {
    latest.shown = true;
    latest.shownTs = Date.now();
    store.put(latest);
  }
  await txDone(tx);
}

/** Newest-first list of records (optionally filtered to one platform). */
export async function listRecords({ limit = 500, platform = null } = {}) {
  const db = await openDB();
  const tx = db.transaction(STORE, "readonly");
  const index = tx.objectStore(STORE).index("ts");
  const out = [];
  return new Promise((resolve, reject) => {
    const req = index.openCursor(null, "prev");
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || out.length >= limit) return resolve(out);
      const rec = cursor.value;
      if (!platform || rec.platform === platform) out.push(rec);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/** Delete every record. */
export async function clearRecords() {
  const db = await openDB();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).clear();
  await txDone(tx);
}

/** Pretty JSON array of all records (newest first). */
export async function exportJSON() {
  const db = await openDB();
  const tx = db.transaction(STORE, "readonly");
  // Walk the "ts" index newest-first instead of getAll()+sort: avoids an
  // O(n log n) in-memory sort and one extra full copy of the store.
  const index = tx.objectStore(STORE).index("ts");
  const all = [];
  await new Promise((resolve, reject) => {
    const req = index.openCursor(null, "prev");
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      all.push(cursor.value);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  return JSON.stringify(all, null, 2);
}
