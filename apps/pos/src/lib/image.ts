/** Longest side, in pixels, a product picture is stored at. */
export const PRODUCT_IMAGE_MAX_SIDE = 1200;

export interface ShrunkImage {
  blob: Blob;
  contentType: "image/webp" | "image/jpeg";
  extension: "webp" | "jpg";
}

function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, 0.85));
}

/**
 * Scales a photo down to at most PRODUCT_IMAGE_MAX_SIDE on its longest side,
 * on a white background, and encodes it as WebP (JPEG where the browser
 * cannot encode WebP), so a 10 MB phone photo uploads as a ~150 KB file the
 * store serves as is. Runs in the browser before the upload.
 */
export async function shrinkImage(file: File): Promise<ShrunkImage> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Elegí un archivo de imagen (JPG, PNG o WebP).");
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("No se pudo leer la imagen. Probá con un JPG o un PNG.");
  }
  const scale = Math.min(
    1,
    PRODUCT_IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("El navegador no pudo procesar la imagen.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const webp = await encode(canvas, "image/webp");
  // A browser that cannot encode WebP hands back a PNG instead.
  if (webp?.type === "image/webp") {
    return { blob: webp, contentType: "image/webp", extension: "webp" };
  }
  const jpeg = await encode(canvas, "image/jpeg");
  if (!jpeg) throw new Error("El navegador no pudo procesar la imagen.");
  return { blob: jpeg, contentType: "image/jpeg", extension: "jpg" };
}
