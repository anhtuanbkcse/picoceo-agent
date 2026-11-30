import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import 'ai/android_hybrid_ai.dart';
import 'ai/cloud_hybrid_ai.dart';
import 'ai/hybrid_ai.dart';
import 'ai/mock_ai.dart';
import 'protocol/api_client.dart';
import 'protocol/demo_configs.dart';
import 'protocol/models.dart';
import 'protocol/outbox.dart';
import 'protocol/pairing.dart';
import 'protocol/store.dart';

/// A locally shown record of what the agent reported to the company.
class ActivityEntry {
  final AgentEvent event;
  final bool demo;
  ActivityEntry(this.event, this.demo);
}

class AppState extends ChangeNotifier {
  static const _kApi = 'pair.api';
  static const _kToken = 'pair.token';
  static const _kConfig = 'pair.config';
  static const _kCursor = 'inbox.cursor';
  static const _kUseMock = 'settings.useMock';
  static const _kDemo = 'settings.demo';
  static const _kDeviceName = 'settings.deviceName';

  final KvStore store;
  final bool firebaseReady;
  final String? firebaseError;
  final bool isAndroid;
  final String platform; // "android" | "ios" | "web"

  late final Outbox outbox;
  AgentApi? _api;
  AgentConfig? _paired;
  int _cursor = 0;
  bool useMock = false;
  int demoIndex = 0;
  String deviceName = 'Agent device';

  bool online = false;
  String? lastNetworkError;
  ModelStatus modelStatus = ModelStatus.unknown;
  DownloadProgress? download;
  StreamSubscription<DownloadProgress>? _dlSub;

  final List<ActivityEntry> activity = [];
  final List<InboxItem> tasks = []; // proactive instructions (banners)
  final Set<String> openHandoffs = {};
  final _replies = StreamController<InboxItem>.broadcast();
  Timer? _pollTimer;
  bool _polling = false;

  late HybridAi _realAi;
  final MockAi _mockAi = MockAi();

  AppState({
    required this.store,
    required this.firebaseReady,
    this.firebaseError,
    required this.isAndroid,
    required this.platform,
    HybridAi? realAi,
  }) {
    _realAi = realAi ?? (isAndroid ? AndroidHybridAi() : CloudHybridAi());
    outbox = Outbox(store);
    outbox.changes.listen((_) => notifyListeners());
    _load();
  }

  // ------------------------------------------------------------------ state

  bool get paired => _paired != null && _api != null;
  bool get demoMode => !paired;
  AgentConfig get config => _paired ?? demoConfigs[demoIndex.clamp(0, demoConfigs.length - 1)];
  String? get apiOrigin => _api?.api;
  Stream<InboxItem> get replies => _replies.stream;

  /// Mock is forced when Firebase could not start.
  bool get mockForced => !firebaseReady;
  HybridAi get ai => (useMock || mockForced) ? _mockAi : _realAi;
  bool get usingMock => ai is MockAi;

  InferenceMode get inferenceMode =>
      config.onDeviceOnly ? InferenceMode.onlyOnDevice : InferenceMode.preferOnDevice;

  bool get hasOnDeviceModel => !usingMock && ai.supportsOnDevice && modelStatus == ModelStatus.available;

  void _load() {
    useMock = store.getString(_kUseMock) == '1';
    demoIndex = int.tryParse(store.getString(_kDemo) ?? '') ?? 0;
    deviceName = store.getString(_kDeviceName) ?? deviceName;
    _cursor = int.tryParse(store.getString(_kCursor) ?? '') ?? 0;
    final api = store.getString(_kApi), tok = store.getString(_kToken), cfg = store.getString(_kConfig);
    if (api != null && tok != null && cfg != null) {
      try {
        _paired = AgentConfig.fromJson(jsonDecode(cfg) as Map<String, dynamic>);
        _attach(AgentApi(api, deviceToken: tok));
      } catch (_) {
        _paired = null;
      }
    }
  }

  void _attach(AgentApi api) {
    _api = api;
    outbox.sender = (batch) async {
      try {
        final n = await api.postEvents(batch);
        _markOnline(true);
        return n;
      } on ApiException catch (e) {
        if (e.status == 0) _markOnline(false, e.readable);
        rethrow;
      }
    };
  }

  void _markOnline(bool v, [String? err]) {
    if (online == v && err == lastNetworkError) return;
    online = v;
    lastNetworkError = v ? null : err;
    notifyListeners();
  }

  /// Called once after the first frame.
  Future<void> start() async {
    unawaited(refreshModelStatus());
    if (paired) {
      unawaited(refreshConfig());
      unawaited(outbox.flush(force: true));
    }
    _schedulePoll(immediate: true);
  }

  // ---------------------------------------------------------------- pairing

  Future<void> pair(String input, {String? apiOverride}) async {
    final info = parsePairing(input);
    if (info == null) throw ApiException(400, 'That is not a PicoCEO pairing link or code.');
    final api = normalizeOrigin(apiOverride) ?? info.api;
    if (api == null) {
      throw ApiException(400, 'The pairing code has no server address. Paste the full link or enter the server URL.');
    }
    final client = AgentApi(api);
    final res = await client.claim(info.token, deviceName: deviceName, platform: platform);
    await store.setString(_kApi, api);
    await store.setString(_kToken, res.deviceToken);
    await store.setString(_kConfig, jsonEncode(res.agent.toJson()));
    await store.setString(_kCursor, '0');
    _cursor = 0;
    _paired = res.agent;
    _attach(client);
    activity.clear();
    tasks.clear();
    openHandoffs.clear();
    _markOnline(true);
    notifyListeners();
    _schedulePoll(immediate: true);
  }

