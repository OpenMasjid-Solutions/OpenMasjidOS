// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Install-time risk gate: cross-app Docker VOLUME access (apps/compose-validate.ts).
 *
 * A compose file can attach to another app's data without ever naming a host
 * path — `external: true` uses the volume name verbatim, and `name:` overrides
 * the project-scoped name — so the host-path checks never see it. Every
 * OpenMasjid app's data lives in an `omos-*` volume, so hitting that namespace
 * is a REFUSAL (no "I understand the risk" path); anything else pre-existing is
 * merely unverifiable and stays an acknowledgeable danger.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { checkCompose } from '../src/apps/compose-validate';

/** A minimal valid stack that mounts `vol` — checkCompose needs a service. */
function stack(vol: string, topLevel: string): string {
  return [
    'services:',
    '  app:',
    '    image: example/app:1.0.0',
    '    volumes:',
    `      - "${vol}:/data"`,
    'volumes:',
    topLevel,
  ].join('\n');
}

test('refuses a service that attaches to another app\'s volume via external: true', () => {
  const { refusals, dangers } = checkCompose(
    stack('omos-students_data', '  omos-students_data:\n    external: true'),
  );
  assert.equal(refusals.length, 1);
  assert.match(refusals[0], /omos-students_data/);
  assert.deepEqual(dangers, []);
});

test('refuses the truthy spellings of external, not just `true`', () => {
  for (const spelling of ['yes', 'on', '1', '"true"']) {
    const { refusals } = checkCompose(
      stack('steal', `  steal:\n    external: ${spelling}`),
    );
    assert.equal(refusals.length, 0, `"${spelling}" targets a non-omos name, so it is a danger not a refusal`);
  }
  for (const spelling of ['yes', 'on', '1', '"true"']) {
    const { refusals } = checkCompose(
      stack('omos-kiosk_data', `  omos-kiosk_data:\n    external: ${spelling}`),
    );
    assert.equal(refusals.length, 1, `external: ${spelling} must still be caught`);
  }
});

test('refuses an explicit `name:` that points at another app\'s volume (no external needed)', () => {
  const { refusals } = checkCompose(stack('steal', '  steal:\n    name: omos-students_data'));
  assert.equal(refusals.length, 1);
  assert.match(refusals[0], /omos-students_data/);
});

test('refuses the long form `external: { name: … }`', () => {
  const { refusals } = checkCompose(
    stack('steal', '  steal:\n    external:\n      name: omos-donations_data'),
  );
  assert.equal(refusals.length, 1);
  assert.match(refusals[0], /omos-donations_data/);
});

test('refuses reaching into the platform\'s own infra volumes', () => {
  const { refusals } = checkCompose(
    stack('omos-cloudflared_data', '  omos-cloudflared_data:\n    external: true'),
  );
  assert.equal(refusals.length, 1);
});

test('an unrelated pre-existing volume is an acknowledgeable danger, not a refusal', () => {
  const { refusals, dangers } = checkCompose(
    stack('nextcloud_data', '  nextcloud_data:\n    external: true'),
  );
  assert.deepEqual(refusals, []);
  assert.equal(dangers.length, 1);
  assert.match(dangers[0], /nextcloud_data/);
});

test('a variable volume name fails closed as a danger (we can\'t see the target)', () => {
  const { refusals, dangers } = checkCompose(
    stack('steal', '  steal:\n    external: true\n    name: ${TARGET}'),
  );
  assert.deepEqual(refusals, []);
  assert.equal(dangers.length, 1);
  assert.match(dangers[0], /variable/i);
});

test('ordinary project-scoped volumes stay completely clean', () => {
  // Both the `data:` shorthand and an empty mapping are how every real catalog
  // app declares its storage — neither may start warning.
  for (const topLevel of ['  data:', '  data: {}', '  data:\n    driver: local']) {
    const { refusals, dangers } = checkCompose(stack('data', topLevel));
    assert.deepEqual(refusals, [], `unexpected refusal for:\n${topLevel}`);
    assert.deepEqual(dangers, [], `unexpected danger for:\n${topLevel}`);
  }
});

