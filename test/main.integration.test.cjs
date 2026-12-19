"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

test("main process command dispatcher handles every CLI command", () => {
  const harness = path.join(__dirname, "fixtures/main-harness.cjs");
  const output = execFileSync(process.execPath, [harness], {
    encoding: "utf8",
    timeout: 20000,
  });

  const result = JSON.parse(output);
  const results = result.results;

  assert.equal(results.length, 13);

  assert.equal(results[0].code, 0);
  assert.equal(JSON.parse(results[0].stdout).windows.length, 1);
  assert.equal(
    JSON.parse(results[0].stdout).windows[0].url,
    "https://startup.test",
  );

  assert.equal(results[1].code, 0);
  assert.match(results[1].stdout, /Created window 2/);
  assert.match(results[1].stdout, /NDI started as "AddedCam"/);

  assert.equal(results[2].code, 0);
  assert.match(results[2].stdout, /Updated window 2/);

  assert.equal(results[3].code, 0);
  assert.match(results[3].stdout, /NDI stopped for window 2/);

  assert.equal(results[4].code, 0);
  assert.match(results[4].stdout, /Applied config: 1 window/);

  assert.equal(results[5].code, 0);
  const afterMerge = JSON.parse(results[5].stdout).windows;
  assert.equal(afterMerge.length, 3);
  assert.ok(afterMerge.some((w) => w.url === "https://merge.test"));
  assert.ok(afterMerge.some((w) => w.ndiName === "MergeCam"));

  assert.equal(results[6].code, 0);
  assert.match(results[6].stdout, /OMT started for window 2 as "RenamedCam"/);

  assert.equal(results[7].code, 0);
  const omtWindow = JSON.parse(results[7].stdout).windows.find((w) => w.id === 2);
  assert.equal(omtWindow.state, "omt");
  assert.equal(omtWindow.protocol, "omt");
  assert.equal(omtWindow.omtQuality, "high");

  // Switching protocol while live restarts the output as NDI
  assert.equal(results[8].code, 0);
  assert.equal(results[9].code, 0);
  assert.match(results[9].stdout, /NDI stopped for window 2/);

  assert.equal(results[10].code, 0);
  assert.match(results[10].stdout, /Closed 3 window/);

  assert.equal(results[11].code, 0);
  assert.equal(JSON.parse(results[11].stdout).windows.length, 0);

  assert.equal(results[12].code, 0);
  assert.match(results[12].stdout, /Grandicast quitting/);

  // update --click-through turns it on for window 1 only; the hotkey turns it
  // off everywhere, then on for every visible window
  const ct = result.clickThrough;
  assert.equal(ct.update.code, 0);
  assert.equal(ct.hotkeyRegistered, true);
  assert.deepEqual(ct.states, [
    [true, false, false],
    [false, false, false],
    [true, true, true],
  ]);

  assert.deepEqual(result.sentNdi, [
    "AddedCam",
    "RenamedCam",
    "MergeCam",
    "RenamedCam",
  ]);
  assert.deepEqual(result.sentOmt, [{ name: "RenamedCam", quality: "high" }]);
  assert.ok(result.omtFrames.video > 0, "OMT sender received video frames");
  assert.equal(result.omtFrames.destroyed, 1);
  assert.equal(result.appQuit, true);
  assert.equal(result.appExit, null);
});
