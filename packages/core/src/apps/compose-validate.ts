// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Validates a docker-compose file before we ever run it (CLAUDE.md §11, §15).
 * Two outcomes:
 *   - parse failure  → hard error, nothing runs.
 *   - dangerous keys → list of human-readable warnings; the caller requires an
 *                      explicit "I understand the risk" acknowledgement.
 *
 * It is an ALLOW-LIST wherever it can be: a service key, a volume or network driver or a
 * host path we have not reviewed is a danger. It used to list the dangerous ones instead,
 * and Compose kept growing new ones (`use_api_socket`, `post_start`, `provider`, `gpus`)
 * that no list had heard of.
 *
 * The rules are a contract shared with OpenMasjidAPPS `scripts/validate-compose.mjs`, so
 * that "passes the catalog build" means "installs here". Change both together.
 */
import path from 'node:path';
import YAML from 'yaml';

export interface ComposeCheck {
  /** Parsed object (only when the YAML is structurally valid). */
  parsed: Record<string, unknown> | null;
  /** Friendly descriptions of risky settings found. Empty = clean. */
  dangers: string[];
  /**
   * Dangers that can NEVER be acknowledged away — the stack is refused outright,
   * with no "I understand the risk" path. Reserved for settings that have no
   * legitimate app use and whose only effect is to breach ANOTHER app's data.
   */
  refusals: string[];
  /** Service names found, for display. */
  services: string[];
}

/** The only service settings we vouch for. Everything the official apps use, plus the
 *  ordinary ones that cannot reach outside the container. `security_opt`, `deploy`,
 *  `volumes`, `env_file`, `image` and `labels` are allowed as KEYS and have their values
 *  checked. `container_name` is NOT here: names are shared by the whole machine. */
const SAFE_SERVICE_KEYS = new Set([
  'image', 'restart', 'ports', 'expose', 'environment', 'env_file', 'volumes',
  'networks', 'depends_on', 'healthcheck', 'command', 'entrypoint', 'working_dir', 'user', 'labels',
  'logging', 'stop_grace_period', 'stop_signal', 'init', 'read_only', 'tmpfs', 'shm_size',
  'mem_limit', 'pids_limit', 'cpus', 'cap_drop', 'security_opt', 'deploy',
]);

/** What the best-known unsafe settings do, in words. Only the wording depends on this
 *  table: a key that is not in it is flagged just the same. */
const UNSAFE_KEY_REASONS: Record<string, string> = {
  build: 'builds its image from a "build" context we can\'t inspect — it should use a pre-built, pinned image',
  cap_add: 'adds extra Linux capabilities',
  container_name: 'sets its own container name, which can clash with OpenMasjidOS itself or another app',
  cgroup: 'changes its cgroup isolation',
  device_cgroup_rules: 'sets device cgroup rules (direct host device access)',
  devices: 'passes host devices into the container',
  extends: 'uses "extends", which merges settings we can\'t check',
  gpus: 'asks for direct access to the graphics hardware',
  group_add: 'joins extra user groups, which can include the machine\'s own',
  ipc: 'changes its IPC isolation (it can share the machine\'s or another container\'s memory)',
  network_mode: 'sets its own network mode, which can mean host networking or another container\'s network',
  pid: 'changes its process isolation (it can see the machine\'s or another container\'s processes)',
  post_start: 'runs extra commands after it starts, which can have full access to this machine',
  pre_stop: 'runs extra commands before it stops, which can have full access to this machine',
  privileged: 'asks for privileged mode (full access to this machine)',
  provider: 'runs a program on the server itself instead of a container',
  runtime: 'chooses its own container runtime',
  use_api_socket: 'asks for the Docker socket — that grants control of every container on the machine',
  userns_mode: 'changes its user-namespace isolation',
  uts: 'can read or change the machine\'s hostname',
  volumes_from: 'copies another container\'s mounts — it can inherit the platform\'s Docker socket and data folder',
};

/**
 * True if a value contains a docker-compose interpolation reference (`${VAR}`,
 * `${VAR:-default}` or `$VAR`) that isn't an escaped `$$`. We validate the RAW
 * text, but `docker compose up` interpolates first — so a dangerous setting
 * hidden behind a variable (e.g. `privileged: ${X:-true}`) would parse as a
 * harmless string here and only turn dangerous at runtime. We therefore treat
 * any interpolation in a security-sensitive field as a danger (fail closed).
 */
function hasInterpolation(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  return /\$(\{|[A-Za-z_])/.test(v.replace(/\$\$/g, ''));
}

/** Normalise to an array — compose accepts a scalar OR a list for several fields, and a
 *  scalar form was slipping past array-only checks. */
function toArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v == null ? [] : [v];
}