  Future<void> unpair() async {
    for (final k in [_kApi, _kToken, _kConfig, _kCursor]) {
      await store.remove(k);
    }
    await outbox.clear();
    outbox.sender = null;
    _api = null;
    _paired = null;
    _cursor = 0;
    activity.clear();
    tasks.clear();
    openHandoffs.clear();
    online = false;
    _pollTimer?.cancel();
    notifyListeners();
  }

  Future<void> refreshConfig() async {
    final api = _api;
    if (api == null) return;
    try {
      final cfg = await api.config();
      _paired = cfg;
      await store.setString(_kConfig, jsonEncode(cfg.toJson()));
      _markOnline(true);
      notifyListeners();
    } on ApiException catch (e) {
      _markOnline(e.status != 0, e.readable);
      if (e.status == 401 || e.status == 410) {
        lastNetworkError = e.readable;
        notifyListeners();
      }
    }
  }

  // --------------------------------------------------------------- settings

  Future<void> setUseMock(bool v) async {
    useMock = v;
    await store.setString(_kUseMock, v ? '1' : '0');
    notifyListeners();
    unawaited(refreshModelStatus());
  }

  Future<void> setDemo(int i) async {
    demoIndex = i;
    await store.setString(_kDemo, '$i');
    activity.clear();
    notifyListeners();
  }

  Future<void> setDeviceName(String v) async {
    deviceName = v.trim().isEmpty ? 'Agent device' : v.trim();
    await store.setString(_kDeviceName, deviceName);
    notifyListeners();
  }

  // ---------------------------------------------------------- on-device model

  Future<void> refreshModelStatus() async {
    modelStatus = usingMock ? ModelStatus.unsupported : await ai.status();
    notifyListeners();
  }

  void startDownload() {
    _dlSub?.cancel();
    download = const DownloadProgress('started');
    notifyListeners();
    _dlSub = ai.download().listen((p) {
      download = p;
      if (p.state == 'completed') modelStatus = ModelStatus.available;
      notifyListeners();
    }, onError: (Object e) {
      download = DownloadProgress('failed', error: e is AiException ? e.readable : e.toString());
      notifyListeners();
    }, onDone: () => unawaited(refreshModelStatus()));
  }

  // ----------------------------------------------------------------- events

  /// Reports an event to the company (queued in the persistent outbox), or
  /// only logs it locally in demo mode.
  Future<AgentEvent> report({
    required String kind,
    required String session,
    required String text,
    Map<String, dynamic>? data,
    InferenceSource? source,
  }) async {
    AgentEvent ev;
    if (paired) {
      ev = await outbox.add(kind: kind, session: session, text: text, data: data, inference: source?.wire);
    } else {
      ev = AgentEvent(
          id: const Uuid().v4(), kind: kind, session: session, text: text, data: data, at: nowRfc3339(), inference: source?.wire);
    }
    activity.insert(0, ActivityEntry(ev, !paired));
    if (activity.length > 50) activity.removeLast();
    if (kind == 'handoff') {
      openHandoffs.add(session);
      _schedulePoll(immediate: false);
      if (!paired) _demoReply(session, data?['question']?.toString() ?? text);
    }
    notifyListeners();
    return ev;
  }

  void _demoReply(String session, String question) {
    Timer(const Duration(seconds: 5), () {
      if (!openHandoffs.contains(session) || paired) return;
      openHandoffs.remove(session);
      _replies.add(InboxItem(
        seq: 0,
        kind: 'reply',
        session: session,
        text: 'This is the team (demo): thanks for waiting! Someone will be with you in a minute.',
        at: nowRfc3339(),
      ));
      notifyListeners();
    });
  }

  void closeHandoff(String session) {
    openHandoffs.remove(session);
    notifyListeners();
  }

  void dismissTask(InboxItem t) {
    tasks.remove(t);
    notifyListeners();
  }

  // ------------------------------------------------------------------ inbox

  Duration get pollInterval => openHandoffs.isNotEmpty ? const Duration(seconds: 4) : const Duration(seconds: 30);

  void _schedulePoll({required bool immediate}) {
    _pollTimer?.cancel();
    if (!paired) return;
    _pollTimer = Timer(immediate ? Duration.zero : pollInterval, () async {
      await pollInbox();
      _schedulePoll(immediate: false);
    });
  }

  Future<void> pollInbox() async {
    final api = _api;
    if (api == null || _polling) return;
    _polling = true;
    try {
      final page = await api.inbox(after: _cursor, onDevice: hasOnDeviceModel);
      _markOnline(true);
      for (final it in page.items) {
        if (it.seq <= _cursor && _cursor != 0) continue;
        if (it.kind == 'reply') {
          if (it.session != null) openHandoffs.remove(it.session);
          _replies.add(it);
        } else if (it.kind == 'config') {
          // The company changed the agent (face, greeting, menu…): re-read it.
          unawaited(refreshConfig());
        } else {
          tasks.insert(0, it);
        }
      }
      if (page.seq > _cursor) {
        _cursor = page.seq;
        await store.setString(_kCursor, '$_cursor');
      }
      if (outbox.pending > 0) unawaited(outbox.flush());
      notifyListeners();
    } on ApiException catch (e) {
      _markOnline(e.status != 0 && e.status < 500, e.readable);
    } finally {
      _polling = false;
    }
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    _dlSub?.cancel();
    _replies.close();
    outbox.dispose();
    super.dispose();
  }
}
