import { useEffect, useId, useRef, useState } from "react";
import { useRouteContext } from "@tanstack/react-router";
import { upload } from "@vercel/blob/client";
import { ImagePlus, Trash2, X } from "lucide-react";
import { Button } from "@arca-sdk/ui/components/button";
import { Field, FieldDescription, FieldLabel } from "@arca-sdk/ui/components/field";
import type { Doc } from "../../convex/_generated/dataModel";
import { shrinkImage } from "#/lib/image";
import { productImagePathPrefix } from "#/lib/store";
import { setProductImage } from "#/server/store";

/**
 * Shrinks a photo in the browser, uploads it straight to Vercel Blob with a
 * token from /api/product-images/upload and sets it on the product, which
 * deletes the picture it replaced. The product must exist: its id names
 * the file.
 */
export async function uploadProductImage(
  orgId: string,
  productId: string,
  file: File,
): Promise<void> {
  const image = await shrinkImage(file);
  const blob = await upload(
    `${productImagePathPrefix(orgId)}${productId}.${image.extension}`,
    image.blob,
    {
      access: "public",
      handleUploadUrl: "/api/product-images/upload",
      contentType: image.contentType,
    },
  );
  await setProductImage({
    data: { productId, image: { url: blob.url, pathname: blob.pathname } },
  });
}

/** A temporary URL showing a picked file, revoked when it changes. */
function useObjectUrl(file: File | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file) {
      setUrl(undefined);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

/**
 * A picture picked for a product that is saved later, in the catalog's
 * scan form: it only holds the file and shows it; the form uploads it
 * once the save gives the product its id (see uploadProductImage). Shows
 * the product's current picture until another one is picked.
 */
export function ProductImagePicker({
  id,
  file,
  currentUrl,
  disabled,
  onChange,
}: {
  /** The hidden file input's id, for a visible label to open it. */
  id: string;
  file: File | undefined;
  currentUrl?: string;
  disabled?: boolean;
  onChange: (file: File | undefined) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const preview = useObjectUrl(file);
  const shown = preview ?? currentUrl;
  return (
    <div className="flex items-center gap-2">
      <div className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted">
        {shown ? (
          <img src={shown} alt="" className="size-full object-cover" />
        ) : (
          <ImagePlus className="size-4 text-muted-foreground/60" aria-hidden />
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        className="min-w-0 flex-1"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <span className="truncate">
          {file ? file.name : currentUrl ? "Cambiar" : "Elegir imagen"}
        </span>
      </Button>
      {file && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Descartar la imagen elegida"
          disabled={disabled}
          onClick={() => onChange(undefined)}
        >
          <X />
        </Button>
      )}
      <input
        ref={input}
        id={id}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const picked = event.target.files?.[0];
          event.target.value = "";
          if (picked) onChange(picked);
        }}
      />
    </div>
  );
}

/**
 * The product's picture for the online store, in the catalog editor. Unlike
 * the other fields it saves at once (see uploadProductImage), and the
 * product's live row then shows it.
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
            if (file) void run(() => uploadProductImage(orgId, product._id, file));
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
