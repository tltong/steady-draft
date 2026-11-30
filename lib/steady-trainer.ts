import { env } from "cloudflare:workers";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  accounts, trainerFiles, trainerLinks, trainerPhotoGenerations, trainerPlans, trainerProfiles,
} from "@/db/schema";
import { addDays, isPlanMonday, planCalendar } from "./diet-calendar";
import { isSameOriginJson, limitInviteLookup, signedInAccount, trainerPreviewSignature } from "./steady-account";
import { activeTrainerLink, planJson as json, programmeCommitments } from "./steady-programme";
import { effectiveCoachPlan, planVersions, readDietTimeline, readExerciseTimeline, versionAt } from "./steady-timeline";
import { adoptDefaultPlan, assignedSourcePlan, coachPlanLibrary, currentStudentAssignments, defaultCoachDiet, defaultCoachExercise, deleteLibraryPlan, exercisePlanError, importLegacyDietPlan, libraryExerciseLevels, ownsWorkoutPhotos,
  readSavedPlan, savedPlan, savedPlanIsCurrent, saveLibraryPlan } from "./steady-coach-plans";
import { readCalorieReviews } from "./steady-calorie-reviews";
import { readWeight } from "./steady-weight";
import { readProgress } from "./steady-progress";
import {
  mainProfilePhotoSlot, readTrainerLevels, trainerPhotoPrompt, trainerPoses, validId,
  type TrainerExerciseLevel, type TrainerLevel, type TrainerPose, type TrainerTrack,
} from "./trainer-model";

type Db = ReturnType<typeof getDb>;
type Account = NonNullable<Awaited<ReturnType<typeof signedInAccount>>>;
type Change = { action?: unknown; code?: unknown; student?: unknown; track?: unknown; levels?: unknown;
  startingLevel?: unknown; revision?: unknown; week?: unknown; name?: unknown; plan?: unknown;
  sourceRevision?: unknown; displayName?: unknown; linkId?: unknown };

export { activeTrainerLink } from "./steady-programme";

async function lookupProfile(db: Db, trainerId: string, viewerId?: string, owner = false) {
  const [profile, files, generations] = await Promise.all([
    db.select({ id: trainerProfiles.accountId, name: trainerProfiles.displayName })
      .from(trainerProfiles).where(eq(trainerProfiles.accountId, trainerId)).get(),
    db.select({ slot: trainerFiles.slot }).from(trainerFiles)
      .where(eq(trainerFiles.trainerId, trainerId)),
    owner ? db.select({ slot: trainerPhotoGenerations.slot, expiresAt: trainerPhotoGenerations.expiresAt })
      .from(trainerPhotoGenerations).where(eq(trainerPhotoGenerations.trainerId, trainerId)) : [],
  ]);
  if (!profile) return null;
  const expires = Math.floor(Date.now() / 1000) + 15 * 60;
  const preview = viewerId ? "?expires=" + expires + "&signature=" +
    await trainerPreviewSignature(viewerId, trainerId, expires) : "";
  const slots = new Set(files.map(file => file.slot));
  const used = new Set(generations.filter(entry => entry.expiresAt === null).map(entry => entry.slot));
  const url = (slot: string) => slots.has(slot) ? `/api/trainer-media/${trainerId}/${slot}${preview}` : null;
  return {
    ...profile, photos: [url(mainProfilePhotoSlot)], cv: url("cv"),
    poses: Object.fromEntries(Object.entries(trainerPoses).map(([pose, details]) => [pose, {
      name: details.name, url: url(pose),
      ...(owner ? { generationUsed: used.has(pose), prompt: trainerPhotoPrompt(pose as TrainerPose) } : {}),
    }])),
    reference: owner ? url("reference") : undefined,
  };
}

export async function trainerCoachProfile(db: Db, accountId: string, trainerId?: string) {
  const link = await activeTrainerLink(db, accountId, trainerId);
  if (!link) return null;
  const profile = await lookupProfile(db, link.trainerId);
  return profile && { name: profile.name, mainPhoto: profile.photos[0], poses: profile.poses };
}

