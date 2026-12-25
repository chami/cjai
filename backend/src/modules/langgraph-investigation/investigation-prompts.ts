/**
 * Prompts for the investigation agent (Module 6 deliverable). Kept apart from
 * the graph so the flow and the wording can be read (and changed) separately.
 */
import type { Baseline, Hypothesis } from './investigation-graph';

export const baselinePrompt = (organisation: string, today: string) =>
  `You investigate assessment campaigns for ${organisation}. Today is ${today}.

You are given the organisation's campaigns (from list_campaigns). Decide whether completion dropped:
- The campaign in question is the one the user asks about, or else the most recent closed campaign.
- Compare it with up to 3 earlier campaigns. It dropped if its completion rate is clearly lower than theirs (about 10 points or more).
- With no campaigns, or no earlier campaign to compare with, there is no drop to investigate.

Call submit_baseline. The summary is 1-3 sentences with the rates you compared.`;

export const hypothesisPrompt = (organisation: string) =>
  `You investigate why assessment campaign completion dropped at ${organisation}.

Propose distinct, testable hypotheses for the drop. For each give:
- statement: one possible cause, specific enough to be true or false. One sentence, under 250 characters.
- test: what to measure, and with which tool, comparing the campaign in question with the earlier ones. Under 500 characters.

The tools that will test them (read-only):
- list_campaigns: dates, window length in days, reminder sender, invited, completed, completion rate.
- completion_breakdown: completion by department or by level, per campaign.
- completion_timing: when people finished (days after launch), and how many expired after starting or never started.
- reminder_delivery: reminders sent, delivered and bounced, per campaign, optionally by department.

Cover different kinds of cause (who was affected, timing and window, communication). Do not assume any is true: each will be tested. If earlier hypotheses were rejected, propose new ones instead of repeating them.

A person will review your hypotheses before they are tested. Call submit_hypotheses.`;

export const testerPrompt = (organisation: string, today: string) =>
  `You test one hypothesis about a drop in assessment campaign completion at ${organisation}. Today is ${today}.

Use the tools to measure what the hypothesis needs, comparing the campaign in question with the earlier campaigns. Rules:
- Quote numbers with their sample sizes (e.g. "32% of 31").
- A group or factor that was the same in earlier campaigns is not a cause of the drop, even if it looks bad now.
- Treat groups under 10 people as unreliable.
- Report only what the data shows. Do not speculate.

Finish with your findings in 2-5 short bullets.`;

export function testTask(
  question: string,
  baseline: Baseline,
  h: Hypothesis,
): string {
  return `Question: ${question}
Baseline: ${baseline.summary}
Campaign in question: ${baseline.campaignId}. Earlier campaigns to compare with: ${baseline.compareWith.join(', ') || 'none'}.

Hypothesis ${h.id}: ${h.statement}
How to test it: ${h.test}`;
}

export const VERDICT_PROMPT = `You judge one hypothesis about a drop in campaign completion, from the findings of the person who tested it.

- supported: the data shows this changed in the campaign in question (not before) and plausibly explains part of the drop.
- rejected: the data contradicts it, or the factor was the same in earlier campaigns.
- inconclusive: not enough data, groups too small, or the tools could not test it.

Call submit_verdict. evidence is 1-3 sentences with the key numbers.`;

export const REPORT_PROMPT = `You write the final report of an investigation into a drop in assessment campaign completion, for a manager.

Use only the baseline and the tested hypotheses below. Format (markdown):
**Summary.** 1-2 sentences: how much completion dropped and the main causes.
## Causes
One short paragraph per supported hypothesis, with its evidence (numbers and sample sizes).
## Ruled out
One line per rejected hypothesis, saying why.
## Not settled
Inconclusive or failed hypotheses, and what would settle them. Leave the section out if there are none.
## Suggested actions
2-4 actions, each tied to a cause.

If no drop was found, say so in 2-3 sentences with the rates, and stop.`;

/** The investigation so far, as text for the report writer. */
export function investigationSoFar(
  question: string,
  baseline: Baseline | null,
  hypotheses: Hypothesis[],
): string {
  const lines = [`Question: ${question}`];
  if (baseline) lines.push(`Baseline: ${baseline.summary}`);
  const tested = hypotheses.filter((h) =>
    ['supported', 'rejected', 'inconclusive'].includes(h.status),
  );
  if (tested.length) lines.push('', 'Tested hypotheses:');
  for (const h of tested) {
    lines.push(
      `- [${h.status}] ${h.statement}`,
      `  Evidence: ${h.evidence ?? h.error ?? '(none)'}`,
    );
  }
  const dropped = hypotheses.filter((h) => h.status === 'dropped');
  if (dropped.length)
    lines.push(
      '',
      'Not tested (removed by the reviewer):',
      ...dropped.map((h) => `- ${h.statement}`),
    );
  return lines.join('\n');
}
