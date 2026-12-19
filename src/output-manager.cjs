"use strict";

const NdiSender = require("./senders/ndi-sender.cjs");
const OmtSender = require("./senders/omt-sender.cjs");

/** protocol → sender class (both take raw BGRA video and float planar audio) */
const SENDERS = { ndi: NdiSender, omt: OmtSender };

/** Current time as a 100 ns timecode, the unit both NDI and OMT use */
function now100ns() {
  return process.hrtime.bigint() / 100n;
}

/**
 * Manages the network output (NDI or OMT) for a single Electron BrowserWindow.
 *
 * Receives the frames the window paints (webContents.beginFrameSubscription),
 * converts the latest one to a raw BGRA bitmap and pushes it through the
 * protocol's sender at the configured FPS. Polling capturePage() every frame instead
 * made hover effects flicker in the on-screen window, so capturePage() is only
 * a fallback for windows that aren't painting (e.g. hidden ones).
 */

// Fall back to capturePage() when no painted frame has arrived for this long
const FRAME_STALE_MS = 1000;
class OutputManager {
  /**
   * @param {number} windowId
   * @param {import('electron').BrowserWindow} browserWindow
   */
  constructor(windowId, browserWindow) {
    this.windowId = windowId;
    this.browserWindow = browserWindow;
    this.sender = null;
    this.protocol = "ndi";
    this.running = false;
    this._timeout = null;
    this.fps = 30;
    this.width = 1280;
    this.height = 720;
    this.audioEnabled = false;
    this._audioSampleRate = 48000;
    this._audioChannels = 2;
    this._audioLogDone = false;
    this._audioDraining = false;

    /** Sends still running on a native worker thread */
    this._inflight = new Set();
    this._generation = 0;

    /** @type {Array<{data: Buffer, noSamples: number}>} */
    this._audioQueue = [];

    /** @type {import('electron').NativeImage | null} latest painted frame */
    this._latestFrame = null;
    this._frameAt = 0;
    this._subscribed = false;
    /** Bitmap of _latestFrame at the output size, reused until either changes */
    this._bitmapCache = null;
  }

  /** @private */
  _subscribeFrames() {
    const wc = this.browserWindow.webContents;
    try {
      wc.beginFrameSubscription(false, (image) => {
        this._latestFrame = image;
        this._frameAt = performance.now();
      });
      this._subscribed = true;
    } catch (err) {
      // Every frame then comes from the capturePage() fallback
      console.warn("[Output] Frame subscription unavailable:", err.message);
    }
  }

  /** @private */
  _unsubscribeFrames() {
    if (this._subscribed && !this.browserWindow.isDestroyed()) {
      try {
        this.browserWindow.webContents.endFrameSubscription();
      } catch {
        // window is going away
      }
    }
    this._subscribed = false;
    this._latestFrame = null;
    this._bitmapCache = null;
  }

  /**
   * The current frame as a BGRA bitmap at the output size.
   * @private
   */
  async _currentBitmap() {
    const fresh =
      this._latestFrame && performance.now() - this._frameAt < FRAME_STALE_MS;
    if (!fresh !== !!this._usingFallback) {
      this._usingFallback = !fresh;
      console.log(
        `[Output] Window ${this.windowId}: ` +
          (fresh
            ? "using painted frames"
            : "no painted frames, capturing the page directly"),
      );
    }
    const image = fresh
      ? this._latestFrame
      : await this.browserWindow.webContents.capturePage();

    const cache = this._bitmapCache;
    if (
      cache &&
      cache.image === image &&
      cache.width === this.width &&
      cache.height === this.height
    ) {
      return cache.bitmap;
    }

    const size = image.getSize();
    const bitmap =
      size.width !== this.width || size.height !== this.height
        ? image.resize({ width: this.width, height: this.height }).toBitmap()
        : image.toBitmap();
    this._bitmapCache = {
      image,
      width: this.width,
      height: this.height,
      bitmap,
    };
    return bitmap;
  }

