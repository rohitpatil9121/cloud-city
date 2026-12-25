import {PASS, type BuildingId, type Cause, type EventId, type Guard, type Sim} from './sim';

export const guards: Record<Guard, {name: string; does: string}> = {
  scaling: {name: 'Auto scaling', does: 'Opens more servers when it gets busy'},
  zone: {name: 'Second zone', does: 'A copy of the city with its own power'},
  cdn: {name: 'CDN', does: 'Answers 4 in 10 visitors at the gate'},
  cache: {name: 'Cache', does: 'Remembers answers to spare the database'},
};
export const GUARDS = Object.keys(guards) as Guard[];

export const events: Record<EventId, {name: string; now: string}> = {
  sale: {name: 'Big sale', now: 'Everyone is arriving at once.'},
  blackout: {name: 'Power cut', now: 'Zone A has lost power.'},
  crash: {name: 'Database crash', now: 'The main database just failed.'},
};
export const EVENTS = Object.keys(events) as EventId[];

const causes: Record<Cause, string> = {
  servers: 'There were not enough servers for the crowd.',
  power: 'The servers lost power and nobody could take over.',
  database: 'The database could not answer.',
  lb: 'The load balancer was down, so nobody could get in.',
};

const why: Record<Guard, string> = {
  scaling: 'Auto scaling would open more servers.',
  zone: 'A second zone would keep running with its own power and a standby database.',
  cdn: 'A CDN would answer many visitors before they reach your servers.',
  cache: 'A cache would answer repeat questions without the database.',
};

export function explain(event: NonNullable<Sim['event']>, next: Guard | null) {
  const [cause, lost] = (Object.entries(event.causes) as [Cause, number][]).sort((a, b) => b[1] - a[1])[0];
  return `${lost < 1 ? 'Nobody was turned away.' : event.served / event.asked >= PASS ? 'A few were turned away while the city recovered.' : causes[cause]}${next ? ` ${why[next]}` : ''}`;
}

export function labelOf(sim: Sim, id: BuildingId): string {
  if (id === 'lb') return 'Load balancer';
  if (id === 'cdn') return 'CDN';
  if (id === 'cache') return 'Cache';
  if (id === 'dbA' || id === 'dbB') return sim.primary === id.slice(2) ? 'Database' : 'Standby';
  return `Server ${Number(id.slice(1)) + 1}`;
}

/** One sentence about the city right now, worst news first. */
export function news(sim: Sim): {text: string; bad: boolean} {
  const {failed, demand, load} = sim.now;
  const lost = Object.values(failed).reduce((a, b) => a + b, 0);
  const share = demand ? lost / demand : 0;
  if (share > 0.01) {
    if (sim.failover > 0) return {text: 'The standby database is taking over.', bad: true};
    const worst = (Object.entries(failed) as [Cause, number][]).sort((a, b) => b[1] - a[1])[0][0];
    const text = {
      lb: sim.now.cdn ? 'Only the CDN is still answering.' : 'Load balancer down. Nobody can get in.',
      power: 'Zone A is dark. Its servers are off.',
      servers: sim.servers.some((s) => s.status === 'boot') ? 'Full. New servers are opening.' : 'Not enough servers for everyone.',
      database: sim.db[sim.primary].status === 'up' && sim.power[sim.primary] ? 'The database is overloaded.' : 'The database is down.',
    }[worst];
    return {text, bad: true};
  }
  if (sim.event) return {text: events[sim.event.id].now, bad: false};
  if (load > 0.85) return {text: 'Busy, but everyone is served.', bad: false};
  return {text: 'All calm. Everyone is served.', bad: false};
}
