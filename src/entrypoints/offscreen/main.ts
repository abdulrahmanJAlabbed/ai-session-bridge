/**
 * On-demand MV3 Offscreen Document (CWS-compliant):
 * Created ONLY when the user explicitly initiates tab audio capture (reason: USER_MEDIA)
 * and closed immediately on stop. Pipes captured audio back to AudioContext.destination so
 * the user still hears playback naturally while recording audio/webm;codecs=opus locally.
 */
let recorder: MediaRecorder | null = null;
let audioCtx: AudioContext | null = null;
let activeStream: MediaStream | null = null;
let recordedChunks: Blob[] = [];

chrome.runtime?.onMessage?.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'OFFSCREEN_START_TAB_AUDIO' && typeof msg.streamId === 'string') {
    (async () => {
      try {
        const constraints = {
          audio: {
            mandatory: {
              chromeMediaSource: 'tab',
              chromeMediaSourceId: msg.streamId,
            },
          },
          video: false,
        } as unknown as MediaStreamConstraints;

        activeStream = await navigator.mediaDevices.getUserMedia(constraints);
        audioCtx = new AudioContext();
        const source = audioCtx.createMediaStreamSource(activeStream);
        source.connect(audioCtx.destination);

        recordedChunks = [];
        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : 'audio/webm';
        recorder = new MediaRecorder(activeStream, { mimeType });
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) recordedChunks.push(ev.data);
        };
        recorder.start(500);
        sendResponse({ ok: true, mimeType });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (msg?.type === 'OFFSCREEN_STOP_TAB_AUDIO') {
    (async () => {
      try {
        if (recorder && recorder.state !== 'inactive') {
          await new Promise<void>((resolve) => {
            recorder!.onstop = () => resolve();
            recorder!.stop();
          });
        }
        activeStream?.getTracks().forEach((t) => t.stop());
        await audioCtx?.close().catch(() => {});
        const blob = new Blob(recordedChunks, { type: recorder?.mimeType || 'audio/webm' });
        const sizeBytes = blob.size;
        recorder = null;
        activeStream = null;
        audioCtx = null;
        recordedChunks = [];
        sendResponse({ ok: true, sizeBytes, voiceOrigin: 'platform_native' });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }
  return false;
});
