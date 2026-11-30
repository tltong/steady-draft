import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { dietLevelChanges, exerciseLevelChanges } from "@/db/schema";
import type { Commitment } from "./steady-levels";

type Database = ReturnType<typeof getDb>;
export type LevelChange = { week: string; level: number };

export async function readLevelChanges(
  db: Database, commitment: Commitment, planId: string, through: string, limit = -1,
) {
  const table = commitment === "diet" ? dietLevelChanges : exerciseLevelChanges;
  const id = commitment === "diet" ? "account_id" : "plan_id";
  return db.all<LevelChange>(sql`
    SELECT effective_week AS week, level FROM ${table}
    WHERE ${sql.identifier(id)} = ${planId} AND effective_week <= ${through}
    ORDER BY effective_week DESC LIMIT ${limit}
  `);
}

export function levelAnchor(start: string, week: string, changes: readonly LevelChange[]) {
  return changes.find(change => change.week <= week) ?? { week: start, level: 1 };
}
