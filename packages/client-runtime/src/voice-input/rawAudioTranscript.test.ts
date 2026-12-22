import { ChatAttachmentId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  RawAudioTranscriptCoordinator,
  type SentVoiceAttachmentTarget,
} from "./rawAudioTranscript.ts";

const makeTarget = (attachmentId: string): SentVoiceAttachmentTarget => ({
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
  messageId: MessageId.make("msg-1"),
  attachmentId: ChatAttachmentId.make(attachmentId),
});

describe("RawAudioTranscriptCoordinator", () => {
  it("delivers transcript to an already-sent message and matches pending vs promoted UUIDs", async () => {
    const coordinator = new RawAudioTranscriptCoordinator();
    const deferred = Promise.withResolvers<string | null>();
    const onDraftTranscript = vi.fn();
    const onSentTranscript = vi.fn();
    const uuid = "12345678-1234-4123-8123-123456789abc";

    coordinator.start({
      localAttachmentId: "draft-1",
      run: () => deferred.promise,
      onDraftTranscript,
      onSentTranscript,
    });
    expect(coordinator.isTranscribing("draft-1")).toBe(true);

    const target = makeTarget(`pending-${uuid}-wav`);
    coordinator.bindSent("draft-1", { ...target, attachmentIndex: 0 });
    // Cancel after bindSent must not abort an in-flight transcription for a sent message.
    coordinator.cancel("draft-1");
    expect(coordinator.isTranscribing(`pending-${uuid}-wav`)).toBe(true);
    expect(coordinator.isTranscribing(`thread_1-${uuid}-wav`)).toBe(true);
    expect(coordinator.isTranscribingSent(target.messageId)).toBe(true);

    deferred.resolve("  Ship background transcription  ");
    await vi.waitFor(() => expect(onSentTranscript).toHaveBeenCalledTimes(1));
    expect(onSentTranscript).toHaveBeenCalledWith(
      { ...target, attachmentIndex: 0 },
      "Ship background transcription",
    );
    expect(onDraftTranscript).not.toHaveBeenCalled();
    expect(coordinator.isTranscribing(`thread_1-${uuid}-wav`)).toBe(false);
    expect(coordinator.isTranscribingSent(target.messageId)).toBe(false);
  });

  it("delivers to draft first and flushes to sent target if the snapshot missed it", async () => {
    const coordinator = new RawAudioTranscriptCoordinator();
    const onDraftTranscript = vi.fn();
    const onSentTranscript = vi.fn();

    coordinator.start({
      localAttachmentId: "draft-2",
      run: async () => "Ready before send",
      onDraftTranscript,
      onSentTranscript,
    });

    await vi.waitFor(() => expect(onDraftTranscript).toHaveBeenCalledWith("Ready before send"));
    expect(coordinator.isTranscribing("draft-2")).toBe(false);

    const target = makeTarget("pending-12345678-1234-4123-8123-123456789abc-wav");
    coordinator.bindSent("draft-2", target, { alreadyHasTranscript: false });
    expect(onSentTranscript).toHaveBeenCalledWith(target, "Ready before send");
  });

  it("executes background jobs sequentially in FIFO order", async () => {
    const coordinator = new RawAudioTranscriptCoordinator();
    const first = Promise.withResolvers<string | null>();
    const order: string[] = [];

    coordinator.start({
      localAttachmentId: "a",
      run: async () => {
        order.push("start:a");
        const value = await first.promise;
        order.push("end:a");
        return value;
      },
      onDraftTranscript: () => {},
      onSentTranscript: () => {},
    });
    coordinator.start({
      localAttachmentId: "b",
      run: async () => {
        order.push("start:b");
        return "second";
      },
      onDraftTranscript: () => {},
      onSentTranscript: () => {},
    });

    await vi.waitFor(() => expect(order).toEqual(["start:a"]));
    first.resolve("first");
    await vi.waitFor(() => expect(order).toEqual(["start:a", "end:a", "start:b"]));
  });
});
