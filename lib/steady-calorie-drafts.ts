import { env } from "cloudflare:workers";
import { and, eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { calorieDrafts, calorieReviews, dietPlans } from "@/db/schema";
import { datesOfWeek, planCalendar } from "./diet-calendar";
import { mealNames, type Meal, type MealPhotos } from "./calorie-estimate";
import { readPhotoForm, validPhoto } from "./calorie-photo-upload";
import { signedInAccount } from "./steady-account";
import { activeDietCommitment, matchingDietPlan, planJson as json } from "./steady-programme";

type Db = ReturnType<typeof getDb>;
type Draft = typeof calorieDrafts.$inferSelect;
export type CalorieDraftMeals = Record<Meal, { ids: string[]; skipped: boolean; note?: string }>;
const mealMetadata = z.object({ ids: z.array(z.string().uuid()).max(3), skipped: z.boolean(), note: z.string().max(900).optional() });
const metadata = z.object({
  day: z.string(),
  note: z.string().max(900).optional(),
  revision: z.string().uuid().nullable(),
  meals: z.object({ breakfast: mealMetadata, lunch: mealMetadata, dinner: mealMetadata, snacks: mealMetadata }),
});
const photoKey = (account: string, week: string, id: string) => `${account}/food-draft/${week}/${id}`;
const photoKeys = (draft: Draft) => Object.values(draft.meals).flatMap(meal =>
  meal.ids.map(id => photoKey(draft.accountId, draft.week, id)));

const selectDraft = (db: Db, accountId: string) =>
  db.select().from(calorieDrafts).where(eq(calorieDrafts.accountId, accountId)).get();

function draftData({ week, day, note, meals, revision }: Draft) {
  return { week, day, note, meals, revision };
}

async function removePhotos(keys: string[]) {
  if (keys.length) await env.BUCKET?.delete(keys);
}

async function removeDraft(db: Db, draft: Draft) {
  try {
    await removePhotos(photoKeys(draft));
    await db.delete(calorieDrafts).where(and(eq(calorieDrafts.accountId, draft.accountId), eq(calorieDrafts.revision, draft.revision)));
  } catch (error) {
    console.error("Steady food draft cleanup failed", error instanceof Error ? error.name : "Error");
  }
}

export async function readCalorieDraft(db: Db, accountId: string, week: string, hasEstimate = false) {
  const draft = await selectDraft(db, accountId);
  if (!draft || draft.week > week) return null;
  if (draft.week !== week || hasEstimate) {
    const active = await db.get(sql`SELECT 1 FROM ${calorieReviews} WHERE account_id = ${accountId}
      AND week = ${draft.week} AND claim_expires_at > ${Date.now()}`);
    if (!active) await removeDraft(db, draft);
    return null;
  }
  return draftData(draft);
}

export async function cleanExpiredCalorieDrafts(db: Db, week: string) {
  const old = await db.select().from(calorieDrafts).where(and(lt(calorieDrafts.week, week),
    sql`NOT EXISTS (SELECT 1 FROM ${calorieReviews} WHERE account_id = calorie_drafts.account_id
      AND week = calorie_drafts.week AND claim_expires_at > ${Date.now()})`)).limit(2);
  await Promise.all(old.map(draft => removeDraft(db, draft)));
}

export function validSavedMeals(draft: NonNullable<Awaited<ReturnType<typeof readCalorieDraft>>>) {
  const meals = Object.values(draft.meals);
  return meals.every(meal => meal.skipped || meal.ids.length) && meals.some(meal => meal.ids.length);
}

export async function loadDraftPhotos(accountId: string, draft: NonNullable<Awaited<ReturnType<typeof readCalorieDraft>>>) {
  const groups: MealPhotos[] = [];
  for (const meal of mealNames) {
    const photos = [];
    for (const id of draft.meals[meal].ids) {
      const photo = await env.BUCKET?.get(photoKey(accountId, draft.week, id));
      if (!photo) throw new Error("Draft photo unavailable");
      photos.push(new File([await photo.arrayBuffer()], meal, { type: photo.httpMetadata?.contentType }));
    }
    groups.push({ meal, photos, note: draft.meals[meal].note });
  }
  return groups;
}

async function saveDraft(db: Db, request: Request, accountId: string, now: Date) {
  if (!env.BUCKET) return json({ error: "Photo saving is temporarily unavailable." }, 503);
  const diet = await activeDietCommitment(db, accountId, now);
  if (!diet) return json({ error: "Weekly calorie review opens when your Diet plan starts." }, 403);
  const { monday, today } = planCalendar(now);
  const form = await readPhotoForm(request);
  const payload = form?.get("draft");
  const input = typeof payload === "string" && payload.length <= 32_000
    ? await new Response(payload).json().catch(() => null) : null;
  const parsed = metadata.safeParse(input);
  if (!form || !parsed.success) return json({ error: "We couldn’t read this draft. Check the photos and notes." }, 400);
  const { day, revision, meals } = parsed.data;
  if (day < diet.start || day > today || !datesOfWeek(monday).includes(day)) {
    return json({ error: "Choose a day that has already arrived this week." }, 400);
  }
  const existing = await selectDraft(db, accountId);
  const current = existing?.week === monday ? existing : null;
  if ((existing && !current) || (current?.revision ?? null) !== revision) {
    return json({ error: "The draft changed. Reopen the review and try again." }, 409);
  }
  const note = parsed.data.note ?? current?.note ?? "";
  const uploaded: Array<{ key: string; photo: File }> = [];
  const nextMeals: CalorieDraftMeals = { ...meals };
  for (const meal of mealNames) {
    const { ids, skipped } = meals[meal];
    const files = form.getAll(meal);
    if (ids.length + files.length > 3 || skipped && (ids.length || files.length) ||
        new Set(ids).size !== ids.length || ids.some(id => !current?.meals[meal].ids.includes(id))) {
      return json({ error: "Keep up to three photos per meal, or mark it as skipped." }, 400);
    }
    const nextIds = [...ids];
    for (const photo of files) {
      if (typeof photo === "string" || !await validPhoto(photo)) return json({ error: "Use JPG, PNG or WebP photos." }, 400);
      const id = crypto.randomUUID();
      nextIds.push(id);
      uploaded.push({ key: photoKey(accountId, monday, id), photo });
    }
    nextMeals[meal] = {
      ids: nextIds, skipped, note: meals[meal].note?.trim() ?? current?.meals[meal].note,
    };
  }

  const updated = { accountId, week: monday, day, note, meals: nextMeals, revision: crypto.randomUUID() };
  let saved = false;
  try {
    for (const { key, photo } of uploaded) await env.BUCKET.put(key, photo, { httpMetadata: { contentType: photo.type } });
    const row = await db.get(sql`
      INSERT INTO ${calorieDrafts} (account_id, week, day, note, meals, revision)
      SELECT ${accountId}, ${monday}, ${day}, ${note}, ${JSON.stringify(nextMeals)}, ${updated.revision}
      WHERE NOT EXISTS (SELECT 1 FROM ${calorieReviews} WHERE account_id = ${accountId} AND week = ${monday}
        AND (estimate IS NOT NULL OR claim_expires_at > ${Date.now()}))
      AND EXISTS (SELECT 1 FROM ${dietPlans} WHERE ${matchingDietPlan(accountId, diet.revision)})
      AND (${revision} IS NULL OR EXISTS (
        SELECT 1 FROM ${calorieDrafts} WHERE account_id = ${accountId} AND week = ${monday} AND revision = ${revision}
      ))
      ON CONFLICT(account_id) DO UPDATE SET day = excluded.day, note = excluded.note, meals = excluded.meals, revision = excluded.revision
      WHERE calorie_drafts.week = excluded.week AND calorie_drafts.revision = ${revision}
      RETURNING revision
    `);
    if (!row) return json({ error: "The draft changed or this week’s estimate is already under way." }, 409);
    saved = true;
    if (current) {
      const retained = new Set(photoKeys(updated));
      await removePhotos(photoKeys(current).filter(key => !retained.has(key))).catch(() => {});
    }
    return json({ draft: draftData(updated) });
  } finally {
    if (!saved) await removePhotos(uploaded.map(file => file.key)).catch(() => {});
  }
}

async function showPhoto(db: Db, accountId: string, id: string) {
  const draft = await selectDraft(db, accountId);
  const { monday } = planCalendar(new Date());
  if (!draft || draft.week !== monday || !Object.values(draft.meals).some(meal => meal.ids.includes(id))) {
    return json({ error: "Photo unavailable." }, 404);
  }
  const photo = await env.BUCKET?.get(photoKey(accountId, monday, id));
  if (!photo) return json({ error: "Photo unavailable." }, 404);
  const headers = new Headers({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
  photo.writeHttpMetadata(headers);
  return new Response(photo.body, { headers });
}

export async function calorieDraftResponse(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer) return json({ error: "Sign in to your user account." }, 401);
    const url = new URL(request.url);
    const db = getDb();
    if (request.method === "GET") return await showPhoto(db, account.id, url.searchParams.get("photo") ?? "");
    if (request.headers.get("origin") !== url.origin) return json({ error: "Open your dashboard and try again." }, 403);
    return await saveDraft(db, request, account.id, new Date());
  } catch (error) {
    console.error("Steady food draft failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t save your food draft. Please try again." }, 503);
  }
}
