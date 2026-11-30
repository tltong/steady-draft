import { and, eq, exists, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, dietDays, dietPlans, exercisePlans, exerciseWeeks, trainerLinks, trainerPlans } from "@/db/schema";
import { isPlanMonday, malaysiaDate, planCalendar } from "./diet-calendar";

import { effectiveCoachPlan, planVersions, versionAt, type PlanVersion } from "./steady-timeline";

type Database = ReturnType<typeof getDb>;
type Commitment = "diet" | "exercise";
type ProgrammeChange = { action?: unknown; date?: unknown; revision?: unknown };

export function planJson(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function matchingDietPlan(accountId: string, revision: string) {
  return and(
    eq(dietPlans.accountId, accountId),
    eq(sql<string>`coalesce(${dietPlans.revision}, ${dietPlans.startDate})`, revision),
  );
}

export async function readCommitments(db: Database, accountId: string) {
  const [[diet], [exercise]] = await db.batch([
    db.select({ start: dietPlans.startDate, revision: dietPlans.revision })
      .from(dietPlans).where(eq(dietPlans.accountId, accountId)).limit(1),
    db.select().from(exercisePlans).where(eq(exercisePlans.accountId, accountId)).limit(1),
  ]);
  return { diet: diet && { start: diet.start, revision: diet.revision ?? diet.start }, exercise };
}

export function activeTrainerLink(db: Database, studentId: string, trainerId?: string) {
  return db.select().from(trainerLinks).where(and(eq(trainerLinks.studentId, studentId),
    isNull(trainerLinks.endedAt), trainerId ? eq(trainerLinks.trainerId, trainerId) : undefined)).get();
}

type Gate = { state: "waiting" } | { state: "paused" | "coach-scheduled"; start: string; planName: string | null };
type Link = Awaited<ReturnType<typeof activeTrainerLink>>;

function coachGate(versions: PlanVersion[], link: Link, start: string | undefined, monday: string, firstMonday: string): Gate | null {
  if (!link || effectiveCoachPlan(versionAt(versions, monday), monday)) return null;
  const upcoming = versionAt(versions, firstMonday);
  const hasStartedDefault = Boolean(start && start <= malaysiaDate(new Date(link.startedAt)));
  if (upcoming?.week === firstMonday && upcoming.linkId === link.id && upcoming.definition) {
    return { state: hasStartedDefault ? "paused" : "coach-scheduled", start: upcoming.week, planName: upcoming.planName };
  }
  return hasStartedDefault ? null : { state: "waiting" };
}

async function ensureCoachStart(db: Database, accountId: string, track: Commitment, version: PlanVersion) {
  const table = track === "diet" ? dietPlans : exercisePlans;
  const revision = crypto.randomUUID();
  const columns = track === "diet" ? sql`account_id, start_date, revision` : sql`account_id, start_date, id`;
  const hasCheckIns = track === "diet" ? sql`EXISTS (SELECT 1 FROM ${dietDays} WHERE account_id = ${accountId})`
    : sql`EXISTS (SELECT 1 FROM ${exerciseWeeks} WHERE plan_id = exercise_plans.id)`;
  await db.run(sql`
    INSERT INTO ${table} (${columns})
    SELECT ${accountId}, ${version.week}, ${revision} WHERE EXISTS (
      SELECT 1 FROM ${trainerPlans} WHERE account_id = ${accountId} AND track = ${track}
        AND revision = ${version.revision} AND definition IS NOT NULL
    )
    ON CONFLICT (account_id) DO UPDATE SET start_date = excluded.start_date
    WHERE start_date > ${malaysiaDate(new Date(version.linkedAt))}
      AND start_date <> excluded.start_date AND NOT ${hasCheckIns}
  `);
}

function firstCoachWeek(versions: PlanVersion[], monday: string) {
  const current = effectiveCoachPlan(versionAt(versions, monday), monday);
  return current && versions.find(version => version.linkId === current.linkId &&
    version.week <= monday && effectiveCoachPlan(version, version.week));
}

export async function programmeCommitments(db: Database, accountId: string, now: Date) {
  const { today, monday, firstMonday } = planCalendar(now);
  const [initial, link, dietVersions, exerciseVersions] = await Promise.all([
    readCommitments(db, accountId), activeTrainerLink(db, accountId),
    planVersions(db, accountId, "diet", firstMonday), planVersions(db, accountId, "exercise", firstMonday),
  ]);
  let plans = initial;
  const dietVersion = firstCoachWeek(dietVersions, monday);
  const exerciseVersion = firstCoachWeek(exerciseVersions, monday);
  const needsStart = (start: string | undefined, version: PlanVersion) => !start ||
    (start !== version.week && start > malaysiaDate(new Date(version.linkedAt)));
  const starts = [];
  if (dietVersion && needsStart(plans.diet?.start, dietVersion)) starts.push(ensureCoachStart(db, accountId, "diet", dietVersion));
  if (exerciseVersion && needsStart(plans.exercise?.startDate, exerciseVersion)) starts.push(ensureCoachStart(db, accountId, "exercise", exerciseVersion));
  if (starts.length) {
    await Promise.all(starts);
    plans = await readCommitments(db, accountId);
  }
  if (!link && !effectiveCoachPlan(versionAt(dietVersions, monday), monday) &&
      !effectiveCoachPlan(versionAt(exerciseVersions, monday), monday) && Boolean(plans.diet) !== Boolean(plans.exercise)) {
    // Restore the shared default programme for accounts with only one start date.
    const revision = crypto.randomUUID();
    const missingDiet = !plans.diet;
    const target = missingDiet ? dietPlans : exercisePlans;
    const source = missingDiet ? exercisePlans : dietPlans;
    const id = sql.identifier(missingDiet ? "revision" : "id");
    await db.run(sql`
      INSERT INTO ${target} (account_id, start_date, ${id})
      SELECT account_id, CASE WHEN start_date >= ${today} THEN start_date ELSE ${firstMonday} END, ${revision}
      FROM ${source} WHERE account_id = ${accountId} AND NOT ${linkedStudent(accountId)}
      ON CONFLICT (account_id) DO NOTHING
    `);
    plans = await readCommitments(db, accountId);
  }
  return { ...plans, linked: Boolean(link),
    gates: {
      diet: coachGate(dietVersions, link, plans.diet?.start, monday, firstMonday),
      exercise: coachGate(exerciseVersions, link, plans.exercise?.startDate, monday, firstMonday),
    },
  };
}

export async function activeDietCommitment(db: Database, accountId: string, now: Date) {
  const { diet, gates } = await programmeCommitments(db, accountId, now);
  return diet && !gates.diet && diet.start <= malaysiaDate(now) ? diet : null;
}

function linkedStudent(accountId: string) {
  return sql`EXISTS (SELECT 1 FROM ${trainerLinks} WHERE student_id = ${accountId} AND ended_at IS NULL)`;
}

export function defaultTrackingAvailable(accountId: string, track: Commitment, nextMonday: string) {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${trainerPlans} JOIN ${trainerLinks} ON trainer_links.id = trainer_plan_versions.link_id
    WHERE trainer_plan_versions.account_id = ${accountId} AND track = ${track} AND effective_week = ${nextMonday}
      AND definition IS NOT NULL AND ended_at IS NULL
  )`;
}

async function resetProgramme(db: Database, accountId: string, commitment: Commitment, revision: string) {
  if (commitment === "diet") {
    const match = matchingDietPlan(accountId, revision);
    const [, removed] = await db.batch([
      db.delete(exercisePlans).where(and(
        eq(exercisePlans.accountId, accountId),
        exists(db.select({ id: dietPlans.accountId }).from(dietPlans).where(match)),
      )),
      db.delete(dietPlans).where(match).returning({ id: dietPlans.accountId }),
    ]);
    return removed.length > 0;
  }

  const match = and(eq(exercisePlans.accountId, accountId), eq(exercisePlans.id, revision));
  const [, removed] = await db.batch([
    db.delete(dietPlans).where(and(
      eq(dietPlans.accountId, accountId),
      exists(db.select({ id: exercisePlans.id }).from(exercisePlans).where(match)),
    )),
    db.delete(exercisePlans).where(match).returning({ id: exercisePlans.id }),
  ]);
  return removed.length > 0;
}

export async function programmeAction(
  db: Database, accountId: string, commitment: Commitment,
  change: ProgrammeChange | null, now: Date, readCurrent: () => Promise<object>,
) {
  if (change?.action === "reset") {
    return planJson({ error: "Reload the page before resetting your combined plan." }, 400);
  }
  if (change?.action !== "start" && change?.action !== "reset-plan") return null;

  const { firstMonday } = planCalendar(now);
  if (change.action === "start") {
    if (!isPlanMonday(change.date, firstMonday)) return planJson({ error: "Choose an upcoming Monday." }, 400);
    const { diet, exercise, linked } = await programmeCommitments(db, accountId, now);
    if (linked) return planJson({ error: "Your coach sets your plan start dates." }, 409);
    if (!diet && !exercise) {
      const revision = crypto.randomUUID();
      const selection = and(eq(accounts.id, accountId), sql`NOT ${linkedStudent(accountId)}`);
      const startDate = sql<string>`${change.date}`.as("start_date");
      await db.batch([
        db.insert(dietPlans).select(db.select({
          accountId: accounts.id, startDate, revision: sql<string>`${revision}`.as("revision"),
        }).from(accounts).where(selection)).onConflictDoNothing(),
        db.insert(exercisePlans).select(db.select({
          id: sql<string>`${revision}`.as("id"), accountId: accounts.id, startDate,
        }).from(accounts).where(selection)).onConflictDoNothing(),
      ]);
    }
    return planJson(await readCurrent());
  }

  if (typeof change.revision !== "string") return planJson({ error: "Reload your plan and try again." }, 400);
  if (!await resetProgramme(db, accountId, commitment, change.revision)) {
    const { diet, exercise } = await readCommitments(db, accountId);
    if (diet || exercise) return planJson({ error: "Your plan has changed. Review it before resetting." }, 409);
  }
  return planJson(await readCurrent());
}
