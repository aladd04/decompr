// User-level Codex configuration. Only the explicit setup command writes here.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const helper = 'decompr-codex-resume.cjs';
const bundled = path.resolve(__dirname, '../../media', helper);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";

function read(file: string): string | undefined {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile()) throw new Error(`Expected a regular file at ${file}. Check for symbolic links.`);
  return fs.readFileSync(file, 'utf8');
}

function parse(json: string | undefined, file: string) {
  try {
    const config = json === undefined ? {} : JSON.parse(json);
    if (!object(config)) throw new Error();
    const hooks = config.hooks === undefined ? {} : config.hooks;
    if (!object(hooks)) throw new Error();
    const start = hooks.SessionStart === undefined ? [] : hooks.SessionStart;
    if (!Array.isArray(start)) throw new Error();
    return { config, hooks, start };
  } catch {
    throw new Error(`Cannot safely edit ${file}. Check its JSON and hooks.SessionStart list.`);
  }
}

export const codexId = /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class CodexResume {
  readonly file: string;
  readonly directory: string;
  private readonly script: string;
  private readonly entry;

  constructor(home = process.env.CODEX_HOME || path.join(homedir(), '.codex')) {
    this.file = path.join(home, 'hooks.json');
    this.directory = path.join(home, 'decompr');
    this.script = path.join(this.directory, helper);
    // No Node process for ordinary Codex sessions. Keep the command stable across VSIX upgrades.
    const command = 'if [ -n "$DECOMPR_CODEX_BINDING" ] && [ -n "$HC_TERMINAL_ID" ]; then node ' + quote(this.script) + '; fi';
    this.entry = {
      matcher: '^startup$',
      hooks: [{ type: 'command', command, timeout: 5, statusMessage: 'Saving DecomPR conversation ID' }],
    };
  }

  private inspect() {
    if (process.platform === 'win32') throw new Error('Codex resume setup currently requires a POSIX shell.');
    if (!path.isAbsolute(this.file)) throw new Error('Use an absolute CODEX_HOME for Codex resume.');
    const dir = fs.lstatSync(this.directory, { throwIfNoEntry: false });
    if (dir && !dir.isDirectory()) throw new Error(`Expected a private directory at ${this.directory}.`);
    const original = read(this.file);
    const { config, hooks, start } = parse(original, this.file);
    const index = start.findIndex((item) => isDeepStrictEqual(item, this.entry));
    const code = read(bundled);
    if (!code) throw new Error('The packaged Codex resume helper is missing. Reinstall DecomPR.');
    const installed = read(this.script);
    if (installed !== undefined && installed !== code) {
      throw new Error(`The helper at ${this.script} has been changed. Review it before setting up Codex resume.`);
    }
    return { original, config, hooks, start, index, code, installed };
  }

  enabled() {
    const { index, installed } = this.inspect();
    return index >= 0 && installed !== undefined;
  }

  // Most users never opt in. Leave their Codex settings alone during ordinary launches.
  shouldCapture() {
    return path.isAbsolute(this.file) && fs.existsSync(this.script) && this.enabled();
  }

  configure(enable: boolean) {
    const { original, config, hooks, start, index, code, installed } = this.inspect();
    if (enable && installed === undefined) {
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.script, code, { flag: 'wx', mode: 0o600 });
    }
    if (enable !== (index >= 0)) {
      if (enable) start.push(this.entry);
      else start.splice(index, 1);
      hooks.SessionStart = start;
      config.hooks = hooks;
      const tmp = this.file + '.' + randomUUID();
      fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      try {
        if (read(this.file) !== original) throw new Error('Codex hooks changed during setup. Try again.');
        fs.renameSync(tmp, this.file);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    if (!enable && installed !== undefined) fs.unlinkSync(this.script);
  }

  // A receipt survives VS Code closing or the terminal dying before the first poll.
  capture(token: string, handle: string) {
    if (!path.isAbsolute(this.file) || !codexId.test(token)) return;
    const file = path.join(this.directory, token + '.json');
    try {
      if (!fs.lstatSync(this.directory).isDirectory()) return;
      const json = read(file);
      if (!json) return;
      const value = JSON.parse(json);
      if (value.terminal !== handle || typeof value.id !== 'string' || !codexId.test(value.id)) return;
      return { id: value.id as string, acknowledge: () => fs.rmSync(file, { force: true }) };
    } catch { return; } // Missing, incomplete or unreadable. A later poll can try again.
  }
}
