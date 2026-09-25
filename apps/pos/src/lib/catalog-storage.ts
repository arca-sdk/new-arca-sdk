import type { CatalogEntry } from "./catalog-index.ts";

/** A register's catalog copy as the browser keeps it between visits. */
export interface StoredCatalog {
  /** The catalog version the entries hold every change up to. */
  version: number;
  /** The counter `version` comes from (see products.catalogVersionNow). */
  counter: string | null;
  entries: CatalogEntry[];
}

/** Where one business's copy is kept between visits. */
export interface CatalogStore {
  read(): Promise<StoredCatalog | undefined>;
  write(catalog: StoredCatalog): Promise<void>;
}

const DATABASE = "pos-catalog";
const STORE = "copies";
/**
 * Bumped whenever CatalogEntry or StoredCatalog change shape: a copy kept in
 * an older format is ignored and the catalog downloaded again.
 */
const FORMAT = 1;

let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Runs one request in its own transaction and waits for it to commit. */
async function transact<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  database ??= openDatabase();
  const db = await database;
  return await new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const request = run(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/**
 * The copy of the catalog under `key` in this browser's IndexedDB, or
 * undefined where there is none (the server render). The register then
 * opens with the catalog it had last time, even before the network answers,
 * and only fetches what changed since. Every write is a whole copy at one
 * version, so two registers open on the same business at worst leave the
 * older of their two copies behind, which only costs a bigger fetch next
 * time.
 */
export function browserCatalogStore(key: string): CatalogStore | undefined {
  if (typeof indexedDB === "undefined") return undefined;
  return {
    async read() {
      const stored = (await transact("readonly", (store) => store.get(key))) as
        | (StoredCatalog & { format: number })
        | undefined;
      if (stored?.format !== FORMAT) return undefined;
      const { version, counter, entries } = stored;
      return { version, counter, entries };
    },
    async write(catalog) {
      await transact("readwrite", (store) =>
        store.put({ format: FORMAT, ...catalog }, key),
      );
    },
  };
}
