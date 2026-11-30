import 'package:flutter_test/flutter_test.dart';
import 'package:picoceo_agent/src/agent/turns.dart';
import 'package:picoceo_agent/src/ai/hybrid_ai.dart';
import 'package:picoceo_agent/src/ai/json_repair.dart';
import 'package:picoceo_agent/src/ai/mock_ai.dart';
import 'package:picoceo_agent/src/orders/cart.dart';
import 'package:picoceo_agent/src/protocol/demo_configs.dart';

void main() {
  final menu = demoRestaurantOrders.menu;

  group('validateCart', () {
    test('rejects items not on the menu', () {
      final v = validateCart([const CartLine('Pizza', 1), const CartLine('Pho Bo', 2)], menu);
      expect(v.lines, [const CartLine('Pho Bo', 2)]);
      expect(v.rejected, ['Pizza']);
    });

    test('canonicalises names (case, plural, diacritics, unique partial)', () {
      final v = validateCart([
        const CartLine('pho bo', 1),
        const CartLine('Iced Coffees', 2),
        const CartLine('Phở Bò', 1),
        const CartLine('lime', 1),
      ], menu);
      expect(v.rejected, isEmpty);
      expect(v.lines, [const CartLine('Pho Bo', 2), const CartLine('Iced Coffee', 2), const CartLine('Lime Juice', 1)]);
    });

    test('ambiguous partial names are rejected', () {
      // "Banh Mi" matches both "Banh Mi Thit" and "Tofu Banh Mi".
      expect(validateCart([const CartLine('Banh Mi', 1)], menu).rejected, ['Banh Mi']);
    });

    test('merges duplicates, keeps distinct notes, drops qty ≤ 0, clamps qty', () {
      final v = validateCart([
        const CartLine('Pho Bo', 1),
        const CartLine('Pho Bo', 1, 'no onion'),
        const CartLine('Pho Bo', 2),
        const CartLine('Bun Cha', 0),
        const CartLine('Lime Juice', 999),
      ], menu);
      expect(v.lines, [
        const CartLine('Pho Bo', 3),
        const CartLine('Pho Bo', 1, 'no onion'),
        const CartLine('Lime Juice', kMaxQtyPerLine),
      ]);
    });
  });

  group('prices', () {
    test('parsePrice handles VND grouping and decimals', () {
      expect(parsePrice('65,000 VND'), 65000);
      expect(parsePrice(r'$4.50'), 4.5);
      expect(parsePrice('4,50 €'), 4.5);
      expect(parsePrice('free'), isNull);
    });

    test('cartTotal uses the menu currency format', () {
      expect(cartTotal([const CartLine('Pho Bo', 2), const CartLine('Iced Coffee', 1)], menu), '155,000 VND');
      expect(cartTotal(const [], menu), isNull);
    });
  });

  group('orders turn with MockAi (end to end, no Firebase)', () {
    final ai = MockAi(latency: Duration.zero);

    test('adds menu items, rejects off-menu requests, confirms', () async {
      var out = await runOrdersTurn(ai, demoRestaurantOrders, const [], 'Two Pho Bo and one Iced Coffee, table 5',
          InferenceMode.preferOnDevice,
          cart: const [], table: '');
      expect(out.cart.lines, [const CartLine('Pho Bo', 2), const CartLine('Iced Coffee', 1)]);
      expect(out.turn.table, '5');
      expect(out.meta.source, InferenceSource.mock);

      out = await runOrdersTurn(ai, demoRestaurantOrders, const [], 'Can I have a pizza?', InferenceMode.preferOnDevice,
          cart: out.cart.lines, table: '5');
      expect(out.cart.lines.length, 2);
      expect(out.turn.reply, contains('not on our menu'));

      out = await runOrdersTurn(ai, demoRestaurantOrders, const [], "That's all", InferenceMode.preferOnDevice,
          cart: out.cart.lines, table: '5');
      expect(out.turn.intent, 'confirm');
    });

    test('reception mock answers from knowledge, captures leads, hands off', () async {
      var r = await runReceptionTurn(ai, demoCafeReception, const [], 'What are your opening hours?', InferenceMode.preferOnDevice);
      expect(r.turn.intent, 'answer');
      expect(r.turn.reply, contains('Opening hours'));

      r = await runReceptionTurn(ai, demoCafeReception, const [],
          'I want to book a private event, my name is Lan Tran, lan@example.com', InferenceMode.preferOnDevice);
      expect(r.turn.intent, 'lead');
      expect(r.turn.lead?['contact'], 'lan@example.com');

      r = await runReceptionTurn(ai, demoCafeReception, const [], 'Is the CEO a vegetarian?', InferenceMode.preferOnDevice);
      expect(r.turn.intent, 'handoff');
    });

    test('AI failure degrades to a handoff with an error badge', () async {
      final r = await runReceptionTurn(_FailingAi(), demoCafeReception, const [], 'hi', InferenceMode.onlyOnDevice);
      expect(r.turn.intent, 'handoff');
      expect(r.meta.error, isNotNull);
    });
  });
}

class _FailingAi extends MockAi {
  @override
  Future<AiResult> generate({required String system, required String prompt, required String schema, required InferenceMode mode}) =>
      Future.error(const AiException('on_device_only_unavailable', 'no model'));
}
