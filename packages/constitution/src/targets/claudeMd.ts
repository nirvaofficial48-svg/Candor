import { RULES_INTRO, renderMarkdown, type TargetRenderer } from '../render.js';

/** Claude Code project/user memory file. */
export const claudeMd: TargetRenderer = {
  filename: 'CLAUDE.md',
  render: (input) => renderMarkdown(input, RULES_INTRO),
};
