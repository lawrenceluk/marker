"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorMessage, readJsonSafe } from "../lib/noteClient";
import { encodeWav, WAV_RATE } from "../lib/wav";

/** Shorter than this is a tap, not speech. */
const MIN_HOLD_MS = 300;
/** A lost keyup can't leave the microphone open longer than this, and what it heard isn't posted unseen. */
const MAX_HOLD_MS = 120_000;
const NOTICE_MS = 8_000;
/** A notice carrying someone's words, on screen for less than this, hasn't been read, so the next hold keeps it. */
const SEEN_MS = 1_500;

/** Browsers record WebM or MP4, which the transcription model doesn't take. Decoding also resamples. */
async function toWav(recording: Blob) {
  const audio = await new OfflineAudioContext(1, 1, WAV_RATE).decodeAudioData(await recording.arrayBuffer());
  const mono = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++)
    audio.getChannelData(channel).forEach((sample, i) => { mono[i] += sample / audio.numberOfChannels; });
  return encodeWav(mono);
}

type Hold<T> = {
  target: T;
  /** Physical key, since a modifier can change what the same key types. */
  code: string;
  released: boolean;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  chunks: Blob[];
  startedAt: number;
  limit?: ReturnType<typeof setTimeout>;
};

type Options<T> = {
  noteFetch: (input: string, init?: RequestInit) => Promise<Response>;
  /**
   * Saves the transcript, or with `review` offers it for sending. Resolves to a message only if it
   * couldn't be placed. `signal` aborts when the reader leaves.
   */
  place: (target: T, text: string, how: { signal: AbortSignal; review: boolean }) => Promise<string | void>;
};

function microphoneError(error: unknown) {
  const name = (error as Error)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "Microphone blocked. Allow it in your browser's site settings.";
  if (name === "NotFoundError") return "No microphone found.";
  return "Couldn't start the microphone.";
}

/**
 * Hold to talk. `target` is captured on press, so nothing that happens to the page while
 * speaking or transcribing can move where the words go. Every callback is stable.
 */
export function useVoiceHold<T>(options: Options<T>) {
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });
  const hold = useRef<Hold<T> | null>(null);
  const unmount = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<"idle" | "starting" | "recording">("idle");
  const [transcribing, setTranscribing] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error: boolean; words?: boolean } | null>(null);

  const seen = useRef(true);

  useEffect(() => {
    // Hidden behind a newer hold, it hasn't been seen yet.
    if (!notice || phase !== "idle" || transcribing) return;
    const read = setTimeout(() => { seen.current = true; }, notice.words ? SEEN_MS : 0);
    // Longer notices carry the person's words, so leave time to read or copy them.
    const timer = setTimeout(() => setNotice(null), Math.max(NOTICE_MS, notice.text.length * 100));
    return () => { clearTimeout(read); clearTimeout(timer); };
  }, [notice, phase, transcribing]);

  /** Errors nobody has seen yet pile up rather than replace each other: one may hold the only copy of someone's words. */
  const fail = useCallback((text: string, words = false) => {
    const unseen = !seen.current;
    seen.current = false;
    setNotice(current => unseen && current?.error && current.text !== text
      ? { text: `${current.text} ${text}`, error: true, words: words || current.words }
      : { text, error: true, words });
  }, []);

  /** Ends the current hold and turns the microphone off. */
  const end = useCallback(() => {
    const current = hold.current;
    hold.current = null;
    clearTimeout(current?.limit);
    setPhase("idle");
    return current;
  }, []);

  const cancel = useCallback((message = "", error = true) => {
    const current = end();
    if (!current) return;
    if (current.recorder && current.recorder.state !== "inactive") current.recorder.stop();
    current.stream?.getTracks().forEach(track => track.stop());
    if (message && error) fail(message);
    else if (message && seen.current) setNotice({ text: message, error });
  }, [end, fail]);

  const finish = useCallback(async (recording: Blob, target: T, review: boolean) => {
    const signal = unmount.current!.signal;
    setTranscribing(count => count + 1);
    try {
      const response = await latest.current.noteFetch("/api/transcribe", {
        method: "POST", headers: { "Content-Type": "audio/wav" }, body: await toWav(recording), cache: "no-store", signal,
      });
      const data = await readJsonSafe(response);
      if (signal.aborted) return;
      if (!response.ok) return fail(apiErrorMessage(data, "Couldn't transcribe that. Try again."));
      const text = typeof data.text === "string" ? data.text.trim() : "";
      if (!text) return fail("Didn't catch that. Hold V and try again.");
      const problem = await latest.current.place(target, text, { signal, review });
      if (problem && !signal.aborted) fail(problem, true);
    } catch {
      if (!signal.aborted) fail("Couldn't transcribe that. Try again.");
    } finally {
      setTranscribing(count => count - 1);
    }
  }, [fail]);

  const release = useCallback((review = false) => {
    const current = hold.current;
    if (!current) return;
    const { recorder } = current;
    // Still waiting for the microphone (often its permission prompt): start() handles it.
    if (!recorder) { current.released = true; return; }
    if (performance.now() - current.startedAt < MIN_HOLD_MS) return cancel("Hold V while you speak.", false);
    end();
    recorder.addEventListener("stop", () => {
      current.stream?.getTracks().forEach(track => track.stop());
      void finish(new Blob(current.chunks), current.target, review);
    }, { once: true });
    recorder.stop();
  }, [cancel, end, finish]);

  const press = useCallback(async (target: T, code: string) => {
    if (hold.current) {
      // Recording already means its keyup went missing. Otherwise the prompt is still open.
      if (hold.current.recorder) return release();
      hold.current.released = false;
      Object.assign(hold.current, { target, code });
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
      return fail("Voice comments aren't supported in this browser.");
    const current: Hold<T> = { target, code, released: false, chunks: [], startedAt: 0 };
    hold.current = current;
    if (seen.current) setNotice(null);
    setPhase("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      current.stream = stream;
      if (hold.current !== current) return stream.getTracks().forEach(track => track.stop());
      // The permission prompt can swallow the keyup, so only record while the page has focus.
      if (current.released || !document.hasFocus()) return cancel("Microphone ready. Hold V again to speak.", false);
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4"].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 });
      recorder.addEventListener("dataavailable", event => { if (event.data.size) current.chunks.push(event.data); });
      // Stopping without us means the microphone went away.
      recorder.addEventListener("stop", () => { if (hold.current === current) cancel("Microphone disconnected."); });
      recorder.start();
      current.recorder = recorder;
      current.startedAt = performance.now();
      current.limit = setTimeout(() => release(true), MAX_HOLD_MS);
      setPhase("recording");
    } catch (error) {
      if (hold.current === current) cancel(microphoneError(error));
    }
  }, [cancel, fail, release]);

  /** The window lost focus, so the keyup will never arrive. */
  const interrupt = useCallback(() => {
    if (hold.current?.recorder) cancel("Recording stopped. Hold V to try again.");
    else release();
  }, [cancel, release]);

  /** Waiting on the permission prompt after V is up still counts as a hold, but not as holding the key. */
  const active = useCallback(() => hold.current !== null, []);
  const holding = useCallback((code?: string) => {
    const current = hold.current;
    return !!current && !current.released && (code === undefined || code === current.code);
  }, []);

  useEffect(() => {
    const controller = unmount.current = new AbortController();
    return () => { controller.abort(); cancel(); };
  }, [cancel]);

  return { phase, transcribing: transcribing > 0, notice, press, release, cancel, interrupt, active, holding };
}
