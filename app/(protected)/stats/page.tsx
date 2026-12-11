"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

type Item = { label: string; value: number };
type AccessRequest = { need: string; count: number };
type LoadState = "loading" | "ready" | "error";

type Stats = {
  totals: {
    total: number;
    confirmed: number | null;
    universities: number;
  };
  registered: number | null;
  registrationsByWeek: Item[];
  accessibility: AccessRequest[] | null;
  dietary: Item[];
  tshirts: Item[];
  levelOfStudy: Item[];
  experience: Item[];
  origin: Item[];
  country: Item[];
  byUniversity: Item[];
  byMajor: Item[];
  graduationYears: Item[];
  gender: Item[];
  ethnicity: Item[];
};

// Number of spots the team plans around. Going over it is allowed and shows as "over capacity".
const CAPACITY = 300;

const PIE_COLORS = [
  "#3b82f6",
  "#22c55e",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#14b8a6",
  "#ec4899",
  "#64748b",
  "#0ea5e9",
  "#84cc16",
  "#f97316",
  "#6366f1",
];


const LoadStateContext = createContext<LoadState>("loading");

// ---------- Pieces that show "not available" ----------
function Missing() {
  const state = useContext(LoadStateContext);
  if (state === "loading") return <span className="text-muted-foreground">…</span>;
  return (
    <span className="font-bold text-red-600" role="img" aria-label="Could not load">
      ✕
    </span>
  );
}

function ChartMissing() {
  const state = useContext(LoadStateContext);
  if (state === "loading") return <p className="text-xs text-muted-foreground">Loading…</p>;
  return (
    <div className="flex items-center justify-center gap-3 rounded-md border border-red-300 bg-red-50 py-6 text-red-600 dark:border-red-900 dark:bg-red-950/30">
      <span className="text-4xl font-bold leading-none">✕</span>
      <span className="text-sm font-medium">Could not load</span>
    </div>
  );
}

function EmptyNote() {
  return <p className="text-xs text-muted-foreground">No data available.</p>;
}

// ---------- Layout pieces ----------
function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border bg-card p-3 text-card-foreground">
      {title && <h3 className="mb-2 text-sm font-semibold">{title}</h3>}
      {children}
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: number | null }) {
  return (
    <Panel>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold leading-tight">{value === null ? <Missing /> : value}</p>
    </Panel>
  );
}

