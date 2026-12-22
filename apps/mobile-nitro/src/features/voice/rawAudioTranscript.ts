import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { type SentVoiceAttachmentTarget } from "@t3tools/client-runtime/voice-input";

import { randomUUID, t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { nitroRawAudioTranscripts } from "./rawAudioTranscriptCoordinator.ts";
import { resolveNitroBackgroundVoiceTranscriber } from "./voiceSession.ts";

function filePathFromUrl(url: string): string {
  return url.startsWith("file://") ? decodeURIComponent(url.slice("file://".length)) : url;
}

export function startNitroRawAudioTranscript(input: {
  readonly localAttachmentId: string;
  readonly cachePath: string;
  readonly onDraftTranscript: (transcript: string) => void;
}): void {
  const transcriber = resolveNitroBackgroundVoiceTranscriber();
  if (!transcriber) return;

  const ext = input.cachePath.endsWith(".m4a") ? "m4a" : "wav";
  const copy = `composer-attachments/transcript-${randomUUID()}.${ext}`;
  const copiedUrl = t3Platform()
    .copyCacheFile(input.cachePath, copy)
    .catch(() => null);

  const onSentTranscript = async (target: SentVoiceAttachmentTarget, transcript: string) => {
    await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.setMessageAttachmentTranscript,
      {
        environmentId: target.environmentId,
        input: {
          threadId: target.threadId,
          messageId: target.messageId,
          attachmentId: target.attachmentId,
          ...(target.attachmentIndex !== undefined
            ? { attachmentIndex: target.attachmentIndex }
            : {}),
          transcript,
        },
      },
      { reportFailure: false },
    );
  };

  nitroRawAudioTranscripts.start({
    localAttachmentId: input.localAttachmentId,
    onDraftTranscript: input.onDraftTranscript,
    onSentTranscript,
    run: async (signal) => {
      try {
        const url = await copiedUrl;
        if (!url || signal.aborted) return null;
        const prepared = await transcriber.prepare({ signal });
        if (signal.aborted) return null;
        return await prepared.transcribe(filePathFromUrl(url), { signal });
      } finally {
        void t3Platform()
          .removeCacheFiles(copy)
          .catch(() => undefined);
      }
    },
  });
}
