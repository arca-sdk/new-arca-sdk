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
/**
 * How long opening the database may take. Some Safari versions never answer
 * the first open; without a limit every write would wait on it forever,
 * each one holding a whole copy of the catalog in memory.
 */
const OPEN_TIMEOUT_MS = 3000;

/** The open connection; forgotten when it fails or closes, to open again. */
let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new Error("IndexedDB no respondió a tiempo."));
    }, OPEN_TIMEOUT_MS);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      if (timedOut) {
        db.close();
        return;
      }
      // The browser closes it when the site's storage is cleared, say.
      db.onclose = () => {
        database = undefined;
      };
      resolve(db);
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
  });
}

/** Runs one request in its own transaction and waits for it to commit. */
async function transact<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  database ??= openDatabase().catch((error: unknown) => {
    database = undefined;
    throw error;
  });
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
 * Whether a record read back is a copy in the current format that the
 * register can use. The format number alone is not proof: a build that
 * changed CatalogEntry without bumping FORMAT, or a corrupted record, would
 * otherwise reach the register and break its search index.
 */
export function isStoredCatalog(
  value: unknown,
): value is StoredCatalog & { format: number } {
  if (typeof value !== "object" || value === null) return false;
  const { format, version, counter, entries } = value as Record<
    string,
    unknown
  >;
  return (
    format === FORMAT &&
    Number.isFinite(version) &&
    (counter === null || typeof counter === "string") &&
    Array.isArray(entries) &&
    entries.every(isCatalogEntry)
  );
}

function isCatalogEntry(value: unknown): value is CatalogEntry {
  if (typeof value !== "object" || value === null) return false;
  const {
    _id,
    barcode,
    name,
    unitPriceCents,
    promotionId,
    discount,
    globalDiscountApplies,
  } = value as Record<string, unknown>;
  return (
    typeof _id === "string" &&
    typeof barcode === "string" &&
    typeof name === "string" &&
    Number.isFinite(unitPriceCents) &&
    (promotionId === undefined || typeof promotionId === "string") &&
    (discount === undefined || isDiscountShaped(discount)) &&
    (globalDiscountApplies === undefined ||
      typeof globalDiscountApplies === "boolean")
  );
}

/**
 * Whether `value` has the shape of a ProductDiscount. Not whether it is a
 * discount at the product's price: a legacy discount gone stale still comes
 * from the server like that, and the register already knows to skip it.
 */
function isDiscountShaped(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const discount = value as Record<string, unknown>;
  switch (discount["kind"]) {
    case "percent":
      return Number.isFinite(discount["percent"]);
    case "price":
      return Number.isFinite(discount["salePriceCents"]);
    case "nForM":
      return Number.isFinite(discount["buy"]) && Number.isFinite(discount["pay"]);
    case "pack":
      return (
        Number.isFinite(discount["units"]) &&
        Number.isFinite(discount["packPriceCents"])
      );
    default:
      return false;
  }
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
      const stored: unknown = await transact("readonly", (store) =>
        store.get(key),
      );
      if (!isStoredCatalog(stored)) return undefined;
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
