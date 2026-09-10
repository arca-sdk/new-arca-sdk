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
import type * as http from "../http.js";
import type * as invoices from "../invoices.js";
import type * as mercadopago from "../mercadopago.js";
import type * as products from "../products.js";
import type * as sales from "../sales.js";
import type * as stock from "../stock.js";
import type * as terminalPayments from "../terminalPayments.js";
import type * as tickets from "../tickets.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  config: typeof config;
  http: typeof http;
  invoices: typeof invoices;
  mercadopago: typeof mercadopago;
  products: typeof products;
  sales: typeof sales;
  stock: typeof stock;
  terminalPayments: typeof terminalPayments;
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
