"use strict";

/**
 * Open Media Transport (https://www.openmediatransport.org) through koffi FFI.
 *
 * Loads libomt + libvmx from vendor/omt/<platform>-<arch>/ (fetched by
 * scripts/fetch-omt.cjs, or built by scripts/build-omt-linux.sh). Like the
 * grandi import, a missing library only makes OMT unavailable; it never stops
 * the app from starting.
 */

const fs = require("node:fs");
const path = require("node:path");

const LIB_NAMES = {
  win32: ["libvmx.dll", "libomt.dll"],
  darwin: ["libvmx.dylib", "libomt.dylib"],
  linux: ["libvmx.so", "libomt.so"],
};

const FrameType = { None: 0, Metadata: 1, Video: 2, Audio: 4 };
const Codec = {
  VMX1: 0x31584d56,
  FPA1: 0x31415046,
  UYVY: 0x59565955,
  BGRA: 0x41524742,
};
const Quality = { default: 0, low: 1, medium: 50, high: 100 };
const ColorSpace = { BT709: 709 };
const PreferredVideoFormat = { BGRA: 2 };
const ReceiveFlags = { None: 0 };

/** Directories searched for the libraries, first match wins. */
function libraryDirs() {
  const target = `${process.platform}-${process.arch}`;
  const dirs = [];
  if (process.env.GRANDICAST_OMT_DIR) dirs.push(process.env.GRANDICAST_OMT_DIR);
  dirs.push(path.join(__dirname, "..", "vendor", "omt", target));
  // Packaged apps: electron-forge's extraResource puts it next to app/
  if (process.resourcesPath) {
    dirs.push(path.join(process.resourcesPath, "omt", target));
  }
  return dirs;
}

function load() {
  const names = LIB_NAMES[process.platform];
  if (!names) throw new Error(`OMT is not supported on ${process.platform}`);

  const dir = libraryDirs().find((d) =>
    names.every((n) => fs.existsSync(path.join(d, n))),
  );
  if (!dir) {
    throw new Error(
      `OMT libraries not found (looked in ${libraryDirs().join(", ")}). ` +
        "Run `node scripts/fetch-omt.cjs`" +
        (process.platform === "linux" ? " or scripts/build-omt-linux.sh" : "") +
        ".",
    );
  }

  const koffi = require("koffi");
  // libomt resolves libvmx by name when it encodes the first frame; loading it
  // by full path first makes the loader reuse it instead of searching PATH.
  koffi.load(path.join(dir, names[0]));
  const lib = koffi.load(path.join(dir, names[1]));

  const OMTMediaFrame = koffi.struct("OMTMediaFrame", {
    Type: "int",
    Timestamp: "int64_t",
    Codec: "int",
    Width: "int",
    Height: "int",
    Stride: "int",
    Flags: "int",
    FrameRateN: "int",
    FrameRateD: "int",
    AspectRatio: "float",
    ColorSpace: "int",
    SampleRate: "int",
    Channels: "int",
    SamplesPerChannel: "int",
    Data: "void *",
    DataLength: "int",
    CompressedData: "void *",
    CompressedLength: "int",
    FrameMetadata: "void *",
    FrameMetadataLength: "int",
  });

  // omt_send_t / omt_receive_t are opaque handles
  const Handle = koffi.pointer("omt_handle", koffi.opaque());

  return {
    dir,
    koffi,
    OMTMediaFrame,
    send_create: lib.func("omt_send_create", Handle, ["str", "int"]),
    send_destroy: lib.func("omt_send_destroy", "void", [Handle]),
    send: lib.func("omt_send", "int", [Handle, koffi.pointer(OMTMediaFrame)]),
    send_getaddress: lib.func("omt_send_getaddress", "int", [
      Handle,
      koffi.out(koffi.pointer("char")),
      "int",
    ]),
    send_connections: lib.func("omt_send_connections", "int", [Handle]),
    receive_create: lib.func("omt_receive_create", Handle, [
      "str",
      "int",
      "int",
      "int",
    ]),
    receive_destroy: lib.func("omt_receive_destroy", "void", [Handle]),
    receive: lib.func("omt_receive", koffi.pointer(OMTMediaFrame), [
      Handle,
      "int",
      "int",
    ]),
    shutdown: lib.func("omt_shutdown", "void", []),
  };
}

