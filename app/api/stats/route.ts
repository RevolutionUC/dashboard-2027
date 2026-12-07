import { NextResponse } from "next/server";
import { db, DatabaseError } from "@/lib/db";
import { requireAuthenticatedSession } from "@/lib/api/session-auth"; 
import { fetchRegistrationRows } from "@/lib/db/registrations";

export const dynamic = "force-dynamic";

type Item = { label: string; value: number };
type ParticipantStatus = "REGISTERED" | "CONFIRMED" | "WAITLISTED" | "CHECKED_IN";

const SIZE_ORDER = ["XS", "S", "M", "L", "XL", "2XL", "3XL"];
const US_NAMES = new Set(["us", "usa", "u.s.", "u.s.a.", "united states", "united states of america"]);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function tally(values: (string | null | undefined)[], top = 6): Item[] {
  const counts = new Map<string, Item>();
  for (const raw of values) {
    const label = raw?.trim();
    if (!label) continue;
    const key = label.toLowerCase();
    const existing = counts.get(key);
    if (existing) existing.value += 1;
    else counts.set(key, { label, value: 1 });
  }

  const sorted = [...counts.values()].sort((a, b) => b.value - a.value);
  if (sorted.length <= top) return sorted;

  const other = sorted.slice(top).reduce((sum, item) => sum + item.value, 0);
  return [...sorted.slice(0, top), { label: "Other", value: other }];
}

function sizeRank(label: string): number {
  const index = SIZE_ORDER.indexOf(label.toUpperCase());
  return index === -1 ? SIZE_ORDER.length : index;
}

function byWeek(dates: string[]): Item[] {
  const times = dates.map((d) => new Date(d).getTime()).filter((t) => Number.isFinite(t));
  if (times.length === 0) return [];

  const start = times.reduce((min, t) => Math.min(min, t), Infinity);
  const end = times.reduce((max, t) => Math.max(max, t), -Infinity);
  const counts = Array.from({ length: Math.floor((end - start) / WEEK_MS) + 1 }, () => 0);
  for (const t of times) counts[Math.floor((t - start) / WEEK_MS)] += 1;

  return counts.map((value, index) => ({
    label: new Date(start + index * WEEK_MS).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "America/New_York",
    }),
    value,
  }));
}

/** Counts people in the participants table who have one of the given statuses. */
async function countParticipants(statuses: ParticipantStatus[]): Promise<number> {
  const { count, error } = await db
    .from("participants")
    .select("*", { count: "exact", head: true })
    .in("status", statuses);
  if (error) throw new DatabaseError(error);
  return count ?? 0;
}

export async function GET() {
  // Any signed-in dashboard user (same check the Event Stats route uses)
  const auth = await requireAuthenticatedSession();
  if (auth.error) {
    return auth.error;
  }

  try {
    const [rows, confirmed, spotsHeld] = await Promise.all([
      fetchRegistrationRows(),
      countParticipants(["CONFIRMED", "CHECKED_IN"]),
      countParticipants(["REGISTERED", "CONFIRMED", "CHECKED_IN"]),
    ]);

    const total = rows.length;
    const firstTime = rows.filter((r) => r.num_hacks === "0").length;
    const domestic = rows.filter((r) =>
      US_NAMES.has((r.country ?? "").trim().toLowerCase())
    ).length;
    const withAllergy = rows.filter((r) => r.food_allergy?.trim()).length;

    return NextResponse.json({
      totals: {
        total,
        confirmed,
        universities: new Set(rows.map((r) => r.school.trim().toLowerCase()).filter(Boolean)).size,
      },
      registered: spotsHeld,
      registrationsByWeek: byWeek(rows.map((r) => r.created_at)),
      resumesUploaded: rows.filter((r) => r.resume_url).length,
      accessibility: [],
      dietary: [
        ...tally(rows.flatMap((r) => r.food_preferences ?? []), 9),
        ...(withAllergy > 0 ? [{ label: "Has a food allergy", value: withAllergy }] : []),
      ],
      tshirts: tally(rows.map((r) => r.tshirt_size), 20).sort(
        (a, b) => sizeRank(a.label) - sizeRank(b.label),
      ),
      levelOfStudy: tally(rows.map((r) => r.level_of_study), 7),
      experience: [
        { label: "First-time hackers", value: firstTime },
        { label: "Returning hackers", value: total - firstTime },
      ],
      origin: [
        { label: "Domestic", value: domestic },
        { label: "International", value: total - domestic },
      ],
      location: tally(rows.map((r) => r.country), 10),
      byUniversity: tally(rows.map((r) => r.school), 5),
      byMajor: tally(rows.map((r) => r.major), 5),
      graduationYears: tally(rows.map((r) => r.graduation_year), 9),
      interests: [],
      languages: [],
      teamStatus: [],
      gender: tally(rows.map((r) => r.gender), 6),
      ethnicity: tally(rows.map((r) => r.ethnicity), 10),
    });
  } catch (err: unknown) {
    console.error("GET /api/stats failed:", err);
    return NextResponse.json({ error: "Failed to fetch stats" }, { status: 500 });
  }
}