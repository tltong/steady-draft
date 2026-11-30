import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { CalorieComparison, CalorieEstimate, CalorieProfile } from "@/lib/calorie-estimate";
import type { CalorieDraftMeals } from "@/lib/steady-calorie-drafts";

export const accounts = sqliteTable("accounts", {
  id: text().primaryKey(),
  username: text().notNull().unique(),
  pinSalt: text("pin_salt").notNull(),
  pinHash: text("pin_hash").notNull(),
  onboarding: text({ enum: ["choose", "oppa"] }),
  coachTeam: text("coach_team", { enum: ["oppa", "noona"] }).notNull().default("oppa"),
  greetingName: text("greeting_name"),
});

export type CoachDailyKind = "welcome" | "diet" | "exercise";
export type CoachTrack = Exclude<CoachDailyKind, "welcome">;
export type CoachLevelUpKey = `level-up:${CoachTrack}:${string}:${number}`;

export type CoachMessage = {
  role: CoachTrack;
  team: "oppa" | "noona";
  photo: string;
  quote: string;
  greetingName: string | null;
} & ({ kind: CoachDailyKind } | { kind: "level-up"; level: number });

export const coachMoments = sqliteTable("coach_moments", {
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  day: text().notNull(),
  kind: text().$type<CoachDailyKind | CoachLevelUpKey>().notNull(),
  message: text({ mode: "json" }).$type<CoachMessage>(),
  receivedAt: integer("received_at"),
  acknowledgedAt: integer("acknowledged_at"),
}, table => [primaryKey({ columns: [table.accountId, table.day, table.kind] })]);

export const sessions = sqliteTable("account_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  expiresAt: integer("expires_at").notNull(),
}, table => [index("account_sessions_expiry").on(table.expiresAt)]);

export const authLimits = sqliteTable("auth_limits", {
  bucket: text().primaryKey(),
  attempts: integer().notNull(),
  expiresAt: integer("expires_at").notNull(),
}, table => [index("auth_limits_expiry").on(table.expiresAt)]);

