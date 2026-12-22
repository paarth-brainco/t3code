import { RawAudioTranscriptCoordinator } from "@t3tools/client-runtime/voice-input";
import { useSyncExternalStore } from "react";

export const webRawAudioTranscripts = new RawAudioTranscriptCoordinator();

export function useIsAnyRawAudioTranscribing(
  attachmentIds: ReadonlyArray<string>,
  messageId?: string,
): boolean {
  return useSyncExternalStore(
    webRawAudioTranscripts.subscribe,
    () =>
      attachmentIds.length > 0 &&
      (attachmentIds.some((id) => webRawAudioTranscripts.isTranscribing(id)) ||
        (messageId !== undefined && webRawAudioTranscripts.isTranscribingSent(messageId))),
    () => false,
  );
}
