import 'dart:async';
import 'dart:convert';

import 'hybrid_ai.dart';

/// Deterministic, rule-based stand-in for the model so the app can be demoed
/// without Firebase or network. It reads the same prompt the real model gets
/// (KNOWLEDGE / MENU / CURRENT CART / last "Customer:" line) and answers in the
/// shared JSON schema.
class MockAi implements HybridAi {
  final Duration latency;
  MockAi({this.latency = const Duration(milliseconds: 350)});

  @override
  String get name => 'Mock AI (offline demo)';

  @override
  bool get supportsOnDevice => false;

  @override
  Future<ModelStatus> status() async => ModelStatus.unsupported;

  @override
  Stream<DownloadProgress> download() => const Stream.empty();

  @override
  Future<AiResult> generate({
    required String system,
    required String prompt,
    required String schema,
    required InferenceMode mode,
  }) async {
    final sw = Stopwatch()..start();
    if (latency > Duration.zero) await Future<void>.delayed(latency);
    final out = schema.contains('"cart"') ? _orders(prompt) : _reception(prompt);
    return AiResult(jsonEncode(out), InferenceSource.mock, sw.elapsedMilliseconds);
  }

  static String _section(String prompt, String name) {
    final i = prompt.indexOf('$name:\n');
    if (i < 0) return '';
    final rest = prompt.substring(i + name.length + 2);
    final end = rest.indexOf('\n\n');
    return end < 0 ? rest : rest.substring(0, end);
  }

  static String _customer(String prompt) {
    final i = prompt.lastIndexOf('Customer: ');
    if (i < 0) return '';
    final rest = prompt.substring(i + 10);
    final nl = rest.indexOf('\n');
    return (nl < 0 ? rest : rest.substring(0, nl)).trim();
  }

  static final _greet = RegExp(r'^(hi|hello|hey|good (morning|afternoon|evening)|xin chao|chao)\b', caseSensitive: false);
  static final _email = RegExp(r'[\w.+-]+@[\w-]+\.[\w.]+');
  static final _phone = RegExp(r'\+?\d[\d \-]{7,}\d');
  static final _nameRe = RegExp(r"(?:my name is|i am|i'm|this is)\s+([A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)?)");
  static const _stop = {
    'what', 'when', 'where', 'which', 'with', 'your', 'have', 'there', 'about', 'does', 'this', 'that',
    'would', 'could', 'please', 'tell', 'like', 'want', 'know', 'from', 'here', 'they', 'them', 'much',
  };

  Map<String, dynamic> _reception(String prompt) {
    final text = _customer(prompt);
    final lower = text.toLowerCase();
    final knowledge = _section(prompt, 'KNOWLEDGE').split('\n').where((l) => l.trim().isNotEmpty).toList();

    final visitM = RegExp(r'(?:here to see|meeting with|appointment with|visit(?:ing)?)\s+([A-Z][a-zA-Z]+)').firstMatch(text);
    if (visitM != null) {
      final visitor = _nameRe.firstMatch(text)?.group(1) ?? 'Guest';
      final host = visitM.group(1)!;
      return {
        'reply': 'Thanks${visitor == 'Guest' ? '' : ', $visitor'}! I\'ve let $host know you\'re here. Please have a seat.',
        'intent': 'visit',
        'visit': {'visitor': visitor, 'host': host, 'purpose': 'Meeting'},
      };
    }

    final contact = _email.firstMatch(text)?.group(0) ?? _phone.firstMatch(text)?.group(0);
    if (contact != null || RegExp(r'\b(quote|book|reserve|call me|contact me|private event)\b').hasMatch(lower)) {
      final name = _nameRe.firstMatch(text)?.group(1);
      if (contact != null && name != null) {
        return {
          'reply': 'Thank you, $name. I\'ve passed your request to the team; they will contact you at $contact.',
          'intent': 'lead',
          'lead': {'name': name, 'contact': contact, 'need': text},
        };
      }
      return {
        'reply': 'I can arrange that. May I have your name and a phone number or email?',
        'intent': 'answer',
      };
    }

    if (_greet.hasMatch(text) && text.split(' ').length <= 4) {
      return {'reply': 'Hello! What can I do for you today?', 'intent': 'smalltalk'};
    }
    if (RegExp(r'\b(thanks|thank you|bye|goodbye)\b').hasMatch(lower)) {
      return {'reply': 'You\'re welcome! Have a lovely day.', 'intent': 'smalltalk'};
    }

    final words = RegExp(r'[a-z0-9\-]{3,}').allMatches(lower).map((m) => m.group(0)!).where((w) => !_stop.contains(w)).toSet();
    var best = '';
    var bestScore = 0;
    for (final line in knowledge) {
      final l = line.toLowerCase();
      var score = 0;
      for (final w in words) {
        if (l.contains(w)) score += w.length >= 5 ? 2 : 1;
      }
      if (score > bestScore) {
        bestScore = score;
        best = line.trim();
      }
    }
    if (bestScore >= 2) return {'reply': best, 'intent': 'answer'};
    return {'reply': 'Good question — let me check with the team and get right back to you.', 'intent': 'handoff'};
  }

