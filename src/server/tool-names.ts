/** All tools that an agent has. The program that starts an agent permits these and nothing else. */
export const TOOLS = {
  get_work: {
    reads: true,
    description:
      'Get your item: its outcome, your stage, what you make, the handoff note, the results so far and the log. Call this first. The log has the answers to earlier questions.',
  },
  read_result: { reads: true, description: 'Read the text of a result.' },
  write_note: {
    reads: false,
    description: 'Write a short note in the log for the people who follow this item.',
  },
  save_result: {
    reads: false,
    description:
      'Save a result as Markdown text. The name must be one that your stage makes. Each save makes a new version.',
  },
  ask_person: {
    reads: false,
    description:
      'Ask the lead of your team a question that you cannot answer from the item. Give two to four options, say what each one leads to, and recommend one. This ends your session. A new session continues with the answer.',
  },
  request_approval: {
    reads: false,
    description:
      'Ask for the approval that your stage needs. Save the result first. This ends your session.',
  },
  hand_off: {
    reads: false,
    description:
      'Hand the item to the next stage: what was done, what the next team does, and what to watch for (can be empty). All results of your stage must be saved. This ends your session.',
  },
  send_back: {
    reads: false,
    description:
      'Send the item back to an earlier stage because its work has an error or a part is missing. Say exactly what must change. This ends your session.',
  },
  subtask: {
    reads: false,
    description:
      'Give another team a subtask: a piece of work that you need before you can finish your step. The item stays with you. This ends your session. A new session continues when the other team is done.',
  },
  give_back: {
    reads: false,
    description: 'Put the item back in the queue when you cannot do it. This ends your session.',
  },
} as const;

export type ToolName = keyof typeof TOOLS;
