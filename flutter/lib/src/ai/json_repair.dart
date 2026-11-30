import 'dart:convert';

/// Best-effort extraction + repair of a JSON object from model text.
///
/// Handles: markdown fences, prose before/after the object, trailing commas,
/// smart quotes, Python-style True/False/None, and output cut off mid-object
/// (closes open strings/arrays/objects). Returns null when nothing usable.
Map<String, dynamic>? parseModelJson(String raw) {
  var s = raw.trim();
  if (s.isEmpty) return null;
  final direct = _tryDecode(s);
  if (direct != null) return direct;

  // Strip ``` fences.
  final fence = RegExp(r'```(?:json)?\s*([\s\S]*?)(?:```|$)').firstMatch(s);
  if (fence != null) s = fence.group(1)!.trim();

  final start = s.indexOf('{');
  if (start < 0) return null;
  s = s.substring(start);
  final end = _matchingBrace(s);
  if (end != null) s = s.substring(0, end + 1);

  s = s
      .replaceAll('“', '"')
      .replaceAll('”', '"')
      .replaceAll('‘', "'")
      .replaceAll('’', "'");
  final a = _tryDecode(s);
  if (a != null) return a;

  s = _repair(s);
  return _tryDecode(s);
}

Map<String, dynamic>? _tryDecode(String s) {
  try {
    final v = jsonDecode(s);
    if (v is Map<String, dynamic>) return v;
    if (v is Map) return v.cast<String, dynamic>();
  } catch (_) {}
  return null;
}

/// Index of the brace closing the object that starts at 0, or null if the
/// object is not closed (truncated output).
int? _matchingBrace(String s) {
  var depth = 0;
  var inStr = false;
  var esc = false;
  for (var i = 0; i < s.length; i++) {
    final c = s[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (c == '\\') {
        esc = true;
      } else if (c == '"') {
        inStr = false;
      }
      continue;
    }
    if (c == '"') {
      inStr = true;
    } else if (c == '{' || c == '[') {
      depth++;
    } else if (c == '}' || c == ']') {
      depth--;
      if (depth == 0) return i;
    }
  }
  return null;
}

String _repair(String s) {
  // Python literals outside strings + trailing commas, then close what is open.
  final out = StringBuffer();
  final stack = <String>[];
  var inStr = false;
  var esc = false;
  for (var i = 0; i < s.length; i++) {
    final c = s[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (c == '\\') {
        esc = true;
      } else if (c == '"') {
        inStr = false;
      } else if (c == '\n') {
        out.write('\\n');
        continue;
      }
      out.write(c);
      continue;
    }
    if (c == '"') {
      inStr = true;
    } else if (c == '{') {
      stack.add('}');
    } else if (c == '[') {
      stack.add(']');
    } else if (c == '}' || c == ']') {
      if (stack.isNotEmpty) stack.removeLast();
    }
    out.write(c);
  }
  var r = out.toString();
  if (inStr) r += '"';
  // Drop a dangling key or colon left by truncation: `, "ke` / `"key":`
  r = r.replaceAll(RegExp(r',\s*"[^"]*"\s*:?\s*$'), '');
  r = r.replaceAll(RegExp(r':\s*$'), ': null');
  r = r.replaceAll(RegExp(r',\s*$'), '');
  for (final closer in stack.reversed) {
    r += closer;
  }
  r = r.replaceAllMapped(RegExp(r',\s*([}\]])'), (m) => m.group(1)!);
  r = r.replaceAllMapped(RegExp(r'([:\[,]\s*)True\b'), (m) => '${m.group(1)}true');
  r = r.replaceAllMapped(RegExp(r'([:\[,]\s*)False\b'), (m) => '${m.group(1)}false');
  r = r.replaceAllMapped(RegExp(r'([:\[,]\s*)None\b'), (m) => '${m.group(1)}null');
  return r;
}

String _str(Object? v) => v == null ? '' : v.toString().trim();

