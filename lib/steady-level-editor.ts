import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { levelSettings, oppaWorkoutPhotos } from "@/db/schema";
import { dateLabel, escapeHtml } from "./steady-admin";
import { exerciseGoals, exerciseWorkoutsForEditor, oppaWorkoutsWithoutSquatSessions, requiredStepDays, usesAssignedWorkouts,
  type ExerciseGoal, type OppaExerciseLevel } from "./exercise-goals";
import { decodeLevelDefinition, defaultDietLevels, latestLevelSettings, type Commitment, type DietLevels } from "./steady-levels";
import { isSameOriginJson } from "./steady-account";
import { planJson } from "./steady-programme";
import { readTrainerLevels } from "./trainer-model";

const maxLevels = 20;
const maxDietRules = 20;
const maxRuleLength = 180;
const fields = [
  { key: "steps", label: "Steps per day", min: 1, max: 100_000 },
  { key: "stepDays", label: "Days per week to meet step goal", min: 1, max: 7 },
  { key: "workoutMinutes", label: "Minutes per workout", min: 1, max: 1_440 },
  { key: "workouts", label: "Workouts per week", min: 1, max: 100 },
] as const;

function inputValue(form: URLSearchParams, name: string) {
  return form.get(name) ?? "";
}

function submittedDietRules(form: URLSearchParams, level: number) {
  const name = "rule-" + level;
  return form.has(name)
    ? form.getAll(name)
    : form.get("rules-" + level)?.split(/\r?\n/).filter(line => line.trim());
}

function parseDiet(form: URLSearchParams, ids: readonly number[]) {
  const diet: DietLevels = [];
  for (const level of ids) {
    const entries = submittedDietRules(form, level);
    if (!entries) return null;
    const rules = entries.map(entry => entry.replace(/\s*[\r\n]+\s*/g, " ").trim()).filter(Boolean);
    if (rules.length > maxDietRules || rules.some(rule => rule.length > maxRuleLength)) return null;
    diet.push(rules.map((text, index) => ({ code: level + String.fromCharCode(97 + index), text })));
  }
  return diet;
}

function parseExercise(form: URLSearchParams, ids: readonly number[]) {
  const goals: ExerciseGoal[] = [];
  for (const level of ids) {
    const entries: [keyof ExerciseGoal, number][] = [["walkMinutes", 0]];
    for (const { key, min, max } of fields) {
      const raw = form.get(key + "-" + level) ?? (key === "stepDays" ? "7" : "");
      const value = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) return null;
      entries.push([key, value]);
    }
    goals.push(Object.fromEntries(entries) as ExerciseGoal);
  }
  return goals;
}

function submittedIds(form: URLSearchParams, base: readonly number[]) {
  const raw = form.get("level-ids");
  if (raw === null) return base;
  if (!/^\d{1,2}(,\d{1,2})*$/.test(raw)) return null;
  const ids = raw.split(",").map(Number);
  if (ids.length > maxLevels || new Set(ids).size !== ids.length ||
      ids[0] !== base[0] || ids.at(-1) !== base.at(-1) ||
      ids.filter(id => base.includes(id)).join() !== base.join() ||
      ids.some(id => id < 1 || id > maxLevels)) return null;
  return ids;
}

function editorDefinition(commitment: Commitment, definition?: string) {
  return commitment === "diet"
    ? decodeLevelDefinition(definition, defaultDietLevels)
    : decodeLevelDefinition(definition, () => exerciseGoals);
}

function editDietRuleDraft(form: URLSearchParams, ids: readonly number[]) {
  const removing = form.has("remove-rule");
  const selection = removing ? form.get("remove-rule") : form.get("add-rule");
  const match = (removing ? /^(\d+):(\d+)$/ : /^(\d+)$/).exec(selection ?? "");
  if (!match) return "invalid";
  const level = Number(match[1]);
  if (!ids.includes(level)) return "invalid";
  const rules = submittedDietRules(form, level);
  if (!rules) return "invalid";
  const index = Number(match[2]);
  if (removing) {
    if (index >= rules.length) return "invalid";
    rules.splice(index, 1);
    if (!rules.length) rules.push("");
    form.set("focus-rule", `${level}-${Math.min(index, rules.length - 1)}`);
  } else {
    if (rules.length >= maxDietRules) return "invalid";
    rules.push("");
    form.set("focus-rule", `${level}-${rules.length - 1}`);
  }
  form.delete("rules-" + level);
  const name = "rule-" + level;
  form.delete(name);
  rules.forEach(rule => form.append(name, rule));
  return removing ? "rule-removed" : "rule-added";
}

