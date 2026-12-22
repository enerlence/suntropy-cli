/**
 * Alexandria scheduled tasks. v1 only: a task runs with the identity of the
 * person who owns it, and an API v2 key is not a person.
 */
import { operation, v1 } from '../core.js';

type Json = Record<string, unknown>;

const BASE = '/api/alexandria-scheduled-tasks';

const action = (name: 'pause' | 'resume' | 'run', timeout?: number) =>
  operation<{ id: number }, Json>(`scheduled-tasks.${name}`, {
    v1: v1('post', (i) => `${BASE}/${i.id}/${name}`, { timeout }),
  });

export const SCHEDULED_TASKS = {
  list: operation<void, Json[]>('scheduled-tasks.list', { v1: v1('get', BASE) }),
  get: operation<{ id: number }, Json>('scheduled-tasks.get', { v1: v1('get', (i) => `${BASE}/${i.id}`) }),
  create: operation<{ body: Json }, Json>('scheduled-tasks.create', { v1: v1('post', BASE, { body: (i) => i.body }) }),
  update: operation<{ id: number; body: Json }, Json>('scheduled-tasks.update', {
    v1: v1('put', (i) => `${BASE}/${i.id}`, { body: (i) => i.body }),
  }),
  delete: operation<{ id: number }, { deleted: true; id: number }>('scheduled-tasks.delete', {
    v1: v1('delete', (i) => `${BASE}/${i.id}`, { out: (_d, i) => ({ deleted: true as const, id: i.id }) }),
  }),
  pause: action('pause'),
  resume: action('resume'),
  // It answers when the conversation is open, which can take a while.
  run: action('run', 120_000),
  runs: operation<{ id: number; limit?: number }, Json[]>('scheduled-tasks.runs', {
    v1: v1('get', (i) => `${BASE}/${i.id}/runs`, { query: (i) => ({ limit: i.limit }) }),
  }),
};
