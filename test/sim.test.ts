import assert from 'node:assert/strict';
import {test} from 'node:test';
import {advice, createSim, DB_RPS, EVENT_SECONDS, hit, PASS, setGuard, startEvent, step, type EventId, type Guard, type Sim} from '../src/sim.ts';

const DT = 0.05;
const ALL = {scaling: true, zone: true, cdn: true, cache: true};
const run = (sim: Sim, seconds: number) => {
  let ended = null;
  for (let t = 0; t < seconds; t += DT) ended = step(sim, DT) ?? ended;
  return ended;
};
function play(id: EventId, guards: Partial<Record<Guard, boolean>>) {
  const sim = createSim(guards);
  run(sim, 5);
  startEvent(sim, id);
  const e = run(sim, EVENT_SECONDS + 1)!;
  return {share: e.served / e.asked, e, sim};
}

test('every request is either served or counted as failed', () => {
  const sim = createSim({cdn: true, cache: true});
  sim.traffic = 1000;
  for (let i = 0; i < 400; i++) {
    if (i === 100) hit(sim, 'dbA');
    if (i === 200) hit(sim, 'lb');
    step(sim, DT);
    const {served, failed, demand} = sim.now;
    const lost = Object.values(failed).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(served + lost - demand) < 1e-6);
    assert.ok(served >= -1e-9 && Object.values(failed).every((f) => f >= -1e-9));
  }
});

test('a quiet day is fine with no safeguards at all', () => {
  const sim = createSim();
  run(sim, 10);
  assert.equal(sim.now.served, 120);
});

test('each disaster beats a bare city and loses to a prepared one', () => {
  for (const id of ['sale', 'blackout', 'crash'] as EventId[]) {
    const bare = play(id, {}).share;
    const ready = play(id, ALL).share;
    console.log(`  ${id}: bare ${(bare * 100).toFixed(1)}%  all safeguards ${(ready * 100).toFixed(1)}%`);
    assert.ok(bare < 0.7, `${id} bare ${bare}`);
    assert.ok(ready >= 0.9, `${id} ready ${ready}`);
  }
});

test('following the advice always leads to a pass', () => {
  for (const id of ['sale', 'blackout', 'crash'] as EventId[]) {
    const guards: Record<Guard, boolean> = {scaling: false, zone: false, cdn: false, cache: false};
    const path: string[] = [];
    for (;;) {
      const {share, e} = play(id, guards);
      path.push(`${(share * 100).toFixed(0)}%`);
      if (share >= PASS) break;
      const next = advice(e, guards);
      assert.ok(next, `${id} is stuck at ${share} with ${JSON.stringify(guards)}`);
      guards[next] = true;
      path.push(next);
    }
    console.log(`  ${id}: ${path.join(' > ')}`);
  }
});

test('auto scaling adds servers for a rush and removes them afterwards', () => {
  const sim = createSim({scaling: true, zone: true});
  const up = () => sim.servers.filter((s) => s.status === 'up').length;
  sim.traffic = 500;
  run(sim, 10);
  assert.equal(up(), 8);
  sim.traffic = 60;
  run(sim, 30);
  assert.equal(up(), 2);
  assert.deepEqual([...new Set(sim.servers.filter((s) => s.status === 'up').map((s) => s.zone))].sort(), ['A', 'B']);
});

test('a dead server is replaced by auto scaling, and slowly by hand without it', () => {
  const quick = createSim({scaling: true});
  hit(quick, 's0');
  run(quick, 6);
  assert.equal(quick.servers.filter((s) => s.status === 'up').length, 2);
  const slow = createSim();
  hit(slow, 's0');
  run(slow, 6);
  assert.equal(slow.servers.filter((s) => s.status === 'up').length, 1);
});

test('the standby database takes over in the other zone', () => {
  const sim = createSim({zone: true});
  hit(sim, 'dbA');
  step(sim, DT);
  assert.equal(sim.now.served, 0);
  run(sim, 4);
  assert.equal(sim.primary, 'B');
  assert.equal(sim.now.served, 120);
});

test('the cache takes pressure off the database', () => {
  const sim = createSim({scaling: true, zone: true});
  sim.traffic = 600;
  run(sim, 10);
  assert.equal(sim.now.database, DB_RPS);
  assert.ok(sim.now.failed.database > 0);
  setGuard(sim, 'cache', true);
  run(sim, 5);
  assert.equal(sim.now.failed.database, 0);
});

test('switching the second zone off again leaves a working city', () => {
  const sim = createSim({zone: true});
  hit(sim, 'dbA');
  run(sim, 5);
  setGuard(sim, 'zone', false);
  hit(sim, 'dbA');
  run(sim, 5);
  assert.equal(sim.primary, 'A');
  assert.equal(sim.now.served, 120);
});

test('switching auto scaling off goes back to two servers in each zone', () => {
  const sim = createSim({scaling: true, zone: true});
  sim.traffic = 20;
  run(sim, 30);
  setGuard(sim, 'scaling', false);
  run(sim, 5);
  assert.equal(sim.servers.filter((s) => s.status === 'up').length, 4);
});

test('a safeguard added right before a disaster is ready when it starts', () => {
  const sim = createSim();
  setGuard(sim, 'zone', true);
  startEvent(sim, 'crash');
  assert.equal(sim.db.B.status, 'up');
  assert.equal(sim.db.A.status, 'down');
});
