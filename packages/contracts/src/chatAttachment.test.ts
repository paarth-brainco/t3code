import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ChatAttachment, PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "./chatAttachment.ts";

const decodeAttachment = Schema.decodeUnknownEffect(ChatAttachment);
const encodeAttachment = Schema.encodeEffect(ChatAttachment);

it.effect("tolerates attachment types from newer builds", () =>
  Effect.gen(function* () {
    const attachment = yield* decodeAttachment({
      type: "somethingnew",
      id: "thread-1-00000000-0000-4000-8000-000000000003-glb",
      name: "scene.glb",
      mimeType: "model/gltf-binary",
      sizeBytes: 12,
    });
    assert.strictEqual(attachment.type, "somethingnew");
  }),
);

it.effect("writes a file past the usual cap in a form older readers accept", () =>
  Effect.gen(function* () {
    const sizeBytes = 300 * 1024 * 1024;
    const file = {
      type: "file" as const,
      id: "thread-1-00000000-0000-4000-8000-000000000004-mp4",
      name: "recording.mp4",
      mimeType: "video/mp4",
      sizeBytes,
    };
    const wire = yield* encodeAttachment(file);
    // Older readers reject the whole thread when `sizeBytes` is past the cap they know.
    assert.deepStrictEqual(wire, {
      ...file,
      sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      fullSizeBytes: sizeBytes,
    });
    assert.deepStrictEqual(yield* decodeAttachment(wire), file);
  }),
);

it.effect("round-trips optional transcript metadata on file attachments", () =>
  Effect.gen(function* () {
    const file = {
      type: "file" as const,
      id: "thread-1-00000000-0000-4000-8000-000000000005-m4a",
      name: "recording-1700000000000-4200ms.m4a",
      mimeType: "audio/mp4",
      sizeBytes: 12_345,
      transcript: "Fix the sidebar layout on mobile.",
    };
    const wire = yield* encodeAttachment(file);
    assert.deepStrictEqual(wire, file);
    assert.deepStrictEqual(yield* decodeAttachment(wire), file);
  }),
);