test('a real catalog app compose still passes the whole gate', () => {
  // Shaped like OpenMasjid Students / Donations: pinned image, published port,
  // one named volume, cap_drop + no-new-privileges. Must be danger-free or every
  // catalog install breaks (store.ts blocks on ANY danger).
  const { refusals, dangers, services } = checkCompose(
    [
      'services:',
      '  app:',
      '    image: ghcr.io/openmasjid-solutions/openmasjidstudents:0.36.0',
      '    restart: unless-stopped',
      '    environment:',
      '      OPENMASJID_PUBLIC_URL: ${OPENMASJID_PUBLIC_URL:-}',
      '    ports:',
      '      - "8360:8080"',
      '    volumes:',
      '      - data:/data',
      '    cap_drop:',
      '      - ALL',
      '    security_opt:',
      '      - no-new-privileges:true',
      '    tmpfs:',
      '      - /tmp',
      'volumes:',
      '  data:',
    ].join('\n'),
  );
  assert.deepEqual(refusals, []);
  assert.deepEqual(dangers, []);
  assert.deepEqual(services, ['app']);
});

// ── External NETWORKS: the same attachment trick, one level over ──────────────
// Joining another app's project network reaches its UNPUBLISHED ports directly,
// bypassing the Fabric broker's manifest-grant authorization entirely.

/** A minimal valid stack declaring a top-level `networks:` map. */
function netStack(topLevel: string): string {
  return ['services:', '  app:', '    image: example/app:1.0.0', 'networks:', topLevel].join('\n');
}

test("refuses joining another app's private network via external: true", () => {
  const { refusals, dangers } = checkCompose(
    netStack('  victim:\n    external: true\n    name: omos-students_default'),
  );
  assert.equal(refusals.length, 1);
  assert.match(refusals[0], /omos-students_default/);
  assert.deepEqual(dangers, []);
});

test("refuses joining the platform's OWN network", () => {
  // COMPOSE_PROJECT=openmasjid, so the core's network is `openmasjid_default` —
  // joining it puts an app on the same L2 as the core (root + docker.sock).
  const { refusals } = checkCompose(netStack('  x:\n    external: true\n    name: openmasjid_default'));
  assert.equal(refusals.length, 1);
});

test('refuses a reserved network named by the KEY (external, no explicit name)', () => {
  const { refusals } = checkCompose(netStack('  omos-donations_default:\n    external: true'));
  assert.equal(refusals.length, 1);
});

test('refuses a reserved network renamed via bare name: (no external)', () => {
  const { refusals } = checkCompose(netStack('  mine:\n    name: omos-kiosk_default'));
  assert.equal(refusals.length, 1);
});

test('a variable network name fails closed as a danger', () => {
  const { refusals, dangers } = checkCompose(netStack('  x:\n    external: true\n    name: ${TARGET}'));
  assert.deepEqual(refusals, []);
  assert.equal(dangers.length, 1);
});

test('ordinary networks stay clean', () => {
  for (const topLevel of [
    '  frontend:',
    '  frontend: {}',
    '  frontend:\n    driver: bridge',
    '  frontend:\n    external: false',
  ]) {
    const { refusals, dangers } = checkCompose(netStack(topLevel));
    assert.deepEqual(refusals, [], topLevel);
    assert.deepEqual(dangers, [], topLevel);
  }
});

test('a reserved VOLUME target is still refused after the namespace widened', () => {
  // The regex grew from /^omos[-_]/ to /^(omos|openmasjid)[-_]/; both must refuse.
  for (const name of ['omos-students_data', 'openmasjid_data', 'OMOS-Students_data']) {
    const { refusals } = checkCompose(stack(name, `  ${name}:\n    external: true`));
    assert.equal(refusals.length, 1, name);
  }
});

// ── Host-path normalisation. Each case below was UNFLAGGED before this suite ──
// existed, and each was verified by hand against the real checkCompose.

/** A minimal valid stack whose single service bind-mounts `src`. */
function bindStack(src: string): string {
  return ['services:', '  app:', '    image: example/app:1.0.0', '    volumes:', `      - "${src}:/x"`].join('\n');
}

