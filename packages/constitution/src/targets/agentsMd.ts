import { RULES_INTRO, renderMarkdown, type TargetRenderer } from '../render.js';

/** AGENTS.md convention (opencode and other agentic CLIs). */
export const agentsMd: TargetRenderer = {
  filename: 'AGENTS.md',
  render: (input) => renderMarkdown(input, RULES_INTRO),
};
