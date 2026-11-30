import { env } from "cloudflare:workers";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { getDb } from "@/db";
import { trainerDietPlans, trainerExerciseTemplates, trainerLinks, trainerPlans, trainerProfiles, trainerWorkoutPhotos } from "@/db/schema";
import { planCalendar } from "./diet-calendar";
import { exerciseWorkoutsForEditor, requiredStepDays } from "./exercise-goals";
import { dietLevelsByWeek, exerciseGoalsByWeek } from "./steady-levels";
import { planJson as json } from "./steady-programme";
import { readTrainerLevels, validId, workoutObjectKey, type TrainerDietLevel, type TrainerExerciseLevel, type TrainerTrack } from "./trainer-model";

type Db = ReturnType<typeof getDb>;
type PlanForm = { plan?: unknown; name?: unknown; levels?: unknown; revision?: unknown };
const unavailable = { error: "Saved plan unavailable." };
const changed = { error: "This plan changed in another tab. Reload it and try again." };
export const exercisePlanError = "Step goals need 1–7 goal days per week. Cardio workouts need minutes. Strength training workouts need reps and sets.";

function library(track: TrainerTrack) {
  return track === "diet" ? trainerDietPlans : trainerExerciseTemplates;
}

export async function defaultCoachDiet(db: Db, week: string): Promise<TrainerDietLevel[]> {
  const atWeek = await dietLevelsByWeek(db, week);
  return atWeek(week).levels.map(rules => ({
    id: crypto.randomUUID(), threshold: 80, rules: rules.map(({ text }) => ({ code: crypto.randomUUID(), text })),
  }));
}

export async function defaultCoachExercise(db: Db, week: string): Promise<TrainerExerciseLevel[]> {
  const atWeek = await exerciseGoalsByWeek(db, week);
  return atWeek(week).levels.map(level => ({
    id: crypto.randomUUID(), steps: level.steps, stepDays: requiredStepDays(level), walkMinutes: 0, walkTarget: 80,
    workouts: exerciseWorkoutsForEditor(level).map(workout => ({ ...workout, id: crypto.randomUUID() })),
  }));
}

async function createLibraryPlan(
  db: Db, trainerId: string, track: TrainerTrack, name: string, definition: string, photoIds: string[] = [],
) {
  const id = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const plan = db.insert(library(track)).values({ id, trainerId, name, definition, revision });
  if (photoIds.length) {
    const photos = photoIds.map(id => ({ id, trainerId }));
    const inserts = [];
    // Keep each photo insert within D1's limit for bound parameters.
    for (let offset = 0; offset < photos.length; offset += 40) {
      inserts.push(db.insert(trainerWorkoutPhotos).values(photos.slice(offset, offset + 40)));
    }
    await db.batch([plan, ...inserts]);
  } else {
    await plan;
  }
  return { id, revision };
}

export async function adoptDefaultPlan(db: Db, trainerId: string, track: TrainerTrack, week: string) {
  const name = `Default ${track} plan`;
  async function saveDefault(levels: TrainerDietLevel[] | TrainerExerciseLevel[], photoIds?: string[]) {
    const saved = await createLibraryPlan(db, trainerId, track, name, JSON.stringify(levels), photoIds);
    return json({ ...saved, name, levels }, 201);
  }
  if (track === "diet") return saveDefault(await defaultCoachDiet(db, week));

  const levels = await defaultCoachExercise(db, week);
  const workouts = levels.flatMap(level => level.workouts);
  const ids = [...new Set(workouts.flatMap(workout => workout.photos ?? []))];
  if (!ids.length) return saveDefault(levels);

  const bucket = env.BUCKET;
  if (!bucket) return json({ error: "Couldn’t copy the default workout photos. Try again." }, 503);
  const copies = new Map<string, string>();
  try {
    for (const id of ids) {
      const original = await bucket.get(workoutObjectKey("oppa", id));
      if (!original) continue;
      const copy = crypto.randomUUID();
      await bucket.put(workoutObjectKey(trainerId, copy), original.body, { httpMetadata: original.httpMetadata });
      copies.set(id, copy);
    }
    for (const workout of workouts) {
      const photos = (workout.photos ?? []).flatMap(id => copies.get(id) ?? []);
      workout.photos = photos.length ? photos : undefined;
    }

    return await saveDefault(levels, [...copies.values()]);
  } catch (error) {
    if (copies.size) await bucket.delete([...copies.values()].map(id => workoutObjectKey(trainerId, id))).catch(() => undefined);
    throw error;
  }
}

