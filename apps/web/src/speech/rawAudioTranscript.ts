import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  postProcessEnvironmentTranscript,
  requireCloudSpeechKey,
  throwIfVoiceTranscriptionAborted,
  transcribeCloudPcm,
  transcribeEnvironmentPcm,
  type SentVoiceAttachmentTarget,
} from "@t3tools/client-runtime/voice-input";
import type {
  CloudSpeechModelId,
  CloudSpeechProvider,
  SpeechPostProcessingOptions,
  SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import { encodeSpeechPcm16, resolveSpeechVocabulary } from "@t3tools/shared/speech";

import { useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { threadEnvironment } from "../state/threads";
import { readAppleSpeechLocales, resolveAppleSpeechLocale } from "./appleSpeech";
import { webRawAudioTranscripts } from "./rawAudioTranscriptCoordinator";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { bindAudioGrant, readCleanupGrant } from "./voiceConsent";
import type { VoiceRecordingContext } from "./voiceInputSession";

async function waitForAbortable<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  try {
    return await Promise.race([request, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export interface WebRawAudioTranscriptDestination {
  readonly grantId: string | null;
  readonly prepared: PreparedConnection | null;
  readonly onDevice: boolean;
  readonly cloudProvider: CloudSpeechProvider | undefined;
  readonly cloudModel: CloudSpeechModelId | undefined;
}

export function startWebRawAudioTranscript(input: {
  readonly localAttachmentId: string;
  readonly samples: Float32Array;
  readonly destination: WebRawAudioTranscriptDestination;
  readonly context: VoiceRecordingContext;
}): void {
  const { destination, context } = input;
  if (!destination.grantId) return;
  if (!destination.onDevice && !destination.prepared) return;

  const hasAudioConsent = bindAudioGrant(destination.grantId);
  if (!hasAudioConsent()) return;

  const settings = context.clientSettings;
  const cleanupGrant = context.cleanup ? readCleanupGrant() : null;
  const cleanupEnabled = cleanupGrant !== null;
  const cue = cleanupEnabled && context.cleanupPrepared ? settings.speechCorrectionWord : "";
  const { speechCustomWords, speechHints } = resolveSpeechVocabulary({
    personal: settings.speechCustomWords,
    project: context.projectWords,
    hints: [cue, context.projectName ?? ""],
  });
  const transcriptionOptions: SpeechTranscriptionOptions = {
    speechLanguage: settings.speechLanguage,
    speechTranslateToEnglish: settings.speechTranslateToEnglish,
    speechCustomWords,
    ...(speechHints.length > 0 ? { speechHints } : {}),
    speechRemoveFillerWords: settings.speechRemoveFillerWords,
    ...(cue.trim() ? { speechCorrectionWord: cue } : {}),
    speechSilenceFiltering: settings.speechSilenceFiltering,
  };
  const cleanupOptions: SpeechPostProcessingOptions | null = cleanupEnabled
    ? {
        speechCustomWords,
        speechPostProcessingPrompt: settings.speechPostProcessingPrompt,
        ...(cue.trim() ? { speechCorrectionWord: cue } : {}),
      }
    : null;

  // Copy samples into an isolated buffer so caller reuse cannot mutate audio awaiting the queue.
  const samples = new Float32Array(input.samples);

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

  webRawAudioTranscripts.start({
    localAttachmentId: input.localAttachmentId,
    onDraftTranscript: (transcript) => {
      useComposerDraftStore.getState().setFileTranscript(input.localAttachmentId, transcript);
    },
    onSentTranscript,
    run: async (signal) => {
      throwIfVoiceTranscriptionAborted(signal);
      if (!hasAudioConsent()) return null;

      let rawTranscript = "";
      if (destination.onDevice) {
        const appleSpeech = window.desktopBridge?.appleSpeech;
        if (!appleSpeech) return null;
        const system = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
        const preparedLocale = await waitForAbortable(
          appleSpeech.prepare(
            resolveAppleSpeechLocale(
              readAppleSpeechLocales(),
              transcriptionOptions.speechLanguage,
              system,
            ) ?? navigator.language,
          ),
          signal,
        );
        throwIfVoiceTranscriptionAborted(signal);
        if (!preparedLocale.ok || !hasAudioConsent()) return null;
        const pcm = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
        const result = await waitForAbortable(
          appleSpeech.transcribe({ locale: preparedLocale.value, pcm }),
          signal,
        );
        throwIfVoiceTranscriptionAborted(signal);
        if (!result.ok) return null;
        rawTranscript = result.value;
      } else if (destination.prepared) {
        const pcm = destination.prepared.descriptor?.capabilities.voicePcm16
          ? { s16le: encodeSpeechPcm16(samples) }
          : new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
        if (destination.cloudProvider) {
          if (destination.cloudProvider === "openrouter" && !destination.cloudModel) return null;
          await runEnvironmentSpeech(
            requireCloudSpeechKey(destination.prepared, destination.cloudProvider),
            { signal },
          );
          throwIfVoiceTranscriptionAborted(signal);
          const result = await runEnvironmentSpeech(
            transcribeCloudPcm(
              destination.prepared,
              destination.cloudProvider,
              pcm,
              transcriptionOptions,
              hasAudioConsent,
              destination.cloudModel,
            ),
            { signal },
          );
          rawTranscript = result.text;
        } else {
          const result = await runEnvironmentSpeech(
            transcribeEnvironmentPcm(
              destination.prepared,
              pcm,
              transcriptionOptions,
              hasAudioConsent,
            ),
            { signal },
          );
          rawTranscript = result.text;
        }
      }

      const trimmed = rawTranscript.trim();
      if (!trimmed) return null;

      if (
        cleanupOptions &&
        context.cleanupPrepared &&
        hasAudioConsent() &&
        cleanupGrant === readCleanupGrant()
      ) {
        try {
          const cleaned = await runEnvironmentSpeech(
            postProcessEnvironmentTranscript(
              context.cleanupPrepared,
              trimmed,
              { text: "", selection: { start: 0, end: 0 } },
              cleanupOptions,
              () => hasAudioConsent() && cleanupGrant === readCleanupGrant(),
            ),
            { signal },
          );
          return cleaned.text.trim() || trimmed;
        } catch {
          return trimmed;
        }
      }

      return trimmed;
    },
  });
}
