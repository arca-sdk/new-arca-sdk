/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as config from "../config.js";
import type * as crons from "../crons.js";
import type * as invoices from "../invoices.js";
import type * as menu from "../menu.js";
import type * as monitoring from "../monitoring.js";
import type * as orders from "../orders.js";
import type * as sections from "../sections.js";
import type * as tables from "../tables.js";
import type * as tickets from "../tickets.js";
import type * as totals from "../totals.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  config: typeof config;
  crons: typeof crons;
  invoices: typeof invoices;
  menu: typeof menu;
  monitoring: typeof monitoring;
  orders: typeof orders;
  sections: typeof sections;
  tables: typeof tables;
  tickets: typeof tickets;
  totals: typeof totals;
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
