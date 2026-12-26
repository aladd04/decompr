// Which forge a git remote URL points at. Pure; no vscode imports.

export type Remote =
  | { kind: 'github'; host: string; owner: string; repo: string }
  | { kind: 'ado'; org: string; project: string; repo: string };

const dec = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const ado = (org: string, project: string, repo: string): Remote => ({
  kind: 'ado',
  org: dec(org),
  project: dec(project),
  repo: dec(repo),
});

export function parseRemote(url: string): Remote | undefined {
  const u = url.trim();
  let m: RegExpExecArray | null;

  // https://[user@]dev.azure.com/{org}/{project}/_git/{repo}
  m = /^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+)/i.exec(u);
  if (m) return ado(m[1], m[2], m[3]);
  // https://dev.azure.com/{org}/_git/{repo}  (project named like the repo)
  m = /^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/_git\/([^/?#]+)/i.exec(u);
  if (m) return ado(m[1], m[2], m[2]);
  // https://{org}.visualstudio.com/[DefaultCollection/]{project}/_git/{repo}
  m = /^https?:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/?#]+)/i.exec(u);
  if (m) return ado(m[1], m[2], m[3]);
  m = /^https?:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?_git\/([^/?#]+)/i.exec(u);
  if (m) return ado(m[1], m[2], m[2]);
  // git@ssh.dev.azure.com:v3/{org}/{project}/{repo}, {org}@vs-ssh.visualstudio.com:v3/...
  m = /^(?:ssh:\/\/)?[^@/]+@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)(?::\d+)?[:/]v3\/([^/]+)\/([^/]+)\/([^/?#]+)/i.exec(u);
  if (m) return ado(m[1], m[2], m[3]);

  // The credentials we have are for github.com. Enterprise needs separate, per-host auth.
  m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)(github\.com)(?::\d+)?[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(u);
  if (m) return { kind: 'github', host: m[1].toLowerCase(), owner: m[2], repo: m[3] };

  return undefined;
}

export function remoteLabel(r: Remote): string {
  return r.kind === 'github' ? `GitHub ${r.owner}/${r.repo}` : `Azure DevOps ${r.project}/${r.repo}`;
}