  /**
   * Start capturing and sending frames.
   * @param {object} options
   * @param {"ndi"|"omt"} [options.protocol]
   * @param {string} options.name      source name visible on the network
   * @param {number} options.fps       target frames per second
   * @param {number} options.width     output width in pixels
   * @param {number} options.height    output height in pixels
   * @param {boolean} options.audio    whether to send audio frames
   * @param {string} [options.quality] OMT encoding quality
   */
  async start({ protocol = "ndi", name, fps, width, height, audio, quality }) {
    const Sender = SENDERS[protocol];
    if (!Sender) throw new Error(`Unknown output protocol "${protocol}"`);
    if (this.running) await this.stop();

    this.protocol = protocol;
    this.fps = fps || 30;
    this.width = width || 1280;
    this.height = height || 720;
    this.audioEnabled = !!audio;

    this.sender = await Sender.create(name, quality);
    // A loop from an earlier start() still awaiting a frame must not resume
    const generation = ++this._generation;

    this._audioQueue = [];
    this._audioLogDone = false;
    this._subscribeFrames();

    this.running = true;
    console.log(
      `[Output] Started ${this.sender.label} sender "${name}" – ${this.width}×${this.height} @ ${this.fps} fps (audio: ${this.audioEnabled})`,
    );
    this._loop(generation);
  }

  /** The name receivers list the source under (OMT: "HOST (name)"), or "" */
  get address() {
    if (!this.sender || typeof this.sender.address !== "function") return "";
    try {
      return this.sender.address();
    } catch {
      return "";
    }
  }

  /**
   * Run a send and remember it until it settles, so stop() can wait for it:
   * libomt must not destroy a sender while a worker thread is still in it.
   * @private
   */
  async _track(promise) {
    this._inflight.add(promise);
    try {
      return await promise;
    } finally {
      this._inflight.delete(promise);
    }
  }

  /** @private */
  async _loop(generation) {
    const current = () => this.running && generation === this._generation;
    if (!current() || !this.sender) return;
    if (this.browserWindow.isDestroyed()) {
      await this.stop();
      return;
    }

    const t0 = performance.now();

    const ts = now100ns();

    // ── Video frame ──────────────────────────────────────────────────────
    try {
      const bitmap = await this._currentBitmap();

      if (!current()) return;
      await this._track(
        this.sender.video(bitmap, this.width, this.height, this.fps, ts),
      );
    } catch (err) {
      if (this.running) {
        console.error(
          `[Output] Video capture error (window ${this.windowId}):`,
          err.message,
        );
      }
    }

    // Audio is sent immediately via pushAudio() – no batching here.

    if (!current()) return;

    const elapsed = performance.now() - t0;
    const interval = 1000 / this.fps;
    const delay = Math.max(1, interval - elapsed);
    this._timeout = setTimeout(() => this._loop(generation), delay);
  }

  /**
   * Queue a real audio buffer captured from the renderer for sending.
   * Sends are serialised so they never overlap on the native sender.
   * @param {Buffer} planarBuf  Float32 planar PCM (ch0 then ch1)
   * @param {number} noSamples  Number of samples per channel
   */
  pushAudio(planarBuf, noSamples) {
    if (!this.running || !this.audioEnabled || !this.sender) return;

    // Back-pressure: if the sender can't keep up, drop the oldest chunk
    // to prevent unbounded memory growth and accumulating latency.
    if (this._audioQueue.length >= 8) {
      this._audioQueue.shift();
    }

    this._audioQueue.push({ data: planarBuf, noSamples });
    if (!this._audioDraining) this._drainAudioQueue();
  }

  /** @private Serialise audio sends so they never overlap. */
  async _drainAudioQueue() {
    this._audioDraining = true;
    while (this._audioQueue.length > 0 && this.running && this.sender) {
      const { data, noSamples } = this._audioQueue.shift();

      try {
        await this._track(
          this.sender.audio(
            data,
            noSamples,
            this._audioSampleRate,
            this._audioChannels,
            now100ns(),
          ),
        );
        if (!this._audioLogDone) {
          console.log(
            `[Output] First real audio frame – ${this._audioSampleRate}Hz, ` +
              `${this._audioChannels}ch, ${noSamples} samples`,
          );
          this._audioLogDone = true;
        }
      } catch (err) {
        if (this.running) {
          console.error(
            `[Output] Audio send error (window ${this.windowId}):`,
            err.message,
          );
        }
      }
    }
    this._audioDraining = false;
  }

  /** Stop capturing and destroy the sender. */
  async stop() {
    this.running = false;
    if (this._timeout) {
      clearTimeout(this._timeout);
      this._timeout = null;
    }
    this._audioQueue = [];
    this._unsubscribeFrames();
    const sender = this.sender;
    this.sender = null;
    if (!sender) return;
    await Promise.allSettled([...this._inflight]);
    try {
      sender.destroy();
    } catch (e) {
      console.error("[Output] Error destroying sender:", e.message);
    }
  }
}

module.exports = OutputManager;
module.exports.SENDERS = SENDERS;
