import type { CatchupResponse } from "../api/types";
import { redactInternal } from "./privacy";

/**
 * Read-only team context handed to the Local PC Bridge (contract §8 `team_brief`).
 * Built only from the human-visible catch-up briefing, so it can never carry
 * more than any teammate already sees in the Team Hub.
 */
export function buildTeamBrief(c: CatchupResponse): Record<string, unknown> {
  return {
    updated_at: c.updated_at,
    headline: redactInternal(c.headline),
    summary_markdown: redactInternal(c.summary_markdown),
    decisions: c.decisions.map((d) => redactInternal(d)),
    open_tasks: c.open_tasks.map((t) => ({ id: t.id, title: redactInternal(t.title), owner: t.owner, status: t.status })),
    recent_publications: c.recent_publications.map((p) => ({
      title: redactInternal(p.title),
      author_name: p.author_name,
      summary_markdown: redactInternal(p.summary_markdown),
      key_outcomes: p.key_outcomes.map((o) => redactInternal(o)),
      published_at: p.published_at,
    })),
  };
}