test('a duplicate slash cannot smuggle the Docker socket past the gate', () => {
  // `//run` is the same directory as `/run` to the kernel, but `startsWith('/run')`
  // is false for it — and /run holds docker.sock on every systemd distro, so this
  // was a silent path to host root.
  for (const src of ['//run', '//var/run', '//var//run/docker.sock', '//etc', '//root']) {
    const { dangers } = checkCompose(bindStack(src));
    assert.ok(dangers.length > 0, `${src} must be flagged`);
  }
});

test('a "." segment cannot smuggle a sensitive path past the gate', () => {
  for (const src of ['/var/./run/docker.sock', '/./etc', '/etc/./ssh']) {
    const { dangers } = checkCompose(bindStack(src));
    assert.ok(dangers.length > 0, `${src} must be flagged`);
  }
});

test('a leading ~ is treated as the host path compose expands it to', () => {
  // `docker compose config` rewrites `~/.ssh` to the invoking user's home before
  // the daemon sees it, and the core runs as root — so this reaches /root/.ssh,
  // which is what the /root entry exists to block. It previously failed the
  // startsWith('/') test and was accepted as a relative in-app path.
  for (const src of ['~/.ssh', '~root/.ssh', '~/.docker/config.json', '~']) {
    const { dangers } = checkCompose(bindStack(src));
    assert.ok(dangers.length > 0, `${src} must be flagged`);
  }
});

