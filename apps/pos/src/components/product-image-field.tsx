import { useId, useRef, useState } from "react";
import { useRouteContext } from "@tanstack/react-router";
import { upload } from "@vercel/blob/client";
import { ImagePlus, Trash2 } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import { Field, FieldDescription, FieldLabel } from "@arca-sdk/ui/components/field";
import type { Doc } from "../../convex/_generated/dataModel";
import { shrinkImage } from "#/lib/image";
import { productImagePathPrefix } from "#/lib/store";
import { setProductImage } from "#/server/store";

/**
 * The product's picture for the online store, in the catalog editor. Unlike
 * the other fields it saves at once: the photo is shrunk in the browser,
 * uploaded straight to Vercel Blob with a token from
 * /api/product-images/upload, and set on the product, whose live row then
 * shows it. The picture it replaces is deleted from Blob.
 */
export function ProductImageField({ product }: { product: Doc<"products"> }) {
  const fieldId = useId();
  const { orgId } = useRouteContext({ from: "/_authed" });
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function choose(file: File) {
    void run(async () => {
      const image = await shrinkImage(file);
      const blob = await upload(
        `${productImagePathPrefix(orgId)}${product._id}.${image.extension}`,
        image.blob,
        {
          access: "public",
          handleUploadUrl: "/api/product-images/upload",
          contentType: image.contentType,
        },
      );
      await setProductImage({
        data: {
          productId: product._id,
          image: { url: blob.url, pathname: blob.pathname },
        },
      });
    });
  }

  return (
    <Field>
      <FieldLabel htmlFor={`${fieldId}-file`}>Imagen</FieldLabel>
      <div className="flex items-center gap-3">
        <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted">
          {product.image ? (
            <img src={product.image.url} alt="" className="size-full object-cover" />
          ) : (
            <ImagePlus className="size-6 text-muted-foreground/60" aria-hidden />
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            {busy ? "Subiendo…" : product.image ? "Cambiar" : "Subir imagen"}
          </Button>
          {product.image && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  setProductImage({ data: { productId: product._id, image: null } }),
                )
              }
            >
              <Trash2 />
              Quitar
            </Button>
          )}
        </div>
        <input
          ref={input}
          id={`${fieldId}-file`}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) choose(file);
          }}
        />
      </div>
      {error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : (
        <FieldDescription>Se guarda al instante, sin el botón Guardar.</FieldDescription>
      )}
    </Field>
  );
}