  static const _numbers = {
    'a': 1, 'an': 1, 'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5, 'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10,
  };

  Map<String, dynamic> _orders(String prompt) {
    final text = _customer(prompt);
    final lower = text.toLowerCase();
    final menu = _section(prompt, 'MENU')
        .split('\n')
        .where((l) => l.startsWith('- '))
        .map((l) => l.substring(2).split(' — ').first.trim())
        .toList();
    var cart = <Map<String, dynamic>>[];
    final cartM = RegExp(r'CURRENT CART: (.*)').firstMatch(prompt);
    if (cartM != null) {
      try {
        cart = (jsonDecode(cartM.group(1)!) as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      } catch (_) {}
    }
    var table = RegExp(r'TABLE: (.*)').firstMatch(prompt)?.group(1)?.trim() ?? '';
    if (table == '""') table = '';
    final tm = RegExp(r'table\s*(?:number\s*)?(\d+)').firstMatch(lower);
    if (tm != null) table = tm.group(1)!;
    if (RegExp(r'\b(takeaway|take away|to go)\b').hasMatch(lower)) table = 'takeaway';

    if (RegExp(r"\b(that'?s all|that is all|that'?s it|confirm|place the order|done|nothing else)\b").hasMatch(lower)) {
      if (cart.isEmpty) {
        return {'reply': 'Your cart is empty — what would you like?', 'intent': 'question', 'cart': cart, 'table': table};
      }
      return {'reply': 'Great, please tap Confirm to send your order to the kitchen.', 'intent': 'confirm', 'cart': cart, 'table': table};
    }

    final removing = RegExp(r'\b(remove|cancel|no more|without|delete)\b').hasMatch(lower);
    final found = <String>[];
    for (final item in menu) {
      final n = item.toLowerCase();
      final idx = lower.indexOf(n);
      if (idx < 0) continue;
      found.add(item);
      final before = lower.substring(0, idx).trim().split(RegExp(r'\s+'));
      final w = before.isEmpty ? '' : before.last;
      final qty = int.tryParse(w) ?? _numbers[w] ?? 1;
      cart.removeWhere((c) => c['name'] == item && removing);
      if (!removing) {
        final existing = cart.where((c) => c['name'] == item).toList();
        if (existing.isNotEmpty) {
          existing.first['qty'] = (existing.first['qty'] as num).toInt() + qty;
        } else {
          final notes = RegExp(r'\b(no \w+|extra \w+|spicy|not spicy|less sugar|no ice)\b').firstMatch(lower)?.group(0) ?? '';
          cart.add({'name': item, 'qty': qty, 'notes': notes});
        }
      }
    }
    if (found.isNotEmpty) {
      final what = found.join(' and ');
      return {
        'reply': removing ? 'Removed $what. Anything else?' : 'Added $what. Anything else?',
        'intent': 'ordering',
        'cart': cart,
        'table': table,
      };
    }
    if (RegExp(r'\b(menu|what do you have|recommend)\b').hasMatch(lower)) {
      return {'reply': 'We have ${menu.take(4).join(', ')} and more — see the menu on screen.', 'intent': 'question', 'cart': cart, 'table': table};
    }
    if (RegExp(r'\b(want|like|order|have|get|give me|can i)\b').hasMatch(lower)) {
      return {'reply': 'Sorry, that is not on our menu. Can I get you something from the menu instead?', 'intent': 'question', 'cart': cart, 'table': table};
    }
    if (tm != null) {
      return {'reply': 'Table $table, noted. What would you like?', 'intent': 'ordering', 'cart': cart, 'table': table};
    }
    return {'reply': 'Let me check with the team on that.', 'intent': 'handoff', 'cart': cart, 'table': table};
  }
}
