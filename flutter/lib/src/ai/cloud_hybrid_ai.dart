import 'dart:async';
import 'dart:convert';

import 'package:firebase_ai/firebase_ai.dart' as fai;

import 'hybrid_ai.dart';

/// iOS / web / other: the Flutter `firebase_ai` package has no on-device
/// mode, so these platforms are cloud-only (labelled `in_cloud`).
class CloudHybridAi implements HybridAi {
  final String model;
  CloudHybridAi({this.model = 'gemini-3.5-flash-lite'});

  @override
  String get name => 'Firebase AI Logic (cloud)';

  @override
  bool get supportsOnDevice => false;

  @override
  Future<ModelStatus> status() async => ModelStatus.unsupported;

  @override
  Stream<DownloadProgress> download() =>
      Stream.value(const DownloadProgress('failed', error: 'On-device models are not supported on this platform.'));

  @override
  Future<AiResult> generate({
    required String system,
    required String prompt,
    required String schema,
    required InferenceMode mode,
  }) async {
    if (mode == InferenceMode.onlyOnDevice) {
      throw const AiException('on_device_only_unavailable',
          'Privacy mode is on-device only, and this platform has no on-device model.');
    }
    final sw = Stopwatch()..start();
    Map<String, Object?>? jsonSchema;
    try {
      jsonSchema = (jsonDecode(schema) as Map).cast<String, Object?>();
    } catch (_) {}
    try {
      final m = fai.FirebaseAI.googleAI(useLimitedUseAppCheckTokens: true).generativeModel(
        model: model,
        systemInstruction: fai.Content.system(system),
        generationConfig: fai.GenerationConfig(
          responseMimeType: 'application/json',
          responseJsonSchema: jsonSchema,
          temperature: 0.3,
          maxOutputTokens: 512,
        ),
      );
      final r = await m.generateContent([fai.Content.text(prompt)]).timeout(const Duration(seconds: 30));
      return AiResult(r.text ?? '', InferenceSource.inCloud, sw.elapsedMilliseconds);
    } on TimeoutException {
      throw const AiException('network', 'The cloud model did not answer in time.');
    } catch (e) {
      final s = e.toString();
      final code = s.contains('quota') || s.contains('429')
          ? 'quota'
          : s.toLowerCase().contains('app check') || s.contains('AppCheck')
              ? 'app_check'
              : s.contains('SocketException') || s.contains('ClientException')
                  ? 'network'
                  : 'unknown';
      throw AiException(code, s);
    }
  }
}
