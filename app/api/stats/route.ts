
import { NextResponse } from "next/server";
import { db, DatabaseError } from "@/lib/db";
import { fetchRegistrationRows } from "@/lib/db/registrations";
import { requireAuthenticatedSession } from "@/lib/api/session-auth";
import {
  ETHNICITY_OPTIONS,
  FOOD_PREFERENCES,
  GENDER_OPTIONS,
  GRADUATION_YEARS,
  HACKATHON_OPTIONS,
  SHORT_LABELS,
  STUDY_LEVELS,
  TSHIRT_SIZES,
} from "@/lib/db/registrations-options";

export const dynamic = "force-dynamic";

type Item = { label: string; value: number };
type ParticipantStatus =
  | "REGISTERED"
  | "CONFIRMED"
  | "WAITLISTED"
  | "CHECKED_IN";

const US_NAMES = new Set([
  "us",
  "usa",
  "u.s.",
  "u.s.a.",
  "united states",
  "united states of america",
]);

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function tally(values: (string | null | undefined)[], top = 6): Item[] {
  const counts = new Map<string, Item>();

  for (const raw of values) {
    const label = raw?.trim();
    if (!label) continue;

    const key = label.toLowerCase();
    const existing = counts.get(key);

    if (existing) {
      existing.value += 1;
    } else {
      counts.set(key, { label, value: 1 });
    }
  }

  const sorted = [...counts.values()].sort((a, b) => b.value - a.value);

  if (sorted.length <= top) return sorted;

  const rest = sorted
    .slice(top)
    .reduce((sum, item) => sum + item.value, 0);

  return [
    ...sorted.slice(0, top),
    { label: "All others", value: rest },
  ];
}

function tallyFixed(
  values: (string | null | undefined)[],
  options: readonly string[],
  labels: Record<string, string> = {},
): Item[] {
  const counts = new Map(options.map((option) => [option.toLowerCase(), 0]));
  let unrecognized = 0;

  for (const raw of values) {
    const key = raw?.trim().toLowerCase();
    if (!key) continue;

    const current = counts.get(key);

    if (current === undefined) {
      unrecognized += 1;
    } else {
      counts.set(key, current + 1);
    }
  }

  const items = options.map((option) => ({
    label: labels[option] ?? option,
    value: counts.get(option.toLowerCase()) ?? 0,
  }));

  return unrecognized > 0
    ? [...items, { label: "Unrecognized value", value: unrecognized }]
    : items;
}

function byWeek(dates: string[], nowMs: number): Item[] {
  const times = dates
    .map((date) => new Date(date).getTime())
    .filter((time) => Number.isFinite(time));

  if (times.length === 0) return [];

  const start = times.reduce((min, time) => Math.min(min, time), Infinity);
  const lastSignup = times.reduce(
    (max, time) => Math.max(max, time),
    -Infinity,
  );

  const end = Math.max(lastSignup, nowMs);

  const counts = Array.from(
    { length: Math.floor((end - start) / WEEK_MS) + 1 },
    () => 0,
  );

  for (const time of times) {
    counts[Math.floor((time - start) / WEEK_MS)] += 1;
  }

  return counts.map((value, index) => ({
    label: new Date(start + index * WEEK_MS).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "America/New_York",
    }),
    value,
  }));
}

async function countParticipants(
  statuses: ParticipantStatus[],
): Promise<number> {
  const { count, error } = await db
    .from("participants")
    .select("*", { count: "exact", head: true })
    .in("status", statuses);

  if (error) throw new DatabaseError(error);

  return count ?? 0;
}

export async function GET() {
  const auth = await requireAuthenticatedSession();

  if (auth.error) {
    return auth.error;
  }

  try {
    // Read registration data and participant counts independently.
    const [rowsResult, confirmedResult, registeredResult] =
      await Promise.allSettled([
        fetchRegistrationRows(),
        countParticipants(["CONFIRMED", "CHECKED_IN"]),
        countParticipants(["REGISTERED", "CONFIRMED", "CHECKED_IN"]),
      ]);

    // Registration data is required for the dashboard.
    if (rowsResult.status === "rejected") {
      throw rowsResult.reason;
    }

    const rows = rowsResult.value;

    // Participant counts can fail independently.
    if (confirmedResult.status === "rejected") {
      console.error("Confirmed count failed:", confirmedResult.reason);
    }

    if (registeredResult.status === "rejected") {
      console.error("Registered count failed:", registeredResult.reason);
    }

    const confirmed =
      confirmedResult.status === "fulfilled"
        ? confirmedResult.value
        : null;

    const registered =
      registeredResult.status === "fulfilled"
        ? registeredResult.value
        : null;

    const total = rows.length;

    let firstTime = 0;
    let returning = 0;
    let notGiven = 0;

    for (const row of rows) {
      const value = row.num_hacks?.trim();

      if (value === "0") {
        firstTime += 1;
      } else if (value && HACKATHON_OPTIONS.includes(value)) {
        returning += 1;
      } else {
        notGiven += 1;
      }
    }

    const countries = rows
      .map((row) => (row.country ?? "").trim().toLowerCase())
      .filter(Boolean);

    const domestic = countries.filter((country) =>
      US_NAMES.has(country),
    ).length;

    const withAllergy = rows.filter(
      (row) => row.food_allergy?.trim(),
    ).length;

    return NextResponse.json({
      totals: {
        total,
        confirmed,
        universities: new Set(
          rows
            .map((row) => (row.school ?? "").trim().toLowerCase())
            .filter(Boolean),
        ).size,
      },

      registered,

      registrationsByWeek: byWeek(
        rows.map((row) => row.created_at),
        Date.now(),
      ),

      // Replace this empty array when actual accessibility data is available.
      accessibility: [],

      dietary: [
        ...tallyFixed(
          rows.flatMap((row) => row.food_preferences ?? []),
          FOOD_PREFERENCES,
        ),
        { label: "Has a food allergy", value: withAllergy },
      ],

      tshirts: tallyFixed(
        rows.map((row) => row.tshirt_size),
        TSHIRT_SIZES,
      ),

      levelOfStudy: tallyFixed(
        rows.map((row) => row.level_of_study),
        STUDY_LEVELS,
        SHORT_LABELS,
      ),

      experience: [
        { label: "First-time hackers", value: firstTime },
        { label: "Returning hackers", value: returning },
        ...(notGiven > 0
          ? [{ label: "Not specified", value: notGiven }]
          : []),
      ],

      origin: [
        { label: "Domestic", value: domestic },
        { label: "International", value: countries.length - domestic },
      ],

      country: tally(rows.map((row) => row.country), 10),

      byUniversity: tally(rows.map((row) => row.school), 5),

      byMajor: tally(rows.map((row) => row.major), 5),

      graduationYears: tallyFixed(
        rows.map((row) => row.graduation_year),
        GRADUATION_YEARS,
      ),

      gender: tallyFixed(
        rows.map((row) => row.gender),
        GENDER_OPTIONS,
      ),

      ethnicity: tallyFixed(
        rows.map((row) => row.ethnicity),
        ETHNICITY_OPTIONS,
        SHORT_LABELS,
      ),
    });
  } catch (err: unknown) {
    console.error("GET /api/stats failed:", err);

    return NextResponse.json(
      { error: "Failed to fetch stats" },
      { status: 500 },
    );
  }
}