export async function importLegacyDietPlan(db: Db, trainerId: string) {
  const profile = await db.select({ definition: trainerProfiles.dietTemplate }).from(trainerProfiles)
    .where(eq(trainerProfiles.accountId, trainerId)).get();
  if (!profile?.definition) return;
  await db.batch([
    db.insert(trainerDietPlans).select(db.select({
      id: trainerProfiles.accountId,
      trainerId: trainerProfiles.accountId,
      name: sql<string>`'My diet plan'`.as("name"),
      definition: sql<string>`${trainerProfiles.dietTemplate}`.as("definition"),
      revision: sql<string>`${crypto.randomUUID()}`.as("revision"),
    }).from(trainerProfiles).where(and(eq(trainerProfiles.accountId, trainerId), isNotNull(trainerProfiles.dietTemplate))))
      .onConflictDoNothing(),
    db.update(trainerProfiles).set({ dietTemplate: null }).where(eq(trainerProfiles.accountId, trainerId)),
  ]);
}

export function listSavedPlans(db: Db, trainerId: string, track: TrainerTrack) {
  const table = library(track);
  return db.select({ id: table.id, name: table.name }).from(table).where(eq(table.trainerId, trainerId))
    .orderBy(asc(table.name), asc(table.id));
}

export async function coachPlanLibrary(db: Db, trainerId: string, track: TrainerTrack) {
  const table = library(track);
  const plans = await db.select({
    id: table.id, name: table.name, revision: table.revision,
    levelIds: sql<string>`(SELECT json_group_array(json_extract(value, '$.id')) FROM json_each(${table.definition}))`,
  }).from(table).where(eq(table.trainerId, trainerId)).orderBy(asc(table.name), asc(table.id));
  return plans.map(plan => ({ ...plan, levelIds: JSON.parse(plan.levelIds) as string[] }));
}

type Library = Awaited<ReturnType<typeof coachPlanLibrary>>;
type PlanReference = { sourcePlanId: string | null; planName: string | null; levelIds: string[] };

export function assignedSourcePlan(reference: PlanReference, plans: Library) {
  if (reference.sourcePlanId) return reference.sourcePlanId;

  // Earlier assignments saved only their name and level definitions.
  const matches = plans.filter(plan => plan.levelIds.some(id => reference.levelIds.includes(id)));
  const named = matches.filter(plan => plan.name === reference.planName);
  if (named.length === 1) return named[0].id;
  return matches.length === 1 ? matches[0].id : null;
}

export async function currentStudentAssignments(db: Db, trainerId: string, monday: string, firstMonday: string,
  libraries: Record<TrainerTrack, Library>,
) {
  const rows = await db.all<{
    studentId: string; track: TrainerTrack; week: string; sourcePlanId: string | null; planName: string | null; levelIds: string;
  }>(sql`
    SELECT assignment.account_id AS studentId, assignment.track, assignment.effective_week AS week,
      assignment.source_plan_id AS sourcePlanId,
      assignment.plan_name AS planName,
      CASE WHEN assignment.source_plan_id IS NULL THEN (
        SELECT json_group_array(json_extract(value, '$.id')) FROM json_each(assignment.definition)
      ) ELSE '[]' END AS levelIds
    FROM ${trainerLinks} AS link
    JOIN ${trainerPlans} AS assignment ON assignment.link_id = link.id AND assignment.account_id = link.student_id
    WHERE link.trainer_id = ${trainerId} AND link.ended_at IS NULL AND assignment.definition IS NOT NULL
      AND (assignment.effective_week = ${firstMonday} OR assignment.effective_week = (
        SELECT MAX(effective_week) FROM ${trainerPlans}
        WHERE account_id = assignment.account_id AND track = assignment.track AND effective_week <= ${monday}
      ))
  `);
  return rows.map(({ levelIds, ...row }) => ({
    ...row,
    sourcePlanId: assignedSourcePlan({ ...row, levelIds: JSON.parse(levelIds) }, libraries[row.track]),
  }));
}

