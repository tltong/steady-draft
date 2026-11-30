import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { coachMoments, trainerLinks, type CoachDailyKind, type CoachMessage } from "@/db/schema";
import content from "@/lib/coach-moment-content.json";
import { coachLevelUps, isLevelUpKey } from "@/lib/steady-coach-milestones";
import { planCalendar } from "@/lib/diet-calendar";
import { isSameOriginJson, signedInAccount } from "@/lib/steady-account";
import { activeTrainerLink, planJson as json, readCommitments } from "@/lib/steady-programme";
import { readDietTimeline, readExerciseTimeline } from "@/lib/steady-timeline";

export const dynamic = "force-dynamic";

function messageDay(day: unknown): day is string {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day);
}

function rotationIndex(key: string, size: number) {
  let hash = 0;
  for (const character of key) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) | 0;
  return (hash >>> 0) % size;
}

function messageFor(team: keyof typeof content.photos, role: "diet" | "exercise", kind: CoachDailyKind, day: string, id: string) {
  const pool = content.photos[team][role][kind === "welcome" ? "morning" : "endearing"];
  const weekday = (date: string) => new Date(date + "T00:00:00Z").getUTCDay();
  const dated = content.quotes.filter(quote => quote.date === day);
  const sameWeekday = content.quotes.filter(quote => weekday(quote.date) === weekday(day));
  const choices = dated.length ? dated : sameWeekday.length ? sameWeekday : content.quotes;
  if (!pool.length || !choices.length) return null;
  const field = kind === "welcome" ? "morning" : team === "oppa" ? "forWoman" : "forMan";
  const primary = choices[rotationIndex(id + day, choices.length)][field];
  const alternatives = kind === "exercise" ? sameWeekday.filter(quote => quote[field] !== primary) : [];
  const quote = alternatives.length ? alternatives[rotationIndex(id + day + kind, alternatives.length)][field] : primary;
  return { kind, role, team, photo: pool[rotationIndex(id + day + kind, pool.length)], quote };
}

async function reachedDailyTarget(db: ReturnType<typeof getDb>, id: string, kind: "diet" | "exercise", day: string, monday: string) {
  const { diet, exercise } = await readCommitments(db, id);
  if (kind === "diet") {
    if (!diet || diet.start > day) return false;
    const frame = (await readDietTimeline(db, id, diet.start, monday)).at(-1);
    if (!frame || !frame.rules.length) return false;
    return frame.days.find(entry => entry.date === day)?.checkedRules.length === frame.rules.length;
  }
  if (!exercise || exercise.startDate > day) return false;
  const frame = (await readExerciseTimeline(db, exercise, monday)).at(-1);
  return Boolean((frame?.customExercise ?? frame?.goal)?.steps &&
    frame?.days.find(entry => entry.date === day)?.steps);
}

export async function GET(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer || account.onboarding) return json({ error: "Sign in to your student account." }, 401);
    if (account.coachLinked) return json({ error: "Coach messages are available with the Oppa and Noona teams." }, 403);

    const db = getDb();
    const before = new URL(request.url).searchParams.get("before");
    if (before && !messageDay(before)) return json({ error: "Choose a valid message date." }, 400);
    const accountHistory = and(eq(coachMoments.accountId, account.id), isNotNull(coachMoments.message));
    const days = await db.selectDistinct({ day: coachMoments.day }).from(coachMoments)
      .where(and(accountHistory, before ? lt(coachMoments.day, before) : undefined))
      .orderBy(desc(coachMoments.day)).limit(21);
    const page = days.slice(0, 20).map(({ day }) => day);
    const messages = page.length ? await db.select({ day: coachMoments.day, key: coachMoments.kind, message: coachMoments.message })
      .from(coachMoments).where(and(accountHistory, inArray(coachMoments.day, page)))
      .orderBy(desc(coachMoments.day), desc(coachMoments.receivedAt), desc(coachMoments.kind)) : [];
    return json({ messages, older: days.length > 20 ? page.at(-1) : null });
  } catch (error) {
    console.error("Steady coach message history failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t load your coach messages." }, 503);
  }
}