/** Docker Compose coerces several spellings of a boolean field to `true`
 *  (compose-go's toBoolean: true/yes/on/1/y, case-insensitive, plus the number
 *  1). A strict `=== true` check missed `external: yes|on|1|"true"` — so match
 *  the real coercion here. */
function isTruthyFlag(v: unknown): boolean {
  if (v === true) return true;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return /^(true|yes|on|1|y)$/i.test(v.trim());
  return false;
}

/** Top-level `secrets:`/`configs:` entries with a `file:` source are bind-mounted
 *  from the host into the container (non-swarm `docker compose`), so a `file:`
 *  pointing at the Docker socket, /etc/shadow, the platform data dir, etc. is an
 *  arbitrary host-file read. Check each file source exactly like a bind mount.
 *  (Relative, in-folder paths are fine there.) */
function checkFileSources(section: string, defs: unknown, dangers: string[]): void {
  if (!defs || typeof defs !== 'object') return;
  for (const [name, def] of Object.entries(defs as Record<string, unknown>)) {
    if (!def || typeof def !== 'object') continue;
    const file = (def as { file?: unknown }).file;
    if (typeof file !== 'string') continue;
    if (hasInterpolation(file)) {
      dangers.push(`${section} "${name}" uses a variable for its file path, so we can't check it's safe.`);
      continue;
    }
    checkHostPath(`${section} "${name}"`, file, dangers);
  }
}

/** `~` (compose expands it to root's home), an absolute path, or one that climbs out. */
function leavesAppFolder(p: string): boolean {
  return /^[~/]/.test(p) || /(^|\/)\.\.(\/|$)/.test(p);
}

/** Flag any host path that is not a relative one inside the app's own folder. There is no
 *  list of "sensitive" folders any more: `/srv` and `/mnt` hold a masjid's own files, and
 *  a list is only ever as good as what someone thought of. */
function checkHostPath(label: string, raw: string, dangers: string[]): void {
  const src = raw.trim();
  if (!leavesAppFolder(src)) return; // a named volume, or a path inside the app folder
  // The ".." test runs BEFORE normalisation on purpose: we want to REFUSE a path
  // containing "..", not silently resolve it into something that looks clean.
  if (/(^|\/)\.\.(\/|$)/.test(src)) {
    dangers.push(`${label} mounts a path that escapes the app folder (it contains "..").`);
    return;
  }
  if (src.startsWith('~')) {
    dangers.push(`${label} mounts a path in the server's own home folder (${src}).`);
    return;
  }
  // So `//run` and `/./etc` are named as what they are.
  const norm = path.posix.normalize(src).replace(/\/+$/, '') || '/';
  if (norm.endsWith('docker.sock')) {
    dangers.push(`${label} mounts the Docker socket — that grants control of every container on the machine.`);
  } else if (norm === '/') {
    dangers.push(`${label} mounts the entire host filesystem.`);
  } else {
    dangers.push(`${label} mounts a folder of the server itself, outside the app's own storage: ${norm}`);
  }
}

function checkVolume(name: string, v: unknown, dangers: string[]): void {
  // FIRST, and anywhere in the mount, in either spelling: compose fills variables in before
  // it reads the file, so `type: ${M:-bind}` or `source: ${S:-/}` can turn into anything.
  if (hasInterpolation(typeof v === 'string' ? v : JSON.stringify(v))) {
    dangers.push(`"${name}" uses a variable in a volume mount, so we can't check it's safe.`);
    return;
  }
  if (typeof v === 'string') {
    // Without a ":" it is an anonymous volume at a container path, not a host path.
    if (v.includes(':')) checkHostPath(`"${name}"`, v.split(':')[0], dangers);
    return;
  }
  if (!v || typeof v !== 'object') return;
  const { type, source } = v as { type?: unknown; source?: unknown };
  if (type !== undefined && !['bind', 'volume', 'tmpfs'].includes(String(type))) {
    dangers.push(`"${name}" uses a kind of mount we can't check (${String(type)}).`);
    return;
  }
  if (typeof source === 'string') checkHostPath(`"${name}"`, source, dangers);
}

/**
 * Only Docker's own default drivers, with no options. The `local` volume driver's options
 * are the arguments of a `mount` command run as root — `type: none` + `device: /` is the
 * whole host, and so are `overlay` and `proc` — and a `macvlan` network puts the app
 * straight on the masjid's network. Checking the options one by one was walked past with
 * `type: ${C:-none}`, so there is nothing to check now: any option at all is a danger.
 */