async function trainerHome(db: Db, accountId: string, now: Date) {
  const { monday, firstMonday } = planCalendar(now);
  await importLegacyDietPlan(db, accountId);
  const [profile, details, students, defaultDiet, defaultExercise, savedDietPlans, savedExercisePlans] = await Promise.all([
    db.select().from(trainerProfiles).where(eq(trainerProfiles.accountId, accountId)).get(),
    lookupProfile(db, accountId, undefined, true),
    db.select({ id: accounts.id, username: accounts.username, greetingName: accounts.greetingName, linkedAt: trainerLinks.startedAt })
      .from(trainerLinks).innerJoin(accounts, eq(accounts.id, trainerLinks.studentId))
      .where(and(eq(trainerLinks.trainerId, accountId), isNull(trainerLinks.endedAt))).orderBy(asc(accounts.username)),
    defaultCoachDiet(db, firstMonday),
    defaultCoachExercise(db, firstMonday),
    coachPlanLibrary(db, accountId, "diet"),
    coachPlanLibrary(db, accountId, "exercise"),
  ]);
  const libraries = { diet: savedDietPlans, exercise: savedExercisePlans };
  const assignments = await currentStudentAssignments(db, accountId, monday, firstMonday, libraries);
  const counts = { diet: new Map<string, Set<string>>(), exercise: new Map<string, Set<string>>() };
  const byStudent = new Map<string, Array<{ track: TrainerTrack; name: string; week: string; scheduled: boolean }>>();
  for (const { studentId, track, sourcePlanId, planName, week } of assignments) {
    const names = byStudent.get(studentId) ?? [];
    names.push({ track, name: planName ?? "Coach plan", week, scheduled: week > monday });
    byStudent.set(studentId, names);
    if (sourcePlanId) {
      const linked = counts[track].get(sourcePlanId) ?? new Set<string>();
      linked.add(studentId);
      counts[track].set(sourcePlanId, linked);
    }
  }
  const list = (plans: typeof savedDietPlans, track: TrainerTrack) => plans.map(({ id, name, revision }) => ({
    id, name, revision, studentCount: counts[track].get(id)?.size ?? 0,
  }));
  return json({ profile: details, inviteCode: profile!.inviteCode,
    students: students.map(student => ({ ...student, plans: byStudent.get(student.id) ?? [] })), firstMonday,
    defaults: { diet: defaultDiet, exercise: defaultExercise.map(level => ({
      ...level, workouts: level.workouts.map(workout => ({ ...workout, photos: undefined })),
    })) },
    savedPlans: { diet: list(savedDietPlans, "diet"), exercise: list(savedExercisePlans, "exercise") },
    generationAvailable: Boolean(env.OPENAI_API_KEY) });
}

async function studentHome(db: Db, accountId: string, now: Date) {
  const { monday, firstMonday } = planCalendar(now);
  const [link, account, diet, exercise] = await Promise.all([
    activeTrainerLink(db, accountId),
    db.select({ coachTeam: accounts.coachTeam, username: accounts.username, greetingName: accounts.greetingName }).from(accounts).where(eq(accounts.id, accountId)).get(),
    planVersions(db, accountId, "diet", firstMonday), planVersions(db, accountId, "exercise", firstMonday),
  ]);
  const pending = [diet, exercise].some(versions => {
    const version = versionAt(versions, firstMonday);
    return version?.week === firstMonday && version.definition === null && versionAt(versions, monday)?.definition;
  });
  const scheduled = link && [diet, exercise].some(versions => {
    const version = versionAt(versions, firstMonday);
    return version?.week === firstMonday && version.linkId === link.id && version.definition;
  });
  return json({
    profile: link ? await lookupProfile(db, link.trainerId) : null,
    linkId: link?.id ?? null,
    studentName: link ? account?.greetingName || account?.username : undefined,
    coachTeam: account?.coachTeam ?? "oppa",
    returnMonday: pending ? firstMonday : null,
    scheduledMonday: scheduled ? firstMonday : null,
  });
}

