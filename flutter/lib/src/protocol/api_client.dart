import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'models.dart';

class ApiException implements Exception {
  final int status;
  final String message;
  ApiException(this.status, this.message);

  /// Retrying makes sense for network failures, 5xx and 429.
  bool get retryable => status == 0 || status == 429 || status >= 500;

  String get readable => switch (status) {
        0 => 'Network unavailable: $message',
        401 => 'The pairing code is invalid or expired. Ask the owner for a new one.',
        409 => 'This pairing code was already used. Ask the owner for a new one.',
        410 => 'This agent was deleted in the PicoCEO console.',
        503 => 'The company is not running right now. Try again in a minute.',
        _ => 'Server error $status: $message',
      };

  @override
  String toString() => 'ApiException($status, $message)';
}

class ClaimResult {
  final String deviceToken;
  final AgentConfig agent;
  ClaimResult(this.deviceToken, this.agent);
}

class InboxPage {
  final List<InboxItem> items;
  final int seq;
  InboxPage(this.items, this.seq);
}

/// HTTP client for the control plane `/api/agent/v1/*`.
class AgentApi {
  final String api; // origin
  final http.Client _http;
  final Duration timeout;
  String? deviceToken;

  AgentApi(this.api, {http.Client? client, this.deviceToken, this.timeout = const Duration(seconds: 15)})
      : _http = client ?? http.Client();

  Uri _u(String path, [Map<String, String>? q]) => Uri.parse('$api/api/agent/v1/$path').replace(queryParameters: q);

  Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        if (deviceToken != null) 'Authorization': 'Bearer $deviceToken',
      };

  Future<Map<String, dynamic>> _send(Future<http.Response> Function() f) async {
    http.Response r;
    try {
      r = await f().timeout(timeout);
    } on TimeoutException {
      throw ApiException(0, 'timeout');
    } catch (e) {
      throw ApiException(0, e.toString());
    }
    if (r.statusCode < 200 || r.statusCode >= 300) {
      var msg = r.body;
      try {
        final j = jsonDecode(r.body);
        if (j is Map && j['error'] != null) msg = j['error'].toString();
      } catch (_) {}
      throw ApiException(r.statusCode, msg.length > 200 ? msg.substring(0, 200) : msg);
    }
    if (r.body.isEmpty) return {};
    final j = jsonDecode(r.body);
    return j is Map<String, dynamic> ? j : {'value': j};
  }

  Future<ClaimResult> claim(String pairToken, {required String deviceName, required String platform}) async {
    final j = await _send(() => _http.post(_u('claim'),
        headers: _headers,
        body: jsonEncode({'pair_token': pairToken, 'device_name': deviceName, 'platform': platform})));
    final tok = j['device_token']?.toString();
    final agent = j['agent'];
    if (tok == null || agent is! Map) throw ApiException(500, 'malformed claim response');
    deviceToken = tok;
    return ClaimResult(tok, AgentConfig.fromJson(agent.cast<String, dynamic>()));
  }

  Future<AgentConfig> config() async {
    final j = await _send(() => _http.get(_u('config'), headers: _headers));
    return AgentConfig.fromJson(j);
  }

  /// Posts ≤ 20 events. Returns the number accepted.
  Future<int> postEvents(List<AgentEvent> events) async {
    assert(events.length <= 20);
    final j = await _send(() => _http.post(_u('events'),
        headers: _headers, body: jsonEncode({'events': events.map((e) => e.toJson()).toList()})));
    return (j['accepted'] as num?)?.toInt() ?? events.length;
  }

  Future<InboxPage> inbox({required int after, required bool onDevice}) async {
    final j = await _send(() => _http.get(
        _u('inbox', {'after': '$after', 'on_device': onDevice ? '1' : '0'}),
        headers: _headers));
    final items = (j['items'] as List? ?? const [])
        .whereType<Map>()
        .map((m) => InboxItem.fromJson(m.cast<String, dynamic>()))
        .toList();
    final seq = (j['seq'] as num?)?.toInt() ??
        items.fold<int>(after, (a, b) => b.seq > a ? b.seq : a);
    return InboxPage(items, seq);
  }
}