export function savedPlan(db: Db, trainerId: string, track: TrainerTrack, id: string) {
  const table = library(track);
  return db.select().from(table).where(and(eq(table.trainerId, trainerId), eq(table.id, id))).get();
}

export function savedPlanIsCurrent(trainerId: string, track: TrainerTrack, id: string, revision: string) {
  const table = library(track);
  return sql`EXISTS (SELECT 1 FROM ${table} WHERE ${table.trainerId} = ${trainerId}
    AND ${table.id} = ${id} AND ${table.revision} = ${revision})`;
}

export async function ownsWorkoutPhotos(db: Db, trainerId: string, levels: TrainerExerciseLevel[]) {
  const ids = [...new Set(levels.flatMap(level => level.workouts.flatMap(workout => workout.photos ?? [])))];
  if (!ids.length) return true;
  const [row] = await db.all<{ count: number }>(sql`
    SELECT count(*) AS count FROM ${trainerWorkoutPhotos}
    WHERE trainer_id = ${trainerId} AND id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
  `);
  return row.count === ids.length;
}

export function libraryExerciseLevels(levels: TrainerExerciseLevel[]) {
  return levels.map(level => ({ ...level, walkMinutes: 0, walkTarget: 80 }));
}

export async function readSavedPlan(db: Db, trainerId: string, track: TrainerTrack, id: string) {
  const row = validId(id) && await savedPlan(db, trainerId, track, id);
  if (!row) return json(unavailable, 404);
  const levels = JSON.parse(row.definition);
  return json({ id: row.id, name: row.name, levels: track === "exercise" ? libraryExerciseLevels(levels) : levels, revision: row.revision });
}

