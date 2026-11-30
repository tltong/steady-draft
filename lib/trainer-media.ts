import { env } from "cloudflare:workers";
import { and, desc, eq, exists, isNotNull, lte, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { exercisePlans, oppaWorkoutPhotos, trainerFiles, trainerLinks, trainerPhotoGenerations, trainerPlans, trainerWorkoutPhotos } from "@/db/schema";
import { planCalendar } from "./diet-calendar";
import { usesAssignedWorkouts } from "./exercise-goals";
import { adminUsername, limitTrainerGeneration, signedInAccount, validTrainerPreview } from "./steady-account";
import { planJson as json } from "./steady-programme";
import { exerciseGoalsByWeek } from "./steady-levels";
import { activeTrainerLink } from "./steady-trainer";
import { mainProfilePhotoSlot, trainerPhotoPrompt, trainerPoses, validId, workoutObjectKey, type TrainerExerciseLevel, type TrainerPose } from "./trainer-model";

const photos = new Set([mainProfilePhotoSlot, "reference", ...Object.keys(trainerPoses)]);
const imageBytes = 5 * 1024 * 1024;
const cvBytes = 10 * 1024 * 1024;

function fileType(bytes: Uint8Array, pdf: boolean) {
  const prefix = String.fromCharCode(...bytes.slice(0, 12));
  if (pdf) return prefix.startsWith("%PDF-") ? "application/pdf" : null;
  if (prefix.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (prefix.startsWith("\xff\xd8\xff")) return "image/jpeg";
  return prefix.startsWith("RIFF") && prefix.slice(8) === "WEBP" ? "image/webp" : null;
}

function selection(trainerId: string, slot: string) {
  return and(eq(trainerFiles.trainerId, trainerId), eq(trainerFiles.slot, slot));
}

async function readBytes(request: Request, max: number) {
  if (!request.body || Number(request.headers.get("content-length")) > max) return null;
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

function fileResponse(object: R2ObjectBody, attachment?: string) {
  return new Response(object.body, { headers: {
    "Cache-Control": "private, no-store",
    "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "sandbox",
    ...(attachment ? { "Content-Disposition": `attachment; filename="${attachment}"` } : {}),
  } });
}

async function uploadWorkoutPhoto(request: Request, bucket: R2Bucket, trainerId: string) {
  const bytes = await readBytes(request, imageBytes);
  if (!bytes) return json({ error: "Upload a photo up to 5 MB." }, 413);
  const contentType = fileType(bytes, false);
  if (!contentType) return json({ error: "Upload a JPG, PNG, or WebP photo." }, 400);
  const id = crypto.randomUUID();
  const key = workoutObjectKey(trainerId, id);
  await bucket.put(key, bytes, { httpMetadata: { contentType } });
  try {
    if (trainerId === "oppa") await getDb().insert(oppaWorkoutPhotos).values({ id });
    else await getDb().insert(trainerWorkoutPhotos).values({ id, trainerId });
  } catch (error) {
    await bucket.delete(key).catch(() => undefined);
    throw error;
  }
  return json({ id }, 201);
}

async function visibleOppaPhoto(photoId: string) {
  const { monday } = planCalendar(new Date());
  const goalsAt = await exerciseGoalsByWeek(getDb(), monday);
  return goalsAt(monday).levels.some(level => usesAssignedWorkouts(level) &&
    level.workouts.some(workout => workout.photos?.includes(photoId)));
}

async function assignedWorkoutPhoto(studentId: string, trainerId: string, photoId: string) {
  const { today, monday } = planCalendar(new Date());
  const current = await getDb().select({ definition: trainerPlans.definition, trainerId: trainerLinks.trainerId, endedAt: trainerLinks.endedAt })
    .from(trainerPlans).innerJoin(trainerLinks, eq(trainerLinks.id, trainerPlans.linkId))
    .innerJoin(exercisePlans, eq(exercisePlans.accountId, trainerPlans.accountId))
    .where(and(eq(trainerPlans.accountId, studentId), eq(trainerPlans.track, "exercise"),
      lte(exercisePlans.startDate, today), lte(trainerPlans.week, monday)))
    .orderBy(desc(trainerPlans.week)).get();
  if (current?.trainerId !== trainerId || !current.definition) return false;
  if (current.endedAt !== null && planCalendar(new Date(current.endedAt)).firstMonday <= monday) return false;
  const levels: TrainerExerciseLevel[] = JSON.parse(current.definition);
  return levels.some(level => level.workouts.some(workout => workout.photos?.includes(photoId)));
}

async function saveFile(
  bucket: R2Bucket, trainerId: string, slot: string, bytes: Uint8Array<ArrayBuffer>, contentType: string,
) {
  const db = getDb();
  const objectKey = `${trainerId}/${slot}/${crypto.randomUUID()}`;
  const old = await db.select().from(trainerFiles).where(selection(trainerId, slot)).get();
  await bucket.put(objectKey, bytes, { httpMetadata: { contentType } });
  try {
    const [saved] = await db.insert(trainerFiles).values({ trainerId, slot, objectKey })
      .onConflictDoUpdate({ target: [trainerFiles.trainerId, trainerFiles.slot], set: { objectKey },
        setWhere: old ? eq(trainerFiles.objectKey, old.objectKey) : sql`0` })
      .returning({ key: trainerFiles.objectKey });
    if (!saved) {
      await bucket.delete(objectKey);
      return json({ error: "That photo changed in another tab. Refresh and try again." }, 409);
    }
  } catch (error) {
    await bucket.delete(objectKey);
    throw error;
  }
  if (old) await bucket.delete(old.objectKey).catch(() => undefined);
  return json({ url: `/api/trainer-media/${trainerId}/${slot}?v=${objectKey.split("/").at(-1)}` });
}

async function requestGeneratedPhoto(reference: R2ObjectBody, pose: TrainerPose, apiKey: string) {
  const form = new FormData();
  const type = reference.httpMetadata?.contentType;
  const extension = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  form.set("image[]", new Blob([await reference.arrayBuffer()], { type }), "reference." + extension);
  form.set("model", "gpt-image-1.5");
  form.set("prompt", trainerPhotoPrompt(pose));
  form.set("size", "1536x1024");
  form.set("quality", "medium");
  form.set("output_format", "webp");
  const response = await fetch("https://api.openai.com/v1/images/edits", {
    method: "POST", headers: { Authorization: `Bearer ${apiKey}` },
    body: form, signal: AbortSignal.timeout(95000),
  });
  if (!response.ok) {
    console.error("Trainer photo generation rejected", response.status);
    return json({ error: "Couldn’t generate this photo. Try again or upload a photo for this occasion." }, 502);
  }
  const payload = await response.json<{ data?: { b64_json?: string }[] }>();
  const encoded = payload.data?.[0]?.b64_json;
  if (!encoded || encoded.length > Math.ceil(imageBytes * 4 / 3)) {
    return json({ error: "The generator didn’t return a usable photo." }, 502);
  }
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const contentType = fileType(bytes, false);
  if (!contentType) return json({ error: "The generator didn’t return a usable photo." }, 502);
  return { bytes, contentType };
}

async function generatePhoto(bucket: R2Bucket, trainerId: string, pose: TrainerPose) {
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) return json({ error: "Photo generation isn’t connected yet. You can upload your own photos." }, 503);
  const db = getDb();
  const [file, existing] = await db.batch([
    db.select({ objectKey: trainerFiles.objectKey }).from(trainerFiles).where(selection(trainerId, "reference")).limit(1),
    db.select({ slot: trainerFiles.slot }).from(trainerFiles).where(selection(trainerId, pose)).limit(1),
  ]);
  const alreadySupplied = { error: "Use the prompt to create a replacement photo, then upload it here." };
  if (existing.length) return json(alreadySupplied, 409);
  const reference = file[0] && await bucket.get(file[0].objectKey);
  if (!reference) return json({ error: "Upload a reference photo first." }, 400);
  const claim = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + 180_000;
  const [reserved] = await db.insert(trainerPhotoGenerations).values({ trainerId, slot: pose, claim, expiresAt })
    .onConflictDoUpdate({ target: [trainerPhotoGenerations.trainerId, trainerPhotoGenerations.slot],
      set: { claim, expiresAt }, setWhere: lte(trainerPhotoGenerations.expiresAt, now) })
    .returning({ claim: trainerPhotoGenerations.claim });
  if (!reserved) return json({ error: "This pose already has a generation in progress or saved. Check its photo card." }, 409);

  const reservation = and(eq(trainerPhotoGenerations.trainerId, trainerId), eq(trainerPhotoGenerations.slot, pose),
    eq(trainerPhotoGenerations.claim, claim), isNotNull(trainerPhotoGenerations.expiresAt));
  try {
    const limit = await limitTrainerGeneration(trainerId);
    if (limit) return limit;
    const generated = await requestGeneratedPhoto(reference, pose, apiKey);
    if (generated instanceof Response) return generated;
    const objectKey = `${trainerId}/${pose}/${claim}`;
    await bucket.put(objectKey, generated.bytes, { httpMetadata: { contentType: generated.contentType } });
    try {
      // A pending generation may finish after a manual upload. The first saved photo wins.
      const [saved] = await db.batch([
        db.insert(trainerFiles).select(db.select({
          trainerId: trainerPhotoGenerations.trainerId, slot: trainerPhotoGenerations.slot,
          objectKey: sql<string>`${objectKey}`.as("object_key"),
        }).from(trainerPhotoGenerations).where(reservation)).onConflictDoNothing().returning({ key: trainerFiles.objectKey }),
        db.update(trainerPhotoGenerations).set({ expiresAt: null }).where(and(reservation,
          exists(db.select({ key: trainerFiles.objectKey }).from(trainerFiles).where(eq(trainerFiles.objectKey, objectKey))))),
      ]);
      if (saved.length) return json({ url: `/api/trainer-media/${trainerId}/${pose}?v=${claim}` });
      await bucket.delete(objectKey).catch(() => undefined);
      return json(alreadySupplied, 409);
    } catch (error) {
      await bucket.delete(objectKey).catch(() => undefined);
      throw error;
    }
  } finally {
    await db.delete(trainerPhotoGenerations).where(reservation).catch(() => undefined);
  }
}

export async function mediaResponse(request: Request, trainerId: string, slot: string) {
  try {
    const workoutId = slot.startsWith("workout-") ? slot.slice("workout-".length) : null;
    const oppa = trainerId === "oppa";
    const workoutSlot = slot === "workout" || validId(workoutId);
    if ((oppa ? !workoutSlot : !validId(trainerId)) || (!photos.has(slot) && slot !== "cv" && !workoutSlot)) {
      return new Response(null, { status: 404 });
    }
    const account = await signedInAccount(request);
    const bucket = env.BUCKET;
    if (!account) return new Response(null, { status: 401 });
    if (!bucket) return json({ error: "File storage is temporarily unavailable." }, 503);
    const owner = Boolean(account.trainer) && account.id === trainerId;
    const admin = account.username === adminUsername;
    const canReview = owner || admin;
    const url = new URL(request.url);
    if (slot === "workout") {
      if (request.method !== "POST") return new Response(null, { status: 404 });
      if (!(owner || (oppa && admin)) || request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
      return await uploadWorkoutPhoto(request, bucket, trainerId);
    }
    if (validId(workoutId)) {
      if (request.method !== "GET" || (!canReview && (oppa ? !await visibleOppaPhoto(workoutId)
        : account.trainer || !await assignedWorkoutPhoto(account.id, trainerId, workoutId)))) {
        return new Response(null, { status: 404 });
      }
      const object = await bucket.get(workoutObjectKey(trainerId, workoutId));
      return object ? fileResponse(object) : new Response(null, { status: 404 });
    }
    const db = getDb();
    if (request.method === "GET") {
      if (!canReview) {
        const publicProfileSlot = slot === "cv" || slot === mainProfilePhotoSlot;
        const linked = !account.trainer && slot !== "reference" && await activeTrainerLink(db, account.id, trainerId);
        const preview = !account.trainer && publicProfileSlot && await validTrainerPreview(
          account.id, trainerId, Number(url.searchParams.get("expires")), url.searchParams.get("signature") ?? "",
        );
        if (!linked && !preview) return new Response(null, { status: 404 });
      }
      const file = await db.select().from(trainerFiles).where(selection(trainerId, slot)).get();
      const object = file && await bucket.get(file.objectKey);
      if (!object) return new Response(null, { status: 404 });
      return fileResponse(object, slot === "cv" ? "coach-cv.pdf" : undefined);
    }
    if (!owner || request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
    if (request.method === "DELETE") {
      const match = selection(trainerId, slot);
      const remove = db.delete(trainerFiles).where(match).returning({ key: trainerFiles.objectKey });
      // Preserve eligibility state when removing pose photos saved before generation was tracked.
      const [removed] = Object.hasOwn(trainerPoses, slot) ? (await db.batch([
        db.insert(trainerPhotoGenerations).select(db.select({
          trainerId: trainerFiles.trainerId, slot: trainerFiles.slot, claim: sql<string>`${crypto.randomUUID()}`.as("claim"),
          expiresAt: sql<null>`NULL`.as("expires_at"),
        }).from(trainerFiles).where(match)).onConflictDoUpdate({
          target: [trainerPhotoGenerations.trainerId, trainerPhotoGenerations.slot], set: { expiresAt: null },
        }),
        remove,
      ]))[1] : await remove;
      if (removed) await bucket.delete(removed.key).catch(() => undefined);
      return json({ removed: true });
    }
    if (url.searchParams.get("generate") === "1") {
      if (!Object.hasOwn(trainerPoses, slot)) return json({ error: "Choose an occasion to generate." }, 400);
      return await generatePhoto(bucket, trainerId, slot as TrainerPose);
    }
    const bytes = await readBytes(request, slot === "cv" ? cvBytes : imageBytes);
    if (!bytes) return json({ error: slot === "cv" ? "Upload a PDF up to 10 MB." : "Upload a photo up to 5 MB." }, 413);
    const contentType = fileType(bytes, slot === "cv");
    if (!contentType) return json({ error: slot === "cv" ? "Upload a PDF." : "Upload a JPG, PNG, or WebP photo." }, 400);
    return await saveFile(bucket, trainerId, slot, bytes, contentType);
  } catch (error) {
    console.error("Steady trainer media request failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Couldn’t save or open this file. Please try again." }, 503);
  }
}
