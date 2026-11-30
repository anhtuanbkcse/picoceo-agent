import 'package:flutter_test/flutter_test.dart';
import 'package:picoceo_agent/src/ai/json_repair.dart';

void main() {
  group('parseModelJson', () {
    test('plain JSON', () {
      expect(parseModelJson('{"reply":"hi","intent":"smalltalk"}'), {'reply': 'hi', 'intent': 'smalltalk'});
    });
    test('markdown fence and prose', () {
      final j = parseModelJson('Sure! Here you go:\n```json\n{"reply": "ok", "intent": "answer"}\n```\nThanks');
      expect(j?['reply'], 'ok');
    });
    test('trailing commas and smart quotes', () {
      final j = parseModelJson('{“reply”: “hello”, "cart": [{"name":"Pho Bo","qty":2,},],}');
      expect(j?['reply'], 'hello');
      expect((j?['cart'] as List).first['qty'], 2);
    });
    test('truncated output is closed', () {
      final j = parseModelJson('{"reply":"We open at 7","intent":"answer","lead":{"name":"An');
      expect(j?['reply'], 'We open at 7');
      expect(j?['intent'], 'answer');
    });
    test('dangling key is dropped', () {
      final j = parseModelJson('{"reply":"ok","intent":"ordering","cart":[],"tab');
      expect(j?['reply'], 'ok');
      expect(j?['cart'], isEmpty);
    });
    test('Python literals', () {
      expect(parseModelJson('{"a": True, "b": None, "c": [False]}'), {
        'a': true,
        'b': null,
        'c': [false]
      });
    });
    test('garbage returns null', () {
      expect(parseModelJson('no json here'), isNull);
      expect(parseModelJson(''), isNull);
    });
  });

  group('ReceptionTurn', () {
    test('valid lead', () {
      final t = ReceptionTurn.fromModel(
          parseModelJson('{"reply":"Thanks","intent":"lead","lead":{"name":"An","contact":"an@x.com","need":"quote"}}'), '');
      expect(t.intent, 'lead');
      expect(t.lead, {'name': 'An', 'contact': 'an@x.com', 'need': 'quote'});
    });
    test('unknown intent → answer; lead intent without lead → answer', () {
      expect(ReceptionTurn.fromModel({'reply': 'x', 'intent': 'dance'}, '').intent, 'answer');
      expect(ReceptionTurn.fromModel({'reply': 'x', 'intent': 'lead'}, '').intent, 'answer');
    });
    test('non-JSON prose becomes the reply', () {
      final t = ReceptionTurn.fromModel(null, 'We open at 7am.');
      expect(t.reply, 'We open at 7am.');
      expect(t.intent, 'answer');
    });
    test('nothing usable → handoff', () {
      expect(ReceptionTurn.fromModel(null, '{broken').intent, 'handoff');
    });
    test('empty reply on handoff gets the holding line', () {
      expect(ReceptionTurn.fromModel({'intent': 'handoff'}, '').reply, contains('check with the team'));
    });
  });

  group('OrdersTurn', () {
    test('parses cart with string qty and string items', () {
      final t = OrdersTurn.fromModel({
        'reply': 'Added',
        'intent': 'ordering',
        'cart': [
          {'name': 'Pho Bo', 'qty': '2', 'notes': 'no onion'},
          'Iced Coffee',
          {'name': '', 'qty': 1},
        ],
        'table': 5,
      }, '');
      expect(t.cart, [const CartLine('Pho Bo', 2, 'no onion'), const CartLine('Iced Coffee', 1)]);
      expect(t.table, '5');
      expect(t.cartPresent, isTrue);
    });
    test('missing cart is flagged; unknown intent → ordering', () {
      expect(OrdersTurn.fromModel({'reply': 'Sure', 'intent': 'question'}, '').cartPresent, isFalse);
      expect(OrdersTurn.fromModel({'reply': 'x', 'intent': 'weird', 'cart': []}, '').intent, 'ordering');
    });
  });
}