export async function saveLibraryPlan(db: Db, trainerId: string, track: TrainerTrack, change: PlanForm, now: Date) {
  const id = change.plan;
  const expectedRevision = change.revision;
  let current;
  if (id !== null) {
    if (!validId(id) || !validId(expectedRevision)) return json(unavailable, 404);
    current = await savedPlan(db, trainerId, track, id);
    if (!current) return json(unavailable, 404);
    if (current.revision !== expectedRevision) return json(changed, 409);
  }
  const name = typeof change.name === "string" ? change.name.trim() : "";
  if (!name || name.length > 80) return json({ error: "Enter a plan name of up to 80 characters." }, 400);
  let definition;
  if (track === "diet") {
    const levels = readTrainerLevels("diet", change.levels);
    if (!levels) return json({ error: "Give every level a target and enter at least one diet rule in Level 1." }, 400);
    definition = JSON.stringify(levels);
  } else {
    const levels = readTrainerLevels("exercise", change.levels);
    if (!levels || levels.some(level => !level.steps && !level.workouts.length)) {
      return json({ error: "Add a daily step target or a workout to every level. " + exercisePlanError }, 400);
    }
    if (levels.some(level => level.steps > 0 && level.stepDays === undefined)) {
      return json({ error: "Enter how many days per week the step goal must be met." }, 400);
    }
    if (levels.some(level => level.workouts.some(workout =>
      !workout.category || !workout.link || !workout.instructions || !workout.photos?.length))) {
      return json({ error: "Every workout needs a category, a link, instructions, and at least one photo." }, 400);
    }
    if (!await ownsWorkoutPhotos(db, trainerId, levels)) return json({ error: "One or more exercise photos are unavailable." }, 400);
    definition = JSON.stringify(libraryExerciseLevels(levels));
  }
  if (!current) return json(await createLibraryPlan(db, trainerId, track, name, definition), 201);
  if (name === current.name && definition === current.definition) return json({ id: current.id, revision: current.revision });

  const { firstMonday } = planCalendar(now);
  const table = library(track);
  const revision = crypto.randomUUID();
  const updateSaved = db.update(table).set({ name, definition, revision }).where(and(
    eq(table.trainerId, trainerId), eq(table.id, current.id), eq(table.revision, current.revision),
  )).returning({ id: table.id });

  const assignment = alias(trainerPlans, "current_assignment");
  const latestWeek = sql`(SELECT MAX(effective_week) FROM ${trainerPlans}
    WHERE account_id = current_assignment.account_id AND track = current_assignment.track AND effective_week <= ${firstMonday})`;
  // Older assignments can still be matched by shared level IDs and, when necessary, their original names.
  const inferredSource = sql`(SELECT CASE
      WHEN count(CASE WHEN saved.name = current_assignment.plan_name THEN 1 END) = 1
        THEN max(CASE WHEN saved.name = current_assignment.plan_name THEN saved.id END)
      WHEN count(*) = 1 THEN max(saved.id) END
    FROM ${table} AS saved WHERE saved.trainer_id = ${trainerId}
      AND EXISTS (SELECT 1 FROM json_each(saved.definition) AS saved_level
        JOIN json_each(current_assignment.definition) AS assigned_level
          ON json_extract(saved_level.value, '$.id') = json_extract(assigned_level.value, '$.id')))`;
  const selection = db.select({
    accountId: assignment.accountId,
    track: assignment.track,
    week: sql<string>`${firstMonday}`.as("effective_week"),
    linkId: assignment.linkId,
    definition: sql<string>`${definition}`.as("definition"),
    startingLevel: sql<string | null>`CASE WHEN current_assignment.effective_week = ${firstMonday}
      AND current_assignment.starting_level IS NOT NULL THEN
        CASE WHEN EXISTS (SELECT 1 FROM json_each(${definition})
          WHERE json_extract(value, '$.id') = current_assignment.starting_level) THEN current_assignment.starting_level
        ELSE json_extract(${definition}, '$[0].id') END END`.as("starting_level"),
    planName: sql<string>`${name}`.as("plan_name"),
    sourcePlanId: sql<string>`${current.id}`.as("source_plan_id"),
    newPlan: sql<boolean | null>`CASE WHEN current_assignment.effective_week = ${firstMonday}
      THEN current_assignment.new_plan ELSE 0 END`.as("new_plan"),
    revision: sql<string>`${crypto.randomUUID()}`.as("revision"),
  }).from(assignment).innerJoin(trainerLinks, and(eq(assignment.linkId, trainerLinks.id), eq(assignment.accountId, trainerLinks.studentId)))
    .where(and(eq(assignment.track, track), eq(trainerLinks.trainerId, trainerId), isNull(trainerLinks.endedAt),
      isNotNull(assignment.definition), eq(assignment.week, latestWeek),
      sql`coalesce(current_assignment.source_plan_id, ${inferredSource}) = ${current.id}`,
      savedPlanIsCurrent(trainerId, track, current.id, current.revision)));
  const updateAssignments = db.insert(trainerPlans).select(selection).onConflictDoUpdate({
    target: [trainerPlans.accountId, trainerPlans.track, trainerPlans.week],
    set: {
      definition: sql`excluded.definition`, planName: sql`excluded.plan_name`, sourcePlanId: sql`excluded.source_plan_id`,
      startingLevel: sql`excluded.starting_level`, newPlan: sql`excluded.new_plan`, revision: sql`excluded.revision`,
    },
  }).returning({ id: trainerPlans.accountId });
  const [updated, [saved]] = await db.batch([updateAssignments, updateSaved]);
  return saved ? json({ id: current.id, revision, updatedStudents: updated.length, effectiveWeek: firstMonday }) : json(changed, 409);
}

export async function deleteLibraryPlan(db: Db, trainerId: string, track: TrainerTrack, change: PlanForm) {
  if (!validId(change.plan) || !validId(change.revision)) return json(unavailable, 404);
  const table = library(track);
  const [deleted] = await db.delete(table).where(and(eq(table.trainerId, trainerId),
    eq(table.id, change.plan), eq(table.revision, change.revision))).returning({ id: table.id });
  if (deleted) return json({ deleted: true });
  return await savedPlan(db, trainerId, track, change.plan) ? json(changed, 409) : json(unavailable, 404);
}
