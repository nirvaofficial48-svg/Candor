import { renderPlain, type TargetRenderer } from '../render.js';

/** Instructions field of a ChatGPT custom GPT. */
export const customGpt: TargetRenderer = {
  filename: 'custom-gpt-instructions.txt',
  render: (input) =>
    renderPlain(input, 'You are an assistant that follows these rules in every answer, whatever the task.'),
};
