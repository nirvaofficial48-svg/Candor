import { RULES_INTRO, renderMarkdown, type TargetRenderer } from '../render.js';

/** Gemini CLI context file. */
export const geminiMd: TargetRenderer = {
  filename: 'GEMINI.md',
  render: (input) => renderMarkdown(input, RULES_INTRO),
};