function checkDrivers(kind: 'Volume' | 'Network', defs: unknown, dangers: string[]): void {
  if (!defs || typeof defs !== 'object') return;
  const standard = kind === 'Volume' ? 'local' : 'bridge';
  const reach = kind === 'Volume' ? "the server's own folders" : "the server's own network";
  for (const [name, def] of Object.entries(defs as Record<string, unknown>)) {
    if (!def || typeof def !== 'object') continue;
    const { driver, driver_opts: opts } = def as { driver?: unknown; driver_opts?: unknown };
    if (driver != null && driver !== standard) {
      dangers.push(`${kind} "${name}" uses its own driver (${String(driver)}), which can reach ${reach}.`);
    }
    if (opts != null && (typeof opts !== 'object' || Object.keys(opts).length > 0)) {
      dangers.push(`${kind} "${name}" sets driver options, which can reach ${reach}.`);
    }
  }
}

/** The reserved Docker naming namespace. Every app's volumes and networks are
 *  `omos-<app>_<name>` (the compose project prefix), the platform's tunnel infra
 *  is `omos-cloudflared*`, and the core's own stack is `openmasjid*`
 *  (COMPOSE_PROJECT in install.sh). Nothing an app declares may attach to any of
 *  it — that is another app's data, or the core itself. */
const RESERVED_NAMESPACE_RE = /^(omos|openmasjid)[-_]/i;

/**
 * A compose file can point a "named" volume at an ALREADY-EXISTING Docker volume
 * in two ways, neither of which looks like a host bind:
 *   - `external: true`  → the volume name is used verbatim (the key, or `name:`),
 *   - `name: <literal>` → compose v2 skips the project prefix and uses that name.
 * So a stack could declare
 *     services: { x: { volumes: ["omos-students_data:/steal"] } }
 *     volumes:  { omos-students_data: { external: true } }
 * and read another app's database, because checkHostPath() only ever
 * look at HOST paths and a named volume returns early. Cross-app data access has
 * no legitimate use, so a target inside the reserved `omos-` namespace is a HARD
 * REFUSAL; any other pre-existing/renamed volume is merely unverifiable, so it
 * stays an acknowledgeable danger for the advanced custom/community paths.
 */
/**
 * Resolve what an `external:`/`name:` entry actually attaches to, for both the
 * `volumes:` and `networks:` top-level maps (they share this grammar exactly).
 * Returns null for an ordinary project-scoped entry that needs no checking.
 */
function externalTarget(key: string, def: unknown): { isExternal: boolean; target: string } | null {
  // `data:` / `data: {}` — an ordinary project-scoped entry. Nothing to check.
  if (!def || typeof def !== 'object') return null;
  const d = def as Record<string, unknown>;
  const ext = d.external;
  // `external: true|yes|1` (short form) or `external: { name: … }` (long form).
  //
  // An INTERPOLATED value counts as external too, and that is not pedantry: with
  //     volumes: { omos-students_data: { external: ${X:-true} } }
  // `isTruthyFlag` sees the literal text `${X:-true}` (not truthy), so `isExternal` was
  // false, `name` was absent, and the function returned null — no check of any kind. At
  // runtime compose interpolates it to `true` and the container attaches to another app's
  // database. Treating an unverifiable flag as SET is the same fail-closed rule applied to
  // interpolated mounts, and it lets the existing reserved-namespace refusal below do its
  // job: with `external` believed, the target falls back to the KEY, which is the real
  // volume name. (An interpolated `name:` was already covered by the `hasInterpolation`
  // check in the callers.)
  const isExternal = isTruthyFlag(ext) || hasInterpolation(ext) || (!!ext && typeof ext === 'object');
  const named =
    typeof d.name === 'string'
      ? d.name
      : ext && typeof ext === 'object' && typeof (ext as { name?: unknown }).name === 'string'
        ? (ext as { name: string }).name
        : null;
  if (!isExternal && named == null) return null;
  // With `external: true` and no explicit name, the KEY is the real name.
  return { isExternal, target: String(named ?? key).trim() };
}

function checkExternalVolumes(volumes: unknown, dangers: string[], refusals: string[]): void {
  if (!volumes || typeof volumes !== 'object') return;
  for (const [key, def] of Object.entries(volumes as Record<string, unknown>)) {
    const found = externalTarget(key, def);
    if (!found) continue;
    const { isExternal, target } = found;
    if (hasInterpolation(target)) {
      dangers.push(`Volume "${key}" uses a variable for its Docker volume name, so we can't check whose data it would open.`);
      continue;
    }
    if (RESERVED_NAMESPACE_RE.test(target)) {
      refusals.push(`Volume "${key}" attaches to another OpenMasjid app's data (${target}).`);
      continue;
    }
    dangers.push(
      isExternal
        ? `Volume "${key}" attaches to an existing Docker volume on this machine (${target}) — we can't check what's inside it.`
        : `Volume "${key}" renames itself to "${target}" instead of using its own storage, so it can open data that isn't its own.`,
    );
  }
}

