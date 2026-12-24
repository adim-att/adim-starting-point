// Adim Starting Point: formula engine. Pure functions, no dependencies.
// All numbers come from a structure definition (definition.json), so the structure can change in an update.
import { M } from './msg.js';

const clamp = (n, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));

// effective(X) = (1 - d) * own(X) + d * min(own(X), effective(source))
function applyLink(own, d, sourceEff) {
  return (1 - d) * own + d * Math.min(own, sourceEff);
}

function order(def) {
  // topological order of columns by links
  const ids = def.columns.map((c) => c.id);
  const incoming = Object.fromEntries(ids.map((id) => [id, []]));
  for (const l of def.links) incoming[l.to].push(l);
  const done = new Set(), out = [];
  const visit = (id, stack = []) => {
    if (done.has(id)) return;
    if (stack.includes(id)) throw new Error('link cycle at ' + id);
    for (const l of incoming[id]) visit(l.from, [...stack, id]);
    done.add(id); out.push(id);
  };
  ids.forEach((id) => visit(id));
  return { out, incoming };
}

/**
 * ratings:  { [columnId]: { status, prospect } }   the user's own ratings, 0..100
 * settings: { careerShare?: number (0..100), dependencies?: { "from>to": 0..1 }, weights?: { [columnId]: n } }
 */
export function compute(def, ratings, settings = {}) {
  const careerShare = clamp(settings.careerShare ?? def.time.workingCareerShare);
  const { out, incoming } = order(def);
  const col = Object.fromEntries(def.columns.map((c) => [c.id, c]));
  const effective = {};
  for (const id of out) {
    const own = ratings[id] ?? { status: 0, prospect: 0 };
    let s = clamp(own.status), p = clamp(own.prospect);
    for (const l of incoming[id]) {
      const d = clamp(settings.dependencies?.[l.from + '>' + l.to] ?? l.dependency, 0, 1);
      s = applyLink(s, d, effective[l.from].status);
      p = applyLink(p, d, effective[l.from].prospect);
    }
    if (id === def.time.timeColumn) {
      const over = Math.max(0, careerShare - def.time.workingCareerShare);
      s = Math.max(0, s - def.time.timePenaltyPerPoint * over);
      p = Math.max(0, p - def.time.timePenaltyPerPoint * over);
    }
    effective[id] = { status: s, prospect: p };
  }

  const weights = Object.fromEntries(def.columns.map((c) => [c.id, settings.weights?.[c.id] ?? c.weight]));
  const wsum = Object.values(weights).reduce((a, b) => a + b, 0) || 1;
  const overall = { status: 0, prospect: 0 };
  for (const id of out) {
    overall.status += (weights[id] * effective[id].status) / wsum;
    overall.prospect += (weights[id] * effective[id].prospect) / wsum;
  }

  const w = def.warning, mine = effective[w.column];
  const warning = {
    active: mine.status < w.below || mine.prospect < w.below,
    column: w.column,
    message: M('Myself needs attention first. Whatever else is short, address and solve this before anything else.'),
  };

  const Q = warning.active ? 0 : Math.min(overall.status, overall.prospect);
  const t = def.time;
  const free = 100 - careerShare;
  const abilitiesOfFree = t.abilitiesBase + t.abilitiesSpan * (1 - Q / 100);
  const timeGuide = {
    Q, careerShare,
    abilitiesOfFree, goalsOfFree: 100 - abilitiesOfFree,
    career: careerShare,
    abilities: (free * abilitiesOfFree) / 100,
    goals: (free * (100 - abilitiesOfFree)) / 100,
  };

  const m = def.markers, markers = {};
  for (const c of def.columns) {
    const s = effective[c.id].status;
    let mk = null;
    if (c.primary) mk = s < m.myselfVeryHighBelow ? 'veryHigh' : null;
    else if (c.critical) mk = s < m.criticalVeryHighBelow ? 'veryHigh' : s < m.criticalHighBelow ? 'high' : null;
    else mk = s < m.nonCriticalHighBelow ? 'high' : null;
    markers[c.id] = mk;
  }
  return { effective, overall, warning, timeGuide, markers };
}

export const round1 = (n) => Math.round(n * 10) / 10;
