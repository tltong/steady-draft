import { env } from "cloudflare:workers";
import { and, desc, eq, isNotNull, lte, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { calorieDrafts, calorieReviews, dietPlans, weightEntries } from "@/db/schema";
import { datesOfWeek, planCalendar } from "./diet-calendar";
import {
  calorieProfile, compareCalories, estimateCalories, mealNames, MealEstimateError, type MealPhotos,
} from "./calorie-estimate";
import { readPhotoForm, validPhoto } from "./calorie-photo-upload";
import { cleanExpiredCalorieDrafts, loadDraftPhotos, readCalorieDraft, validSavedMeals } from "./steady-calorie-drafts";
import { isSameOriginJson, limitCalorieEstimate, signedInAccount } from "./steady-account";
import { activeDietCommitment, matchingDietPlan, planJson as json } from "./steady-programme";

type Db = ReturnType<typeof getDb>;
type Review = typeof calorieReviews.$inferSelect;
type ActiveDiet = NonNullable<Awaited<ReturnType<typeof activeDietCommitment>>>;

function reviewData({ week, day, estimate, comparison, finished }: Review) {
  return { week, day, estimate, comparison, finished };
}

export async function readCalorieReviews(db: Db, accountId: string) {
  const rows = await db.select({
    week: calorieReviews.week, day: calorieReviews.day, estimate: calorieReviews.estimate,
    comparison: calorieReviews.comparison,
  }).from(calorieReviews).where(and(eq(calorieReviews.accountId, accountId), isNotNull(calorieReviews.estimate)));
  // Progress displays the results. Meal notes and calculation inputs stay in the student's review.
  return rows.flatMap(({ estimate, ...row }) => {
    if (!estimate) return [];
    const { calories, low, high, calorieComment, nutritionComment } = estimate;
    return [{ ...row, estimate: { calories, low, high, calorieComment, nutritionComment } }];
  });
}

async function reviewStatus(db: Db, account: NonNullable<Awaited<ReturnType<typeof signedInAccount>>>, now: Date, start: string) {
  const { monday, today } = planCalendar(now);
  const [review, saved, weight] = await Promise.all([
    db.select().from(calorieReviews).where(and(eq(calorieReviews.accountId, account.id), eq(calorieReviews.week, monday))).get(),
    db.select({ profile: calorieReviews.profile, at: calorieReviews.profileSavedAt }).from(calorieReviews)
      .where(and(eq(calorieReviews.accountId, account.id), isNotNull(calorieReviews.profileSavedAt)))
      .orderBy(desc(calorieReviews.profileSavedAt)).get(),
    db.select({ grams: weightEntries.grams, at: weightEntries.updatedAt }).from(weightEntries)
      .where(eq(weightEntries.accountId, account.id))
      .orderBy(sql`${weightEntries.period} = 'start'`, desc(weightEntries.period)).get(),
  ]);
  await cleanExpiredCalorieDrafts(db, monday);
  const profile = {
    ...saved?.profile,
    weight: weight && (!saved?.at || weight.at > saved.at) ? weight.grams / 1000 : saved?.profile?.weight,
  };
  return json({
    days: datesOfWeek(monday).filter(day => day >= start && day <= today), available: Boolean(env.OPENAI_API_KEY), profile,
    review: review?.estimate ? reviewData(review) : null,
    draft: await readCalorieDraft(db, account.id, monday, Boolean(review?.estimate)),
    pending: Boolean(review?.claimExpiresAt && review.claimExpiresAt > now.getTime()),
    team: account.coachLinked ? null : account.coachTeam,
  });
}

async function startReview(db: Db, request: Request, accountId: string, now: Date, diet: ActiveDiet) {
  const { monday, today } = planCalendar(now);
  const form = await readPhotoForm(request);
  if (!form) return json({ error: "The photos couldn’t be read. Try smaller JPG, PNG or WebP images." }, 400);
  const day = form.get("day");
  if (typeof day !== "string" || day < diet.start || day > today || !datesOfWeek(monday).includes(day)) {
    return json({ error: "Choose a day that has already arrived this week." }, 400);
  }
  const note = form.get("note");
  if (typeof note !== "string" || note.length > 900) return json({ error: "Keep your notes to 900 characters." }, 400);

  const groups: MealPhotos[] = [];
  for (const meal of mealNames) {
    const photos = form.getAll(meal);
    const skipped = form.get(meal + "-skipped") === "true";
    if (photos.length > 3 || skipped === Boolean(photos.length)) {
      return json({ error: "Add one to three photos or mark the meal as skipped." }, 400);
    }
    const files: File[] = [];
    for (const photo of photos) {
      if (typeof photo === "string" || !await validPhoto(photo)) {
        return json({ error: "Use JPG, PNG or WebP photos." }, 400);
      }
      files.push(photo);
    }
    groups.push({ meal, photos: files });
  }
  if (groups.every(group => !group.photos.length)) return json({ error: "Add at least one food photo." }, 400);
  return estimateReview(db, request, accountId, monday, day, diet.revision, note, async () => groups);
}

async function estimateReview(db: Db, request: Request, accountId: string, monday: string, day: string,
  dietRevision: string, legacyNote: string, loadGroups: () => Promise<MealPhotos[]>, draftRevision?: string) {
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) return json({ error: "Calorie estimation is temporarily unavailable." }, 503);
  const time = Date.now();
  const claim = crypto.randomUUID();
  const key = and(eq(calorieReviews.accountId, accountId), eq(calorieReviews.week, monday));
  const validDraft = draftRevision ? sql`EXISTS (
    SELECT 1 FROM ${calorieDrafts} WHERE account_id = ${accountId} AND week = ${monday} AND revision = ${draftRevision}
  )` : sql`1`;
  const reserved = await db.get(sql`
    INSERT INTO ${calorieReviews} (account_id, week, day, claim, claim_expires_at)
    SELECT ${accountId}, ${monday}, ${day}, ${claim}, ${time + 2 * 60_000}
    WHERE ${validDraft}
      AND EXISTS (SELECT 1 FROM ${dietPlans} WHERE ${matchingDietPlan(accountId, dietRevision)})
    ON CONFLICT(account_id, week) DO UPDATE SET day = excluded.day, claim = excluded.claim, claim_expires_at = excluded.claim_expires_at
    WHERE calorie_reviews.estimate IS NULL AND calorie_reviews.claim_expires_at <= ${time}
    RETURNING claim
  `);
  if (!reserved) return json({ error: "The draft changed or this week’s review is already saved or being estimated." }, 409);

  const held = and(key, eq(calorieReviews.claim, claim));
  let completed = false;
  try {
    const blocked = await limitCalorieEstimate(request, accountId);
    if (blocked) return blocked;
    const estimate = await estimateCalories(apiKey, await loadGroups(), legacyNote.trim());
    const [saved] = await db.update(calorieReviews).set({ estimate, claim: null, claimExpiresAt: null })
      .where(held).returning();
    completed = Boolean(saved);
    if (saved) await readCalorieDraft(db, accountId, monday, true).catch(() => {});
    return saved ? json({ review: reviewData(saved) }, 201)
      : json({ error: "The review changed while the photos were being estimated. Reopen the review to check." }, 409);
  } catch (error) {
    if (error instanceof MealEstimateError) return json({ error: error.message }, 422);
    console.error("Steady calorie estimate failed", error instanceof Error ? error.name : "Error");
    return json({ error: "The photos couldn’t be estimated right now. Please try again." }, 503);
  } finally {
    if (!completed) await db.delete(calorieReviews).where(held);
  }
}

