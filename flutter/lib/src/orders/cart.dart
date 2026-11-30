import '../ai/json_repair.dart';
import '../protocol/models.dart';

class CartValidation {
  final List<CartLine> lines; // canonical menu names, merged, qty ≥ 1
  final List<String> rejected; // names not on the menu
  const CartValidation(this.lines, this.rejected);
}

const int kMaxQtyPerLine = 50;

String _norm(String s) {
  var t = s.toLowerCase().trim();
  const from = 'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ';
  const to = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';
  final b = StringBuffer();
  for (final ch in t.split('')) {
    final i = from.indexOf(ch);
    b.write(i >= 0 ? to[i] : ch);
  }
  t = b.toString().replaceAll(RegExp(r'[^a-z0-9 ]'), ' ').replaceAll(RegExp(r'\s+'), ' ').trim();
  return t;
}

String _singular(String s) => s.endsWith('es') && s.length > 4
    ? s.substring(0, s.length - 2)
    : (s.endsWith('s') && s.length > 3 ? s.substring(0, s.length - 1) : s);

/// Finds the menu item a (possibly sloppy) model-produced name refers to.
MenuItem? matchMenuItem(String name, List<MenuItem> menu) {
  final n = _norm(name);
  if (n.isEmpty) return null;
  for (final m in menu) {
    if (_norm(m.name) == n) return m;
  }
  final ns = _singular(n);
  for (final m in menu) {
    if (_singular(_norm(m.name)) == ns) return m;
  }
  // Unique containment either way ("pho" → "Pho Bo" only if unambiguous).
  final hits = menu.where((m) {
    final mn = _norm(m.name);
    return mn.contains(n) && n.length >= 3 || n.contains(mn);
  }).toList();
  if (hits.length == 1) return hits.first;
  return null;
}

/// Validates the model's proposed cart against the menu: unknown items are
/// rejected, names are canonicalised, duplicates merged, qty clamped.
CartValidation validateCart(List<CartLine> proposed, List<MenuItem> menu) {
  final merged = <String, CartLine>{};
  final rejected = <String>[];
  for (final l in proposed) {
    final m = matchMenuItem(l.name, menu);
    if (m == null) {
      if (!rejected.contains(l.name)) rejected.add(l.name);
      continue;
    }
    if (l.qty <= 0) continue;
    final key = '${m.name}|${l.notes.trim().toLowerCase()}';
    final prev = merged[key];
    final qty = ((prev?.qty ?? 0) + l.qty).clamp(1, kMaxQtyPerLine);
    merged[key] = CartLine(m.name, qty, l.notes.trim());
  }
  return CartValidation(merged.values.toList(), rejected);
}

/// Parses "65,000 VND", "\$4.50", "4,50 €" → number. Null if no digits.
double? parsePrice(String price) {
  final m = RegExp(r'\d[\d.,]*').firstMatch(price);
  if (m == null) return null;
  var d = m.group(0)!;
  final lastDot = d.lastIndexOf('.'), lastComma = d.lastIndexOf(',');
  final lastSep = lastDot > lastComma ? lastDot : lastComma;
  if (lastSep >= 0 && d.length - lastSep - 1 == 2) {
    // decimal separator
    d = '${d.substring(0, lastSep).replaceAll(RegExp(r'[.,]'), '')}.${d.substring(lastSep + 1)}';
  } else {
    d = d.replaceAll(RegExp(r'[.,]'), '');
  }
  return double.tryParse(d);
}

/// Formats the cart total using the first menu price as a template
/// (prefix/suffix and grouping). Null when prices cannot be parsed.
String? cartTotal(List<CartLine> lines, List<MenuItem> menu) {
  if (lines.isEmpty) return null;
  double sum = 0;
  String? template;
  for (final l in lines) {
    final m = matchMenuItem(l.name, menu);
    final p = m == null ? null : parsePrice(m.price);
    if (p == null) return null;
    template ??= m!.price;
    sum += p * l.qty;
  }
  final t = template!;
  final m = RegExp(r'\d[\d.,]*').firstMatch(t)!;
  final prefix = t.substring(0, m.start), suffix = t.substring(m.end);
  final hasDecimals = sum != sum.roundToDouble() || RegExp(r'[.,]\d{2}$').hasMatch(m.group(0)!);
  String num;
  if (hasDecimals) {
    num = sum.toStringAsFixed(2);
  } else {
    final s = sum.round().toString();
    final b = StringBuffer();
    for (var i = 0; i < s.length; i++) {
      if (i > 0 && (s.length - i) % 3 == 0) b.write(',');
      b.write(s[i]);
    }
    num = b.toString();
  }
  return '$prefix$num$suffix';
}

String cartSummary(List<CartLine> lines) => lines.map((l) => l.toString()).join(', ');
