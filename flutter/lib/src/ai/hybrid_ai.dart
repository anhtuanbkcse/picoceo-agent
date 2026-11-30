import 'dart:async';

/// Where a reply was computed. Mock replies are labelled "mock".
enum InferenceSource { onDevice, inCloud, mock }

extension InferenceSourceWire on InferenceSource {
  /// Wire value for `Event.inference` (null for mock).
  String? get wire => switch (this) {
        InferenceSource.onDevice => 'on_device',
        InferenceSource.inCloud => 'in_cloud',
        InferenceSource.mock => null,
      };
  String get label => switch (this) {
        InferenceSource.onDevice => 'On-device',
        InferenceSource.inCloud => 'Cloud',
        InferenceSource.mock => 'Mock',
      };
}

InferenceSource parseSource(String? s) => switch (s) {
      'on_device' => InferenceSource.onDevice,
      'in_cloud' => InferenceSource.inCloud,
      _ => InferenceSource.mock,
    };

/// Inference routing requested for a call.
enum InferenceMode { preferOnDevice, onlyOnDevice, onlyInCloud, preferInCloud }

extension InferenceModeWire on InferenceMode {
  String get wire => switch (this) {
        InferenceMode.preferOnDevice => 'prefer_on_device',
        InferenceMode.onlyOnDevice => 'only_on_device',
        InferenceMode.onlyInCloud => 'only_in_cloud',
        InferenceMode.preferInCloud => 'prefer_in_cloud',
      };
}

/// On-device model status (mirrors Firebase `OnDeviceModelStatus`).
enum ModelStatus { unavailable, downloadable, downloading, available, unsupported, unknown }

ModelStatus parseModelStatus(String? s) => switch (s) {
      'unavailable' => ModelStatus.unavailable,
      'downloadable' => ModelStatus.downloadable,
      'downloading' => ModelStatus.downloading,
      'available' => ModelStatus.available,
      'unsupported' => ModelStatus.unsupported,
      _ => ModelStatus.unknown,
    };

class DownloadProgress {
  final String state; // started | progress | completed | failed
  final int bytes;
  final String? error;
  const DownloadProgress(this.state, {this.bytes = 0, this.error});
}

class AiResult {
  final String text;
  final InferenceSource source;
  final int ms;
  const AiResult(this.text, this.source, this.ms);
}

class AiException implements Exception {
  /// Readable code: busy | quota | not_available | on_device_only_unavailable |
  /// app_check | invalid_request | network | firebase_not_ready | unknown
  final String code;
  final String message;
  const AiException(this.code, this.message);

  String get readable => switch (code) {
        'busy' => 'The on-device model is busy. Please try again in a moment.',
        'quota' => 'AI quota reached. Please try again shortly.',
        'not_available' || 'on_device_only_unavailable' =>
          'The on-device model is not available on this device (privacy mode forbids the cloud).',
        'app_check' => 'App Check failed — register this app/debug token in the Firebase console.',
        'network' => 'No connection to the AI service.',
        'firebase_not_ready' => 'Firebase is not configured on this device.',
        _ => message,
      };

  @override
  String toString() => 'AiException($code): $message';
}

/// Hybrid inference: on Android, native Firebase AI Logic (on-device Gemini
/// Nano with cloud fallback); elsewhere cloud only; or a deterministic mock.
abstract class HybridAi {
  String get name;

  /// Whether on-device inference can exist on this platform at all.
  bool get supportsOnDevice;

  Future<ModelStatus> status();

  /// Starts the on-device model download; progress on the stream.
  Stream<DownloadProgress> download();

  Future<AiResult> generate({
    required String system,
    required String prompt,
    required String schema,
    required InferenceMode mode,
  });
}
