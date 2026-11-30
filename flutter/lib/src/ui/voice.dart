import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:speech_to_text/speech_to_text.dart';

import '../protocol/models.dart' show mouthTrack;

/// Voice in (speech_to_text) and voice out (flutter_tts). Every call is
/// guarded: kiosks must keep working with typing only.
class Voice extends ChangeNotifier {
  final SpeechToText _stt = SpeechToText();
  final FlutterTts _tts = FlutterTts();
  bool sttReady = false;
  bool listening = false;
  bool speaking = false;
  bool muted = false;
  String partial = '';
  String? error;
  String _lang = 'en-US';
  bool _disposed = false;

  /// Mouth openness (0..1) while speaking, for the face in voice mode.
  final ValueNotifier<double> mouth = ValueNotifier(0);
  Timer? _mouthTimer;
  List<double> _track = const [0];
  int _base = 0;
  final Stopwatch _since = Stopwatch();
  static const _msPerChar = 68;

  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  Future<void> init(String language) async {
    _lang = language;
    try {
      await _tts.setLanguage(language);
      await _tts.setSpeechRate(0.5);
      // speak() resolves when the audio ends, so voice mode can listen again.
      await _tts.awaitSpeakCompletion(true);
      // Android/iOS report each word: re-sync the mouth to it.
      _tts.setProgressHandler((text, start, end, word) {
        _base = start;
        _since
          ..reset()
          ..start();
      });
      _tts.setStartHandler(() {
        speaking = true;
        notifyListeners();
      });
      _tts.setCompletionHandler(() {
        speaking = false;
        notifyListeners();
      });
      _tts.setErrorHandler((_) {
        speaking = false;
        notifyListeners();
      });
    } catch (e) {
      debugPrint('TTS init failed: $e');
    }
  }

  Future<bool> _ensureStt() async {
    if (sttReady) return true;
    try {
      sttReady = await _stt.initialize(
        onError: (e) {
          error = e.errorMsg;
          listening = false;
          notifyListeners();
        },
        onStatus: (s) {
          if (s == 'done' || s == 'notListening') {
            listening = false;
            notifyListeners();
          }
        },
      );
    } catch (e) {
      error = 'Speech recognition unavailable';
      sttReady = false;
    }
    if (!sttReady) error ??= 'Speech recognition unavailable on this device';
    notifyListeners();
    return sttReady;
  }

  /// Listens once; [onFinal] receives the recognised utterance.
  Future<void> listen(void Function(String text) onFinal) async {
    if (!await _ensureStt()) return;
    await stopSpeaking();
    partial = '';
    error = null;
    listening = true;
    notifyListeners();
    try {
      await _stt.listen(
        listenOptions: SpeechListenOptions(
          partialResults: true,
          cancelOnError: true,
          localeId: _lang.replaceAll('-', '_'),
          listenFor: const Duration(seconds: 30),
          pauseFor: const Duration(seconds: 3),
        ),
        onResult: (r) {
          partial = r.recognizedWords;
          notifyListeners();
          if (r.finalResult) {
            listening = false;
            final t = r.recognizedWords.trim();
            partial = '';
            notifyListeners();
            if (t.isNotEmpty) onFinal(t);
          }
        },
      );
    } catch (e) {
      listening = false;
      error = e.toString();
      notifyListeners();
    }
  }

  Future<void> stopListening() async {
    try {
      await _stt.stop();
    } catch (_) {}
    listening = false;
    notifyListeners();
  }

  /// Speaks [text] and resolves when it has been said; the [mouth] moves
  /// along a vowel track, re-synced on each word the engine reports.
  Future<void> speak(String text) async {
    if (muted || text.trim().isEmpty) return;
    _startMouth(text);
    speaking = true;
    notifyListeners();
    try {
      await _tts.stop();
      await _tts.speak(text);
    } catch (e) {
      debugPrint('TTS failed: $e');
    } finally {
      _stopMouth();
      speaking = false;
      notifyListeners();
    }
  }

  void _startMouth(String text) {
    _mouthTimer?.cancel();
    _track = mouthTrack(text);
    _base = 0;
    _since
      ..reset()
      ..start();
    _mouthTimer = Timer.periodic(const Duration(milliseconds: 70), (_) {
      final i = (_base + _since.elapsedMilliseconds ~/ _msPerChar).clamp(0, _track.length - 1);
      mouth.value = _track[i];
    });
  }

  void _stopMouth() {
    _mouthTimer?.cancel();
    _mouthTimer = null;
    _since.stop();
    mouth.value = 0;
  }

  Future<void> stopSpeaking() async {
    _stopMouth();
    try {
      await _tts.stop();
    } catch (_) {}
    speaking = false;
  }

  void toggleMute() {
    muted = !muted;
    if (muted) unawaited(stopSpeaking());
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _stopMouth();
    unawaited(stopSpeaking());
    unawaited(stopListening());
    mouth.dispose();
    super.dispose();
  }
}