async function readStudent(db: Db, trainerId: string, studentId: string, request: URL, now: Date) {
  const link = await activeTrainerLink(db, studentId, trainerId);
  if (!link) return json({ error: "Student unavailable." }, 404);
  const studentIdentity = db.select({ username: accounts.username, greetingName: accounts.greetingName })
    .from(accounts).where(eq(accounts.id, studentId)).get();
  if (request.searchParams.get("view") === "progress") {
    const [student, progress] = await Promise.all([studentIdentity, readProgress(db, studentId, now)]);
    if (!student || (await activeTrainerLink(db, studentId, trainerId))?.id !== link.id) {
      return json({ error: "Student unavailable." }, 404);
    }
    return json({ ...student, linkId: link.id, progress });
  }
  const { today, monday, firstMonday } = planCalendar(now);
  const [student, plans, dietVersions, exerciseVersions, weights, calorieReviews, dietLibrary, exerciseLibrary] = await Promise.all([
    studentIdentity,
    programmeCommitments(db, studentId, now),
    planVersions(db, studentId, "diet", firstMonday), planVersions(db, studentId, "exercise", firstMonday),
    readWeight(studentId),
    readCalorieReviews(db, studentId),
    coachPlanLibrary(db, trainerId, "diet"), coachPlanLibrary(db, trainerId, "exercise"),
  ]);
  const { diet, exercise } = plans;
  const dietStart = plans.gates.diet && plans.gates.diet.state !== "paused" ? undefined : diet?.start;
  const exerciseStart = plans.gates.exercise && plans.gates.exercise.state !== "paused" ? undefined : exercise?.startDate;
  const first = [dietStart, exerciseStart, ...calorieReviews.map(review => review.week)].filter((date): date is string => Boolean(date)).sort()[0];
  const requested = request.searchParams.get("week");
  const through = first && isPlanMonday(requested, first) && requested <= monday ? requested : monday;
  const [dietFrames, exerciseFrames] = await Promise.all([
    dietStart && dietStart <= through ? readDietTimeline(db, studentId, dietStart, through) : [],
    exercise && exerciseStart && exerciseStart <= through ? readExerciseTimeline(db, exercise, through) : [],
  ]);
  const pageSize = 12;
  const earliest = addDays(through, -7 * (pageSize - 1));
  const progress = new Map<string, {
    week: string; diet?: typeof dietFrames[number]; exercise?: typeof exerciseFrames[number];
  }>();
  for (const frame of dietFrames.slice(-pageSize)) progress.set(frame.week, { week: frame.week, diet: frame });
  for (const frame of exerciseFrames.slice(-pageSize)) {
    progress.set(frame.week, { ...progress.get(frame.week), week: frame.week, exercise: frame });
  }
  const editable = (versions: Awaited<ReturnType<typeof planVersions>>, library: typeof dietLibrary) => {
    const draft = versionAt(versions, firstMonday);
    const current = effectiveCoachPlan(versionAt(versions, monday), monday);
    const own = draft?.linkId === link.id && draft.definition;
    const levels = own ? JSON.parse(draft.definition!) as TrainerLevel[] : null;
    const sourceId = (version: typeof draft, assignedLevels: TrainerLevel[] | null) => version && assignedLevels
      ? assignedSourcePlan({ ...version, levelIds: assignedLevels.map(level => level.id) }, library) : null;
    const currentLevels = current?.linkId === link.id && current.definition && current !== draft
      ? JSON.parse(current.definition) as TrainerLevel[] : levels;
    return {
      levels, sourcePlanId: sourceId(draft, levels),
      startingLevel: own && draft.week === firstMonday ? draft.startingLevel : null,
      canContinue: current?.linkId === link.id && !(own && draft.week === firstMonday && draft.newPlan),
      planName: own ? draft.planName : null,
      effectiveWeek: own ? draft.week : null,
      active: current?.linkId === link.id ? {
        name: current.planName, week: current.week, sourcePlanId: sourceId(current, currentLevels),
        levels: current === draft ? undefined : currentLevels,
      } : null,
      revision: draft?.week === firstMonday ? draft.revision : null,
    };
  };
  if ((await activeTrainerLink(db, studentId, trainerId))?.id !== link.id) {
    return json({ error: "Student unavailable." }, 404);
  }
  return json({
    username: student?.username, greetingName: student?.greetingName, linkId: link.id, today, firstMonday, dietStart, exerciseStart,
    diet: editable(dietVersions, dietLibrary), exercise: editable(exerciseVersions, exerciseLibrary), weights,
    history: [...progress.values()].sort((a, b) => b.week.localeCompare(a.week)),
    calorieReviews: calorieReviews.filter(review => review.week >= earliest && review.week <= through)
      .sort((a, b) => b.week.localeCompare(a.week)),
    older: first && first < earliest ? addDays(earliest, -7) : null,
    newer: through < monday ? [addDays(through, pageSize * 7), monday].sort()[0] : null,
  });
}

