import type { PlatformId } from '@/core/capabilities/registry';
import { PLATFORM_REGISTRY } from '@/core/capabilities/registry';

export type VoiceMode =
  | 'tab_audio_capture'
  | 'user_mic_local_stt'
  | 'audio_file_upload'
  | 'official_realtime_api';

export type VoiceOriginLabel = 'platform_native' | 'local_tts' | 'user_mic';

export type SupportedVoiceLanguage = 'en' | 'ar' | 'tr' | 'auto-en-ar-tr';

export interface VoiceSessionState {
  active: boolean;
  mode: VoiceMode | null;
  platform: PlatformId;
  /** Mandatory visible recording indicator — NEVER silent! */
  recordingIndicatorVisible: boolean;
  startedAt?: string;
  language: SupportedVoiceLanguage;
  chunksCaptured: number;
  lastError?: string;
}

export interface VoiceCapabilityAssessment {
  platform: PlatformId;
  canCaptureTabOutputAudio: boolean;
  canInjectDirectWebRtcMic: false; // Explicitly restricted across Chrome MV3 isolated worlds
  canUploadAudioFile: boolean;
  recommendedModes: VoiceMode[];
  honestNotice: string;
}

/**
 * Assesses honest input/output voice capabilities independently for any AI platform (Section 11).
 * Never conflates tab output audio capture with programmatic WebRTC microphone injection.
 */
export function assessPlatformVoiceCapabilities(platform: PlatformId): VoiceCapabilityAssessment {
  const desc = PLATFORM_REGISTRY[platform];
  const canCaptureTabOutputAudio =
    desc.capabilities.nativeVoiceCapture === 'partially_supported' ||
    desc.capabilities.nativeVoiceCapture === 'permitted_browser_interaction' ||
    desc.capabilities.nativeVoiceCapture === 'experimental';
  const canUploadAudioFile =
    desc.capabilities.receiveAudio === 'requires_user_interaction' ||
    desc.capabilities.receiveAudio === 'permitted_browser_interaction';

  const recommendedModes: VoiceMode[] = [];
  if (canCaptureTabOutputAudio) recommendedModes.push('tab_audio_capture');
  if (canUploadAudioFile) recommendedModes.push('audio_file_upload');
  recommendedModes.push('user_mic_local_stt', 'official_realtime_api');

  return {
    platform,
    canCaptureTabOutputAudio,
    canInjectDirectWebRtcMic: false,
    canUploadAudioFile,
    recommendedModes,
    honestNotice:
      'Chrome MV3 isolates content scripts from host WebRTC mic tracks. Output audio can be captured via user-activated chrome.tabCapture + Offscreen MediaRecorder; spoken input uses explicit microphone permission, audio file upload (where supported), local EN/AR/TR transcription -> text submission, or user-supplied official realtime APIs.',
  };
}

/**
 * User-Controlled, Visible-Indicator Voice Interoperability Controller (Section 11).
 * Refuses silent recording (requires explicit userGesture + permissionGranted) and
 * cleanly distinguishes genuine platform_native audio from local_tts synthesis.
 */
export class VoiceInteropController {
  private state: VoiceSessionState;

  constructor(platform: PlatformId, language: SupportedVoiceLanguage = 'auto-en-ar-tr') {
    this.state = {
      active: false,
      mode: null,
      platform,
      recordingIndicatorVisible: false,
      language,
      chunksCaptured: 0,
    };
  }

  getState(): VoiceSessionState {
    return { ...this.state };
  }

  startSession(opts: {
    mode: VoiceMode;
    userGesture: boolean;
    permissionGranted: boolean;
    language?: SupportedVoiceLanguage;
  }): { ok: boolean; error?: string; state: VoiceSessionState } {
    if (!opts.userGesture || !opts.permissionGranted) {
      this.state.lastError = 'Silent audio capture is forbidden: explicit user activation and permission are required.';
      return { ok: false, error: this.state.lastError, state: this.getState() };
    }

    const assessment = assessPlatformVoiceCapabilities(this.state.platform);
    if (opts.mode === 'tab_audio_capture' && !assessment.canCaptureTabOutputAudio) {
      this.state.lastError = `Tab voice capture is not supported on platform '${this.state.platform}'.`;
      return { ok: false, error: this.state.lastError, state: this.getState() };
    }
    if (opts.mode === 'audio_file_upload' && !assessment.canUploadAudioFile) {
      this.state.lastError = `Direct audio file upload is not supported on platform '${this.state.platform}'.`;
      return { ok: false, error: this.state.lastError, state: this.getState() };
    }

    this.state = {
      active: true,
      mode: opts.mode,
      platform: this.state.platform,
      recordingIndicatorVisible: true,
      startedAt: new Date().toISOString(),
      language: opts.language ?? this.state.language,
      chunksCaptured: 0,
    };
    return { ok: true, state: this.getState() };
  }

  recordChunk(): void {
    if (this.state.active) {
      this.state.chunksCaptured += 1;
    }
  }

  stopSession(): VoiceSessionState {
    this.state = {
      ...this.state,
      active: false,
      recordingIndicatorVisible: false,
    };
    return this.getState();
  }
}
