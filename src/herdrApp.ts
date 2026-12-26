// The only place that knows the herdr-app CLI. No vscode imports.
// herdr-core carries a terminal's space and tab as ids in labels; the names
// belong to herdr-app, so naming needs its window to be open. Everything here
// is best effort: an agent runs the same whether or not its tab got a name.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The herdr-app space id that stands for a space name. The same name always
 * gives the same id, so every review agent lands in one space without a lookup;
 * herdr-app makes the space the first time it sees the id.
 */
export function spaceIdFor(name: string): string {
  return 'sp' + createHash('sha256').update(`decompr:${name}`).digest('hex').slice(0, 32);
}

export class HerdrApp {
  private bin: string;

  constructor(bin = 'herdr-app') {
    // VS Code started from the Dock may not have ~/.local/bin on PATH.
    const fallback = join(homedir(), '.local', 'bin', 'herdr-app');
    this.bin = bin === 'herdr-app' && existsSync(fallback) ? fallback : bin;
  }

  /** Runs one herdr-app command. Resolves to what went wrong, or undefined when it worked. */
  private run(command: string, args: Record<string, string>): Promise<string | undefined> {
    return new Promise((resolve) => {
      execFile(this.bin, ['do', command, JSON.stringify(args)], { timeout: 10_000 }, (err, stdout, stderr) => {
        if (!err) return resolve(undefined);
        let text = (stderr || stdout || err.message).trim();
        try {
          text = JSON.parse(stdout).error ?? text;
        } catch {
          /* not JSON: keep the raw text */
        }
        resolve(text);
      });
    });
  }

  /** Switches herdr-app to the tab holding a terminal and brings its window forward. Returns what went wrong, if anything. */
  async show(terminal: string): Promise<string | undefined> {
    const problem = await this.run('agent.focus', { terminal });
    if (problem) return problem;
    // herdr-app has no command to raise its own window; on macOS `open` does it.
    if (process.platform === 'darwin') await new Promise<void>((r) => execFile('open', ['-a', 'Herdr'], () => r()));
    return undefined;
  }

  /**
   * Names a space and, when `tabName` is given, a tab in it. Returns what went
   * wrong, if anything. herdr-app learns of a new terminal a moment after
   * herdr-core starts it, so "no space" and "no tab" are retried for a few seconds.
   */
  async name(o: { space: string; spaceName: string; tab: string; tabName?: string }): Promise<string | undefined> {
    const renames: [string, Record<string, string>][] = [['space.rename', { id: o.space, name: o.spaceName }]];
    if (o.tabName) renames.push(['tab.rename', { id: o.tab, name: o.tabName }]);
    for (const [command, args] of renames) {
      for (let attempt = 1; ; attempt++) {
        const problem = await this.run(command, args);
        if (!problem) break;
        if (attempt >= 12 || !/^no (space|tab) /.test(problem)) return problem;
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    return undefined;
  }
}
