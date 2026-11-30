import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:picoceo_agent/src/ai/prompts.dart';
import 'package:picoceo_agent/src/protocol/demo_configs.dart';
import 'package:picoceo_agent/src/protocol/models.dart';

void main() {
  group('estimate/truncate', () {
    test('estimateTokens is ~chars/4 for ASCII and heavier for non-ASCII', () {
      expect(estimateTokens(''), 0);
      expect(estimateTokens('abcd' * 100), 100);
      expect(estimateTokens('ă' * 10), greaterThan(estimateTokens('a' * 10)));
    });

    test('truncateToTokens keeps short text and cuts long text under budget', () {
      expect(truncateToTokens('hello world', 100), 'hello world');
      final long = List.generate(500, (i) => 'word$i').join(' ');
      final cut = truncateToTokens(long, 50);
      expect(estimateTokens(cut), lessThanOrEqualTo(50));
      expect(cut.endsWith('…'), isTrue);
      expect(long.startsWith(cut.substring(0, cut.length - 2).trim()), isTrue);
      expect(truncateToTokens(long, 0), '');
    });
  });

  group('reception prompt', () {
    test('contains persona, knowledge, history and the customer line', () {
      final p = buildReceptionPrompt(
          demoCafeReception, const [ChatTurn('agent', 'Hi there'), ChatTurn('customer', 'Hello')], 'When do you open?');
      expect(p.system, contains(demoCafeReception.name));
      expect(p.system, contains('handoff'));
      expect(p.prompt, contains('KNOWLEDGE:'));
      expect(p.prompt, contains('Opening hours'));
      expect(p.prompt, contains('You: Hi there'));
      expect(p.prompt, contains('Customer: When do you open?'));
      expect(jsonDecode(p.schema), isA<Map>());
      expect(p.estimatedTokens, lessThan(kPromptTokenBudget));
    });

    test('huge knowledge and long history are truncated under the budget', () {
      final cfg = AgentConfig.fromJson({
        ...demoCafeReception.toJson(),
        'knowledge': List.generate(3000, (i) => 'Fact number $i about the office.').join('\n'),
      });
      final history = List.generate(200, (i) => ChatTurn(i.isEven ? 'customer' : 'agent', 'message $i ' * 30));
      final p = buildReceptionPrompt(cfg, history, 'question ' * 2000);
      expect(p.estimatedTokens, lessThanOrEqualTo(kPromptTokenBudget));
      expect(p.prompt, contains('Fact number 0'));
      expect(p.prompt, isNot(contains('Fact number 2999')));
      // Most recent turns are kept, oldest dropped.
      expect(p.prompt, isNot(contains('message 0 ')));
    });
  });

  group('orders prompt', () {
    test('includes the menu, current cart and table', () {
      final p = buildOrdersPrompt(demoRestaurantOrders, const [], 'Two pho please', cart: [
        {'name': 'Iced Coffee', 'qty': 1, 'notes': ''}
      ], table: '5');
      expect(p.prompt, contains('MENU:'));
      expect(p.prompt, contains('- Pho Bo — 65,000 VND (Beef noodle soup)'));
      expect(p.prompt, contains('CURRENT CART: [{"name":"Iced Coffee","qty":1,"notes":""}]'));
      expect(p.prompt, contains('TABLE: 5'));
      expect(p.system, contains('copied exactly from the MENU'));
      final schema = jsonDecode(p.schema) as Map;
      expect((schema['required'] as List), containsAll(['reply', 'intent', 'cart', 'table']));
    });

    test('menu survives when knowledge is huge', () {
      final cfg = AgentConfig.fromJson({
        ...demoRestaurantOrders.toJson(),
        'knowledge': 'x ' * 20000,
      });
      final p = buildOrdersPrompt(cfg, const [], 'hi', cart: const []);
      expect(p.prompt, contains('Lime Juice'));
      expect(p.estimatedTokens, lessThanOrEqualTo(kPromptTokenBudget));
    });
  });
}
