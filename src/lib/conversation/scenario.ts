import type { GoalOutcome } from "../prompts/conversationAnalysis";

/** The verdict on the goal, for one-line summaries of a lesson. */
export const GOAL_TEXT: Record<GoalOutcome, string> = { reached: "goal reached", partly: "goal partly reached", missed: "goal not reached" };

/** What the learner reads before and during the scene. */
export interface ScenarioBrief {
  title: string;
  /** Who the learner is and who they talk to. */
  role: string;
  goal: string;
}

export interface Scenario extends ScenarioBrief {
  /** The partner's first line. */
  opening: string;
}

/** The role-play of a stored lesson plan; null when the plan has none or it is incomplete. */
export function scenarioOf(plan: unknown): Scenario | null {
  const raw = (plan as { sections?: { scenario?: Partial<Record<keyof Scenario, unknown>> } } | null)?.sections?.scenario;
  if (!raw) return null;
  const { title, role, goal, opening } = raw;
  const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  return text(title) && text(role) && text(goal) && text(opening) ? { title, role, goal, opening } : null;
}