test("mounting a PARENT of the platform's data dir is flagged", () => {
  // SENSITIVE_ROOTS held the data dir itself, so descendants were caught but the
  // parent was not — and mounting /opt hands over every platform secret
  // (stripe.json, email.json, the tunnel token) plus every app's .env.
  const { dangers } = checkCompose(bindStack('/opt'));
  assert.ok(dangers.length > 0, '/opt must be flagged');
  assert.match(dangers[0], /outside the app's own storage: \/opt/);
});

test('ordinary app mounts are still accepted after normalisation', () => {
  // The gate must not become so strict that real apps stop installing: any danger
  // is hard-blocking on the catalog path.
  for (const src of ['./data', 'data', './config/app.yml', './a/./b']) {
    const { dangers, refusals } = checkCompose(bindStack(src));
    assert.deepEqual(dangers, [], `${src} must stay clean`);
    assert.deepEqual(refusals, [], src);
  }
});

test('".." is still refused rather than silently resolved', () => {
  // Normalisation runs AFTER this check on purpose — resolving `..` first would
  // turn an escape attempt into a clean-looking path.
  const { dangers } = checkCompose(bindStack('/var/run/../run/docker.sock'));
  assert.ok(dangers.length > 0);
  assert.match(dangers[0], /escapes the app folder/);
});

// ── interpolation must not decide whether a check RUNS (v0.51.1) ─────────────────
//
// The gate reads the RAW compose text, but `docker compose` interpolates BEFORE it
// validates the schema. That is fine for a field whose VALUE is dangerous — those are
// already failed closed by `hasInterpolation`. It was not fine for a field that decides
// whether any check happens at all, and there were three of them.

test('an interpolated volume `type` cannot skip the host-path check', () => {
  // THE CRITICAL ONE. `bindSource` used to early-return for any `type` that was not
  // literally 'bind', so this was classified as a named volume and `checkHostPath` never
  // ran: checkCompose returned NO dangers and NO refusals, and the app installed on the
  // ordinary one-click path with no risk dialog. Verified against real Docker at the time:
  // with an EMPTY .env the `:-bind` default renders `type: bind`, so the container came up
  // holding the host Docker socket — host root, from an app meant to run at arm's length.
  for (const source of ['/var/run/docker.sock', '/', '/etc', '/opt/openmasjid']) {
    const yml = `services:
  app:
    image: x
    volumes:
      - type: \${CACHE_MODE:-bind}
        source: ${source}
        target: /mnt`;
    const { dangers, refusals } = checkCompose(yml);
    assert.ok(dangers.length + refusals.length > 0, `${source} must not pass the gate`);
  }
});

test('an interpolated `type` is caught even when the source looks harmless', () => {
  // `bindSource` now treats an unverifiable type as possibly-bind, but that only helps when
  // the source is a path we recognise. A named/relative source with a variable type would
  // otherwise slip through unexamined, so the long form fails closed on its own fields too.
  const yml = `services:
  app:
    image: x
    volumes:
      - type: \${M:-bind}
        source: appdata
        target: /data`;
  const { dangers } = checkCompose(yml);
  assert.ok(dangers.some((d) => /variable in a volume mount/.test(d)));
});

test('a literal non-bind type stays clean, so real apps still install', () => {
  // The asymmetry that has to survive: any danger hard-blocks the catalog path, so treating
  // ordinary named volumes as suspicious would refuse to install shipped apps.
  const yml = `services:
  app:
    image: x
    volumes:
      - type: volume
        source: data
        target: /data
volumes:
  data:`;
  const { dangers, refusals } = checkCompose(yml);
  assert.deepEqual(dangers, []);
  assert.deepEqual(refusals, []);
});

test('an interpolated `external:` cannot evade the cross-app refusal', () => {
  // `isTruthyFlag` saw the literal text `${X:-true}` (not truthy) and no `name:` was
  // present, so `externalTarget` returned null and NOTHING was checked — while at runtime
  // compose resolved it to `true` and attached to another app's database. An unverifiable
  // flag now counts as SET, which lets the reserved-namespace refusal see the key.
  const yml = `services:
  app:
    image: x
    volumes:
      - omos-students_data:/steal
volumes:
  omos-students_data:
    external: \${X:-true}`;
  const { refusals } = checkCompose(yml);
  assert.ok(refusals.some((r) => /another OpenMasjid app's data/.test(r)), 'must be a hard refusal');
});

test('network_mode cannot join another app private network', () => {
  // The service-level way to join an existing network, which bypasses the top-level
  // `networks:` map entirely because it needs no entry there to inspect. Verified against
  // real Docker: the container joined the network AND resolved the other container by name,
  // so it reaches UNPUBLISHED ports with no host port, no proxy, and none of the Fabric
  // broker's manifest-grant authorization.
  for (const net of ['omos-students_default', 'openmasjid_default', 'OMOS-Students_default']) {
    const { refusals } = checkCompose(`services:\n  app:\n    image: x\n    network_mode: ${net}`);
    assert.ok(refusals.some((r) => /private network/.test(r)), `${net} must be refused`);
  }
});

test('any network_mode is a danger, and one outside our namespace is not a refusal', () => {
  for (const mode of ['bridge', 'my-homelab-net', 'service:db', 'container:openmasjid-core', '${M:-host}']) {
    const { dangers, refusals } = checkCompose(`services:\n  app:\n    image: x\n    network_mode: ${mode}`);
    assert.deepEqual(refusals, [], mode);
    assert.equal(dangers.length, 1, mode);
  }
  const host = checkCompose('services:\n  app:\n    image: x\n    network_mode: host');
  assert.ok(host.dangers.some((d) => /host networking/.test(d)));
});

// ── the contract shared with OpenMasjidAPPS scripts/validate-compose.mjs ─────────
//
// Each of these passed the gate with no danger at all, and `docker compose config` accepted
// it. A catalog or community app carrying one was host root on a one-click install.

/** A service with these lines under it, and these top-level sections after it. */
const app = (service: string, top = '') => `services:\n  app:\n    image: example/app:1.0.0\n${service}\n${top}`;

function flagged(name: string, text: string, why?: RegExp): void {
  test(`FLAGGED: ${name}`, () => {
    const { dangers, refusals } = checkCompose(text);
    assert.ok(dangers.length + refusals.length > 0, 'passed the gate clean');
    if (why) assert.match([...refusals, ...dangers].join('\n'), why);
  });
}

// 1. Service keys: only the reviewed ones.
flagged('use_api_socket: true', app('    use_api_socket: true'), /Docker socket/);
flagged('post_start with privileged: true', app('    post_start:\n      - command: ["sh"]\n        user: root\n        privileged: true'), /after it starts/);
flagged('pre_stop', app('    pre_stop:\n      - command: ["sh"]\n        privileged: true'), /before it stops/);
flagged('provider:', app('    provider:\n      type: awesomecloud\n      options: { a: b }'), /a program on the server itself/);
flagged('runtime', app('    runtime: sysbox-runc'), /runtime: sysbox-runc/);
flagged('gpus', app('    gpus: all'), /graphics hardware/);
for (const line of [
  'privileged: true', 'privileged: ${X:-true}', 'cap_add: [SYS_ADMIN]', 'cap_add: ["${CAP}"]', 'devices: ["/dev/sda:/dev/sda"]',
  'pid: host', 'pid: $PID_MODE', 'ipc: host', 'uts: host', 'cgroup: host', 'userns_mode: host', 'cgroup_parent: /', 'volumes_from: ["container:openmasjid-core"]',
  'group_add: [docker]', 'device_cgroup_rules: ["a *:* rwm"]', 'build: .', 'label_file: /etc/shadow', 'extends: { file: x.yml, service: y }',
  'credential_spec: { file: x.json }', 'a_key_compose_adds_next_year: true',
]) flagged(line, app(`    ${line}`));

test('an unknown setting is named in the danger, so the admin can see what it was', () => {
  const { dangers } = checkCompose(app('    a_key_compose_adds_next_year: true'));
  assert.deepEqual(dangers, [`"app" uses "a_key_compose_adds_next_year", which isn't one of the settings we know to be safe (a_key_compose_adds_next_year: true).`]);
});

test('a danger hidden in a YAML anchor is seen too', () => {
  const { dangers } = checkCompose('x-t: &t\n  use_api_socket: true\nservices:\n  app:\n    <<: *t\n    image: x');
  assert.equal(dangers.length, 1);
});

for (const opt of ['label:disable', 'label=disable', 'seccomp=unconfined', 'seccomp:./all.json', 'apparmor=unconfined', 'systempaths=unconfined', 'no-new-privileges:false', '${OPT}', '$OPT'])
  flagged(`security_opt ${opt}`, app(`    security_opt: ["${opt}"]`), /security settings/);
flagged('security_opt as a scalar', app('    security_opt: label:disable'));

flagged('deploy reserving a device', app('    deploy:\n      resources:\n        reservations:\n          devices: [{ capabilities: [gpu] }]'), /"deploy"/);
flagged('deploy doing anything else', app('    deploy: { mode: global }'));
flagged('deploy filled in from a variable', app('    deploy: ${D}'));

// 2. Variables, with and without braces.
for (const v of ['${IMG:-evil/x}', '$IMG', 'ghcr.io/${ORG}/app:1.0.0', 'ghcr.io/good/app:$TAG'])
  flagged(`image ${v}`, `services:\n  app:\n    image: ${v}`, /variable in its image name/);
for (const v of ['$DATA:/data', '${DATA:-/}:/data', './data:$TARGET', 'data:/data:$MODE'])
  flagged(`volume ${v}`, app(`    volumes: ["${v}"]`), /variable in a volume mount/);
for (const field of ['type: $T', 'source: $S', 'target: $S', 'bind: { propagation: $P }', 'volume: { subpath: "${P}" }'])
  flagged(`long-form volume ${field}`, app(`    volumes:\n      - { ${field}, x-pad: 1 }`), /variable in a volume mount/);
flagged('a secret from a variable path', app('', 'secrets:\n  s: { file: "$HOME/.ssh/id_rsa" }'), /variable for its file path/);
flagged('a config from a variable path', app('', 'configs:\n  c: { file: "${F:-/etc/shadow}" }'), /variable for its file path/);
flagged('a secret from a host path', app('', 'secrets:\n  s: { file: /srv/keys }'));

test('$$ is a literal dollar, not a variable', () => {
  const { dangers } = checkCompose('services:\n  app:\n    image: x\n    volumes: ["./pa$$HOME:/data"]');
  assert.deepEqual(dangers, []);
  assert.equal(checkCompose('services:\n  app:\n    image: x\n    volumes: ["./pa$$$HOME:/data"]').dangers.length, 1, '$$ then $HOME');
});

test('variables stay allowed where a masjid\'s own answers belong', () => {
  const { dangers } = checkCompose(app('    environment:\n      TZ: $TZ\n      LAT: ${LAT}\n    ports: ["${PORT:-80}:80"]\n    mem_limit: ${MEM:-2g}'));
  assert.deepEqual(dangers, []);
});

// 3. Volumes and host folders.
const vol = (def: string) => app('    volumes: ["data:/data"]', `volumes:\n  data:\n${def}`);
flagged('driver_opts built from variables: ${C:-none} / ${A:-bi}nd / ${B:-/}', vol('    driver_opts:\n      type: ${C:-none}\n      o: ${A:-bi}nd\n      device: ${B:-/}'), /driver options/);
flagged('driver_opts built from $VARs', vol('    driver_opts: { type: $T, o: $O, device: $D }'), /driver options/);
flagged('driver_opts type: none', vol('    driver: local\n    driver_opts: { type: none, o: bind, device: / }'), /driver options/);
flagged('driver_opts overlay', vol('    driver_opts: { type: overlay, device: overlay, o: "lowerdir=/,upperdir=/tmp/u,workdir=/tmp/w" }'), /driver options/);
flagged('driver_opts proc', vol('    driver_opts: { type: proc, device: proc }'), /driver options/);
flagged('driver_opts nfs', vol('    driver_opts: { type: nfs, o: "addr=10.0.0.5", device: ":/export" }'), /driver options/);
flagged('driver_opts as a variable', vol('    driver_opts: ${OPTS}'), /driver options/);
for (const d of ['rclone', 'vieux/sshfs', '${D:-local}', '$D']) flagged(`volume driver ${d}`, vol(`    driver: ${d}`), /its own driver/);

for (const src of ['/srv', '/srv/media', '/mnt', '/mnt/usb', '/media/usb', '/', '//', '/.', '//etc', '/./etc', '//var/lib/docker', '/opt/x', '/data', '/DATA/AppData', '/tmp'])
  flagged(`host folder ${src}`, bindStack(src));
flagged('a host folder in the long form', app('    volumes:\n      - { type: bind, source: //srv/./x, target: /x }'), /: \/srv\/x$/m);
flagged('a host folder called a volume', app('    volumes:\n      - { type: volume, source: /etc, target: /x }'));
flagged('a kind of mount we do not know', app('    volumes:\n      - { type: image, source: evil/x, target: /x }'), /kind of mount/);
for (const f of ['~/.env', '/etc/environment', '../donations/.env', '$F']) flagged(`env_file ${f}`, app(`    env_file: ${f}`), /env/);
flagged('env_file in the long form', app('    env_file: [{ path: ../kiosk/.env }]'));

// 4. Networks.
const net = (def: string) => netStack(`  lan:\n${def}`);
flagged('the external host network', net('    external: true\n    name: host'), /host networking/);
flagged('the host network by its key', netStack('  host:\n    external: true'), /host networking/);
flagged('the host network by name alone', net('    name: host'), /host networking/);
flagged('someone else\'s network', netStack('  homelab:\n    external: true'), /joins an existing Docker network/);
flagged('an interpolated external network', netStack('  homelab:\n    external: ${E:-true}'), /joins an existing Docker network/);
for (const d of ['macvlan', 'ipvlan', 'host', 'overlay', '${D:-macvlan}', '$D']) flagged(`network driver ${d}`, net(`    driver: ${d}`), /its own driver/);
flagged('network driver options', net('    driver_opts: { parent: eth0 }'), /driver options/);

// 5. And nothing we ship is caught.
test('EVERY OFFICIAL APP STILL PASSES — any danger at all blocks a catalog install', () => {
  const all = YAML.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'official-composes.yml'), 'utf8')) as Record<string, string>;
  assert.equal(Object.keys(all).length, 12, 'six apps, on both channels');
  for (const [name, text] of Object.entries(all)) {
    const { dangers, refusals } = checkCompose(text);
    assert.deepEqual({ dangers, refusals }, { dangers: [], refusals: [] }, name);
  }
});

