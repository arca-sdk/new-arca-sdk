import { QRCodeSVG } from "qrcode.react";
import type { TicketLine } from "../lib/escpos";
import { paperColumns, type ThermalTicket } from "../lib/receipt";
import { BarcodeSvg } from "./barcode-svg";

/** Keep the printer's column count even when a narrow screen scales the paper down. */
export function TicketPreview({ ticket }: { ticket: ThermalTicket }) {
  const columns = paperColumns(ticket.paperWidth);
  return (
    <div
      className="@container min-w-0 overflow-auto rounded-lg bg-muted p-3"
      role="region"
      aria-label="Comprobante"
      tabIndex={0}
    >
      <div
        className="mx-auto bg-white px-3 py-5 font-mono leading-snug text-black shadow-sm"
        style={{
          // Include the padding and allow a pixel for fractional glyph widths.
          width: `calc(${columns}ch + 1.5rem + 1px)`,
          fontSize: `min(0.875rem, (100cqw - 1.5rem) / ${columns * 0.62})`,
        }}
      >
        {ticket.lines.map((line, index) => (
          <PreviewLine key={index} line={line} />
        ))}
      </div>
    </div>
  );
}

/** A normal printer column is 12 dots wide. One ch follows the scaled paper. */
function printerDots(dots: number) {
  return `${dots / 12}ch`;
}

function PreviewLine({ line }: { line: TicketLine }) {
  switch (line.kind) {
    case "text":
      // The printer scales the horizontal and vertical axes independently.
      return (
        <div
          dir="ltr"
          className="break-all whitespace-break-spaces"
          style={{
            textAlign: line.align,
            fontWeight: line.bold ? "bold" : "normal",
            fontSize: `${line.width}em`,
            lineHeight: (1.375 * line.height) / line.width,
            transform: `scaleY(${line.height / line.width})`,
          }}
        >
          {line.text || " "}
        </div>
      );
    case "feed":
      return <div style={{ height: `${line.lines}lh` }} />;
    case "qr":
      // An ARCA QR is roughly 72 modules across.
      return (
        <QRCodeSVG
          value={line.data}
          title="Código QR de ARCA"
          level="M"
          boostLevel={false}
          style={{ width: printerDots(line.moduleSize * 72) }}
          className="mx-auto h-auto max-w-full"
        />
      );
    case "code128":
      return (
        <div className="flex flex-col items-center [@media(resolution<2dppx)]:[--min-module:2px]">
          {/* Reserve two pixels per narrow bar on low-density displays when space permits.
              The SVG scales both axes together if the paper is narrower. */}
          <BarcodeSvg
            value={line.digits}
            moduleWidth={`max(${printerDots(line.moduleWidth)}, var(--min-module, 0px))`}
            height={line.height / line.moduleWidth}
          />
          {line.digits}
        </div>
      );
  }
}
