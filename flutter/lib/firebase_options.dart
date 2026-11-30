// Firebase project `pico-ceo` (same project as flutter_app/).
//
// TODO(owner): register the Android app `com.picoceo.agent` (with its SHA-1 /
// SHA-256 and Play Integrity) and the iOS/web apps in the Firebase console,
// then replace the appId values below (or run `flutterfire configure`).
// The Android appId below currently belongs to `com.picoceo.app`.
import 'package:firebase_core/firebase_core.dart' show FirebaseOptions;
import 'package:flutter/foundation.dart' show defaultTargetPlatform, kIsWeb, TargetPlatform;

class DefaultFirebaseOptions {
  static FirebaseOptions get currentPlatform {
    if (kIsWeb) return web;
    switch (defaultTargetPlatform) {
      case TargetPlatform.android:
        return android;
      case TargetPlatform.iOS:
      case TargetPlatform.macOS:
        return ios;
      default:
        throw UnsupportedError('Firebase is not configured for $defaultTargetPlatform');
    }
  }

  static const FirebaseOptions web = FirebaseOptions(
    apiKey: 'AIzaSyAqAySUQYyxS1SlvViJdJ0jCN9ZowghzII',
    appId: '1:614444111760:web:abcdef',
    messagingSenderId: '614444111760',
    projectId: 'pico-ceo',
    storageBucket: 'pico-ceo.firebasestorage.app',
  );

  static const FirebaseOptions android = FirebaseOptions(
    apiKey: 'AIzaSyAqAySUQYyxS1SlvViJdJ0jCN9ZowghzII',
    appId: '1:614444111760:android:425a9095c489a89ac7c515',
    messagingSenderId: '614444111760',
    projectId: 'pico-ceo',
    storageBucket: 'pico-ceo.firebasestorage.app',
  );

  static const FirebaseOptions ios = FirebaseOptions(
    apiKey: 'AIzaSyAqAySUQYyxS1SlvViJdJ0jCN9ZowghzII',
    appId: '1:614444111760:ios:abcdef',
    messagingSenderId: '614444111760',
    projectId: 'pico-ceo',
    storageBucket: 'pico-ceo.firebasestorage.app',
    iosBundleId: 'com.picoceo.agent',
  );
}
