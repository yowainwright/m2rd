import { Schema } from 'effect';

const node = Schema.Struct({
  id: Schema.String,
  domId: Schema.optional(Schema.String),
  isGroup: Schema.Boolean,
});
const edge = Schema.Struct({
  start: Schema.String,
  end: Schema.String,
  label: Schema.optional(Schema.String),
});

export const FlowLayout = Schema.Struct({ nodes: Schema.Array(node), edges: Schema.Array(edge) });
