import { env } from "cloudflare:workers";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, authLimits, calorieDrafts, dietDays, exerciseWeeks, trainerFileCleanups, trainerProfiles, trainerWorkoutLogs } from "@/db/schema";
import { adminUsername } from "./steady-account";
import { validId } from "./trainer-model";

type Db = ReturnType<typeof getDb>;

export async function pendingTrainerFileCleanup(db: Db) {
  const pending = await db.select({ id: trainerFileCleanups.accountId }).from(trainerFileCleanups).limit(1).get();
  return pending?.id;
}

export async function cleanTrainerFiles(id: string) {
  if (!validId(id)) return false;
  const db = getDb();
  const filter = eq(trainerFileCleanups.accountId, id);
  if (!await db.select({ id: trainerFileCleanups.accountId }).from(trainerFileCleanups).where(filter).get()) return true;
  const bucket = env.BUCKET;
  if (!bucket) return false;
  try {
    // The prefixes cover files from incomplete uploads as well as the indexed photos and CV.
    for (const prefix of [`${id}/`, `workout-photos/${id}/`]) {
      let cursor: string | undefined;
      do {
        const page: R2Objects = await bucket.list({ prefix, cursor });
        if (page.objects.length) await bucket.delete(page.objects.map(object => object.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    }
    await db.delete(trainerFileCleanups).where(filter);
    return true;
  } catch (error) {
    console.error("Steady trainer file cleanup failed", error instanceof Error ? error.name : "Error");
    return false;
  }
}

function trainerForWeek(account: SQL, track: "diet" | "exercise", week: SQL) {
  // The latest version wins, including a return-to-Oppa version with a null definition.
  return sql`(
    SELECT CASE WHEN version.definition IS NOT NULL AND (
      link.ended_at IS NULL OR ${week} < date(link.ended_at / 1000, 'unixepoch', '+8 hours', '+1 day', 'weekday 1')
    ) THEN link.trainer_id END
    FROM trainer_plan_versions AS version
    JOIN trainer_links AS link ON link.id = version.link_id
    WHERE version.account_id = ${account} AND version.track = ${track} AND version.effective_week <= ${week}
    ORDER BY version.effective_week DESC LIMIT 1
  )`;
}

function trainerRemovalStatements(db: Db, id: string, matches: SQL) {
  const students = sql`(SELECT student_id FROM trainer_links WHERE trainer_id = ${id})`;
  const dietWeek = sql`date(${dietDays.date}, '-6 days', 'weekday 1')`;
  const exerciseRecord = (table: typeof exerciseWeeks | typeof trainerWorkoutLogs) => sql`EXISTS (
    SELECT 1 FROM exercise_plans AS plan
    WHERE plan.id = ${table.planId} AND plan.account_id IN ${students}
      AND ${trainerForWeek(sql`plan.account_id`, "exercise", sql`${table.week}`)} = ${id}
  )`;
  return [
    db.delete(dietDays).where(and(matches, sql`${dietDays.accountId} IN ${students}`,
      sql`${trainerForWeek(sql`${dietDays.accountId}`, "diet", dietWeek)} = ${id}`)),
    db.delete(exerciseWeeks).where(and(matches, exerciseRecord(exerciseWeeks))),
    db.delete(trainerWorkoutLogs).where(and(matches, exerciseRecord(trainerWorkoutLogs))),
    db.insert(trainerFileCleanups).select(
      db.select({ accountId: accounts.id }).from(accounts).where(and(eq(accounts.id, id), matches)),
    ).onConflictDoNothing(),
  ] as const;
}

export async function removeSteadyAccount(id: string, username: string, trainer: boolean) {
  if (!validId(id) || !username || username === adminUsername) return null;
  const db = getDb();
  const profile = sql`EXISTS (SELECT 1 FROM ${trainerProfiles} WHERE ${trainerProfiles.accountId} = ${id})`;
  const target = and(eq(accounts.id, id), eq(accounts.username, username), trainer ? profile : sql`NOT ${profile}`)!;
  const matches = sql`EXISTS (SELECT 1 FROM ${accounts} WHERE ${target})`;
  const attempts = db.delete(authLimits).where(and(matches, inArray(authLimits.bucket, [
    `sign-in:username:${username}`, `trainer-invite:account:${id}`, `trainer-image:${id}`, `calorie-estimate:account:${id}`,
  ])));
  const remove = db.delete(accounts).where(target).returning({ id: accounts.id });
  // Delete the assigned-plan check-ins before their trainer link cascades away.
  const draftPhotos = db.insert(trainerFileCleanups).select(
    db.select({ accountId: calorieDrafts.accountId }).from(calorieDrafts).where(and(eq(calorieDrafts.accountId, id), matches)),
  ).onConflictDoNothing();
  const results = await db.batch([attempts, ...(trainer ? trainerRemovalStatements(db, id, matches) : [draftPhotos]), remove]);
  const deleted = results.at(-1);
  if (!Array.isArray(deleted) || !deleted.length) return null;
  return { cleanupComplete: await cleanTrainerFiles(id) };
}