export const dietPlans = sqliteTable("diet_plans", {
  accountId: text("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  startDate: text("start_date").notNull(),
  revision: text(),
});

export const dietDays = sqliteTable("diet_days", {
  accountId: text("account_id").notNull().references(() => dietPlans.accountId, { onDelete: "cascade" }),
  date: text().notNull(),
  checkedRules: text("checked_rules", { mode: "json" }).$type<Record<string, true>>(),
  completed: integer({ mode: "boolean" }).notNull().default(true),
}, table => [primaryKey({ columns: [table.accountId, table.date] })]);

export const exercisePlans = sqliteTable("exercise_plans", {
  id: text().primaryKey(),
  accountId: text("account_id").notNull().unique().references(() => accounts.id, { onDelete: "cascade" }),
  startDate: text("start_date").notNull(),
});

export const exerciseWeeks = sqliteTable("exercise_weeks", {
  planId: text("plan_id").notNull().references(() => exercisePlans.id, { onDelete: "cascade" }),
  week: text("week_start").notNull(),
  steps: integer().notNull().default(0),
  walks: integer().notNull().default(0),
  workouts: integer().notNull().default(0),
  squatSessions: integer("squat_sessions").notNull().default(0),
}, table => [primaryKey({ columns: [table.planId, table.week] })]);

export const levelSettings = sqliteTable("level_settings", {
  commitment: text({ enum: ["diet", "exercise"] }).notNull(),
  week: text("effective_week").notNull(),
  definition: text().notNull(),
  revision: text().notNull(),
}, table => [primaryKey({ columns: [table.commitment, table.week] })]);

export const dietLevelChanges = sqliteTable("diet_level_changes", {
  accountId: text("account_id").notNull().references(() => dietPlans.accountId, { onDelete: "cascade" }),
  week: text("effective_week").notNull(),
  level: integer().notNull(),
}, table => [primaryKey({ columns: [table.accountId, table.week] })]);

export const exerciseLevelChanges = sqliteTable("exercise_level_changes", {
  planId: text("plan_id").notNull().references(() => exercisePlans.id, { onDelete: "cascade" }),
  week: text("effective_week").notNull(),
  level: integer().notNull(),
}, table => [primaryKey({ columns: [table.planId, table.week] })]);

export const trainerProfiles = sqliteTable("trainer_profiles", {
  accountId: text("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  displayName: text("display_name").notNull(),
  inviteCode: text("invite_code").notNull().unique(),
  dietTemplate: text("diet_template"),
});

export const trainerExerciseTemplates = sqliteTable("trainer_exercise_templates", {
  id: text().primaryKey(),
  trainerId: text("trainer_id").notNull().references(() => trainerProfiles.accountId, { onDelete: "cascade" }),
  name: text().notNull(),
  definition: text().notNull(),
  revision: text().notNull(),
}, table => [index("trainer_exercise_templates_owner_name").on(table.trainerId, table.name)]);

export const trainerDietPlans = sqliteTable("trainer_diet_plans", {
  id: text().primaryKey(),
  trainerId: text("trainer_id").notNull().references(() => trainerProfiles.accountId, { onDelete: "cascade" }),
  name: text().notNull(),
  definition: text().notNull(),
  revision: text().notNull(),
}, table => [index("trainer_diet_plans_owner_name").on(table.trainerId, table.name)]);

export const trainerLinks = sqliteTable("trainer_links", {
  id: text().primaryKey(),
  trainerId: text("trainer_id").notNull().references(() => trainerProfiles.accountId, { onDelete: "cascade" }),
  studentId: text("student_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  startedAt: integer("started_at").notNull(),
  endedAt: integer("ended_at"),
}, table => [
  uniqueIndex("trainer_links_active_student").on(table.studentId).where(sql`ended_at IS NULL`),
  index("trainer_links_trainer").on(table.trainerId, table.endedAt),
]);

export const trainerPlans = sqliteTable("trainer_plan_versions", {
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  track: text({ enum: ["diet", "exercise"] }).notNull(),
  week: text("effective_week").notNull(),
  linkId: text("link_id").notNull().references(() => trainerLinks.id, { onDelete: "cascade" }),
  definition: text(),
  startingLevel: text("starting_level"),
  planName: text("plan_name"),
  sourcePlanId: text("source_plan_id"),
  newPlan: integer("new_plan", { mode: "boolean" }),
  revision: text().notNull(),
}, table => [primaryKey({ columns: [table.accountId, table.track, table.week] })]);

export const trainerWorkoutLogs = sqliteTable("trainer_workout_logs", {
  planId: text("plan_id").notNull().references(() => exercisePlans.id, { onDelete: "cascade" }),
  week: text("week_start").notNull(),
  workout: text("workout_id").notNull(),
  session: integer().notNull(),
  date: text().notNull(),
}, table => [primaryKey({ columns: [table.planId, table.week, table.workout, table.session] })]);

export const trainerWorkoutPhotos = sqliteTable("trainer_workout_photos", {
  id: text().primaryKey(),
  trainerId: text("trainer_id").notNull().references(() => trainerProfiles.accountId, { onDelete: "cascade" }),
});

export const oppaWorkoutPhotos = sqliteTable("oppa_workout_photos", {
  id: text().primaryKey(),
});

export const trainerFileCleanups = sqliteTable("trainer_file_cleanups", {
  accountId: text("account_id").primaryKey().notNull(),
});

export const trainerFiles = sqliteTable("trainer_files", {
  trainerId: text("trainer_id").notNull().references(() => trainerProfiles.accountId, { onDelete: "cascade" }),
  slot: text().notNull(),
  objectKey: text("object_key").notNull(),
}, table => [primaryKey({ columns: [table.trainerId, table.slot] })]);

export const trainerPhotoGenerations = sqliteTable("trainer_photo_generations", {
  trainerId: text("trainer_id").notNull().references(() => trainerProfiles.accountId, { onDelete: "cascade" }),
  slot: text().notNull(),
  claim: text().notNull(),
  expiresAt: integer("expires_at"),
}, table => [primaryKey({ columns: [table.trainerId, table.slot] })]);

export const weightEntries = sqliteTable("weight_entries", {
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  period: text().notNull(),
  grams: integer().notNull(),
  updatedAt: integer("updated_at").notNull(),
}, table => [primaryKey({ columns: [table.accountId, table.period] })]);

export const calorieReviews = sqliteTable("calorie_reviews", {
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  week: text().notNull(),
  day: text().notNull(),
  estimate: text({ mode: "json" }).$type<CalorieEstimate>(),
  comparison: text({ mode: "json" }).$type<CalorieComparison>(),
  profile: text({ mode: "json" }).$type<CalorieProfile>(),
  profileSavedAt: integer("profile_saved_at"),
  finished: integer({ mode: "boolean" }).notNull().default(false),
  claim: text(),
  claimExpiresAt: integer("claim_expires_at"),
}, table => [primaryKey({ columns: [table.accountId, table.week] })]);

export const calorieDrafts = sqliteTable("calorie_drafts", {
  accountId: text("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  week: text().notNull(),
  day: text().notNull(),
  note: text().notNull(),
  meals: text({ mode: "json" }).$type<CalorieDraftMeals>().notNull(),
  revision: text().notNull(),
});
