// Credentials for the forge REST calls, tried in this order:
// VS Code's built-in sign-in, then a saved or environment token, then a token
// from the gh or az CLI if one is installed.

import * as vscode from 'vscode';
import { execFile } from 'node:child_process';

export type ForgeKind = 'github' | 'ado';

/** The Azure DevOps resource id that Entra tokens are requested for. */
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';

interface Candidate {
  name: string;
  header(): Promise<string | undefined>;
}

export class Auth {
  private winner = new Map<ForgeKind, { name: string; header: string }>();
  private declined = new Set<ForgeKind>();

  constructor(
    private secrets: vscode.SecretStorage,
    private log: (s: string) => void,
  ) {}

  private candidates(kind: ForgeKind): Candidate[] {
    const provider = kind === 'github' ? 'github' : 'microsoft';
    const scopes = kind === 'github' ? ['repo'] : [`${ADO_RESOURCE}/.default`];
    const bearer = (t?: string) => (t ? `Bearer ${t}` : undefined);
    const pat = (t?: string) =>
      !t ? undefined : kind === 'github' ? `Bearer ${t}` : `Basic ${Buffer.from(':' + t).toString('base64')}`;
    return [
      {
        name: 'VS Code sign-in',
        header: async () =>
          bearer((await vscode.authentication.getSession(provider, scopes, { silent: true }))?.accessToken),
      },
      {
        name: 'VS Code sign-in (asked)',
        header: async () => {
          if (this.declined.has(kind)) return undefined;
          try {
            return bearer((await vscode.authentication.getSession(provider, scopes, { createIfNone: true })).accessToken);
          } catch {
            this.declined.add(kind); // don't ask again this session
            return undefined;
          }
        },
      },
      { name: 'saved token', header: async () => pat(await this.secrets.get(secretKey(kind))) },
      {
        name: 'environment token',
        header: async () =>
          pat(kind === 'github' ? (process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN) : process.env.AZURE_DEVOPS_EXT_PAT),
      },
      { name: kind === 'github' ? 'gh CLI token' : 'az CLI token', header: async () => bearer(await cliToken(kind)) },
    ];
  }

  /** fetch with whichever credential the forge accepts; remembers the one that worked. */
  async fetch(kind: ForgeKind, url: string, init?: RequestInit): Promise<Response> {
    const origin = kind === 'github' ? 'https://api.github.com' : 'https://dev.azure.com';
    if (new URL(url).origin !== origin) throw new Error(`Unexpected API origin for ${kind}.`);
    // Inspect redirects as responses so an Azure sign-in redirect can fall through to the next credential.
    const go = (header: string) => fetch(url, { ...init, redirect: 'manual', headers: { ...(init?.headers ?? {}), Authorization: header } });

    const cached = this.winner.get(kind);
    // Posting first verifies the PR with a GET. Never replay a write with another credential.
    if (init?.method === 'POST') {
      if (!cached) throw new Error('Refresh the PR to sign in before posting.');
      const res = await go(cached.header);
      if (rejected(kind, res)) this.winner.delete(kind);
      return res;
    }
    if (cached) {
      const res = await go(cached.header);
      if (res.status !== 401 && !(kind === 'ado' && notJson(res))) return res;
      this.winner.delete(kind);
    }

    let last: Response | undefined;
    const tried = new Set<string>();
    for (const c of this.candidates(kind)) {
      const header = await c.header().catch(() => undefined);
      if (!header || tried.has(header)) continue;
      tried.add(header);
      const res = await go(header);
      if (!rejected(kind, res)) {
        this.winner.set(kind, { name: c.name, header });
        this.log(`auth: ${kind} accepted ${c.name}`);
        return res;
      }
      this.log(`auth: ${kind} rejected ${c.name} (${res.status})`);
      last = res;
    }
    if (last) return last;
    throw new Error(
      `No credentials for ${kind === 'github' ? 'GitHub' : 'Azure DevOps'}. Sign in when asked, or run "DecomPR: Set Access Token (PAT)".`,
    );
  }

  async setToken(): Promise<void> {
    const pick = await vscode.window.showQuickPick(
      [
        { label: 'GitHub', forge: 'github' as const },
        { label: 'Azure DevOps', forge: 'ado' as const },
      ],
      { title: 'Which forge is the token for?' },
    );
    if (!pick) return;
    const kind: ForgeKind = pick.forge;
    const token = await vscode.window.showInputBox({
      title: `${pick.label} access token`,
      prompt: 'Stored in VS Code secret storage. Leave empty to remove the saved token.',
      password: true,
      ignoreFocusOut: true,
    });
    if (token === undefined) return;
    if (token) await this.secrets.store(secretKey(kind), token);
    else await this.secrets.delete(secretKey(kind));
    this.winner.delete(kind);
  }
}

const secretKey = (kind: ForgeKind) => `decompr.token.${kind}`;

const notJson = (res: Response) => !(res.headers.get('content-type') ?? '').includes('json');

/** Before any credential has worked, a 403 or 404 may just mean "this token can't see the repo". */
function rejected(kind: ForgeKind, res: Response): boolean {
  if ([401, 403, 404].includes(res.status)) return true;
  // Azure DevOps answers a bad token with a sign-in page instead of an error.
  return kind === 'ado' && (res.status === 203 || notJson(res));
}

function cliToken(kind: ForgeKind): Promise<string | undefined> {
  const [bin, args] =
    kind === 'github'
      ? ['gh', ['auth', 'token']]
      : ['az', ['account', 'get-access-token', '--resource', ADO_RESOURCE, '--query', 'accessToken', '-o', 'tsv']];
  const env = { ...process.env, PATH: `${process.env.PATH ?? ''}:/opt/homebrew/bin:/usr/local/bin` };
  return new Promise((resolve) => {
    execFile(bin as string, args as string[], { env, timeout: 20_000 }, (err, stdout) => {
      resolve(err ? undefined : stdout.trim() || undefined);
    });
  });
}
