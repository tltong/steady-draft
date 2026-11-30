import type { DietRule } from "./steady-levels";
import { exerciseTargetDays, type StepThreshold } from "./exercise-goals";

export type TrainerDietLevel = { id: string; threshold: number; rules: DietRule[] };
export type AssignedWorkout = {
  id: string; name: string; times: number; link: string; instructions: string;
  category?: "cardio" | "strength";
  minutes?: number; reps?: number; sets?: number; photos?: string[];
};
export type TrainerExerciseLevel = StepThreshold & {
  id: string;
  steps: number;
  walkMinutes: number;
  walkTarget: number;
  workouts: AssignedWorkout[];
};
export type TrainerTrack = "diet" | "exercise";
export type TrainerLevel = TrainerDietLevel | TrainerExerciseLevel;

const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function workoutObjectKey(trainerId: string, id: string) {
  return `workout-photos/${trainerId}/${id}`;
}

export function validId(value: unknown): value is string {
  return typeof value === "string" && idPattern.test(value);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function numberIn(value: unknown, min: number, max: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function optionalNumber(value: unknown, max: number) {
  return value === undefined || value === null || value === 0 ? undefined : numberIn(value, 1, max);
}

function textIn(value: unknown, skipEmpty: boolean, limit: number) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length <= limit && (skipEmpty || text) ? text : null;
}

function readRule(raw: unknown): DietRule | null {
  const { code, text } = record(raw);
  const label = textIn(text, false, 180);
  return validId(code) && label ? { code, text: label } : null;
}

function readWorkout(raw: unknown, maxSessions: number): AssignedWorkout | null {
  const { id, name, category, minutes, reps, sets, times, link, instructions, photos = [] } = record(raw);
  if (category !== undefined && category !== "cardio" && category !== "strength") return null;
  const label = textIn(name, false, 100);
  const duration = category === "strength" ? undefined : optionalNumber(minutes, 1440);
  const repCount = category === "cardio" ? undefined : optionalNumber(reps, 10000);
  const setCount = category === "cardio" ? undefined : optionalNumber(sets, 10000);
  const frequency = numberIn(times, 1, maxSessions);
  const href = textIn(link, true, 2000);
  const notes = textIn(instructions, true, 2000);
  if (!validId(id) || !label || duration === null || repCount === null || setCount === null ||
      !frequency || href === null || notes === null || !Array.isArray(photos) || photos.length > 4 ||
      !photos.every(validId) || new Set(photos).size !== photos.length) return null;
  if ((category === "cardio" && !duration) || (category === "strength" && (!repCount || !setCount))) return null;
  if (href) {
    try {
      const url = new URL(href);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    } catch { return null; }
  }
  return {
    id, name: label, category, times: frequency, link: href, instructions: notes,
    minutes: duration, reps: repCount, sets: setCount, photos: photos.length ? photos : undefined,
  };
}

function readDietLevel(raw: unknown): TrainerDietLevel | null {
  const { id, threshold, rules } = record(raw);
  const target = numberIn(threshold, 1, 100);
  if (!validId(id) || target === null || !Array.isArray(rules) || rules.length > 20) return null;
  const entries = rules.map(readRule);
  return entries.every(entry => entry !== null) ? { id, threshold: target, rules: entries } : null;
}

function readExerciseLevel(raw: unknown, maxSessions: number): TrainerExerciseLevel | null {
  const { id, steps, stepDays, stepTarget = 80, walkMinutes, walkTarget, workouts } = record(raw);
  const stepCount = numberIn(steps, 0, 100000);
  const stepPercent = numberIn(stepTarget, 1, 100);
  const targetDays = stepDays === undefined && stepPercent !== null
    ? exerciseTargetDays(stepPercent) : numberIn(stepDays, 1, 7);
  const walks = numberIn(walkMinutes, 0, 1440);
  const walkPercent = numberIn(walkTarget, 1, 100);
  if (!validId(id) || stepCount === null || targetDays === null || walks === null || walkPercent === null ||
      !Array.isArray(workouts) || workouts.length > 16 || (!stepCount && !walks && !workouts.length)) return null;
  const entries = workouts.map(workout => readWorkout(workout, maxSessions));
  if (entries.some(entry => entry === null)) return null;
  if (new Set(entries.map(entry => entry!.id)).size !== entries.length) return null;
  return {
    id, steps: stepCount, ...(stepDays === undefined ? { stepTarget: stepPercent! } : { stepDays: targetDays }),
    walkMinutes: walks, walkTarget: walkPercent, workouts: entries as AssignedWorkout[],
  };
}

export function readTrainerLevels(track: "diet", raw: unknown): TrainerDietLevel[] | null;
export function readTrainerLevels(track: "exercise", raw: unknown, maxSessions?: number): TrainerExerciseLevel[] | null;
export function readTrainerLevels(track: TrainerTrack, raw: unknown): TrainerLevel[] | null;
export function readTrainerLevels(track: TrainerTrack, raw: unknown, maxSessions = 30) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 20) return null;
  const levels = track === "diet" ? raw.map(readDietLevel) : raw.map(level => readExerciseLevel(level, maxSessions));
  if (levels.some(level => level === null) || new Set(levels.map(level => level!.id)).size !== levels.length) return null;
  if (track === "diet") {
    if (!(levels[0] as TrainerDietLevel).rules.length) return null;
    const rules = (levels as TrainerDietLevel[]).flatMap(level => level.rules);
    if (new Set(rules.map(rule => rule.code)).size !== rules.length) return null;
  }
  return levels as TrainerLevel[];
}

