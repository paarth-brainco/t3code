import { RawAudioTranscriptCoordinator } from "@t3tools/client-runtime/voice-input";
import { useSyncExternalStore } from "react";

export const mobileRawAudioTranscripts = new RawAudioTranscriptCoordinator();

export function useIsAnyMobileRawAudioTranscribing(
  attachmentIds: ReadonlyArray<string>,
  messageId?: string,
): boolean {
  return useSyncExternalStore(
    mobileRawAudioTranscripts.subscribe,
    () =>
      attachmentIds.length > 0 &&
      (attachmentIds.some((id) => mobileRawAudioTranscripts.isTranscribing(id)) ||
        (messageId !== undefined && mobileRawAudioTranscripts.isTranscribingSent(messageId))),
    () => false,
  );
}
