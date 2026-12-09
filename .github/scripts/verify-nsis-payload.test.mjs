import { strict as assert } from "node:assert";
import { test } from "node:test";
import { verifyNsisPayload } from "./verify-nsis-payload.mjs";

const unknown = "__TAURI_BUNDLE_TYPE_VAR_UNK";
const nsis = "__TAURI_BUNDLE_TYPE_VAR_NSS";
const bytes = (marker, suffix = "end") => Buffer.from(`prefix${marker}${suffix}`);

test("accepts only the documented marker change without mutating input", () => {
  const loose = bytes(unknown);
  const installed = bytes(nsis);
  assert.deepEqual(verifyNsisPayload(loose, installed), installed);
  assert.deepEqual(loose, bytes(unknown));
});

test("rejects missing, duplicate, or unexpected markers", () => {
  assert.throws(() => verifyNsisPayload(Buffer.from("missing"), bytes(nsis)), /exactly one/);
  assert.throws(() => verifyNsisPayload(bytes(unknown, unknown), bytes(nsis)), /exactly one/);
  assert.throws(() => verifyNsisPayload(bytes(unknown), bytes(nsis, nsis)), /exactly one/);
  assert.throws(() => verifyNsisPayload(bytes(unknown, nsis), bytes(nsis)), /already contains/);
  assert.throws(() => verifyNsisPayload(bytes(unknown), bytes(nsis, unknown)), /unknown bundle marker/);
  assert.throws(() => verifyNsisPayload(bytes(unknown), Buffer.from(`x${nsis}`)), /offset differs/);
});

test("rejects every other difference, including appended bytes", () => {
  assert.throws(() => verifyNsisPayload(bytes(unknown), bytes(nsis, "bad")), /differs beyond/);
  assert.throws(() => verifyNsisPayload(bytes(unknown), bytes(nsis, "end!")), /differs beyond/);
});
