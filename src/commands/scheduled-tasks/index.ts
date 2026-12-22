import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { handleApiError, type ClientOptions } from '../../client.js';
import { invoke, type Operation } from '../../api/core.js';
import { SCHEDULED_TASKS } from '../../api/ops/scheduled-tasks.js';
import { output, outputError, type OutputOptions } from '../../output.js';

function getGlobalOpts(cmd: Command): OutputOptions & ClientOptions {
  let root = cmd;
  while (root.parent) root = root.parent;
  return root.opts() as any;
}

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const FREQUENCIES = ['hourly', 'daily', 'weekly', 'monthly'];

function parseInteger(value: string, what: string): number {
  if (!/^\d+$/.test(value)) throw new Error(`Invalid ${what}: "${value}". It must be a whole number.`);
  return Number(value);
}

/** `mon,wed` or `1,3` → ISO days (1 = Monday … 7 = Sunday). */
export function parseWeekdays(value: string): number[] {
  const days = value
    .split(',')
    .map((day) => day.trim().toLowerCase())
    .filter(Boolean)
    .map((day) => (/^[1-7]$/.test(day) ? Number(day) : WEEKDAYS.indexOf(day) + 1));
  if (!days.length || days.includes(0)) {
    throw new Error(`Invalid --weekdays "${value}". Use ${WEEKDAYS.join(',')} or 1-7 (1 = Monday), separated by commas.`);
  }
  return days;
}

type TaskOptions = Record<string, string | undefined>;

/** Body for create/update from the flags that were actually passed. */
function taskBody(opts: TaskOptions): Record<string, unknown> {
  if (opts.instructions !== undefined && opts.instructionsFile !== undefined) {
    throw new Error('Use either --instructions or --instructions-file, not both.');
  }
  const body: Record<string, unknown> = {};
  if (opts.name !== undefined) body.name = opts.name;
  if (opts.instructions !== undefined) body.instructions = opts.instructions;
  if (opts.instructionsFile !== undefined) body.instructions = readFileSync(opts.instructionsFile, 'utf8');
  if (opts.frequency !== undefined) {
    if (!FREQUENCIES.includes(opts.frequency.toLowerCase())) {
      throw new Error(`Invalid --frequency "${opts.frequency}". Use ${FREQUENCIES.join(', ')}.`);
    }
    body.frequency = opts.frequency.toUpperCase();
  }
  if (opts.every !== undefined) body.interval = parseInteger(opts.every, '--every');
  if (opts.time !== undefined) body.time = opts.time;
  if (opts.weekdays !== undefined) body.weekdays = parseWeekdays(opts.weekdays);
  if (opts.monthDay !== undefined) body.monthDay = parseInteger(opts.monthDay, '--month-day');
  if (opts.timezone !== undefined) body.timezone = opts.timezone;
  return body;
}

