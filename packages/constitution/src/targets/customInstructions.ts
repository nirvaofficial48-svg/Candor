import { RULES_INTRO, renderPlain, type TargetRenderer } from '../render.js';

/** Text to paste into an app's custom-instructions / personalization field (Claude, ChatGPT). */
export const customInstructions: TargetRenderer = {
  filename: 'custom-instructions.txt',
  render: (input) => renderPlain(input, RULES_INTRO),
};
