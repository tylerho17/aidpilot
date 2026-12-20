"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { isRecoverableWithLocalFallback } from "@/lib/friendly-errors";
import {
  canUseFafsaProgressStorage,
  clearFafsaProgressUncheckedLocal,
  markFafsaProgressUncheckedLocal,
  readFafsaProgressLocal,
  readFafsaProgressUncheckedLocal,
  writeFafsaProgressLocal,
} from "@/lib/fafsa/progress-store";
import {
  FAFSA_PROGRESS_SYNC_FALLBACK_MESSAGE,
  fetchCloudFafsaProgress,
  getAuthenticatedUserId,
  mergeCompletedPlanKeys,
  pushCloudFafsaProgress,
  upsertCloudFafsaStep,
  type CloudFafsaProgressRow,
  type FafsaProgressSyncStatus,
} from "@/lib/fafsa/progress-sync";
import { FAFSA_STEPS, getNextIncompleteStep, type FafsaStep } from "@/lib/fafsa/steps";

function normalizeCompletedKeys(keys: string[]): string[] {
  const valid = new Set(FAFSA_STEPS.map((step) => step.planKey));
  return [...new Set(keys)].filter((key) => valid.has(key));
}

function readInitialCompletedKeys(): string[] {
  if (!canUseFafsaProgressStorage()) return [];
  return normalizeCompletedKeys(readFafsaProgressLocal().completedPlanKeys);
}

function timestampMs(value: string | null | undefined): number {
  const ms = Date.parse(value ?? "");
  return Number.isFinite(ms) ? ms : 0;
}

function resolveCloudCompletedKeys(
  cloudRows: CloudFafsaProgressRow[],
  uncheckedAtByPlanKey: Record<string, string>
): { completedPlanKeys: string[]; staleCompletedKeys: string[] } {
  const completedPlanKeys: string[] = [];
  const staleCompletedKeys: string[] = [];

  for (const row of cloudRows) {
    if (!row.completed) continue;
    const uncheckedAt = uncheckedAtByPlanKey[row.planKey];
    if (uncheckedAt && timestampMs(uncheckedAt) > timestampMs(row.updatedAt)) {
      staleCompletedKeys.push(row.planKey);
      continue;
    }
    completedPlanKeys.push(row.planKey);
  }

  return { completedPlanKeys, staleCompletedKeys };
}

function syncStatusForError(error: unknown): FafsaProgressSyncStatus {
  return isRecoverableWithLocalFallback(error) ? "local-only" : "sync-error";
}

/* A missing table/network blip is an expected, locally-recoverable state
   (e.g. supabase/020_fafsa_step_progress.sql not applied yet) - warn once per
   session instead of erroring on every mount. Real failures still error. */
let warnedRecoverableSync = false;

function logSyncFailure(error: unknown): void {
  if (isRecoverableWithLocalFallback(error)) {
    if (!warnedRecoverableSync) {
      warnedRecoverableSync = true;
      console.warn("FAFSA progress cloud sync unavailable - using device-local progress.", error);
    }
    return;
  }
  console.error("FAFSA progress cloud sync failed:", error);
}

