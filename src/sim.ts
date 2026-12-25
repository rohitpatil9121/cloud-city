// The cloud behind the city. Plain numbers and no drawing, so it can be tested on its own.
// It is a teaching model: the shape of the behaviour is real, the capacities are chosen to be easy to follow.

export type Zone = 'A' | 'B';
export type Guard = 'scaling' | 'zone' | 'cdn' | 'cache';
export type Status = 'up' | 'boot' | 'down' | 'empty';
export type Cause = 'lb' | 'servers' | 'power' | 'database';
export type EventId = 'sale' | 'blackout' | 'crash';
export type BuildingId = 'cdn' | 'lb' | 'cache' | 'dbA' | 'dbB' | `s${number}`;

export const SERVER_RPS = 100;
export const DB_RPS = 250;
export const CDN_HITS = 0.4;
export const CACHE_HITS = 0.7;
export const PER_ZONE = 4;
export const EVENT_SECONDS = 30;
export const PASS = 0.95;
const BOOT = 2.5; // seconds for a new server to open
const FAILOVER = 3; // seconds for the standby database to take over
const NOTICE = 1.5; // seconds before auto scaling replaces a dead server
const REPAIR = 20; // seconds for someone to fix a building by hand
const TARGET = 0.65; // auto scaling aims for servers this busy
const COOLDOWN = 6; // seconds of quiet before a server is removed

export type Part = {status: Status; t: number};
export type Server = Part & {zone: Zone; slot: number};

export type Sim = {
  time: number;
  traffic: number; // what the slider asks for, requests per second
  guards: Record<Guard, boolean>;
  power: Record<Zone, boolean>;
  servers: Server[];
  cdn: Part;
  lb: Part;
  cache: Part;
  db: Record<Zone, Part>;
  primary: Zone;
  failover: number;
  quiet: number;
  event: {id: EventId; t: number; asked: number; served: number; causes: Record<Cause, number>} | null;
  now: Flow;
};

/** Requests per second in each part of the city, for the last step. */
export type Flow = {
  demand: number;
  cdn: number;
  servers: number;
  cache: number;
  database: number;
  served: number;
  failed: Record<Cause, number>;
  load: number; // how busy the servers are, 1 = full
  wait: number; // milliseconds
};

const part = (status: Status): Part => ({status, t: 0});
const noFailures = (): Record<Cause, number> => ({lb: 0, servers: 0, power: 0, database: 0});
const idle = (): Flow => ({demand: 0, cdn: 0, servers: 0, cache: 0, database: 0, served: 0, failed: noFailures(), load: 0, wait: 0});

export function createSim(guards: Partial<Record<Guard, boolean>> = {}): Sim {
  const g = {scaling: false, zone: false, cdn: false, cache: false, ...guards};
  const servers: Server[] = (['A', 'B'] as Zone[]).flatMap((zone) =>
    Array.from({length: PER_ZONE}, (_, slot) => ({zone, slot, t: 0, status: (slot < 2 && (zone === 'A' || g.zone) ? 'up' : 'empty') as Status})),
  );
  return {
    time: 0, traffic: 120, guards: g, power: {A: true, B: true}, servers,
    cdn: part(g.cdn ? 'up' : 'empty'), lb: part('up'), cache: part(g.cache ? 'up' : 'empty'),
    db: {A: part('up'), B: part(g.zone ? 'up' : 'empty')}, primary: 'A', failover: 0, quiet: 0, event: null, now: idle(),
  };
}

export function setGuard(sim: Sim, guard: Guard, on: boolean) {
  sim.guards[guard] = on;
  if (guard === 'cdn' || guard === 'cache') sim[guard] = part(on ? 'boot' : 'empty');
  if (guard === 'zone') {
    sim.db.B = part(on ? 'boot' : 'empty');
    if (!on) sim.primary = 'A';
    for (const s of sim.servers) if (s.zone === 'B') Object.assign(s, part(on && s.slot < 2 ? 'boot' : 'empty'));
  }
  if (guard === 'scaling' && !on)
    for (const s of sim.servers) {
      if (s.slot >= 2) Object.assign(s, part('empty'));
      else if (s.status === 'empty' && (s.zone === 'A' || sim.guards.zone)) Object.assign(s, part('boot'));
    }
}

export function find(sim: Sim, id: BuildingId): Part {
  if (id === 'dbA') return sim.db.A;
  if (id === 'dbB') return sim.db.B;
  if (id === 'cdn' || id === 'lb' || id === 'cache') return sim[id];
  return sim.servers[Number(id.slice(1))];
}

/** Knocks a building out, or opens it again if it is already out. */
export function hit(sim: Sim, id: BuildingId) {
  const p = find(sim, id);
  if (p.status === 'empty') return;
  Object.assign(p, part(p.status === 'down' ? 'boot' : 'down'));
}

export function startEvent(sim: Sim, id: EventId) {
  sim.power.A = sim.power.B = true;
  sim.primary = 'A';
  sim.failover = 0;
  for (const p of [sim.lb, sim.cdn, sim.cache, sim.db.A, sim.db.B, ...sim.servers]) if (p.status === 'down' || p.status === 'boot') Object.assign(p, part('up'));
  sim.event = {id, t: 0, asked: 0, served: 0, causes: noFailures()};
  if (id === 'crash') sim.db.A = part('down');
  if (id === 'blackout') sim.power.A = false;
}

/** Traffic right now. A sale climbs to 900 requests a second and falls away again. */
export function demandOf(sim: Sim): number {
  if (sim.event?.id !== 'sale') return sim.traffic;
  const t = sim.event.t;
  const swell = Math.min(1, t / 10) * Math.min(1, Math.max(0, (EVENT_SECONDS - t) / 5));
  return sim.traffic + Math.max(0, 900 - sim.traffic) * swell;
}