export async function editLevelDraft(commitment: Commitment, week: string, form: URLSearchParams) {
  const settings = await latestLevelSettings(getDb(), commitment, week);
  if (form.get("week") !== week || form.get("revision") !== (settings?.week === week ? settings.revision : "")) return "stale";
  const base = editorDefinition(commitment, settings?.definition).ids;
  const ids = submittedIds(form, base);
  if (!ids) return "invalid";

  if (form.has("add-rule") || form.has("remove-rule")) {
    return commitment === "diet" ? editDietRuleDraft(form, ids) : "invalid";
  }

  if (form.has("cancel-insertion")) {
    const id = Number(form.get("cancel-insertion"));
    if (!ids.includes(id) || base.includes(id)) return "invalid";
    form.set("level-ids", ids.filter(level => level !== id).join());
    return "cancelled";
  }

  const position = Number(form.get("insert"));
  if (ids.length >= maxLevels || !Number.isInteger(position) || position < 1 || position >= ids.length) return "invalid";
  const previous = ids[position - 1];
  let id = 1;
  while (ids.includes(id)) id += 1;
  form.set("level-ids", [...ids.slice(0, position), id, ...ids.slice(position)].join());
  if (commitment === "diet") {
    form.set("rule-" + id, "");
  } else {
    for (const { key } of fields) {
      form.set(key + "-" + id, form.get(key + "-" + previous) ?? (key === "stepDays" ? "7" : ""));
    }
  }
  form.set("inserted-level", String(id));
  return "inserted";
}

export async function saveLevels(commitment: Commitment, week: string, form: URLSearchParams) {
  const db = getDb();
  const settings = await latestLevelSettings(db, commitment, week);
  const revision = form.get("revision");
  if (form.get("week") !== week || revision !== (settings?.week === week ? settings.revision : "")) return "stale";
  const ids = submittedIds(form, editorDefinition(commitment, settings?.definition).ids);
  if (!ids) return "invalid";
  const levels = commitment === "diet" ? parseDiet(form, ids) : parseExercise(form, ids);
  if (!levels) return "invalid";
  if (commitment === "exercise" && decodeLevelDefinition<OppaExerciseLevel>(settings?.definition, () => exerciseGoals)
    .levels.some(usesAssignedWorkouts)) return "stale";
  return saveLevelDefinition(db, commitment, week, revision, JSON.stringify({ ids, levels }));
}

async function saveLevelDefinition(
  db: ReturnType<typeof getDb>, commitment: Commitment, week: string, revision: string | null, definition: string,
) {
  const values = { commitment, week, definition, revision: crypto.randomUUID() };
  const [saved] = revision
    ? await db.update(levelSettings).set({ definition: values.definition, revision: values.revision })
      .where(and(eq(levelSettings.commitment, commitment), eq(levelSettings.week, week), eq(levelSettings.revision, revision)))
      .returning({ week: levelSettings.week })
    : await db.insert(levelSettings).values(values).onConflictDoNothing().returning({ week: levelSettings.week });
  return saved ? "saved" : "stale";
}

function exerciseEditorLevels(definition: ReturnType<typeof decodeLevelDefinition<OppaExerciseLevel>>) {
  return definition.levels.map((level, index) => {
    return { id: String(definition.ids[index]), steps: level.steps, stepDays: requiredStepDays(level),
      workouts: exerciseWorkoutsForEditor(level) };
  });
}

