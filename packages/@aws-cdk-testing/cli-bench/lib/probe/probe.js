// Preload (NODE_OPTIONS=--require=<this file>) that writes $PROBE_DIR/probe-<pid>.json at exit
// for every node process: start and bootstrap time, child_process.spawn calls, outer require()
// intervals, aws-cdk-lib Stage.synth intervals, peak RSS and peak V8 heap.
// Plain JS with no dependencies: it is loaded into any CLI release and into the CDK app.
// All timestamps are monotonic ms (process.hrtime), comparable across processes.
'use strict';
const outDir = process.env.PROBE_DIR;
if (outDir) {
  const fs = require('fs');
  const path = require('path');
  const cp = require('child_process');
  const v8 = require('v8');
  const Module = require('module');
  const { performance } = require('perf_hooks');

  const now = () => Number(process.hrtime.bigint()) / 1e6;
  const preloadMs = now();
  const rec = {
    pid: process.pid,
    ppid: process.ppid,
    argv: process.argv,
    startMs: preloadMs - performance.now(),
    spawns: [],
    requires: [],
    synth: [],
  };

  // --trace-gc would print into the app's stdout (which the CLI inherits), GCProfiler does not
  const gcProfiler = v8.GCProfiler ? new v8.GCProfiler() : undefined;
  if (gcProfiler) gcProfiler.start();

  const origSpawn = cp.spawn;
  cp.spawn = function patchedSpawn(...args) {
    const e = { t: now(), cmd: String(args[0]).slice(0, 300) };
    const child = origSpawn.apply(this, args);
    e.pid = child.pid;
    rec.spawns.push(e);
    child.once('exit', () => { e.exitT = now(); });
    child.once('close', () => { e.closeT = now(); });
    return child;
  };

  let stageHooked = false;
  // Checked after every load, not only outer ones, so a synth inside a required file is still seen.
  // Only a data property counts: re-exports are getters, and calling them could trigger lazy loads.
  function maybeHookStage(exports) {
    const desc = exports && Object.getOwnPropertyDescriptor(exports, 'Stage');
    const Stage = desc && desc.value;
    if (typeof Stage !== 'function' || !Stage.prototype || typeof Stage.prototype.synth !== 'function') return;
    stageHooked = true;
    const origSynth = Stage.prototype.synth;
    Stage.prototype.synth = function patchedSynth(...a) {
      // A require that contains the synth would report construction and synthesis as module load
      if (depth > 0) tainted = true;
      const e = { start: now(), ctor: this.constructor && this.constructor.name };
      try {
        return origSynth.apply(this, a);
      } finally {
        e.end = now();
        rec.synth.push(e);
      }
    };
  }

  let depth = 0;
  let tainted = false;
  let mainSeen = false;
  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    // The entry point (and anything loaded before it) is not module load
    if (isMain || !mainSeen) {
      if (isMain) mainSeen = true;
      return origLoad.apply(this, arguments);
    }
    const outer = depth === 0;
    const t = outer ? now() : 0;
    depth++;
    try {
      const exports = origLoad.apply(this, arguments);
      if (!stageHooked) maybeHookStage(exports);
      return exports;
    } finally {
      depth--;
      if (outer) {
        if (!tainted) rec.requires.push([t, now()]);
        tainted = false;
      }
    }
  };

  process.on('exit', (code) => {
    rec.exitMs = now();
    rec.exitCode = code;
    rec.bootstrapCompleteMs = performance.nodeTiming.bootstrapComplete;
    // On Linux ru_maxrss (resourceUsage) carries the parent's RSS through fork and exec; VmHWM is this process's own peak
    rec.maxRssKb = process.resourceUsage().maxRSS;
    try {
      const hwm = /VmHWM:\s+(\d+) kB/.exec(fs.readFileSync('/proc/self/status', 'utf-8'));
      if (hwm) rec.maxRssKb = Number(hwm[1]);
    } catch {
      // not Linux
    }
    let peakHeapBytes = process.memoryUsage().heapUsed;
    if (gcProfiler) {
      for (const s of gcProfiler.stop().statistics) {
        peakHeapBytes = Math.max(peakHeapBytes, s.beforeGC.heapStatistics.usedHeapSize);
      }
    }
    rec.peakHeapBytes = peakHeapBytes;
    try {
      fs.writeFileSync(path.join(outDir, `probe-${process.pid}.json`), JSON.stringify(rec));
    } catch {
      // never fail the measured process
    }
  });
}
