// Firebase project `pico-ceo` (same project as flutter_app/).
//
// Android: Firebase app "PICOCEO Agent" (com.picoceo.agent), with the signing key's
// SHA-1/SHA-256 registered. Web: "PicoCEO Web". iOS is not registered yet.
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
    apiKey: 'AIzaSyCbA6xhocvjM5N8Pu3W4GdlmedhkTzY3-g',
    appId: '1:614444111760:web:79b93f0a697e88c5c7c515',
    messagingSenderId: '614444111760',
    projectId: 'pico-ceo',
    storageBucket: 'pico-ceo.firebasestorage.app',
  );

  static const FirebaseOptions android = FirebaseOptions(
    apiKey: 'AIzaSyAqAySUQYyxS1SlvViJdJ0jCN9ZowghzII',
    appId: '1:614444111760:android:f45334d3ed202f4dc7c515',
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
