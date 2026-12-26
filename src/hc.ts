// The only place that knows the herdr-core CLI. No vscode imports.
// herdr-core is new and its CLI may change; keep every `hc` call in here.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export type AgentState = 'working' | 'blocked' | 'idle' | 'done' | 'error';

export interface HcTerminal {
  address: string;
  /** Program name as herdr-core reports it: "claude-code", "codex", "zsh"... */
  agent?: string;
  cwd?: string;
  /** "live" or "finished". */
  state: string;
  /** Space and tab it sits in, as shown in herdr-app. */
  where?: string;
  status?: AgentState;
  statusMsg?: string;
  title?: string;
  labels?: Record<string, string>;
  /** Name of the program in the foreground right now (only from `get`). */
  foreground?: string;
  foregroundPid?: number;
  createdMs?: number;
  pid?: number;
  reason?: string;
}

export class HcError extends Error {
  constructor(
    message: string,
    readonly kind?: string,
  ) {
    super(message);
  }
}

export class Hc {
  private bin: string;

  constructor(bin = 'hc') {
    // VS Code started from the Dock may not have ~/.local/bin on PATH.
    const fallback = join(homedir(), '.local', 'bin', 'hc');
    this.bin = bin === 'hc' && existsSync(fallback) ? fallback : bin;
  }

  private exec(args: string[]): Promise<any> {
    // No HC_TERMINAL_ID: terminals we start must not become children of
    // whatever terminal VS Code happened to be launched from.
    const env = { ...process.env };
    delete env.HC_TERMINAL_ID;
    delete env.HC_SCOPE;
    return new Promise((resolve, reject) => {
      execFile(this.bin, args, { env, maxBuffer: 16 * 1024 * 1024, timeout: 30_000 }, (err, stdout, stderr) => {
        const parsed = parseJson(stdout) ?? parseJson(stderr);
        if (parsed?.error) {
          const e = parsed.error;
          return reject(new HcError([e.message, e.hint].filter(Boolean).join(' — '), e.kind));
        }
        if (err) {
          const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
          return reject(
            new HcError(
              missing
                ? `herdr-core CLI not found at "${this.bin}". Set decompr.hcPath.`
                : (stderr || stdout || err.message).trim(),
            ),
          );
        }
        resolve(parsed ?? {});
      });
    });
  }

  async ls(): Promise<HcTerminal[]> {
    const r = await this.exec(['ls', '--json']);
    return (r.terminals ?? []).map(toTerminal);
  }

  async get(address: string): Promise<HcTerminal> {
    return toTerminal(await this.exec(['get', address, '--json']));
  }

  /**
   * Starts a program in a new terminal and returns its full record.
   * The program runs through the person's login shell, as herdr-app's own
   * launcher does, so it sees the same PATH they have in a terminal.
   * With --keep, a lost program can return as a new process or a shell.
   */
  async run(o: { cwd: string; argv: string[]; labels?: Record<string, string> }): Promise<HcTerminal> {
    const args = ['run', '--bg', '--json', '--no-parent', '--keep', '--cwd', o.cwd];
    for (const [k, v] of Object.entries(o.labels ?? {})) args.push('--label', `${k}=${v}`);
    const shell = process.platform === 'win32' ? undefined : process.env.SHELL || '/bin/sh';
    args.push('--', ...(shell ? [shell, '-l', '-i', '-c', 'exec "$@"', shell] : []), ...o.argv);
    const r = await this.exec(args);
    if (!r.address) throw new HcError('herdr-core did not return a terminal address');
    // Some hc versions return only the address on launch.
    try {
      return await this.get(r.address);
    } catch {
      throw new HcError(`Started ${r.address} but could not verify it. Check Herdr before retrying.`);
    }
  }

  /**
   * Ends a terminal and removes it, which also closes its tab in herdr-app.
   * Keep is turned off first; otherwise herdr-core would put a shell in the program's place.
   */
  async end(address: string): Promise<void> {
    await this.exec(['keep', address, '--off', '--json']).catch(() => undefined);
    await this.exec(['kill', address, '--json']).catch((e) => {
      if (!(e instanceof HcError && e.kind === 'not_found')) throw e;
    });
    await this.exec(['rm', address, '--json']).catch(() => undefined); // herdr-core may have removed it already
  }

  /** Pastes text and presses Enter. herdr-core refuses when the program is blocked. Never force a send. */
  async send(address: string, text: string): Promise<void> {
    await this.exec(['send', '--json', address, text]);
  }
}

function parseJson(s: string): any | undefined {
  const t = s?.trim();
  if (!t || (t[0] !== '{' && t[0] !== '[')) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

function toTerminal(t: any): HcTerminal {
  // `hc ls` gives status as a word; `hc get` gives {app, msg, state}.
  const st = typeof t.status === 'string' ? { state: t.status } : (t.status ?? {});
  return {
    address: t.address,
    agent: st.app ?? t.agent ?? t.foreground?.name,
    cwd: t.foreground?.cwd ?? t.cwd,
    state: t.state,
    where: t.where ?? t.labels?.where,
    status: st.state,
    statusMsg: st.msg,
    title: t.title || undefined,
    labels: t.labels,
    foreground: t.foreground?.name,
    foregroundPid: t.foreground?.pid,
    createdMs: t.created_ms,
    pid: t.pid,
    reason: t.reason,
  };
}

/** True when a terminal is sitting at a shell prompt, where typed text would run as commands. */
export function atShell(t: HcTerminal): boolean {
  return /^-?(zsh|bash|fish|sh|dash|ksh|tcsh|csh|nu|xonsh|pwsh|powershell|cmd)(\.exe)?$/i.test(t.foreground ?? '');
}

/** True for terminals that look like a coding agent rather than a shell. */
export function isAgent(t: HcTerminal): boolean {
  return t.state === 'live' && (t.status !== undefined || /claude|codex|agent|opencode|gemini|aider/i.test(t.agent ?? ''));
}

/** A fresh herdr-app space or tab id; an id herdr-app has not seen becomes a new one. */
export function newHerdrId(prefix: 'sp' | 'tb'): string {
  return prefix + randomBytes(16).toString('hex');
}
