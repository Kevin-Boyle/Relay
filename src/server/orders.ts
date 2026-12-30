import { z } from 'zod';
import type { Order } from '../store/store.ts';

/** The shapes that the service takes from outside. The rules in src/core decide if they are permitted. */

const id = z.string().min(1).max(80);
const line = z.string().max(300);
const text = z.string().max(20_000);
const claim = z.number().int().nonnegative();
const reason = z.string().max(2000);

export const optionShape = z.object({ id, label: line, effect: line });
export const noteShape = z.object({ done: reason, next: reason, watch: reason });

const by = z.union([
  z.literal('person'),
  z.strictObject({ result: id }),
  z.strictObject({ approved: id }),
]);

export const orderShape = z.discriminatedUnion('do', [
  z.strictObject({
    do: z.literal('create'),
    type: id,
    title: line,
    outcome: reason,
    owner: id,
    accepter: id.optional(),
    due: z.string().nullable().optional(),
  }),
  z.strictObject({
    do: z.literal('amend'),
    item: id,
    change: z.strictObject({
      title: line.optional(),
      outcome: reason.optional(),
      due: z.string().nullable().optional(),
      doneChecks: z
        .array(z.strictObject({ id, text: line, by }))
        .max(20)
        .optional(),
    }),
  }),
  z.strictObject({ do: z.literal('claim'), item: id, stage: id.optional() }),
  z.strictObject({ do: z.literal('release'), item: id, claim, reason }),
  z.strictObject({ do: z.literal('take_back'), item: id, stage: id.optional(), reason }),
  z.strictObject({ do: z.literal('note'), item: id, claim, text }),
  z.strictObject({ do: z.literal('comment'), item: id, text }),
  z.strictObject({
    do: z.literal('add_result'),
    item: id,
    claim,
    name: id,
    text: z.string().max(200_000),
  }),
  z.strictObject({
    do: z.literal('ask'),
    item: id,
    claim,
    text: reason,
    options: z.array(optionShape).max(4),
    recommended: id.nullable(),
    to: id.optional(),
  }),
  z.strictObject({
    do: z.literal('answer'),
    item: id,
    question: id,
    choice: id.nullable(),
    text: reason,
  }),
  z.strictObject({ do: z.literal('request_approval'), item: id, claim }),
  z.strictObject({
    do: z.literal('decide'),
    item: id,
    result: id.optional(),
    version: z.number().int(),
    approve: z.boolean(),
    reason,
  }),
  z.strictObject({ do: z.literal('hand_off'), item: id, claim, note: noteShape }),
  z.strictObject({ do: z.literal('send_back'), item: id, claim, stage: id, reason }),
  z.strictObject({
    do: z.literal('subtask'),
    item: id,
    claim,
    team: id,
    title: line,
    outcome: reason,
    wait: z.boolean(),
  }),
  z.strictObject({ do: z.literal('drop_subtask'), item: id, stage: id, reason }),
  z.strictObject({ do: z.literal('reroute'), item: id, stages: z.array(id).max(20), reason }),
  z.strictObject({ do: z.literal('reorder'), team: id, items: z.array(id).max(1000) }),
  z.strictObject({ do: z.literal('expedite'), item: id, stage: id.optional(), on: z.boolean() }),
  z.strictObject({ do: z.literal('accept'), item: id, confirmed: z.array(id).max(20) }),
  z.strictObject({ do: z.literal('return_result'), item: id, stage: id, reason }),
  z.strictObject({ do: z.literal('cancel'), item: id, reason }),
  z.strictObject({ do: z.literal('decline'), item: id, reason }),
  z.strictObject({ do: z.literal('stop'), team: id.nullable(), reason }),
  z.strictObject({ do: z.literal('start'), team: id.nullable() }),
]) satisfies z.ZodType<Order>;
