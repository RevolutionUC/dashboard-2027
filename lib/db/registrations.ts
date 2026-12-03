import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "./index";
import type { Database } from "./types";

// Columns the stats page needs from the registration form's table. Add to this list if a new stat needs one.
const COLUMNS =
  "created_at,school,major,gender,ethnicity,level_of_study,country,tshirt_size,num_hacks,food_preferences,food_allergy,graduation_year,resume_url";

let client: SupabaseClient<Database> | null = null;

// Client for the WEBSITE's Supabase project (where the registration form saves).
// Its key has full access, so this file only exports the one read-only function below.
function getRegistrationsDb(): SupabaseClient<Database> {
  const url = process.env.WEBSITE_SUPABASE_URL;
  const key = process.env.WEBSITE_SUPABASE_SECRET_KEY;
  if (!url || !key) {
    throw new Error("WEBSITE_SUPABASE_URL and WEBSITE_SUPABASE_SECRET_KEY must be configured");
  }
  if (!client) {
    client = createClient<Database>(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

/** READ ONLY: returns the registration rows (only the columns above). Never add writes here. */
export async function fetchRegistrationRows() {
  const db = getRegistrationsDb();
  return fetchAll(() => db.from("registrations_2027").select(COLUMNS).order("id"));
}