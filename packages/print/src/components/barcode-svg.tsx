import { barcodeFormat, barcodeModules, quietZoneModules } from "../lib/barcode";

/**
 * One module (the narrowest bar) in millimetres. 0.33 mm is GS1's nominal
 * (100%) EAN-13 magnification. With its quiet zones an EAN-13 is 113
 * modules ≈ 37,3 mm; in the 65-label sheet's 38,1 mm cells (34,1 mm inside
 * the padding) `max-w-full` shrinks it to ≈ 0,30 mm modules — 91%, still
 * above GS1's 80% floor. Longer Code 128 symbols shrink the same way.
 */
const BAR_MODULE = "0.33mm";

/**
 * Renders the barcode as plain SVG rects from the encoder's module string.
 * The quiet zones are part of the drawing (a white margin on each side), so
 * they scale with the bars and can't be eaten by a cut guide or the cell
 * edge. If the code can't be encoded, the strip stays empty (at its height,
 * so the layout holds) and the digits under the bars are the fallback.
 */
export function BarcodeSvg({
  value,
  height,
  moduleWidth = BAR_MODULE,
}: {
  value: string;
  /** A label's fixed CSS height, or a number of modules for a scalable ticket. */
  height: string | number;
  moduleWidth?: string;
}) {
  const barHeight = typeof height === "number" ? height : 10;
  const fixedHeight = typeof height === "string" ? height : undefined;
  const modules = barcodeModules(value);
  if (!modules) {
    return <div aria-hidden="true" className="w-full" style={{ height: fixedHeight }} />;
  }
  const quiet = quietZoneModules(barcodeFormat(value));
  const totalModules = quiet.left + modules.length + quiet.right;
  const bars: { x: number; width: number }[] = [];
  for (let x = 0; x < modules.length; x++) {
    if (modules[x] === "1") {
      const start = x;
      while (modules[x + 1] === "1") x++;
      bars.push({ x: quiet.left + start, width: x - start + 1 });
    }
  }
  return (
    <svg
      viewBox={`0 0 ${totalModules} ${barHeight}`}
      preserveAspectRatio={fixedHeight ? "none" : undefined}
      shapeRendering={fixedHeight ? undefined : "crispEdges"}
      className="max-w-full"
      style={{
        width: `calc(${totalModules} * ${moduleWidth})`,
        height: fixedHeight,
      }}
      role="img"
      aria-label={`Código de barras ${value}`}
    >
      <rect x={0} y={0} width={totalModules} height={barHeight} fill="white" />
      {bars.map((bar) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={0}
          width={bar.width}
          height={barHeight}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}
