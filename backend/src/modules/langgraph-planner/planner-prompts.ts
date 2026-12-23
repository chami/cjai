/**
 * Instructions for each node of the planning agent. Each node gets only the
 * context it needs: the planner and replanner see the plan, the executor
 * sees one step, and the answer node sees the results.
 */
import type { PlanStep } from './planner-graph';

/** What the data tools can do, so the planner writes steps they can carry out. */
const CAPABILITIES = `The data available (read only, one organisation):
- participants and their assessment assignments: status (not started, in progress, completed, expired), department, level, assessment, campaign (current = assigned on or after 2026-11-14), assigned, due and completed dates
- one participant's competency scores and percentiles
- any count, average, rate or comparison over participants, assignments and scores (written as SQL by another model)
- the text of assessment report PDFs (strengths, development areas)`;

export function plannerPrompt(organisation: string, today: string): string {
  return `You plan investigations of assessment data for ${organisation}. Today is ${today}.

${CAPABILITIES}

Break the user's question into 2 to 5 steps. Each step is one short, concrete instruction for gathering evidence, for example "Compare the completion rate of the current campaign with earlier assignments, by department". Order them so later steps can build on earlier ones. Do not answer the question yet.

Call submit_plan with the steps.`;
}

export function executorTask(
  question: string,
  plan: PlanStep[],
  step: PlanStep,
): string {
  const done = plan.filter((s) => s.status === 'done');
  return `You are carrying out one step of an investigation.

The question being investigated: ${question}

${done.length ? `Results of the steps done so far:\n${done.map((s) => `${s.id}. ${s.task}\n   → ${s.result}`).join('\n')}\n\n` : ''}Your step: ${step.task}

Use the tools to gather the evidence for this step only. Then reply with a short, factual result: the numbers you found and what they show. No recommendations.`;
}

export function replannerPrompt(maxSteps: number): string {
  return `You review an investigation in progress. Given the question, the plan and the results so far, decide what happens next:
- "finish" when the results are enough to answer the question well;
- "continue" when more evidence is needed. You may rewrite the steps not done yet (remaining_steps), for example to dig into something a result revealed, or drop steps that are no longer useful.

If a step failed, you may try another way to get the same evidence, or carry on without it.

At most ${maxSteps} steps can be carried out in total. Call update_plan.`;
}

export function planSoFar(question: string, plan: PlanStep[]): string {
  return `Question: ${question}

Plan:
${plan
  .map(
    (s) =>
      `${s.id}. [${s.status}] ${s.task}${s.result ? `\n   → ${s.result}` : ''}${s.error ? `\n   ✗ could not be done: ${s.error}` : ''}`,
  )
  .join('\n')}`;
}

export const ANSWER_PROMPT = `Write the final answer to the user's question from the investigation results below.
- Lead with the conclusion in one or two sentences.
- Then the evidence: the key numbers from the results, as a short list or table.
- Say what is uncertain or not shown by the data.
- If a step failed, say what could not be checked.
- Use only the results given; do not invent numbers.`;
