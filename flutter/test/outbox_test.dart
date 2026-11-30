import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:picoceo_agent/src/protocol/api_client.dart';
import 'package:picoceo_agent/src/protocol/models.dart';
import 'package:picoceo_agent/src/protocol/outbox.dart';
import 'package:picoceo_agent/src/protocol/store.dart';

void main() {
  test('events are persisted and survive a restart', () async {
    final store = MemoryStore();
    final a = Outbox(store);
    final e1 = await a.add(kind: 'lead', session: 's1', text: 'Lead', data: {'name': 'An', 'contact': 'x', 'need': 'y'});
    await a.add(kind: 'note', session: 's1', text: 'Note');
    expect(a.pending, 2);

    final b = Outbox(store); // "restart"
    expect(b.pending, 2);
    expect(b.queued.first.id, e1.id);
    expect(b.queued.first.data?['name'], 'An');
    expect(b.queued.first.at, isNotEmpty);
  });

  test('retries resend the same ids (idempotent) until accepted', () async {
    final store = MemoryStore();
    final seen = <List<String>>[];
    var fail = 2;
    final o = Outbox(store, baseDelay: Duration.zero, maxDelay: Duration.zero);
    o.sender = (batch) async {
      seen.add(batch.map((e) => e.id).toList());
      if (fail-- > 0) throw ApiException(503, 'down');
      return batch.length;
    };
    final ev = await o.add(kind: 'order', session: 's', text: 'Order');
    // add() triggers a flush that fails; force two more.
    await Future<void>.delayed(Duration.zero);
    expect(o.pending, 1);
    await o.flush(force: true);
    expect(o.pending, 1);
    expect(await o.flush(force: true), isTrue);
    expect(o.pending, 0);
    expect(seen.length, 3);
    expect(seen.every((ids) => ids.length == 1 && ids.single == ev.id), isTrue);
    expect(o.failures, 0);
  });

  test('re-adding an existing id does not duplicate', () async {
    final o = Outbox(MemoryStore());
    await o.add(kind: 'note', session: 's', text: 'a', id: 'fixed-id');
    await o.add(kind: 'note', session: 's', text: 'a', id: 'fixed-id');
    expect(o.pending, 1);
  });

  test('batches of at most 20, in order', () async {
    final o = Outbox(MemoryStore());
    for (var i = 0; i < 45; i++) {
      await o.add(kind: 'note', session: 's', text: 'n$i');
    }
    final sizes = <int>[];
    final texts = <String>[];
    o.sender = (b) async {
      sizes.add(b.length);
      texts.addAll(b.map((e) => e.text));
      return b.length;
    };
    expect(await o.flush(force: true), isTrue);
    expect(sizes, [20, 20, 5]);
    expect(texts.first, 'n0');
    expect(texts.last, 'n44');
  });

  test('permanent 400 drops the batch, 401 keeps it', () async {
    final o = Outbox(MemoryStore(), baseDelay: Duration.zero);
    await o.add(kind: 'note', session: 's', text: 'x');
    o.sender = (b) async => throw ApiException(401, 'revoked');
    expect(await o.flush(force: true), isFalse);
    expect(o.pending, 1);
    o.sender = (b) async => throw ApiException(400, 'bad');
    expect(await o.flush(force: true), isTrue);
    expect(o.pending, 0);
    expect(o.lastError, isNull);
  });

  test('backoff grows exponentially and is capped', () {
    final o = Outbox(MemoryStore(), baseDelay: const Duration(seconds: 2), maxDelay: const Duration(seconds: 30));
    expect(o.backoff(1), const Duration(seconds: 2));
    expect(o.backoff(2), const Duration(seconds: 4));
    expect(o.backoff(3), const Duration(seconds: 8));
    expect(o.backoff(10), const Duration(seconds: 30));
  });

  test('AgentApi posts events with bearer token and wire format', () async {
    late http.Request captured;
    final client = MockClient((req) async {
      captured = req;
      return http.Response(jsonEncode({'accepted': 1}), 200);
    });
    final api = AgentApi('https://cp.example', client: client, deviceToken: 'pca1.dev.abc');
    final n = await api.postEvents([
      const AgentEvent(id: 'u1', kind: 'order', session: 's', text: 't', at: '2026-11-30T00:00:00Z', inference: 'on_device'),
    ]);
    expect(n, 1);
    expect(captured.url.toString(), 'https://cp.example/api/agent/v1/events');
    expect(captured.headers['Authorization'], 'Bearer pca1.dev.abc');
    final body = jsonDecode(captured.body) as Map;
    expect(body['events'][0], {
      'id': 'u1',
      'kind': 'order',
      'session': 's',
      'text': 't',
      'at': '2026-11-30T00:00:00Z',
      'inference': 'on_device',
    });
  });

  test('AgentApi inbox sends cursor and on_device flag; claim maps errors', () async {
    final client = MockClient((req) async {
      if (req.url.path.endsWith('/inbox')) {
        expect(req.url.queryParameters, {'after': '7', 'on_device': '1'});
        return http.Response(
            jsonEncode({
              'items': [
                {'seq': 8, 'kind': 'reply', 'session': 's', 'text': 'Yes', 'at': 'x'}
              ],
              'seq': 8
            }),
            200);
      }
      return http.Response('{"error":"already claimed"}', 409);
    });
    final api = AgentApi('https://cp.example', client: client, deviceToken: 't');
    final page = await api.inbox(after: 7, onDevice: true);
    expect(page.seq, 8);
    expect(page.items.single.text, 'Yes');
    await expectLater(
      api.claim('pca1.x.y', deviceName: 'd', platform: 'android'),
      throwsA(isA<ApiException>().having((e) => e.status, 'status', 409).having((e) => e.retryable, 'retryable', false)),
    );
  });
}
