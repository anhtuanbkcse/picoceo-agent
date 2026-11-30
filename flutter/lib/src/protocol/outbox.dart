import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:uuid/uuid.dart';

import 'api_client.dart';
import 'models.dart';
import 'store.dart';

typedef EventSender = Future<int> Function(List<AgentEvent> batch);

/// Persistent, idempotent event outbox.
///
/// * Every event gets a client uuid once, at enqueue time; retries resend the
///   same id so the server can dedupe (`POST /events` is idempotent by id).
/// * Events survive restarts (persisted in [KvStore]).
/// * Flushes in batches of ≤ 20 with exponential backoff on retryable errors.
class Outbox {
  static const storeKey = 'outbox.v1';
  static const maxBatch = 20;
  static const maxQueued = 500;

  final KvStore store;
  EventSender? sender;
  final Duration baseDelay;
  final Duration maxDelay;
  final _uuid = const Uuid();
  final _changes = StreamController<int>.broadcast();

  final List<AgentEvent> _queue = [];
  int failures = 0;
  DateTime? nextAttempt;
  String? lastError;
  bool _flushing = false;
  Timer? _timer;

  Outbox(this.store, {this.sender, this.baseDelay = const Duration(seconds: 2), this.maxDelay = const Duration(minutes: 2)}) {
    _load();
  }

  Stream<int> get changes => _changes.stream;
  int get pending => _queue.length;
  List<AgentEvent> get queued => List.unmodifiable(_queue);

  void _load() {
    final raw = store.getString(storeKey);
    if (raw == null) return;
    try {
      final list = jsonDecode(raw) as List;
      _queue.addAll(list.whereType<Map>().map((m) => AgentEvent.fromJson(m.cast<String, dynamic>())));
    } catch (_) {
      // Corrupt store: start empty rather than crash the kiosk.
    }
  }

  Future<void> _save() async {
    await store.setString(storeKey, jsonEncode(_queue.map((e) => e.toJson()).toList()));
    _changes.add(_queue.length);
  }

  /// Creates an event with a fresh uuid, persists it and schedules a flush.
  Future<AgentEvent> add({
    required String kind,
    required String session,
    required String text,
    Map<String, dynamic>? data,
    String? inference,
    String? id,
  }) async {
    final ev = AgentEvent(
      id: id ?? _uuid.v4(),
      kind: kind,
      session: session,
      text: text,
      data: data,
      at: nowRfc3339(),
      inference: inference,
    );
    if (_queue.any((e) => e.id == ev.id)) return ev; // idempotent enqueue
    _queue.add(ev);
    while (_queue.length > maxQueued) {
      _queue.removeAt(0);
    }
    await _save();
    unawaited(flush());
    return ev;
  }

  Duration backoff(int n) {
    final ms = baseDelay.inMilliseconds * pow(2, max(0, n - 1));
    return Duration(milliseconds: min(ms.toInt(), maxDelay.inMilliseconds));
  }

  /// Sends queued events. Returns true when the queue is empty afterwards.
  Future<bool> flush({bool force = false}) async {
    final s = sender;
    if (s == null || _queue.isEmpty) return _queue.isEmpty;
    if (_flushing) return false;
    if (!force && nextAttempt != null && DateTime.now().isBefore(nextAttempt!)) return false;
    _flushing = true;
    try {
      while (_queue.isNotEmpty) {
        final batch = _queue.take(maxBatch).toList();
        try {
          await s(batch);
        } on ApiException catch (e) {
          if (e.retryable || e.status == 401 || e.status == 403 || e.status == 410) {
            _scheduleRetry(e.readable);
            return false;
          }
          // Permanent rejection (400/422…): drop the batch so it cannot block the queue.
          lastError = 'Dropped ${batch.length} event(s): ${e.readable}';
        } catch (e) {
          _scheduleRetry(e.toString());
          return false;
        }
        final ids = batch.map((e) => e.id).toSet();
        _queue.removeWhere((e) => ids.contains(e.id));
        failures = 0;
        nextAttempt = null;
        await _save();
      }
      lastError = null;
      return true;
    } finally {
      _flushing = false;
    }
  }

  void _scheduleRetry(String err) {
    failures++;
    lastError = err;
    final d = backoff(failures);
    nextAttempt = DateTime.now().add(d);
    _timer?.cancel();
    _timer = Timer(d, () => unawaited(flush()));
    _changes.add(_queue.length);
  }

  Future<void> clear() async {
    _queue.clear();
    failures = 0;
    nextAttempt = null;
    _timer?.cancel();
    await _save();
  }

  void dispose() {
    _timer?.cancel();
    _changes.close();
  }
}
