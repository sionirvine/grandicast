"use strict";

let grandi;
try {
  grandi = require("grandi");
} catch (e) {
  console.warn("[NdiSender] grandi not available:", e.message);
  grandi = null;
}

/** 100 ns timecode → grandi's [seconds, nanoseconds] timestamp */
function toTimestamp(ts100ns) {
  const ns = ts100ns * 100n;
  return [Number(ns / 1_000_000_000n), Number(ns % 1_000_000_000n)];
}

/** NDI output through grandi. Same interface as OmtSender. */
class NdiSender {
  static get available() {
    return !!grandi;
  }

  static async create(name) {
    if (!grandi) throw new Error("grandi native module is not available");
    const sender = await grandi.send({
      name,
      clockVideo: true,
      clockAudio: false,
    });
    return new NdiSender(sender);
  }

  constructor(sender) {
    this._sender = sender;
    this.label = "NDI";
  }

  async video(bitmap, width, height, fps, ts100ns) {
    await this._sender.video({
      xres: width,
      yres: height,
      frameRateN: fps,
      frameRateD: 1,
      pictureAspectRatio: width / height,
      frameFormatType: grandi.FrameType.Progressive,
      lineStrideBytes: width * 4,
      fourCC: grandi.FourCC.BGRA,
      data: bitmap,
      timecode: ts100ns,
      timestamp: toTimestamp(ts100ns),
    });
  }

  async audio(planarBuf, noSamples, sampleRate, channels, ts100ns) {
    await this._sender.audio({
      sampleRate,
      noChannels: channels,
      noSamples,
      channelStrideBytes: noSamples * 4,
      data: planarBuf,
      fourCC: grandi.FourCC.FLTp,
      timecode: ts100ns,
      timestamp: toTimestamp(ts100ns),
    });
  }

  destroy() {
    this._sender.destroy();
  }
}

module.exports = NdiSender;