export const trainerPoses = {
  ready: {
    name: "Getting started",
    purpose: "Welcome a student who is about to start their plan and help the first step feel approachable.",
    direction: "Give the coach a warm, relaxed smile, open shoulders, and a small open-handed greeting at shoulder height, palm facing the camera.",
  },
  building: {
    name: "First check-ins",
    purpose: "Recognise a student’s first few check-ins and encourage them to build on those small wins.",
    direction: "Show a pleased, approving smile with slightly raised eyebrows and one clear thumbs-up held close to the chest.",
  },
  "on-track": {
    name: "On pace",
    purpose: "Reassure a student who is meeting expectations for this point in the week that their routine is working.",
    direction: "Capture a small approving nod with the chin slightly lowered, a calm half-smile, relaxed shoulders, and hands lightly clasped at the waist.",
  },
  ahead: {
    name: "Ahead of pace",
    purpose: "Recognise a student who has made more progress than expected at this point in the week and encourage them to keep their momentum.",
    direction: "Show a bright, confident grin, a slight forward lean, and one open palm angled upward and forward at chest height in an encouraging gesture.",
  },
  behind: {
    name: "Falling behind",
    purpose: "Give a student who has fallen below their expected pace a firm, respectful nudge to act on their next check-in.",
    direction: "Use a stern, focused expression with direct eye contact, a slightly furrowed brow and closed lips. Keep the coach upright with a deliberate palm-down gesture at chest height. The expression should be composed, without anger or contempt.",
  },
  regroup: {
    name: "Getting back on track",
    purpose: "Help a student who has missed recent check-ins feel comfortable returning and taking one manageable step today.",
    direction: "Show a soft, sympathetic smile, a slight head tilt, and one relaxed hand over the heart. Keep the free shoulder relaxed and the posture patient and reassuring.",
  },
  celebrate: {
    name: "Weekly target reached",
    purpose: "Celebrate a student who has reached their weekly target and recognise the effort that got them there.",
    direction: "Capture a joyful open smile, lifted cheeks, and a celebratory raised fist near one shoulder, with an upright, energetic posture.",
  },
};

export type TrainerPose = keyof typeof trainerPoses;
export const mainProfilePhotoSlot = "profile-1";

export function trainerPhotoPrompt(pose: TrainerPose) {
  const { purpose, direction } = trainerPoses[pose];
  return [
    "Create one photorealistic portrait of the same adult coach in the supplied reference photo. Preserve their facial features, skin tone, hairstyle, and apparent age.",
    purpose,
    direction,
    "Show the coach facing the camera in simple coaching clothes. Use an eye-level, waist-up composition in a 3:2 landscape frame, with room around the head and gesture. Use soft, even lighting and a neutral background. Include no text, logos, or other people.",
  ].join(" ");
}
