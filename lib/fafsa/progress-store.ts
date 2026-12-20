export const FAFSA_PROGRESS_LOCAL_KEY = "aidpilot:fafsa-progress:v1";
const FAFSA_PROGRESS_UNCHECKED_KEY_PREFIX = "aidpilot:fafsa-progress-unchecked:v1";
const ANONYMOUS_SCOPE = "anonymous";

export type FafsaProgressRecord = {
  completedPlanKeys: string[];
  savedAt: string;
};

type FafsaProgressUncheckedRecord = {
  // Per-user tombstones keep a recent "mark incomplete" from being undone by
  // a slower stale cloud row that still says the step is complete.
  uncheckedAtByPlanKey: Record<string, string>;
};

export function canUseFafsaProgressStorage(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

export function readFafsaProgressLocal(): FafsaProgressRecord {
  if (!canUseFafsaProgressStorage()) {
    return { completedPlanKeys: [], savedAt: new Date().toISOString() };
  }

  try {
    const raw = window.localStorage.getItem(FAFSA_PROGRESS_LOCAL_KEY);
    if (!raw) return { completedPlanKeys: [], savedAt: new Date().toISOString() };
    const parsed = JSON.parse(raw) as FafsaProgressRecord;
    return {
      completedPlanKeys: Array.isArray(parsed.completedPlanKeys) ? parsed.completedPlanKeys : [],
      savedAt: parsed.savedAt ?? new Date().toISOString(),
    };
  } catch (error) {
    console.error("Failed to read FAFSA progress from localStorage", error);
    return { completedPlanKeys: [], savedAt: new Date().toISOString() };
  }
}

export function writeFafsaProgressLocal(completedPlanKeys: string[]) {
  if (!canUseFafsaProgressStorage()) return;
  const record: FafsaProgressRecord = {
    completedPlanKeys,
    savedAt: new Date().toISOString(),
  };
  window.localStorage.setItem(FAFSA_PROGRESS_LOCAL_KEY, JSON.stringify(record));
}

function uncheckedKey(userId: string | null): string {
  return `${FAFSA_PROGRESS_UNCHECKED_KEY_PREFIX}:${userId ?? ANONYMOUS_SCOPE}`;
}

function readUncheckedRecord(userId: string | null): FafsaProgressUncheckedRecord {
  if (!canUseFafsaProgressStorage()) return { uncheckedAtByPlanKey: {} };

  try {
    const raw = window.localStorage.getItem(uncheckedKey(userId));
    if (!raw) return { uncheckedAtByPlanKey: {} };
    const parsed = JSON.parse(raw) as Partial<FafsaProgressUncheckedRecord>;
    const uncheckedAtByPlanKey: Record<string, string> = {};
    if (parsed.uncheckedAtByPlanKey && typeof parsed.uncheckedAtByPlanKey === "object") {
      for (const [planKey, uncheckedAt] of Object.entries(parsed.uncheckedAtByPlanKey)) {
        if (typeof uncheckedAt === "string") {
          uncheckedAtByPlanKey[planKey] = uncheckedAt;
        }
      }
    }
    return {
      uncheckedAtByPlanKey,
    };
  } catch (error) {
    console.error("Failed to read FAFSA progress removals from localStorage", error);
    return { uncheckedAtByPlanKey: {} };
  }
}

function writeUncheckedRecord(userId: string | null, record: FafsaProgressUncheckedRecord) {
  if (!canUseFafsaProgressStorage()) return;
  const key = uncheckedKey(userId);
  if (Object.keys(record.uncheckedAtByPlanKey).length === 0) {
    window.localStorage.removeItem(key);
    return;
  }
  window.localStorage.setItem(key, JSON.stringify(record));
}

export function readFafsaProgressUncheckedLocal(userId: string | null): Record<string, string> {
  return readUncheckedRecord(userId).uncheckedAtByPlanKey;
}

export function markFafsaProgressUncheckedLocal(planKey: string, userId: string | null) {
  const record = readUncheckedRecord(userId);
  writeUncheckedRecord(userId, {
    uncheckedAtByPlanKey: {
      ...record.uncheckedAtByPlanKey,
      [planKey]: new Date().toISOString(),
    },
  });
}

export function clearFafsaProgressUncheckedLocal(planKey: string, userId: string | null) {
  const record = readUncheckedRecord(userId);
  if (!record.uncheckedAtByPlanKey[planKey]) return;
  const next = { ...record.uncheckedAtByPlanKey };
  delete next[planKey];
  writeUncheckedRecord(userId, { uncheckedAtByPlanKey: next });
}
