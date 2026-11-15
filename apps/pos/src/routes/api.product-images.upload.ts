import { createFileRoute } from "@tanstack/react-router";
import { auth } from "@clerk/tanstack-react-start/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { productImagePathPrefix } from "#/lib/store";

/** Largest picture accepted; the browser shrinks them well below it first. */
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/**
 * `POST /api/product-images/upload`: issues the browser a Vercel Blob
 * token to upload one product picture straight to Blob (a Vercel function
 * would refuse a body over 4.5 MB). Only for a signed-in member of a
 * business, only under that business's prefix, only images. No upload
 * callback: the browser saves the picture on the product itself once the
 * upload finishes (see setProductImage), which also works on localhost.
 */
export const Route = createFileRoute("/api/product-images/upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const body = (await request.json()) as HandleUploadBody;
          const result = await handleUpload({
            request,
            body,
            onBeforeGenerateToken: async (pathname) => {
              const { userId, orgId } = await auth();
              if (!userId || !orgId) {
                throw new Error("Iniciá sesión para subir imágenes.");
              }
              if (
                !pathname.startsWith(productImagePathPrefix(orgId)) ||
                pathname.includes("..")
              ) {
                throw new Error("La imagen no es de este negocio.");
              }
              return {
                allowedContentTypes: ["image/webp", "image/jpeg", "image/png"],
                maximumSizeInBytes: MAX_IMAGE_BYTES,
                addRandomSuffix: true,
              };
            },
          });
          return Response.json(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return Response.json({ error: message }, { status: 400 });
        }
      },
    },
  },
});
