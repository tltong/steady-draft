import { and, exists, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { dietDays, dietPlans } from "@/db/schema";
import { datesOfWeek, planCalendar } from "./diet-calendar";
import { trainerCoachProfile } from "./steady-trainer";
import { inMaintenance, readDietTimeline, readExerciseTimeline, trainerAssignmentExists } from "./steady-timeline";
import { isSameOriginJson, signedInAccount } from "./steady-account";
import { defaultTrackingAvailable, matchingDietPlan, planJson as json, programmeAction, programmeCommitments } from "./steady-programme";


async function readDiet(accountId: string, now: Date) {
  const db = getDb();
  const { today, monday, firstMonday, refreshIn } = planCalendar(now);
  const { diet: plan, exercise, gates, linked } = await programmeCommitments(db, accountId, now);
  if (gates.diet) return { ...gates.diet, refreshIn, linked };
  if (!plan) return { state: "choose", firstMonday, refreshIn };
  const { start, revision } = plan;
  if (start > today) return { state: "scheduled", start, revision, sharedStart: exercise?.startDate === start, refreshIn };

  const [dietWeeks, exerciseWeeks] = await Promise.all([
    readDietTimeline(db, accountId, start, monday),
    !gates.exercise && exercise && exercise.startDate <= monday ? readExerciseTimeline(db, exercise, monday) : [],
  ]);
  const frame = dietWeeks.at(-1)!;
  return {
    ...frame, maintenance: inMaintenance(frame, exerciseWeeks.at(-1)),
    coachProfile: await trainerCoachProfile(db, accountId, frame.trainer?.trainerId),
    state: "active", linked,
    revision,
    days: frame.days.map(day => ({ ...day, editable: day.date <= today })),
    refreshIn,
  };
}

type DietChange = {
  action?: unknown;
  date?: unknown;
  week?: unknown;
  checked?: unknown;
  rule?: unknown;
  revision?: unknown;
};

async function writeDiet(request: Request, accountId: string) {
  if (!isSameOriginJson(request)) return json({ error: "Open your dashboard and try again." }, 403);
  if (Number(request.headers.get("content-length")) > 1024) return json({ error: "Request is too large." }, 413);
  const change = await request.json<DietChange | null>().catch(() => null);
  const now = new Date();
  const { today, monday, firstMonday } = planCalendar(now);
  const db = getDb();

  const lifecycle = await programmeAction(db, accountId, "diet", change, now, () => readDiet(accountId, now));
  if (lifecycle) return lifecycle;

  if (change?.action !== "day" && change?.action !== "week") {
    return json({ error: "Choose a day or week to update." }, 400);
  }

  const { diet: plan, gates } = await programmeCommitments(db, accountId, now);
  if (gates.diet) return json({ error: "Diet tracking opens when your coach’s plan starts." }, 409);
  if (!plan || plan.start > today) return json({ error: "Tracking opens on your start date." }, 409);
  if (change.week !== monday) return json({ error: "The new week has started. Please try again." }, 409);
  if (change.revision !== undefined && change.revision !== plan.revision) {
    return json({ error: "Your plan has changed. Please try again." }, 409);
  }

  const editableDates = datesOfWeek(monday).filter(date => date <= today);
  const { rules, trainer } = (await readDietTimeline(db, accountId, plan.start, monday)).at(-1)!;
  const stillCurrent = and(exists(db.select({ id: dietPlans.accountId }).from(dietPlans)
    .where(matchingDietPlan(accountId, plan.revision))), trainer
    ? trainerAssignmentExists(db, accountId, "diet", trainer)
    : defaultTrackingAvailable(accountId, "diet", firstMonday))!;
  const codes = new Set(rules.map(rule => rule.code));
  const allRules = JSON.stringify(Object.fromEntries([...codes].map(code => [code, true])));
  const stale = { error: "Your plan has changed. Please try again." };
  if (change.action === "week") {
    const checked = change.checked === undefined ? true : change.checked;
    if (typeof checked !== "boolean") return json({ error: "Choose whether to check or uncheck the week." }, 400);
    const dates = await setWholeDays(db, accountId, editableDates, allRules, checked, stillCurrent);
    return dates.length ? json({ dates: dates.map(day => day.date) }) : json(stale, 409);
  }

  const { date, checked, rule } = change;
  if (typeof date !== "string" || !editableDates.includes(date) || typeof checked !== "boolean") {
    return json({ error: "Choose today or an earlier day this week." }, 400);
  }
  if (rule === undefined) {
    const dates = await setWholeDays(db, accountId, [date], allRules, checked, stillCurrent);
    return dates.length ? json({ date, checked }) : json(stale, 409);
  }
  if (typeof rule !== "string" || !codes.has(rule)) {
    return json({ error: "Choose one of this week’s diet rules." }, 400);
  }

  const [day] = await setRule(db, accountId, date, rule, checked, allRules, codes.size, stillCurrent);
  return day
    ? json({ date, checkedRules: Object.keys(JSON.parse(day.checked_rules)), completed: Boolean(day.completed) })
    : json(stale, 409);
}

function setWholeDays(
  db: ReturnType<typeof getDb>, accountId: string, dates: string[], allRules: string, checked: boolean,
  stillCurrent: ReturnType<typeof exists>,
) {
  return db.all<{ date: string }>(sql`
    INSERT INTO ${dietDays} (account_id, date, checked_rules, completed)
    SELECT ${accountId}, value, ${checked ? allRules : "{}"}, ${Number(checked)}
    FROM json_each(${JSON.stringify(dates)})
    WHERE ${stillCurrent}
    ON CONFLICT (account_id, date) DO UPDATE SET checked_rules = excluded.checked_rules, completed = excluded.completed
    RETURNING date
  `);
}

function setRule(
  db: ReturnType<typeof getDb>, accountId: string, date: string, rule: string, checked: boolean,
  allRules: string, ruleCount: number, stillCurrent: ReturnType<typeof exists>,
) {
  const patch = JSON.stringify({ [rule]: checked ? true : null });
  // Apply the change to the stored selection atomically so another rule saved in a different tab is preserved.
  return db.all<{ checked_rules: string; completed: number }>(sql`
    INSERT INTO ${dietDays} (account_id, date, checked_rules, completed)
    SELECT ${accountId}, ${date}, json_patch('{}', ${patch}), ${Number(checked && ruleCount === 1)}
    WHERE ${stillCurrent}
    ON CONFLICT (account_id, date) DO UPDATE SET (checked_rules, completed) = (
      SELECT updated, (SELECT count(*) FROM json_each(updated) AS marked
        JOIN json_each(${allRules}) AS needed ON needed.key = marked.key) = ${ruleCount}
      FROM (
        SELECT json_patch(coalesce(diet_days.checked_rules,
          CASE WHEN diet_days.completed = 1 THEN ${allRules} ELSE '{}' END), ${patch}) AS updated
      )
    )
    RETURNING checked_rules, completed
  `);
}

export async function dietResponse(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer) return json({ error: "Sign in to open your diet plan." }, 401);
    return request.method === "GET"
      ? json(await readDiet(account.id, new Date()))
      : await writeDiet(request, account.id);
  } catch (error) {
    console.error("Steady diet request failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t load or save your diet plan. Please try again." }, 503);
  }
}
