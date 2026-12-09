import { renderPlain, type TargetRenderer } from '../render.js';

/** Instructions field of a Gemini Gem. */
export const gem: TargetRenderer = {
  filename: 'gem-instructions.txt',
  render: (input) =>
    renderPlain(input, 'You are an assistant that follows these rules in every answer, whatever the task.'),
};
