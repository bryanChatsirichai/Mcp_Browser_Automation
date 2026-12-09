import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { PROBE } from "../extension/dist/tools/page/injected/probe.js";
import type { ProbeResult } from "../extension/dist/tools/page/injected/probe.js";

type Probe = (
  needle?: string,
  lastCount?: number,
  forceRead?: boolean,
) => ProbeResult;

/**
 * PROBE's source run in a bare VM context with a small fake page, as the extension sends only the
 * source: a probe that used anything from outside itself would fail here. `change` plays a DOM
 * change to every observer, and `runTimers` runs the idle timer.
 */
function fakePage(bodyText: string) {
  const observers: Array<() => void> = [];
  const timers: Array<() => void> = [];
  const page: Record<string, unknown> = {
    document: { body: { innerText: bodyText }, querySelectorAll: () => [] },
    MutationObserver: class {
      constructor(callback: () => void) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
    },
    setTimeout: (run: () => void) => timers.push(run),
    clearTimeout: () => {},
  };
  vm.createContext(page);
  return {
    page,
    probe: vm.runInContext(`(${PROBE})`, page) as Probe,
    // A copy made here: objects from the VM have its own prototypes, which deepEqual rejects.
    plain: (result: ProbeResult) => ({ ...result }),
    change: () => observers.forEach((callback) => callback()),
    runTimers: () => timers.splice(0).forEach((run) => run()),
  };
}

test("probe: matches ignoring case and runs of spaces, part of a longer text", () => {
  const { probe } = fakePage("Upload   COMPLETED!\nNext step");
  assert.equal(probe("upload completed", -1, false).found, true);
  assert.equal(probe("completed! next", -1, true).found, true);
  assert.equal(probe("not there", -1, true).found, false);
});

test("probe: special characters are plain text, not a pattern", () => {
  const { probe } = fakePage("Price: a+b (x)");
  assert.equal(probe("a+b (x)", -1, false).found, true);
  assert.equal(probe("a.b", -1, true).found, false);
});

test("probe: without a needle it only counts changes", () => {
  const { probe, plain, change } = fakePage("Text");
  assert.deepEqual(plain(probe()), { count: 0 });
  change();
  change();
  assert.deepEqual(plain(probe()), { count: 2 });
});

test("probe: reads the text only after a change, when forced, or on a new watch", () => {
  const { probe, change } = fakePage("Text");
  const first = probe("text", -1, false);
  assert.equal(first.found, true, "a new watch is always read");
  assert.equal(probe("text", first.count, false).found, undefined);
  assert.equal(probe("text", first.count, true).found, true);
  change();
  assert.equal(probe("text", first.count, false).found, true);
});

test("probe: the idle timer removes the watch, and the next call starts afresh", () => {
  const { page, probe, plain, change, runTimers } = fakePage("Text");
  change();
  probe("text", -1, false);
  runTimers();
  assert.equal(page.mcpWatch, undefined);
  // A new watch counts from 0, which here equals lastCount, and is still read.
  assert.deepEqual(plain(probe("text", 0, false)), { count: 0, found: true });
});