async function submitStudentPlan(db: Db, trainerId: string, change: Change, now: Date) {
  if (!validId(change.student) || (change.track !== "diet" && change.track !== "exercise")) {
    return json({ error: "Choose a student and a plan." }, 400);
  }
  const { student, track } = change;
  const link = await activeTrainerLink(db, student, trainerId);
  if (!link) return json({ error: "Student unavailable." }, 404);
  const { firstMonday } = planCalendar(now);
  if (change.week !== firstMonday) return json({ error: "The week has changed. Reload the student’s plan." }, 409);
  const versions = await planVersions(db, student, track, firstMonday);
  const draft = versionAt(versions, firstMonday);
  const pendingRevision = draft?.week === firstMonday ? draft.revision : null;
  if (change.revision !== pendingRevision) return json({ error: "The student’s plan changed. Reload it before saving." }, 409);
  const monday = addDays(firstMonday, -7);
  const previous = effectiveCoachPlan(versionAt(versions, monday), monday);
  const canContinue = previous?.linkId === link.id &&
    !(draft?.week === firstMonday && draft.linkId === link.id && draft.newPlan);
  let planName = draft?.linkId === link.id && draft.definition ? draft.planName : null;
  let sourceStillAvailable = sql`1`;
  let sourceDefinition = draft?.linkId === link.id ? draft.definition : null;
  let sourcePlanId = draft?.linkId === link.id ? draft.sourcePlanId : null;
  const apply = change.action === "apply-plan";
  const selectPlan = change.plan !== null && change.plan !== undefined;
  if (apply || selectPlan) {
    const source = validId(change.plan) && await savedPlan(db, trainerId, track, change.plan);
    if (!source) return json({ error: "Choose one of your saved plans." }, 400);
    if (!apply && source.revision !== change.sourceRevision) {
      return json({ error: "The saved plan changed. Load it again before applying it." }, 409);
    }
    planName = source.name;
    sourcePlanId = source.id;
    sourceDefinition = apply && track === "exercise"
      ? JSON.stringify(libraryExerciseLevels(JSON.parse(source.definition)))
      : source.definition;
    sourceStillAvailable = savedPlanIsCurrent(trainerId, track, source.id, source.revision);
  } else if (draft?.linkId !== link.id || !draft.definition) {
    return json({ error: "Choose one of your saved plans before applying it." }, 400);
  }
  const levels = sourceDefinition && (apply || sourceDefinition === JSON.stringify(change.levels))
    ? JSON.parse(sourceDefinition) as TrainerLevel[]
    : readTrainerLevels(track, change.levels);
  if (!levels) return json({ error: track === "exercise" ? exercisePlanError : "Check the levels and their rules, then try again." }, 400);
  if (track === "exercise" && !await ownsWorkoutPhotos(db, trainerId, levels as TrainerExerciseLevel[])) {
    return json({ error: "One or more exercise photos are unavailable." }, 400);
  }
  if (!sourcePlanId && draft?.linkId === link.id && draft.definition) {
    const original = JSON.parse(draft.definition) as TrainerLevel[];
    sourcePlanId = assignedSourcePlan({ ...draft, levelIds: original.map(level => level.id) }, await coachPlanLibrary(db, trainerId, track));
  }
  const startingLevel = apply ? levels[0].id : change.startingLevel === "" && canContinue ? null : change.startingLevel;
  const newPlan = selectPlan || Boolean(draft?.week === firstMonday && draft.linkId === link.id && draft.newPlan);
  if (startingLevel !== null && !levels.some(level => level.id === startingLevel) ||
      startingLevel === null && !canContinue) {
    return json({ error: "Choose a starting level for the student." }, 400);
  }
  const revision = crypto.randomUUID();
  const [saved] = await db.all(sql`
    INSERT INTO ${trainerPlans} (account_id, track, effective_week, link_id, definition, starting_level, revision, plan_name, new_plan, source_plan_id)
    SELECT student_id, ${track}, ${firstMonday}, id, ${JSON.stringify(levels)}, ${startingLevel}, ${revision}, ${planName}, ${Number(newPlan)}, ${sourcePlanId}
    FROM ${trainerLinks}
    WHERE id = ${link.id} AND trainer_id = ${trainerId} AND ended_at IS NULL
      AND ${sourceStillAvailable}
      AND (${pendingRevision} IS NULL OR EXISTS (
        SELECT 1 FROM ${trainerPlans} WHERE account_id = ${student} AND track = ${track}
          AND effective_week = ${firstMonday} AND revision = ${pendingRevision}
      ))
    ON CONFLICT (account_id, track, effective_week) DO UPDATE SET link_id = excluded.link_id,
      definition = excluded.definition, starting_level = excluded.starting_level, revision = excluded.revision,
      plan_name = excluded.plan_name, new_plan = excluded.new_plan, source_plan_id = excluded.source_plan_id
      WHERE trainer_plan_versions.revision = ${pendingRevision}
    RETURNING revision
  `);
  return saved ? json({ firstMonday, revision, planName }) : json({ error: "The link or plan changed. Reload it before saving." }, 409);
}

