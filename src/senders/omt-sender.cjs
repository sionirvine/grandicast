"use strict";

const omt = require("../omt-binding.cjs");

/** Open Media Transport output through libomt. Same interface as NdiSender. */
class OmtSender {
  static get available() {
    return omt.available;
  }

  /**
   * @param {string} name     source name (receivers see "HOST (name)")
   * @param {string} quality  default | low | medium | high
   */
  static async create(name, quality) {
    return new OmtSender(omt.createSender(name, quality));
  }

  constructor(sender) {
    this._sender = sender;
    this.label = "OMT";
  }

  async video(bitmap, width, height, fps, ts100ns) {
    await this._sender.sendFrame({
      Type: omt.FrameType.Video,
      Timestamp: ts100ns,
      Codec: omt.Codec.BGRA, // no Alpha flag: sent as BGRX
      Width: width,
      Height: height,
      Stride: width * 4,
      Flags: 0,
      FrameRateN: fps,
      FrameRateD: 1,
      AspectRatio: width / height,
      ColorSpace: omt.ColorSpace.BT709,
      Data: bitmap,
    });
  }

  async audio(planarBuf, noSamples, sampleRate, channels, ts100ns) {
    await this._sender.sendFrame({
      Type: omt.FrameType.Audio,
      Timestamp: ts100ns,
      Codec: omt.Codec.FPA1, // float planar, one plane per channel
      SampleRate: sampleRate,
      Channels: channels,
      SamplesPerChannel: noSamples,
      Data: planarBuf,
    });
  }

  /** Full source name as receivers list it */
  address() {
    return this._sender.address();
  }

  destroy() {
    this._sender.destroy();
  }
}

module.exports = OmtSender;
