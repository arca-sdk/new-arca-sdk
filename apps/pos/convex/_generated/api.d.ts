/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as analytics from "../analytics.js";
import type * as auth from "../auth.js";
import type * as billing from "../billing.js";
import type * as config from "../config.js";
import type * as crons from "../crons.js";
import type * as effect from "../effect.js";
import type * as http from "../http.js";
import type * as invoices from "../invoices.js";
import type * as monitoring from "../monitoring.js";
import type * as products from "../products.js";
import type * as promotions from "../promotions.js";
import type * as rebill from "../rebill.js";
import type * as reportedActions from "../reportedActions.js";
import type * as returns from "../returns.js";
import type * as sales from "../sales.js";
import type * as settings from "../settings.js";
import type * as stock from "../stock.js";
import type * as store from "../store.js";
import type * as storePayments from "../storePayments.js";
import type * as storeServer from "../storeServer.js";
import type * as storefront from "../storefront.js";
import type * as tickets from "../tickets.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  analytics: typeof analytics;
  auth: typeof auth;
  billing: typeof billing;
  config: typeof config;
  crons: typeof crons;
  effect: typeof effect;
  http: typeof http;
  invoices: typeof invoices;
  monitoring: typeof monitoring;
  products: typeof products;
  promotions: typeof promotions;
  rebill: typeof rebill;
  reportedActions: typeof reportedActions;
  returns: typeof returns;
  sales: typeof sales;
  settings: typeof settings;
  stock: typeof stock;
  store: typeof store;
  storePayments: typeof storePayments;
  storeServer: typeof storeServer;
  storefront: typeof storefront;
  tickets: typeof tickets;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