async function endCoachLink(db: Db, link: NonNullable<Awaited<ReturnType<typeof activeTrainerLink>>>, now: Date) {
  const studentId = link.studentId;
  const { firstMonday } = planCalendar(now);
  // D1 batches execute as one transaction. Build the statements before executing.
  const statement = (track: TrainerTrack) => {
    // The guard is evaluated inside the batch so a stale request cannot affect a new link.
    return db.insert(trainerPlans).select(
      db.select({
        accountId: trainerLinks.studentId, track: sql<TrainerTrack>`${track}`.as("track"),
        week: sql<string>`${firstMonday}`.as("effective_week"), linkId: trainerLinks.id,
        definition: sql<null>`NULL`.as("definition"), startingLevel: sql<null>`NULL`.as("starting_level"),
        planName: sql<null>`NULL`.as("plan_name"),
        sourcePlanId: sql<null>`NULL`.as("source_plan_id"),
        newPlan: sql<null>`NULL`.as("new_plan"),
        revision: sql<string>`${crypto.randomUUID()}`.as("revision"),
      }).from(trainerLinks).where(and(eq(trainerLinks.id, link.id), isNull(trainerLinks.endedAt), sql`EXISTS (
        SELECT 1 FROM ${trainerPlans} WHERE account_id = ${studentId} AND track = ${track} AND link_id = ${link.id}
          AND effective_week <= ${firstMonday} AND definition IS NOT NULL
      )`)),
    ).onConflictDoUpdate({ target: [trainerPlans.accountId, trainerPlans.track, trainerPlans.week],
      set: { linkId: link.id, definition: null, startingLevel: null, planName: null, sourcePlanId: null, newPlan: null, revision: crypto.randomUUID() } });
  };
  const [, , ended] = await db.batch([
    statement("diet"), statement("exercise"),
    db.update(trainerLinks).set({ endedAt: now.getTime() })
      .where(and(eq(trainerLinks.id, link.id), isNull(trainerLinks.endedAt))).returning({ id: trainerLinks.id }),
  ]);
  return ended.length > 0;
}

async function disconnectStudent(db: Db, coachId: string, change: Change, now: Date) {
  if (!validId(change.student) || !validId(change.linkId)) return json({ error: "Choose a linked student." }, 400);
  const link = await activeTrainerLink(db, change.student, coachId);
  if (!link) return json({ error: "Student unavailable." }, 404);
  if (link.id !== change.linkId || !await endCoachLink(db, link, now)) {
    return json({ error: "The student’s coach link changed. Reopen the student’s page and try again." }, 409);
  }
  return json({ unlinked: true });
}

