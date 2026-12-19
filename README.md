# Grandicast

![Grandicast Main Window](img/demo_ndi_vmix_obs.gif)

An Electron-based application that captures web content (any URL) and broadcasts it as NDI® or [Open Media Transport (OMT)](https://www.openmediatransport.org) video sources over your local network. Perfect for integrating web-based graphics, dashboards, visualizations, and interactive content into live video production workflows.

This app is heavily inspired by [Vingester](https://github.com/rse/vingester). it has basically the same features, but with updated libraries. from initial testing, it has a lower latency compared to Vingester, probably due to more updated libraries and updated Chromium backend.

This is a proof-of-concept, was made for personal project, that could bypass OBS and its CEF browser and send it through NDI. personally tested on Windows 11, and Debian 13.

## Features

- 🎥 **Web to NDI or OMT Streaming** - Convert any webpage into an NDI or Open Media Transport source, chosen per window
- 🎛️ **Control Panel** - Manage multiple browser windows from a single interface
- 🔊 **Audio Support** - Capture and stream tab audio along with video; mute a window locally or send its sound to a chosen output device
- 🖱️ **Window Menu** - Right-click any window to start/stop its output, switch protocol, reload, change its URL, resize it, pick its audio output, or stop it
- 🎨 **Transparent Windows** - Support for transparent/frameless windows for overlays
- 👻 **Click-through** - Make a window ignore the mouse, so hovering over it can't wake a player's controls (e.g. YouTube); `Ctrl+Shift+Alt+M` toggles it on all windows
- ⚙️ **Configurable Settings** - Customize resolution, FPS, and audio parameters per source
- 💾 **Settings Persistence** - Your window configurations are saved automatically
- 🔄 **Live Updates** - Modify URLs and settings without restarting streams
- 🌐 **Cross-Window Communication** - BroadcastChannel bridge for multi-window web apps

## What is NDI?

NDI® (Network Device Interface) is a standard for video production over IP networks. This application allows you to stream web content to professional video production software like:

- OBS Studio (via NDI plugin)
- vMix
- Wirecast
- TriCaster
- Any NDI-compatible receiver

## What is OMT?

[Open Media Transport](https://www.openmediatransport.org) is an open, MIT-licensed
alternative to NDI for video over IP. Each window picks one protocol: NDI or OMT.
Receivers include vMix and OBS (with the
[OMT plugin](https://github.com/openmediatransport/omtplugin)). Grandicast sends raw
BGRA frames and float planar audio, and libomt compresses video with its VMX
codec. The `quality` setting (`default`, `low`, `medium`, `high`) controls the
encoding; `default` lets receivers ask for the quality they need.

- **Discovery** uses DNS-SD (mDNS, UDP 5353). Senders listen on TCP ports
  6400–6600. Allow both through the firewall. On Linux, discovery needs Avahi.
- Where multicast is blocked, run the
  [OMT Discovery Server](https://github.com/openmediatransport/OMTDiscoveryServer)
  and set `DiscoveryServer` in `C:\ProgramData\OMT\settings.xml` (Windows).

## Prerequisites

- **Node.js** or **Bun** runtime
- **NDI SDK** installed on your system (required by the `grandi` native module)
- **OMT libraries** for OMT output (see [OMT libraries](#omt-libraries)). Without
  them, NDI keeps working and OMT shows as unavailable.
- Windows, macOS, or Linux

## Installation

Install dependencies:

```bash
bun install
```

Rebuild native modules for Electron:

```bash
bun run rebuild
```

### OMT libraries

OMT output loads `libomt` and `libvmx` from `vendor/omt/<platform>-<arch>/`
through [koffi](https://koffi.dev) (no native rebuild needed). They are not
checked in.

- **Windows (x64, arm64) and macOS (Apple Silicon):** download the pinned,
  checksum-verified release with `bun run fetch-omt`.
- **Linux:** OMT publishes no Linux binaries. Build them from pinned sources
  with `bash scripts/build-omt-linux.sh`. This needs clang, zlib1g-dev and the
  .NET 10 SDK.

CI does both, so release builds ship with OMT included.

## Usage

### Development Mode

Run the application in development mode:

```bash
bun run start
```

### Tests

```bash
# CLI, socket, and main-process tests
npm test

# Control panel UI tests in Chrome
npm run test:ui

# Real Electron + NDI and OMT sender/receiver end-to-end tests
npm run test:e2e
```

`test:e2e` requires the Electron binary and NDI runtime installed. It starts a
real NDI stream, receives it locally, then changes size/FPS/name via CLI
commands and verifies the incoming frames change. The OMT test does the same
with an OMT receiver. It is skipped when the OMT libraries are missing.

### Command Line

Grandicast can run headless and be controlled from a terminal. The first
instance owns the windows and NDI outputs; later invocations talk to it over a
local socket.

```bash
# Start the normal control panel
grandicast

# Start headless from a JSON config
grandicast --headless --config sources.json

# Re-apply config in a running instance
grandicast apply --config sources.json

# Add and stream a single URL
grandicast add --url=https://example.com --ndi --name "Lower Third"

# Same, over Open Media Transport
grandicast add --url=https://example.com --omt --name "Lower Third" --quality high

# Switch a running window's output to OMT (restarts it if live)
grandicast update 1 --protocol omt

# Inspect and control running sources
grandicast list
grandicast start 1 --fps 60 --audio high
grandicast stop 1
grandicast close 1
grandicast quit
```

Pass URLs as `--url=<url>`. On Windows, Electron refuses to start (exit code
-1, no output) when a separate argument looks like a URL, such as
`--url https://example.com` or any other `scheme:...` value. Putting `--` before
those arguments also works: `grandicast -- add --url https://example.com`.

Run `grandicast --help` for all commands and options. Add `--json` for
machine-readable output. In development, use `bun run start -- <args>` instead
of the packaged `grandicast` binary.

#### JSON config

```json
{
  "windows": [
    {
      "url": "https://example.com/scoreboard",
      "width": 1920,
      "height": 1080,
      "hidden": true,
      "ndi": {
        "enabled": true,
        "name": "Scoreboard",
        "fps": 60,
        "audio": "off",
        "protocol": "omt",
        "quality": "default"
      }
    }
  ]
}
```

A bare array of window objects is also accepted. Supported per-window fields:
`url`, `width`, `height`, `transparent`, `frameless`, `hidden`, `muted`,
`clickThrough` (the window ignores the mouse), `audioOutput` (an output device name as the OS lists it), `title`, and
`ndi` (`true`/`false` or an object with `enabled`, `name`, `fps`, `audio`,
`protocol` and `quality`). `ndi` holds the output settings for both protocols;
`"protocol": "omt"` sends OMT instead of NDI. `"omt": true` (or an `omt` object
shaped like `ndi`) is shorthand for that. `list --json` reports `protocol`,
`omtQuality` and, while OMT is live, `outputAddress`: the full `HOST (name)`
source name receivers connect to.
`apply` replaces the current set of windows; pass `--merge` to keep existing
windows. Launching with `--config` starts headless unless `--panel` is also
passed.

### AI Agent Skill

An agent-ready usage guide for the CLI lives at
[`skills/grandicast/SKILL.md`](skills/grandicast/SKILL.md). It covers safe
inspection, adding and updating sources, JSON configs, headless operation, and
troubleshooting.

### Build Distributable

Package the application for distribution:

```bash
bun run package
```

Create installers:

```bash
bun run make
```

### Building for Other Platforms

To build for specific platforms:

```bash
# For macOS (creates .dmg)
bun run make --platform=darwin --arch=x64,arm64

# For Linux (creates .deb and .rpm)
bun run make --platform=linux --arch=x64

# For Windows (creates .exe installer)
bun run make --platform=win32 --arch=x64
```

**⚠️ Cross-Platform Building Limitations:**

- **Building for macOS from Windows/Linux is NOT possible** due to Apple's code signing requirements and need for macOS build tools
- **Building for Linux from Windows** may work but can encounter issues with native modules
- **Building for Windows from Linux/Mac** generally works well

**Recommended approach:** Build on the target platform directly, or use CI/CD services like GitHub Actions with multiple runners (one for each OS) to build for all platforms automatically.

## How to Use

1. **Launch the Control Panel** - The application opens with a dark-themed control panel
2. **Add a Window** - Click "Add Window" to create a new browser window
3. **Configure the Window**:
   - Enter a URL to display
   - Set resolution (width × height)
   - Choose window style (normal, transparent, frameless, hidden)
   - Turn on click-through if the mouse should pass over the window without
     touching it. While it is on, the window's right-click menu can't open:
     turn it off from the control panel, with `grandicast update <id>
     --no-click-through`, or with the global hotkey `Ctrl+Shift+Alt+M`
     (`Cmd+Shift+Alt+M` on macOS), which toggles it on all windows
4. **Start Streaming**:
   - Pick the protocol: NDI or OMT (and the OMT quality)
   - Give your source a name
   - Set FPS (frames per second)
   - Enable audio capture if needed
   - Click "Start NDI" / "Start OMT"
5. **View in a Receiver** - Your source will appear in any NDI- or OMT-compatible software on your network

## Architecture

### Core Components

- **`main.cjs`** - Main Electron process, manages windows and IPC communication
- **`output-manager.cjs`** - Captures a window's frames and audio and feeds them to its sender
- **`senders/ndi-sender.cjs`** - NDI output via the `grandi` library
- **`senders/omt-sender.cjs`** and **`omt-binding.cjs`** - OMT output via libomt (koffi FFI)
- **`cli.cjs`** - CLI argument parsing, JSON config loading, and the local control socket
- **`control-panel.html`** - Control panel UI for managing windows and their outputs
- **`preload-control.cjs`** - Preload script for the control panel
- **`preload-browser.cjs`** - Preload script for browser windows, includes BroadcastChannel bridge

### Key Technologies

- **Electron** - Desktop application framework
- **grandi** - Node.js native bindings for NDI SDK
- **koffi** - FFI used to call libomt (Open Media Transport)
- **Bun** - JavaScript runtime and package manager
- **Electron Forge** - Build and packaging toolchain

## Configuration

Each window supports the following configuration options:

- **URL** - The webpage to display and stream
- **Resolution** - Width and height in pixels
- **Transparent** - Enable transparent background
- **Frameless** - Hide window frame/titlebar
- **Hidden** - Create window without showing it on screen
- **Protocol** - NDI or OMT, plus the OMT encoding quality
- **Source Name** - Custom name for the NDI/OMT source
- **FPS** - Frame rate (e.g., 30, 60)
- **Audio** - Enable/disable audio capture

## Technical Details

- Video capture uses Electron's `capturePage()` API
- Audio capture uses Web Audio API with display media loopback
- Frames are sent as BGRA bitmaps at the specified FPS (OMT encodes them to VMX)
- Audio is streamed as 48kHz stereo Float32 planar PCM
- Settings are persisted to `window-settings.json` in the user data directory

## License

By Felix Adrian

## Acknowledgments

- Built with [Electron](https://www.electronjs.org/)
- NDI streaming powered by [grandi](https://github.com/tux-tn/grandi)
- OMT streaming powered by [libomt](https://github.com/openmediatransport/libomt) (MIT)
- NDI® is a registered trademark of Vizrt Group
