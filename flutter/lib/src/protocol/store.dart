import 'package:shared_preferences/shared_preferences.dart';

/// Tiny key/value abstraction so persistence is testable without plugins.
abstract class KvStore {
  String? getString(String key);
  Future<void> setString(String key, String value);
  Future<void> remove(String key);
}

class MemoryStore implements KvStore {
  final Map<String, String> data = {};
  @override
  String? getString(String key) => data[key];
  @override
  Future<void> setString(String key, String value) async => data[key] = value;
  @override
  Future<void> remove(String key) async => data.remove(key);
}

class PrefsStore implements KvStore {
  final SharedPreferences prefs;
  PrefsStore(this.prefs);
  static Future<PrefsStore> open() async => PrefsStore(await SharedPreferences.getInstance());
  @override
  String? getString(String key) => prefs.getString(key);
  @override
  Future<void> setString(String key, String value) => prefs.setString(key, value);
  @override
  Future<void> remove(String key) => prefs.remove(key);
}
