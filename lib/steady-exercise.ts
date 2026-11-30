import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { exercisePlans, exerciseWeeks, trainerWorkoutLogs } from "@/db/schema";
import { datesOfWeek, planCalendar } from "./diet-calendar";
import { trainerCoachProfile } from "./steady-trainer";
import { inMaintenance, readDietTimeline, readExerciseTimeline, trainerAssignmentExists } from "./steady-timeline";
import { videosFor } from "./exercise-videos";
import { isSameOriginJson, signedInAccount } from "./steady-account";
import { defaultTrackingAvailable, planJson as json, programmeAction, programmeCommitments } from "./steady-programme";

type Database = ReturnType<typeof getDb>;

async function readExercise(db: Database, accountId: string, now: Date) {
  const { today, monday, firstMonday, refreshIn } = planCalendar(now);
  const { diet, exercise: plan, gates, linked } = await programmeCommitments(db, accountId, now);
  if (gates.exercise) return { ...gates.exercise, refreshIn, linked };
  if (!plan) return { state: "choose", firstMonday, refreshIn };
  if (plan.startDate > today) return { state: "scheduled", start: plan.startDate, revision: plan.id, sharedStart: diet?.start === plan.startDate, refreshIn };

  const [dietWeeks, exerciseWeeks] = await Promise.all([
    !gates.diet && diet && diet.start <= monday ? readDietTimeline(db, accountId, diet.start, monday) : [],
    readExerciseTimeline(db, plan, monday),
  ]);
  const frame = exerciseWeeks.at(-1)!;
  const cardioMinutes = frame.goal?.workoutMinutes ??
    (!frame.trainer ? frame.customExercise?.workouts.find(workout => workout.category === "cardio")?.minutes : undefined);
  return {
    ...frame, maintenance: inMaintenance(dietWeeks.at(-1), frame),
    coachProfile: await trainerCoachProfile(db, accountId, frame.trainer?.trainerId),
    state: "active", linked,
    revision: plan.id,
    days: frame.days.map(day => ({ ...day, editable: day.date <= today })),
    videos: cardioMinutes ? videosFor(cardioMinutes) : [],
    refreshIn,
  };
}

type ExerciseChange = {
  action?: unknown;
  date?: unknown;
  revision?: unknown;
  week?: unknown;
  metric?: unknown;
  checked?: unknown;
  delta?: unknown;
  workout?: unknown;
  session?: unknown;
};

function setWeekValue(
  db: Database, accountId: string, planId: string, monday: string, column: string, initial: number, next: SQL, assignment?: SQL,
) {
  const field = sql.identifier(column);
  // The SELECT prevents a pending write from recreating tracking after a reset.
  return db.all<{ value: number }>(sql`
    INSERT INTO ${exerciseWeeks} (plan_id, week_start, ${field})
    SELECT id, ${monday}, ${initial} FROM ${exercisePlans}
    WHERE id = ${planId} AND account_id = ${accountId}
      ${assignment ? sql`AND ${assignment}` : sql.empty()}
    ON CONFLICT (plan_id, week_start) DO UPDATE SET ${field} = ${next}
    RETURNING ${field} AS value
  `);
}

