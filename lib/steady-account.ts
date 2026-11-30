import { env } from "cloudflare:workers";
import { timingSafeEqual } from "node:crypto";
import type { accounts } from "@/db/schema";

const cookieName = "__Host-steady";
export const adminUsername = "tltong2";
const sessionSeconds = 7 * 24 * 60 * 60;
const attemptWindow = 15 * 60;
const usernamePattern = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const pinPattern = /^[0-9]{6}$/;
const commonPins = new Set(["123456", "654321", "121212", "112233", "123123"]);
const encoder = new TextEncoder();

function json(body: object, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

function database() {
  if (!env.DB) throw new Error("Account database is unavailable");
  return env.DB;
}

function hex(bytes: ArrayBuffer | Uint8Array) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function unhex(value: string) {
  return Uint8Array.from(value.match(/../g) ?? [], pair => Number.parseInt(pair, 16));
}

function randomHex(size: number) {
  return hex(crypto.getRandomValues(new Uint8Array(size)));
}

function currentTime() {
  return Math.floor(Date.now() / 1000);
}

function sessionCookie(token: string, maxAge: number) {
  return `${cookieName}=${token}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;
}

async function sessionDigest(token: string) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
}

async function currentSessionDigest(request: Request) {
  const token = request.headers.get("cookie")
    ?.split(";")
    .map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? sessionDigest(token) : null;
}

async function signingKey() {
  if (!env.STEADY_PIN_KEY || !/^[a-f0-9]{64}$/.test(env.STEADY_PIN_KEY)) {
    throw new Error("PIN key is unavailable");
  }

  return crypto.subtle.importKey(
    "raw", unhex(env.STEADY_PIN_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
}

async function hashPin(key: CryptoKey, pin: string, salt: string) {
  const protectedPin = await crypto.subtle.sign("HMAC", key, encoder.encode(`pin:${pin}`));
  const material = await crypto.subtle.importKey("raw", protectedPin, "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({
    name: "PBKDF2",
    hash: "SHA-256",
    salt: unhex(salt),
    iterations: 100_000,
  }, material, 256);
}

async function newSession(db: D1Database, accountId: string, now: number) {
  const token = randomHex(32);
  const digest = await sessionDigest(token);
  return {
    token,
    statement: db.prepare(`
      INSERT INTO account_sessions (token_hash, account_id, expires_at)
      SELECT ?, id, ? FROM accounts WHERE id = ?
    `).bind(digest, now + sessionSeconds, accountId),
  };
}

function attempt(db: D1Database, bucket: string, limit: number, now: number) {
  return db.prepare(`
    INSERT INTO auth_limits (bucket, attempts, expires_at)
    VALUES (?, 1, ?)
    ON CONFLICT (bucket) DO UPDATE SET
      attempts = CASE WHEN expires_at <= ? THEN 1 ELSE MIN(attempts + 1, ?) END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    RETURNING attempts, expires_at
  `).bind(bucket, now + attemptWindow, now, limit + 1, now);
}

type Attempt = { attempts: number; expires_at: number };

function rateLimit(attempt: Attempt | null | undefined, limit: number, now: number) {
  if (!attempt) throw new Error("Unable to update attempt limit");
  if (attempt.attempts <= limit) return null;
  return json(
    { error: "Too many attempts. Wait a few minutes and try again." },
    429,
    { "Retry-After": String(Math.max(1, attempt.expires_at - now)) },
  );
}

async function limitIp(db: D1Database, key: CryptoKey, request: Request, action: string, now: number) {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const identity = hex(await crypto.subtle.sign("HMAC", key, encoder.encode(`ip:${ip}`)));
  const limit = action === "sign-up" ? 12 : 45;
  const [result] = await db.batch<Attempt>([
    attempt(db, `${action}:ip:${identity}`, limit, now),
    db.prepare(`
      DELETE FROM auth_limits WHERE bucket IN (
        SELECT bucket FROM auth_limits WHERE expires_at <= ? ORDER BY expires_at LIMIT 64
      )
    `).bind(now),
  ]);
  return rateLimit(result.results[0], limit, now);
}

function newInviteCode() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code = "";
  while (code.length < 6) {
    for (const byte of crypto.getRandomValues(new Uint8Array(8))) {
      if (byte < 252 && code.length < 6) code += alphabet[byte % alphabet.length];
    }
  }
  return code;
}

type CoachTeam = (typeof accounts.$inferSelect)["coachTeam"];

function isCoachTeam(value: unknown): value is CoachTeam {
  return value === "oppa" || value === "noona";
}

async function createAccount(
  db: D1Database, key: CryptoKey, username: string, pin: string, now: number, coachTeam: CoachTeam, displayName?: string,
  greetingName: string | null = null,
) {
  if (username === adminUsername) return json({ error: "That username is taken. Choose another." }, 409);
  if (/^(\d)\1{5}$/.test(pin) || commonPins.has(pin)) {
    return json({ error: "Choose a less predictable six-digit PIN." }, 400);
  }

  const id = crypto.randomUUID();
  const salt = randomHex(16);
  const [hash, session] = await Promise.all([hashPin(key, pin, salt), newSession(db, id, now)]);
  const insertAccount = db.prepare(`
      INSERT INTO accounts (id, username, pin_salt, pin_hash, onboarding, coach_team, greeting_name)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (username) DO NOTHING
    `).bind(id, username, salt, hex(hash), displayName ? null : "choose", coachTeam, greetingName);
  for (let retry = 0; retry < 4; retry += 1) {
    try {
      const trainer = displayName ? [db.prepare(`
        INSERT INTO trainer_profiles (account_id, display_name, invite_code)
        SELECT id, ?, ? FROM accounts WHERE id = ?
      `).bind(displayName, newInviteCode(), id)] : [];
      const [account] = await db.batch([insertAccount, ...trainer, session.statement]);
      if (!account.meta.changes) return json({ error: "That username is taken. Choose another." }, 409);
      return json({ username, trainer: Boolean(displayName) }, 201, { "Set-Cookie": sessionCookie(session.token, sessionSeconds) });
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("trainer_profiles.invite_code")) throw error;
    }
  }
  throw new Error("Couldn’t issue an invite code");
}

type StoredAccount = { id: string; pin_salt: string; pin_hash: string };

async function signIn(db: D1Database, key: CryptoKey, username: string, pin: string, now: number) {
  const accountBucket = `sign-in:username:${username}`;
  const maxAttempts = 5;
  const counted = await attempt(db, accountBucket, maxAttempts, now).first<Attempt>();
  const blocked = rateLimit(counted, maxAttempts, now);
  if (blocked) return blocked;

  const account = await db.prepare("SELECT id, pin_salt, pin_hash FROM accounts WHERE username = ?")
    .bind(username).first<StoredAccount>();
  const actual = await hashPin(key, pin, account?.pin_salt ?? "0".repeat(32));
  const matches = timingSafeEqual(new Uint8Array(actual), unhex(account?.pin_hash ?? "0".repeat(64)));
  if (!matches || !account) return json({ error: "Username or PIN is incorrect." }, 401);

  const session = await newSession(db, account.id, now);
  await db.batch([
    session.statement,
    db.prepare("DELETE FROM auth_limits WHERE bucket = ?").bind(accountBucket),
    db.prepare(`
      DELETE FROM account_sessions WHERE token_hash IN (
        SELECT token_hash FROM account_sessions WHERE expires_at <= ? ORDER BY expires_at LIMIT 64
      )
    `).bind(now),
  ]);
  return json({ username }, 200, { "Set-Cookie": sessionCookie(session.token, sessionSeconds) });
}

export async function signedInAccount(request: Request) {
  const digest = await currentSessionDigest(request);
  if (!digest) return null;

  return database().prepare(`
    SELECT accounts.id, accounts.username, accounts.onboarding, accounts.coach_team AS coachTeam, accounts.greeting_name AS greetingName,
      trainer_profiles.account_id IS NOT NULL AS trainer,
      EXISTS (SELECT 1 FROM trainer_links WHERE student_id = accounts.id AND ended_at IS NULL) AS coachLinked
    FROM account_sessions
    JOIN accounts ON accounts.id = account_sessions.account_id
    LEFT JOIN trainer_profiles ON trainer_profiles.account_id = accounts.id
    WHERE account_sessions.token_hash = ? AND account_sessions.expires_at > ?
  `).bind(digest, currentTime()).first<{
    id: string;
    username: string;
    trainer: 0 | 1;
    coachLinked: 0 | 1;
    coachTeam: CoachTeam;
    greetingName: string | null;
    onboarding: (typeof accounts.$inferSelect)["onboarding"];
  }>();
}

export async function accountStatus(request: Request) {
  try {
    const account = await signedInAccount(request);
    return json({ username: account?.username ?? null, trainer: Boolean(account?.trainer),
      ...(account ? { coachTeam: account.coachTeam, greetingName: account.greetingName, coachLinked: Boolean(account.coachLinked) } : {}) });
  } catch {
    return json({ error: "Accounts are temporarily unavailable." }, 503);
  }
}

export function isSameOriginJson(request: Request) {
  return request.headers.get("origin") === new URL(request.url).origin &&
    request.headers.get("content-type")?.split(";", 1)[0] === "application/json";
}

export async function accountAction(request: Request, action: string) {
  if (!isSameOriginJson(request)) {
    return json({ error: "Open the Steady site and try again." }, 403);
  }

  try {
    if (action === "sign-out") {
      const digest = await currentSessionDigest(request);
      if (digest) {
        await database().prepare("DELETE FROM account_sessions WHERE token_hash = ?").bind(digest).run();
      }
      return json({ username: null }, 200, { "Set-Cookie": sessionCookie("", 0) });
    }
    if (action !== "sign-up" && action !== "sign-in" && action !== "coach-team" && action !== "greeting-name") {
      return json({ error: "Page unavailable." }, 404);
    }

    if (Number(request.headers.get("content-length")) > 1024) {
      return json({ error: "Request is too large." }, 413);
    }
    const raw = await request.text();
    if (raw.length > 1024) return json({ error: "Request is too large." }, 413);
    const body = await new Response(raw).json<{
      username?: unknown; pin?: unknown; trainer?: unknown; displayName?: unknown; coachTeam?: unknown; greetingName?: unknown;
    } | null>().catch(() => null);
    const greetingName = typeof body?.greetingName === "string" ? body.greetingName.trim() : "";
    if ((action === "greeting-name" || action === "sign-up" && body?.greetingName !== undefined) &&
        (typeof body?.greetingName !== "string" || greetingName.length > 60 || /[\u0000-\u001f\u007f]/.test(greetingName))) {
      return json({ error: "Enter a name of up to 60 characters." }, 400);
    }
    if (action === "greeting-name") {
      const account = await signedInAccount(request);
      if (!account) return json({ error: "Sign in to edit your greeting name." }, 401);
      await database().prepare("UPDATE accounts SET greeting_name = ? WHERE id = ?").bind(greetingName || null, account.id).run();
      return json({ greetingName: greetingName || null });
    }
    if (action === "coach-team") {
      const account = await signedInAccount(request);
      if (!account) return json({ error: "Sign in to choose your coaches." }, 401);
      if (account.trainer) return json({ error: "Coach teams are for student accounts." }, 403);
      const coachTeam = body?.coachTeam;
      if (!isCoachTeam(coachTeam)) return json({ error: "Choose Oppa or Noona coaches." }, 400);
      const saved = await database().prepare(`
        UPDATE accounts SET coach_team = ? WHERE id = ? AND NOT EXISTS (
          SELECT 1 FROM trainer_links WHERE student_id = accounts.id AND ended_at IS NULL
        ) RETURNING id
      `)
        .bind(coachTeam, account.id).first();
      return saved ? json({ coachTeam }) : json({ error: "Unlink your coach before switching teams." }, 409);
    }
    const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
    const pin = typeof body?.pin === "string" ? body.pin : "";
    if (!usernamePattern.test(username) || !pinPattern.test(pin)) {
      return json({ error: "Enter a valid username and a six-digit PIN." }, 400);
    }

    const db = database();
    const key = await signingKey();
    const now = currentTime();
    const blocked = await limitIp(db, key, request, action, now);
    if (blocked) return blocked;
    if (action === "sign-up") {
      const displayName = body?.trainer === true && typeof body.displayName === "string" ? body.displayName.trim() : "";
      if (body?.trainer === true && (!displayName || displayName.length > 80)) {
        return json({ error: "Enter a coach display name of up to 80 characters." }, 400);
      }
      const coachTeam = displayName ? "oppa" : body?.coachTeam ?? "oppa";
      if (!isCoachTeam(coachTeam)) return json({ error: "Choose Oppa or Noona coaches." }, 400);
      return await createAccount(db, key, username, pin, now, coachTeam, displayName, greetingName || null);
    }
    return await signIn(db, key, username, pin, now);
  } catch (error) {
    console.error("Steady account request failed", action, error instanceof Error ? error.name : "Error");
    return json({ error: "Accounts are temporarily unavailable. Please try again." }, 503);
  }
}

export async function limitInviteLookup(request: Request, accountId: string) {
  const db = database();
  const now = currentTime();
  const key = await signingKey();
  const ipLimit = await limitIp(db, key, request, "trainer-invite", now);
  if (ipLimit) return ipLimit;
  const limit = 18;
  return rateLimit(await attempt(db, `trainer-invite:account:${accountId}`, limit, now).first<Attempt>(), limit, now);
}

export async function trainerPreviewSignature(accountId: string, trainerId: string, expires: number) {
  const key = await signingKey();
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(`trainer-preview:${accountId}:${trainerId}:${expires}`)));
}

export async function validTrainerPreview(accountId: string, trainerId: string, expires: number, signature: string) {
  if (!Number.isSafeInteger(expires) || expires <= currentTime() || !/^[a-f0-9]{64}$/.test(signature)) return false;
  return timingSafeEqual(unhex(signature), unhex(await trainerPreviewSignature(accountId, trainerId, expires)));
}

export async function limitTrainerGeneration(accountId: string) {
  const now = currentTime();
  return rateLimit(await attempt(database(), `trainer-image:${accountId}`, 12, now).first<Attempt>(), 12, now);
}

export async function limitCalorieEstimate(request: Request, accountId: string) {
  const db = database();
  const now = currentTime();
  const ipLimit = await limitIp(db, await signingKey(), request, "calorie-estimate", now);
  if (ipLimit) return ipLimit;
  const limit = 6;
  return rateLimit(await attempt(db, `calorie-estimate:account:${accountId}`, limit, now).first<Attempt>(), limit, now);
}