const live = (sim: Sim, s: Server) => s.status === 'up' && sim.power[s.zone];

/** Moves the city forward. Returns the finished event, once, when one ends. */
export function step(sim: Sim, dt: number): Sim['event'] {
  sim.time += dt;
  const {guards} = sim;

  // Buildings open, and broken ones are repaired by hand if nothing faster happens.
  for (const p of [sim.lb, sim.cdn, sim.cache, sim.db.A, sim.db.B, ...sim.servers]) {
    p.t += dt;
    if (p.status === 'boot' && p.t >= BOOT) Object.assign(p, part('up'));
    if (p.status === 'down' && p.t >= REPAIR) Object.assign(p, part('boot'));
  }

  // The standby takes over when the main database is gone.
  const other: Zone = sim.primary === 'A' ? 'B' : 'A';
  const dbLive = (z: Zone) => sim.db[z].status === 'up' && sim.power[z];
  if (!dbLive(sim.primary) && dbLive(other)) {
    sim.failover += dt;
    if (sim.failover >= FAILOVER) {
      sim.primary = other;
      sim.failover = 0;
    }
  } else sim.failover = 0;

  // Where each request ends up.
  const demand = demandOf(sim);
  const failed = noFailures();
  const cdn = sim.cdn.status === 'up' ? demand * CDN_HITS : 0;
  const arriving = demand - cdn;
  const capacity = sim.servers.filter((s) => live(sim, s)).length * SERVER_RPS;
  let onServers = 0;
  if (sim.lb.status !== 'up') failed.lb = arriving;
  else {
    onServers = Math.min(arriving, capacity);
    const dark = sim.servers.some((s) => s.status === 'up' && !sim.power[s.zone]);
    failed[dark ? 'power' : 'servers'] = arriving - onServers;
  }
  const cache = sim.cache.status === 'up' ? onServers * CACHE_HITS : 0;
  const database = Math.min(onServers - cache, dbLive(sim.primary) ? DB_RPS : 0);
  failed.database = onServers - cache - database;
  const served = cdn + cache + database;

  const load = capacity ? arriving / capacity : arriving ? 1 : 0;
  const queue = (x: number) => Math.min(20, x / Math.max(0.05, 1 - x));
  const dbLoad = (onServers - cache) / DB_RPS;
  const wait = served ? (cdn * 20 + cache * (45 + 25 * queue(Math.min(load, 1))) + database * (80 + 25 * queue(Math.min(load, 1)) + 20 * queue(Math.min(dbLoad, 1)))) / served : 0;
  sim.now = {demand, cdn, servers: onServers, cache, database, served, failed, load, wait};

  if (guards.scaling) scale(sim, arriving, dt);

  if (!sim.event) return null;
  const e = sim.event;
  e.t += dt;
  e.asked += demand * dt;
  e.served += served * dt;
  for (const c of Object.keys(failed) as Cause[]) e.causes[c] += failed[c] * dt;
  if (e.t < EVENT_SECONDS) return null;
  sim.event = null;
  sim.power.A = sim.power.B = true;
  return e;
}

/** Auto scaling: enough servers to stay near the target, shared between the zones that have power. */
function scale(sim: Sim, arriving: number, dt: number) {
  const zones = (['A', 'B'] as Zone[]).filter((z) => sim.power[z] && (z === 'A' || sim.guards.zone));
  if (!zones.length) return;
  const room = zones.length * PER_ZONE;
  const wanted = Math.min(room, Math.max(2, Math.ceil(arriving / (SERVER_RPS * TARGET))));
  const mine = sim.servers.filter((s) => zones.includes(s.zone));
  for (const s of mine) if (s.status === 'down' && s.t >= NOTICE) Object.assign(s, part('empty'));

  const count = (z?: Zone) => mine.filter((s) => (!z || s.zone === z) && (s.status === 'up' || s.status === 'boot')).length;
  while (count() < wanted) {
    const spot = mine
      .filter((s) => s.status === 'empty')
      .sort((a, b) => count(a.zone) - count(b.zone) || a.slot - b.slot)[0];
    if (!spot) break;
    Object.assign(spot, part('boot'));
  }
  sim.quiet = count() > wanted ? sim.quiet + dt : 0;
  if (sim.quiet >= COOLDOWN) {
    const extra = mine
      .filter((s) => s.status === 'up')
      .sort((a, b) => count(b.zone) - count(a.zone) || b.slot - a.slot)[0];
    if (extra) Object.assign(extra, part('empty'));
    sim.quiet = COOLDOWN - 1; // then one a second
  }
}

/** Everything that is switched on and has to be paid for. */
export const running = (sim: Sim) =>
  [sim.lb, sim.cdn, sim.cache, sim.db.A, sim.db.B, ...sim.servers].filter((p) => p.status !== 'empty').length;

/** The one safeguard that would have helped most, or null when everything useful is already on. */
export function advice(event: NonNullable<Sim['event']>, guards: Record<Guard, boolean>): Guard | null {
  const order: Record<Cause, Guard[]> = {
    servers: ['scaling', 'cdn', 'zone'],
    power: ['zone', 'scaling'],
    database: event.id === 'sale' ? ['cache', 'cdn'] : ['zone', 'cache'],
    lb: [],
  };
  const worst = (Object.entries(event.causes) as [Cause, number][]).sort((a, b) => b[1] - a[1]);
  for (const [cause, lost] of worst) if (lost > 0) for (const g of order[cause]) if (!guards[g]) return g;
  return null;
}
