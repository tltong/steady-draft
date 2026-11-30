import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { escapeHtml } from "./escape-html";
import {
  accounts, dietLevelChanges, dietPlans, exerciseLevelChanges, exercisePlans,
  trainerFiles, trainerLinks, trainerPlans, trainerProfiles, trainerWorkoutPhotos,
} from "@/db/schema";
import { addDays, isPlanMonday, planCalendar } from "./diet-calendar";
import { readDietTimeline, readExerciseTimeline } from "./steady-timeline";
import { requiredStepDays } from "./exercise-goals";
import { adminUsername } from "./steady-account";
import { pendingTrainerFileCleanup } from "./steady-account-removal";
import { listSavedPlans, savedPlan } from "./steady-coach-plans";

import { dietLevelsByWeek, exerciseGoalsByWeek, type Commitment } from "./steady-levels";
import { readLevelChanges, type LevelChange } from "./user-level-changes";
import { readWeight } from "./steady-weight";
import { mainProfilePhotoSlot, readTrainerLevels, trainerPoses, validId, type TrainerTrack } from "./trainer-model";

type Db = ReturnType<typeof getDb>;
const usersPerPage = 25;
const weeksPerPage = 12;
export const adminPageHeaders = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex",
  "Referrer-Policy": "same-origin",
  "Content-Type": "text/html; charset=utf-8",
};
const displayDate = new Intl.DateTimeFormat("en-MY", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const malaysiaDate = new Intl.DateTimeFormat("en-MY", {
  day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kuala_Lumpur",
});
const numberLabel = new Intl.NumberFormat("en-MY", { maximumFractionDigits: 3 });

export function dateLabel(date: string) {
  return displayDate.format(new Date(date + "T00:00:00Z"));
}

export { escapeHtml } from "./escape-html";

function adminUrl(params: Record<string, string>) {
  return escapeHtml("/admin?" + new URLSearchParams(params).toString());
}

function accountRemovalLink(role: "user" | "trainer", username: string) {
  return username === adminUsername ? "" :
    `<p class="admin-record-item"><a class="admin-remove-link" href="${adminUrl({ [role]: username, remove: "confirm" })}">Remove ${role === "trainer" ? "coach" : "user"}</a></p>`;
}

function accountRemovalForm(role: "user" | "trainer", username: string, id: string, params: URLSearchParams) {
  if (username === adminUsername) return null;
  const trainer = role === "trainer";
  const record = adminUrl({ [role]: username });
  return `<section class="diet-panel admin-progress" aria-labelledby="admin-remove-title">
    <h2 id="admin-remove-title">Remove ${escapeHtml(username)}?</h2>
    <p>${trainer ? "This permanently removes the coach’s account, saved plans, uploaded files, student links, and assigned plans and their check-ins. Students keep their own accounts and weight history." :
      "This permanently removes the user’s account, plans, check-ins, weight history, and coach links."}</p>
    ${params.get("error") === "username" ? '<p class="diet-error" role="alert">Enter the exact username to continue.</p>' : ""}
    <form class="trainer-form admin-record-item" method="post" action="${record}">
      <input type="hidden" name="action" value="remove-account">
      <input type="hidden" name="account" value="${escapeHtml(id)}">
      <label class="trainer-field" for="remove-account-username">Type the username to confirm
        <input id="remove-account-username" name="username" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="24" required>
      </label>
      <div class="trainer-row-actions">
        <button class="button admin-remove-button" type="submit">Permanently remove ${trainer ? "coach" : "user"}</button>
        <a href="${record}">Cancel</a>
      </div>
    </form>
  </section>`;
}

function removalNotice(params: URLSearchParams) {
  const status = params.get("status");
  switch (status) {
    case "removed": return '<p role="status">Account and associated records removed.</p>';
    case "cleanup-pending": return '<p role="status">Account removed. Uploaded files still need to be cleared.</p>';
    case "files-removed": return '<p role="status">Uploaded files removed.</p>';
    case "retry-needed": return '<p class="diet-error" role="alert">File cleanup is temporarily unavailable.</p>';
    default: return "";
  }
}

export async function readAdminForm(request: Request, url: URL, limit: number) {
  if (request.headers.get("origin") !== url.origin ||
      request.headers.get("content-type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded") {
    return new Response("Open the admin page and try again.", { status: 403, headers: adminPageHeaders });
  }
  if (Number(request.headers.get("content-length")) > limit) {
    return new Response("Settings are too large.", { status: 413, headers: adminPageHeaders });
  }
  const body = await request.text();
  if (body.length > limit) return new Response("Settings are too large.", { status: 413, headers: adminPageHeaders });
  return new URLSearchParams(body);
}

function planStatus(start: string | null, today: string) {
  if (!start) return "No start date";
  return (start > today ? "Starts " : "Started ") + dateLabel(start);
}

function usersWithPlans(db: ReturnType<typeof getDb>) {
  return db.select({
    id: accounts.id,
    username: accounts.username,
    dietStart: dietPlans.startDate,
    dietRevision: sql<string | null>`coalesce(${dietPlans.revision}, ${dietPlans.startDate})`,
    exerciseId: exercisePlans.id,
    exerciseStart: exercisePlans.startDate,
  }).from(accounts)
    .leftJoin(dietPlans, eq(dietPlans.accountId, accounts.id))
    .leftJoin(exercisePlans, eq(exercisePlans.accountId, accounts.id))
    .leftJoin(trainerProfiles, eq(trainerProfiles.accountId, accounts.id));
}

type UserWithPlans = Awaited<ReturnType<typeof usersWithPlans>>[number];

function effectiveWeek(start: string, nextMonday: string) {
  return start > nextMonday ? start : nextMonday;
}

function levelControl(
  commitment: Commitment, user: UserWithPlans, nextMonday: string, changes: readonly LevelChange[],
  orderAt: (week: string) => readonly number[],
) {
  const diet = commitment === "diet";
  const start = diet ? user.dietStart : user.exerciseStart;
  if (!start) return "";
  const revision = diet ? user.dietRevision! : user.exerciseId!;
  const week = effectiveWeek(start, nextMonday);
  const scheduled = changes.find(change => change.week === week);
  const ids = orderAt(week);
  const label = diet ? "Diet" : "Exercise";
  const field = "user-" + commitment + "-level";
  return `<form class="user-level-form" method="post" action="${adminUrl({ user: user.username })}">
    <input type="hidden" name="commitment" value="${commitment}">
    <input type="hidden" name="week" value="${week}">
    <input type="hidden" name="revision" value="${escapeHtml(revision)}">
    <label for="${field}">${label} level for Monday, ${dateLabel(week)}</label>
    <div>
      <select id="${field}" name="level">
        <option value="">Continue automatically</option>
        ${ids.map((id, index) => `<option value="${id}"${scheduled?.level === id ? " selected" : ""}>Level ${index + 1}</option>`).join("")}
      </select>
      <button class="account-button" type="submit">Save ${commitment} level</button>
    </div>
    ${scheduled ? `<p class="admin-muted">Level ${ids.indexOf(scheduled.level) + 1} scheduled.</p>` : ""}
  </form>`;
}

export async function saveUserLevel(params: URLSearchParams, form: URLSearchParams, now: Date) {
  const username = params.get("user");
  if (!username || username === adminUsername) return null;
  const commitment = form.get("commitment");
  const level = form.get("level");
  if ((commitment !== "diet" && commitment !== "exercise") ||
      (level !== "" && !/^[1-9]\d?$/.test(level ?? ""))) {
    return { error: "Choose an available level, or continue automatically.", status: 400 };
  }
  const db = getDb();
  const [user] = await usersWithPlans(db).where(and(eq(accounts.username, username), isNull(trainerProfiles.accountId))).limit(1);
  if (!user) return null;
  const diet = commitment === "diet";
  const id = diet ? user.id : user.exerciseId;
  const start = diet ? user.dietStart : user.exerciseStart;
  const revision = diet ? user.dietRevision : user.exerciseId;
  const week = start && effectiveWeek(start, planCalendar(now).firstMonday);
  const stale = { error: "This plan or week has changed. Reload the user’s progress and try again.", status: 409 };
  if (!id || !week || !revision || form.get("week") !== week || form.get("revision") !== revision) return stale;

  if (level !== "") {
    const levelsAt = diet ? await dietLevelsByWeek(db, week) : await exerciseGoalsByWeek(db, week);
    if (!levelsAt(week).ids.includes(Number(level))) {
      return { error: "Choose an available level, or continue automatically.", status: 400 };
    }
  }
  const changes = diet ? dietLevelChanges : exerciseLevelChanges;
  const idColumn = sql.identifier(diet ? "account_id" : "plan_id");
  const plan = diet ? dietPlans : exercisePlans;
  const samePlan = diet
    ? sql`account_id = ${id} AND coalesce(revision, start_date) = ${revision}`
    : sql`id = ${id} AND account_id = ${user.id}`;
  if (level === "") {
    await db.run(sql`DELETE FROM ${changes} WHERE ${idColumn} = ${id} AND effective_week = ${week}
      AND EXISTS (SELECT 1 FROM ${plan} WHERE ${samePlan})`);
  } else {
    const [saved] = await db.all(sql`
      INSERT INTO ${changes} (${idColumn}, effective_week, level)
      SELECT ${id}, ${week}, ${Number(level)} FROM ${plan} WHERE ${samePlan}
      ON CONFLICT (${idColumn}, effective_week) DO UPDATE SET level = excluded.level
      RETURNING level
    `);
    if (!saved) return stale;
  }
  return { saved: true as const, location: "/admin?" + new URLSearchParams({ user: username, saved: commitment }) };
}

function workoutPhotoUrl(trainerId: string, photoId: string) {
  return `/api/trainer-media/${encodeURIComponent(trainerId)}/workout-${encodeURIComponent(photoId)}`;
}

function planDefinition(track: TrainerTrack, definition: string, trainerId: string, startingLevel?: string | null) {
  let raw: unknown;
  try {
    raw = JSON.parse(definition);
  } catch {
    return "<p>These plan details are unavailable.</p>";
  }
  if (track === "diet") {
    const levels = readTrainerLevels("diet", raw);
    if (!levels) return "<p>These diet plan details are unavailable.</p>";
    return levels.map((level, index) => `<div class="admin-record-item">
      <h4>Level ${index + 1}${startingLevel === level.id ? " · Starting level" : ""}</h4>
      <p>${level.threshold}% weekly target · Rules carry forward</p>
      ${level.rules.length ? `<ul>${level.rules.map(rule => `<li>${escapeHtml(rule.text)}</li>`).join("")}</ul>` : ""}
    </div>`).join("");
  }
  const levels = readTrainerLevels("exercise", raw);
  if (!levels) return "<p>These exercise plan details are unavailable.</p>";
  return levels.map((level, index) => `<div class="admin-record-item">
    <h4>Level ${index + 1}${startingLevel === level.id ? " · Starting level" : ""}</h4>
    ${level.steps ? `<p>${numberLabel.format(level.steps)} steps per day · ${requiredStepDays(level)} of 7 days required</p>` : ""}
    ${level.walkMinutes ? `<p>${level.walkMinutes} min after each meal · ${level.walkTarget}% weekly target</p>` : ""}
    ${level.workouts.map(workout => {
      const measures = [
        workout.category === "cardio" ? "Cardio" : workout.category === "strength" ? "Strength training" : "",
        `${workout.times} per week`, workout.minutes && `${workout.minutes} min`,
        workout.sets && `${workout.sets} sets`, workout.reps && `${workout.reps} reps`,
      ].filter(Boolean).join(" · ");
      return `<div class="admin-record-item">
        <strong>${escapeHtml(workout.name)}</strong><p>${measures}</p>
        ${workout.instructions ? `<p class="workout-instructions">${escapeHtml(workout.instructions)}</p>` : ""}
        ${workout.link ? `<p><a href="${escapeHtml(workout.link)}" rel="noreferrer">Workout link</a></p>` : ""}
        ${(workout.photos ?? []).map((photo, i) =>
          `<p><a href="${workoutPhotoUrl(trainerId, photo)}">Workout photo ${i + 1}</a></p>`).join("")}
      </div>`;
    }).join("")}
  </div>`).join("");
}

function recordSection(title: string, content: string) {
  return `<section class="diet-panel admin-progress"><h2>${title}</h2>${content}</section>`;
}

async function userRecords(db: Db, user: UserWithPlans, params: URLSearchParams) {
  const revision = params.get("plan");
  const [weights, trainers, plans, selected] = await Promise.all([
    readWeight(user.id),
    db.select({ username: accounts.username, name: trainerProfiles.displayName, start: trainerLinks.startedAt, end: trainerLinks.endedAt })
      .from(trainerLinks).innerJoin(accounts, eq(accounts.id, trainerLinks.trainerId))
      .innerJoin(trainerProfiles, eq(trainerProfiles.accountId, trainerLinks.trainerId))
      .where(eq(trainerLinks.studentId, user.id)).orderBy(desc(trainerLinks.startedAt)),
    db.select({ revision: trainerPlans.revision, track: trainerPlans.track, week: trainerPlans.week,
      assigned: sql<number>`${trainerPlans.definition} is not null`, username: accounts.username })
      .from(trainerPlans).innerJoin(trainerLinks, eq(trainerLinks.id, trainerPlans.linkId))
      .innerJoin(accounts, eq(accounts.id, trainerLinks.trainerId)).where(eq(trainerPlans.accountId, user.id))
      .orderBy(desc(trainerPlans.week), asc(trainerPlans.track)),
    validId(revision) ? db.select({ definition: trainerPlans.definition, track: trainerPlans.track, week: trainerPlans.week,
      startingLevel: trainerPlans.startingLevel, trainerId: trainerLinks.trainerId }).from(trainerPlans)
      .innerJoin(trainerLinks, eq(trainerLinks.id, trainerPlans.linkId))
      .where(and(eq(trainerPlans.accountId, user.id), eq(trainerPlans.revision, revision))).get() : null,
  ]);
  const linkRows = trainers.map(link => `<tr>
    <th scope="row"><a href="${adminUrl({ trainer: link.username })}">${escapeHtml(link.name)}</a></th>
    <td>${malaysiaDate.format(link.start)}</td><td>${link.end === null ? "Active" : malaysiaDate.format(link.end)}</td>
  </tr>`).join("");
  const startWeight = weights.find(entry => entry.period === "start");
  const latestWeight = weights.findLast(entry => entry.period !== "start");
  const difference = startWeight && latestWeight ? (latestWeight.grams - startWeight.grams) / 1000 : null;
  const weightRows = weights.map(entry => `<tr>
    <th scope="row">${entry.period === "start" ? "Starting weight" : dateLabel(entry.period)}</th>
    <td>${numberLabel.format(entry.grams / 1000)} kg</td></tr>`).join("");
  const planRows = plans.map(plan => `<tr>
    <th scope="row">${dateLabel(plan.week)} · ${plan.track === "diet" ? "Diet" : "Exercise"}</th>
    <td><a href="${adminUrl({ trainer: plan.username })}">${escapeHtml(plan.username)}</a></td>
    <td>${plan.assigned ? `<a href="${adminUrl({ user: user.username, plan: plan.revision })}#assigned-plans">View plan</a>` : "Returned to default plan"}</td>
  </tr>`).join("");
  return recordSection("Coach history", linkRows ? `<table class="admin-table">
    <thead><tr><th scope="col">Coach</th><th scope="col">Linked</th><th scope="col">Ended</th></tr></thead>
    <tbody>${linkRows}</tbody></table>` : "<p>No coach links recorded.</p>") +
    recordSection("Weight history", weightRows ? `
      ${difference !== null ? `<p>Change since start · ${difference > 0 ? "+" : ""}${numberLabel.format(difference)} kg</p>` : ""}
      <table class="admin-table"><thead><tr><th scope="col">Week of</th><th scope="col">Weight</th></tr></thead>
      <tbody>${weightRows}</tbody></table>` : "<p>No weight entries recorded.</p>") +
    `<section class="diet-panel admin-progress" id="assigned-plans">
      <h2>Assigned plan history</h2>
      ${planRows ? `<table class="admin-table"><thead><tr><th scope="col">Effective week</th><th scope="col">Coach</th><th scope="col">Plan</th></tr></thead>
        <tbody>${planRows}</tbody></table>` : "<p>No coach plans recorded.</p>"}
      ${selected?.definition ? `<div class="admin-record-item"><h3>${selected.track === "diet" ? "Diet" : "Exercise"} plan for ${dateLabel(selected.week)}</h3>
        ${planDefinition(selected.track, selected.definition, selected.trainerId, selected.startingLevel)}</div>` : ""}
    </section>`;
}

function progressRows(
  weeks: string[], today: string,
  dietFrames: Awaited<ReturnType<typeof readDietTimeline>>,
  exerciseFrames: Awaited<ReturnType<typeof readExerciseTimeline>>,
) {
  const dietHistory = new Map(dietFrames.map(frame => [frame.week, frame]));
  const exerciseHistory = new Map(exerciseFrames.map(frame => [frame.week, frame]));
  return weeks.map(monday => {
    let diet = '<span class="admin-muted">No tracking</span>';
    const dietFrame = dietHistory.get(monday);
    if (dietFrame) {
      const { completed, total, required } = dietFrame.weeklyProgress;
      const elapsed = dietFrame.days.filter(day => day.date <= today);
      diet = `<strong>Level ${dietFrame.level}</strong><br>${completed} / ${total} check-ins · target ${required}<br>
        ${elapsed.filter(day => day.checked).length} / ${elapsed.length} days followed
        <details class="admin-record-item"><summary>Daily check-ins</summary><ul>${elapsed.map(day =>
          `<li><strong>${dateLabel(day.date)}</strong>${dietFrame.rules.length ? `<ul>${dietFrame.rules.map(rule =>
            `<li>${escapeHtml(rule.text)} · ${day.checkedRules.includes(rule.code) ? "Checked" : "Unchecked"}</li>`).join("")}</ul>`
            : ` · ${day.checked ? "Checked" : "Unchecked"}`}</li>`).join("")}</ul></details>`;
    }

    let exercise = '<span class="admin-muted">No tracking</span>';
    const frame = exerciseHistory.get(monday);
    if (frame) {
      const elapsed = frame.days.filter(day => day.date <= today);
      const goal = frame.customExercise ?? frame.goal!;
      const steps = goal.steps ? `<li>Steps ${elapsed.filter(day => day.steps).length} / ${goal.stepDays ?? 7} goal days · ${numberLabel.format(goal.steps)} per day</li>` : "";
      const walks = goal.walkMinutes ? `<li>After-meal walks ${elapsed.filter(day => day.walks).length} / ${elapsed.length} days · ${goal.walkMinutes} min</li>` : "";
      const assignments = frame.customExercise ? frame.customExercise.workouts.map(workout =>
        `<li>${escapeHtml(workout.name)} ${workout.sessions.length} / ${workout.times}</li>`).join("") :
        `<li>Workouts ${frame.counts.workouts} / ${frame.goal!.workouts}</li>`;
      const daily = elapsed.flatMap(day => {
        const checks = [goal.steps ? `Steps ${day.steps ? "checked" : "unchecked"}` : "",
          goal.walkMinutes ? `Walks ${day.walks ? "checked" : "unchecked"}` : day.walks ? "Walk recorded" : ""].filter(Boolean).join(" · ");
        return checks ? [`<li>${dateLabel(day.date)} · ${checks}</li>`] : [];
      });
      const sessions = frame.customExercise?.workouts.flatMap(workout => workout.sessions.map(session =>
        `<li>${escapeHtml(workout.name)} · ${dateLabel(session.date)} · Session ${session.session}</li>`)) ?? [];
      exercise = `<strong>Level ${frame.level}</strong><ul class="admin-checks">${steps}${walks}${assignments}</ul>
        ${daily.length || sessions.length ? `<details class="admin-record-item"><summary>Activity log</summary>
          <ul>${[...daily, ...sessions].join("")}</ul></details>` : ""}`;
    }
    return `<tr><th scope="row">${dateLabel(monday)}</th><td>${diet}</td><td>${exercise}</td></tr>`;
  }).join("");
}

async function userDetail(
  db: ReturnType<typeof getDb>, user: UserWithPlans, params: URLSearchParams, now: Date,
) {
  if (params.get("remove") === "confirm") return accountRemovalForm("user", user.username, user.id, params);
  const { today, monday, firstMonday } = planCalendar(now);
  const { dietStart, exerciseStart } = user;
  const firstWeek = [dietStart, exerciseStart].filter((start): start is string => Boolean(start)).sort()[0];
  const [dietChanges, exerciseChanges, dietLevelsAt, goalsAt, records] = await Promise.all([
    dietStart ? readLevelChanges(db, "diet", user.id, effectiveWeek(dietStart, firstMonday)) : [],
    exerciseStart && user.exerciseId
      ? readLevelChanges(db, "exercise", user.exerciseId, effectiveWeek(exerciseStart, firstMonday)) : [],
    dietLevelsByWeek(db, effectiveWeek(dietStart ?? firstMonday, firstMonday)),
    exerciseGoalsByWeek(db, effectiveWeek(exerciseStart ?? firstMonday, firstMonday)),
    userRecords(db, user, params),
  ]);
  const status = params.get("saved");
  const notice = status === "diet" || status === "exercise" ? '<p role="status">Level settings saved.</p>' : "";
  const levelEditor = firstWeek && user.username !== adminUsername ? `<section class="diet-panel admin-progress" aria-labelledby="user-level-heading">
    <h2 id="user-level-heading">Set user levels</h2>
    <p>Automatic progression continues from the level you choose.</p>
    ${notice}
    ${levelControl("diet", user, firstMonday, dietChanges, week => dietLevelsAt(week).ids)}
    ${levelControl("exercise", user, firstMonday, exerciseChanges, week => goalsAt(week).ids)}
  </section>` : "";
  const header = `<p class="admin-back"><a href="/admin">All users</a></p>
    <section class="diet-panel" aria-labelledby="admin-username">
      <h2 id="admin-username">${escapeHtml(user.username)}</h2>
      <dl class="admin-starts">
        <div><dt>Diet</dt><dd>${planStatus(dietStart, today)}</dd></div>
        <div><dt>Exercise</dt><dd>${planStatus(exerciseStart, today)}</dd></div>
      </dl>
      ${accountRemovalLink("user", user.username)}
    </section>`;
  if (!firstWeek || firstWeek > monday) return header + levelEditor + '<p class="admin-empty">No weeks to show yet.</p>' + records;

  const requestedWeek = params.get("week");
  const latest = requestedWeek && isPlanMonday(requestedWeek, firstWeek) && requestedWeek <= monday
    ? requestedWeek : monday;
  const earliest = addDays(latest, -(weeksPerPage - 1) * 7);
  const weeks = Array.from({ length: weeksPerPage }, (_, index) => addDays(latest, -index * 7))
    .filter(week => week >= firstWeek);
  const [diet, exercise] = await Promise.all([
    dietStart ? readDietTimeline(db, user.id, dietStart, latest) : [],
    exerciseStart && user.exerciseId ? readExerciseTimeline(db, {
      id: user.exerciseId, accountId: user.id, startDate: exerciseStart,
    }, latest) : [],
  ]);
  const rows = progressRows(weeks, today, diet, exercise);
  const newer = addDays(latest, weeksPerPage * 7);
  const pageLink = (week: string) => adminUrl({ user: user.username, week });
  const links = [
    latest < monday ? `<a href="${pageLink(newer > monday ? monday : newer)}">Newer weeks</a>` : "",
    earliest > firstWeek ? `<a href="${pageLink(addDays(earliest, -7))}">Older weeks</a>` : "",
  ].join("");
  return header + levelEditor + `<section class="diet-panel admin-progress" aria-labelledby="admin-weeks">
    <h2 id="admin-weeks">Weekly progress</h2>
    <table class="admin-table" aria-labelledby="admin-weeks">
      <thead><tr><th scope="col">Week of</th><th scope="col">Diet</th><th scope="col">Exercise</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${links ? `<nav class="admin-pagination" aria-label="Weekly progress pages">${links}</nav>` : ""}
  </section>` + records;
}

async function userList(db: Db, params: URLSearchParams, now: Date) {
  const after = params.get("after");
  const users = await usersWithPlans(db).where(and(isNull(trainerProfiles.accountId),
    after ? gt(accounts.username, after) : undefined))
    .orderBy(asc(accounts.username)).limit(usersPerPage + 1);
  const { today } = planCalendar(now);
  const page = users.slice(0, usersPerPage);
  const rows = page.map(user => `<tr>
    <th scope="row"><a href="${adminUrl({ user: user.username })}">${escapeHtml(user.username)}</a></th>
    <td>${planStatus(user.dietStart, today)}</td><td>${planStatus(user.exerciseStart, today)}</td>
  </tr>`).join("");
  const links = [
    after ? '<a href="/admin">First page</a>' : "",
    users.length > usersPerPage ? `<a href="${adminUrl({ after: page[page.length - 1].username })}">More users</a>` : "",
  ].join("");
  return removalNotice(params) + `<section class="diet-panel" aria-labelledby="admin-users">
    <h2 id="admin-users">Users</h2>
    ${rows ? `<table class="admin-table" aria-labelledby="admin-users">
      <thead><tr><th scope="col">Username</th><th scope="col">Diet</th><th scope="col">Exercise</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>` : "<p>No users to show.</p>"}
    ${links ? `<nav class="admin-pagination" aria-label="User list pages">${links}</nav>` : ""}
  </section>`;
}

async function trainerList(db: Db, params: URLSearchParams) {
  const after = params.get("after");
  const [pending, trainers] = await Promise.all([pendingTrainerFileCleanup(db), db.select({ username: accounts.username, name: trainerProfiles.displayName })
    .from(trainerProfiles).innerJoin(accounts, eq(accounts.id, trainerProfiles.accountId))
    .where(after ? gt(accounts.username, after) : undefined)
    .orderBy(asc(accounts.username)).limit(usersPerPage + 1)]);
  const page = trainers.slice(0, usersPerPage);
  const rows = page.map(trainer => `<tr>
    <th scope="row"><a href="${adminUrl({ trainer: trainer.username })}">${escapeHtml(trainer.name)}</a></th>
    <td>${escapeHtml(trainer.username)}</td>
  </tr>`).join("");
  const links = [
    after ? '<a href="/admin?view=trainers">First page</a>' : "",
    trainers.length > usersPerPage ? `<a href="${adminUrl({ view: "trainers", after: page[page.length - 1].username })}">More coaches</a>` : "",
  ].join("");
  const cleanup = pending ? `<form method="post" action="/admin?view=trainers" class="admin-record-item">
    <input type="hidden" name="action" value="cleanup-files">
    <input type="hidden" name="account" value="${escapeHtml(pending)}">
    <button class="account-button" type="submit">Retry pending file cleanup</button>
  </form>` : "";
  return removalNotice(params) + cleanup + recordSection("Coaches", (rows ? `<table class="admin-table">
    <thead><tr><th scope="col">Coach</th><th scope="col">Username</th></tr></thead>
    <tbody>${rows}</tbody></table>` : "<p>No coaches to show.</p>") +
    (links ? `<nav class="admin-pagination" aria-label="Coach list pages">${links}</nav>` : ""));
}

async function trainerDetail(db: Db, username: string, params: URLSearchParams) {
  const trainer = await db.select({ id: trainerProfiles.accountId, name: trainerProfiles.displayName,
    inviteCode: trainerProfiles.inviteCode, dietTemplate: trainerProfiles.dietTemplate })
    .from(trainerProfiles).innerJoin(accounts, eq(accounts.id, trainerProfiles.accountId))
    .where(eq(accounts.username, username)).get();
  if (!trainer) return null;
  if (params.get("remove") === "confirm") return accountRemovalForm("trainer", username, trainer.id, params);
  const planId = params.get("plan") ?? params.get("template");
  const track = params.get("track") === "diet" ? "diet" : "exercise";
  const [students, savedDiet, savedExercise, selected, files, workoutPhotos] = await Promise.all([
    db.select({ username: accounts.username, start: trainerLinks.startedAt, end: trainerLinks.endedAt }).from(trainerLinks)
      .innerJoin(accounts, eq(accounts.id, trainerLinks.studentId)).where(eq(trainerLinks.trainerId, trainer.id))
      .orderBy(asc(trainerLinks.endedAt), desc(trainerLinks.startedAt)),
    listSavedPlans(db, trainer.id, "diet"),
    listSavedPlans(db, trainer.id, "exercise"),
    validId(planId) ? savedPlan(db, trainer.id, track, planId) : null,
    db.select({ slot: trainerFiles.slot }).from(trainerFiles).where(eq(trainerFiles.trainerId, trainer.id)),
    db.select({ id: trainerWorkoutPhotos.id }).from(trainerWorkoutPhotos).where(eq(trainerWorkoutPhotos.trainerId, trainer.id))
      .orderBy(asc(trainerWorkoutPhotos.id)),
  ]);
  const slots = new Set(files.map(file => file.slot));
  const fileLink = (slot: string, label: string) =>
    `<li><a href="/api/trainer-media/${encodeURIComponent(trainer.id)}/${slot}">${label}</a></li>`;
  const gallery = [[mainProfilePhotoSlot, "Main profile photo"], ["cv", "Download CV"], ["reference", "Reference photo"],
    ...Object.entries(trainerPoses).map(([slot, pose]) => [slot, pose.name + " pose"])]
    .filter(([slot]) => slots.has(slot)).map(([slot, label]) => fileLink(slot, label)).join("");
  const studentRows = students.map(student => `<tr>
    <th scope="row"><a href="${adminUrl({ user: student.username })}">${escapeHtml(student.username)}</a></th>
    <td>${malaysiaDate.format(student.start)}</td><td>${student.end === null ? "Active" : malaysiaDate.format(student.end)}</td>
  </tr>`).join("");
  const legacyDiet = trainer.dietTemplate ? { id: trainer.id, name: "My diet plan", definition: trainer.dietTemplate } : null;
  if (legacyDiet && !savedDiet.some(plan => plan.id === legacyDiet.id)) savedDiet.unshift(legacyDiet);
  const trainerId = trainer.id;
  const activePlan = selected ?? (track === "diet" && planId === legacyDiet?.id ? legacyDiet : null);

  function savedPlanRecords(kind: TrainerTrack, plans: { id: string; name: string }[]) {
    const links = plans.map(plan => `<li><a href="${adminUrl({ trainer: username, track: kind, plan: plan.id })}#${kind}-plans">${escapeHtml(plan.name)}</a></li>`).join("");
    const title = kind === "diet" ? "Diet plans" : "Exercise plans";
    return `<section class="diet-panel admin-progress" id="${kind}-plans"><h2>${title}</h2>
      ${links ? `<ul>${links}</ul>` : `<p>No ${kind} plans saved.</p>`}
      ${track === kind && activePlan ? `<div class="admin-record-item"><h3>${escapeHtml(activePlan.name)}</h3>
        ${planDefinition(kind, activePlan.definition, trainerId)}</div>` : ""}
      </section>`;
  }
  return `<p class="admin-back"><a href="/admin?view=trainers">All coaches</a></p>` +
    recordSection(escapeHtml(trainer.name), `<dl class="admin-starts">
      <div><dt>Username</dt><dd>${escapeHtml(username)}</dd></div>
      <div><dt>Invite code</dt><dd>${escapeHtml(trainer.inviteCode)}</dd></div></dl>
      ${accountRemovalLink("trainer", username)}
      ${gallery ? `<ul class="admin-record-item">${gallery}</ul>` : "<p>No profile files uploaded.</p>"}
      ${workoutPhotos.length ? `<details class="admin-record-item"><summary>Workout photos (${workoutPhotos.length})</summary>
        <ul>${workoutPhotos.map(({ id }, index) => `<li><a href="${workoutPhotoUrl(trainer.id, id)}">Workout photo ${index + 1}</a></li>`).join("")}</ul></details>` : ""}`) +
    recordSection("Student links", studentRows ? `<table class="admin-table">
      <thead><tr><th scope="col">Student</th><th scope="col">Linked</th><th scope="col">Ended</th></tr></thead>
      <tbody>${studentRows}</tbody></table>` : "<p>No students have linked to this coach.</p>") +
    savedPlanRecords("diet", savedDiet) + savedPlanRecords("exercise", savedExercise);
}

export async function renderAdminRecords(params: URLSearchParams, now: Date) {
  const db = getDb();
  const trainer = params.get("trainer");
  if (trainer !== null) return trainerDetail(db, trainer, params);
  if (params.get("view") === "trainers") return trainerList(db, params);
  const username = params.get("user");
  if (username === null) return userList(db, params, now);
  const [user] = await usersWithPlans(db).where(and(eq(accounts.username, username), isNull(trainerProfiles.accountId))).limit(1);
  return user ? userDetail(db, user, params, now) : null;
}
