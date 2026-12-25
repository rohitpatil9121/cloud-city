import {useEffect, useRef, useState} from 'react';
import {City} from './city';
import {EVENTS, events, explain, GUARDS, guards, labelOf, news} from './content';
import {advice, createSim, EVENT_SECONDS, find, hit, PASS, running, setGuard, startEvent, step, type BuildingId, type EventId, type Guard, type Sim, type Zone} from './sim';

const STEP = 0.05;
const LABELS: BuildingId[] = ['cdn', 'lb', 'cache', 'dbA', 'dbB'];
type Result = {id: EventId; share: number; next: Guard | null; text: string};

export function App() {
  const sim = useRef<Sim>(null as unknown as Sim);
  sim.current ??= createSim();
  const stage = useRef<HTMLDivElement>(null);
  const labels = useRef<Partial<Record<BuildingId, HTMLButtonElement | null>>>({});
  const zones = useRef<Partial<Record<Zone, HTMLSpanElement | null>>>({});
  const tip = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [, redraw] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [best, setBest] = useState<Partial<Record<EventId, number>>>({});
  const [flat, setFlat] = useState(false);

  useEffect(() => {
    const host = stage.current!;
    let city: City | null = null;
    try {
      city = new City(host, matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      setFlat(true); // no 3D on this device: the controls and numbers still work
    }
    const watch = new ResizeObserver(() => city?.resize());
    watch.observe(host);

    let hover: {x: number; y: number} | null = null;
    let press = {x: 0, y: 0};
    const down = (e: PointerEvent) => (press = {x: e.clientX, y: e.clientY});
    const move = (e: PointerEvent) => (hover = e.pointerType === 'mouse' && !e.buttons ? {x: e.clientX, y: e.clientY} : null);
    const leave = () => (hover = null);
    const click = (e: MouseEvent) => {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) return; // that was a drag
      const id = city?.at(e.clientX, e.clientY);
      if (id) hit(sim.current, id);
    };
    const canvas = host.querySelector('canvas');
    canvas?.addEventListener('pointerdown', down);
    canvas?.addEventListener('pointermove', move);
    canvas?.addEventListener('pointerleave', leave);
    canvas?.addEventListener('click', click);

    let raf = 0;
    let last = performance.now();
    let owed = 0;
    let sinceDraw = 0;
    const at = {x: 0, y: 0};
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      owed += dt;
      const s = sim.current;
      while (owed >= STEP) {
        owed -= STEP;
        const ended = step(s, STEP);
        if (!ended) continue;
        const share = ended.served / ended.asked;
        const next = share >= PASS ? null : advice(ended, s.guards);
        setResult({id: ended.id, share, next, text: explain(ended, next)});
        setBest((b) => ({...b, [ended.id]: Math.max(b[ended.id] ?? 0, share)}));
      }
      if ((sinceDraw += dt) > 0.2) {
        sinceDraw = 0;
        redraw((n) => n + 1);
      }
      if (!city) return;
      city.frame(s, Math.min(dt, 0.1));
      for (const id of LABELS) {
        const el = labels.current[id];
        if (!el) continue;
        city.anchor(id, at);
        el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -100%)`;
      }
      for (const z of ['A', 'B'] as Zone[]) {
        city.zoneAnchor(z, at);
        zones.current[z]!.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -50%)`;
      }
      const id = hover && city.at(hover.x, hover.y);
      if (canvas) canvas.style.cursor = id ? 'pointer' : '';
      if (tip.current) {
        tip.current.hidden = !id;
        if (id && hover) {
          const box = host.getBoundingClientRect();
          tip.current.textContent = `${labelOf(s, id)}: click to ${find(s, id).status === 'down' ? 'repair' : 'knock out'}`;
          tip.current.style.transform = `translate(${hover.x - box.left + 14}px, ${hover.y - box.top + 18}px)`;
        }
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      watch.disconnect();
      city?.dispose();
    };
  }, []);

  useEffect(() => {
    if (result) card.current?.focus({preventScroll: false});
  }, [result]);

  const s = sim.current;
  const {now} = s;
  const told = news(s);
  const share = now.demand ? now.served / now.demand : 1;
  const start = (id: EventId) => {
    setResult(null);
    startEvent(s, id);
    redraw((n) => n + 1);
    if (matchMedia('(max-width: 860px)').matches) scrollTo({top: 0, behavior: 'smooth'});
  };
  const toggle = (g: Guard, on: boolean) => {
    setGuard(s, g, on);
    redraw((n) => n + 1);
  };
  const passed = result && result.share >= PASS;

  return (
    <main>
      <div className="stage" ref={stage}>
        <header>
          <h1>Cloud City</h1>
          <p>Each building is a cloud service. Knock one out, then keep the city alive.</p>
        </header>

        {(['A', 'B'] as Zone[]).map((z) => (
          <span key={z} ref={(el) => { zones.current[z] = el; }} className="zone" hidden={flat} data-dark={!s.power[z]}>Zone {z}{z === 'B' && !s.guards.zone && <small>not built</small>}{!s.power[z] && <small>no power</small>}</span>
        ))}
        {!flat && LABELS.map((id) => {
          const p = find(s, id);
          if (p.status === 'empty') return null;
          return (
            <button key={id} ref={(el) => { labels.current[id] = el; }} type="button" className="label" data-down={p.status === 'down'} onClick={() => hit(s, id)} aria-label={`${labelOf(s, id)}: ${p.status === 'down' ? 'repair' : 'knock out'}`}>
              {labelOf(s, id)}{p.status === 'down' ? ' is down' : ''}
            </button>
          );
        })}
        <div className="tip" ref={tip} hidden />
        {flat && <p className="flat">This device cannot draw the 3D city. The controls and numbers still work.</p>}

        <section className="stats" aria-label="The city right now">
          <p className="served" data-bad={share < PASS}><strong>{Math.floor(share * 100 + 1e-6)}%</strong> of visitors served</p>
          <dl>
            <div><dt>Asking</dt><dd>{Math.round(now.demand)} a second</dd></div>
            <div><dt>Average wait</dt><dd>{now.served ? `${Math.round(now.wait)} ms` : 'No answer'}</dd></div>
            <div><dt>Buildings running</dt><dd>{running(s)}</dd></div>
          </dl>
        </section>

        <p className="news" data-bad={told.bad} role="status">
          {told.text}
          {s.event && <span className="clock" aria-hidden="true"><i style={{transform: `scaleX(${1 - s.event.t / EVENT_SECONDS})`}} /></span>}
        </p>

        {result && (
          <div className="result" ref={card} tabIndex={-1} role="group" aria-label="Result" data-pass={passed}>
            <h2>{passed ? 'The city survived' : 'The city failed'}</h2>
            <p className="big">{Math.floor(result.share * 100)}%</p>
            <p>of visitors were served during the {events[result.id].name.toLowerCase()}. {passed ? '' : `You need ${PASS * 100}%. `}{result.text}</p>
            <div>
              {result.next && <button type="button" className="main" onClick={() => { toggle(result.next!, true); start(result.id); }}>Add {guards[result.next].name === 'CDN' ? 'a CDN' : guards[result.next].name === 'Auto scaling' ? 'auto scaling' : `a ${guards[result.next].name.toLowerCase()}`} and try again</button>}
              <button type="button" onClick={() => setResult(null)}>Close</button>
            </div>
          </div>
        )}
      </div>

      <section className="desk" aria-label="Controls">
        <div className="traffic">
          <h2><label htmlFor="traffic">Visitors</label></h2>
          <input id="traffic" type="range" min={0} max={1000} step={20} value={s.traffic} disabled={s.event?.id === 'sale'} aria-valuetext={`${s.traffic} requests a second`} onChange={(e) => { s.traffic = Number(e.target.value); redraw((n) => n + 1); }} />
          <p>{s.traffic} requests a second</p>
        </div>
        <div className="guards">
          <h2>Safeguards</h2>
          <div>
            {GUARDS.map((g) => (
              <button key={g} type="button" role="switch" aria-checked={s.guards[g]} onClick={() => toggle(g, !s.guards[g])}>
                <span className="knob" aria-hidden="true" />
                <span><b>{guards[g].name}</b><small>{guards[g].does}</small></span>
              </button>
            ))}
          </div>
        </div>
        <div className="events">
          <h2>Disasters</h2>
          <div>
            {EVENTS.map((id) => (
              <button key={id} type="button" disabled={!!s.event} aria-pressed={s.event?.id === id} onClick={() => start(id)}>
                {events[id].name}
                {best[id] !== undefined && <small>{best[id]! >= PASS ? 'Survived' : 'Best'} {Math.floor(best[id]! * 100)}%</small>}
              </button>
            ))}
          </div>
        </div>
      </section>
      <footer>
        <p>A teaching model: real behaviour, simplified numbers.</p>
        <p>Built by Rohit Patil</p>
      </footer>
    </main>
  );
}
