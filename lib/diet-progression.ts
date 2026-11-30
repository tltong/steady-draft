import { addDays, datesOfWeek, mondayOf, nextLevelId } from "./diet-calendar";
import type { DietRule, LevelDefinition } from "./steady-levels";

export type DietCheckIn = { completed: boolean; checkedRules: Record<string, true> | null };
type DietLevelsAt = (week: string) => LevelDefinition<DietRule[]>;

export function rulesForDietLevel(definition: LevelDefinition<DietRule[]>, levelId: number) {
  return definition.levels.slice(0, definition.ids.indexOf(levelId) + 1).flat();
}

export function checkedDietRules(day: DietCheckIn | undefined, rules: readonly DietRule[]) {
  const checks = day?.checkedRules;
  if (checks) return rules.filter(rule => Object.hasOwn(checks, rule.code)).map(rule => rule.code);
  return day?.completed ? rules.map(rule => rule.code) : [];
}

export function dietWeekScore(week: string, rules: readonly DietRule[], days: ReadonlyMap<string, DietCheckIn>, threshold = 80) {
  const dates = datesOfWeek(week);
  const total = dates.length * Math.max(1, rules.length);
  const completed = dates.reduce((sum, date) => {
    const day = days.get(date);
    return sum + (rules.length ? checkedDietRules(day, rules).length : Number(day?.completed ?? false));
  }, 0);
  return { completed, total, required: Math.ceil(total * threshold / 100) };
}

export function currentDietLevel(
  start: string, currentMonday: string, days: ReadonlyMap<string, DietCheckIn>, levelsAt: DietLevelsAt,
  initialId = 1,
) {
  let levelId = initialId;
  let clearedLevel: number | undefined;
  const recordedWeeks = new Set([...days.keys()].sort().map(mondayOf));
  for (const week of recordedWeeks) {
    if (week >= currentMonday) break;
    if (week < start) continue;
    const definition = levelsAt(week);
    if (levelId === definition.ids.at(-1)) break;
    const score = dietWeekScore(week, rulesForDietLevel(definition, levelId), days);
    if (score.completed >= score.required) {
      const nextWeek = addDays(week, 7);
      if (nextWeek === currentMonday) clearedLevel = definition.ids.indexOf(levelId) + 1;
      levelId = nextLevelId(levelId, levelsAt(nextWeek).ids);
    }
  }
  return { levelId, clearedLevel };
}
