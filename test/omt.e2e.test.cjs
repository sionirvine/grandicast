"use strict";

// Runs the real app with an OMT output and checks the stream with a real OMT
// receiver. Skips when the OMT libraries are not installed (see
// scripts/fetch-omt.cjs and scripts/build-omt-linux.sh).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { Writable } = require("node:stream");

const root = path.resolve(__dirname, "..");
const cli = require(path.join(root, "src/cli.cjs"));
const omt = require(path.join(root, "src/omt-binding.cjs"));
const electronPath = require("electron");

function capture() {
  let text = "";
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => text };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runCli(userData, args) {
  const parsed = cli.parseCli(args);
  const stdout = capture();
  const stderr = capture();
  const code = await cli.runClient(parsed, userData, {
    cwd: process.cwd(),
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

async function listWindows(userData) {
  const result = await runCli(userData, ["list", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout).windows;
}

async function waitForSocket(userData, appChild) {
  const socketPath = cli.getSocketPath(userData);
  for (let i = 0; i < 150; i += 1) {
    if (appChild.exitCode !== null) {
      throw new Error(`Grandicast exited early with code ${appChild.exitCode}`);
    }
    if (fs.existsSync(socketPath)) return;
    await sleep(100);
  }
  throw new Error("Timed out waiting for the Grandicast control socket");
}

async function waitForFrame(receiver, predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const frame = await receiver.receive(omt.FrameType.Video, 500);
    if (frame) last = frame;
    if (frame && predicate(frame)) return frame;
  }
  throw new Error(
    `Timed out waiting for a matching OMT video frame (last: ${JSON.stringify(last)})`,
  );
}

async function waitForNoFrames(receiver, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await receiver.receive(omt.FrameType.Video, 1500))) return true;
  }
  return false;
}

test(
  "real OMT stream reflects live CLI parameter changes",
  { timeout: 90000, skip: omt.available ? false : omt.error },
  async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "grandicast-omt-e2e-"));
    const userData = path.join(tempDir, "profile");
    const pagePath = path.join(tempDir, "page.html");
    const configPath = path.join(tempDir, "config.json");

    fs.writeFileSync(
      pagePath,
      "<!doctype html><html><body style=\"background:#0b1020;color:#4ecca3;font:700 40px sans-serif;display:grid;place-items:center;height:100vh;margin:0\">GRANDICAST OMT E2E</body></html>",
    );
    fs.writeFileSync(
      configPath,
      JSON.stringify([
        {
          url: pathToFileURL(pagePath).href,
          width: 640,
          height: 360,
          omt: { name: "Grandicast-OMT-E2E", fps: 30, audio: "off" },
        },
      ]),
    );

    let appChild = null;
    let receiver = null;
    const appOutput = [];

    try {
      appChild = spawn(
        electronPath,
        [root, "--user-data-dir", userData, "--config", configPath],
        { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
      );
      appChild.stdout.on("data", (chunk) => appOutput.push(chunk.toString()));
      appChild.stderr.on("data", (chunk) => appOutput.push(chunk.toString()));

      await waitForSocket(userData, appChild);
      await sleep(1200);

      const [initial] = await listWindows(userData);
      assert.equal(initial.ndiActive, true);
      assert.equal(initial.state, "omt");
      assert.equal(initial.protocol, "omt");
      assert.match(initial.outputAddress, /\(Grandicast-OMT-E2E\)$/);

      receiver = omt.createReceiver(initial.outputAddress, omt.FrameType.Video);
      const first = await waitForFrame(
        receiver,
        (f) => f.Width === 640 && f.Height === 360 && f.FrameRateN === 30,
      );
      assert.equal(first.Codec, omt.Codec.BGRA);
      assert.ok(first.DataLength >= 640 * 360 * 4);

      const update = await runCli(userData, [
        "update",
        "1",
        "--width",
        "960",
        "--height",
        "540",
        "--fps",
        "60",
      ]);
      assert.equal(update.code, 0, update.stderr);
      await waitForFrame(
        receiver,
        (f) => f.Width === 960 && f.Height === 540 && f.FrameRateN === 60,
        12000,
      );

      const stop = await runCli(userData, ["stop", "1"]);
      assert.equal(stop.code, 0, stop.stderr);
      assert.match(stop.stdout, /OMT stopped for window 1/);
      assert.equal(await waitForNoFrames(receiver), true);

      const [afterStop] = await listWindows(userData);
      assert.equal(afterStop.ndiActive, false);
      assert.equal(afterStop.outputAddress, "");

      receiver.destroy();
      receiver = null;

      const quit = await runCli(userData, ["quit"]);
      assert.equal(quit.code, 0, quit.stderr);
      // Quitting waits for the sender and shuts libomt down; it must not hang
      await Promise.race([
        new Promise((resolve) => appChild.once("exit", resolve)),
        sleep(8000).then(() => {
          throw new Error("Grandicast did not exit after quit");
        }),
      ]);
    } catch (error) {
      error.message += `\n\nGrandicast output:\n${appOutput.join("")}`;
      throw error;
    } finally {
      if (receiver) receiver.destroy();
      omt.shutdown();
      if (appChild && appChild.exitCode === null) {
        appChild.kill("SIGTERM");
        await sleep(500);
        if (appChild.exitCode === null) appChild.kill("SIGKILL");
      }
    }
  },
);