async function studentAction(db: Db, account: Account, change: Change, request: Request, now: Date) {
  if (change.action === "disconnect") {
    const link = await activeTrainerLink(db, account.id);
    if (!link) return studentHome(db, account.id, now);
    if (change.linkId !== undefined && change.linkId !== link.id) {
      return json({ error: "Your coach link changed. Reopen Coaches and try again." }, 409);
    }
    await endCoachLink(db, link, now);
    return studentHome(db, account.id, now);
  }
  if (change.action !== "preview" && change.action !== "link") return json({ error: "Choose an action." }, 400);
  const blocked = await limitInviteLookup(request, account.id);
  if (blocked) return blocked;
  const code = typeof change.code === "string" ? change.code.trim().toUpperCase() : "";
  if (!/^[A-Z0-9]{6}$/.test(code)) return json({ error: "Enter a six-character invite code." }, 400);
  const trainer = await db.select({ id: trainerProfiles.accountId }).from(trainerProfiles)
    .where(eq(trainerProfiles.inviteCode, code)).get();
  if (!trainer) return json({ error: "No coach matches this invite code." }, 404);
  if (change.action === "preview") return json({ profile: await lookupProfile(db, trainer.id, account.id) });
  const [linked] = await db.insert(trainerLinks).values({
    id: crypto.randomUUID(), trainerId: trainer.id, studentId: account.id, startedAt: now.getTime(),
  }).onConflictDoNothing().returning({ id: trainerLinks.id });
  if (!linked && (await activeTrainerLink(db, account.id))?.trainerId !== trainer.id) {
    return json({ error: "Unlink your current coach before linking a different coach." }, 409);
  }
  return studentHome(db, account.id, now);
}

export async function trainerResponse(request: Request) {
  try {
    const account = await signedInAccount(request);
    if (!account) return json({ error: "Sign in to Steady." }, 401);
    const db = getDb();
    const now = new Date();
    const url = new URL(request.url);
    if (request.method === "GET") {
      const plan = url.searchParams.get("saved-plan") ?? url.searchParams.get("exercise-template");
      if (plan !== null) {
        const track = url.searchParams.has("exercise-template") ? "exercise" : url.searchParams.get("track");
        if (!account.trainer || track !== "diet" && track !== "exercise") return json({ error: "Saved plan unavailable." }, 404);
        if (track === "diet") await importLegacyDietPlan(db, account.id);
        return await readSavedPlan(db, account.id, track, plan);
      }
      if (!account.trainer) return await studentHome(db, account.id, now);
      const student = url.searchParams.get("student");
      return await (student === null ? trainerHome(db, account.id, now) :
        validId(student) ? readStudent(db, account.id, student, url, now) : json({ error: "Student unavailable." }, 404));
    }
    if (!isSameOriginJson(request)) return json({ error: "Open your dashboard and try again." }, 403);
    if (Number(request.headers.get("content-length")) > 1000000) return json({ error: "The plan is too large." }, 413);
    const raw = await request.text();
    if (raw.length > 1000000) return json({ error: "The plan is too large." }, 413);
    const change = await new Response(raw).json<Change>().catch(() => null);
    if (!change) return json({ error: "Choose an action." }, 400);
    if (change.action === "save-profile-name") {
      if (!account.trainer) return json({ error: "Only coaches can change a coach profile name." }, 403);
      const displayName = typeof change.displayName === "string" ? change.displayName.trim() : "";
      if (!displayName || displayName.length > 80) {
        return json({ error: "Enter a coach display name of up to 80 characters." }, 400);
      }
      const [profile] = await db.update(trainerProfiles).set({ displayName })
        .where(eq(trainerProfiles.accountId, account.id)).returning({ name: trainerProfiles.displayName });
      return profile ? json(profile) : json({ error: "Coach profile unavailable." }, 404);
    }
    if (!account.trainer) return await studentAction(db, account, change, request, now);
    if (change.action === "disconnect-student") return await disconnectStudent(db, account.id, change, now);
    if (change.action === "save-plan" || change.action === "apply-plan") return await submitStudentPlan(db, account.id, change, now);
    if (change.action === "adopt-default-plan" && (change.track === "diet" || change.track === "exercise")) {
      return await adoptDefaultPlan(db, account.id, change.track, planCalendar(now).firstMonday);
    }
    if ((change.action === "save-library-plan" || change.action === "delete-library-plan") &&
        (change.track === "diet" || change.track === "exercise")) {
      if (change.track === "diet") await importLegacyDietPlan(db, account.id);
      return change.action === "save-library-plan"
        ? await saveLibraryPlan(db, account.id, change.track, change, now)
        : await deleteLibraryPlan(db, account.id, change.track, change);
    }
    return json({ error: "Choose an action." }, 400);
  } catch (error) {
    console.error("Steady trainer request failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t open or save the coach’s plan. Please try again." }, 503);
  }
}