// ---------- Charts ----------
function BarList({ title, items }: { title: string; items: Item[] | null }) {
  const max = Math.max(1, ...(items ?? []).map((item) => item.value));

  return (
    <Panel title={title}>
      {items === null ? (
        <ChartMissing />
      ) : items.length === 0 ? (
        <EmptyNote />
      ) : (
        <div className="space-y-1.5">
          {items.map((item) => (
            <div key={item.label}>
              <div className="mb-0.5 flex justify-between text-xs">
                <span>{item.label}</span>
                <span className="font-medium">{item.value}</span>
              </div>
              <div className="h-1.5 rounded bg-muted">
                <div
                  className="h-1.5 rounded bg-primary"
                  style={{ width: `${(item.value / max) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function ColumnChart({ title, items }: { title: string; items: Item[] | null }) {
  const max = Math.max(1, ...(items ?? []).map((item) => item.value));

  return (
    <Panel title={title}>
      {items === null ? (
        <ChartMissing />
      ) : items.length === 0 ? (
        <EmptyNote />
      ) : (
        <div className="flex gap-2">
          {items.map((item) => (
            <div key={item.label} className="flex flex-1 flex-col items-center gap-1">
              <span className="text-xs font-medium">{item.value}</span>
              <div className="flex h-60 w-full items-end">
                <div
                  className="w-full rounded-t bg-primary"
                  style={{ height: `${(item.value / max) * 100}%` }}
                />
              </div>
              <span className="text-center text-[10px] leading-tight text-muted-foreground">
                {item.label}
              </span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function PieCard({ title, items }: { title: string; items: Item[] | null }) {
  const shown = (items ?? []).filter((item) => item.value > 0);
  const total = shown.reduce((sum, item) => sum + item.value, 0);

  let start = 0;
  const stops = shown.map((item, index) => {
    const share = (item.value / total) * 100;
    const stop = `${PIE_COLORS[index % PIE_COLORS.length]} ${start}% ${start + share}%`;
    start += share;
    return stop;
  });

  return (
    <Panel title={title}>
      {items === null ? (
        <ChartMissing />
      ) : total === 0 ? (
        <EmptyNote />
      ) : (
        <div className="flex flex-col items-center gap-3 sm:flex-row">
          <div
            className="h-24 w-24 shrink-0 rounded-full"
            style={{ background: `conic-gradient(${stops.join(", ")})` }}
            role="img"
            aria-label={title}
          />
          <ul className="w-full space-y-0.5 text-xs">
            {shown.map((item, index) => (
              <li key={item.label} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <span
                    className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: PIE_COLORS[index % PIE_COLORS.length] }}
                  />
                  {item.label}
                </span>
                <span className="font-medium">
                  {item.value} ({Math.round((item.value / total) * 100)}%)
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function LineChart({ title, items }: { title: string; items: Item[] | null }) {
  const width = 640;
  const height = 170;
  const padX = 32;
  const padTop = 20;
  const padBottom = 28;

  const list = items ?? [];
  const max = Math.max(1, ...list.map((item) => item.value));
  const stepX = list.length > 1 ? (width - padX * 2) / (list.length - 1) : 0;

  const points = list.map((item, index) => ({
    ...item,
    x: padX + index * stepX,
    y: padTop + (1 - item.value / max) * (height - padTop - padBottom),
  }));

  return (
    <Panel title={title}>
      {items === null ? (
        <ChartMissing />
      ) : items.length === 0 ? (
        <EmptyNote />
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full text-primary"
          role="img"
          aria-label={title}
        >
          <line
            x1={padX}
            y1={height - padBottom}
            x2={width - padX}
            y2={height - padBottom}
            stroke="currentColor"
            strokeOpacity={0.2}
          />
          <polyline
            points={points.map((p) => `${p.x},${p.y}`).join(" ")}
            fill="none"
            stroke="currentColor"
            strokeWidth={3}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {points.map((p) => (
            <g key={p.label}>
              <circle cx={p.x} cy={p.y} r={4} fill="currentColor" />
              <text x={p.x} y={p.y - 8} textAnchor="middle" fontSize={12} className="fill-foreground">
                {p.value}
              </text>
              <text
                x={p.x}
                y={height - 8}
                textAnchor="middle"
                fontSize={12}
                className="fill-muted-foreground"
              >
                {p.label}
              </text>
            </g>
          ))}
        </svg>
      )}
    </Panel>
  );
}

// ---------- Capacity and resume cards ----------
function ProgressCard({
  title,
  leftLabel,
  leftValue,
  rightLabel,
  rightValue,
  percent,
  caption,
  barClass = "bg-primary",
}: {
  title: string;
  leftLabel: string;
  leftValue: string | null;
  rightLabel: string;
  rightValue: string | null;
  percent: number;
  caption: string;
  barClass?: string;
}) {
  return (
    <Panel title={title}>
      <div className="flex items-end justify-between">
        <div>
          <p className="text-xs text-muted-foreground">{leftLabel}</p>
          <p className="text-2xl font-bold leading-tight">{leftValue ?? <Missing />}</p>
        </div>
        <div className="text-right">
          <p className="text-xs text-muted-foreground">{rightLabel}</p>
          <p className="text-2xl font-bold leading-tight">{rightValue ?? <Missing />}</p>
        </div>
      </div>
      <div className="mt-2 h-2 rounded bg-muted">
        <div
          className={`h-2 rounded ${barClass}`}
          style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
        />
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{caption}</p>
    </Panel>
  );
}

function CapacityCard({ registered }: { registered: number | null }) {
  if (registered === null) {
    return (
      <ProgressCard
        title="Capacity"
        leftLabel="Registered"
        leftValue={null}
        rightLabel="Spots left"
        rightValue={null}
        percent={0}
        caption="Count unavailable"
      />
    );
  }

  const percent = Math.round((registered / CAPACITY) * 100);
  const over = registered - CAPACITY;
  const isOver = over > 0;

  return (
    <ProgressCard
      title="Capacity"
      leftLabel="Registered"
      leftValue={String(registered)}
      rightLabel={isOver ? "Over capacity by" : "Spots left"}
      rightValue={String(isOver ? over : CAPACITY - registered)}
      percent={percent}
      barClass={isOver ? "bg-amber-500" : "bg-primary"}
      caption={`${percent}% of ${CAPACITY} spots${isOver ? " (over capacity)" : " filled"}`}
    />
  );
}


function AccessibilityCard({ requests }: { requests: AccessRequest[] | null }) {
  const [open, setOpen] = useState(false);

  if (requests === null) {
    return (
      <Panel>
        <p className="text-xs text-muted-foreground">Accessibility requests</p>
        <p className="text-2xl font-bold leading-tight">
          <Missing />
        </p>
      </Panel>
    );
  }

  const total = requests.reduce((sum, request) => sum + request.count, 0);

  return (
    <Panel>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center justify-between text-left"
      >
        <div>
          <p className="text-xs text-muted-foreground">Accessibility requests</p>
          <p className="text-2xl font-bold leading-tight">{total}</p>
        </div>
        <p className="text-xs text-muted-foreground">{open ? "Hide needs ▲" : "See needs ▼"}</p>
      </button>

      {open && (
        <ul className="mt-2 space-y-1 border-t pt-2">
          {requests.length === 0 && <EmptyNote />}
          {requests.map((request) => (
            <li key={request.need} className="flex items-start justify-between gap-3 text-xs">
              <span>{request.need}</span>
              <span className="font-medium">{request.count}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------- The page itself ----------

export default function StatsPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setIsRefreshing(true);
    setError(null);

    try {
      const res = await fetch("/api/stats", { cache: "no-store" });

      if (!res.ok) {
        throw new Error(`Request failed (${res.status})`);
      }

      setStats((await res.json()) as Stats);
      setState("ready");
      setLastUpdated(new Date());
    } catch (err) {
      setStats(null);
      setState("error");
      setError(
        err instanceof Error ? err.message : "Failed to load statistics",
      );
    } finally {
      setIsRefreshing(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  const sourceNote =
    state === "ready"
      ? "Source: registration form (live)"
      : state === "error"
        ? "Source: registration form (could not load)"
        : "Source: registration form (loading)";

  const partial =
    stats !== null &&
    (stats.registered === null || stats.totals.confirmed === null);

  return (
    <LoadStateContext.Provider value={state}>
      <main className="mx-auto w-full max-w-[1600px] space-y-6 px-4 py-6 sm:px-6 lg:px-8 xl:px-10">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">
              RevolutionUC 2027 Statistics
            </h1>
            
            <p className="mt-1 text-xs text-muted-foreground">
              {lastUpdated
                ? `Last updated: ${lastUpdated.toLocaleString()}`
                : "Statistics have not loaded yet"}
            </p>
          </div>

          <Button onClick={refresh} disabled={isRefreshing}>
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </Button>
        </div>

        {/* Error message */}
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-400"
          >
            <strong>Unable to load statistics:</strong> {error}
          </div>
        )}

        {partial && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-400">
            Some participant statistics could not be loaded. Missing values
            are marked with a red X.
          </div>
        )}

        {/* Registrations */}
        <Section title="Registrations" note={sourceNote}>
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
              <StatTile
                label="Total registrations"
                value={stats?.totals.total ?? null}
              />
              <StatTile
                label="Confirmed registrations"
                value={stats?.totals.confirmed ?? null}
              />
              <StatTile
                label="Universities represented"
                value={stats?.totals.universities ?? null}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <CapacityCard registered={stats?.registered ?? null} />
              <AccessibilityCard requests={stats?.accessibility ?? null} />
            </div>

            <LineChart
              title="Registrations over time (weekly)"
              items={stats?.registrationsByWeek ?? null}
            />
          </div>
        </Section>

        {/* Event logistics */}
        <Section title="Event logistics" note={sourceNote}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <BarList
              title="Dietary restrictions"
              items={stats?.dietary ?? null}
            />
            <ColumnChart
              title="T-shirt sizes"
              items={stats?.tshirts ?? null}
            />
          </div>
        </Section>

        {/* Demographics */}
        <Section title="Who is coming?" note={sourceNote}>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            <PieCard
              title="Level of study"
              items={stats?.levelOfStudy ?? null}
            />
            <PieCard
              title="First-time vs. returning"
              items={stats?.experience ?? null}
            />
            <PieCard
              title="Domestic vs. international"
              items={stats?.origin ?? null}
            />
            <PieCard
              title="By country"
              items={stats?.country ?? null}
            />
            <PieCard
              title="By university"
              items={stats?.byUniversity ?? null}
            />
            <PieCard
              title="By major"
              items={stats?.byMajor ?? null}
            />
            <PieCard
              title="Expected graduation year"
              items={stats?.graduationYears ?? null}
            />
            <PieCard
              title="Gender"
              items={stats?.gender ?? null}
            />
            <PieCard
              title="Ethnicity"
              items={stats?.ethnicity ?? null}
            />
          </div>
        </Section>
      </main>
    </LoadStateContext.Provider>
  );
}
