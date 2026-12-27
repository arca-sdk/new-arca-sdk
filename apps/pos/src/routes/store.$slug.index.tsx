import { track } from "@arca-sdk/telemetry/posthog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { convexQuery } from "@convex-dev/react-query";
import { usePaginatedQuery } from "convex/react";
import { Search } from "lucide-react";
import { QueryError } from "@arca-sdk/reports/components/query-error";
import { documentData } from "@arca-sdk/ui/lib/document-data";
import { Button } from "@arca-sdk/ui/components/button";
import { Input } from "@arca-sdk/ui/components/input";
import { api } from "../../convex/_generated/api";
import type { StorefrontProduct } from "../../convex/store";
import { ProductCard } from "#/components/store/storefront-product";
import { useStoreCart } from "#/components/store/use-store-cart";
import { useDebounced } from "#/lib/use-debounced";

/** Products per page of the grid. */
const PAGE_SIZE = 24;

/** The store's front page: a search box over the grid of its products. */
export const Route = createFileRoute("/store/$slug/")({
  validateSearch: (search: Record<string, unknown>): { q?: string } =>
    typeof search.q === "string" && search.q.trim() !== ""
      ? { q: search.q.trim().slice(0, 100) }
      : {},
  loaderDeps: ({ search }) => ({ term: search.q }),
  loader: async ({ context, params, deps }) => {
    const client = context.serverHttpClient;
    if (!import.meta.env.SSR || !client) return null;
    const { slug } = params;
    const { term } = deps;
    // Start alongside the store header, using its consistent Convex snapshot.
    // Only the browser's normal pagination hook owns cursors and live pages.
    const products = await documentData(async () => {
      if (term) return client.consistentQuery(api.storefront.search, { slug, term });
      const first = await client.consistentQuery(api.storefront.products, {
        slug,
        paginationOpts: { numItems: PAGE_SIZE, cursor: null },
      });
      return first.page;
    });
    return products ? { slug, term, products } : null;
  },
  component: StoreHome,
});

function StoreHome() {
  const { slug } = Route.useParams();
  const { q } = Route.useSearch();
  const navigate = Route.useNavigate();
  const preview = Route.useLoaderData();
  const initial =
    preview?.slug === slug && preview.term === q ? preview.products : undefined;
  const [term, setTerm] = useState(q ?? "");
  const debounced = useDebounced(term.trim(), 300);

  // The search lives in the URL, so it survives a reload and the back button.
  useEffect(() => {
    if (debounced === (q ?? "")) return;
    void navigate({
      search: debounced === "" ? {} : { q: debounced },
      replace: true,
    });
  }, [debounced]);
  // A link to the bare store (the header's) clears the box.
  useEffect(() => {
    if (q === undefined) setTerm("");
  }, [q]);

  return (
    <div className="flex flex-col gap-6">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          placeholder="Buscar productos"
          aria-label="Buscar productos"
          className="h-10 pl-9"
        />
      </div>
      {q ? (
        <SearchResults slug={slug} term={q} initial={initial} />
      ) : (
        <AllProducts slug={slug} initial={initial} />
      )}
    </div>
  );
}

interface GridProps {
  slug: string;
  initial: StorefrontProduct[] | undefined;
}

function AllProducts({ slug, initial }: GridProps) {
  const { results: live, status, loadMore } = usePaginatedQuery(
    api.storefront.products,
    { slug },
    { initialNumItems: PAGE_SIZE },
  );
  const results = status === "LoadingFirstPage" ? initial : live;
  if (!results) return <GridMessage text="Cargando productos…" />;
  if (results.length === 0) {
    return <GridMessage text="Esta tienda todavía no publicó productos." />;
  }
  return (
    <>
      <ProductGrid slug={slug} products={results} />
      {status !== "LoadingFirstPage" && status !== "Exhausted" && (
        <Button
          variant="outline"
          className="self-center"
          disabled={status === "LoadingMore"}
          onClick={() => loadMore(PAGE_SIZE)}
        >
          {status === "LoadingMore" ? "Cargando…" : "Ver más productos"}
        </Button>
      )}
    </>
  );
}

function SearchResults({ slug, term, initial }: GridProps & { term: string }) {
  const search = useQuery({
    ...convexQuery(api.storefront.search, { slug, term }),
    placeholderData: initial,
  });
  if (search.isError && !search.data) {
    return (
      <QueryError
        message="No se pudieron buscar los productos."
        onRetry={() => void search.refetch()}
      />
    );
  }
  const data = search.data;
  if (!data) return <GridMessage text="Buscando…" />;
  if (data.length === 0) {
    return <GridMessage text={`No encontramos productos para «${term}».`} />;
  }
  return <ProductGrid slug={slug} products={data} />;
}

function ProductGrid({
  slug,
  products,
}: {
  slug: string;
  products: StorefrontProduct[];
}) {
  const { lines, add } = useStoreCart(slug);
  const quantities = useMemo(
    () => new Map(lines.map((line) => [line.productId, line.quantity])),
    [lines],
  );
  const addProduct = useCallback(
    (productId: string) => {
      add(productId);
      track("store_product_added");
    },
    [add],
  );
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4">
      {products.map((product, index) => (
        <ProductCard
          key={product._id}
          slug={slug}
          product={product}
          inCart={quantities.get(product._id) ?? 0}
          priority={index === 0}
          onAdd={addProduct}
        />
      ))}
    </div>
  );
}

function GridMessage({ text }: { text: string }) {
  return <p className="py-12 text-center text-sm text-muted-foreground">{text}</p>;
}
