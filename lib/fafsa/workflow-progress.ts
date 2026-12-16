import { FAFSA_STEPS } from "@/lib/fafsa/steps";
import type { FafsaWorkflowStep, UserFafsaStep } from "@/lib/types";

const PLAN_KEY_ORDER = new Map(FAFSA_STEPS.map((step, index) => [step.planKey, index]));

// The legacy /fafsa journey uses seeded workflow-row titles, while Protect and
// guided step pages use static plan keys. Keep the bridge explicit so a seed
// title change fails closed instead of marking the wrong guided step complete.
const WORKFLOW_TITLE_TO_PLAN_KEYS: Record<string, string[]> = {
  "create studentaid.gov account": ["create-account"],
  "gather student and contributor information": ["identify-contributors", "gather-records"],
  "invite contributor if needed": ["invite-contributors"],
  "complete fafsa": ["start-fafsa"],
  "submit fafsa": ["review-submit"],
  "review fafsa submission summary": ["review-submit"],
  "submit requested verification documents": ["respond-verification"],
  "check school financial aid portal": ["check-school-portals"],
  "compare aid offers": ["understand-aid-offers"],
};

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

export function isUserFafsaStepComplete(step: Pick<UserFafsaStep, "status">): boolean {
  const status = (step.status ?? "").trim().toLowerCase();
  return status === "complete" || status === "completed" || status === "done";
}

export function getPlanKeysForWorkflowStep(
  workflowStep: Pick<FafsaWorkflowStep, "title"> | null | undefined
): string[] {
  if (!workflowStep?.title) return [];
  return WORKFLOW_TITLE_TO_PLAN_KEYS[normalizeTitle(workflowStep.title)] ?? [];
}

export function orderFafsaPlanKeys(keys: Iterable<string>): string[] {
  return [...new Set(keys)]
    .filter((key) => PLAN_KEY_ORDER.has(key))
    .sort((a, b) => (PLAN_KEY_ORDER.get(a) ?? 0) - (PLAN_KEY_ORDER.get(b) ?? 0));
}

export function mergeFafsaPlanKeys(...groups: string[][]): string[] {
  return orderFafsaPlanKeys(groups.flat());
}

export function deriveCompletedPlanKeysFromUserFafsaSteps(
  userFafsaSteps: UserFafsaStep[],
  workflowSteps: FafsaWorkflowStep[]
): string[] {
  const catalog = new Map(workflowSteps.map((step) => [step.id, step]));
  const completedPlanKeys: string[] = [];

  for (const step of userFafsaSteps) {
    if (!isUserFafsaStepComplete(step)) continue;
    const workflowStep = step.workflow_step ?? catalog.get(step.workflow_step_id);
    completedPlanKeys.push(...getPlanKeysForWorkflowStep(workflowStep));
  }

  return orderFafsaPlanKeys(completedPlanKeys);
}
