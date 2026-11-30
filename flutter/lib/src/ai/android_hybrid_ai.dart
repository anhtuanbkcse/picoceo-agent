import 'dart:async';

import 'package:flutter/services.dart';

import 'hybrid_ai.dart';

/// Android: Firebase AI Logic hybrid inference implemented natively in Kotlin
/// (see android/app/src/main/kotlin/com/picoceo/agent/HybridAiPlugin.kt).
class AndroidHybridAi implements HybridAi {
  static const _ch = MethodChannel('picoceo/hybrid_ai');
  static const _dl = EventChannel('picoceo/hybrid_ai/download');

  @override
  String get name => 'Firebase AI Logic (hybrid, native)';

  @override
  bool get supportsOnDevice => true;

  @override
  Future<ModelStatus> status() async {
    try {
      final s = await _ch.invokeMethod<String>('status');
      return parseModelStatus(s);
    } on PlatformException {
      return ModelStatus.unknown;
    }
  }

  @override
  Stream<DownloadProgress> download() {
    return _dl.receiveBroadcastStream().map((e) {
      final m = (e as Map).cast<String, dynamic>();
      return DownloadProgress(
        (m['state'] ?? 'progress').toString(),
        bytes: (m['bytes'] as num?)?.toInt() ?? 0,
        error: m['error']?.toString(),
      );
    }).handleError((Object e) {
      throw AiException(e is PlatformException ? e.code : 'unknown', e.toString());
    });
  }

  @override
  Future<AiResult> generate({
    required String system,
    required String prompt,
    required String schema,
    required InferenceMode mode,
  }) async {
    try {
      final r = await _ch.invokeMapMethod<String, dynamic>('generate', {
        'system': system,
        'prompt': prompt,
        'schema': schema,
        'mode': mode.wire,
      });
      if (r == null) throw const AiException('unknown', 'empty response');
      return AiResult(
        (r['text'] ?? '').toString(),
        parseSource(r['source']?.toString()),
        (r['ms'] as num?)?.toInt() ?? 0,
      );
    } on PlatformException catch (e) {
      throw AiException(e.code, e.message ?? e.code);
    }
  }
}
