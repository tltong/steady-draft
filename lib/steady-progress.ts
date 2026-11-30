import type { getDb } from "@/db";
import { planCalendar } from "./diet-calendar";
import { programmeCommitments } from "./steady-programme";
import { inMaintenance, readDietTimeline, readExerciseTimeline } from "./steady-timeline";
import { readCalorieReviews } from "./steady-calorie-reviews";
import { readWeight } from "./steady-weight";

type DietWeek = Awaited<ReturnType<typeof readDietTimeline>>[number];
type ExerciseWeek = Awaited<ReturnType<typeof readExerciseTimeline>>[number];
type CalorieReview = Awaited<ReturnType<typeof readCalorieReviews>>[number];
type WeeklyProgress = { week: string; diet?: DietWeek; exercise?: ExerciseWeek; grams?: number; calories?: CalorieReview };

export async function readProgress(db: ReturnType<typeof getDb>, accountId: string, now: Date) {
  const { monday, today } = planCalendar(now);
  const { diet, exercise, gates } = await programmeCommitments(db, accountId, now);
  const dietStart = gates.diet && gates.diet.state !== "paused" ? null : diet?.start ?? null;
  const exerciseStart = gates.exercise && gates.exercise.state !== "paused" ? null : exercise?.startDate ?? null;
  const [dietHistory, exerciseHistory, weights, calorieReviews] = await Promise.all([
    dietStart && dietStart <= monday ? readDietTimeline(db, accountId, dietStart, monday) : [],
    exercise && exerciseStart && exerciseStart <= monday ? readExerciseTimeline(db, exercise, monday) : [],
    readWeight(accountId),
    readCalorieReviews(db, accountId),
  ]);
  const maintaining = !gates.diet && !gates.exercise && inMaintenance(dietHistory.at(-1), exerciseHistory.at(-1));
  const weeks = new Map<string, WeeklyProgress>();
  const row = (week: string): WeeklyProgress => {
    const existing = weeks.get(week);
    if (existing) return existing;
    const entry = { week };
    weeks.set(week, entry);
    return entry;
  };
  for (const frame of dietHistory) row(frame.week).diet = frame;
  for (const frame of exerciseHistory) row(frame.week).exercise = frame;
  for (const { period, grams } of weights) {
    if (period !== "start") row(period).grams = grams;
  }
  for (const review of calorieReviews) row(review.week).calories = review;
  let wasMaintaining = false;
  const history = [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)).map(({ week, diet, exercise, grams, calories }) => {
    const maintenance = inMaintenance(diet, exercise);
    const maintenanceMilestone = maintenance && !wasMaintaining;
    wasMaintaining = maintenance;
    const goal = exercise?.customExercise ?? exercise?.goal;
    const workouts = exercise?.customExercise?.workouts;
    const dietChecks = diet && `${diet.weeklyProgress.completed} / ${diet.weeklyProgress.total} check-ins`;
    const exerciseChecks = exercise && [
      goal?.steps && `${exercise.days.filter(day => day.steps).length} / ${goal.stepDays} step days`,
      workouts?.length ? `${workouts.reduce((total, workout) => total + workout.sessions.length, 0)} / ${workouts.reduce((total, workout) => total + workout.times, 0)} workouts`
        : exercise.goal?.workouts && `${exercise.counts.workouts} / ${exercise.goal.workouts} workouts`,
      goal?.walkMinutes && `${exercise.days.filter(day => day.walks).length} walk days`,
    ].filter(Boolean).join(" · ");
    const status = (frame: DietWeek | ExerciseWeek | undefined, checks?: string) => frame && ({
      plan: frame.trainer ? frame.trainer.planName || "Coach plan" : "Default plan",
      levelCount: frame.levelCount, checks, completed: Boolean(frame.completedWeek), milestone: week < monday && frame.finalCleared,
    });
    return {
      week, grams, calories, diet: diet?.level, exercise: exercise?.level,
      dietStatus: status(diet, dietChecks), exerciseStatus: status(exercise, exerciseChecks), maintenance, maintenanceMilestone,
      dietDetail: diet && { rules: diet.rules, target: diet.target, weeklyProgress: diet.weeklyProgress, days: diet.days },
      exerciseDetail: exercise && {
        completed: exercise.completed, days: exercise.days, counts: exercise.counts,
        goal: exercise.goal && {
          steps: exercise.goal.steps, stepDays: exercise.goal.stepDays, walkMinutes: exercise.goal.walkMinutes,
          workouts: exercise.goal.workouts, workoutMinutes: exercise.goal.workoutMinutes,
        },
        customExercise: exercise.customExercise && {
          steps: exercise.customExercise.steps, stepDays: exercise.customExercise.stepDays,
          walkMinutes: exercise.customExercise.walkMinutes, walkDays: exercise.customExercise.walkDays,
          workouts: exercise.customExercise.workouts.map(({ name, category, minutes, sets, reps, times, sessions }) =>
            ({ name, category, minutes, sets, reps, times, sessions })),
        },
      },
    };
  });
  return {
    starts: { diet: dietStart, exercise: exerciseStart },
    startingGrams: weights.find(({ period }) => period === "start")?.grams ?? null,
    weeks: history, maintaining, today,
  };
}