let native = null;
let loadError = null;
try {
  native = load();
} catch (err) {
  loadError = err.message;
}

/** Promise wrapper around a koffi async call (runs on a worker thread). */
function callAsync(fn, ...args) {
  return new Promise((resolve, reject) => {
    fn.async(...args, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

/**
 * An OMT sender. omt_send copies and VMX-encodes the frame, so it runs on a
 * koffi worker thread; the caller must not overlap calls on one sender
 * (OutputManager serialises video and audio separately, and libomt accepts
 * one thread per frame type).
 */
class OmtSender {
  constructor(name, quality) {
    this._handle = native.send_create(name, Quality[quality] ?? Quality.default);
    if (!this._handle) throw new Error(`omt_send_create failed for "${name}"`);
  }

  /** The full source name receivers see, e.g. "HOST (Name)". */
  address() {
    if (!this._handle) return "";
    const buf = Buffer.alloc(1024);
    const len = native.send_getaddress(this._handle, buf, buf.length);
    return buf.toString("utf8", 0, Math.max(0, len)).replace(/\0.*$/s, "");
  }

  connections() {
    return this._handle ? native.send_connections(this._handle) : 0;
  }

  /**
   * @param {object} frame OMTMediaFrame fields; Data must be a Buffer
   */
  async sendFrame(frame) {
    if (!this._handle) return 0;
    return callAsync(native.send, this._handle, {
      ...frame,
      DataLength: frame.Data.length,
    });
  }

  destroy() {
    if (!this._handle) return;
    const handle = this._handle;
    this._handle = null;
    native.send_destroy(handle);
  }
}

/** Minimal receiver, used by the end-to-end test to check what is sent. */
class OmtReceiver {
  constructor(address, frameTypes = FrameType.Video | FrameType.Audio) {
    this._handle = native.receive_create(
      address,
      frameTypes,
      PreferredVideoFormat.BGRA,
      ReceiveFlags.None,
    );
    if (!this._handle) throw new Error(`omt_receive_create failed for "${address}"`);
  }

  /** The next frame's header fields (without its data), or null on timeout. */
  async receive(frameTypes, timeoutMs) {
    const ptr = await callAsync(native.receive, this._handle, frameTypes, timeoutMs);
    if (!ptr) return null;
    const frame = native.koffi.decode(ptr, native.OMTMediaFrame);
    const { Data, CompressedData, FrameMetadata, ...header } = frame;
    return header;
  }

  destroy() {
    if (!this._handle) return;
    native.receive_destroy(this._handle);
    this._handle = null;
  }
}

let shutDown = false;
let used = false;

module.exports = {
  available: !!native,
  error: loadError,
  libraryDir: native ? native.dir : null,
  /** Whether a sender or receiver was ever created (shutdown is then due) */
  get used() {
    return used;
  },
  FrameType,
  Codec,
  Quality,
  ColorSpace,
  /** @returns {OmtSender} */
  createSender(name, quality = "default") {
    if (!native) throw new Error(loadError || "OMT is not available");
    used = true;
    return new OmtSender(name, quality);
  },
  /** @returns {OmtReceiver} */
  createReceiver(address, frameTypes) {
    if (!native) throw new Error(loadError || "OMT is not available");
    used = true;
    return new OmtReceiver(address, frameTypes);
  },
  /** Stops libomt's discovery and logging threads; call once at exit. */
  shutdown() {
    if (!native || !used || shutDown) return;
    shutDown = true;
    native.shutdown();
  },
};