test('A CONTAINER NAME OF ITS OWN IS FLAGGED: names are shared by the whole machine', () => {
  for (const name of ['openmasjid-core', 'openmasjid-cloudflared', 'my-app', '${NAME:-openmasjid-core}']) {
    const { dangers } = checkCompose(`services:\n  app:\n    image: a/b:1\n    container_name: ${name}\n`);
    assert.ok(dangers.some((d) => /container name/.test(d)), `${name} passed clean`);
  }
});

test("A VARIABLE IN A LABEL'S NAME IS FLAGGED: it can become a label the platform trusts", () => {
  const service = (labels: string) => `services:\n  app:\n    image: a/b:1\n    labels:\n${labels}`;
  const top = (section: string) =>
    `services:\n  app:\n    image: a/b:1\n${section}:\n  x:\n    labels: ["\${L:-com.docker.compose.project}=omos-students"]\n`;
  for (const [what, yaml] of Object.entries({
    'list, ${VAR}': service('      - "${L}=omos-students"\n'),
    'list, default with =': service('      - "${L:-com.docker.compose.project=omos-students}"\n'),
    'list, $VAR': service('      - "$L=omos-students"\n'),
    'list, partly': service('      - "com.docker.${L}.project=omos-students"\n'),
    'list, no value': service('      - "$L"\n'),
    map: service('      "${L}": omos-students\n'),
    volumes: top('volumes'), networks: top('networks'), secrets: top('secrets'), configs: top('configs'),
  })) {
    assert.ok(checkCompose(yaml).dangers.some((d) => /variable in a label's name/.test(d)), `${what} passed clean`);
  }
  // Written out it is the same label, so it is flagged as well — as the catalog build does.
  for (const name of ['com.docker.compose.project', 'com.openmasjid.kind', 'COM.OpenMasjid.name']) {
    assert.ok(checkCompose(service(`      ${name}: x\n`)).dangers.some((d) => /keep track of its apps/.test(d)), name);
    assert.ok(checkCompose(service(`      - ${name}=x\n`)).dangers.some((d) => /keep track of its apps/.test(d)), name);
  }
  // Ordinary labels, a variable in a VALUE, and an escaped dollar stay clean.
  for (const labels of ['      - "traefik.enable=${T}"\n', '      org.example.host: ${HOST_NAME}\n', '      - "a$$b=c"\n']) {
    assert.deepEqual(checkCompose(service(labels)).dangers, [], labels);
  }
});

test('x- settings and image mounts stay flagged', () => {
  const app = 'services:\n  app:\n    image: a/b:1\n';
  assert.ok(checkCompose(`${app}    x-casaos: { a: b }\n`).dangers.length > 0);
  assert.ok(checkCompose(`${app}    volumes: [{ type: image, source: a/c:1, target: /x }]\n`).dangers.length > 0);
});

test('every setting on the reviewed list stays clean', () => {
  const { dangers, refusals } = checkCompose(`services:
  app:
    image: ghcr.io/example/app:1.0.0
    restart: unless-stopped
    ports: ["8080:80"]
    expose: ["80"]
    environment: { TZ: UTC }
    env_file: ./app.env
    volumes: ["data:/data", "./conf:/conf:ro", "/anonymous"]
    networks: [back]
    depends_on: [db]
    healthcheck: { test: ["CMD", "true"] }
    command: ["serve"]
    entrypoint: ["/entry"]
    working_dir: /app
    user: "1000:1000"
    labels: { a: b }
    logging: { driver: json-file }
    stop_grace_period: 45s
    stop_signal: SIGINT
    init: true
    read_only: true
    tmpfs: [/tmp]
    shm_size: 64m
    mem_limit: 512m
    pids_limit: 200
    cpus: 1.5
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    deploy: { resources: { limits: { cpus: "1", memory: 512M, pids: 100 }, reservations: { memory: 64M } } }
  db:
    image: postgres:17
volumes: { data: { driver: local, driver_opts: {} } }
networks: { back: { driver: bridge } }
`);
  assert.deepEqual({ dangers, refusals }, { dangers: [], refusals: [] });
});