async function writeExercise(request: Request, db: Database, accountId: string) {
  if (!isSameOriginJson(request)) return json({ error: "Open your dashboard and try again." }, 403);
  if (Number(request.headers.get("content-length")) > 1024) return json({ error: "Request is too large." }, 413);
  const change = await request.json<ExerciseChange | null>().catch(() => null);
  const now = new Date();
  const { today, monday, firstMonday } = planCalendar(now);

  const lifecycle = await programmeAction(db, accountId, "exercise", change, now, () => readExercise(db, accountId, now));
  if (lifecycle) return lifecycle;

  const { exercise: plan, gates } = await programmeCommitments(db, accountId, now);
  if (gates.exercise) return json({ error: "Exercise tracking opens when your coach’s plan starts." }, 409);
  if (!plan || plan.startDate > today) return json({ error: "Tracking opens on your start date." }, 409);
  if (change?.week !== monday || change.revision !== plan.id) {
    return json({ error: "Your plan or week has changed. Please try again." }, 409);
  }
  const stalePlan = { error: "Your plan has changed. Please try again." };

  const frame = (await readExerciseTimeline(db, plan, monday)).at(-1)!;
  const custom = frame.customExercise;
  const trainerAssignment = frame.trainer ? trainerAssignmentExists(db, accountId, "exercise", frame.trainer)
    : defaultTrackingAvailable(accountId, "exercise", firstMonday);
  if (change.action === "workout") {
    const { workout, session, checked, date } = change;
    const assignment = custom?.workouts.find(entry => entry.id === workout);
    if (!assignment || typeof session !== "number" || !Number.isInteger(session) ||
        session < 1 || session > assignment.times || typeof checked !== "boolean" ||
        typeof date !== "string" || date > today || !datesOfWeek(monday).includes(date)) {
      return json({ error: "Choose an assigned workout session and a date from this week." }, 400);
    }
    if (checked) {
      const [saved] = await db.all(sql`
        INSERT INTO ${trainerWorkoutLogs} (plan_id, week_start, workout_id, session, date)
        SELECT id, ${monday}, ${assignment.id}, ${session}, ${date} FROM ${exercisePlans}
        WHERE id = ${plan.id} AND account_id = ${accountId}
          ${trainerAssignment ? sql`AND ${trainerAssignment}` : sql.empty()}
        ON CONFLICT (plan_id, week_start, workout_id, session) DO UPDATE SET date = excluded.date
        RETURNING session
      `);
      if (!saved) return json(stalePlan, 409);
    } else {
      await db.run(sql`DELETE FROM ${trainerWorkoutLogs} WHERE plan_id = ${plan.id}
        AND week_start = ${monday} AND workout_id = ${assignment.id} AND session = ${session}
        AND ${trainerAssignment}`);
    }
    return json(await readExercise(db, accountId, now));
  }

  if (change.action === "count") {
    const { metric, delta } = change;
    if (custom || metric !== "workouts" || (delta !== 1 && delta !== -1)) {
      return json({ error: "Add or remove one session at a time." }, 400);
    }
    const field = exerciseWeeks[metric].name;
    const [record] = await setWeekValue(db, accountId, plan.id, monday, field, Math.max(0, delta),
      sql`max(0, ${sql.identifier(field)} + ${delta})`, trainerAssignment);
    return record ? json(record) : json(stalePlan, 409);
  }

  if (change.action === "day") {
    const { metric, date, checked } = change;
    const index = typeof date === "string" && date <= today ? datesOfWeek(monday).indexOf(date) : -1;
    if ((metric !== "steps" && metric !== "walks") || index < 0 || typeof checked !== "boolean") {
      return json({ error: "Choose an activity for today or an earlier day this week." }, 400);
    }
    if ((metric === "walks" && !(custom?.walkMinutes ?? frame.goal?.walkMinutes)) ||
        (metric === "steps" && custom && !custom.steps)) {
      return json({ error: "That activity is not assigned this week." }, 400);
    }
    const bit = 1 << index;
    const field = exerciseWeeks[metric].name;
    const stored = sql.identifier(field);
    const next = checked ? sql`${stored} | ${bit}` : sql`${stored} & ${~bit}`;
    const [record] = await setWeekValue(db, accountId, plan.id, monday, field, checked ? bit : 0, next, trainerAssignment);
    return record ? json({ checked }) : json(stalePlan, 409);
  }

  return json({ error: "Choose an exercise activity to update." }, 400);
}

export async function exerciseResponse(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer) return json({ error: "Sign in to open your exercise plan." }, 401);
    const db = getDb();
    return request.method === "GET"
      ? json(await readExercise(db, account.id, new Date()))
      : await writeExercise(request, db, account.id);
  } catch (error) {
    console.error("Steady exercise request failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t load or save your exercise plan. Please try again." }, 503);
  }
}