/**
 * The same attachment trick, one level over: a top-level `networks:` entry can
 * join an ALREADY-EXISTING Docker network.
 *
 *     networks: { victim: { external: true, name: omos-students_default } }
 *
 * Every app's compose project gets a network called `omos-<id>_default`, and the
 * platform's own stack is `openmasjid_default`. Joining one puts the container on
 * the same L2 as that app's (or the core's) containers, so it can talk STRAIGHT
 * to their UNPUBLISHED ports — no host port, no proxy, and completely around the
 * Fabric broker's manifest-grant authorization. Same isolation class as the
 * volume case above, so the same verdict: reserved namespace is a hard REFUSAL.
 *
 * Any OTHER existing network is a danger. It used to be left alone for homelab networks,
 * which also waved through the network named `host` — the machine's own, exactly what
 * `network_mode: host` is flagged for. No official app declares a network at all, so
 * hard-blocking this on the catalog path costs nothing.
 */
function checkExternalNetworks(networks: unknown, dangers: string[], refusals: string[]): void {
  if (!networks || typeof networks !== 'object') return;
  for (const [key, def] of Object.entries(networks as Record<string, unknown>)) {
    const found = externalTarget(key, def);
    if (!found) continue;
    const { target } = found;
    if (hasInterpolation(target)) {
      dangers.push(`Network "${key}" uses a variable for its Docker network name, so we can't check what it would join.`);
      continue;
    }
    if (RESERVED_NAMESPACE_RE.test(target)) {
      refusals.push(`Network "${key}" joins another OpenMasjid app's private network (${target}).`);
      continue;
    }
    dangers.push(
      target.toLowerCase() === 'host'
        ? `Network "${key}" uses host networking (shares the machine's network directly).`
        : `Network "${key}" joins an existing Docker network on this machine (${target}), so it can reach whatever is on it.`,
    );
  }
}

/** Labels Docker Compose and the platform find apps by (docker/discovery.ts). */
const RESERVED_LABEL_RE = /^(com\.docker\.compose\.|com\.openmasjid\.)/i;

/** Flag a label the platform finds apps by, and a label whose NAME holds a variable, which
 *  could become one: compose fills in the `name=value` list form, names included. A
 *  variable in a label's value stays fine. */
function checkLabels(where: string, labels: unknown, dangers: string[]): void {
  if (!labels || typeof labels !== 'object') return;
  const names = Array.isArray(labels) ? labels.map((l) => String(l).split('=')[0]!.trim()) : Object.keys(labels);
  for (const name of names) {
    if (hasInterpolation(name)) {
      dangers.push(`${where} uses a variable in a label's name (${name}), so we can't check what it would be.`);
    } else if (RESERVED_LABEL_RE.test(name)) {
      dangers.push(`${where} sets a label OpenMasjidOS uses to keep track of its apps (${name}).`);
    }
  }
}

/** `deploy:` holding nothing but cpu, memory and process limits. */
function isPlainResourceLimits(deploy: unknown): boolean {
  const only = (v: unknown, keys: string[]): boolean =>
    v == null || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k)));
  if (!only(deploy, ['resources'])) return false;
  const res = (deploy as { resources?: unknown }).resources;
  if (!only(res, ['limits', 'reservations'])) return false;
  const { limits, reservations } = (res ?? {}) as { limits?: unknown; reservations?: unknown };
  return [limits, reservations].every((r) => only(r, ['cpus', 'memory', 'pids']));
}

