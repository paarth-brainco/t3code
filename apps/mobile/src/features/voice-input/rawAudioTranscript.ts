import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type SentVoiceAttachmentTarget,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import { AsyncResult } from "effect/reactivity";
import { File, Paths } from "expo-file-system";

import { mobilePreferencesAtom } from "../../state/preferences";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadEnvironment } from "../../state/threads";
import { setComposerDraftAttachmentTranscript } from "../../state/use-composer-drafts";
import { mobileRawAudioTranscripts } from "./rawAudioTranscriptCoordinator";
import { voiceRouteAtom } from "./voiceDestination";
import { localVoiceTranscriberAtom } from "./VoiceInputProvider";

function resolveBackgroundTranscriber(): VoiceTranscriber | null {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (
    !AsyncResult.isSuccess(preferences) ||
    preferences.value.dictationEnabled === false ||
    preferences.value.rawAudioTranscriptEnabled === false
  ) {
    return null;
  }
  const route = appAtomRegistry.get(voiceRouteAtom);
  if (route) return route.transcriber;
  const local = appAtomRegistry.get(localVoiceTranscriberAtom);
  return local === "checking" ? null : local;
}

function fileExtensionFromUri(uri: string): string {
  const clean = uri.split(/[?#]/, 1)[0] ?? "";
  const match = /\.[a-z0-9]{1,8}$/i.exec(clean);
  return match ? match[0] : ".m4a";
}

export function startMobileRawAudioTranscript(input: {
  readonly localAttachmentId: string;
  readonly sourceUri: string;
}): void {
  const transcriber = resolveBackgroundTranscriber();
  if (!transcriber) return;

  let tempFile: File;
  try {
    const ext = fileExtensionFromUri(input.sourceUri);
    tempFile = new File(
      Paths.cache,
      `t3-raw-audio-transcript-${input.localAttachmentId}-${Date.now()}${ext}`,
    );
    new File(input.sourceUri).copy(tempFile);
  } catch {
    return;
  }

  const cleanupTempFile = () => {
    try {
      if (tempFile.exists) tempFile.delete();
    } catch {}
  };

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

  mobileRawAudioTranscripts.start({
    localAttachmentId: input.localAttachmentId,
    onDraftTranscript: (transcript) => {
      setComposerDraftAttachmentTranscript(input.localAttachmentId, transcript);
    },
    onSentTranscript,
    run: async (signal) => {
      try {
        if (signal.aborted) return null;
        const prepared = await transcriber.prepare({ signal });
        if (signal.aborted) return null;
        return await prepared.transcribe(tempFile.uri, { signal });
      } finally {
        cleanupTempFile();
      }
    },
  });
}
