// ブラウザの中だけに試合データを保存する（IndexedDB）。サーバーには何も送らない。
// 保存するのは JSONL の1行をそのまま読んだもの（raw）。表示用の変換は読み出すたびに行うので、
// 変換の仕方を後で変えても、保存し直す必要はない。
const DB_NAME = 'uni-cr-run';
const DB_VERSION = 1;
const STORE = 'matches';

let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadAll() {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readonly');
  return request(tx.objectStore(STORE).getAll());
}

// まだ保存していない id は追加する。保存済みの id で中身が違うもの（ジョブを書き足したファイルなど）は、
// 新しい中身で置き換える。画面から直した内容（edits）と取り込んだ時刻は残す。
// 返り値は { added, updated, duplicates }。
export async function addRecords(records) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  const existing = new Map((await request(store.getAll())).map((r) => [r.id, r]));
  let added = 0;
  let updated = 0;
  for (const rec of records) {
    const old = existing.get(rec.id);
    if (!old) {
      const row = { id: rec.id, raw: rec.raw, importedAt: Date.now() };
      store.put(row);
      existing.set(rec.id, row);
      added++;
    } else if (JSON.stringify(old.raw) !== JSON.stringify(rec.raw)) {
      const row = { ...old, raw: rec.raw };
      store.put(row);
      existing.set(rec.id, row);
      updated++;
    }
  }
  await done(tx);
  return { added, updated, duplicates: records.length - added - updated };
}

// 画面から直した内容を保存する（null で元に戻す）
export async function setEdits(id, edits) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  const row = await request(store.get(id));
  if (row) {
    if (edits) row.edits = edits;
    else delete row.edits;
    store.put(row);
  }
  await done(tx);
}

export async function clearAll() {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).clear();
  await done(tx);
}