export async function oppaExerciseSettings(request: Request, week: string) {
  const db = getDb();
  const settings = await latestLevelSettings(db, "exercise", week);
  const revision = settings?.week === week ? settings.revision : "";
  const definition = decodeLevelDefinition<OppaExerciseLevel>(settings?.definition, () => exerciseGoals);
  if (request.method === "GET") {
    return planJson({ week, revision, levels: exerciseEditorLevels(definition) });
  }
  if (!isSameOriginJson(request)) return planJson({ error: "Open the exercise editor and try again." }, 403);
  if (Number(request.headers.get("content-length")) > 1_500_000) return planJson({ error: "The exercise plan is too large." }, 413);
  const raw = await request.text();
  if (raw.length > 1_500_000) return planJson({ error: "The exercise plan is too large." }, 413);
  const draft = await new Response(raw).json<{ week?: unknown; revision?: unknown; levels?: unknown }>().catch(() => null);
  const stale = { error: "The exercise plan or week changed. Reload the editor and try again." };
  if (draft?.week !== week || draft.revision !== revision) return planJson(stale, 409);
  const invalid = { error: "Enter a step goal with 1–7 goal days per week, or at least one complete workout per level." };
  if (!Array.isArray(draft.levels) || draft.levels.length > maxLevels ||
      !draft.levels.every(level => level && typeof level === "object" && typeof level.id === "string" && /^\d{1,2}$/.test(level.id))) {
    return planJson(invalid, 400);
  }
  const ids = submittedIds(new URLSearchParams({ "level-ids": draft.levels.map(level => level.id).join() }), definition.ids);
  const checked = readTrainerLevels("exercise", draft.levels.map(level => ({
    ...level, id: crypto.randomUUID(), stepTarget: 100, walkMinutes: 0, walkTarget: 100,
  })), 100);
  if (!ids || !checked || checked.some(level => level.workouts.some(workout => !workout.category))) return planJson(invalid, 400);
  const levels = checked.map(level => ({
    steps: level.steps, stepDays: requiredStepDays(level), workouts: oppaWorkoutsWithoutSquatSessions(level.workouts),
  }));
  if (levels.some(level => !level.steps && !level.workouts.length)) return planJson(invalid, 400);
  const photoIds = [...new Set(levels.flatMap(level => level.workouts.flatMap(workout => workout.photos ?? [])))];
  for (let start = 0; start < photoIds.length; start += 90) {
    const group = photoIds.slice(start, start + 90);
    const files = await db.select({ id: oppaWorkoutPhotos.id }).from(oppaWorkoutPhotos).where(inArray(oppaWorkoutPhotos.id, group));
    if (files.length !== group.length) return planJson({ error: "One or more exercise photos are unavailable." }, 400);
  }
  const result = await saveLevelDefinition(db, "exercise", week, revision, JSON.stringify({ ids, levels }));
  return result === "saved" ? planJson({ saved: true }) : planJson(stale, 409);
}

export function renderOppaExerciseEditor(week: string, saved: boolean) {
  return `<nav class="plan-tabs" aria-label="Level settings">
    <a href="/admin/levels?type=diet">Diet</a><a href="/admin/levels?type=exercise" aria-current="page">Exercise</a>
  </nav>
  <div class="level-intro">
    <p>Edits take effect Monday, ${dateLabel(week)}.</p>
    ${saved ? `<p role="status">Saved for Monday, ${dateLabel(week)}.</p>` : ""}
  </div>
  <p id="trainer-status" role="status">Loading exercise levels…</p>
  <p id="trainer-error" class="diet-error" role="alert" hidden></p>
  <div id="trainer-content"></div>
  <script type="module" src="/trainer.js"></script>`;
}

function dietRuleFields(level: number, levelNumber: number, rules: readonly string[], focus: string | null) {
  const entries = rules.length ? rules.slice(0, maxDietRules) : [""];
  const controls = entries.map((rule, index) => {
    const row = `${level}-${index}`;
    const label = `rule ${index + 1} for Level ${levelNumber}`;
    return `<div class="level-rule">
      <textarea name="rule-${level}" rows="2" maxlength="${maxRuleLength}" placeholder="Enter a rule"
        aria-label="Diet ${label}"${row === focus ? " autofocus" : ""}>${escapeHtml(rule)}</textarea>
      ${entries.length > 1 || rule ? `<button class="account-button" name="remove-rule" type="submit"
        value="${level}:${index}" formnovalidate aria-label="Remove ${label}">Remove</button>` : ""}
    </div>`;
  }).join("");
  return `<div class="level-rules">${controls}
    ${entries.length < maxDietRules ? `<button class="account-button" name="add-rule" type="submit" value="${level}"
      formnovalidate aria-label="Add rule to Level ${levelNumber}">Add rule</button>` : ""}
  </div>`;
}

