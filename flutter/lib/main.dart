import 'dart:async';

import 'package:firebase_app_check/firebase_app_check.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import 'firebase_options.dart';
import 'src/app_state.dart';
import 'src/protocol/store.dart';
import 'src/ui/home.dart';
import 'src/ui/widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Firebase is optional: if it fails, the app still runs with the mock AI.
  var firebaseReady = false;
  String? firebaseError;
  try {
    await Firebase.initializeApp(options: DefaultFirebaseOptions.currentPlatform).timeout(const Duration(seconds: 10));
    firebaseReady = true;
    // Android installs App Check natively (HybridAiPlugin) before the first AI
    // call. iOS uses App Attest (debug provider in debug builds). Web needs a
    // reCAPTCHA key, so it is left to the owner.
    if (!kIsWeb && defaultTargetPlatform == TargetPlatform.iOS) {
      unawaited(FirebaseAppCheck.instance
          .activate(providerApple: kDebugMode ? const AppleDebugProvider() : const AppleAppAttestWithDeviceCheckFallbackProvider())
          .catchError((Object e) => debugPrint('App Check activation failed: $e')));
    }
  } catch (e) {
    firebaseError = e.toString().split('\n').first;
    debugPrint('Firebase init failed: $e');
  }

  final isAndroid = !kIsWeb && defaultTargetPlatform == TargetPlatform.android;
  final platform = kIsWeb ? 'web' : (isAndroid ? 'android' : 'ios');
  final state = AppState(
    store: await PrefsStore.open(),
    firebaseReady: firebaseReady,
    firebaseError: firebaseError,
    isAndroid: isAndroid,
    platform: platform,
  );
  runApp(PicoAgentApp(state: state));
}

class PicoAgentApp extends StatelessWidget {
  final AppState state;
  const PicoAgentApp({super.key, required this.state});

  static ThemeData _theme(Brightness b) {
    final scheme = ColorScheme.fromSeed(seedColor: const Color(0xFF3D5AFE), brightness: b);
    final base = ThemeData(colorScheme: scheme, useMaterial3: true);
    return base.copyWith(
      // Kiosk-friendly: larger type everywhere.
      textTheme: Typography.englishLike2021.merge(base.textTheme).apply(fontSizeFactor: 1.1),
      visualDensity: VisualDensity.comfortable,
      cardTheme: const CardThemeData(margin: EdgeInsets.symmetric(vertical: 6)),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AppScope(
      state: state,
      child: MaterialApp(
        title: 'PICOCEO Agent',
        debugShowCheckedModeBanner: false,
        theme: _theme(Brightness.light),
        darkTheme: _theme(Brightness.dark),
        themeMode: ThemeMode.system,
        home: const AgentHome(),
      ),
    );
  }
}
