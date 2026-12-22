import { RawAudioTranscriptCoordinator } from "@t3tools/client-runtime/voice-input";
import { useSyncExternalStore } from "react";

export const nitroRawAudioTranscripts = new RawAudioTranscriptCoordinator();

export function useIsAnyNitroRawAudioTranscribing(
  attachmentIds: ReadonlyArray<string>,
  messageId?: string,
): boolean {
  return useSyncExternalStore(
    nitroRawAudioTranscripts.subscribe,
    () =>
      attachmentIds.length > 0 &&
      (attachmentIds.some((id) => nitroRawAudioTranscripts.isTranscribing(id)) ||
        (messageId !== undefined && nitroRawAudioTranscripts.isTranscribingSent(messageId))),
    () => false,
  );
}
