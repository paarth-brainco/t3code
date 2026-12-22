import {
  CHAT_ATTACHMENT_TRANSCRIPT_MAX_CHARS,
  type ChatAttachmentId,
  type EnvironmentId,
  type MessageId,
  type ThreadId,
} from "@t3tools/contracts";
import { attachmentUuidFromId } from "@t3tools/shared/speech";

export interface SentVoiceAttachmentTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly attachmentId: ChatAttachmentId;
  readonly attachmentIndex?: number | undefined;
}

export interface StartRawAudioTranscriptInput {
  readonly localAttachmentId: string;
  readonly run: (signal: AbortSignal) => Promise<string | null>;
  readonly onDraftTranscript: (transcript: string) => void;
  readonly onSentTranscript: (
    target: SentVoiceAttachmentTarget,
    transcript: string,
  ) => Promise<void> | void;
}

interface TranscriptEntry {
  readonly localAttachmentId: string;
  readonly abortController: AbortController;
  readonly onDraftTranscript: (transcript: string) => void;
  readonly onSentTranscript: (
    target: SentVoiceAttachmentTarget,
    transcript: string,
  ) => Promise<void> | void;
  status: "transcribing" | "done";
  transcript?: string;
  sentTarget?: SentVoiceAttachmentTarget;
  /** True when the draft already received the transcript before `bindSent`. */
  deliveredToDraft: boolean;
}

const MAX_RETAINED_DONE_ENTRIES = 32;

function normalizeTranscript(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= CHAT_ATTACHMENT_TRANSCRIPT_MAX_CHARS) return trimmed;
  let end = CHAT_ATTACHMENT_TRANSCRIPT_MAX_CHARS;
  const last = trimmed.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return trimmed.slice(0, end).trim() || null;
}

/**
 * Coordinates non-blocking background transcription for raw-audio recordings across draft and
 * already-sent states. Jobs execute sequentially so back-to-back recordings do not collide on
 * single-slot local speech workers.
 */
export class RawAudioTranscriptCoordinator {
  private readonly entries = new Map<string, TranscriptEntry>();
  private readonly listeners = new Set<() => void>();
  private queue: Promise<void> = Promise.resolve();
  private version = 0;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getVersion = (): number => this.version;

  start(input: StartRawAudioTranscriptInput): void {
    this.cancel(input.localAttachmentId);
    const entry: TranscriptEntry = {
      localAttachmentId: input.localAttachmentId,
      abortController: new AbortController(),
      onDraftTranscript: input.onDraftTranscript,
      onSentTranscript: input.onSentTranscript,
      status: "transcribing",
      deliveredToDraft: false,
    };
    this.entries.set(input.localAttachmentId, entry);
    this.publish();

    const execute = async () => {
      if (
        entry.abortController.signal.aborted ||
        this.entries.get(input.localAttachmentId) !== entry
      ) {
        return;
      }
      try {
        const raw = await input.run(entry.abortController.signal);
        if (
          entry.abortController.signal.aborted ||
          this.entries.get(input.localAttachmentId) !== entry
        ) {
          return;
        }
        const transcript = normalizeTranscript(raw);
        if (transcript === null) {
          this.entries.delete(input.localAttachmentId);
          this.publish();
          return;
        }
        if (entry.sentTarget !== undefined) {
          const target = entry.sentTarget;
          this.entries.delete(input.localAttachmentId);
          this.publish();
          await Promise.resolve(entry.onSentTranscript(target, transcript)).catch(() => {});
          return;
        }
        entry.status = "done";
        entry.transcript = transcript;
        entry.deliveredToDraft = true;
        this.pruneDoneEntries();
        this.publish();
        try {
          entry.onDraftTranscript(transcript);
        } catch {}
      } catch {
        if (this.entries.get(input.localAttachmentId) === entry) {
          this.entries.delete(input.localAttachmentId);
          this.publish();
        }
      }
    };

    this.queue = this.queue.then(execute, execute);
  }

  /**
   * Associates a draft attachment with its sent server message. If transcription already completed
   * after the send snapshot was read (so the sent attachment lacks `transcript`), immediately
   * dispatches the server update.
   */
  bindSent(
    localAttachmentId: string,
    target: SentVoiceAttachmentTarget,
    options?: { readonly alreadyHasTranscript?: boolean },
  ): void {
    const entry = this.entries.get(localAttachmentId);
    if (!entry) return;
    if (entry.status === "done") {
      const transcript = entry.transcript;
      this.entries.delete(localAttachmentId);
      this.publish();
      if (transcript && !options?.alreadyHasTranscript) {
        void Promise.resolve(entry.onSentTranscript(target, transcript)).catch(() => {});
      }
      return;
    }
    entry.sentTarget = target;
    this.publish();
  }

  cancel(localAttachmentId: string): void {
    const entry = this.entries.get(localAttachmentId);
    if (!entry) return;
    // Never abort a transcription already bound to a sent message when the draft clears.
    if (entry.sentTarget !== undefined) return;
    this.entries.delete(localAttachmentId);
    entry.abortController.abort();
    this.publish();
  }

  isTranscribing(attachmentId: string): boolean {
    const uuid = attachmentUuidFromId(attachmentId);
    for (const entry of this.entries.values()) {
      if (entry.status !== "transcribing") continue;
      if (entry.localAttachmentId === attachmentId) return true;
      const sentId = entry.sentTarget?.attachmentId;
      if (sentId !== undefined) {
        if (sentId === attachmentId) return true;
        if (uuid !== null && attachmentUuidFromId(sentId) === uuid) return true;
      }
    }
    return false;
  }

  isTranscribingSent(messageId: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.status !== "transcribing") continue;
      if (entry.sentTarget?.messageId === messageId) return true;
    }
    return false;
  }

  clearForTests(): void {
    for (const entry of this.entries.values()) entry.abortController.abort();
    this.entries.clear();
    this.queue = Promise.resolve();
    this.publish();
  }

  private pruneDoneEntries(): void {
    const doneKeys: string[] = [];
    for (const [key, entry] of this.entries) {
      if (entry.status === "done") doneKeys.push(key);
    }
    while (doneKeys.length > MAX_RETAINED_DONE_ENTRIES) {
      const oldest = doneKeys.shift();
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  private publish(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}
