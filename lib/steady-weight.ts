import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { dietPlans, exercisePlans, weightEntries } from "@/db/schema";
import { isPlanMonday, planCalendar } from "./diet-calendar";
import { isSameOriginJson, signedInAccount } from "./steady-account";
import { planJson as json, programmeCommitments } from "./steady-programme";

export function readWeight(accountId: string) {
  return getDb().select({ period: weightEntries.period, grams: weightEntries.grams })
    .from(weightEntries).where(eq(weightEntries.accountId, accountId)).orderBy(asc(weightEntries.period));
}

export async function weightResponse(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer) return json({ error: "Sign in to your user account." }, 401);
    const db = getDb();
    const planStart = sql`(SELECT MIN(start_date) FROM (
      SELECT start_date FROM ${dietPlans} WHERE account_id = ${account.id}
      UNION ALL
      SELECT start_date FROM ${exercisePlans} WHERE account_id = ${account.id}
    ))`;
    const now = new Date();
    const { monday } = planCalendar(now);
    const { diet, exercise, gates } = await programmeCommitments(db, account.id, now);
    const firstWeek = [
      gates.diet && gates.diet.state !== "paused" ? undefined : diet?.start,
      gates.exercise && gates.exercise.state !== "paused" ? undefined : exercise?.startDate,
    ].filter((start): start is string => Boolean(start)).sort()[0] ?? null;
    const latestWeek = firstWeek && firstWeek <= monday ? monday : null;
    if (request.method === "GET") return json({ firstWeek, latestWeek, entries: await readWeight(account.id) });
    if (!isSameOriginJson(request)) return json({ error: "Open your dashboard and try again." }, 403);
    const raw = await request.text();
    if (raw.length > 512) return json({ error: "Request is too large." }, 413);
    const change = await new Response(raw).json<{ period?: unknown; weight?: unknown }>().catch(() => null);
    const period = change?.period;
    if (period !== "start" && (!firstWeek || !latestWeek || !isPlanMonday(period, firstWeek) || period > latestWeek)) {
      return json({ error: "Choose a Monday between your plan start and this week." }, 400);
    }
    const value = change?.weight;
    if (value === null) {
      await db.delete(weightEntries).where(and(eq(weightEntries.accountId, account.id), eq(weightEntries.period, period)));
    } else {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 1000) {
        return json({ error: "Enter a weight in kilograms." }, 400);
      }
      const grams = Math.round(value * 1000);
      const updatedAt = Date.now();
      const saved = await db.get(sql`
        INSERT INTO ${weightEntries} (account_id, period, grams, updated_at)
        SELECT ${account.id}, ${period}, ${grams}, ${updatedAt}
        WHERE ${period} = 'start' OR ${period} >= ${planStart}
        ON CONFLICT (account_id, period) DO UPDATE SET grams = excluded.grams, updated_at = excluded.updated_at
        RETURNING period
      `);
      if (!saved) return json({ error: "Your plan start date changed. Reopen Weight and try again." }, 409);
    }
    return json({ firstWeek, latestWeek, entries: await readWeight(account.id) });
  } catch (error) {
    console.error("Steady weight request failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t open or save your weight. Please try again." }, 503);
  }
}
