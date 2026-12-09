import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const unknown = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_UNK");
const nsis = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_NSS");

function exactlyOne(bytes, marker, label) {
  const offset = bytes.indexOf(marker);
  if (offset < 0 || bytes.indexOf(marker, offset + 1) !== -1) {
    throw new Error(`${label} must contain exactly one ${marker.toString()} marker`);
  }
  return offset;
}

export function verifyNsisPayload(loose, installed) {
  const offset = exactlyOne(loose, unknown, "Loose executable");
  if (loose.includes(nsis)) throw new Error("Loose executable already contains an NSIS marker");
  const installedOffset = exactlyOne(installed, nsis, "Installed executable");
  if (installed.includes(unknown)) throw new Error("Installed executable contains an unknown bundle marker");
  if (installedOffset !== offset) throw new Error("Bundle marker offset differs");
  const normalized = Buffer.from(loose);
  nsis.copy(normalized, offset);
  if (!normalized.equals(installed)) throw new Error("Installed executable differs beyond the NSIS bundle marker");
  return normalized;
}

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error("Expected loose and installed executable paths");
    const loose = readFileSync(process.argv[2]);
    const installed = readFileSync(process.argv[3]);
    console.log(`Loose executable SHA-256: ${hash(loose)}`);
    console.log(`Installed executable SHA-256: ${hash(installed)}`);
    const normalized = verifyNsisPayload(loose, installed);
    console.log(`Normalized loose executable SHA-256: ${hash(normalized)}`);
    console.log("Installed executable matches the complete normalized loose executable.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
