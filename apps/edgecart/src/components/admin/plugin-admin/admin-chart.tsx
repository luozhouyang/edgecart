import type { AdminTimeseriesChart } from "@edgecart/plugin-blocks";

const DEFAULT_COLORS = [
  "#2563eb",
  "#16a34a",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
  "#be185d",
  "#4d7c0f",
];

function extent(values: number[]): [number, number] {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    return [min === 0 ? 0 : Math.min(0, min), min === 0 ? 1 : Math.max(0, max)];
  }
  return [min, max];
}

function formatTimestamp(value: number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export function AdminChartView({ config }: { config: AdminTimeseriesChart }) {
  const height = config.height ?? 240;
  const width = 640;
  const padding = { top: 16, right: 16, bottom: 32, left: 44 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  const allPoints = config.series.flatMap((series) => series.data);
  const [xMin, xMax] = extent(allPoints.map(([x]) => x));
  const [yMin, yMax] = extent(allPoints.map(([, y]) => y));
  const xSpan = xMax - xMin || 1;
  const ySpan = yMax - yMin || 1;

  const x = (value: number) =>
    padding.left + ((value - xMin) / xSpan) * plotWidth;
  const y = (value: number) =>
    padding.top + plotHeight - ((value - yMin) / ySpan) * plotHeight;

  const bars = config.series.map((series) => series.data.length);
  const maxBars = Math.max(...bars, 1);
  const groupWidth = plotWidth / maxBars;
  const barWidth = Math.max(1, Math.min(12, groupWidth / (config.series.length + 1)));

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(
    (fraction) => yMin + ySpan * fraction
  );

  return (
    <figure className="space-y-2">
      <svg
        role="img"
        aria-label={config.y_axis_name ?? "Timeseries chart"}
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full"
      >
        {yTicks.map((tick) => (
          <g key={tick}>
            <line
              x1={padding.left}
              x2={width - padding.right}
              y1={y(tick)}
              y2={y(tick)}
              stroke="currentColor"
              strokeOpacity={0.12}
            />
            <text
              x={padding.left - 8}
              y={y(tick) + 4}
              textAnchor="end"
              className="fill-muted-foreground text-[10px]"
            >
              {Math.round(tick * 100) / 100}
            </text>
          </g>
        ))}
        <line
          x1={padding.left}
          x2={width - padding.right}
          y1={padding.top + plotHeight}
          y2={padding.top + plotHeight}
          stroke="currentColor"
          strokeOpacity={0.3}
        />
        {config.series.map((series, seriesIndex) => {
          const color = series.color ?? DEFAULT_COLORS[seriesIndex % DEFAULT_COLORS.length];
          if (config.style === "bar") {
            return series.data.map(([timestamp, value], pointIndex) => {
              const center = x(timestamp);
              const bx =
                center -
                (barWidth * config.series.length) / 2 +
                seriesIndex * barWidth;
              const top = y(value);
              return (
                <rect
                  key={`${seriesIndex}-${pointIndex}`}
                  x={bx}
                  y={top}
                  width={barWidth}
                  height={Math.max(1, padding.top + plotHeight - top)}
                  fill={color}
                  rx={2}
                />
              );
            });
          }
          const points = series.data
            .map(([timestamp, value]) => `${x(timestamp)},${y(value)}`)
            .join(" ");
          return (
            <polyline
              key={seriesIndex}
              points={points}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          );
        })}
        <text
          x={padding.left}
          y={height - 8}
          className="fill-muted-foreground text-[10px]"
        >
          {formatTimestamp(xMin)}
        </text>
        <text
          x={width - padding.right}
          y={height - 8}
          textAnchor="end"
          className="fill-muted-foreground text-[10px]"
        >
          {formatTimestamp(xMax)}
        </text>
      </svg>
      <figcaption className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        {config.series.map((series, index) => (
          <span key={series.name} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full"
              style={{
                backgroundColor:
                  series.color ?? DEFAULT_COLORS[index % DEFAULT_COLORS.length],
              }}
            />
            {series.name}
          </span>
        ))}
        {config.x_axis_name && <span>{config.x_axis_name}</span>}
        {config.y_axis_name && <span>{config.y_axis_name}</span>}
      </figcaption>
    </figure>
  );
}