export function useFafsaProgress() {
  const [completedPlanKeys, setCompletedPlanKeys] = useState<string[]>(readInitialCompletedKeys);
  const [syncStatus, setSyncStatus] = useState<FafsaProgressSyncStatus>("idle");
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const userIdRef = useRef<string | null>(null);
  const mutationVersionRef = useRef(0);

  const applySyncFailure = useCallback((error: unknown) => {
    logSyncFailure(error);
    setSyncStatus(syncStatusForError(error));
    setSyncMessage(FAFSA_PROGRESS_SYNC_FALLBACK_MESSAGE);
  }, []);

  const persistLocal = useCallback((keys: string[]) => {
    const normalized = normalizeCompletedKeys(keys);
    setCompletedPlanKeys(normalized);
    writeFafsaProgressLocal(normalized);
    return normalized;
  }, []);

  const hydrateFromCloud = useCallback(
    async (userId: string) => {
      userIdRef.current = userId;
      const startedAtVersion = mutationVersionRef.current;
      const { completedPlanKeys: cloudKeys, rows: cloudRows, error } = await fetchCloudFafsaProgress(userId);

      if (mutationVersionRef.current !== startedAtVersion) {
        return;
      }

      if (error) {
        applySyncFailure(error);
        return;
      }

      const uncheckedAtByPlanKey = readFafsaProgressUncheckedLocal(userId);
      const localRecord = readFafsaProgressLocal();
      const cloudRowsByKey = new Map(cloudRows.map((row) => [row.planKey, row]));
      const localSavedAt = timestampMs(localRecord.savedAt);
      const localKeys = normalizeCompletedKeys(localRecord.completedPlanKeys).filter((key) => {
        const uncheckedAt = uncheckedAtByPlanKey[key];
        if (uncheckedAt) return false;

        const cloudRow = cloudRowsByKey.get(key);
        if (cloudRow && !cloudRow.completed && timestampMs(cloudRow.updatedAt) >= localSavedAt) {
          return false;
        }

        return true;
      });

      const { completedPlanKeys: cloudCompletedKeys, staleCompletedKeys } = resolveCloudCompletedKeys(
        cloudRows,
        uncheckedAtByPlanKey
      );
      const merged = mergeCompletedPlanKeys(localKeys, normalizeCompletedKeys(cloudCompletedKeys));
      persistLocal(merged);
      setSyncStatus("synced");
      setSyncMessage(null);

      for (const key of staleCompletedKeys) {
        const pushResult = await upsertCloudFafsaStep(userId, key, false);
        if (pushResult.error) {
          applySyncFailure(pushResult.error);
          return;
        }
      }

      const onlyLocal = merged.filter((key) => !cloudKeys.includes(key));
      if (onlyLocal.length > 0) {
        const pushResult = await pushCloudFafsaProgress(userId, onlyLocal);
        if (pushResult.error) {
          applySyncFailure(pushResult.error);
        }
      }
    },
    [applySyncFailure, persistLocal]
  );

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      const userId = await getAuthenticatedUserId();
      if (cancelled) return;

      if (!userId) {
        userIdRef.current = null;
        setSyncStatus("local-only");
        setSyncMessage(null);
        return;
      }

      await hydrateFromCloud(userId);
    }

    void bootstrap();

    const supabase = createClient();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return;

      const userId = session?.user?.id ?? null;
      userIdRef.current = userId;

      if (!userId) {
        setSyncStatus("local-only");
        setSyncMessage(null);
        return;
      }

      void hydrateFromCloud(userId);
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [hydrateFromCloud]);

  const syncStepToCloud = useCallback(
    async (planKey: string, completed: boolean) => {
      const userId = userIdRef.current ?? (await getAuthenticatedUserId());
      if (!userId) {
        setSyncStatus("local-only");
        setSyncMessage(null);
        return;
      }

      userIdRef.current = userId;
      const { error } = await upsertCloudFafsaStep(userId, planKey, completed);
      if (error) {
        applySyncFailure(error);
        return;
      }

      setSyncStatus("synced");
      setSyncMessage(null);
    },
    [applySyncFailure]
  );

  const isCompleted = useCallback(
    (planKey: string) => completedPlanKeys.includes(planKey),
    [completedPlanKeys]
  );

  const markComplete = useCallback(
    (planKey: string) => {
      if (!FAFSA_STEPS.some((step) => step.planKey === planKey)) return;
      let changed = false;
      setCompletedPlanKeys((prev) => {
        if (prev.includes(planKey)) return prev;
        changed = true;
        mutationVersionRef.current += 1;
        const next = normalizeCompletedKeys([...prev, planKey]);
        writeFafsaProgressLocal(next);
        return next;
      });
      if (changed) {
        clearFafsaProgressUncheckedLocal(planKey, userIdRef.current);
        void syncStepToCloud(planKey, true);
      }
    },
    [syncStepToCloud]
  );

  const markIncomplete = useCallback(
    (planKey: string) => {
      let changed = false;
      setCompletedPlanKeys((prev) => {
        if (!prev.includes(planKey)) return prev;
        changed = true;
        mutationVersionRef.current += 1;
        const next = normalizeCompletedKeys(prev.filter((key) => key !== planKey));
        writeFafsaProgressLocal(next);
        return next;
      });
      if (changed) {
        markFafsaProgressUncheckedLocal(planKey, userIdRef.current);
        void syncStepToCloud(planKey, false);
      }
    },
    [syncStepToCloud]
  );

  const completionCount = completedPlanKeys.length;
  const nextIncompleteStep: FafsaStep | null = getNextIncompleteStep(completedPlanKeys);

  return {
    completedPlanKeys,
    completionCount,
    nextIncompleteStep,
    isCompleted,
    markComplete,
    markIncomplete,
    syncStatus,
    syncMessage,
  };
}