export async function renderLevelEditor(
  commitment: Commitment, week: string, status: string | null, attempt?: URLSearchParams,
) {
  const settings = await latestLevelSettings(getDb(), commitment, week);
  const diet = commitment === "diet";
  const draft = settings?.week === week;
  const date = dateLabel(week);
  const definition = editorDefinition(commitment, settings?.definition);
  const values = new Map(definition.ids.map((id, index) => [id, definition.levels[index]]));
  const ids = attempt ? submittedIds(attempt, definition.ids) ?? definition.ids : definition.ids;
  const added = status === "inserted" ? Number(attempt?.get("inserted-level")) : 0;
  const focusRule = status === "rule-added" || status === "rule-removed" ? attempt?.get("focus-rule") : null;
  const controls = ids.map((level, index) => {
    const fieldGroup = (title: string, group: readonly (typeof fields)[number][]) =>
      `<section class="trainer-exercise-section"><h3>${title}</h3><div class="level-goals">${group.map(({ key, label, min, max }) => {
        const id = key + "-" + level;
        const goal = values.get(level) as ExerciseGoal | undefined;
        const value = key === "stepDays" ? requiredStepDays(goal ?? {}) : goal?.[key];
        return `<label for="${id}">${label}
          <input id="${id}" name="${id}" type="number" min="${min}" max="${max}" required${level === added && key === "steps" ? " autofocus" : ""}
            value="${escapeHtml(attempt?.get(id) ?? String(value ?? ""))}">
        </label>`;
      }).join("")}</div></section>`;
    const field = diet
      ? dietRuleFields(level, index + 1,
        (attempt && submittedDietRules(attempt, level)) ??
          (values.get(level) as DietLevels[number] | undefined)?.map(rule => rule.text) ?? [],
        focusRule ?? (level === added ? `${level}-0` : null),
      )
      : fieldGroup("Daily steps", fields.slice(0, 2)) + fieldGroup("Workouts", fields.slice(2));
    const next = index + 2;
    const insert = index < ids.length - 1 && ids.length < maxLevels
      ? `<button class="account-button level-insert" name="insert" type="submit" value="${index + 1}" formnovalidate
          aria-label="Insert level between Levels ${index + 1} and ${next}">Insert level</button>` : "";
    const cancel = definition.ids.includes(level) ? ""
      : `<button class="account-button level-cancel" name="cancel-insertion" type="submit" value="${level}" formnovalidate
          aria-label="Cancel insertion of Level ${index + 1}">Cancel insertion</button>`;
    return `<fieldset class="diet-panel"><legend>Level ${index + 1}</legend>${field}${cancel}</fieldset>${insert}`;
  }).join("");

  const problem = status === "invalid"
    ? (diet ? "Use up to 20 rules per level and 180 characters per rule." : "Enter a whole number within the allowed range for each target.")
    : status === "stale" ? "These settings changed since you opened the page. Review the values below and try again." : "";
  return `<nav class="plan-tabs" aria-label="Level settings">
    <a href="/admin/levels?type=diet"${diet ? ' aria-current="page"' : ""}>Diet</a>
    <a href="/admin/levels?type=exercise"${diet ? "" : ' aria-current="page"'}>Exercise</a>
  </nav>
  <div class="level-intro">
    <p>${draft ? `Scheduled to take effect Monday, ${date}.` : `Edits take effect Monday, ${date}.`}</p>
    ${diet ? "<p>Each level includes the rules from earlier levels.</p>" : ""}
    ${status === "saved" && draft ? `<p role="status">Saved for Monday, ${date}.</p>` : ""}
    ${status === "inserted" ? '<p role="status">Level added to the draft. Edit it, then save your changes.</p>' : ""}
    ${status === "cancelled" ? '<p role="status">Insertion cancelled.</p>' : ""}
    ${status === "rule-removed" ? '<p role="status">Rule removed from the draft. Save to apply the change.</p>' : ""}
    ${problem ? `<p class="diet-error" role="alert">${problem}</p>` : ""}
  </div>
  <form class="level-editor" action="/admin/levels?type=${commitment}" method="post">
    <input type="hidden" name="week" value="${week}">
    <input type="hidden" name="revision" value="${draft ? escapeHtml(settings.revision) : ""}">
    <input type="hidden" name="level-ids" value="${ids.join()}">
    ${controls}
    <button class="button" type="submit">Save ${commitment} levels</button>
  </form>`;
}
