#!/usr/bin/env node
"use strict";

/**
 * Downloads the prebuilt Open Media Transport libraries (libomt + libvmx) from
 * the pinned libomtnet release and puts them in vendor/omt/<platform>-<arch>/,
 * where src/omt-binding.cjs looks for them.
 *
 * The release has Windows x64, Windows arm64 and macOS (Apple Silicon) builds.
 * Linux has no prebuilt release: build it with scripts/build-omt-linux.sh.
 *
 * Usage:
 *   node scripts/fetch-omt.cjs              # the current platform
 *   node scripts/fetch-omt.cjs --all        # every prebuilt platform
 *   node scripts/fetch-omt.cjs --target win32-arm64
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const VERSION = "v1.0.0.19";
const ASSET = `OpenMediaTransport.Binaries.Release.${VERSION}.zip`;
const URL = `https://github.com/openmediatransport/libomtnet/releases/download/${VERSION}/${ASSET}`;
const SHA256 =
  "c62460174499dabe703e3e57372daf5f1dd95f890355d11e30052b9ed35bdac4";

/** target → [folder in the zip, files to copy] */
const TARGETS = {
  "win32-x64": ["Libraries/Winx64", ["libomt.dll", "libvmx.dll"]],
  "win32-arm64": ["Libraries/Winarm64", ["libomt.dll", "libvmx.dll"]],
  "darwin-arm64": ["Libraries/MacOS", ["libomt.dylib", "libvmx.dylib"]],
};

const root = path.resolve(__dirname, "..");
const vendorDir = path.join(root, "vendor", "omt");

function parseTargets(argv) {
  if (argv.includes("--all")) return Object.keys(TARGETS);
  const i = argv.indexOf("--target");
  if (i !== -1 && argv[i + 1]) return argv[i + 1].split(",");
  return [`${process.platform}-${process.arch}`];
}

function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { "User-Agent": "grandicast-fetch-omt" } }, (res) => {
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          if (redirects <= 0) return reject(new Error("Too many redirects"));
          resolve(download(res.headers.location, dest, redirects - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Download failed: HTTP ${res.statusCode}`));
          return;
        }
        const out = fs.createWriteStream(dest);
        res.pipe(out);
        out.on("finish", () => out.close(resolve));
        out.on("error", reject);
      })
      .on("error", reject);
  });
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** bsdtar reads zips; on Windows, Git's GNU tar would shadow it on PATH. */
function tarBinary() {
  if (process.platform === "win32") {
    return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  }
  return "tar";
}

function installed(target) {
  const marker = path.join(vendorDir, target, "VERSION");
  return fs.existsSync(marker) && fs.readFileSync(marker, "utf8").trim() === VERSION;
}

async function main() {
  const targets = parseTargets(process.argv.slice(2));
  const wanted = [];
  for (const target of targets) {
    if (!TARGETS[target]) {
      console.log(
        `[fetch-omt] No prebuilt OMT libraries for ${target}` +
          (target.startsWith("linux")
            ? " – build them with scripts/build-omt-linux.sh"
            : "") +
          ". OMT output will be unavailable there.",
      );
      continue;
    }
    if (installed(target)) {
      console.log(`[fetch-omt] ${target}: ${VERSION} already present`);
      continue;
    }
    wanted.push(target);
  }
  if (wanted.length === 0) return;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "grandicast-omt-"));
  try {
    const zip = path.join(tmp, ASSET);
    console.log(`[fetch-omt] Downloading ${URL}`);
    await download(URL, zip);

    const actual = sha256(zip);
    if (actual !== SHA256) {
      throw new Error(`Checksum mismatch for ${ASSET}: got ${actual}, expected ${SHA256}`);
    }

    const extractDir = path.join(tmp, "x");
    fs.mkdirSync(extractDir);
    execFileSync(tarBinary(), ["-xf", zip, "-C", extractDir], { stdio: "inherit" });

    for (const target of wanted) {
      const [folder, files] = TARGETS[target];
      const dest = path.join(vendorDir, target);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(dest, { recursive: true });
      for (const file of files) {
        fs.copyFileSync(path.join(extractDir, folder, file), path.join(dest, file));
      }
      fs.copyFileSync(path.join(extractDir, "LICENSE.txt"), path.join(dest, "LICENSE.txt"));
      fs.writeFileSync(path.join(dest, "VERSION"), `${VERSION}\n`);
      console.log(`[fetch-omt] ${target}: installed ${files.join(", ")}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[fetch-omt] ${err.message}`);
  process.exit(1);
});