export function registerScheduledTasksCommands(program: Command): void {
  const tasks = program.command('scheduled-tasks').description(
    'Alexandria scheduled tasks: instructions Alexandria carries out on her own every so often.\n' +
    'Each run opens a conversation of the user who owns the task, with their identity and usage.\n' +
    'Only the owner sees and manages them. They need a user session (`suntropy auth login`), not an API key.'
  );

  async function print(op: Operation, input: () => unknown): Promise<void> {
    try {
      const global = getGlobalOpts(tasks);
      output(await invoke(op, global, input()), global);
    } catch (err) {
      outputError(handleApiError(err));
    }
  }
  const idOf = (id: string) => {
    if (!/^\d+$/.test(id)) {
      throw new Error(`Invalid task id: "${id}". It must be a number (see \`suntropy scheduled-tasks list\`).`);
    }
    return Number(id);
  };

  tasks
    .command('list')
    .description('List your scheduled tasks, with their next run (nextRunAt, in UTC) and how the last one went.')
    .action(() => print(SCHEDULED_TASKS.list, () => undefined));

  tasks
    .command('get <id>')
    .description('Show a scheduled task with its instructions.')
    .action((id: string) => print(SCHEDULED_TASKS.get, () => ({ id: idOf(id) })));

  tasks
    .command('create')
    .description(
      'Create a scheduled task. It is active at once.\n\n' +
      'Examples:\n' +
      '  suntropy scheduled-tasks create --name "Resumen de estudios" --instructions "Resume los estudios de la semana" --frequency weekly --weekdays mon --time 08:00 --timezone Europe/Madrid\n' +
      '  suntropy scheduled-tasks create --name "Plantas" --instructions-file ./tarea.md --frequency hourly --every 6 --time 08:00\n' +
      '  suntropy scheduled-tasks create --name "Cierre" --instructions "…" --frequency monthly --month-day 31 --time 18:00'
    )
    .requiredOption('--name <name>', 'Task name (max 120 characters); it also names the conversations')
    .option('--instructions <text>', 'What Alexandria has to do in each run (max 8000 characters)')
    .option('--instructions-file <path>', 'Read the instructions from a file instead')
    .requiredOption('--frequency <frequency>', FREQUENCIES.join(' | '))
    .option('--every <n>', 'Every how many hours (1, 2, 3, 4, 6, 8, 12), days, weeks or months (default 1)')
    .requiredOption('--time <HH:mm>', 'Local time. With hourly, the hour the series is counted from')
    .option('--weekdays <days>', 'weekly only: mon,tue,wed,thu,fri,sat,sun (or 1-7, 1 = Monday)')
    .option('--month-day <day>', 'monthly only: 1-31; shorter months run on their last day')
    .option('--timezone <iana>', 'Such as Europe/Madrid (default: the one of your last task, or Europe/Madrid)')
    .action((opts: TaskOptions) =>
      print(SCHEDULED_TASKS.create, () => {
        const body = taskBody(opts);
        if (body.instructions === undefined) throw new Error('Pass the instructions with --instructions or --instructions-file.');
        return { body };
      }));

  tasks
    .command('update <id>')
    .description('Change a scheduled task. Only the flags you pass are changed; a paused task stays paused.')
    .option('--name <name>', 'New name')
    .option('--instructions <text>', 'New instructions (they replace the previous ones)')
    .option('--instructions-file <path>', 'Read the new instructions from a file')
    .option('--frequency <frequency>', FREQUENCIES.join(' | '))
    .option('--every <n>', 'Every how many hours, days, weeks or months')
    .option('--time <HH:mm>', 'Local time')
    .option('--weekdays <days>', 'weekly only: mon,tue,… or 1-7')
    .option('--month-day <day>', 'monthly only: 1-31')
    .option('--timezone <iana>', 'Such as Europe/Madrid')
    .action((id: string, opts: TaskOptions) =>
      print(SCHEDULED_TASKS.update, () => {
        const body = taskBody(opts);
        if (!Object.keys(body).length) throw new Error('Nothing to change: pass at least one flag.');
        return { id: idOf(id), body };
      }));

  tasks
    .command('pause <id>')
    .description('Pause a scheduled task: it does not run until it is resumed.')
    .action((id: string) => print(SCHEDULED_TASKS.pause, () => ({ id: idOf(id) })));

  tasks
    .command('resume <id>')
    .description('Resume a paused task from its next occurrence (what was missed is not run).')
    .action((id: string) => print(SCHEDULED_TASKS.resume, () => ({ id: idOf(id) })));

  tasks
    .command('delete <id>')
    .description('Delete a scheduled task and its history. The conversations it opened are kept.')
    .action((id: string) => print(SCHEDULED_TASKS.delete, () => ({ id: idOf(id) })));

  tasks
    .command('run <id>')
    .description(
      'Run a task now, without changing its schedule. It spends Alexandria usage.\n' +
      'status LAUNCHED: the conversation chatUid is open. SKIPPED_USAGE: no usage left. FAILED: see reason.'
    )
    .action((id: string) => print(SCHEDULED_TASKS.run, () => ({ id: idOf(id) })));

  tasks
    .command('runs <id>')
    .description('Last runs of a task, newest first, with their conversation (chatUid). 90 days are kept.')
    .option('--limit <n>', 'How many (max 100)', '20')
    .action((id: string, opts: TaskOptions) =>
      print(SCHEDULED_TASKS.runs, () => ({ id: idOf(id), limit: parseInteger(opts.limit!, '--limit') })));
}