export async function POST(request: Request) {
  if (!isSameOriginJson(request)) return json({ error: "Open your dashboard and try again." }, 403);
  if (Number(request.headers.get("content-length")) > 1024) return json({ error: "Request is too large." }, 413);
  const raw = await request.text();
  if (raw.length > 1024) return json({ error: "Request is too large." }, 413);
  const input = await new Response(raw).json<{ kind?: unknown; role?: unknown }>().catch(() => null);
  const kind = input?.kind;
  if (kind !== "welcome" && kind !== "diet" && kind !== "exercise") return json({ error: "Choose a coach message." }, 400);
  const role = kind === "welcome" ? (input?.role === "exercise" ? "exercise" : "diet") : kind;

  try {
    const account = await signedInAccount(request);
    if (!account) return json({ error: "Sign in to see your coach messages." }, 401);
    if (account.trainer || account.onboarding) return json({ moment: null });
    const db = getDb();
    const now = new Date();
    const { today, monday } = planCalendar(now);
    const [existing, link] = await Promise.all([
      db.select({ kind: coachMoments.kind }).from(coachMoments).where(and(
        eq(coachMoments.accountId, account.id), eq(coachMoments.day, today), eq(coachMoments.kind, kind),
      )).get(),
      activeTrainerLink(db, account.id),
    ]);
    if (link) return json({ moment: null });
    const milestones = kind === "welcome" ? await coachLevelUps(db, account, monday, now) : [];
    const levelUps = milestones.length ? { milestones } : {};
    if (existing) return json({ moment: null, ...levelUps });
    if (kind !== "welcome" && !await reachedDailyTarget(db, account.id, kind, today, monday)) return json({ moment: null });
    const moment = messageFor(account.coachTeam, role, kind, today, account.id);
    if (!moment) return json({ moment: null, ...levelUps });
    const message: CoachMessage = { ...moment, greetingName: account.greetingName };

    const [claimed] = await db.all(sql`
      INSERT INTO ${coachMoments} (account_id, day, kind, message, received_at)
      SELECT ${account.id}, ${today}, ${kind}, ${JSON.stringify(message)}, ${now.getTime()} WHERE NOT EXISTS (
        SELECT 1 FROM ${trainerLinks} WHERE student_id = ${account.id} AND ended_at IS NULL
      )
      ON CONFLICT (account_id, day, kind) DO NOTHING
      RETURNING kind
    `);
    return json({ ...(claimed ? { moment: message, day: today } : { moment: null }), ...levelUps });
  } catch (error) {
    console.error("Steady coach message request failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t load your coach message." }, 503);
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginJson(request)) return json({ error: "Open your dashboard and try again." }, 403);
  if (Number(request.headers.get("content-length")) > 1024) return json({ error: "Request is too large." }, 413);
  const raw = await request.text();
  if (raw.length > 1024) return json({ error: "Request is too large." }, 413);
  const input = await new Response(raw).json<{ day?: unknown; kind?: unknown }>().catch(() => null);
  const { day, kind } = input ?? {};
  if (!messageDay(day) || (kind !== "welcome" && kind !== "diet" && kind !== "exercise" && !isLevelUpKey(kind))) {
    return json({ error: "Choose a coach message." }, 400);
  }
  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer || account.onboarding) return json({ error: "Sign in to your student account." }, 401);
    if (account.coachLinked) return json({ error: "Coach messages are available with the Oppa and Noona teams." }, 403);

    // Keep the delivery record so a deleted message cannot be sent again.
    await getDb().update(coachMoments).set({ message: null, receivedAt: null }).where(and(
      eq(coachMoments.accountId, account.id), eq(coachMoments.day, day), eq(coachMoments.kind, kind),
      isNotNull(coachMoments.message),
    ));
    return json({ deleted: true });
  } catch (error) {
    console.error("Steady coach message deletion failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t delete the coach message. Try again." }, 503);
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginJson(request)) return json({ error: "Open your dashboard and try again." }, 403);
  if (Number(request.headers.get("content-length")) > 1024) return json({ error: "Request is too large." }, 413);
  const raw = await request.text();
  if (raw.length > 1024) return json({ error: "Request is too large." }, 413);
  const input = await new Response(raw).json<{ day?: unknown; key?: unknown }>().catch(() => null);
  const { day, key } = input ?? {};
  if (!messageDay(day) || !isLevelUpKey(key)) return json({ error: "Choose a level-up message." }, 400);

  try {
    const account = await signedInAccount(request);
    if (!account || account.trainer || account.onboarding) return json({ error: "Sign in to your student account." }, 401);
    if (account.coachLinked) return json({ error: "Coach messages are available with the Oppa and Noona teams." }, 403);
    await getDb().update(coachMoments).set({ acknowledgedAt: Date.now() }).where(and(
      eq(coachMoments.accountId, account.id), eq(coachMoments.day, day), eq(coachMoments.kind, key),
      isNull(coachMoments.acknowledgedAt),
    ));
    return json({ acknowledged: true });
  } catch (error) {
    console.error("Steady level-up acknowledgement failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t save your progress. Try again." }, 503);
  }
}