export function checkCompose(text: string): ComposeCheck {
  let doc: unknown;
  try {
    // merge:true resolves YAML merge keys (`<<: *anchor`) the way `docker compose`
    // does, so a dangerous setting hidden in an anchor (e.g. `<<: *evil` carrying
    // privileged:true) lands on the service object where the checks below see it.
    // Without this, `<<` left the keys unmerged and the whole gate was bypassable.
    doc = YAML.parse(text, { merge: true });
  } catch (err) {
    throw new Error(
      `We couldn't read that Compose file. Please check it's valid YAML. (${(err as Error).message})`,
    );
  }
  if (!doc || typeof doc !== 'object') {
    throw new Error("That doesn't look like a Compose file — it has no services.");
  }

  const parsed = doc as Record<string, unknown>;
  const services = (parsed.services ?? {}) as Record<string, Record<string, unknown>>;
  const names = Object.keys(services);
  if (names.length === 0) {
    throw new Error('That Compose file defines no services, so there is nothing to run.');
  }

  const dangers: string[] = [];
  const refusals: string[] = [];
  // `include:`/`extends:` pull in configuration from other files that we never
  // see here but `docker compose up` merges in — so they could smuggle dangerous
  // settings past this check. Refuse to vouch for them.
  if (parsed.include) {
    dangers.push('This file uses "include", which pulls in settings we can\'t check.');
  }
  for (const [name, svc] of Object.entries(services)) {
    if (!svc || typeof svc !== 'object') continue;

    for (const [key, value] of Object.entries(svc)) {
      if (SAFE_SERVICE_KEYS.has(key)) continue;
      const reason = UNSAFE_KEY_REASONS[key] ?? `uses "${key}", which isn't one of the settings we know to be safe`;
      dangers.push(`"${name}" ${reason}${value !== null && typeof value !== 'object' ? ` (${key}: ${String(value)})` : ''}.`);
    }
    if (hasInterpolation(svc.image)) {
      dangers.push(`"${name}" uses a variable in its image name, so we can't check what it would download.`);
    }
    // `network_mode: <a bare docker network name>` is the SERVICE-LEVEL way to join an
    // existing network, and it bypasses `checkExternalNetworks` entirely because it needs no
    // top-level `networks:` entry to inspect. Verified against real Docker: a service with
    // `network_mode: omos-victim_default` joined that network and resolved the other
    // container by name — so it can reach an app's UNPUBLISHED ports directly, with no host
    // port, no proxy, and none of the Fabric broker's manifest-grant authorization. Same
    // isolation class as the external-network case, so the same verdict: a hard REFUSAL.
    if (typeof svc.network_mode === 'string' && RESERVED_NAMESPACE_RE.test(svc.network_mode.trim())) {
      refusals.push(`"${name}" joins another OpenMasjid app's private network (network_mode: ${svc.network_mode.trim()}).`);
    }
    // One value only. `label:disable`, `seccomp=<file>` and `apparmor=unconfined` all weaken
    // the sandbox, and only the last contains the word we used to look for.
    for (const opt of toArr(svc.security_opt)) {
      if (opt !== 'no-new-privileges:true') {
        dangers.push(`"${name}" changes the container's security settings (security_opt: ${String(opt)}).`);
      }
    }
    if (svc.deploy != null && !isPlainResourceLimits(svc.deploy)) {
      dangers.push(`"${name}" uses "deploy" for more than memory and processor limits, which can include the machine's devices.`);
    }
    // `env_file` is read by `docker compose` itself, relative to the compose file's
    // directory (the app folder). A path that leaves it can read another app's .env (its
    // Fabric secret) or the platform's config secrets (e.g. the Cloudflare token) straight
    // into this container's environment. In-folder relative files are fine.
    for (const ef of toArr(svc.env_file)) {
      const p = String((ef && typeof ef === 'object' ? (ef as { path?: unknown }).path : ef) ?? '').trim();
      if (hasInterpolation(p)) {
        dangers.push(`"${name}" uses a variable in "env_file", so we can't check it's safe.`);
      } else if (leavesAppFolder(p)) {
        dangers.push(`"${name}" reads an env file outside its own folder (${p}) — that could expose another app's or the platform's secrets.`);
      }
    }
    for (const v of toArr(svc.volumes)) checkVolume(name, v, dangers);
    checkLabels(`"${name}"`, svc.labels, dangers);
  }
  for (const [section, defs] of [
    ['Volume', parsed.volumes], ['Network', parsed.networks], ['Secret', parsed.secrets], ['Config', parsed.configs],
  ] as const) {
    if (!defs || typeof defs !== 'object') continue;
    for (const [name, def] of Object.entries(defs as Record<string, { labels?: unknown } | null>)) {
      checkLabels(`${section} "${name}"`, def?.labels, dangers);
    }
  }

  checkDrivers('Volume', parsed.volumes, dangers);
  checkDrivers('Network', parsed.networks, dangers);
  // …or point straight at ANOTHER APP's Docker volume via external:/name:.
  checkExternalVolumes(parsed.volumes, dangers, refusals);
  // The same attachment trick on networks — joins another app's private L2.
  checkExternalNetworks(parsed.networks, dangers, refusals);
  // Top-level file-based secrets/configs bind a host file into the container.
  checkFileSources('Secret', parsed.secrets, dangers);
  checkFileSources('Config', parsed.configs, dangers);

  return { parsed, dangers, refusals, services: names };
}