type ReviewChange = { action?: unknown; revision?: unknown; week?: unknown; profile?: unknown };

async function estimateSavedDraft(db: Db, request: Request, accountId: string, changes: ReviewChange, now: Date, diet: ActiveDiet) {
  const { monday } = planCalendar(now);
  const draft = await readCalorieDraft(db, accountId, monday);
  if (!draft || draft.revision !== changes.revision) {
    return json({ error: "The draft changed. Reopen the review and try again." }, 409);
  }
  if (draft.day < diet.start) return json({ error: "Choose a day on or after your Diet plan starts." }, 400);
  if (!validSavedMeals(draft)) {
    return json({ error: "Add at least one photo and mark meals without photos as skipped." }, 400);
  }
  return estimateReview(db, request, accountId, monday, draft.day, diet.revision, draft.note,
    () => loadDraftPhotos(accountId, draft), draft.revision);
}

async function finishReview(db: Db, accountId: string, changes: ReviewChange, now: Date) {
  if (typeof changes.week !== "string") return json({ error: "Choose this week’s review." }, 400);
  // A submitted result can still be finished if it crosses midnight during the wizard.
  const { monday } = planCalendar(now);
  const key = and(eq(calorieReviews.accountId, accountId), eq(calorieReviews.week, changes.week),
    lte(calorieReviews.week, monday), isNotNull(calorieReviews.estimate));
  const review = await db.select().from(calorieReviews).where(key).get();
  if (!review?.estimate) return json({ error: "Estimate your meals first." }, 404);
  if (review.finished) return json({ review: reviewData(review) });

  const values: Partial<Review> = { finished: true };
  if (changes.profile !== null) {
    const profile = calorieProfile.safeParse(changes.profile);
    if (!profile.success) return json({ error: "Check your age, height, weight, sex and activity level." }, 400);
    const comparison = compareCalories(review.estimate, profile.data);
    if (comparison.maintenance < 800) {
      return json({ error: "Please double-check your height, weight and age." }, 400);
    }
    Object.assign(values, { profile: profile.data, profileSavedAt: now.getTime(), comparison });
  }
  const [saved] = await db.update(calorieReviews).set(values)
    .where(and(key, eq(calorieReviews.finished, false))).returning();
  if (saved) return json({ review: reviewData(saved) });
  const latest = await db.select().from(calorieReviews).where(key).get();
  return latest ? json({ review: reviewData(latest) }) : json({ error: "This review is unavailable." }, 404);
}

export async function calorieReviewResponse(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer) return json({ error: "Sign in to your user account." }, 401);
    const db = getDb();
    const now = new Date();
    if (request.method !== "GET" && request.headers.get("origin") !== new URL(request.url).origin) {
      return json({ error: "Open your dashboard and try again." }, 403);
    }
    const diet = await activeDietCommitment(db, account.id, now);
    if (!diet) return json({ error: "Weekly calorie review opens when your Diet plan starts." }, 403);
    if (request.method === "GET") return await reviewStatus(db, account, now, diet.start);
    if (request.headers.get("content-type")?.startsWith("multipart/form-data;")) {
      return await startReview(db, request, account.id, now, diet);
    }
    if (Number(request.headers.get("content-length")) > 2048) return json({ error: "Request is too large." }, 413);
    if (!isSameOriginJson(request)) return json({ error: "Open your dashboard and try again." }, 403);
    const raw = await request.text();
    if (raw.length > 2048) return json({ error: "Request is too large." }, 413);
    const changes = await new Response(raw).json<ReviewChange>().catch(() => null);
    if (!changes) return json({ error: "We couldn’t read this review." }, 400);
    return await (changes.action === "estimate" ? estimateSavedDraft(db, request, account.id, changes, now, diet)
      : finishReview(db, account.id, changes, now));
  } catch (error) {
    console.error("Steady calorie review failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t open or save your calorie review. Please try again." }, 503);
  }
}
