import { and, asc, eq, isNotNull, isNull, like, sql } from "drizzle-orm";
import type { getDb } from "@/db";
import { coachMoments, trainerLinks, type CoachLevelUpKey, type CoachMessage, type CoachTrack } from "@/db/schema";
import type { signedInAccount } from "@/lib/steady-account";
import { readCommitments } from "@/lib/steady-programme";
import { readDietTimeline, readExerciseTimeline } from "@/lib/steady-timeline";

type Database = ReturnType<typeof getDb>;
type Student = NonNullable<Awaited<ReturnType<typeof signedInAccount>>>;
type Frame = { week: string; level: number; clearedLevel?: number; trainer?: unknown };

const photoPrefixes = {
  oppa: { diet: "steady-diet-coach", exercise: "steady-coach" },
  noona: { diet: "noona-diet", exercise: "noona-exercise" },
};

export function isLevelUpKey(key: unknown): key is CoachLevelUpKey {
  return typeof key === "string" && /^level-up:(diet|exercise):[a-zA-Z0-9_-]{1,80}:[1-4]$/.test(key);
}

export async function coachLevelUps(db: Database, student: Student, monday: string, now: Date) {
  const { diet, exercise } = await readCommitments(db, student.id);
  const [dietWeeks, exerciseWeeks] = await Promise.all([
    diet && diet.start <= monday ? readDietTimeline(db, student.id, diet.start, monday) : [],
    exercise && exercise.startDate <= monday ? readExerciseTimeline(db, exercise, monday) : [],
  ]);

  async function saveLevelUp(role: CoachTrack, revision: string | undefined, frame: Frame | undefined) {
    const level = frame?.clearedLevel;
    if (!frame || frame.trainer || !revision || !level || level > 4) return;
    const key = `level-up:${role}:${revision}:${level}`;
    if (!isLevelUpKey(key)) return;
    const team = student.coachTeam;
    const message: CoachMessage = {
      kind: "level-up", role, level, team, greetingName: student.greetingName,
      photo: `/assets/${photoPrefixes[team][role]}-cleared-${level}.webp`,
      quote: frame.level > level ? `Welcome to Level ${frame.level}.` : "Keep those habits going this week.",
    };
    // Preserve the original photo and wording through team changes, dismissal and deletion.
    await db.run(sql`
      INSERT INTO ${coachMoments} (account_id, day, kind, message, received_at)
      SELECT ${student.id}, ${frame.week}, ${key}, ${JSON.stringify(message)}, ${now.getTime()} WHERE NOT EXISTS (
        SELECT 1 FROM ${trainerLinks} WHERE student_id = ${student.id} AND ended_at IS NULL
      )
      ON CONFLICT (account_id, day, kind) DO NOTHING
    `);
  }

  await Promise.all([
    saveLevelUp("diet", diet?.revision, dietWeeks.at(-1)),
    saveLevelUp("exercise", exercise?.id, exerciseWeeks.at(-1)),
  ]);
  return db.select({ day: coachMoments.day, key: coachMoments.kind, moment: coachMoments.message }).from(coachMoments)
    .where(and(eq(coachMoments.accountId, student.id), like(coachMoments.kind, "level-up:%"),
      isNotNull(coachMoments.message), isNull(coachMoments.acknowledgedAt)))
    .orderBy(asc(coachMoments.day), asc(coachMoments.kind));
}
