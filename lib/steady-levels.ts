import { env } from "cloudflare:workers";
import { and, desc, eq, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { levelSettings } from "@/db/schema";
import { exerciseGoals, oppaWorkoutsWithoutSquatSessions, usesAssignedWorkouts, type OppaExerciseLevel } from "./exercise-goals";

type Database = ReturnType<typeof getDb>;
export type Commitment = typeof levelSettings.$inferSelect.commitment;
export type DietRule = { code: string; text: string };
export type DietLevels = DietRule[][];

export function defaultDietLevels(): DietLevels {
  const configured: { category: string; code: string; level: number; text: string; order: number; active: boolean }[] =
    JSON.parse(env.STEADY_DIET_RULES ?? "null");
  if (!Array.isArray(configured)) throw new Error("Diet commitments are unavailable");
  return [1, 2, 3, 4].map(level => configured
    .filter(rule => rule.category === "diet" && rule.active && rule.level === level)
    .sort((a, b) => a.order - b.order)
    .map(({ code, text }) => ({ code, text })));
}

export async function latestLevelSettings(db: Database, commitment: Commitment, week: string) {
  const [settings] = await db.select().from(levelSettings)
    .where(and(eq(levelSettings.commitment, commitment), lte(levelSettings.week, week)))
    .orderBy(desc(levelSettings.week)).limit(1);
  return settings;
}

export type LevelDefinition<T> = { ids: readonly number[]; levels: readonly T[] };

export function decodeLevelDefinition<T>(definition: string | undefined, fallback: () => readonly T[]): LevelDefinition<T> {
  const stored: T[] | LevelDefinition<T> = definition === undefined ? fallback().slice() : JSON.parse(definition);
  return Array.isArray(stored) ? { ids: stored.map((_, index) => index + 1), levels: stored } : stored;
}

async function levelsByWeek<T>(db: Database, commitment: Commitment, through: string, fallback: () => readonly T[]) {
  const rows = await db.select({ week: levelSettings.week, definition: levelSettings.definition })
    .from(levelSettings).where(and(eq(levelSettings.commitment, commitment), lte(levelSettings.week, through)))
    .orderBy(desc(levelSettings.week));
  const history = rows.map(row => ({ week: row.week, definition: decodeLevelDefinition(row.definition, fallback) }));
  let defaults: LevelDefinition<T> | undefined;
  return (week: string) => history.find(row => row.week <= week)?.definition ??
    (defaults ??= decodeLevelDefinition(undefined, fallback));
}

export function dietLevelsByWeek(db: Database, through: string) {
  return levelsByWeek(db, "diet", through, defaultDietLevels);
}

// Keep the requirements that applied to completed Oppa weeks.
const firstWeekWithoutRetiredExerciseGoals = "2026-11-23";

// Apply the thresholds saved for 30 Nov to the week already in progress at rollout.
// Keep the values fixed so later edits cannot recalculate that week's result.
const refreshedStepWeek = "2026-11-23";
const refreshedStepDays = new Map([[1, 5], [2, 5], [3, 5], [4, 6]]);

export async function exerciseGoalsByWeek(db: Database, through: string) {
  const goalsAt = await levelsByWeek<OppaExerciseLevel>(db, "exercise", through, () => exerciseGoals);
  return (week: string) => {
    const definition = goalsAt(week);
    if (week < firstWeekWithoutRetiredExerciseGoals) return definition;
    const levels = definition.levels.map((goal, index) => {
      const stepDays = week === refreshedStepWeek && goal.stepTarget === undefined
        ? goal.stepDays ?? refreshedStepDays.get(definition.ids[index]) : goal.stepDays;
      return usesAssignedWorkouts(goal)
        ? { ...goal, stepDays, workouts: oppaWorkoutsWithoutSquatSessions(goal.workouts) }
        : { steps: goal.steps, stepDays, stepTarget: goal.stepTarget,
          workoutMinutes: goal.workoutMinutes, workouts: goal.workouts, walkMinutes: 0 };
    });
    return { ...definition, levels };
  };
}