// ---------------------------------------------------------------------------
// Typed results for the shared schemas (PROTOCOL.md "Model output schemas").

class ReceptionTurn {
  static const intents = {'answer', 'smalltalk', 'lead', 'visit', 'handoff'};
  final String reply;
  final String intent;
  final Map<String, String>? lead; // name, contact, need
  final Map<String, String>? visit; // visitor, host, purpose

  const ReceptionTurn({required this.reply, required this.intent, this.lead, this.visit});

  /// Normalises a parsed object; [rawText] is used as the reply when the model
  /// ignored the format entirely.
  factory ReceptionTurn.fromModel(Map<String, dynamic>? j, String rawText) {
    if (j == null) {
      final t = rawText.trim();
      return ReceptionTurn(
        reply: t.isEmpty || t.startsWith('{') ? 'Sorry, let me check with the team.' : t,
        intent: t.isEmpty || t.startsWith('{') ? 'handoff' : 'answer',
      );
    }
    var intent = _str(j['intent']).toLowerCase();
    if (!intents.contains(intent)) intent = 'answer';
    Map<String, String>? obj(Object? v, List<String> keys) {
      if (v is! Map) return null;
      final m = {for (final k in keys) k: _str(v[k])};
      return m.values.every((x) => x.isEmpty) ? null : m;
    }

    final lead = obj(j['lead'], const ['name', 'contact', 'need']);
    final visit = obj(j['visit'], const ['visitor', 'host', 'purpose']);
    if (intent == 'lead' && lead == null) intent = 'answer';
    if (intent == 'visit' && visit == null) intent = 'answer';
    var reply = _str(j['reply']);
    if (reply.isEmpty) {
      reply = intent == 'handoff' ? 'Let me check with the team.' : 'Sorry, could you say that again?';
    }
    return ReceptionTurn(reply: reply, intent: intent, lead: lead, visit: visit);
  }
}

class CartLine {
  final String name;
  final int qty;
  final String notes;
  const CartLine(this.name, this.qty, [this.notes = '']);

  Map<String, dynamic> toJson() => {'name': name, 'qty': qty, 'notes': notes};

  @override
  bool operator ==(Object other) => other is CartLine && other.name == name && other.qty == qty && other.notes == notes;
  @override
  int get hashCode => Object.hash(name, qty, notes);
  @override
  String toString() => '$qty× $name${notes.isEmpty ? '' : ' ($notes)'}';
}

class OrdersTurn {
  static const intents = {'ordering', 'question', 'confirm', 'handoff'};
  final String reply;
  final String intent;
  final List<CartLine> cart;
  final String table;
  final bool cartPresent;

  const OrdersTurn({required this.reply, required this.intent, required this.cart, required this.table, this.cartPresent = true});

  factory OrdersTurn.fromModel(Map<String, dynamic>? j, String rawText) {
    if (j == null) {
      final t = rawText.trim();
      return OrdersTurn(
        reply: t.isEmpty || t.startsWith('{') ? 'Sorry, could you repeat that?' : t,
        intent: 'question',
        cart: const [],
        table: '',
        cartPresent: false,
      );
    }
    var intent = _str(j['intent']).toLowerCase();
    if (!intents.contains(intent)) intent = 'ordering';
    final cart = <CartLine>[];
    final rawCart = j['cart'];
    if (rawCart is List) {
      for (final it in rawCart) {
        if (it is Map) {
          final name = _str(it['name']);
          final q = it['qty'];
          final qty = q is num ? q.round() : int.tryParse(_str(q)) ?? 1;
          if (name.isNotEmpty) cart.add(CartLine(name, qty, _str(it['notes'])));
        } else if (it is String && it.trim().isNotEmpty) {
          cart.add(CartLine(it.trim(), 1));
        }
      }
    }
    var reply = _str(j['reply']);
    if (reply.isEmpty) reply = 'Got it.';
    return OrdersTurn(reply: reply, intent: intent, cart: cart, table: _str(j['table']), cartPresent: rawCart is List);
  }
}
