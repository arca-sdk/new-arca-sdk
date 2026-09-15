import { useId, useState } from "react";

import { cn } from "../lib/utils.ts";

export interface BarDatum {
  /** Axis label under the bar ("13 sep", "Lun", "9 h"). */
  label: string;
  value: number;
  /** What the tooltip says for this bar; the label and value when absent. */
  detail?: string;
}

/**
 * A single-series column chart (one measure over an ordered axis): revenue
 * by day, tickets by hour. One hue, thin bars with a gap, the axis and grid
 * recessive; the value shows on hover (or focus, the bars are keyboard
 * reachable) and a screen reader gets the same numbers as a table. Not for
 * comparing series: there is deliberately no second color.
 */
export function BarChart({
  data,
  format,
  height = 160,
  maxLabels = 12,
  className,
  title,
}: {
  data: BarDatum[];
  /** Formats a value for the tooltip and the axis ("$ 1.234,50", "12"). */
  format: (value: number) => string;
  height?: number;
  /** Most axis labels drawn; the rest are skipped evenly so they never overlap. */
  maxLabels?: number;
  className?: string;
  /** Accessible name of the chart. */
  title: string;
}) {
  const [active, setActive] = useState<number | undefined>();
  const id = useId();
  const max = Math.max(0, ...data.map((d) => d.value));
  const width = 100;
  const slot = data.length > 0 ? width / data.length : width;
  const gap = Math.min(slot * 0.25, 2);
  const barWidth = Math.max(slot - gap, 0.5);
  const labelEvery = Math.max(1, Math.ceil(data.length / maxLabels));
  const current = active === undefined ? undefined : data[active];

  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <div className="h-5 text-xs text-muted-foreground tabular-nums" aria-live="polite">
        {current ? (
          <span>
            <span className="font-medium text-foreground">{format(current.value)}</span>
            {" · "}
            {current.detail ?? current.label}
          </span>
        ) : max > 0 ? (
          <span>Máximo {format(max)}</span>
        ) : (
          <span>Sin datos en el período</span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="w-full"
        style={{ height }}
        role="img"
        aria-labelledby={`${id}-title`}
        onMouseLeave={() => setActive(undefined)}
      >
        <title id={`${id}-title`}>{title}</title>
        <line
          x1={0}
          x2={width}
          y1={height - 0.5}
          y2={height - 0.5}
          className="stroke-border"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        {data.map((datum, index) => {
          const barHeight = max > 0 ? (Math.max(datum.value, 0) / max) * (height - 4) : 0;
          const x = index * slot + gap / 2;
          return (
            <g key={index}>
              {/* The hit target is the whole column, wider than the bar. */}
              <rect
                x={index * slot}
                y={0}
                width={slot}
                height={height}
                fill="transparent"
                tabIndex={0}
                aria-label={`${datum.detail ?? datum.label}: ${format(datum.value)}`}
                onMouseEnter={() => setActive(index)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(undefined)}
                className="outline-none"
              />
              <rect
                x={x}
                y={height - 1 - barHeight}
                width={barWidth}
                height={barHeight}
                className={cn(
                  "pointer-events-none transition-colors",
                  active === index ? "fill-foreground" : "fill-primary/70",
                )}
              />
            </g>
          );
        })}
      </svg>
      <div className="flex text-[10px] leading-none text-muted-foreground tabular-nums">
        {data.map((datum, index) => (
          <span
            key={index}
            className="min-w-0 flex-1 truncate text-center"
            aria-hidden="true"
          >
            {index % labelEvery === 0 ? datum.label : ""}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>{title}</caption>
        <tbody>
          {data.map((datum, index) => (
            <tr key={index}>
              <th scope="row">{datum.detail ?? datum.label}</th>
              <td>{format(datum.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
