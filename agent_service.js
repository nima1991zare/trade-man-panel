/**
 * Trade Man service — talks to the Python trade man (trademan/cli.py).
 * Strategy analysis + ML train/predict run in Python.
 * If Python is missing/slow, the built-in JS engine takes over (same math).
 */
const { spawn } = require('child_process');
const path = require('path');
const agent = require('./agent');

const PY = process.env.TRADEMAN_PY || 'python';
const CLI = path.join(__dirname, 'trademan', 'cli.py');

function pyCall(cmd, payload, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(PY, [CLI, cmd], { cwd: path.join(__dirname, 'trademan') });
    } catch (e) { return reject(e); }
    let out = '', err = '', done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; try { child.kill(); } catch {} reject(new Error('trade man slow')); }
    }, timeoutMs);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => { if (!done) { done = true; clearTimeout(timer); reject(e); } });
    // Python closed its input early (crash / timeout kill) -> "write EOF/EPIPE" arrives as an
    // event later; without this handler Node treats it as fatal and the whole panel goes down.
    child.stdin.on('error', e => { if (!done) { done = true; clearTimeout(timer); try { child.kill(); } catch {} reject(new Error('trade man pipe closed: ' + (e.code || e.message))); } });
    child.on('close', code => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (code !== 0) return reject(new Error('trade man said no: ' + err.slice(0, 150)));
      try { resolve(JSON.parse(out)); }
      catch (e) { reject(new Error('trade man bad answer')); }
    });
    try { child.stdin.write(JSON.stringify(payload)); child.stdin.end(); }
    catch (e) { if (!done) { done = true; clearTimeout(timer); reject(e); } }
  });
}

async function analyze(market, c1h, c1hBtc, strategy = 'dip') {
  const key = agent.isDip(strategy) ? strategy : 'dip';
  try {
    const r = await pyCall('analyze', { market, c1h, strategy: key, rsiMax: agent.DIP.rsiMax, rsiPanic: agent.DIP.rsiPanic });
    if (r.analysis) return { analysis: r.analysis, via: 'trade-man' };
    throw new Error('empty');
  } catch (e) {
    return { analysis: agent.analyzeDip(c1h, null, market.replace('USDT', ''), key), via: 'js-fallback' };
  }
}

async function trainEval(rows, initW, initScaler) {
  try {
    const r = await pyCall('train', { rows, initW: initW || null, initScaler: initScaler || null }, 60000);
    return { ...r, via: 'trade-man' };
  } catch (e) {
    try {
      const model = agent.trainLogReg(rows, 150, 0.1, 0.002, initW || null, initScaler || null);
      return { ok: true, model, via: 'js-fallback' };
    } catch (e2) { return { ok: false, error: 'Learning failed.', via: 'js-fallback' }; }
  }
}

// backwards-compatible alias
async function refine(rows, initW, initScaler) { return trainEval(rows, initW, initScaler); }

async function predict(x, model) {
  try {
    const r = await pyCall('predict', { x, model }, 10000);
    if (typeof r.p === 'number') return { p: r.p, via: 'trade-man' };
    throw new Error('empty');
  } catch (e) {
    return { p: agent.predictProba(x, model), via: 'js-fallback' };
  }
}

module.exports = { analyze, trainEval, refine, predict };
